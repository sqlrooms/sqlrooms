import {
  useDataTable,
  useDuckDb,
  type DataTable,
  type DuckDbConnector,
  type QualifiedTableName,
} from '@sqlrooms/duckdb';
import {createVBI, type VBIInstance, type VBISchema} from '@visactor/vbi';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  getConnectorRevision,
  registerOwnedConnector,
  subscribeConnectorRevision,
} from '../connectors/connectorRegistry';
import {
  createDuckDbVbiConnector,
  isDuckDbDataTable,
  type DuckDbTableTarget,
  type DuckDbVbiConnectorHandle,
} from '../connectors/duckDbVbiConnector';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface UseDuckDbVbiConnectorOptions {
  /**
   * Optional VBI instance to register the DuckDB connector on.
   * When omitted, a memoized `createVBI()` instance is created and returned.
   */
  vbi?: ReturnType<typeof createVBI>;
  /**
   * Optional explicit DuckDB connector override.
   * Defaults to the active SQLRooms room store connector (`useDuckDb()`).
   */
  duckDb?: DuckDbConnector;
  /**
   * DuckDB table target to bind: a bare/qualified SQL string, SQLRooms
   * `QualifiedTableName`, or resolved `DataTable`.
   *
   * When a string or `QualifiedTableName` is passed, the hook automatically
   * resolves the matching `DataTable` from the SQLRooms room store via
   * `useDataTable()` so its qualified table reference and cached `TableColumn[]`
   * metadata are reused without redundant `DESCRIBE` round-trips.
   * Provide either `tableName` or `sqlQuery`.
   */
  tableName?: DuckDbTableTarget;
  /**
   * Optional read-only SQL query used as a virtual source table via a CTE.
   * Provide either `tableName` or `sqlQuery`.
   */
  sqlQuery?: string;
  /**
   * Optional custom connector identifier for VBI DSL (`connectorId`).
   * Defaults to `duckdb:<tableName>` or `duckdb:sql`.
   */
  connectorId?: string;
  /**
   * Optional explicit VBI schema override.
   */
  schema?: VBISchema;
  /**
   * Whether the connector is active and registered on `vbi`. Defaults to `true`.
   * Set to `false` while waiting for tables to finish loading.
   */
  enabled?: boolean;
  /**
   * When `true`, validates custom `sqlQuery` and compiled SQL against DuckDB's
   * `json_serialize_sql` + SQLRooms's `isReadOnlySqlSelect`. Defaults to `true`
   * when `sqlQuery` is supplied and `false` for direct table references.
   */
  enforceReadOnlySql?: boolean;
  /**
   * Optional callback invoked whenever VQuery compiles a new DuckDB SQL string.
   */
  onSqlCompiled?: (sql: string) => void;
}

export interface UseDuckDbVbiConnectorResult {
  /** VBI instance on which the DuckDB connector is registered. */
  vbi: VBIInstance<any, any>;
  /** Connector identifier to pass as `connectorId` in `VBIChartDSL`, or `null` when disabled. */
  connectorId: string | null;
  /** Active DuckDB VBI connector handle, or `null` when disabled or no source is provided. */
  handle: DuckDbVbiConnectorHandle | null;
  /** Resolved SQLRooms `DataTable` from `state.db.tables` when `tableName` matches a loaded table. */
  dataTable: DataTable | undefined;
  /** Latest DuckDB SQL statement compiled by VQuery for this connector. */
  compiledSql: string;
  /** Whether the connector is ready for VBI chart queries. */
  isReady: boolean;
  /** Monotonic revision incremented whenever this connector's registered source changes. */
  sourceVersion: number;
  /** Clears cached schema metadata so the next query rediscovers table columns. */
  invalidateSchemaCache: () => void;
}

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
    typeof candidate.toFullString === 'function'
  );
}

function buildDefaultConnectorIdFromRequest(
  tableName: DuckDbTableTarget | undefined,
  sqlQuery: string | undefined,
): string | undefined {
  if (sqlQuery) {
    return 'duckdb:sql';
  }
  if (!tableName) {
    return undefined;
  }
  if (typeof tableName === 'string') {
    return `duckdb:${tableName}`;
  }
  if (isDuckDbDataTable(tableName)) {
    return `duckdb:${[tableName.table.database, tableName.table.schema, tableName.table.table].filter(Boolean).join('.')}`;
  }
  if (isResolvedQualifiedTableName(tableName)) {
    return `duckdb:${[tableName.database, tableName.schema, tableName.table].filter(Boolean).join('.')}`;
  }
  return `duckdb:${[tableName.database, tableName.schema, tableName.table].filter(Boolean).join('.')}`;
}

function serializeTargetKey(target: DuckDbTableTarget | undefined): string {
  if (!target) return '';
  if (typeof target === 'string') {
    return JSON.stringify(['str', target]);
  }
  if (isDuckDbDataTable(target)) {
    return JSON.stringify([
      'dt',
      target.table.database ?? null,
      target.table.schema ?? null,
      target.table.table,
      target.columns.map((c) => [c.name, c.type]),
    ]);
  }
  if (isResolvedQualifiedTableName(target)) {
    return JSON.stringify([
      'qtn',
      target.database ?? null,
      target.schema ?? null,
      target.table,
    ]);
  }
  return JSON.stringify([
    'obj',
    target.database ?? null,
    target.schema ?? null,
    target.table,
  ]);
}

function serializeSchemaKey(schema: VBISchema | undefined): string {
  if (!schema) return '';
  return JSON.stringify(schema.map((col) => [col.name, col.type]));
}

/**
 * SQLRooms store-native React hook that binds the room store's DuckDB connector
 * (`useDuckDb()`) and table schema catalog (`useDataTable()`) directly to a
 * Headless VBI connector with automatic registration and cleanup.
 *
 * Mirrors the ergonomics of `@sqlrooms/vega`'s `useSql` and `@sqlrooms/pivot`'s
 * `useDataTable` so SQLRooms apps can connect `<VbiChart />` and
 * `<VbiChartBuilder />` to any room table or SQL query with zero boilerplate.
 */
export function useDuckDbVbiConnector({
  vbi: externalVbi,
  duckDb: explicitDuckDb,
  tableName,
  sqlQuery,
  connectorId,
  schema,
  enabled = true,
  enforceReadOnlySql,
  onSqlCompiled,
}: UseDuckDbVbiConnectorOptions): UseDuckDbVbiConnectorResult {
  const storeConnector = useDuckDb();
  const usingStoreConnector =
    !explicitDuckDb || explicitDuckDb === storeConnector;
  const duckDb = explicitDuckDb ?? storeConnector;

  const lookupTarget =
    usingStoreConnector &&
    (typeof tableName === 'string' || isResolvedQualifiedTableName(tableName))
      ? tableName
      : undefined;
  const storeDataTable = useDataTable(lookupTarget);
  const dataTable = isDuckDbDataTable(tableName)
    ? tableName
    : usingStoreConnector
      ? storeDataTable
      : undefined;
  const effectiveTarget = dataTable ?? tableName;

  // Derive the default connectorId strictly from the caller's requested target
  // so resolving room metadata asynchronously never mutates connectorId and
  // resets downstream chart builders.
  const resolvedConnectorId =
    connectorId ?? buildDefaultConnectorIdFromRequest(tableName, sqlQuery);

  const internalVbi = useMemo(() => createVBI(), []);
  const vbi = externalVbi ?? internalVbi;

  const onSqlCompiledRef = useRef(onSqlCompiled);
  useIsomorphicLayoutEffect(() => {
    onSqlCompiledRef.current = onSqlCompiled;
  }, [onSqlCompiled]);

  const [compiledSqlState, setCompiledSqlState] = useState<{
    handle: DuckDbVbiConnectorHandle | null;
    sql: string;
    seq: number;
  }>({handle: null, sql: '', seq: 0});

  const targetKey = serializeTargetKey(effectiveTarget);
  const schemaKey = serializeSchemaKey(schema);
  const hasSource = Boolean(sqlQuery || effectiveTarget);

  const handle = useMemo<DuckDbVbiConnectorHandle | null>(() => {
    if (!enabled || !hasSource) {
      return null;
    }

    let createdHandle: DuckDbVbiConnectorHandle | null = null;
    createdHandle = createDuckDbVbiConnector({
      connectorId: resolvedConnectorId,
      duckDb,
      ...(sqlQuery ? {sql: sqlQuery} : {tableName: effectiveTarget}),
      schema,
      enforceReadOnlySql,
      onSqlCompiled: (compiled) => {
        setCompiledSqlState((prev) => ({
          handle: createdHandle,
          sql: compiled,
          seq: prev.seq + 1,
        }));
      },
    });
    return createdHandle;
    // Target/schema identity is tracked via deterministic structural keys
    // so inline `{schema, table}` objects or schema arrays never churn registrations.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    enabled,
    hasSource,
    resolvedConnectorId,
    duckDb,
    sqlQuery,
    targetKey,
    schemaKey,
    enforceReadOnlySql,
  ]);

  useEffect(() => {
    if (compiledSqlState.seq > 0 && compiledSqlState.handle === handle) {
      onSqlCompiledRef.current?.(compiledSqlState.sql);
    }
  }, [compiledSqlState, handle]);

  // Register synchronously before child useEffects (e.g. useVbiChart / ChartEditor)
  // invoke builder.getSchema() or builder.buildVSeed().
  useIsomorphicLayoutEffect(() => {
    if (!handle) {
      return;
    }
    return registerOwnedConnector(
      vbi.connectors,
      handle.connectorId,
      handle.connector,
    );
  }, [vbi, handle]);

  const activeConnectorId = handle?.connectorId ?? '';
  const subscribeSourceVersion = useCallback(
    (onChange: () => void) =>
      subscribeConnectorRevision(activeConnectorId, onChange),
    [activeConnectorId],
  );
  const getSourceVersionSnapshot = useCallback(
    () => getConnectorRevision(activeConnectorId),
    [activeConnectorId],
  );
  const sourceVersion = useSyncExternalStore(
    subscribeSourceVersion,
    getSourceVersionSnapshot,
    getSourceVersionSnapshot,
  );

  const invalidateSchemaCache = useCallback(() => {
    handle?.invalidateSchemaCache();
  }, [handle]);

  const compiledSql =
    handle && compiledSqlState.handle === handle ? compiledSqlState.sql : '';

  return {
    vbi,
    connectorId: handle?.connectorId ?? null,
    handle,
    dataTable,
    compiledSql,
    isReady: Boolean(handle),
    sourceVersion,
    invalidateSchemaCache,
  };
}
