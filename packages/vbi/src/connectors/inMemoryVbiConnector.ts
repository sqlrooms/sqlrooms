import {arrowTableToJson} from '@sqlrooms/duckdb-core';
import type {
  VBIConnector,
  VBIInstance,
  VBIQueryResult,
  VBISchema,
} from '@visactor/vbi';
import {
  convertDSLToDuckDB,
  DatasetSourceBuilder,
  InMemoryQueryAdapter,
  type DatasetColumn,
  type DataType,
  type VQueryDSL,
} from '@visactor/vquery';
import type * as arrow from 'apache-arrow';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?/;

export interface InMemoryVbiConnectorOptions {
  /** Connector identifier registered with VBI. Defaults to `'memory:dataset'`. */
  connectorId?: string;
  /** Pre-fetched row objects to query in memory. */
  rows?: Record<string, unknown>[];
  /** Optional Apache Arrow table converted via `arrowTableToJson`. */
  arrowTable?: arrow.Table;
  /** Optional explicit VBI schema; inferred automatically from rows if omitted. */
  schema?: VBISchema;
  /** Optional callback invoked whenever a VQuery DSL is compiled to SQL. */
  onSqlCompiled?: (sql: string) => void;
}

export interface InMemoryVbiConnectorHandle {
  /** Connector identifier for VBI DSL (`connectorId`). */
  connectorId: string;
  /** VBI-compatible in-memory connector (`discoverSchema` + `query`). */
  connector: VBIConnector;
  /** Compiles a VQuery DSL into the SQL executed by `InMemoryQueryAdapter`. */
  compileSql: (queryDSL: VQueryDSL, schema?: VBISchema) => string;
  /** Releases the underlying `InMemoryQueryAdapter` resources. */
  close: () => Promise<void>;
}

function inferColumnType(values: unknown[]): DataType {
  let hasNumber = false;
  let hasDate = false;
  let hasDateTime = false;
  let hasOtherString = false;

  for (const value of values) {
    if (value === null || value === undefined || value === '') {
      continue;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      hasNumber = true;
      continue;
    }
    if (value instanceof Date && Number.isFinite(value.getTime())) {
      hasDateTime = true;
      continue;
    }
    if (typeof value === 'string') {
      if (ISO_DATE_RE.test(value)) {
        hasDate = true;
      } else if (ISO_DATETIME_RE.test(value)) {
        hasDateTime = true;
      } else {
        hasOtherString = true;
      }
      continue;
    }
    hasOtherString = true;
  }

  if (hasOtherString) return 'string';
  if (hasNumber && !hasDate && !hasDateTime) return 'number';
  if (hasDateTime && !hasNumber) return 'datetime';
  if (hasDate && !hasNumber) return 'date';
  return 'string';
}

/**
 * Infers a VBI schema (`{ name, type }[]`) from an array of row objects.
 */
export function inferSchemaFromRows(
  rows: Record<string, unknown>[],
): VBISchema {
  if (rows.length === 0) {
    return [];
  }
  const keySet = new Set<string>();
  const sampleSize = Math.min(rows.length, 200);
  for (let i = 0; i < sampleSize; i += 1) {
    const row = rows[i];
    if (!row) continue;
    for (const key of Object.keys(row)) {
      keySet.add(key);
    }
  }

  const schema: VBISchema = [];
  for (const name of keySet) {
    const sampleValues: unknown[] = [];
    for (let i = 0; i < sampleSize; i += 1) {
      sampleValues.push(rows[i]?.[name]);
    }
    schema.push({name, type: inferColumnType(sampleValues)});
  }
  return schema;
}

function toDatasetColumns(schema: VBISchema): DatasetColumn[] {
  return schema.map((column) => ({
    name: column.name,
    type:
      column.type === 'number' ||
      column.type === 'date' ||
      column.type === 'datetime' ||
      column.type === 'timestamp'
        ? column.type
        : 'string',
  }));
}

function normalizeRowsForVQuery(
  rows: Record<string, unknown>[],
): Record<string, string | number | boolean | null | undefined>[] {
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => {
        if (
          value === null ||
          value === undefined ||
          typeof value === 'string' ||
          typeof value === 'number' ||
          typeof value === 'boolean'
        ) {
          return [key, value];
        }
        if (value instanceof Date) {
          return [key, value.toISOString()];
        }
        if (typeof value === 'bigint') {
          return [
            key,
            value >= Number.MIN_SAFE_INTEGER && value <= Number.MAX_SAFE_INTEGER
              ? Number(value)
              : String(value),
          ];
        }
        return [key, String(value)];
      }),
    ),
  );
}

/**
 * Creates a Headless VBI connector backed by `@visactor/vquery`'s
 * `InMemoryQueryAdapter`, enabling full VBI aggregation, grouping, filtering,
 * and Canvas PivotTable rendering over pre-fetched JS rows or Arrow tables
 * without executing additional DuckDB round-trips.
 */
export function createInMemoryVbiConnector(
  options: InMemoryVbiConnectorOptions,
): InMemoryVbiConnectorHandle {
  const {arrowTable, onSqlCompiled} = options;
  const rawRows =
    options.rows ?? (arrowTable ? arrowTableToJson(arrowTable) : []);
  const connectorId = options.connectorId ?? 'memory:dataset';
  const datasetId = '__vbi_memory_dataset';
  const resolvedSchema: VBISchema = options.schema
    ? [...options.schema]
    : inferSchemaFromRows(rawRows);
  const columns = toDatasetColumns(resolvedSchema);
  const normalizedRows = normalizeRowsForVQuery(rawRows);

  const adapter = new InMemoryQueryAdapter();
  let loadPromise: Promise<void> | null = null;

  const ensureLoaded = async (): Promise<void> => {
    if (!loadPromise) {
      loadPromise = (async () => {
        await adapter.open();
        const datasetSource = await DatasetSourceBuilder.from({
          type: 'json',
          rawDataset: normalizedRows,
        }).build();
        await adapter.loadDataset(datasetId, columns, datasetSource);
      })();
    }
    await loadPromise;
  };

  const compileSql = (queryDSL: VQueryDSL, schema?: VBISchema): string => {
    const effectiveColumns =
      schema && schema.length > 0 ? toDatasetColumns(schema) : columns;
    const sql = convertDSLToDuckDB(queryDSL, datasetId, {
      columns: effectiveColumns,
    });
    onSqlCompiled?.(sql);
    return sql;
  };

  const connector: VBIConnector = {
    discoverSchema: async () => [...resolvedSchema],
    query: async ({queryDSL, schema, signal}) => {
      signal?.throwIfAborted();
      await ensureLoaded();
      const sql = compileSql(queryDSL, schema);
      const result = await adapter.query(sql, {signal});
      signal?.throwIfAborted();
      return {
        dataset: result.dataset as VBIQueryResult['dataset'],
      };
    },
  };

  return {
    connectorId,
    connector,
    compileSql,
    close: async () => {
      if (loadPromise) {
        await loadPromise.catch(() => undefined);
        await adapter.close();
        loadPromise = null;
      }
    },
  };
}

/**
 * Creates an in-memory VBI connector and registers it on a VBI instance.
 * Returns the connector handle plus an async `dispose()` helper.
 */
export function registerInMemoryVbiConnector<TQueryDSL, TSeedDSL>(
  vbi: Pick<VBIInstance<TQueryDSL, TSeedDSL>, 'connectors'>,
  options: InMemoryVbiConnectorOptions,
): InMemoryVbiConnectorHandle & {dispose: () => Promise<void>} {
  const handle = createInMemoryVbiConnector(options);
  vbi.connectors.register(handle.connectorId, async () => handle.connector);
  return {
    ...handle,
    dispose: async () => {
      vbi.connectors.unregister(handle.connectorId);
      await handle.close();
    },
  };
}
