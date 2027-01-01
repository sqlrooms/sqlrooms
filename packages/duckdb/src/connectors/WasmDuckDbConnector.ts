import * as duckdb from '@duckdb/duckdb-wasm';
import {DuckDBDataProtocol} from '@duckdb/duckdb-wasm';
import {
  BaseDuckDbConnectorImpl,
  DuckDbConnector,
  createBaseDuckDbConnector,
  getSqlErrorWithPointer,
  load,
  loadObjects as loadObjectsSql,
  loadSpatial,
  rejectOnAbort,
} from '@sqlrooms/duckdb-core';
import {
  LoadFileOptions,
  StandardLoadOptions,
  isSpatialLoadFileOptions,
} from '@sqlrooms/room-config';
import {safeJsonParse} from '@sqlrooms/utils/core';
import * as arrow from 'apache-arrow';
import {
  getExtensionlessFileReader,
  getRegisteredFileSuffix,
} from './fileLoadFallback';

/** How many leading bytes of a file to read to identify its format. */
const FORMAT_SNIFF_BYTES = 4096;

/**
 * Builds the error the Wasm connector raises when asked to create a temporary
 * table or view.
 *
 * DuckDB keeps a temp object only on the connection that created it, and the
 * Wasm connector runs each `query`/`execute` call on its own connection (so
 * queries can be cancelled), so `connector.query()` could never read the
 * object.
 *
 * @param operation - The API that received `temp: true`, used in the message.
 * @internal
 */
export function createWasmTempObjectError(operation: string): Error {
  return new Error(
    `${operation}: temp tables aren't supported by the DuckDB-Wasm connector ` +
      `(each query runs on its own connection); create a regular table and ` +
      `hide it with loadTableSchemasFilter/loadSchemaCatalogFilter.`,
  );
}

export interface WasmDuckDbConnectorOptions extends duckdb.DuckDBConfig {
  /** @deprecated use `path` instead */
  dbPath?: string;
  initializationQuery?: string;
  /**
   * Optional hook invoked once per connector initialization lifecycle, after
   * the DuckDB-Wasm instance is open and `initializationQuery` has completed,
   * and before `initialize()` resolves.
   *
   * Receives the initialized `WasmDuckDbConnector` (with `getDb()` and
   * `getConnection()` available).
   *
   * `context.signal` aborts on `destroy()`. Do not await
   * `connector.initialize()` or DuckDB slice methods such as
   * `db.getConnector()` inside this hook: they wait for it and never resolve.
   */
  onInitialized?: (
    connector: WasmDuckDbConnector,
    context: {signal: AbortSignal},
  ) => Promise<void> | void;
  logging?: boolean;
  /**
   * DuckDB bundles to use. Defaults to jsDelivr bundles. To use locally
   * bundled files, you will need to import them in your app and construct a
   * `DuckDBBundles` object.
   */
  bundles?: duckdb.DuckDBBundles;
}

/**
 * DuckDB connector that runs DuckDB-Wasm in a Web Worker.
 *
 * Each `query`/`execute` call runs on its own connection so it can be
 * cancelled. Because DuckDB temp tables and views exist only on the connection
 * that created them, `loadFile`, `loadObjects` and the DuckDB slice's
 * `createTableFromQuery` reject `temp: true` with this connector.
 */
export interface WasmDuckDbConnector extends DuckDbConnector {
  getDb(): duckdb.AsyncDuckDB;
  getConnection(): duckdb.AsyncDuckDBConnection;
  readonly type: 'wasm';
}

export function createWasmDuckDbConnector(
  options: WasmDuckDbConnectorOptions = {},
): WasmDuckDbConnector {
  const {
    logging = false,
    initializationQuery = '',
    onInitialized,
    dbPath = ':memory:',
    bundles = duckdb.getJsDelivrBundles(),
    ...restConfig
  } = options;

  let db: duckdb.AsyncDuckDB | null = null;
  let conn: duckdb.AsyncDuckDBConnection | null = null;
  let worker: Worker | null = null;

  const impl: BaseDuckDbConnectorImpl = {
    async initializeInternal(signal) {
      if (!globalThis.Worker) {
        throw new Error('No Worker support in this environment');
      }
      try {
        const allBundles = bundles;
        const bestBundle = await duckdb.selectBundle(allBundles);
        signal.throwIfAborted();
        if (!bestBundle.mainWorker) {
          throw new Error('No best bundle found for DuckDB worker');
        }
        const workerScriptUrl = new URL(
          bestBundle.mainWorker,
          globalThis.location.origin,
        ).href;
        const workerUrl = URL.createObjectURL(
          new Blob([`importScripts("${workerScriptUrl}");`], {
            type: 'text/javascript',
          }),
        );

        worker = new window.Worker(workerUrl);
        const logger = logging ? new duckdb.ConsoleLogger() : {log: () => {}};

        db = new (class extends duckdb.AsyncDuckDB {
          onError(event: ErrorEvent) {
            super.onError(event);
            console.error('DuckDB worker error:', event);
          }
        })(logger, worker);

        const mainModule = new URL(
          bestBundle.mainModule,
          globalThis.location.origin,
        ).href;
        const pthreadWorker = bestBundle.pthreadWorker
          ? new URL(bestBundle.pthreadWorker, globalThis.location.origin).href
          : undefined;
        await rejectOnAbort(db.instantiate(mainModule, pthreadWorker), signal);
        URL.revokeObjectURL(workerUrl);

        await rejectOnAbort(
          db.open({
            ...restConfig,
            path: restConfig.path ?? dbPath,
          }),
          signal,
        );

        conn = await rejectOnAbort(db.connect(), signal);
      } catch (err) {
        if (conn) {
          try {
            await conn.close();
          } catch {
            /* best-effort */
          }
        }
        if (db) {
          try {
            await db.terminate();
          } catch {
            /* best-effort */
          }
        } else if (worker) {
          worker.terminate();
        }
        db = null;
        conn = null;
        worker = null;
        throw err;
      }
    },

    async destroyInternal() {
      if (conn) {
        await conn.close();
        conn = null;
      }
      if (db) {
        await db.terminate();
        db = null;
      }
      if (worker) {
        worker.terminate();
        worker = null;
      }
    },

    async executeQueryInternal<T extends arrow.TypeMap = any>(
      query: string,
      signal: AbortSignal,
    ): Promise<arrow.Table<T>> {
      if (!db) {
        throw new Error('DuckDB not initialized');
      }

      if (signal.aborted) {
        throw new Error('Query aborted before execution');
      }

      const localConn = await db.connect();
      const streamPromise = localConn.send<T>(query, true);
      let reader: arrow.RecordBatchReader<T> | null = null;

      const buildTable = async () => {
        reader = await streamPromise;
        const batches: arrow.RecordBatch<T>[] = [];
        let rowCount = 0;
        for await (const batch of reader) {
          if (batch.numRows === 0) continue;
          batches.push(batch);
          rowCount += batch.numRows;
        }
        if (rowCount === 0) {
          return arrow.tableFromArrays({}) as unknown as arrow.Table<T>;
        }
        return new arrow.Table(batches);
      };

      let abortHandler: (() => void) | undefined;
      const abortPromise = new Promise<never>((_, reject) => {
        abortHandler = () => {
          localConn.cancelSent().catch(() => {});
          reader?.cancel?.();
          reject(new Error('Query cancelled'));
        };
        signal.addEventListener('abort', abortHandler);
      });

      try {
        return await Promise.race([buildTable(), abortPromise]);
      } catch (e) {
        // Some errors are returned as JSON, so we try to parse them
        if (e instanceof Error) {
          const parsed: any = safeJsonParse(e.message);
          if (
            parsed !== null &&
            typeof parsed === 'object' &&
            'exception_message' in parsed
          ) {
            throw new Error(
              `${parsed.exception_type} ${parsed.error_subtype}: ${parsed.exception_message}` +
                `\n${getSqlErrorWithPointer(query, Number(parsed.position)).formatted}`,
            );
          }
        }
        throw e;
      } finally {
        if (abortHandler) {
          signal.removeEventListener('abort', abortHandler);
        }
        await localConn.close();
      }
    },

    async cancelQueryInternal() {
      if (conn) {
        try {
          await conn.cancelSent();
        } catch (err) {
          console.warn('DuckDB cancelSent failed:', err);
        }
      }
    },

    async loadFileInternal(
      file: string | File,
      tableName: string,
      opts?: LoadFileOptions,
    ) {
      if (opts?.temp) {
        throw createWasmTempObjectError('loadFile');
      }
      if (!conn) {
        throw new Error('DuckDB connection not initialized');
      }
      // DuckDB's 'auto' path identifies a file by its extension. A browser
      // File without one (e.g. from a URL like https://host/export) gets a
      // reader chosen from its type and first bytes instead. Files with an
      // extension, string paths and explicit readers are unchanged.
      const fallbackMethod =
        (!opts?.method || opts.method === 'auto') &&
        file instanceof File &&
        !getRegisteredFileSuffix(file.name)
          ? getExtensionlessFileReader({
              contentType: file.type,
              bytes: new Uint8Array(
                await file.slice(0, FORMAT_SNIFF_BYTES).arrayBuffer(),
              ),
            })
          : undefined;

      await withTempRegisteredFile(file, async (fileName) => {
        if (opts && isSpatialLoadFileOptions(opts)) {
          await conn!.query(loadSpatial(tableName, fileName, opts));
        } else if (!opts?.method && /\.geojson$/i.test(fileName)) {
          try {
            await conn!.query(loadSpatial(tableName, fileName, opts ?? {}));
          } catch {
            await conn!.query(load('auto', tableName, fileName, opts));
          }
        } else if (fallbackMethod) {
          await conn!.query(load(fallbackMethod, tableName, fileName, opts));
        } else {
          await conn!.query(
            load(opts?.method ?? 'auto', tableName, fileName, opts),
          );
        }
      });
    },

    async loadArrowInternal(
      file: arrow.Table | Uint8Array,
      tableName: string,
      opts?: {schema?: string},
    ) {
      if (!conn) {
        throw new Error('DuckDB connection not initialized');
      }
      const options = {name: tableName, schema: opts?.schema};
      if (file instanceof arrow.Table) {
        await conn.insertArrowTable(file, options);
      } else {
        await conn.insertArrowFromIPCStream(file, options);
      }
    },

    async loadObjectsInternal(
      file: Record<string, unknown>[],
      tableName: string,
      opts?: StandardLoadOptions,
    ) {
      if (opts?.temp) {
        throw createWasmTempObjectError('loadObjects');
      }
      if (!conn) {
        throw new Error('DuckDB connection not initialized');
      }
      await conn.query(loadObjectsSql(tableName, file, opts));
    },
  };

  const base = createBaseDuckDbConnector(
    {
      dbPath,
      initializationQuery,
      onInitialized: onInitialized
        ? (_, context) => onInitialized(connector, context)
        : undefined,
    },
    impl,
  );

  async function withTempRegisteredFile(
    file: string | File,
    action: (fileName: string) => Promise<void>,
  ) {
    if (!conn || !db) {
      throw new Error('DuckDB connection not initialized');
    }
    let fileName: string;
    let tempFileName: string | undefined = undefined;
    if (file instanceof File) {
      const suffix = getRegisteredFileSuffix(file.name);
      tempFileName = `${Math.random().toString(36).substring(2, 15)}${suffix ? `.${suffix}` : ''}`;
      fileName = tempFileName;
      await db.registerFileHandle(
        fileName,
        file,
        DuckDBDataProtocol.BROWSER_FILEREADER,
        true,
      );
    } else {
      fileName = file;
    }
    try {
      await action(fileName);
    } finally {
      if (tempFileName) {
        await db!.dropFile(tempFileName);
      }
    }
  }

  const connector: WasmDuckDbConnector = {
    ...base,
    getDb() {
      if (!db) {
        throw new Error('DuckDB not initialized');
      }
      return db;
    },
    getConnection() {
      if (!conn) {
        throw new Error('DuckDB connection not initialized');
      }
      return conn;
    },
    get type() {
      return 'wasm' as const;
    },
  };

  return connector;
}
