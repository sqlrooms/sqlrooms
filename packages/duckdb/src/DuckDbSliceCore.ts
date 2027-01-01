import {
  createDbSchemaTrees,
  DataTable,
  DbSchemaNode,
  DuckDbConnector,
  escapeVal,
  getColValAsNumber,
  getRawSqlTableReference,
  getTableIdentity,
  isQualifiedTableName,
  isReadOnlySqlSelect,
  joinStatements,
  makeQualifiedTableName,
  parseQualifiedSqlIdentifier,
  QualifiedTableName,
  QueryHandle,
  separateLastStatement,
  type QueryOptions,
} from '@sqlrooms/duckdb-core';
import {
  BaseRoomStoreState,
  createSlice,
  registerCommandsForOwner,
  RoomCommand,
  unregisterCommandsForOwner,
} from '@sqlrooms/room-store/core';
import * as arrow from 'apache-arrow';
import deepEquals from 'fast-deep-equal';
import {produce} from 'immer';
import {z} from 'zod';
import type {StateCreator} from 'zustand/vanilla';
import {
  createWasmDuckDbConnector,
  isWasmDuckDbConnector,
} from './connectors/createDuckDbConnector';
import {createWasmTempObjectError} from './connectors/WasmDuckDbConnector';
import {
  loadSchemaCatalog,
  LoadSchemaCatalogFilterFunction,
  filterSchemaCatalog,
  loadTableSchemas,
  LoadTableSchemasFilter,
  LoadTableSchemasFilterFunction,
  SchemaCatalogFilterEntry,
} from './loadTableSchemas';
import {isHiddenCatalogName} from './hiddenNames';

const DUCKDB_COMMAND_OWNER = '@sqlrooms/duckdb';

/**
 * Default predicate: which tables/schemas/databases appear in the data source panel.
 * Hides `__sqlrooms*` names and DuckDB's `temp` database.
 */
export const defaultLoadTableSchemasFilter: LoadTableSchemasFilterFunction = (
  table: QualifiedTableName,
): boolean => !isHiddenCatalogName(table);

/**
 * Factory returning {@link defaultLoadTableSchemasFilter}.
 * Hides `__sqlrooms*` names and DuckDB's `temp` database.
 * A custom {@link CreateDuckDbSliceProps.loadTableSchemasFilter} replaces this
 * default; it receives the default as its third argument to build on.
 */
export function createDefaultLoadTableSchemasFilter(): LoadTableSchemasFilterFunction {
  return defaultLoadTableSchemasFilter;
}

/**
 * Default catalog visibility predicate for the data source panel.
 * Hides SQLRooms internal objects and DuckDB's temporary database catalog.
 */
export const defaultLoadSchemaCatalogFilter: LoadSchemaCatalogFilterFunction = (
  entry,
): boolean => {
  switch (entry.type) {
    case 'database':
      return !isHiddenCatalogName({database: entry.database});
    case 'schema':
      return !isHiddenCatalogName({
        database: entry.database,
        schema: entry.schema,
      });
    case 'table':
      return defaultLoadTableSchemasFilter(entry.table);
  }
};

const showAllCatalogEntries: LoadSchemaCatalogFilterFunction = () => true;

const DropTableCommandInput = z.object({
  tableName: z.string().describe('Name of the table to drop.'),
});
type DropTableCommandInput = z.infer<typeof DropTableCommandInput>;

const CreateTableFromQueryCommandInput = z.object({
  tableName: z.string().describe('Name of the table or view to create.'),
  query: z.string().describe('SQL query used to populate the table/view.'),
  replace: z
    .boolean()
    .optional()
    .default(true)
    .describe('Whether to replace existing table/view with the same name.'),
  view: z
    .boolean()
    .optional()
    .default(false)
    .describe('Whether to create a view instead of a table.'),
  temp: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      'Whether to create a temporary object. Not supported with the DuckDB-Wasm connector.',
    ),
  allowMultipleStatements: z
    .boolean()
    .optional()
    .default(false)
    .describe('Allow multiple SQL statements where the final one is SELECT.'),
});

type CreateTableFromQueryCommandInput = z.infer<
  typeof CreateTableFromQueryCommandInput
>;

/**
 * State and actions for the DuckDB slice
 */
export type DuckDbSliceState = {
  db: {
    /**
     * The DuckDB connector instance
     */
    connector: DuckDbConnector;
    /**
     * @deprecated We shouldn't limit the schema to a single one.
     */
    schema: string;

    currentSchema: string | undefined;
    currentDatabase: string | undefined;

    /**
     * Create a context-aware qualified table name.
     *
     * String inputs are treated as table identifier names, not SQL references;
     * use findTable() when resolving an existing table reference.
     */
    qualifyTableName(
      tableName: string | QualifiedTableNameInput,
    ): QualifiedTableName;

    /**
     * Cache of refreshed table schemas
     */
    tables: DataTable[];
    /**
     * Cache of row counts for tables
     */
    tableRowCounts: {[tableName: string]: number};
    /**
     * Cache of schema trees for tables
     */
    schemaTrees?: DbSchemaNode[];
    /**
     * Cache of currently running query handles.
     * This is only used for running queries to deduplicate them (especially for useSql),
     * the cache is cleared when the query is completed.
     */
    queryCache: {[key: string]: QueryHandle};
    /**
     * Whether the table schemas are being refreshed
     */
    isRefreshingTableSchemas: boolean;
    /**
     * Monotonic counter incremented once per successful schema refresh, even
     * when the loaded metadata is unchanged (for example after an `UPDATE`).
     * Writes that do not refresh, such as `createTableFromQuery()` or direct
     * connector queries, must be followed by `refreshTableSchemas()`.
     * Pass this to `useSql({query, version: dataVersion})` or subscribe to it
     * to react to table data updates.
     *
     * It counts refreshes, not data changes: a refresh with no write, such as
     * the one at startup, also increments it. Do not write and refresh, or
     * call `refreshTableSchemas()`, in response to a change of this value;
     * that loops forever.
     */
    dataVersion: number;

    /**
     * Set a new DuckDB connector
     */
    setConnector: (connector: DuckDbConnector) => void;

    /**
     * Initialize the connector (creates a WasmDuckDbConnector if none exists)
     */
    initialize: () => Promise<void>;

    /**
     * Close and clean up the connector
     */
    destroy: () => Promise<void>;

    /**
     * Add a table to the room.
     * @param tableName - The name of the table to add.
     * @param data - The data to add to the table: an arrow table or an array of records.
     * @returns A promise that resolves to the table that was added, after the
     * refresh that lists it in `db.tables` has finished. `db.tables` does not
     * list the table when `loadTableSchemasFilter` hides it. If that refresh
     * fails, the table exists in the database but is not listed until a later
     * refresh succeeds.
     */
    addTable(
      tableName: string | QualifiedTableName,
      data: arrow.Table | Record<string, unknown>[],
    ): Promise<DataTable>;

    /**
     * Load the schemas of the tables in the database.
     */
    loadTableSchemas(filter?: LoadTableSchemasFilter): Promise<DataTable[]>;

    /**
     * @deprecated Use findTable instead
     */
    getTable(tableName: string): DataTable | undefined;

    /**
     * @internal Avoid using this directly, it's for internal use.
     */
    setTableRowCount(
      tableName: string | QualifiedTableName,
      rowCount: number,
    ): void;

    /**
     * Find a table by reference in the last refreshed table schemas.
     * String references are parsed as SQL identifiers, so dots separate
     * database/schema/table segments unless quoted. If no schema or database is
     * provided, the table is resolved in the current schema and database from
     * the last schema refresh.
     * @param tableName - The table reference to find.
     * @returns The table or undefined if not found.
     */
    findTable(tableName: string | QualifiedTableName): DataTable | undefined;

    /**
     * @deprecated Use findTable instead
     */
    findTableByName(
      tableName: string | QualifiedTableName,
    ): DataTable | undefined;

    /**
     * Refresh table schemas from the database.
     *
     * A call made while a refresh is running waits for the next one, so the
     * result reflects every write made before the call. Calls made during the
     * same refresh share that next one.
     * @returns A promise that resolves to the updated tables, or to `[]` when
     * the refresh this call waited for failed. The error is reported through
     * `captureException`.
     */
    refreshTableSchemas(): Promise<DataTable[]>;
    /**
     * Get the connector. If it's not initialized, it will be initialized.
     */
    getConnector: () => Promise<DuckDbConnector>;

    /**
     * @deprecated Use .loadTableRowCount() instead
     */
    getTableRowCount: (table: string, schema?: string) => Promise<number>;

    /**
     * Load the row count of a table
     */
    loadTableRowCount: (
      tableName: string | QualifiedTableName,
    ) => Promise<number>;

    /**
     * Execute a query with query handle (not result) caching and deduplication
     * @param query - The SQL query to execute
     * @param version - Only running queries with the same version are
     *   deduplicated. Change it to re-run a query whose data has changed.
     * @returns The QueryHandle for the query or null if disabled
     */
    executeSql: (
      query: string,
      version?: number,
    ) => Promise<QueryHandle | null>;

    /**
     * @deprecated Use .tables or .loadTableSchemas() instead
     */
    getTables: (schema?: string) => Promise<string[]>;

    /**
     * @deprecated Use .loadTableSchemas() instead
     */
    getTableSchema: (
      tableName: string,
      schema?: string,
    ) => Promise<DataTable | undefined>;

    /**
     * @deprecated Use .tables or .loadTableSchemas() instead
     */
    getTableSchemas: (schema?: string) => Promise<DataTable[]>;

    /**
     * Check if a table exists
     */
    checkTableExists: (
      tableName: string | QualifiedTableName,
    ) => Promise<boolean>;

    /**
     * Delete a table or view with optional schema and database.
     * @param tableName - The name of the relation to delete (qualified or plain)
     */
    dropRelation: (tableName: string | QualifiedTableName) => Promise<void>;

    /**
     * Delete a table with optional schema and database.
     * @param tableName - The name of the table to delete (qualified or plain)
     */
    dropTable: (tableName: string | QualifiedTableName) => Promise<void>;

    /**
     * Create a table or view from a query.
     * @param tableName - The name of the table/view to create.
     * @param query - The query to create the table/view from.
     * @param options - Creation options.
     * @returns The table/view name and rowCount (undefined for views).
     */
    createTableFromQuery: (
      tableName: string | QualifiedTableName,
      query: string,
      options?: {
        replace?: boolean;
        /**
         * Create a temporary table/view. Rejected with the Wasm connector:
         * temp objects exist only on the connection that created them, and
         * that connector runs each query on its own connection.
         */
        temp?: boolean;
        view?: boolean;
        allowMultipleStatements?: boolean;
        abortSignal?: AbortSignal;
      },
    ) => Promise<{
      tableName: string | QualifiedTableName;
      rowCount: number | undefined;
    }>;

    /**
     * Parse a SQL SELECT statement to JSON
     * @param sql - The SQL SELECT statement to parse.
     * @param options - Optional abort signal.
     * @returns A promise that resolves to the parsed JSON.
     */
    sqlSelectToJson: (
      sql: string,
      options?: QueryOptions,
    ) => Promise<
      | {
          error: true;
          error_type: string;
          error_message: string;
          error_subtype: string;
          position: string;
        }
      | {
          error: false;
          statements: {
            node: {
              from_table: {
                alias: string;
                show_type: string;
                table_name: string;
              };
              select_list: Record<string, unknown>[];
              type: string;
            };
          }[];
        }
    >;
  };
};

type QualifiedTableNameInput = Pick<
  QualifiedTableName,
  'database' | 'schema' | 'table' | 'defaultDatabase'
>;

export type CreateDuckDbSliceProps = {
  connector?: DuckDbConnector;
  /**
   * Optional selectable-table filter for `db.tables` and `loadTableSchemas`.
   * Receives catalog metadata, including `isView`, as its second argument.
   * An independent catalog filter may retain entries in `db.schemaTrees`.
   * Defaults to {@link defaultLoadTableSchemasFilter}. A custom filter
   * replaces the default; to keep hiding `__sqlrooms*` names and the `temp`
   * database, build on the default it receives as the third argument:
   * `(table, metadata, defaultFilter) => defaultFilter(table, metadata) && ...`.
   * `null` disables filtering.
   */
  loadTableSchemasFilter?:
    | ((
        table: QualifiedTableName,
        metadata: DataTable | undefined,
        defaultFilter: LoadTableSchemasFilterFunction,
      ) => boolean)
    | null;
  /**
   * Optional catalog visibility filter for `db.schemaTrees` (the data source
   * panel). When omitted, `loadTableSchemasFilter` applies to table entries and
   * databases/schemas use {@link defaultLoadSchemaCatalogFilter}. A custom
   * catalog filter replaces that; its third argument is what the catalog would
   * show without it (the table filter for table entries, the default for
   * databases and schemas), so build on it to keep the existing hiding:
   * `(entry, metadata, defaultFilter) => defaultFilter(entry, metadata) && ...`.
   * With `loadTableSchemasFilter: null`, that default keeps every entry.
   * `null` disables filtering.
   */
  loadSchemaCatalogFilter?:
    | ((
        entry: SchemaCatalogFilterEntry,
        metadata: DataTable | undefined,
        defaultFilter: LoadSchemaCatalogFilterFunction,
      ) => boolean)
    | null;
};

/**
 * Create a DuckDB slice for managing the connector
 */
export function createDuckDbSlice({
  connector = createWasmDuckDbConnector(),
  loadTableSchemasFilter: customTableFilter,
  loadSchemaCatalogFilter: customCatalogFilter,
}: CreateDuckDbSliceProps = {}): StateCreator<DuckDbSliceState> {
  // Hand custom filters the defaults as their third argument to build on.
  const loadTableSchemasFilter: LoadTableSchemasFilterFunction | null =
    customTableFilter === undefined
      ? defaultLoadTableSchemasFilter
      : customTableFilter &&
        ((table, metadata) =>
          customTableFilter(table, metadata, defaultLoadTableSchemasFilter));
  // What the catalog shows without a custom catalog filter: the table filter
  // for table entries, the default for databases and schemas.
  const fallbackSchemaCatalogFilter: LoadSchemaCatalogFilterFunction | null =
    loadTableSchemasFilter &&
    ((entry, metadata) =>
      entry.type === 'table'
        ? loadTableSchemasFilter(entry.table, metadata)
        : defaultLoadSchemaCatalogFilter(entry));
  // A custom catalog filter builds on that fallback, so adding a schema rule
  // cannot bring back tables that the table filter hides.
  const effectiveSchemaCatalogFilter: LoadSchemaCatalogFilterFunction | null =
    customCatalogFilter === undefined
      ? fallbackSchemaCatalogFilter
      : customCatalogFilter &&
        ((entry, metadata) =>
          customCatalogFilter(
            entry,
            metadata,
            fallbackSchemaCatalogFilter ?? showAllCatalogEntries,
          ));
  return createSlice<DuckDbSliceState, BaseRoomStoreState & DuckDbSliceState>(
    (set, get, store) => {
      // The refresh pass in flight, and the one that starts when it settles.
      let refreshPass: Promise<DataTable[]> | null = null;
      let queuedRefreshPass: Promise<DataTable[]> | null = null;

      /**
       * One refresh pass: load the catalog and commit it to the store. Each
       * pass commits and settles on its own, so a pass that fails cannot
       * change what the callers of another pass get.
       */
      const runRefreshPass = async (): Promise<DataTable[]> => {
        try {
          const connector = await get().db.getConnector();
          const result = await connector.query(
            `SELECT current_schema() AS schema, current_database() AS database`,
          );
          const currentSchemaValue = result.getChild('schema')?.get(0);
          const currentDatabaseValue = result.getChild('database')?.get(0);
          const currentSchema =
            currentSchemaValue == null ? undefined : String(currentSchemaValue);
          const currentDatabase =
            currentDatabaseValue == null
              ? undefined
              : String(currentDatabaseValue);
          set((state) =>
            produce(state, (draft) => {
              draft.db.currentSchema = currentSchema;
              draft.db.currentDatabase = currentDatabase;
            }),
          );
          const schemasWithTables = await loadSchemaCatalog(connector, {
            defaultDatabase: currentDatabase,
          });

          const newTables = schemasWithTables
            .flatMap((s) => s.tables)
            .filter((table) =>
              loadTableSchemasFilter
                ? loadTableSchemasFilter(table.table, table)
                : true,
            );
          const currentTables = get().db.tables;
          const currentSchemaTrees = get().db.schemaTrees;
          const newSchemaTrees = createDbSchemaTrees(
            filterSchemaCatalog(
              schemasWithTables,
              effectiveSchemaCatalogFilter,
            ),
          );

          const tablesOrTreesChanged =
            !deepEquals(newTables, currentTables) ||
            !deepEquals(newSchemaTrees, currentSchemaTrees);

          set((state) =>
            produce(state, (draft) => {
              if (tablesOrTreesChanged) {
                draft.db.tables = newTables;
                draft.db.schemaTrees = newSchemaTrees;
              }
              draft.db.dataVersion += 1;
            }),
          );
          // The store keeps its objects when nothing changed; return those.
          return get().db.tables;
        } catch (err) {
          get().room.captureException(err);
          return [];
        } finally {
          // Go idle, unless a queued pass takes over once this one settles.
          // Until then `refreshPass` stays set, so new calls join that pass.
          if (!queuedRefreshPass) refreshPass = null;
          set((state) =>
            produce(state, (draft) => {
              draft.db.isRefreshingTableSchemas = queuedRefreshPass !== null;
            }),
          );
        }
      };

      const startRefreshPass = (): Promise<DataTable[]> => {
        // `refreshPass` is set before the flag, so a store listener that sees
        // the flag and asks for a refresh queues behind this pass and does
        // not start a second one next to it.
        refreshPass = Promise.resolve().then(runRefreshPass);
        try {
          set((state) =>
            produce(state, (draft) => {
              draft.db.isRefreshingTableSchemas = true;
            }),
          );
        } catch (err) {
          // A listener threw. The pass is already scheduled, so its callers
          // still get its result.
          get().room.captureException(err);
        }
        return refreshPass;
      };

      const startQueuedRefreshPass = (): Promise<DataTable[]> => {
        queuedRefreshPass = null;
        return startRefreshPass();
      };

      const parseTableReferenceParts = (
        tableName: string,
      ): QualifiedTableNameInput => {
        const parsed = parseQualifiedSqlIdentifier(tableName);
        return parsed?.table
          ? {
              database: parsed.database,
              schema: parsed.schema,
              table: parsed.table,
            }
          : {table: tableName};
      };

      /**
       * Internal helper to load a table schema by exact name, bypassing the visibility filter.
       * Used when performing exact lookups (e.g., checking if a specific table exists).
       */
      const loadTableSchemaByName = async (
        tableName: string | QualifiedTableName,
      ): Promise<DataTable | undefined> => {
        const tableNameParts =
          typeof tableName === 'string'
            ? parseTableReferenceParts(tableName)
            : tableName;
        const qualifiedName = get().db.qualifyTableName(tableNameParts);
        const connector = await get().db.getConnector();
        const [table] = await loadTableSchemas(connector, {
          database: qualifiedName.database,
          schema: qualifiedName.schema,
          table: qualifiedName.table,
          defaultDatabase: get().db.currentDatabase,
        });
        return table &&
          table.table.table === qualifiedName.table &&
          (!qualifiedName.schema ||
            table.table.schema === qualifiedName.schema) &&
          (!qualifiedName.database ||
            table.table.database === qualifiedName.database)
          ? table
          : undefined;
      };

      const throwIfUnresolvedExplicitDatabaseReference = (
        tableName: string | QualifiedTableName,
        table: DataTable | undefined,
      ) => {
        if (table) {
          return;
        }
        const database =
          typeof tableName === 'string'
            ? parseTableReferenceParts(tableName).database
            : tableName.database;
        if (!database) {
          return;
        }
        const qualifiedName = isQualifiedTableName(tableName)
          ? get().db.qualifyTableName(tableName)
          : get().db.qualifyTableName(parseTableReferenceParts(tableName));
        throw new Error(
          `Relation "${getRawSqlTableReference(qualifiedName)}" not found.`,
        );
      };

      return {
        db: {
          connector, // Will be initialized during init
          schema: 'main', // TODO: remove schema, we should not limit the schema to a single one.
          currentSchema: undefined,
          currentDatabase: undefined,
          isRefreshingTableSchemas: false,
          dataVersion: 0,
          tables: [],
          tableRowCounts: {},
          schemaTrees: undefined,
          queryCache: {},

          qualifyTableName(tableName) {
            const {currentDatabase, currentSchema} = get().db;
            const parts =
              typeof tableName === 'string' ? {table: tableName} : tableName;
            return makeQualifiedTableName({
              database: parts.database ?? currentDatabase,
              schema: parts.schema ?? currentSchema,
              table: parts.table,
              defaultDatabase: parts.defaultDatabase ?? currentDatabase,
            });
          },

          setConnector: (connector: DuckDbConnector) => {
            set(
              produce((state) => {
                state.config.dataSources = [];
                state.db.connector = connector;
              }),
            );
          },

          initialize: async () => {
            await get().db.connector.initialize();
            // No await here, we want to continue initializing the room even
            // if the table schemas are not refreshed yet
            get().db.refreshTableSchemas();
            registerCommandsForOwner(
              store,
              DUCKDB_COMMAND_OWNER,
              createDuckDbCommands(),
            );
          },

          getConnector: async () => {
            await get().db.connector.initialize();
            return get().db.connector;
          },

          destroy: async () => {
            unregisterCommandsForOwner(store, DUCKDB_COMMAND_OWNER);
            // Wait for any in-flight refreshTableSchemas() to finish before
            // destroying the connector. initialize() fires it without await,
            // so it may still be querying the native DuckDB instance; tearing
            // that down mid-flight causes a use-after-free segfault.
            while (refreshPass) {
              try {
                await refreshPass;
              } catch {
                // ignore – we're shutting down
              }
            }
            try {
              if (get().db.connector) {
                await get().db.connector.destroy();
              }
            } catch (err) {
              console.error('Error during DuckDB shutdown:', err);
            }
          },

          /**
           * Creates a table or view from a SQL query.
           * @param tableName - Name of the table/view to create
           * @param query - SQL query (must be a SELECT statement, or multiple statements ending with a SELECT when allowMultipleStatements is true)
           * @param options - Creation options
           * @param options.replace - If true, uses CREATE OR REPLACE (default: true)
           * @param options.temp - If true, creates a temporary table/view (default: false).
           *   Not supported with the Wasm connector, which runs each query on its own
           *   connection; the call rejects instead of creating an unreachable object.
           * @param options.view - If true, creates a view instead of a table (default: false)
           * @param options.allowMultipleStatements - If true, allows multiple statements where preceding statements are executed first and the final SELECT is wrapped in CREATE TABLE/VIEW (default: false)
           * @returns Object with tableName and rowCount (rowCount is undefined for views)
           */
          async createTableFromQuery(
            tableName: string | QualifiedTableName,
            query: string,
            options?: {
              replace?: boolean;
              temp?: boolean;
              view?: boolean;
              allowMultipleStatements?: boolean;
              abortSignal?: AbortSignal;
            },
          ) {
            const {
              replace = true,
              temp = false,
              view = false,
              allowMultipleStatements = false,
              abortSignal,
            } = options || {};

            // For temp tables/views, DuckDB requires the "temp" database
            const baseQualifiedName = get().db.qualifyTableName(tableName);

            const qualifiedName = temp
              ? makeQualifiedTableName({
                  table: baseQualifiedName.table,
                  schema: baseQualifiedName.schema,
                  database: 'temp',
                  defaultDatabase: get().db.currentDatabase,
                })
              : baseQualifiedName;

            const connector = await get().db.getConnector();
            if (temp && isWasmDuckDbConnector(connector)) {
              throw createWasmTempObjectError('createTableFromQuery');
            }

            const {precedingStatements, lastStatement} =
              separateLastStatement(query);

            if (!allowMultipleStatements && precedingStatements.length > 0) {
              throw new Error(
                'Query must contain exactly one statement (set allowMultipleStatements: true to execute multiple statements)',
              );
            }

            // The last statement must be a SELECT
            const parsedQuery = await get().db.sqlSelectToJson(lastStatement, {
              signal: abortSignal,
            });
            if (!isReadOnlySqlSelect(parsedQuery)) {
              throw new Error(
                'Final statement must be a valid SELECT statement',
              );
            }

            // Build CREATE statement with options
            const createKeyword = [
              'CREATE',
              replace ? 'OR REPLACE' : '',
              temp ? 'TEMP' : '',
              view ? 'VIEW' : 'TABLE',
            ]
              .filter(Boolean)
              .join(' ');

            const createStatement = `${createKeyword} ${getRawSqlTableReference(
              qualifiedName,
            )} AS (
              ${lastStatement}
            )`;

            const fullQuery = joinStatements(
              precedingStatements,
              createStatement,
            );
            const result = await connector.query(fullQuery, {
              signal: abortSignal,
            });
            // Views don't have a row count, only tables do
            const rowCount = view ? undefined : getColValAsNumber(result);
            return {tableName, rowCount};
          },

          /**
           * @deprecated Use .tables or .loadTableSchemas() instead
           */
          async getTables(schema) {
            const tableSchemas = await get().db.loadTableSchemas({schema});
            return tableSchemas.map((t) => t.table.table);
          },

          /**
           * @deprecated Use .loadTableSchemas() instead
           */
          async getTableSchema(tableName: string, schema = 'main') {
            const newLocal = await get().db.loadTableSchemas({
              schema,
              table: tableName,
            });
            return newLocal[0];
          },

          /**
           * @deprecated Use .loadTableRowCount() instead
           */
          async getTableRowCount(table, schema = 'main') {
            return get().db.loadTableRowCount(
              get().db.qualifyTableName({table, schema}),
            );
          },

          async loadTableRowCount(tableName: string | QualifiedTableName) {
            const {schema, database, table} =
              typeof tableName === 'string'
                ? get().db.qualifyTableName(parseTableReferenceParts(tableName))
                : get().db.qualifyTableName(tableName);
            const connector = await get().db.getConnector();
            const qualifiedName = get().db.qualifyTableName({
              schema,
              database,
              table,
            });
            const result = await connector.query(
              `SELECT COUNT(*) FROM ${getRawSqlTableReference(qualifiedName)}`,
            );
            return getColValAsNumber(result);
          },

          /**
           * @deprecated Use .loadTableSchemas() instead
           */
          async getTableSchemas(schema) {
            return await get().db.loadTableSchemas({schema});
          },

          async loadTableSchemas(
            filter?: LoadTableSchemasFilter,
          ): Promise<DataTable[]> {
            const connector = await get().db.getConnector();
            return loadTableSchemas(connector, {
              ...filter,
              filterFunction: loadTableSchemasFilter,
              defaultDatabase: get().db.currentDatabase,
            });
          },

          async checkTableExists(tableName: string | QualifiedTableName) {
            const table =
              get().db.findTable(tableName) ??
              (await loadTableSchemaByName(tableName));
            return Boolean(table);
          },

          async dropRelation(tableName): Promise<void> {
            const connector = await get().db.getConnector();
            const table =
              get().db.findTable(tableName) ??
              (await loadTableSchemaByName(tableName));
            throwIfUnresolvedExplicitDatabaseReference(tableName, table);
            const qualifiedTable =
              table?.table ??
              (isQualifiedTableName(tableName)
                ? get().db.qualifyTableName(tableName)
                : get().db.qualifyTableName(
                    parseTableReferenceParts(tableName),
                  ));
            const isView = table?.isView;
            const qualifiedTableReference =
              getRawSqlTableReference(qualifiedTable);
            if (isView) {
              await connector.query(
                `DROP VIEW IF EXISTS ${qualifiedTableReference};`,
              );
            } else {
              await connector.query(
                `DROP TABLE IF EXISTS ${qualifiedTableReference};`,
              );
            }
            get().db.refreshTableSchemas();
          },

          async dropTable(tableName): Promise<void> {
            const connector = await get().db.getConnector();
            const table =
              get().db.findTable(tableName) ??
              (await loadTableSchemaByName(tableName));
            throwIfUnresolvedExplicitDatabaseReference(tableName, table);
            const qualifiedTable =
              table?.table ??
              (isQualifiedTableName(tableName)
                ? get().db.qualifyTableName(tableName)
                : get().db.qualifyTableName(
                    parseTableReferenceParts(tableName),
                  ));

            if (table?.isView) {
              throw new Error(
                `"${getRawSqlTableReference(
                  qualifiedTable,
                )}" is a view. Use dropRelation() to remove views.`,
              );
            }

            await connector.query(
              `DROP TABLE IF EXISTS ${getRawSqlTableReference(
                qualifiedTable,
              )};`,
            );
            get().db.refreshTableSchemas();
          },

          async addTable(tableName, data) {
            const qualifiedName = get().db.qualifyTableName(tableName);

            const {db} = get();
            const tableReference = getRawSqlTableReference(qualifiedName);
            if (data instanceof arrow.Table) {
              // TODO: make sure the table is replaced
              await db.connector.loadArrow(data, tableReference);
            } else {
              await db.connector.loadObjects(data, tableReference, {
                replace: true,
              });
            }
            const newTable = await loadTableSchemaByName(qualifiedName);
            if (!newTable) {
              throw new Error('Failed to add table');
            }
            // The refresh starts after the table exists, so it lists the table
            // unless the table filter hides it or the refresh fails.
            await get().db.refreshTableSchemas();
            // Look up the table that was loaded: `qualifiedName` has no schema
            // before the first refresh.
            return get().db.findTable(newTable.table) ?? newTable;
          },

          async setTableRowCount(tableName, rowCount) {
            const qualifiedName = get().db.qualifyTableName(tableName);
            set((state) =>
              produce(state, (draft) => {
                draft.db.tableRowCounts[getTableIdentity(qualifiedName)] =
                  rowCount;
              }),
            );
          },

          getTable(tableName) {
            return get().db.findTable(tableName);
          },

          findTable(tableName: string | QualifiedTableName) {
            const {currentSchema, currentDatabase, tables} = get().db;
            const findMatchingTable = ({
              table,
              schema,
              database,
            }: Partial<QualifiedTableName>) =>
              table
                ? tables.find(
                    (t) =>
                      t.table.table === table &&
                      (!schema || t.table.schema === schema) &&
                      (!database || t.table.database === database),
                  )
                : undefined;
            const findUniqueMatchingTable = ({
              table,
              schema,
            }: Partial<QualifiedTableName>) => {
              if (!table) return undefined;
              const matches = tables.filter(
                (t) =>
                  t.table.table === table &&
                  (!schema || t.table.schema === schema),
              );
              return matches.length === 1 ? matches[0] : undefined;
            };

            const resolvedTableName =
              typeof tableName === 'string'
                ? (parseQualifiedSqlIdentifier(tableName) ?? {})
                : tableName;
            const {table, schema, database, defaultDatabase} = {
              schema: currentSchema,
              database: currentDatabase,
              ...resolvedTableName,
            };
            const exactMatch = findMatchingTable({table, schema, database});
            if (exactMatch) return exactMatch;
            const isStaleDefaultDatabaseReference =
              typeof tableName !== 'string' &&
              database &&
              defaultDatabase &&
              database === defaultDatabase &&
              database !== currentDatabase;
            if (isStaleDefaultDatabaseReference) {
              return findUniqueMatchingTable({table, schema});
            }
            return undefined;
          },

          findTableByName(tableName: string | QualifiedTableName) {
            return get().db.findTable(tableName);
          },

          async refreshTableSchemas(): Promise<DataTable[]> {
            if (!refreshPass) return startRefreshPass();
            // The pass in flight may have read the catalog before this call,
            // so this call waits for the next pass. Calls made during the
            // same pass share it.
            queuedRefreshPass ??= refreshPass.then(
              startQueuedRefreshPass,
              startQueuedRefreshPass,
            );
            return queuedRefreshPass;
          },

          async sqlSelectToJson(sql: string, options?: QueryOptions) {
            const connector = await get().db.getConnector();
            const parsedQuery = (
              await connector.query(
                `SELECT json_serialize_sql(${escapeVal(sql)})`,
                options,
              )
            )
              .getChildAt(0)
              ?.get(0);
            return JSON.parse(parsedQuery);
          },

          async executeSql(
            query: string,
            version?: number,
          ): Promise<QueryHandle | null> {
            // Create a unique key for this query
            const queryKey = `${version ?? ''}:${query}`;
            const connector = await get().db.getConnector();

            // Check if we already have a cached query for this key
            const existingQuery = get().db.queryCache[queryKey];
            if (existingQuery) {
              return existingQuery;
            }

            const queryHandle = connector.query(query);
            // Cache the query handle immediately
            set((state) =>
              produce(state, (draft) => {
                draft.db.queryCache[queryKey] = queryHandle;
              }),
            );

            queryHandle.result
              .catch(() => {
                // Prevent unhandled promise rejection warnings.
                // Callers handle errors via await/try-catch.
              })
              .finally(() => {
                // remove from cache after completion
                set((state) =>
                  produce(state, (draft) => {
                    delete draft.db.queryCache[queryKey];
                  }),
                );
              });

            return queryHandle;
          },
        },
      };
    },
  );
}

type DuckDbCommandStoreState = BaseRoomStoreState & DuckDbSliceState;

function createDuckDbCommands(): RoomCommand<DuckDbCommandStoreState>[] {
  return [
    {
      id: 'db.refresh-table-schemas',
      name: 'Refresh table schemas',
      description: 'Reload table and schema metadata from DuckDB',
      group: 'Database',
      keywords: ['duckdb', 'database', 'refresh', 'tables', 'schemas'],
      metadata: {
        readOnly: true,
        idempotent: true,
        riskLevel: 'low',
      },
      isEnabled: ({getState}) => !getState().db.isRefreshingTableSchemas,
      execute: async ({getState}) => {
        await getState().db.refreshTableSchemas();
        return {
          success: true,
          commandId: 'db.refresh-table-schemas',
          message: 'Table schemas refreshed.',
        };
      },
    },
    {
      id: 'db.drop-table',
      name: 'Drop relation',
      description: 'Drop a table or view from DuckDB by name',
      group: 'Database',
      keywords: [
        'duckdb',
        'database',
        'drop',
        'table',
        'view',
        'relation',
        'delete',
      ],
      inputSchema: DropTableCommandInput,
      inputDescription: 'Provide a tableName to remove from DuckDB.',
      metadata: {
        readOnly: false,
        idempotent: true,
        riskLevel: 'high',
        requiresConfirmation: true,
      },
      validateInput: async (input, {getState}) => {
        const {tableName} = input as DropTableCommandInput;
        const exists = await getState().db.checkTableExists(tableName);
        if (!exists) {
          throw new Error(`Table "${tableName}" does not exist.`);
        }
      },
      execute: async ({getState}, input) => {
        const {tableName} = input as DropTableCommandInput;
        await getState().db.dropRelation(tableName);
        return {
          success: true,
          commandId: 'db.drop-table',
          message: `Dropped relation "${tableName}".`,
        };
      },
    },
    {
      id: 'db.create-table-from-query',
      name: 'Create table from query',
      description: 'Create a table or view from a SQL query',
      group: 'Database',
      keywords: ['duckdb', 'database', 'create', 'table', 'view', 'query'],
      inputSchema: CreateTableFromQueryCommandInput,
      inputDescription:
        'Provide tableName and query, with optional replace/view/temp flags.',
      metadata: {
        readOnly: false,
        idempotent: false,
        riskLevel: 'medium',
      },
      validateInput: (input) => {
        const {query} = input as CreateTableFromQueryCommandInput;
        if (!query.trim()) {
          throw new Error('Query cannot be empty.');
        }
      },
      execute: async ({getState}, input) => {
        const {tableName, query, replace, view, temp, allowMultipleStatements} =
          input as CreateTableFromQueryCommandInput;
        const result = await getState().db.createTableFromQuery(
          tableName,
          query,
          {
            replace,
            view,
            temp,
            allowMultipleStatements,
          },
        );
        await getState().db.refreshTableSchemas();
        return {
          success: true,
          commandId: 'db.create-table-from-query',
          message: `Created ${view ? 'view' : 'table'} "${tableName}".`,
          data: result,
        };
      },
    },
  ];
}
