import {
  isSpatialLoadFileOptions,
  LoadFileOptions,
  StandardLoadOptions,
} from '@sqlrooms/room-config';
import * as arrow from 'apache-arrow';
import {DuckDbConnector, QueryHandle, QueryOptions} from './DuckDbConnector';
import {load, loadObjects as loadObjectsSql, loadSpatial} from './load/load';
import {createJsonRowAccessor} from './typedRowAccessor';

export interface BaseDuckDbConnectorOptions {
  dbPath?: string;
  initializationQuery?: string;
  /**
   * Optional hook invoked once per connector initialization lifecycle, after
   * the underlying connection is open and `initializationQuery` has completed,
   * and before `initialize()` resolves.
   *
   * Use this for multi-statement setup that needs per-statement error handling
   * (such as optional extensions or idempotent migrations) or programmatic
   * post-open work.
   *
   * If `onInitialized` throws, the underlying connection remains open and the
   * next `initialize()` call retries only `onInitialized` without re-running
   * `initializeInternal()` or `initializationQuery`. Calling `destroy()` resets
   * initialization state so a subsequent `initialize()` runs both stages again.
   *
   * `context.signal` aborts when `destroy()` is called. `initialize()` then
   * rejects at once, but the hook itself keeps running: pass the signal to
   * `connector.query()` and check it between steps, or a late step can run on
   * the connection opened by the next `initialize()`.
   *
   * Do not await `connector.initialize()` inside `onInitialized`, directly or
   * through a DuckDB slice method such as `db.getConnector()` or
   * `db.refreshTableSchemas()`: it waits for this hook and never resolves.
   */
  onInitialized?: (
    connector: DuckDbConnector,
    context: {signal: AbortSignal},
  ) => Promise<void> | void;
}

export interface BaseDuckDbConnectorImpl {
  /**
   * Opens the underlying connection. `signal` aborts when `destroy()` is called
   * during the open. `destroy()` waits for this promise before it calls
   * `destroyInternal()`, so reject on abort if the open can hang.
   */
  initializeInternal?(signal: AbortSignal): Promise<void>;
  destroyInternal?(): Promise<void>;
  executeQueryInternal<T extends arrow.TypeMap = any>(
    query: string,
    signal: AbortSignal,
    queryId?: string,
  ): Promise<arrow.Table<T>>;
  cancelQueryInternal?(queryId: string): Promise<void>;
  loadArrowInternal?(
    file: arrow.Table | Uint8Array,
    tableName: string,
    opts?: {schema?: string},
  ): Promise<void>;
  loadObjectsInternal?(
    file: Record<string, unknown>[],
    tableName: string,
    opts?: StandardLoadOptions,
  ): Promise<void>;
  loadFileInternal?(
    file: string | File,
    tableName: string,
    opts?: LoadFileOptions,
  ): Promise<void>;
}

/**
 * Settles like `promise`, or rejects with `signal.reason` once `signal` aborts.
 *
 * @internal
 */
export function rejectOnAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      });
    }),
  ]);
}

export function createBaseDuckDbConnector(
  {
    dbPath = ':memory:',
    initializationQuery = '',
    onInitialized,
  }: BaseDuckDbConnectorOptions = {},
  impl: BaseDuckDbConnectorImpl,
): DuckDbConnector {
  const state = {
    dbPath,
    initializationQuery,
    internalInitialized: false,
    internalInitializing: null as Promise<void> | null,
    initialized: false,
    initializing: null as Promise<void> | null,
    initController: null as AbortController | null,
    destroying: null as Promise<void> | null,
    activeQueries: new Map<string, AbortController>(),
  };

  const ensureInitialized = async () => {
    if (!state.internalInitialized && state.internalInitializing) {
      await state.internalInitializing;
    }
  };

  const open = async (signal: AbortSignal) => {
    // The connection being closed and the new one share the connector's state.
    if (state.destroying) await state.destroying;
    signal.throwIfAborted();
    await impl.initializeInternal?.(signal);
    signal.throwIfAborted();
    if (initializationQuery) {
      try {
        await impl.executeQueryInternal(initializationQuery, signal);
      } catch (err) {
        // The next initialize() opens again, so do not leave this one open.
        // After an abort, destroy() closes it.
        if (!signal.aborted) await impl.destroyInternal?.().catch(() => {});
        throw err;
      }
      signal.throwIfAborted();
    }
    state.internalInitialized = true;
  };

  const initialize = async () => {
    if (state.initialized) {
      return;
    }
    if (state.initializing) {
      return state.initializing;
    }
    const controller = new AbortController();
    const {signal} = controller;
    state.initController = controller;
    const steps = (async () => {
      if (!state.internalInitialized) {
        const opening = open(signal).finally(() => {
          if (state.internalInitializing === opening) {
            state.internalInitializing = null;
          }
        });
        state.internalInitializing = opening;
        await opening;
      }
      await onInitialized?.(connector, {signal});
      signal.throwIfAborted();
      state.initialized = true;
    })();
    const run = rejectOnAbort(steps, signal).finally(() => {
      if (state.initializing === run) {
        state.initializing = null;
      }
    });
    state.initializing = run;
    return run;
  };

  const destroy = async () => {
    state.initialized = false;
    state.internalInitialized = false;
    state.initializing = null;
    state.initController?.abort(
      new Error('DuckDB connector was destroyed during initialization'),
    );
    state.initController = null;
    const previous = state.destroying;
    const opening = state.internalInitializing;
    const run = (async () => {
      if (previous) await previous;
      // Closing before the open settles would miss what it still creates.
      if (opening) await opening.catch(() => {});
      await impl.destroyInternal?.();
    })();
    const settled = run
      .catch(() => {})
      .then(() => {
        if (state.destroying === settled) {
          state.destroying = null;
        }
      });
    state.destroying = settled;
    return run;
  };

  const generateQueryId = () =>
    `q_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

  const cancelQuery = async (queryId: string) => {
    const abortController = state.activeQueries.get(queryId);
    if (abortController) {
      abortController.abort();
      state.activeQueries.delete(queryId);
    }
    await impl.cancelQueryInternal?.(queryId);
  };

  const createQueryHandle = <T>(
    queryPromiseFactory: (signal: AbortSignal, queryId: string) => Promise<T>,
    options?: QueryOptions,
  ): QueryHandle<T> => {
    const abortController = new AbortController();
    const queryId = generateQueryId();
    if (options?.signal) {
      const userSignal = options.signal;
      if (userSignal.aborted) abortController.abort();
      else userSignal.addEventListener('abort', () => abortController.abort());
    }
    state.activeQueries.set(queryId, abortController);
    const resultPromise = queryPromiseFactory(
      abortController.signal,
      queryId,
    ).finally(() => {
      state.activeQueries.delete(queryId);
    });
    const handle: QueryHandle<T> = {
      result: resultPromise,
      signal: abortController.signal,
      cancel: async () => cancelQuery(queryId),
      then: resultPromise.then.bind(resultPromise),
      catch: resultPromise.catch.bind(resultPromise),
      finally: resultPromise.finally?.bind(resultPromise),
    } as unknown as QueryHandle<T>;
    return handle;
  };

  const execute = (sql: string, options?: QueryOptions): QueryHandle =>
    createQueryHandle(
      (signal, id) => impl.executeQueryInternal(sql, signal, id),
      options,
    );

  const query = <T extends arrow.TypeMap = any>(
    queryStr: string,
    options?: QueryOptions,
  ): QueryHandle<arrow.Table<T>> =>
    createQueryHandle(
      (signal, id) => impl.executeQueryInternal<T>(queryStr, signal, id),
      options,
    );

  const queryJson = <T = Record<string, any>>(
    queryStr: string,
    options?: QueryOptions,
  ): QueryHandle<Iterable<T>> =>
    createQueryHandle(async (signal, id) => {
      const table = await impl.executeQueryInternal(queryStr, signal, id);
      return createJsonRowAccessor({arrowTable: table});
    }, options);

  const loadFile = async (
    file: string | File,
    tableName: string,
    opts?: LoadFileOptions,
  ) => {
    if (impl.loadFileInternal) {
      return impl.loadFileInternal(file, tableName, opts);
    }
    if (file instanceof File) {
      throw new Error('Not implemented', {cause: {file, tableName, opts}});
    }
    const fileName = file;
    await ensureInitialized();
    if (opts && isSpatialLoadFileOptions(opts)) {
      await query(loadSpatial(tableName, fileName, opts));
    } else if (!opts?.method && /\.geojson$/i.test(fileName)) {
      try {
        await query(loadSpatial(tableName, fileName, opts ?? {}));
      } catch {
        await query(load('auto', tableName, fileName, opts));
      }
    } else {
      await query(load(opts?.method ?? 'auto', tableName, fileName, opts));
    }
  };

  const loadArrow = async (
    file: arrow.Table | Uint8Array,
    tableName: string,
    opts?: {schema?: string},
  ): Promise<void> => {
    if (impl.loadArrowInternal) {
      return impl.loadArrowInternal(file, tableName, opts);
    }
    throw new Error('Not implemented');
  };

  const loadObjects = async (
    file: Record<string, unknown>[],
    tableName: string,
    opts?: StandardLoadOptions,
  ) => {
    if (impl.loadObjectsInternal) {
      return impl.loadObjectsInternal(file, tableName, opts);
    }
    await ensureInitialized();
    await query(loadObjectsSql(tableName, file, opts));
  };

  const connector: DuckDbConnector = {
    initialize,
    destroy,
    execute,
    query,
    queryJson,
    loadFile,
    loadArrow,
    loadObjects,
  };

  return connector;
}
