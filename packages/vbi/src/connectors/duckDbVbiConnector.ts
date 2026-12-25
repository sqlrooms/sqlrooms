import {
  escapeId,
  escapeVal,
  getDuckDbTypeCategory,
  getRawSqlTableReference,
  isQualifiedTableName,
  isReadOnlySqlSelect,
  makeQualifiedTableName,
  parseQualifiedSqlIdentifier,
  quoteParsedRawSqlTableReference,
  splitSqlStatements,
  type DataTable,
  type DuckDbConnector,
  type QualifiedTableName,
} from '@sqlrooms/duckdb-core';
import type {VBIConnector, VBIInstance, VBISchema} from '@visactor/vbi';
import {
  convertDSLToDuckDB,
  type DatasetColumn,
  type DataType,
  type QueryTable,
  type VQueryDSL,
} from '@visactor/vquery';
import {arrowTableToVbiRows, hasArrowSchema} from './arrowUtils';
import {registerOwnedConnector} from './connectorRegistry';

const INTERNAL_CTE_NAME = '__vbi_source';

export type DuckDbTableTarget =
  | string
  | QualifiedTableName
  | DataTable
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
   * DuckDB table target: a bare/qualified SQL string, a SQLRooms
   * `QualifiedTableName`, a resolved SQLRooms `DataTable` (from `state.db.tables`
   * / `useDataTable()`), or a `{database?, schema?, table}` object.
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
   * When `true`, validates custom `sql` and compiled queries using DuckDB's
   * `json_serialize_sql` + SQLRooms's `isReadOnlySqlSelect` before executing
   * (`DESCRIBE` or `query`). Defaults to `true` when `sql` is supplied and
   * `false` for direct table references.
   */
  enforceReadOnlySql?: boolean;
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
  compileSql: (
    queryDSL: VQueryDSL,
    schema?: VBISchema,
    options?: {silent?: boolean},
  ) => string;
  /** Clears cached DESCRIBE metadata so the next query rediscovers the schema. */
  invalidateSchemaCache: () => void;
}

/**
 * Type guard identifying a SQLRooms `QualifiedTableName` created via
 * `makeQualifiedTableName()` / `state.db.qualifyTableName()`.
 */
function isResolvedQualifiedTableName(
  value: unknown,
): value is QualifiedTableName {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<QualifiedTableName>;
  return (
    typeof candidate.table === 'string' &&
    typeof candidate.toArray === 'function' &&
    typeof candidate.toFullString === 'function' &&
    isQualifiedTableName(candidate as QualifiedTableName)
  );
}

/**
 * Type guard identifying a SQLRooms `DataTable` object from `state.db.tables`
 * / `useDataTable()`.
 */
export function isDuckDbDataTable(value: unknown): value is DataTable {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<DataTable>;
  return (
    isResolvedQualifiedTableName(candidate.table) &&
    Array.isArray(candidate.columns)
  );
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

/**
 * Converts a SQLRooms `DataTable`'s cached column metadata (`table.columns`)
 * into a VBI schema (`{ name, type }[]`).
 */
export function mapDataTableToVbiSchema(table: DataTable): VBISchema {
  return table.columns.map((column) => ({
    name: column.name,
    type: mapDuckDbTypeToVbiType(column.type),
  }));
}

/**
 * Validates that a SQL string is a single read-only `SELECT` query using
 * DuckDB's `json_serialize_sql` and SQLRooms's `isReadOnlySqlSelect`.
 */
export async function validateReadOnlyDuckDbSql(
  duckDb: DuckDbConnector,
  sql: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const statements = splitSqlStatements(sql, {removeComments: true});
  if (statements.length !== 1) {
    return false;
  }

  const resultTable = await duckDb.query(
    `SELECT json_serialize_sql(${escapeVal(statements[0]!)})`,
    {signal},
  );

  let rawSerialized: unknown;
  if (hasArrowSchema(resultTable)) {
    rawSerialized = resultTable.getChildAt(0)?.get(0);
  } else {
    const rows = arrowTableToVbiRows(resultTable);
    const firstRow = rows[0];
    rawSerialized = firstRow ? Object.values(firstRow)[0] : undefined;
  }

  if (typeof rawSerialized === 'string') {
    try {
      return isReadOnlySqlSelect(JSON.parse(rawSerialized));
    } catch {
      return false;
    }
  }
  return isReadOnlySqlSelect(rawSerialized);
}

function isDuckDbCollatableTextType(duckDbType: string): boolean {
  const normalized = duckDbType.trim().toLowerCase();
  return /^(varchar|char|character|text|string)\b/.test(normalized);
}

function normalizeSingleSqlQuery(sql: string): string {
  const statements = splitSqlStatements(sql, {removeComments: true});
  if (statements.length === 0) {
    throw new Error(
      'createDuckDbVbiConnector requires a non-empty SQL SELECT statement.',
    );
  }
  if (statements.length > 1) {
    throw new Error(
      'createDuckDbVbiConnector accepts only a single read-only SQL SELECT statement.',
    );
  }
  return statements[0]!;
}

interface ResolvedTableParts {
  database?: string;
  schema?: string;
  table: string;
}

function getTableParts(target: DuckDbTableTarget): ResolvedTableParts {
  if (isDuckDbDataTable(target)) {
    return {
      database: target.table.database,
      schema: target.table.schema,
      table: target.table.table,
    };
  }
  if (isResolvedQualifiedTableName(target)) {
    return {
      database: target.database,
      schema: target.schema,
      table: target.table,
    };
  }
  if (typeof target === 'string') {
    const parsed = parseQualifiedSqlIdentifier(target);
    if (parsed?.table) {
      return {
        database: parsed.database,
        schema: parsed.schema,
        table: parsed.table,
      };
    }
    return {table: target.trim()};
  }
  return {
    database: target.database,
    schema: target.schema,
    table: target.table,
  };
}

function formatTableReference(target: DuckDbTableTarget): string {
  if (isDuckDbDataTable(target)) {
    return getRawSqlTableReference(target.table);
  }
  if (isResolvedQualifiedTableName(target)) {
    return getRawSqlTableReference(target);
  }
  if (typeof target === 'string') {
    return quoteParsedRawSqlTableReference(target) ?? escapeId(target);
  }
  return getRawSqlTableReference(makeQualifiedTableName(target));
}

function toVQueryTable(parts: ResolvedTableParts): QueryTable {
  if (parts.schema) {
    return {database: parts.schema, name: parts.table};
  }
  return parts.table;
}

function buildDefaultConnectorId(
  tableName: DuckDbTableTarget | undefined,
): string {
  if (!tableName) {
    return 'duckdb:sql';
  }
  if (typeof tableName === 'string') {
    return `duckdb:${tableName}`;
  }
  const parts = getTableParts(tableName);
  return `duckdb:${[parts.database, parts.schema, parts.table].filter(Boolean).join('.')}`;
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

  const enforceReadOnlySql = options.enforceReadOnlySql ?? Boolean(sql);

  const normalizedSql = sql ? normalizeSingleSqlQuery(sql) : undefined;
  const tableParts = tableName ? getTableParts(tableName) : undefined;
  const connectorId = options.connectorId ?? buildDefaultConnectorId(tableName);

  const initialRawTypes = new Map<string, string>();
  let initialSchema: VBISchema | null = null;
  if (options.schema) {
    initialSchema = [...options.schema];
  } else if (isDuckDbDataTable(tableName) && tableName.columns.length > 0) {
    initialSchema = mapDataTableToVbiSchema(tableName);
    for (const column of tableName.columns) {
      initialRawTypes.set(column.name, column.type);
    }
  }

  let cachedSchema: VBISchema | null = initialSchema;
  let schemaPromise: Promise<VBISchema> | null = null;
  let schemaGeneration = 0;
  let rawColumnTypes = new Map<string, string>(initialRawTypes);
  let validatedSourceSql = false;

  const ensureReadOnlySql = async (
    querySql: string,
    signal?: AbortSignal,
  ): Promise<void> => {
    const isReadOnly = await validateReadOnlyDuckDbSql(
      duckDb,
      querySql,
      signal,
    );
    if (!isReadOnly) {
      throw new Error(
        'Refused to execute non-read-only SQL statement in DuckDB VBI connector.',
      );
    }
  };

  const discoverSchema = async (): Promise<VBISchema> => {
    if (cachedSchema) {
      return cachedSchema;
    }
    if (schemaPromise) {
      return schemaPromise;
    }

    const generation = schemaGeneration;
    const pending = (async (): Promise<VBISchema> => {
      if (enforceReadOnlySql && normalizedSql && !validatedSourceSql) {
        await ensureReadOnlySql(normalizedSql);
        validatedSourceSql = true;
      }

      const sourceSql = normalizedSql
        ? `SELECT * FROM (${normalizedSql}) AS ${escapeId(INTERNAL_CTE_NAME)}`
        : `SELECT * FROM ${formatTableReference(tableName!)}`;

      const describeTable = await duckDb.query(`DESCRIBE ${sourceSql}`);
      const rows = arrowTableToVbiRows(describeTable);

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

  const compileSql = (
    queryDSL: VQueryDSL,
    schema?: VBISchema,
    compileOptions?: {silent?: boolean},
  ): string => {
    const resolvedSchema = schema ?? cachedSchema ?? [];
    const columns = toDatasetColumns(resolvedSchema);

    const nonCollatableStringColumns = columns.filter((col) => {
      if (col.type !== 'string') return false;
      const rawType = rawColumnTypes.get(col.name);
      return rawType === undefined || !isDuckDbCollatableTextType(rawType);
    });

    const hasComplexTableIdentifier = Boolean(
      tableParts?.database ||
      tableParts?.table.includes('.') ||
      tableParts?.schema?.includes('.'),
    );
    const needsCteWrapper =
      Boolean(normalizedSql) ||
      hasComplexTableIdentifier ||
      nonCollatableStringColumns.length > 0;

    if (!needsCteWrapper) {
      const compiled = convertDSLToDuckDB(
        queryDSL,
        toVQueryTable(tableParts!),
        {columns},
      );
      if (!compileOptions?.silent) {
        onSqlCompiled?.(compiled);
      }
      return compiled;
    }

    const compiledBody = convertDSLToDuckDB(queryDSL, INTERNAL_CTE_NAME, {
      columns,
    });

    const buildCastSelect = () =>
      columns
        .map((col) => {
          const quoted = escapeId(col.name);
          const rawType = rawColumnTypes.get(col.name);
          if (
            col.type === 'string' &&
            (rawType === undefined || !isDuckDbCollatableTextType(rawType))
          ) {
            return `CAST(${quoted} AS VARCHAR) AS ${quoted}`;
          }
          return quoted;
        })
        .join(', ');

    let cteQuery: string;
    if (normalizedSql) {
      if (nonCollatableStringColumns.length > 0 && columns.length > 0) {
        cteQuery = `SELECT ${buildCastSelect()} FROM (${normalizedSql}) AS __vbi_raw`;
      } else {
        cteQuery = normalizedSql;
      }
    } else {
      const tableRef = formatTableReference(tableName!);
      if (nonCollatableStringColumns.length > 0 && columns.length > 0) {
        cteQuery = `SELECT ${buildCastSelect()} FROM ${tableRef}`;
      } else {
        cteQuery = `SELECT * FROM ${tableRef}`;
      }
    }

    const fullSql = `WITH ${escapeId(INTERNAL_CTE_NAME)} AS (${cteQuery}) ${compiledBody}`;
    if (!compileOptions?.silent) {
      onSqlCompiled?.(fullSql);
    }
    return fullSql;
  };

  const connector: VBIConnector = {
    discoverSchema,
    query: async ({queryDSL, schema, signal}) => {
      signal?.throwIfAborted();
      const effectiveSchema =
        schema && schema.length > 0 ? schema : await discoverSchema();
      const compiledSql = compileSql(queryDSL, effectiveSchema);
      if (enforceReadOnlySql) {
        await ensureReadOnlySql(compiledSql, signal);
        signal?.throwIfAborted();
      }
      const arrowTable = await duckDb.query(compiledSql, {signal});
      signal?.throwIfAborted();
      return {
        dataset: arrowTableToVbiRows(arrowTable),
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
      validatedSourceSql = false;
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
  const dispose = registerOwnedConnector(
    vbi.connectors,
    handle.connectorId,
    handle.connector,
  );
  return {
    ...handle,
    dispose,
  };
}
