import {
  createDbSlice,
  type CreateDbSliceProps,
  DbSliceState,
} from '@sqlrooms/db';
import {
  DataTable,
  DuckDbConnector,
  LoadFileOptions,
  loadDuckDbExtensions,
} from '@sqlrooms/duckdb';
import {
  CreateLayoutSliceProps,
  LayoutSliceState,
  createLayoutSlice,
} from '@sqlrooms/layout';
import {
  BaseRoomConfig,
  DataSource,
  DataSourceTypes,
  DuckDbExtension,
  FileDataSource,
  LayoutConfig,
  SqlQueryDataSource,
  UrlDataSource,
  createDefaultBaseRoomConfig,
  isFileDataSource,
  isSqlQueryDataSource,
  isUrlDataSource,
} from '@sqlrooms/room-config';
import {
  BaseRoomStoreState,
  CommandSliceState,
  CreateBaseRoomSliceProps,
  CreateCommandSliceProps,
  RoomCommand,
  createBaseRoomSlice,
  createCommandSlice,
  isRoomSliceWithInitialize,
  registerCommandsForOwner,
  unregisterCommandsForOwner,
  useBaseRoomStore,
} from '@sqlrooms/room-store';
import {
  ProgressInfo,
  convertToUniqueColumnOrTableName,
  convertToValidColumnOrTableName,
  downloadFileWithMetadata,
  isDownloadFileError,
} from '@sqlrooms/utils';
import {produce} from 'immer';
import {ReactNode} from 'react';
import {z} from 'zod';
import {StateCreator, StoreApi} from 'zustand';
import {
  DataSourceState,
  DataSourceStatus,
  RoomFileInfo,
  RoomFileState,
} from './types';
import {
  resolveDuckDbExtension,
  type DuckDbExtensionRepositories,
} from './extensionRepositories';

export type RoomShellSliceConfig = BaseRoomConfig;

export type RoomShellStore = StoreApi<RoomShellSliceState>;

/**
 * Progress, status, and optional failure details for a room-level task.
 */
export type TaskProgress = {
  /** Optional task completion percentage. */
  progress?: number | undefined;
  /** Required status message shown while the task is active. */
  message: string;
  /** Optional concise error message when the task fails. */
  error?: string | undefined;
  /** Optional detailed diagnostic text for task failures. */
  errorDetails?: string | undefined;
};

export type RoomShellSliceState = {
  initialize?: () => Promise<void>;
  room: BaseRoomStoreState['room'] & {
    config: RoomShellSliceConfig;
    tasksProgress: Record<string, TaskProgress>;

    setConfig: (config: RoomShellSliceConfig) => void;
    setTaskProgress: (
      id: string,
      taskProgress: TaskProgress | undefined,
    ) => void;
    getLoadingProgress: () => TaskProgress | undefined;

    roomFiles: RoomFileInfo[];
    roomFilesProgress: {[pathname: string]: RoomFileState};
    isDataAvailable: boolean; // Whether the data has been loaded (on initialization)
    dataSourceStates: {[tableName: string]: DataSourceState}; // TODO
    /**
     * Load a file data source. A fileDataSourceLoader implementation can be passed to
     * createRoomShellSlice to specify how file data sources should be loaded.
     *
     * @example
     * ```ts
     *     ...createRoomShellSlice({
     *       config: {
     *         dataSources: [
     *           { type: 'file', fileName: 'earthquakes.parquet', tableName: 'earthquakes' },
     *         ],
     *       },
     *       room: {
     *         fileDataSourceLoader: async ({fileName}, onProgress) =>
     *           await downloadFile(`https://some.url/${fileName}`, {onProgress}),
     *       },
     *     })(set, get, store)
     * ```
     *
     * @param fileName - The name of the file to load.
     * @param onProgress - A callback to report the progress of the download.
     * @returns The loaded file.
     */
    fileDataSourceLoader?: (
      {fileName}: FileDataSource,
      onProgress: (progress: ProgressInfo) => void,
    ) => Promise<Uint8Array | File>;
    // Optional: consumers that render <RoomShellBase> pass their own boundary;
    // when absent, RoomShellBase falls back to the default ErrorBoundary. Kept
    // off the module's static imports so this slice stays UI-free.
    CustomErrorBoundary?: React.ComponentType<{
      onRetry?: () => void;
      children?: ReactNode;
    }>;

    setRoomTitle(title: string): void;
    setDescription(description: string): void;

    /**
     * Why extensions in `config.extensions` could not be loaded, by name. The
     * room still opens: only queries that need such an extension fail.
     */
    extensionErrors: Record<string, string>;
    /**
     * Install and load a DuckDB extension, then save it in the room config so
     * that it is loaded again when the room is opened. Replaces an entry with
     * the same name. Rejects, without saving, if the extension cannot be loaded,
     * the app does not allow it (see `extensionRepositories`), or it is removed
     * while it is loading.
     */
    addExtension(extension: DuckDbExtension): Promise<void>;
    /**
     * Remove a DuckDB extension from the room config. It stays loaded until the
     * database is closed.
     */
    removeExtension(name: string): void;

    /**
     * Add or update a SQL query data source.
     * @param tableName - The name of the table to create or update.
     * @param query - The SQL query to execute.
     * @param oldTableName - The name of the table to replace (optional).
     */
    addOrUpdateSqlQueryDataSource(
      tableName: string,
      query: string,
      oldTableName?: string,
      abortSignal?: AbortSignal,
    ): Promise<void>;
    areDatasetsReady(): boolean;

    addRoomFile(
      file: File | string,
      tableName?: string,
      loadFileOptions?: LoadFileOptions,
    ): Promise<DataTable | undefined>;
    /**
     * @deprecated Use removeDataSource or removeRoomFile instead
     */
    removeSqlQueryDataSource(tableName: string): Promise<void>;
    /**
     * Removes a data source from the room by tableName.
     * @param tableName - The name of the table of the data source to remove.
     */
    removeDataSource(tableName: string): Promise<void>;
    /**
     * Removes a file data source from the room by pathname.
     * @param pathname - The pathname of the file to remove.
     */
    removeRoomFile(pathname: string): Promise<void>;
    setRoomFiles(info: RoomFileInfo[]): void;
    setRoomFileProgress(pathname: string, fileState: RoomFileState): void;
    addDataSource: (
      dataSource: DataSource,
      status?: DataSourceStatus,
    ) => Promise<void>;
  };
} & DbSliceState &
  LayoutSliceState &
  CommandSliceState;

/**
 * 	This type takes a union type U (for example, A | B) and transforms it into an intersection type (A & B). This is useful because if you pass in, say, two slices of type { a: number } and { b: string }, the union of the slice types would be { a: number } | { b: string }, but you really want an object that has both properties—i.e. { a: number } & { b: string }.
 */
type CreateRoomShellSliceProps = CreateBaseRoomSliceProps & {
  connector?: DuckDbConnector;
  config?: Partial<
    RoomShellSliceConfig & {
      /** @deprecated Use layout.config instead */
      layout?: LayoutConfig;
    }
  >;
  layout?: CreateLayoutSliceProps;
  fileDataSourceLoader?: RoomShellSliceState['room']['fileDataSourceLoader'];
  CustomErrorBoundary?: RoomShellSliceState['room']['CustomErrorBoundary'];
  createCommandProps?: CreateCommandSliceProps;
  createDbProps?: CreateDbSliceProps;
  /**
   * Repositories that rooms may install DuckDB extensions from, by label. Rooms
   * and agents can only refer to these labels, never to a URL. Extensions are
   * native code, so only allow those you trust. By default, all core and
   * community extensions are allowed on the sandboxed WASM connector, and none
   * on other connectors. Passing this option replaces the defaults.
   */
  extensionRepositories?: DuckDbExtensionRepositories;
  /** @deprecated Use direct props instead e.g. layout.panels */
  room?: Partial<Pick<LayoutSliceState['layout'], 'panels'>>;
};

const DOWNLOAD_DATA_SOURCES_TASK = 'download-data-sources';
const INIT_DB_TASK = 'init-db';
const INIT_ROOM_TASK = 'init-room';
const ROOM_SHELL_COMMAND_OWNER = '@sqlrooms/room-shell';

/** True if `a` and `b` load the same file, URL or SQL query. */
function isSameSource(a: DataSource, b: DataSource): boolean {
  if (isUrlDataSource(a) && isUrlDataSource(b)) return a.url === b.url;
  if (isFileDataSource(a) && isFileDataSource(b)) {
    return a.fileName === b.fileName;
  }
  if (isSqlQueryDataSource(a) && isSqlQueryDataSource(b)) {
    return a.sqlQuery === b.sqlQuery;
  }
  return false;
}

/** Identifies the load of a file or URL into a table. */
function getLoadKey(ds: FileDataSource | UrlDataSource): string {
  return JSON.stringify([
    ds.tableName,
    isFileDataSource(ds) ? ds.fileName : ds.url,
  ]);
}

/**
 * A message for the user explaining why a data source download failed.
 */
function getDownloadErrorMessage(error: unknown): string {
  if (!isDownloadFileError(error)) {
    return `Download failed: ${getErrorMessage(error)}`;
  }
  const {status} = error;
  if (status === 0) {
    return 'The server did not allow this site to read the file (CORS), or it is unreachable.';
  }
  if (status === 401 || status === 403) {
    return `Access denied (HTTP ${status}). The file may be private or require credentials.`;
  }
  if (status === 404) {
    return 'File not found (HTTP 404).';
  }
  return `Download failed (HTTP ${status}).`;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return 'An unknown error occurred.';
}

function getErrorDetails(error: unknown): string | undefined {
  if (
    error &&
    typeof error === 'object' &&
    'details' in error &&
    typeof error.details === 'string'
  ) {
    return error.details;
  }
  return undefined;
}

const RoomSetTitleCommandInput = z.object({
  title: z.string().min(1).describe('Room title.'),
});
type RoomSetTitleCommandInput = z.infer<typeof RoomSetTitleCommandInput>;

const RoomSetDescriptionCommandInput = z.object({
  description: z.string().describe('Room description.'),
});
type RoomSetDescriptionCommandInput = z.infer<
  typeof RoomSetDescriptionCommandInput
>;

const RoomRemoveDataSourceInput = z.object({
  tableName: z.string().describe('Table name of the data source to remove.'),
});
type RoomRemoveDataSourceInput = z.infer<typeof RoomRemoveDataSourceInput>;

const RoomAddUrlDataSourceInput = z.object({
  url: z.string().url().describe('URL of the source file to load.'),
  tableName: z
    .string()
    .describe('Target table name where the URL data should be loaded.'),
  httpMethod: z
    .string()
    .optional()
    .describe('Optional HTTP method for URL fetch.'),
  headers: z
    .record(z.string(), z.string())
    .optional()
    .describe('Optional HTTP headers for URL fetch.'),
});
type RoomAddUrlDataSourceInput = z.infer<typeof RoomAddUrlDataSourceInput>;

const RoomAddSqlDataSourceInput = z.object({
  query: z.string().describe('SQL query that defines the derived table.'),
  tableName: z.string().describe('Target table name for query result.'),
});
type RoomAddSqlDataSourceInput = z.infer<typeof RoomAddSqlDataSourceInput>;

const RoomRemoveExtensionInput = z.object({
  name: DuckDbExtension.shape.name,
});
type RoomRemoveExtensionInput = z.infer<typeof RoomRemoveExtensionInput>;

function isSameExtensionName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

export function createRoomShellSlice(
  props: CreateRoomShellSliceProps,
): StateCreator<RoomShellSliceState> {
  const slice: StateCreator<RoomShellSliceState> = (set, get, store) => {
    const {
      connector,
      config: configProps,
      layout: layoutProps,
      room: deprecatedRoomProps,
      fileDataSourceLoader,
      CustomErrorBoundary,
      createCommandProps,
      createDbProps,
      extensionRepositories,
      captureException = (exception) => console.error(exception),
      ...restProps
    } = props;

    /** `addExtension` calls in progress that were not overruled since. */
    const pendingExtensions = new Set<DuckDbExtension>();

    const createLayoutProps: CreateLayoutSliceProps = {
      ...layoutProps,
      config: layoutProps?.config ?? configProps?.layout,
      panels: layoutProps?.panels ?? deprecatedRoomProps?.panels,
    };
    const roomSliceState = createBaseRoomSlice({
      captureException,
    })(set, get, store);
    // File and URL loads in progress (see getLoadKey), so that a source is loaded
    // into its table once at a time.
    const activeLoads = new Set<string>();
    // The last queued write to each table, see writeTableIfCurrent.
    const tableWrites = new Map<string, Promise<void>>();

    const sliceState: RoomShellSliceState = {
      ...roomSliceState,
      ...createDbSlice(
        connector
          ? {...createDbProps, duckDb: {...createDbProps?.duckDb, connector}}
          : createDbProps,
      )(set, get, store),
      ...createLayoutSlice(createLayoutProps)(set, get, store),
      ...createCommandSlice(createCommandProps)(set, get, store),
      room: {
        ...roomSliceState.room,
        config: {
          ...createDefaultBaseRoomConfig(),
          ...configProps,
        },
        CustomErrorBoundary,
        roomFiles: [],
        roomFilesProgress: {},
        isDataAvailable: false,
        dataSourceStates: {},
        extensionErrors: {},
        tasksProgress: {},
        fileDataSourceLoader,

        setConfig: (config) => {
          pendingExtensions.clear();
          set((state) =>
            produce(state, (draft) => {
              draft.room.config = config;
            }),
          );
        },

        async initialize() {
          registerCommandsForOwner(
            store,
            ROOM_SHELL_COMMAND_OWNER,
            createRoomShellCommands(),
          );
          const {setTaskProgress} = get().room;
          try {
            setTaskProgress(INIT_DB_TASK, {
              message: 'Establishing database connection…',
              progress: undefined,
            });
            try {
              await get().db.initialize();
            } catch (error) {
              setTaskProgress(INIT_DB_TASK, {
                message: 'Database connection failed',
                error: getErrorMessage(error),
                errorDetails: getErrorDetails(error),
                progress: undefined,
              });
              throw error;
            }
            setTaskProgress(INIT_DB_TASK, undefined);

            setTaskProgress(INIT_ROOM_TASK, {
              message: 'Loading data sources…',
              progress: undefined,
            });

            await loadRoomExtensions();
            if (get().room.config.dataSources.length > 0) {
              // db.initialize() doesn't wait for the table schemas. Without them
              // a table from an earlier session looks missing, and its source
              // would be loaded again, replacing the table.
              await get().db.refreshTableSchemas();
            }
            await updateReadyDataSources();
            await maybeDownloadDataSources();

            setTaskProgress(INIT_ROOM_TASK, {
              message: 'Initializing room…',
              progress: undefined,
            });
            // Call initialize on all other slices that have an initialize function
            const slices = Object.entries(store.getState()).filter(
              ([key, value]) =>
                key !== 'room' &&
                key !== 'db' &&
                isRoomSliceWithInitialize(value),
            );
            for (const [sliceName, slice] of slices) {
              if (isRoomSliceWithInitialize(slice)) {
                setTaskProgress(INIT_ROOM_TASK, {
                  message: `Initializing ${sliceName}…`,
                  progress: undefined,
                });

                await slice.initialize();
              }
            }
            const state = store.getState();
            if (isRoomSliceWithInitialize(state)) {
              await state.initialize();
            }
          } finally {
            setTaskProgress(INIT_ROOM_TASK, undefined);
          }
        },

        async destroy() {
          unregisterCommandsForOwner(store, ROOM_SHELL_COMMAND_OWNER);
          await roomSliceState.room.destroy();
        },

        /** Returns the progress of the last task */
        getLoadingProgress() {
          const {tasksProgress} = get().room;
          const keys = Object.keys(tasksProgress);
          const lastKey = keys[keys.length - 1];
          if (lastKey) {
            return tasksProgress[lastKey];
          }
          return undefined;
        },

        setTaskProgress(id, taskProgress) {
          set((state) =>
            produce(state, (draft) => {
              if (taskProgress) {
                draft.room.tasksProgress[id] = taskProgress;
              } else {
                delete draft.room.tasksProgress[id];
              }
            }),
          );
        },

        setRoomTitle: (title) =>
          set((state) =>
            produce(state, (draft) => {
              draft.room.config.title = title;
            }),
          ),

        setDescription: (description) =>
          set((state) =>
            produce(state, (draft) => {
              draft.room.config.description = description;
            }),
          ),

        async addExtension(extension) {
          const parsed = DuckDbExtension.parse(extension);
          pendingExtensions.add(parsed);
          try {
            await loadExtension(parsed);
            if (!pendingExtensions.has(parsed)) {
              throw new Error(
                `DuckDB extension "${parsed.name}" was not added: it was removed, or the room config was replaced, while it was loading.`,
              );
            }
          } finally {
            pendingExtensions.delete(parsed);
          }
          set((state) =>
            produce(state, (draft) => {
              const {config} = draft.room;
              const extensions = config.extensions ?? [];
              const index = extensions.findIndex((e) =>
                isSameExtensionName(e.name, parsed.name),
              );
              if (index >= 0) {
                extensions[index] = parsed;
              } else {
                extensions.push(parsed);
              }
              config.extensions = extensions;
            }),
          );
          setExtensionError(parsed.name, undefined);
        },

        removeExtension(name) {
          for (const pending of pendingExtensions) {
            if (isSameExtensionName(pending.name, name)) {
              pendingExtensions.delete(pending);
            }
          }
          set((state) =>
            produce(state, (draft) => {
              const {config} = draft.room;
              config.extensions = config.extensions?.filter(
                (e) => !isSameExtensionName(e.name, name),
              );
            }),
          );
          setExtensionError(name, undefined);
        },

        addDataSource: async (
          dataSource,
          status = DataSourceStatus.PENDING,
        ) => {
          set((state) =>
            produce(state, (draft) => {
              const dataSources = draft.room.config.dataSources;
              const tableName = dataSource.tableName;
              const index = dataSources.findIndex(
                (d) => d.tableName === tableName,
              );
              if (index >= 0) {
                dataSources[index] = dataSource;
              } else {
                dataSources.push(dataSource);
              }
              draft.room.dataSourceStates[tableName] = {status};
            }),
          );
          await maybeDownloadDataSources();
        },

        async addOrUpdateSqlQueryDataSource(
          tableName,
          query,
          oldTableName,
          abortSignal,
        ) {
          const {schema} = get().db;
          const {db} = get();
          await loadRoomExtensions(abortSignal);
          const dbConnectors = get().db.connectors;
          const newTableName =
            tableName !== oldTableName
              ? convertToUniqueColumnOrTableName(
                  tableName,
                  await db.getTables(schema),
                )
              : tableName;
          let rowCount: number | undefined;
          if (dbConnectors?.runQuery) {
            const routed = await dbConnectors.runQuery({
              sql: query,
              queryType: 'arrow',
              materialize: true,
              materializedName: newTableName,
              signal: abortSignal,
            });
            const relation = routed.relationName || newTableName;
            rowCount = await db.getTableRowCount(relation as string, schema);
          } else {
            const created = await db.createTableFromQuery(newTableName, query, {
              abortSignal,
            });
            rowCount = created.rowCount;
          }
          if (rowCount !== undefined) {
            get().db.setTableRowCount(newTableName, rowCount);
          }
          set((state) =>
            produce(state, (draft) => {
              const newDataSource = {
                type: DataSourceTypes.enum.sql,
                sqlQuery: query,
                tableName: newTableName,
              };
              if (oldTableName) {
                draft.room.config.dataSources =
                  draft.room.config.dataSources.map((dataSource) =>
                    dataSource.tableName === oldTableName
                      ? newDataSource
                      : dataSource,
                  );
                delete draft.room.dataSourceStates[oldTableName];
              } else {
                draft.room.config.dataSources.push(newDataSource);
              }
              draft.room.dataSourceStates[newTableName] = {
                status: DataSourceStatus.READY,
              };
            }),
          );
          get().db.refreshTableSchemas();
        },

        setRoomFiles: (roomFiles) =>
          set((state) =>
            produce(state, (draft) => {
              draft.room.roomFiles = roomFiles;
            }),
          ),

        async addRoomFile(file, desiredTableName, loadOptions) {
          const {db} = get();

          const pathname = file instanceof File ? file.name : file;
          const tableName =
            desiredTableName ?? convertToValidColumnOrTableName(pathname);

          await db.connector.loadFile(file, tableName, loadOptions);

          // This must come before addDataSource, as addDataSource can trigger
          // download which also adds the file
          set((state) =>
            produce(state, (draft) => {
              draft.room.roomFiles.push({
                pathname,
                duckdbFileName: pathname,
                size: file instanceof File ? file.size : undefined,
                file: file instanceof File ? file : undefined,
              });
            }),
          );
          await get().room.addDataSource(
            {
              type: DataSourceTypes.enum.file,
              fileName: pathname,
              tableName,
            },
            // duckdbFileName ? DataSourceStatus.READY : DataSourceStatus.PENDING,
            DataSourceStatus.READY,
          );
          await get().db.refreshTableSchemas();
          set((state) =>
            produce(state, (draft) => {
              if (
                Object.values(get().room.dataSourceStates).every(
                  (ds) => ds.status === DataSourceStatus.READY,
                )
              ) {
                draft.room.isDataAvailable = true;
              }
            }),
          );
          return get().db.findTable(tableName);
        },
        removeSqlQueryDataSource: async (tableName) => {
          await get().room.removeDataSource(tableName);
        },
        removeDataSource: async (tableName) => {
          const {db} = get();
          const dataSource = get().room.config.dataSources.find(
            (d) => d.tableName === tableName,
          );
          if (dataSource) {
            set((state) =>
              produce(state, (draft) => {
                draft.room.config.dataSources =
                  draft.room.config.dataSources.filter(
                    (d) => d.tableName !== tableName,
                  );
                if (dataSource && isFileDataSource(dataSource)) {
                  draft.room.roomFiles = draft.room.roomFiles.filter(
                    (f) => f.pathname !== dataSource.fileName,
                  );
                }
                delete draft.room.dataSourceStates[tableName];
              }),
            );
            await db.dropRelation(tableName);
            await db.refreshTableSchemas();
          }
        },

        removeRoomFile: async (pathname) => {
          const dataSource = get().room.config.dataSources.find(
            (d) => isFileDataSource(d) && d.fileName === pathname,
          );
          if (dataSource) {
            await get().room.removeDataSource(dataSource.tableName);
          }
        },

        setRoomFileProgress(pathname, fileState) {
          set((state) =>
            produce(state, (draft) => {
              draft.room.roomFilesProgress[pathname] = fileState;
              // Update the file size in the room config from the progress info
              const fileInfo = draft.room.roomFiles.find(
                (f) => f.pathname === pathname,
              );
              if (fileInfo && fileInfo.size === undefined) {
                if (fileState.status !== 'error' && fileState.progress) {
                  fileInfo.size = fileState.progress.total;
                }
              }
            }),
          );
        },

        areDatasetsReady: () => {
          const dataSourceStates = get().room.dataSourceStates;
          const dataSources = get().room.config.dataSources;
          return dataSources.every(
            (ds) =>
              dataSourceStates[ds.tableName]?.status === DataSourceStatus.READY,
          );
        },
      },

      ...restProps,
    };

    // If the tables have changed, update the data sources
    store.subscribe((state, prevState) => {
      if (state.db.tables !== prevState.db.tables) {
        updateReadyDataSources();
      }
    });

    return sliceState;

    /**
     * Gives data sources that have no status yet one from the current tables:
     * READY if the table exists (for example, from an earlier session), else
     * PENDING. Loads set every later status themselves, so an older table that
     * still exists never overrides a failed or unfinished load.
     */
    async function updateReadyDataSources() {
      const {tables} = get().db;
      const {config, dataSourceStates} = get().room;
      if (!config) {
        return;
      }
      const withoutStatus = config.dataSources.filter(
        (ds) => !dataSourceStates[ds.tableName]?.status,
      );
      if (!withoutStatus.length) {
        return;
      }
      set((state) =>
        produce(state, (draft) => {
          for (const {tableName} of withoutStatus) {
            draft.room.dataSourceStates[tableName] = {
              status: tables.some((t) => t.tableName === tableName)
                ? DataSourceStatus.READY
                : DataSourceStatus.PENDING,
            };
          }
        }),
      );
    }

    /** True if `ds` is still the source configured for its table. */
    function isCurrentSource(ds: DataSource): boolean {
      const current = get().room.config.dataSources.find(
        (d) => d.tableName === ds.tableName,
      );
      return Boolean(current && isSameSource(current, ds));
    }

    /**
     * Runs `write`, which creates `ds`'s table, after earlier writes to that
     * table have finished. Skips it if the table has been given another source
     * by then, so an obsolete load never overwrites a newer source's table.
     */
    async function writeTableIfCurrent(
      ds: DataSource,
      write: () => Promise<void>,
    ) {
      const {tableName} = ds;
      const writeIfCurrent = async () => {
        if (isCurrentSource(ds)) await write();
      };
      // With nothing to wait for, start now: a SQL source must leave PENDING
      // before another call can pick it up too.
      const previous = tableWrites.get(tableName);
      const current = previous
        ? previous.then(writeIfCurrent)
        : writeIfCurrent();
      // A failed write must not block the next one.
      const settled = current.catch(() => {});
      tableWrites.set(tableName, settled);
      try {
        await current;
      } finally {
        if (tableWrites.get(tableName) === settled) {
          tableWrites.delete(tableName);
        }
      }
    }

    /**
     * Sets the status of `ds`'s table, unless the table has been given another
     * source since `ds` started loading.
     */
    function setStatusIfCurrent(
      ds: DataSource,
      dataSourceState: DataSourceState,
    ) {
      if (!isCurrentSource(ds)) {
        return;
      }
      set((state) =>
        produce(state, (draft) => {
          draft.room.dataSourceStates[ds.tableName] = dataSourceState;
        }),
      );
    }

    async function maybeDownloadDataSources() {
      const {dataSourceStates} = get().room;
      const {dataSources} = get().room.config;
      const pendingDataSources = dataSources.filter(
        (ds) =>
          !dataSourceStates[ds.tableName] ||
          dataSourceStates[ds.tableName]?.status === DataSourceStatus.PENDING,
      );

      // A pending source is loaded again even if an earlier load of it finished
      // or failed: it was re-added, and only a load sets its final status.
      const filesToDownload = pendingDataSources.filter(
        (ds) =>
          (isFileDataSource(ds) || isUrlDataSource(ds)) &&
          !activeLoads.has(getLoadKey(ds)),
      ) as (FileDataSource | UrlDataSource)[];

      if (filesToDownload.length > 0) {
        await downloadRoomFiles(filesToDownload);
      }

      const queriesToRun = pendingDataSources.filter(isSqlQueryDataSource);

      if (queriesToRun.length > 0) {
        await runDataSourceQueries(queriesToRun);
      }

      if (get().room.config.dataSources.length > 0) {
        set((state) =>
          produce(state, (draft) => {
            draft.room.isDataAvailable = true;
          }),
        );
      }
    }

    async function downloadRoomFiles(
      filesToDownload: (FileDataSource | UrlDataSource)[],
    ) {
      if (!filesToDownload.length) return;
      const {setTableRowCount} = get().db;
      const {captureException, setTaskProgress, setRoomFileProgress} =
        get().room;
      filesToDownload.forEach((ds) => {
        const fileName = isFileDataSource(ds) ? ds.fileName : ds.url;
        activeLoads.add(getLoadKey(ds));
        set((state) =>
          produce(state, (draft) => {
            const info = {
              duckdbFileName: fileName,
              pathname: fileName,
              file: undefined,
              size: undefined,
            };
            const index = draft.room.roomFiles.findIndex(
              (f) => f.pathname === fileName,
            );
            if (index >= 0) {
              draft.room.roomFiles[index] = info;
            } else {
              draft.room.roomFiles.push(info);
            }
          }),
        );
        setRoomFileProgress(fileName, {status: 'download'});
      });
      if (filesToDownload.length > 0) {
        updateTotalFileDownloadProgress();
      }

      const loadedFiles = await Promise.all(
        filesToDownload.map(async (ds) => {
          const fileName = isFileDataSource(ds) ? ds.fileName : ds.url;
          const onProgress = (progress: ProgressInfo) => {
            setRoomFileProgress(fileName, {
              status: 'download',
              progress,
            });
            updateTotalFileDownloadProgress();
          };
          let downloaded = false;
          try {
            let downloadedFile: Uint8Array | File;
            let contentType: string | undefined;
            if (isFileDataSource(ds)) {
              const {fileDataSourceLoader} = get().room;
              if (!fileDataSourceLoader) {
                throw new Error('fileDataSourceLoader is not defined');
              }
              downloadedFile = await fileDataSourceLoader(ds, onProgress);
            } else if (isUrlDataSource(ds)) {
              const result = await downloadFileWithMetadata(ds.url, {
                method: ds.httpMethod,
                headers: ds.headers,
                onProgress,
              });
              downloadedFile = result.data;
              contentType = result.contentType;
            } else {
              // This should never happen as filesToDownload only contains FileDataSource | UrlDataSource
              throw new Error('Unsupported data source type');
            }
            downloaded = true;
            setRoomFileProgress(fileName, {status: 'done'});
            updateTotalFileDownloadProgress();
            const {db} = get();
            // The content type travels as File.type, which the connector uses
            // for format detection when loadOptions has no method.
            const file =
              downloadedFile instanceof File
                ? downloadedFile
                : new File([new Uint8Array(downloadedFile)], fileName, {
                    type: contentType,
                  });
            // Without `replace` an existing table would silently be kept.
            // `method` stays unset if omitted: the connector then picks one.
            const loadOptions = {
              replace: true,
              ...ds.loadOptions,
            } as LoadFileOptions;
            await writeTableIfCurrent(ds, async () => {
              await db.connector.loadFile(file, ds.tableName, loadOptions);
              setTableRowCount(
                ds.tableName,
                await db.getTableRowCount(ds.tableName),
              );
            });
            setStatusIfCurrent(ds, {status: DataSourceStatus.READY});
          } catch (err) {
            captureException(err);
            console.error(err);
            const message = downloaded
              ? `Could not load the file: ${getErrorMessage(err)}`
              : getDownloadErrorMessage(err);
            // FileDataSourceCard shows this message; dataSourceStates carries
            // it to UIs that list data sources by table.
            setRoomFileProgress(fileName, {status: 'error', message});
            setStatusIfCurrent(ds, {status: DataSourceStatus.ERROR, message});
          } finally {
            activeLoads.delete(getLoadKey(ds));
            setTaskProgress(DOWNLOAD_DATA_SOURCES_TASK, undefined);
          }
        }),
      );
      if (loadedFiles.length) {
        get().db.refreshTableSchemas();
      }
    }

    /**
     * Loads an extension, or throws if it is not allowed. Repeating this for a
     * loaded extension is cheap, so loaded extensions are not tracked: that
     * would go stale when the database is closed and opened again.
     */
    async function loadExtension(
      extension: DuckDbExtension,
      signal?: AbortSignal,
    ) {
      const connector = await get().db.getConnector();
      const spec = resolveDuckDbExtension(
        extension,
        connector,
        extensionRepositories,
      );
      await loadDuckDbExtensions(connector, [spec], {signal});
    }

    /**
     * Loads the extensions in the room config. Failures are recorded in
     * `extensionErrors` rather than thrown, except for cancellation. Each result
     * is recorded right away, so that it can't overwrite a newer one. Starts
     * over if the list changes meanwhile. Returns the list that was loaded.
     */
    async function loadRoomExtensions(
      signal?: AbortSignal,
    ): Promise<DuckDbExtension[] | undefined> {
      const {extensions} = get().room.config;
      for (const extension of extensions ?? []) {
        signal?.throwIfAborted();
        let message: string | undefined;
        try {
          await loadExtension(extension, signal);
        } catch (error) {
          signal?.throwIfAborted();
          message = getErrorMessage(error);
        }
        // Skip an extension that was removed or replaced in the meantime.
        const isCurrent = get().room.config.extensions?.some(
          (e) =>
            e.name === extension.name && e.repository === extension.repository,
        );
        if (isCurrent) setExtensionError(extension.name, message);
      }
      // Forget errors of extensions that are not in the config any more.
      const {config, extensionErrors} = get().room;
      for (const name of Object.keys(extensionErrors)) {
        if (
          !config.extensions?.some((e) => isSameExtensionName(e.name, name))
        ) {
          setExtensionError(name, undefined);
        }
      }
      return config.extensions === extensions
        ? extensions
        : loadRoomExtensions(signal);
    }

    /** Sets the error of an extension, or clears it if there is no message. */
    function setExtensionError(name: string, message: string | undefined) {
      const {extensionErrors} = get().room;
      const others = Object.entries(extensionErrors).filter(
        ([key]) => !isSameExtensionName(key, name),
      );
      const isUnchanged = message
        ? extensionErrors[name] === message
        : others.length === Object.keys(extensionErrors).length;
      if (isUnchanged) return;
      set((state) =>
        produce(state, (draft) => {
          // `fromEntries` is also safe for names such as `__proto__`.
          draft.room.extensionErrors = Object.fromEntries(
            message ? [...others, [name, message]] : others,
          );
        }),
      );
    }

    async function runDataSourceQueries(queries: SqlQueryDataSource[]) {
      const dbConnectors = (get() as any).db.connectors as
        | {
            runQuery?: (args: {
              sql: string;
              queryType?: 'arrow' | 'json' | 'exec';
              materialize?: boolean;
              materializedName?: string;
            }) => Promise<{relationName?: string}>;
          }
        | undefined;
      let loaded: {extensions?: DuckDbExtension[]} | undefined;
      for (const ds of queries) {
        try {
          const {tableName, sqlQuery} = ds;
          // Skipped if this source was replaced while an earlier query ran.
          await writeTableIfCurrent(ds, async () => {
            set((state) =>
              produce(state, (draft) => {
                draft.room.dataSourceStates[tableName] = {
                  status: DataSourceStatus.FETCHING,
                };
              }),
            );
            // Not before the first source has left PENDING, see
            // writeTableIfCurrent.
            if (loaded?.extensions !== get().room.config.extensions) {
              loaded = {extensions: await loadRoomExtensions()};
            }
            let rowCount: number | undefined;
            if (dbConnectors?.runQuery) {
              const routed = await dbConnectors.runQuery({
                sql: sqlQuery,
                queryType: 'arrow',
                materialize: true,
                materializedName: tableName,
              });
              const relation = routed.relationName || tableName;
              rowCount = await get().db.getTableRowCount(relation as string);
            } else {
              const created = await get().db.createTableFromQuery(
                tableName,
                sqlQuery,
              );
              rowCount = created.rowCount;
            }
            if (rowCount !== undefined) {
              get().db.setTableRowCount(tableName, rowCount);
            }
          });
          setStatusIfCurrent(ds, {status: DataSourceStatus.READY});
        } catch (err) {
          setStatusIfCurrent(ds, {
            status: DataSourceStatus.ERROR,
            message: `${err}`,
          });
          // TODO: Make sure the errors are shown
        }
      }
      get()
        .db.refreshTableSchemas()
        .then(() => {
          updateReadyDataSources();
        });
    }

    function updateTotalFileDownloadProgress() {
      const {setTaskProgress, roomFilesProgress} = get().room;
      let total = 0,
        loaded = 0;
      for (const p of Object.values(roomFilesProgress)) {
        if (p.status === 'download' || p.status === 'done') {
          total += p.progress?.total || 0;
          loaded += p.progress?.loaded || 0;
        }
      }
      setTaskProgress(DOWNLOAD_DATA_SOURCES_TASK, {
        progress: total > 0 ? Math.round((loaded / total) * 100) : undefined,
        message: 'Downloading data…',
      });
    }
  };

  return slice;
}

type RoomShellCommandStoreState = RoomShellSliceState;

function createRoomShellCommands(): RoomCommand<RoomShellCommandStoreState>[] {
  return [
    {
      id: 'room.set-title',
      name: 'Set room title',
      description: 'Update the room title',
      group: 'Room',
      keywords: ['room', 'title', 'name'],
      inputSchema: RoomSetTitleCommandInput,
      inputDescription: 'Provide a non-empty room title.',
      ui: {
        keystrokes: 'Mod+Alt+Shift+T',
      },
      metadata: {
        readOnly: false,
        idempotent: true,
        riskLevel: 'low',
      },
      execute: ({getState}, input) => {
        const {title} = input as RoomSetTitleCommandInput;
        getState().room.setRoomTitle(title);
        return {
          success: true,
          commandId: 'room.set-title',
          message: `Updated room title to "${title}".`,
        };
      },
    },
    {
      id: 'room.set-description',
      name: 'Set room description',
      description: 'Update the room description',
      group: 'Room',
      keywords: ['room', 'description'],
      inputSchema: RoomSetDescriptionCommandInput,
      inputDescription: 'Provide room description text.',
      metadata: {
        readOnly: false,
        idempotent: true,
        riskLevel: 'low',
      },
      execute: ({getState}, input) => {
        const {description} = input as RoomSetDescriptionCommandInput;
        getState().room.setDescription(description);
        return {
          success: true,
          commandId: 'room.set-description',
          message: 'Updated room description.',
        };
      },
    },
    {
      id: 'room.remove-data-source',
      name: 'Remove data source',
      description: 'Remove a data source by table name',
      group: 'Room',
      keywords: ['room', 'data source', 'remove', 'table'],
      inputSchema: RoomRemoveDataSourceInput,
      inputDescription: 'Provide tableName of the data source to remove.',
      metadata: {
        readOnly: false,
        idempotent: true,
        riskLevel: 'high',
        requiresConfirmation: true,
      },
      validateInput: (input, {getState}) => {
        const {tableName} = input as RoomRemoveDataSourceInput;
        const dataSource = getState().room.config.dataSources.find(
          (source) => source.tableName === tableName,
        );
        if (!dataSource) {
          throw new Error(
            `Data source for table "${tableName}" was not found.`,
          );
        }
      },
      execute: async ({getState}, input) => {
        const {tableName} = input as RoomRemoveDataSourceInput;
        await getState().room.removeDataSource(tableName);
        return {
          success: true,
          commandId: 'room.remove-data-source',
          message: `Removed data source "${tableName}".`,
        };
      },
    },
    {
      id: 'room.add-url-data-source',
      name: 'Add URL data source',
      description: 'Add a URL data source and start loading it',
      group: 'Room',
      keywords: ['room', 'data source', 'url', 'add'],
      inputSchema: RoomAddUrlDataSourceInput,
      inputDescription:
        'Provide url and tableName, with optional httpMethod and headers.',
      metadata: {
        readOnly: false,
        idempotent: false,
        riskLevel: 'medium',
      },
      execute: async ({getState}, input) => {
        const {url, tableName, httpMethod, headers} =
          input as RoomAddUrlDataSourceInput;
        await getState().room.addDataSource({
          type: DataSourceTypes.enum.url,
          url,
          tableName,
          ...(httpMethod ? {httpMethod} : {}),
          ...(headers ? {headers} : {}),
        });
        return {
          success: true,
          commandId: 'room.add-url-data-source',
          message: `Added URL data source "${tableName}".`,
        };
      },
    },
    {
      id: 'room.add-sql-data-source',
      name: 'Add SQL data source',
      description: 'Create a data source from a SQL query',
      group: 'Room',
      keywords: ['room', 'data source', 'sql', 'query', 'add'],
      inputSchema: RoomAddSqlDataSourceInput,
      inputDescription: 'Provide query and tableName.',
      metadata: {
        readOnly: false,
        idempotent: false,
        riskLevel: 'medium',
      },
      validateInput: (input) => {
        const {query} = input as RoomAddSqlDataSourceInput;
        if (!query.trim()) {
          throw new Error('Query cannot be empty.');
        }
      },
      execute: async ({getState}, input) => {
        const {query, tableName} = input as RoomAddSqlDataSourceInput;
        await getState().room.addOrUpdateSqlQueryDataSource(tableName, query);
        return {
          success: true,
          commandId: 'room.add-sql-data-source',
          message: `Added SQL data source "${tableName}".`,
        };
      },
    },
    {
      id: 'room.add-extension',
      name: 'Add DuckDB extension',
      description:
        'Install and load a DuckDB extension that the room needs, now and whenever it is opened. Only extensions allowed by the app can be added.',
      group: 'Room',
      keywords: ['room', 'duckdb', 'extension', 'install', 'load', 'add'],
      inputSchema: DuckDbExtension,
      inputDescription:
        'Provide the extension name, and the repository label unless it is a core extension, e.g. {"name":"h3","repository":"community"}.',
      metadata: {
        readOnly: false,
        idempotent: true,
        riskLevel: 'medium',
      },
      execute: async ({getState}, input) => {
        const extension = input as DuckDbExtension;
        await getState().room.addExtension(extension);
        return {
          success: true,
          commandId: 'room.add-extension',
          message: `Added DuckDB extension "${extension.name}".`,
        };
      },
    },
    {
      id: 'room.remove-extension',
      name: 'Remove DuckDB extension',
      description:
        'Stop loading a DuckDB extension when the room is opened. Queries that use it will then fail.',
      group: 'Room',
      keywords: ['room', 'duckdb', 'extension', 'remove'],
      inputSchema: RoomRemoveExtensionInput,
      inputDescription: 'Provide the name of the extension to remove.',
      metadata: {
        readOnly: false,
        idempotent: true,
        riskLevel: 'medium',
      },
      validateInput: (input, {getState}) => {
        const {name} = input as RoomRemoveExtensionInput;
        const {extensions = []} = getState().room.config;
        if (!extensions.some((e) => isSameExtensionName(e.name, name))) {
          throw new Error(`Unknown DuckDB extension "${name}".`);
        }
      },
      execute: ({getState}, input) => {
        const {name} = input as RoomRemoveExtensionInput;
        getState().room.removeExtension(name);
        return {
          success: true,
          commandId: 'room.remove-extension',
          message: `Removed DuckDB extension "${name}".`,
        };
      },
    },
  ];
}

export function useBaseRoomShellStore<RS extends RoomShellSliceState, T>(
  selector: (state: RS) => T,
): T {
  return useBaseRoomStore<RS, T>(selector as (state: RS) => T);
}
