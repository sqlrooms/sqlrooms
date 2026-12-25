import {
  arrowTableToJson,
  escapeId,
  getDuckDbTypeCategory,
  quoteTableReference,
  type DuckDbConnector,
} from '@sqlrooms/duckdb-core';
import type {
  VBIConnector,
  VBIInstance,
  VBIQueryResult,
  VBISchema,
} from '@visactor/vbi';
import {
  convertDSLToDuckDB,
  type DatasetColumn,
  type DataType,
  type QueryTable,
  type VQueryDSL,
} from '@visactor/vquery';

const INTERNAL_CTE_NAME = '__vbi_source';

export type DuckDbTableTarget =
  | string
  | {
      database?: string;
      schema?: string;
      table: string;
    };

export interface DuckDbVbiConnectorOptions {
  /**
   * Connector identifier registered with VBI.
   * Defaults to `duckdb:<tableName>` or `duckdb:sql`.
   */
  connectorId?: string;
  /**
   * SQLRooms DuckDB connector instance used to discover schema and execute compiled SQL.
   */
  duckDb: DuckDbConnector;
  /**
   * DuckDB table name (unqualified or qualified) to query.
   * Provide either `tableName` or `sql`.
   */
  tableName?: DuckDbTableTarget;
  /**
   * Optional read-only SQL query used as a virtual source table via a CTE.
   * Provide either `tableName` or `sql`.
   */
  sql?: string;
  /**
   * Optional explicit VBI schema override. When provided, `discoverSchema()`
   * returns this schema without running `DESCRIBE`.
   */
  schema?: VBISchema;
  /**
   * Optional callback invoked whenever a VQuery DSL is compiled to DuckDB SQL.
   */
  onSqlCompiled?: (sql: string) => void;
}

export interface DuckDbVbiConnectorHandle {
  /** Connector identifier for VBI DSL (`connectorId`). */
  connectorId: string;
  /** VBI-compatible connector (`discoverSchema` + `query`). */
  connector: VBIConnector;
  /** Compiles a VQuery DSL into an executable, read-only DuckDB SQL string. */
  compileSql: (queryDSL: VQueryDSL, schema?: VBISchema) => string;
  /** Clears cached DESCRIBE metadata so the next query rediscovers the schema. */
  invalidateSchemaCache: () => void;
}

/**
 * Maps a DuckDB SQL column type string into a VBI / VQuery logical `DataType`.
 */
export function mapDuckDbTypeToVbiType(duckDbType: string): DataType {
  const normalized = duckDbType.trim().toLowerCase();
  const category = getDuckDbTypeCategory(normalized);

  if (category === 'number') {
    return 'number';
  }
  if (category === 'datetime') {
    if (normalized === 'date') {
      return 'date';
    }
    if (normalized.startsWith('timestamp')) {
      return 'timestamp';
    }
    return 'datetime';
  }
  return 'string';
}

function isDuckDbCollatableTextType(duckDbType: string): boolean {
  const normalized = duckDbType.trim().toLowerCase();
  return /^(varchar|char|character|text|string)\b/.test(normalized);
}

function normalizeSqlQuery(sql: string): string {
  return sql.trim().replace(/;+\s*$/, '');
}

function formatTableForDescribe(target: DuckDbTableTarget): string {
  if (typeof target === 'string') {
    return quoteTableReference(target);
  }
  const parts = [target.database, target.schema, target.table].filter(
    (part): part is string => Boolean(part),
  );
  return parts.map((part) => escapeId(part)).join('.');
}

function toVQueryTable(target: DuckDbTableTarget): QueryTable {
  if (typeof target === 'string') {
    const trimmed = target.trim();
    const segments = trimmed.split('.').map((s) => s.replace(/^"|"$/g, ''));
    if (segments.length === 2 && segments[0] && segments[1]) {
      return {database: segments[0], name: segments[1]};
    }
    return trimmed.replace(/^"|"$/g, '');
  }
  if (target.schema) {
    return {database: target.schema, name: target.table};
  }
  return target.table;
}

function normalizeCellValue(
  value: unknown,
): string | number | boolean | null | undefined {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'bigint') {
    return value >= Number.MIN_SAFE_INTEGER && value <= Number.MAX_SAFE_INTEGER
      ? Number(value)
      : String(value);
  }
  return String(value);
}

function normalizeDatasetRows(
  rows: Record<string, unknown>[],
): VBIQueryResult['dataset'] {
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        normalizeCellValue(value),
      ]),
    ),
  );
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

/**
 * Creates a Headless VBI connector backed by a SQLRooms `DuckDbConnector`.
 *
 * Uses `@visactor/vquery`'s native `duckdb` SQL compiler so every VBI chart
 * and Canvas `PivotTable` compiles to a standard, read-only `SELECT` statement
 * compatible with SQLRooms's `isReadOnlySqlSelect` validation.
 */
export function createDuckDbVbiConnector(
  options: DuckDbVbiConnectorOptions,
): DuckDbVbiConnectorHandle {
  const {duckDb, tableName, sql, onSqlCompiled} = options;
  if (!tableName && !sql) {
    throw new Error(
      'createDuckDbVbiConnector requires either `tableName` or `sql`.',
    );
  }
  if (tableName && sql) {
    throw new Error(
      'createDuckDbVbiConnector accepts either `tableName` or `sql`, not both.',
    );
  }

  const defaultConnectorId = tableName
    ? `duckdb:${typeof tableName === 'string' ? tableName : [tableName.database, tableName.schema, tableName.table].filter(Boolean).join('.')}`
    : 'duckdb:sql';
  const connectorId = options.connectorId ?? defaultConnectorId;

  let cachedSchema: VBISchema | null = options.schema
    ? [...options.schema]
    : null;
  let schemaPromise: Promise<VBISchema> | null = null;
  let schemaGeneration = 0;
  let rawColumnTypes = new Map<string, string>();

  const discoverSchema = async (): Promise<VBISchema> => {
    if (cachedSchema) {
      return cachedSchema;
    }
    if (schemaPromise) {
      return schemaPromise;
    }

    const generation = schemaGeneration;
    const pending = (async (): Promise<VBISchema> => {
      const sourceSql = sql
        ? `SELECT * FROM (${normalizeSqlQuery(sql)}) AS ${escapeId(INTERNAL_CTE_NAME)}`
        : `SELECT * FROM ${formatTableForDescribe(tableName!)}`;

      const describeTable = await duckDb.query(`DESCRIBE ${sourceSql}`);
      const rows = arrowTableToJson(describeTable);

      const discovered: VBISchema = [];
      const nextRawTypes = new Map<string, string>();
      for (const row of rows) {
        const name = String(row.column_name ?? '');
        const rawType = String(row.column_type ?? 'VARCHAR');
        if (!name) continue;
        nextRawTypes.set(name, rawType);
        discovered.push({
          name,
          type: mapDuckDbTypeToVbiType(rawType),
        });
      }

      if (generation === schemaGeneration) {
        rawColumnTypes = nextRawTypes;
        cachedSchema = discovered;
      }
      return discovered;
    })();

    schemaPromise = pending;
    try {
      return await pending;
    } finally {
      if (schemaPromise === pending) {
        schemaPromise = null;
      }
    }
  };

  const compileSql = (queryDSL: VQueryDSL, schema?: VBISchema): string => {
    const resolvedSchema = schema ?? cachedSchema ?? [];
    const columns = toDatasetColumns(resolvedSchema);

    const nonCollatableStringColumns = columns.filter((col) => {
      if (col.type !== 'string') return false;
      const rawType = rawColumnTypes.get(col.name);
      return rawType !== undefined && !isDuckDbCollatableTextType(rawType);
    });

    const needsCteWrapper =
      Boolean(sql) || nonCollatableStringColumns.length > 0;

    if (!needsCteWrapper) {
      const compiled = convertDSLToDuckDB(queryDSL, toVQueryTable(tableName!), {
        columns,
      });
      onSqlCompiled?.(compiled);
      return compiled;
    }

    const compiledBody = convertDSLToDuckDB(queryDSL, INTERNAL_CTE_NAME, {
      columns,
    });

    let cteQuery: string;
    if (sql) {
      const normalized = normalizeSqlQuery(sql);
      if (nonCollatableStringColumns.length > 0 && columns.length > 0) {
        const castSelect = columns
          .map((col) => {
            const quoted = escapeId(col.name);
            const rawType = rawColumnTypes.get(col.name);
            if (
              col.type === 'string' &&
              rawType &&
              !isDuckDbCollatableTextType(rawType)
            ) {
              return `CAST(${quoted} AS VARCHAR) AS ${quoted}`;
            }
            return quoted;
          })
          .join(', ');
        cteQuery = `SELECT ${castSelect} FROM (${normalized}) AS __vbi_raw`;
      } else {
        cteQuery = normalized;
      }
    } else {
      const tableRef = formatTableForDescribe(tableName!);
      const castSelect = columns
        .map((col) => {
          const quoted = escapeId(col.name);
          const rawType = rawColumnTypes.get(col.name);
          if (
            col.type === 'string' &&
            rawType &&
            !isDuckDbCollatableTextType(rawType)
          ) {
            return `CAST(${quoted} AS VARCHAR) AS ${quoted}`;
          }
          return quoted;
        })
        .join(', ');
      cteQuery = `SELECT ${castSelect} FROM ${tableRef}`;
    }

    const fullSql = `WITH ${escapeId(INTERNAL_CTE_NAME)} AS (${cteQuery}) ${compiledBody}`;
    onSqlCompiled?.(fullSql);
    return fullSql;
  };

  const connector: VBIConnector = {
    discoverSchema,
    query: async ({queryDSL, schema, signal}) => {
      signal?.throwIfAborted();
      const effectiveSchema =
        schema && schema.length > 0 ? schema : await discoverSchema();
      const compiledSql = compileSql(queryDSL, effectiveSchema);
      const arrowTable = await duckDb.query(compiledSql, {signal});
      signal?.throwIfAborted();
      return {
        dataset: normalizeDatasetRows(arrowTableToJson(arrowTable)),
      };
    },
  };

  return {
    connectorId,
    connector,
    compileSql,
    invalidateSchemaCache: () => {
      schemaGeneration += 1;
      schemaPromise = null;
      cachedSchema = options.schema ? [...options.schema] : null;
      rawColumnTypes.clear();
    },
  };
}

/**
 * Creates a DuckDB VBI connector and registers it on a VBI instance.
 * Returns the connector handle plus a `dispose()` helper to unregister it.
 */
export function registerDuckDbVbiConnector<TQueryDSL, TSeedDSL>(
  vbi: Pick<VBIInstance<TQueryDSL, TSeedDSL>, 'connectors'>,
  options: DuckDbVbiConnectorOptions,
): DuckDbVbiConnectorHandle & {dispose: () => void} {
  const handle = createDuckDbVbiConnector(options);
  vbi.connectors.register(handle.connectorId, async () => handle.connector);
  return {
    ...handle,
    dispose: () => {
      vbi.connectors.unregister(handle.connectorId);
    },
  };
}
