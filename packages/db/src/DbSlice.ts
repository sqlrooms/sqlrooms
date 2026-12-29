import {createDuckDbSlice, CreateDuckDbSliceProps} from '@sqlrooms/duckdb';
import {
  escapeId,
  getRawSqlTableReference,
  isReadOnlySqlSelect,
  separateLastStatement,
} from '@sqlrooms/duckdb-core';
import {createSlice, useBaseRoomStore} from '@sqlrooms/room-store';
import * as arrow from 'apache-arrow';
import {produce} from 'immer';
import {decodeArrowIpcChunk} from './arrow-streaming';
import {
  createDefaultDbConfig,
  hasLoadArrow,
  isConnectionAvailable,
  isDuplicateAttachError,
  isRuntimeCompatible,
  isSameJsonValue,
} from './helpers';
import type {
  CatalogEntry,
  ConnectorDriverDiagnostic,
  DbBridge,
  DbConnection,
  DbConnector,
  DbRootState,
  DbSliceConfig,
  DbSliceState,
  QueryExecutionRequest,
  QueryExecutionResult,
} from './types';

// Words that start a statement which can change data inside a CTE (DuckDB 2.0+).
const DATA_MODIFYING_WORD = /\b(?:insert|update|delete|merge|truncate|copy)\b/i;

/** Initial database definitions, runtime diagnostics, and core DuckDB options. */
export type CreateDbSliceProps = {
  duckDb?: CreateDuckDbSliceProps;
  config?: Partial<DbSliceConfig>;
  /** Initial runtime driver diagnostics, separate from persisted definitions. */
  diagnostics?: ConnectorDriverDiagnostic[];
};

/** Create the canonical connection registry and database execution actions. */
export function createDbSlice(props?: CreateDbSliceProps) {
  const initialConfig = createDefaultDbConfig(props?.config);
  return createSlice<DbSliceState, DbRootState>((set, get, store) => {
    const duckDbSlice = createDuckDbSlice(props?.duckDb)(set, get, store);
    const isUnsupportedArrowUploadError = (error: unknown): boolean => {
      if (!error || typeof error !== 'object') {
        return false;
      }
      const message =
        'message' in error && typeof error.message === 'string'
          ? error.message.toLowerCase()
          : '';
      return message.includes(
        'arrow buffer upload is not supported over websocket backend',
      );
    };
    const toObjectRows = (table: arrow.Table): Record<string, unknown>[] => {
      return table
        .toArray()
        .map((row) =>
          Object.fromEntries(Object.entries(row as Record<string, unknown>)),
        );
    };
    // Keep ATTACH idempotent per alias (including concurrent callers) so the
    // server doesn't receive noisy duplicate ATTACH statements.
    const attachedDatabasePromises = new Map<string, Promise<void>>();
    const ensureAttachedDatabase = async (
      core: Awaited<ReturnType<DbSliceState['db']['getConnector']>>,
      attachedName: string,
    ): Promise<void> => {
      const existing = attachedDatabasePromises.get(attachedName);
      if (existing) {
        await existing;
        return;
      }

      const attachPromise = (async () => {
        try {
          await core.query(`ATTACH ':memory:' AS ${escapeId(attachedName)}`);
        } catch (err) {
          if (!isDuplicateAttachError(err, attachedName)) {
            throw err;
          }
        }
      })();
      attachedDatabasePromises.set(attachedName, attachPromise);

      try {
        await attachPromise;
      } catch (err) {
        // Allow retries after non-duplicate attach failures.
        attachedDatabasePromises.delete(attachedName);
        throw err;
      }
    };
    const ensureSchemaExists = async (args: {
      core: Awaited<ReturnType<DbSliceState['db']['getConnector']>>;
      schema?: string;
      database?: string;
    }): Promise<void> => {
      const {core, schema, database} = args;
      if (!schema) {
        return;
      }
      if (database) {
        await core.query(
          `CREATE SCHEMA IF NOT EXISTS ${escapeId(database)}.${escapeId(schema)}`,
        );
        return;
      }
      await core.query(`CREATE SCHEMA IF NOT EXISTS ${escapeId(schema)}`);
    };
    /**
     * Returns `sql` as a single statement that is safe to wrap in parentheses,
     * or throws. DuckDB must be able to parse it on its own, so it cannot close
     * the wrapping parenthesis and append statements.
     */
    const getMaterializableQuery = async (
      sql: string,
      signal?: AbortSignal,
    ): Promise<string> => {
      signal?.throwIfAborted();
      const {precedingStatements, lastStatement} = separateLastStatement(sql);
      if (precedingStatements.length > 0) {
        throw new Error('Query must contain exactly one statement');
      }
      const parsed = await get().db.sqlSelectToJson(lastStatement, {signal});
      signal?.throwIfAborted();
      // DuckDB parses dynamic PIVOT queries but cannot serialize them, so check
      // their text instead. This also matches words in strings and comments:
      // telling those apart here could be fooled into missing a real one.
      const isDynamicPivot =
        parsed.error &&
        parsed.error_type === 'not implemented' &&
        /\bpivot(?:_wider)?\b/i.test(lastStatement);
      if (isDynamicPivot) {
        const word = DATA_MODIFYING_WORD.exec(lastStatement)?.[0];
        if (word) {
          throw new Error(
            `Cannot check that this PIVOT query only reads data, because it contains the word "${word}". List the pivoted values with PIVOT ... ON ... IN (...), or remove the word.`,
          );
        }
      } else if (!isReadOnlySqlSelect(parsed)) {
        throw new Error(
          (parsed.error && parsed.error_message) ||
            'Query must be a valid SELECT statement',
        );
      }
      return lastStatement;
    };
    const resolveMaterializationTarget = async (args: {
      relationName: string;
      schema?: string;
      database?: string;
    }): Promise<string> => {
      const {relationName, schema, database} = args;
      const core = await get().db.getConnector();
      const strategy = get().db.config.coreMaterialization.strategy;

      if (strategy === 'schema') {
        const schemaName =
          schema ?? get().db.config.coreMaterialization.schemaName;
        await ensureSchemaExists({core, schema: schemaName, database});
        return getRawSqlTableReference(
          get().db.qualifyTableName({
            database,
            schema: schemaName,
            table: relationName,
          }),
        );
      }

      const attachedName =
        database ?? get().db.config.coreMaterialization.attachedDatabaseName;
      // Strict ephemeral default: keep external materialized data in an attached
      // in-memory database scoped to runtime process.
      await ensureAttachedDatabase(core, attachedName);
      const schemaName = schema ?? 'main';
      await ensureSchemaExists({
        core,
        schema: schemaName,
        database: attachedName,
      });
      return getRawSqlTableReference(
        get().db.qualifyTableName({
          database: attachedName,
          schema: schemaName,
          table: relationName,
        }),
      );
    };
    const materializeArrowResult = async (args: {
      table: arrow.Table;
      relationName: string;
      schema?: string;
      database?: string;
    }): Promise<string> => {
      const {table, relationName, schema, database} = args;
      const core = await get().db.getConnector();
      if (!hasLoadArrow(core)) {
        throw new Error(
          'Core DuckDB connector does not support Arrow materialization',
        );
      }
      const qualified = await resolveMaterializationTarget({
        relationName,
        schema,
        database,
      });
      try {
        await core.loadArrow(table, qualified);
      } catch (error) {
        if (!isUnsupportedArrowUploadError(error)) {
          throw error;
        }
        // WS connectors cannot upload Arrow buffers; degrade gracefully to SQL
        // object ingestion so materialization still succeeds.
        await core.loadObjects(toObjectRows(table), qualified, {replace: true});
      }
      return qualified;
    };
    const materializeArrowStreamResult = async (args: {
      stream: AsyncIterable<Uint8Array>;
      relationName: string;
      schema?: string;
      database?: string;
    }): Promise<string> => {
      const {stream, relationName, schema, database} = args;
      const core = await get().db.getConnector();
      if (!hasLoadArrow(core)) {
        throw new Error(
          'Core DuckDB connector does not support Arrow materialization',
        );
      }
      const qualified = await resolveMaterializationTarget({
        relationName,
        schema,
        database,
      });
      let isFirstChunk = true;
      for await (const ipcChunk of stream) {
        const chunkTable = await decodeArrowIpcChunk(ipcChunk);
        if (chunkTable.numRows === 0) {
          continue;
        }
        if (isFirstChunk) {
          await materializeArrowResult({
            table: chunkTable,
            relationName,
            schema,
            database,
          });
          isFirstChunk = false;
          continue;
        }
        const tempChunkTable = `__sqlrooms_stream_chunk_${Date.now().toString(36)}_${Math.random()
          .toString(36)
          .slice(2, 8)}`;
        try {
          try {
            await core.loadArrow(chunkTable, tempChunkTable);
          } catch (error) {
            if (!isUnsupportedArrowUploadError(error)) {
              throw error;
            }
            await core.loadObjects(toObjectRows(chunkTable), tempChunkTable, {
              replace: true,
            });
          }
          await core.query(
            `INSERT INTO ${qualified} SELECT * FROM ${escapeId(tempChunkTable)}`,
          );
        } finally {
          await core.query(`DROP TABLE IF EXISTS ${escapeId(tempChunkTable)}`);
        }
      }
      if (isFirstChunk) {
        await core.query(
          `CREATE OR REPLACE TABLE ${qualified} AS SELECT * FROM (SELECT 1 AS __sqlrooms_empty__) WHERE FALSE`,
        );
      }
      return qualified;
    };

    // Connectors evicted from the registry are destroyed, but only after the
    // queries and catalog calls already running on them have finished.
    const connectorUsage = new WeakMap<DbConnector, number>();
    const retiredConnectors = new WeakSet<DbConnector>();
    const destroyConnector = (connector: DbConnector) => {
      connector.destroy().catch((error: unknown) => {
        console.warn('Failed to destroy evicted connector', error);
      });
    };
    const retireConnector = (connector: DbConnector | undefined) => {
      if (!connector) return;
      // Never destroy an instance that is still owned elsewhere: registered
      // under another ID, or the core DuckDB connector (db.connector).
      const stillOwned =
        connector === get().db.connector ||
        Object.values(get().db.connectors.connectors).includes(connector);
      if (stillOwned) return;
      if ((connectorUsage.get(connector) ?? 0) > 0) {
        retiredConnectors.add(connector);
      } else {
        destroyConnector(connector);
      }
    };
    const withConnector = async <T>(
      connector: DbConnector,
      fn: () => Promise<T>,
    ): Promise<T> => {
      connectorUsage.set(connector, (connectorUsage.get(connector) ?? 0) + 1);
      try {
        return await fn();
      } finally {
        const remaining = (connectorUsage.get(connector) ?? 1) - 1;
        connectorUsage.set(connector, remaining);
        if (remaining === 0 && retiredConnectors.delete(connector)) {
          // Recheck: it may have been registered again while busy.
          retireConnector(connector);
        }
      }
    };

    const runQuery = async (
      request: QueryExecutionRequest,
    ): Promise<QueryExecutionResult> => {
      const queryType = request.queryType ?? 'arrow';
      const config = get().db.config;
      const connectionId = request.connectionId ?? config.coreConnectionId;
      const connection = config.connections[connectionId];
      if (!connection) {
        throw new Error(`Unknown connection: ${connectionId}`);
      }
      if (!isConnectionAvailable(connection, get().db.connectors.diagnostics)) {
        throw new Error(`Connection ${connectionId} is unavailable`);
      }

      const engineId = connection.engineId;
      const connector = get().db.connectors.connectors[connectionId];
      const currentRuntime = config.currentRuntime;
      const needsBridge =
        connection.requiresBridge ||
        !isRuntimeCompatible(currentRuntime, connection.runtimeSupport);

      if (connectionId === config.coreConnectionId) {
        const core = await get().db.getConnector();
        if (queryType === 'exec') {
          const execHandle = core.execute(request.sql, {
            signal: request.signal,
          });
          await execHandle;
          return {connectionId, engineId, materialized: false, execHandle};
        }
        if (queryType === 'json') {
          const jsonHandle = core.queryJson<Record<string, unknown>>(
            request.sql,
            {
              signal: request.signal,
            },
          );
          const jsonData = await jsonHandle;
          return {connectionId, engineId, materialized: false, jsonData};
        }
        const shouldMaterialize = request.materialize === true;
        if (shouldMaterialize) {
          const query = await getMaterializableQuery(
            request.sql,
            request.signal,
          );
          const relationName =
            request.materializedName || `ext_${Date.now().toString(36)}`;
          const qualifiedRelation = await resolveMaterializationTarget({
            relationName,
            schema: request.materializedSchema,
            database: request.materializedDatabase,
          });
          await core.query(
            `CREATE OR REPLACE TABLE ${qualifiedRelation} AS (\n${query}\n)`,
            {
              signal: request.signal,
            },
          );
          return {
            connectionId,
            engineId,
            materialized: true,
            relationName: qualifiedRelation,
          };
        }
        const arrowHandle = core.query(request.sql, {signal: request.signal});
        const arrowTable = await arrowHandle;
        return {connectionId, engineId, materialized: false, arrowTable};
      }

      if (needsBridge) {
        const bridgeId = connection.bridgeId;
        const bridge: DbBridge | undefined = bridgeId
          ? get().db.connectors.bridges[bridgeId]
          : undefined;
        if (!bridge) {
          throw new Error(
            `Connection ${connectionId} requires bridge but no bridge configured`,
          );
        }
        if (queryType === 'exec' || queryType === 'json') {
          const bridgeResult = await bridge.executeQuery({
            connectionId,
            sql: request.sql,
            queryType: queryType === 'exec' ? 'exec' : 'json',
            signal: request.signal,
          });
          return {
            connectionId,
            engineId,
            materialized: false,
            jsonData: bridgeResult.jsonData,
          };
        }
        const shouldMaterialize = request.materialize !== false;
        const relationName =
          request.materializedName || `ext_${Date.now().toString(36)}`;
        if (shouldMaterialize && bridge.fetchArrowStream) {
          const stream = bridge.fetchArrowStream({
            connectionId,
            sql: request.sql,
            signal: request.signal,
            chunkRows: 5000,
          });
          const qualifiedRelation = await materializeArrowStreamResult({
            stream,
            relationName,
            schema: request.materializedSchema,
            database: request.materializedDatabase,
          });
          return {
            connectionId,
            engineId,
            materialized: true,
            relationName: qualifiedRelation,
          };
        }
        const arrowTable = await bridge.fetchArrow({
          connectionId,
          sql: request.sql,
          signal: request.signal,
        });
        if (!shouldMaterialize) {
          return {connectionId, engineId, materialized: false, arrowTable};
        }
        const qualifiedRelation = await materializeArrowResult({
          table: arrowTable,
          relationName,
          schema: request.materializedSchema,
          database: request.materializedDatabase,
        });
        return {
          connectionId,
          engineId,
          materialized: true,
          relationName: qualifiedRelation,
          arrowTable,
        };
      }

      if (!connector) {
        throw new Error(
          `No connector registered for connection ${connectionId}`,
        );
      }
      return withConnector(connector, async () => {
        if (queryType === 'exec') {
          const execHandle = connector.execute(request.sql, {
            signal: request.signal,
          });
          await execHandle;
          return {connectionId, engineId, materialized: false, execHandle};
        }
        if (queryType === 'json') {
          const jsonHandle = connector.queryJson<Record<string, unknown>>(
            request.sql,
            {
              signal: request.signal,
            },
          );
          const jsonData = await jsonHandle;
          return {connectionId, engineId, materialized: false, jsonData};
        }
        const arrowHandle = connector.query(request.sql, {
          signal: request.signal,
        });
        const arrowTable = await arrowHandle;
        const shouldMaterialize = request.materialize !== false;
        if (!shouldMaterialize) {
          return {connectionId, engineId, materialized: false, arrowTable};
        }
        const relationName =
          request.materializedName || `ext_${Date.now().toString(36)}`;
        const qualifiedRelation = await materializeArrowResult({
          table: arrowTable,
          relationName,
          schema: request.materializedSchema,
          database: request.materializedDatabase,
        });
        return {
          connectionId,
          engineId,
          materialized: true,
          relationName: qualifiedRelation,
          arrowTable,
        };
      });
    };

    return {
      db: {
        ...duckDbSlice.db,
        config: initialConfig,
        setConfig: (config) => {
          set((state) =>
            produce(state, (draft) => {
              draft.db.config = config;
            }),
          );
        },
        connectors: {
          connectors: {},
          diagnostics: props?.diagnostics ?? [],
          setDiagnostics: (diagnostics) => {
            set((state) =>
              produce(state, (draft) => {
                draft.db.connectors.diagnostics = diagnostics;
              }),
            );
          },
          bridges: {},
          registerConnection: (connection: DbConnection) => {
            const {config: dbConfig} = get().db;
            const existing = dbConfig.connections[connection.id];
            if (
              !connection.isCore &&
              (existing?.isCore || connection.id === dbConfig.coreConnectionId)
            ) {
              throw new Error(
                `Cannot replace core connection ${connection.id} with a non-core definition`,
              );
            }
            // A cached direct connector was built from the previous definition;
            // drop it when the definition changes so it can't run stale config.
            const definitionChanged =
              existing !== undefined && !isSameJsonValue(existing, connection);
            const evicted = definitionChanged
              ? get().db.connectors.connectors[connection.id]
              : undefined;
            set((state) =>
              produce(state, (draft) => {
                draft.db.config.connections[connection.id] = connection;
                if (definitionChanged) {
                  delete draft.db.connectors.connectors[connection.id];
                }
              }),
            );
            retireConnector(evicted);
          },
          removeConnection: (connectionId: string) => {
            const evicted = get().db.connectors.connectors[connectionId];
            set((state) =>
              produce(state, (draft) => {
                delete draft.db.config.connections[connectionId];
                delete draft.db.connectors.connectors[connectionId];
              }),
            );
            retireConnector(evicted);
          },
          registerConnector: (connectionId: string, connector: DbConnector) => {
            const previous = get().db.connectors.connectors[connectionId];
            set((state) =>
              produce(state, (draft) => {
                draft.db.connectors.connectors[connectionId] = connector;
              }),
            );
            if (previous !== connector) retireConnector(previous);
          },
          registerBridge: (bridge: DbBridge) => {
            set((state) =>
              produce(state, (draft) => {
                draft.db.connectors.bridges[bridge.id] = bridge;
              }),
            );
          },
          listConnections: () => Object.values(get().db.config.connections),
          testConnection: async (connectionId: string) => {
            const connection = get().db.config.connections[connectionId];
            if (!connection) return false;
            if (
              !isConnectionAvailable(
                connection,
                get().db.connectors.diagnostics,
              )
            )
              return false;
            if (connection.id === get().db.config.coreConnectionId) return true;
            const connector = get().db.connectors.connectors[connectionId];
            if (connector) {
              try {
                await withConnector(connector, () => connector.initialize());
                return true;
              } catch {
                return false;
              }
            }
            if (connection.bridgeId) {
              const bridge = get().db.connectors.bridges[connection.bridgeId];
              if (!bridge) return false;
              return bridge.testConnection(connectionId);
            }
            return false;
          },
          listCatalog: async (
            connectionId?: string,
          ): Promise<CatalogEntry[]> => {
            const ids = connectionId
              ? [connectionId]
              : Object.keys(get().db.config.connections);
            const entries: CatalogEntry[] = [];

            for (const id of ids) {
              const connection = get().db.config.connections[id];
              if (!connection) continue;
              if (
                !isConnectionAvailable(
                  connection,
                  get().db.connectors.diagnostics,
                )
              )
                continue;
              if (id === get().db.config.coreConnectionId) {
                const tables = await get().db.loadTableSchemas();
                entries.push({
                  connectionId: id,
                  engineId: connection.engineId,
                  databases: [],
                  schemas: [],
                  tables: tables.map((t) => ({
                    database: t.table.database,
                    schema: t.table.schema,
                    table: t.table.table,
                    isView: t.isView,
                  })),
                });
                continue;
              }
              const connector = get().db.connectors.connectors[id];
              if (
                connector?.listDatabases ||
                connector?.listSchemas ||
                connector?.listTables
              ) {
                // Track each call separately so one rejection doesn't release
                // the connector while the others are still running.
                const [databases, schemas, tables] = await Promise.all([
                  withConnector(
                    connector,
                    async () => (await connector.listDatabases?.()) ?? [],
                  ),
                  withConnector(
                    connector,
                    async () => (await connector.listSchemas?.()) ?? [],
                  ),
                  withConnector(
                    connector,
                    async () => (await connector.listTables?.()) ?? [],
                  ),
                ]);
                entries.push({
                  connectionId: id,
                  engineId: connection.engineId,
                  databases,
                  schemas,
                  tables,
                });
                continue;
              }
              if (connection.bridgeId) {
                const bridge = get().db.connectors.bridges[connection.bridgeId];
                if (bridge) {
                  const catalog = await bridge.listCatalog(id);
                  entries.push({
                    connectionId: id,
                    engineId: connection.engineId,
                    databases: catalog.databases,
                    schemas: catalog.schemas,
                    tables: catalog.tables,
                  });
                }
              }
            }
            return entries;
          },
          runQuery,
        },
      },
    };
  });
}

type RoomStateWithDb = DbRootState;

export function useStoreWithDb<T>(selector: (state: RoomStateWithDb) => T): T {
  return useBaseRoomStore<RoomStateWithDb, T>(selector);
}
