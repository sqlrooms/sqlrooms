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
import {
  arrowTableToVbiRows,
  extractSchemaFromArrowTable,
  hasArrowSchema,
  type VbiCellValue,
} from './arrowUtils';
import {registerOwnedConnector} from './connectorRegistry';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?/;
const NUMERIC_STRING_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const SAFE_MIN_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const SAFE_MAX_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_SAFE_DECIMAL_DIGITS = 15;

export interface InMemoryVbiConnectorOptions {
  /** Connector identifier registered with VBI. Defaults to `'memory:dataset'`. */
  connectorId?: string;
  /** Pre-fetched row objects to query in memory. */
  rows?: Record<string, unknown>[];
  /**
   * Optional Apache Arrow table. When provided with Arrow schema metadata,
   * column types are extracted directly from `table.schema.fields` and Arrow
   * `Decimal` / `Int64` / `Date` / `Timestamp` vectors are converted with full
   * precision. Numeric columns containing values outside IEEE-754 safe integer
   * precision are automatically typed as `'string'` to preserve exact values
   * (and therefore cannot be aggregated numerically).
   */
  arrowTable?: arrow.Table;
  /** Optional explicit VBI schema; extracted from Arrow schema or inferred from rows if omitted. */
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

/**
 * Safely parses a string-encoded numeric value (such as SQL `DECIMAL` or
 * `BIGINT` values serialized as strings) into a finite JS `number`.
 *
 * Returns `null` for:
 * - Non-numeric or blank strings
 * - Leading-zero string identifiers / codes (e.g. `'00123'`, `'07'`, `'00.5'`)
 * - Unsafe >15-digit integers or decimals that would silently lose IEEE-754 precision
 * - Non-finite overflows (e.g. `'1e400'`)
 */
export function parseSafeNumericString(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed || !NUMERIC_STRING_RE.test(trimmed)) {
    return null;
  }

  const unsigned =
    trimmed.startsWith('+') || trimmed.startsWith('-')
      ? trimmed.slice(1)
      : trimmed;
  const [mantissa = ''] = unsigned.split(/[eE]/);
  const dotIndex = mantissa.indexOf('.');
  const intPart = dotIndex === -1 ? mantissa : mantissa.slice(0, dotIndex);
  const fracPart = dotIndex === -1 ? '' : mantissa.slice(dotIndex + 1);

  // Protect leading-zero string IDs / postal codes / SKU codes (e.g. '00123', '07', '00.5')
  if (intPart.length > 1 && intPart.startsWith('0')) {
    return null;
  }

  const hasExponent = /[eE]/.test(unsigned);
  if (dotIndex === -1 && !hasExponent) {
    const stripped = intPart.replace(/^0+/, '');
    if (stripped.length > MAX_SAFE_DECIMAL_DIGITS) {
      return null;
    }
  } else {
    const trimmedFrac = fracPart.replace(/0+$/, '');
    const significant = `${intPart}${trimmedFrac}`.replace(/^0+/, '');
    if (significant.length > MAX_SAFE_DECIMAL_DIGITS) {
      return null;
    }
  }

  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

interface ColumnInferenceState {
  hasNumber: boolean;
  hasDate: boolean;
  hasDateTime: boolean;
  hasOtherString: boolean;
}

function resolveInferredType(state: ColumnInferenceState): DataType {
  if (state.hasOtherString) return 'string';
  if (state.hasNumber && !state.hasDate && !state.hasDateTime) return 'number';
  if (state.hasDateTime && !state.hasNumber) return 'datetime';
  if (state.hasDate && !state.hasNumber) return 'date';
  return 'string';
}

/**
 * Infers a VBI schema (`{ name, type }[]`) by scanning **all** rows in the
 * dataset (never truncating at a short prefix). Safely recognizes string-encoded
 * SQL `DECIMAL`/`BIGINT` numeric strings while preserving leading-zero string
 * IDs and >15-digit unsafe integers as `'string'`.
 */
export function inferSchemaFromRows(
  rows: Record<string, unknown>[],
): VBISchema {
  if (rows.length === 0) {
    return [];
  }

  const columnStates = new Map<string, ColumnInferenceState>();

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) continue;

    for (const [key, value] of Object.entries(row)) {
      let state = columnStates.get(key);
      if (!state) {
        state = {
          hasNumber: false,
          hasDate: false,
          hasDateTime: false,
          hasOtherString: false,
        };
        columnStates.set(key, state);
      }

      if (state.hasOtherString) {
        continue;
      }

      if (value === null || value === undefined || value === '') {
        continue;
      }
      if (typeof value === 'number' && Number.isFinite(value)) {
        state.hasNumber = true;
        continue;
      }
      if (typeof value === 'bigint') {
        if (value >= SAFE_MIN_BIGINT && value <= SAFE_MAX_BIGINT) {
          state.hasNumber = true;
        } else {
          state.hasOtherString = true;
        }
        continue;
      }
      if (value instanceof Date && Number.isFinite(value.getTime())) {
        state.hasDateTime = true;
        continue;
      }
      if (typeof value === 'string') {
        if (ISO_DATE_RE.test(value)) {
          state.hasDate = true;
        } else if (ISO_DATETIME_RE.test(value)) {
          state.hasDateTime = true;
        } else if (parseSafeNumericString(value) !== null) {
          state.hasNumber = true;
        } else {
          state.hasOtherString = true;
        }
        continue;
      }
      state.hasOtherString = true;
    }
  }

  const schema: VBISchema = [];
  for (const [name, state] of columnStates) {
    schema.push({name, type: resolveInferredType(state)});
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
  schema: VBISchema,
): Record<string, VbiCellValue>[] {
  const numericFields = new Set(
    schema.filter((col) => col.type === 'number').map((col) => col.name),
  );

  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => {
        if (value === null || value === undefined) {
          return [key, value];
        }
        if (typeof value === 'string') {
          if (numericFields.has(key)) {
            const parsed = parseSafeNumericString(value);
            if (parsed !== null) {
              return [key, parsed];
            }
          }
          return [key, value];
        }
        if (typeof value === 'number' || typeof value === 'boolean') {
          return [key, value];
        }
        if (value instanceof Date) {
          return [
            key,
            Number.isFinite(value.getTime()) ? value.toISOString() : null,
          ];
        }
        if (typeof value === 'bigint') {
          return [
            key,
            value >= SAFE_MIN_BIGINT && value <= SAFE_MAX_BIGINT
              ? Number(value)
              : value.toString(),
          ];
        }
        return [key, String(value)];
      }),
    ),
  );
}

function refineArrowSchemaForExactValues(
  schema: VBISchema,
  rows: Record<string, unknown>[],
): VBISchema {
  return schema.map((column) => {
    if (column.type !== 'number') {
      return column;
    }
    // arrowTableToVbiRows preserves unsafe >53-bit Int64 / Decimal cells as exact
    // strings. Downgrade only columns containing such exact string values to
    // `'string'` so VQuery does not coerce them via `Number()` and lose precision.
    for (let i = 0; i < rows.length; i += 1) {
      const value = rows[i]?.[column.name];
      if (typeof value === 'string') {
        return {...column, type: 'string'};
      }
    }
    return column;
  });
}

/**
 * Creates a Headless VBI connector backed by `@visactor/vquery`'s
 * `InMemoryQueryAdapter`, enabling full VBI aggregation, grouping, filtering,
 * and Canvas PivotTable rendering over pre-fetched JS rows or Apache Arrow
 * tables without executing additional DuckDB round-trips.
 */
export function createInMemoryVbiConnector(
  options: InMemoryVbiConnectorOptions,
): InMemoryVbiConnectorHandle {
  const {arrowTable, onSqlCompiled} = options;
  const rawRows =
    options.rows ?? (arrowTable ? arrowTableToVbiRows(arrowTable) : []);
  const connectorId = options.connectorId ?? 'memory:dataset';
  const datasetId = '__vbi_memory_dataset';
  const resolvedSchema: VBISchema = options.schema
    ? [...options.schema]
    : !options.rows && arrowTable && hasArrowSchema(arrowTable)
      ? refineArrowSchemaForExactValues(
          extractSchemaFromArrowTable(arrowTable),
          rawRows,
        )
      : inferSchemaFromRows(rawRows);
  const columns = toDatasetColumns(resolvedSchema);
  const normalizedRows = normalizeRowsForVQuery(rawRows, resolvedSchema);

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
  const unregister = registerOwnedConnector(
    vbi.connectors,
    handle.connectorId,
    handle.connector,
  );
  return {
    ...handle,
    dispose: async () => {
      unregister();
      await handle.close();
    },
  };
}
