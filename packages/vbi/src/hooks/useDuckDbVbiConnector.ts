import {
  getTableIdentity,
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
} from 'react';
import {registerOwnedConnector} from '../connectors/connectorRegistry';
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

function serializeTargetKey(target: DuckDbTableTarget | undefined): string {
  if (!target) return '';
  if (typeof target === 'string') return `str:${target}`;
  if (isDuckDbDataTable(target)) {
    const cols = target.columns.map((c) => `${c.name}:${c.type}`).join(',');
    return `dt:${getTableIdentity(target.table)}|${cols}`;
  }
  if (isResolvedQualifiedTableName(target)) {
    return `qtn:${getTableIdentity(target)}`;
  }
  return `obj:${target.database ?? ''}.${target.schema ?? ''}.${target.table}`;
}

function serializeSchemaKey(schema: VBISchema | undefined): string {
  if (!schema) return '';
  return schema.map((col) => `${col.name}:${col.type}`).join(',');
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
  const duckDb = explicitDuckDb ?? storeConnector;

  const lookupTarget =
    typeof tableName === 'string' || isResolvedQualifiedTableName(tableName)
      ? tableName
      : undefined;
  const storeDataTable = useDataTable(lookupTarget);
  const dataTable = isDuckDbDataTable(tableName) ? tableName : storeDataTable;
  const effectiveTarget = dataTable ?? tableName;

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
      connectorId,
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
    connectorId,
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
    invalidateSchemaCache,
  };
}
