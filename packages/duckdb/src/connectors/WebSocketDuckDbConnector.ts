import {
  BaseDuckDbConnectorImpl,
  DuckDbConnector,
  createBaseDuckDbConnector,
  rejectOnAbort,
} from '@sqlrooms/duckdb-core';
import {
  literalToSQL,
  load,
  loadObjects,
  loadSpatial,
} from '@sqlrooms/duckdb-core';

import {
  LoadFileOptions,
  StandardLoadOptions,
  isSpatialLoadFileOptions,
} from '@sqlrooms/room-config';
import {splitFilePath} from '@sqlrooms/utils/core';
import * as arrow from 'apache-arrow';

/**
 * Options for the WebSocket DuckDB connector.
 *
 * @public
 */
export interface WebSocketDuckDbConnectorOptions {
  /**
   * WebSocket endpoint of the DuckDB server.
   */
  wsUrl?: string;

  /** SQL to run after initialization */
  initializationQuery?: string;

  /**
   * Optional hook invoked once per `initialize()` lifecycle (reset on
   * `destroy()`), after the socket is connected and `initializationQuery` has
   * completed.
   *
   * Does not re-run when the socket reopens. `initializationQuery` re-runs only
   * on an explicit `reconnect()`, not when a query reopens a dropped socket; use
   * `onConnectionStatusChange` to react to every reopen.
   *
   * `context.signal` aborts on `destroy()`. Do not await
   * `connector.initialize()` or DuckDB slice methods such as
   * `db.getConnector()` inside this hook: they wait for it and never resolve.
   */
  onInitialized?: (
    connector: WebSocketDuckDbConnector,
    context: {signal: AbortSignal},
  ) => Promise<void> | void;

  /** Optional handler for server notifications `{ type: 'notify', payload }` */
  onNotification?: (payload: any) => void;

  /** Optional handler for persistent WebSocket connection lifecycle changes. */
  onConnectionStatusChange?: (status: WebSocketDuckDbConnectionStatus) => void;

  /** Optional list of channels to subscribe to upon (re)connect */
  subscribeChannels?: string[];

  /** Optional bearer token to authenticate with the server */
  authToken?: string;
}

/**
 * Persistent WebSocket connection lifecycle status.
 *
 * @public
 */
export type WebSocketDuckDbConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'disconnected';

export interface WebSocketDuckDbConnector extends DuckDbConnector {
  readonly type: 'ws';

  /**
   * Current persistent WebSocket connection status.
   */
  readonly connectionStatus: WebSocketDuckDbConnectionStatus;

  /**
   * Subscribe to persistent WebSocket connection lifecycle changes.
   *
   * @returns Unsubscribe callback.
   */
  subscribeConnectionStatus(
    listener: (status: WebSocketDuckDbConnectionStatus) => void,
  ): () => void;

  /**
   * Reopen the persistent WebSocket and rerun `initializationQuery` without
   * destroying the connector instance (does not re-run `onInitialized`).
   */
  reconnect(): Promise<void>;
}

/**
 * Create a DuckDB connector that talks to a WebSocket backend.
 *
 * Protocol expectations (as implemented by the servers):
 * - Persistent connection; messages are correlated via `queryId`.
 * - Client sends JSON: `{ type: 'arrow', sql: string, queryId?: string }`.
 * - Server responds with a binary frame for Arrow results using framing:
 *   `[4-byte big-endian header length][header JSON { type, queryId }][Arrow IPC stream bytes]`.
 * - Errors are sent as JSON text frames: `{ type: 'error', queryId, error }`.
 * - Cancellation: client sends `{ type: 'cancel', queryId }` and keeps socket open.
 * - Notifications: server may push `{ type: 'notify', payload }` as JSON text.
 */
/**
 * Create a WebSocket-based DuckDB connector.
 *
 * @public
 */
export function createWebSocketDuckDbConnector(
  options: WebSocketDuckDbConnectorOptions = {},
): WebSocketDuckDbConnector {
  const {
    wsUrl = 'ws://localhost:4000',
    initializationQuery = '',
    onInitialized,
    subscribeChannels,
    authToken,
  } = options;

  // Persistent socket and per-query waiters
  let socket: WebSocket | null = null;
  let opening: Promise<void> | null = null;
  let intentionalClose = false;
  let connectionStatus: WebSocketDuckDbConnectionStatus = 'idle';
  const connectionStatusListeners = new Set<
    (status: WebSocketDuckDbConnectionStatus) => void
  >();
  const lastSubscribedChannels: string[] | undefined = subscribeChannels;
  const pending = new Map<
    string,
    {
      resolve: (table: arrow.Table<any>) => void;
      reject: (err: any) => void;
    }
  >();
  const pendingUploads = new Map<
    string,
    {
      resolve: () => void;
      reject: (err: any) => void;
    }
  >();

  const closeAndRejectAll = (reason: string) => {
    for (const [qid, waiter] of pending.entries()) {
      try {
        waiter.reject(new Error(reason));
        // eslint-disable-next-line no-empty
      } catch {}
      pending.delete(qid);
    }
    for (const [qid, waiter] of pendingUploads.entries()) {
      try {
        waiter.reject(new Error(reason));
        // eslint-disable-next-line no-empty
      } catch {}
      pendingUploads.delete(qid);
    }
  };

  const setConnectionStatus = (status: WebSocketDuckDbConnectionStatus) => {
    if (connectionStatus === status) return;
    connectionStatus = status;
    try {
      options.onConnectionStatusChange?.(status);
      // eslint-disable-next-line no-empty
    } catch {}
    for (const listener of connectionStatusListeners) {
      try {
        listener(status);
        // eslint-disable-next-line no-empty
      } catch {}
    }
  };

  // Guard to avoid duplicate subscribe sends on open + initialize
  const resubscribe = () => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    if (!lastSubscribedChannels || lastSubscribedChannels.length === 0) return;
    for (const ch of lastSubscribedChannels) {
      try {
        socket.send(JSON.stringify({type: 'subscribe', channel: ch}));
        // eslint-disable-next-line no-empty
      } catch {}
    }
  };

  const ensureSocket = (): Promise<void> => {
    if (socket && socket.readyState === WebSocket.OPEN)
      return Promise.resolve();
    if (opening) return opening;
    setConnectionStatus('connecting');
    opening = new Promise<void>((resolve, reject) => {
      try {
        const ws = new WebSocket(wsUrl);
        socket = ws;
        intentionalClose = false;
        ws.binaryType = 'arraybuffer';

        let authAcked = !authToken;

        ws.onopen = () => {
          // If auth is required, perform first-message auth and wait for ack
          try {
            if (authToken) {
              try {
                ws.send(JSON.stringify({type: 'auth', token: authToken}));
                // eslint-disable-next-line no-empty
              } catch {}
            } else {
              // No auth required; resolve immediately
              opening = null;
              resubscribe();
              setConnectionStatus('connected');
              resolve();
            }
            // eslint-disable-next-line no-empty
          } catch {}
        };

        ws.onmessage = (event: MessageEvent) => {
          (async () => {
            if (typeof event.data === 'string') {
              let parsed: any;
              try {
                parsed = JSON.parse(event.data);
              } catch {
                return;
              }
              const t = parsed?.type;
              if (!authAcked) {
                if (t === 'authAck') {
                  authAcked = true;
                  opening = null;
                  // Subscribe once authed
                  resubscribe();
                  setConnectionStatus('connected');
                  resolve();
                } else if (t === 'error') {
                  const msg = parsed?.error || 'Unauthorized';
                  opening = null;
                  setConnectionStatus('disconnected');
                  reject(new Error(msg));
                  try {
                    ws.close();
                    // eslint-disable-next-line no-empty
                  } catch {}
                  socket = null;
                }
                return;
              }
              if (t === 'cancelAck') return;
              if (t === 'notify') {
                const payload = parsed?.payload;
                try {
                  options.onNotification?.(payload);
                  // eslint-disable-next-line no-empty
                } catch {}
                return;
              }
              // After initialization: if we ever receive a global unauthorized error, throw and close
              if (t === 'error') {
                const errMsg = String(parsed?.error || '').toLowerCase();
                const hasQid = typeof parsed?.queryId === 'string';
                if (!hasQid && errMsg.includes('unauthorized')) {
                  closeAndRejectAll('Unauthorized');
                  try {
                    ws.close();
                    // eslint-disable-next-line no-empty
                  } catch {}
                  socket = null;
                  return;
                }
              }
              const qid: string | undefined = parsed?.queryId;
              if (qid) {
                const uploadWaiter = pendingUploads.get(qid);
                if (uploadWaiter) {
                  if (t === 'uploadAck') {
                    pendingUploads.delete(qid);
                    uploadWaiter.resolve();
                  } else if (t === 'error') {
                    pendingUploads.delete(qid);
                    uploadWaiter.reject(
                      new Error(parsed?.error || 'Arrow upload failed'),
                    );
                  }
                  return;
                }
              }
              if (!qid) return;
              const waiter = pending.get(qid);
              if (!waiter) return;
              if (t === 'error') {
                pending.delete(qid);
                waiter.reject(new Error(parsed?.error || 'Unknown error'));
              } else if (t === 'ok') {
                // Server acknowledged an arrow query with no result set
                pending.delete(qid);
                const empty = arrow.tableFromArrays(
                  {},
                ) as unknown as arrow.Table;
                waiter.resolve(empty);
              }
              return;
            }

            // Binary result: [4-byte BE header length][header JSON][Arrow bytes]
            let buffer: ArrayBuffer;
            if (event.data instanceof ArrayBuffer) buffer = event.data;
            else if (event.data instanceof Blob)
              buffer = await event.data.arrayBuffer();
            else return;

            const view = new DataView(buffer, 0, 4);
            const headerLen = view.getUint32(0, false);
            const headerStart = 4;
            const headerEnd = headerStart + headerLen;
            const headerBytes = new Uint8Array(
              buffer.slice(headerStart, headerEnd),
            );
            const headerStr = new TextDecoder().decode(headerBytes);
            let header: any;
            try {
              header = JSON.parse(headerStr);
            } catch {
              return;
            }
            const qid = header?.queryId as string | undefined;
            if (!qid) return;
            const waiter = pending.get(qid);
            if (!waiter) return;

            const arrowBytes = new Uint8Array(buffer.slice(headerEnd));
            try {
              const reader = await arrow.RecordBatchReader.from(arrowBytes);
              const batches: arrow.RecordBatch[] = [];
              for await (const batch of reader) batches.push(batch);
              const table = batches.length
                ? new arrow.Table(reader.schema, batches)
                : (arrow.tableFromArrays({}) as unknown as arrow.Table);
              pending.delete(qid);
              waiter.resolve(table);
            } catch (e) {
              pending.delete(qid);
              waiter.reject(e);
            }
          })();
        };

        ws.onerror = () => {
          if (opening) {
            opening = null;
            reject(new Error('WebSocket connection error'));
          } else {
            closeAndRejectAll('WebSocket error');
          }
          try {
            ws.close();
            // eslint-disable-next-line no-empty
          } catch {}
          setConnectionStatus('disconnected');
        };

        ws.onclose = () => {
          if (opening) {
            opening = null;
            reject(new Error('WebSocket closed during open'));
          }
          closeAndRejectAll('WebSocket closed');
          socket = null;
          setConnectionStatus(intentionalClose ? 'idle' : 'disconnected');
          intentionalClose = false;
        };
      } catch (e) {
        opening = null;
        setConnectionStatus('disconnected');
        reject(e);
      }
    });
    return opening;
  };

  const impl: BaseDuckDbConnectorImpl = {
    async initializeInternal(signal) {
      await rejectOnAbort(ensureSocket(), signal);
      // Subscribe on initialize, too (if socket was already open)
      resubscribe();
    },

    async destroyInternal() {
      try {
        intentionalClose = true;
        socket?.close();
        // eslint-disable-next-line no-empty
      } catch {}
      socket = null;
      setConnectionStatus('idle');
    },

    async executeQueryInternal<T extends arrow.TypeMap = any>(
      query: string,
      signal: AbortSignal,
      queryId?: string,
    ): Promise<arrow.Table<T>> {
      if (signal.aborted) {
        throw new DOMException('Query was cancelled', 'AbortError');
      }
      await ensureSocket();
      const qid =
        queryId || `q_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      return new Promise<arrow.Table<T>>((resolve, reject) => {
        const onAbort = () => {
          try {
            if (socket && socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({type: 'cancel', queryId: qid}));
            }
            // eslint-disable-next-line no-empty
          } catch {}
          pending.delete(qid);
          reject(new DOMException('Query was cancelled', 'AbortError'));
        };
        signal.addEventListener('abort', onAbort, {once: true});

        pending.set(qid, {
          resolve: (t) => {
            try {
              signal.removeEventListener('abort', onAbort);
              // eslint-disable-next-line no-empty
            } catch {}
            resolve(t as arrow.Table<T>);
          },
          reject: (e) => {
            try {
              signal.removeEventListener('abort', onAbort);
              // eslint-disable-next-line no-empty
            } catch {}
            reject(e);
          },
        });

        try {
          socket!.send(
            JSON.stringify({
              type: 'arrow',
              sql: query,
              queryId: qid,
            }),
          );
        } catch (e) {
          pending.delete(qid);
          try {
            signal.removeEventListener('abort', onAbort);
            // eslint-disable-next-line no-empty
          } catch {}
          reject(e);
        }
      });
    },

    async loadFileInternal(
      file: string | File,
      tableName: string,
      opts?: LoadFileOptions,
    ) {
      // This backend executes SQL on a remote DuckDB. For local files, the path must
      // be accessible to the server process.
      const filePath = file instanceof File ? file.name : file;
      const {ext} = splitFilePath(filePath);
      if (ext === 'arrow') {
        // No dedicated insert endpoint over WS; fall back to SQL semantics.
        // Users should provide a server-accessible path.
        const sql = `CREATE OR REPLACE TABLE ${tableName} AS SELECT * FROM read_ipc(${literalToSQL(filePath)})`;
        await impl.executeQueryInternal?.(sql, new AbortController().signal);
        return;
      }

      let sql: string;
      if (opts && isSpatialLoadFileOptions(opts)) {
        sql = loadSpatial(tableName, filePath, opts);
      } else if (!opts?.method && /\.geojson$/i.test(filePath)) {
        sql = loadSpatial(tableName, filePath, opts ?? {});
        try {
          await impl.executeQueryInternal?.(sql, new AbortController().signal);
          return;
        } catch {
          sql = load('auto', tableName, filePath, opts);
        }
      } else {
        sql = load(opts?.method ?? 'auto', tableName, filePath, opts);
      }
      await impl.executeQueryInternal?.(sql, new AbortController().signal);
    },

    async loadArrowInternal(file: arrow.Table | Uint8Array, tableName: string) {
      await ensureSocket();
      const qid = `upload_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      const payload =
        file instanceof Uint8Array ? file : arrow.tableToIPC(file, 'stream');
      const header = new TextEncoder().encode(
        JSON.stringify({
          type: 'uploadArrow',
          queryId: qid,
          tableName,
        }),
      );
      const framed = new Uint8Array(4 + header.length + payload.length);
      new DataView(framed.buffer, framed.byteOffset, 4).setUint32(
        0,
        header.length,
        false,
      );
      framed.set(header, 4);
      framed.set(payload, 4 + header.length);
      await new Promise<void>((resolve, reject) => {
        pendingUploads.set(qid, {
          resolve: () => resolve(),
          reject: (err) => reject(err),
        });
        try {
          socket!.send(framed);
        } catch (error) {
          pendingUploads.delete(qid);
          reject(error);
        }
      });
    },

    async loadObjectsInternal(
      file: Record<string, unknown>[],
      tableName: string,
      opts?: StandardLoadOptions,
    ) {
      const sql = loadObjects(tableName, file, opts);
      await impl.executeQueryInternal?.(sql, new AbortController().signal);
    },
  };

  const base = createBaseDuckDbConnector(
    {
      initializationQuery: initializationQuery,
      onInitialized: onInitialized
        ? (_, context) => onInitialized(connector, context)
        : undefined,
    },
    impl,
  );

  const connector: WebSocketDuckDbConnector = {
    ...base,
    get type() {
      return 'ws' as const;
    },
    get connectionStatus() {
      return connectionStatus;
    },
    subscribeConnectionStatus(listener) {
      connectionStatusListeners.add(listener);
      return () => {
        connectionStatusListeners.delete(listener);
      };
    },
    async reconnect() {
      await ensureSocket();
      if (initializationQuery) {
        await impl.executeQueryInternal(
          initializationQuery,
          new AbortController().signal,
        );
      }
    },
  };

  return connector;
}
