import {MDConnection, MDConnectionParams} from '@motherduck/wasm-client';
import {
  BaseDuckDbConnectorImpl,
  createBaseDuckDbConnector,
  DuckDbConnector,
  rejectOnAbort,
} from '@sqlrooms/duckdb';
import * as arrow from 'apache-arrow';
import {RecordBatch} from 'apache-arrow';

export type MotherDuckDbConnectorType = 'wasm-motherduck';

export type MotherDuckDbConnectorOptions = {
  type: MotherDuckDbConnectorType;
} & WasmMotherDuckDbConnectorOptions;

export function isWasmMotherDuckDbConnector(
  connector: DuckDbConnector,
): connector is WasmMotherDuckDbConnector {
  return (connector as any).type === 'wasm-motherduck';
}

export interface WasmMotherDuckDbConnectorOptions extends MDConnectionParams {
  initializationQuery?: string;
  /**
   * Optional hook invoked once per connector initialization lifecycle, after
   * the MotherDuck connection is ready and `initializationQuery` has completed,
   * and before `initialize()` resolves.
   *
   * Receives the initialized `WasmMotherDuckDbConnector` (with
   * `getConnection()` available).
   *
   * `context.signal` aborts on `destroy()`. Do not await
   * `connector.initialize()` or DuckDB slice methods such as
   * `db.getConnector()` inside this hook: they wait for it and never resolve.
   */
  onInitialized?: (
    connector: WasmMotherDuckDbConnector,
    context: {signal: AbortSignal},
  ) => Promise<void> | void;
}

export interface WasmMotherDuckDbConnector extends DuckDbConnector {
  getConnection(): MDConnection;
  readonly type: 'wasm-motherduck';
}

export function createWasmMotherDuckDbConnector(
  options: WasmMotherDuckDbConnectorOptions,
): WasmMotherDuckDbConnector {
  const {initializationQuery = '', onInitialized, ...params} = options;
  let connection: MDConnection | null = null;

  const impl: BaseDuckDbConnectorImpl = {
    async initializeInternal(signal) {
      connection = MDConnection.create(params);
      await rejectOnAbort(connection.isInitialized(), signal);
    },

    async destroyInternal() {
      if (connection) {
        await connection.close();
        connection = null;
      }
    },

    async executeQueryInternal(
      query: string,
      signal: AbortSignal,
      id: string,
    ): Promise<arrow.Table> {
      if (!connection) {
        throw new Error('MotherDuck connection not initialized');
      }

      // Check if already cancelled before starting
      if (signal.aborted) {
        throw new DOMException('Query was cancelled', 'AbortError');
      }

      // Not using evaluateQueuedQuery which supports cancellation
      // because it doesn't provide arrow results
      const result = await connection.evaluateStreamingQuery(query);
      const batches = new Array<RecordBatch<any>>();

      for await (const batch of result.arrowStream) {
        // Check for cancellation before processing each batch
        if (signal.aborted) {
          throw new DOMException('Query was cancelled', 'AbortError');
        }
        batches.push(batch);
      }

      return new arrow.Table(batches);
    },

    async cancelQueryInternal(queryId: string) {
      // Cancellation is handled by checking AbortSignal in the stream reading loop
      // No server-side cancellation is performed since evaluateStreamingQuery doesn't provide queryId
    },
  };

  const base = createBaseDuckDbConnector(
    {
      initializationQuery,
      onInitialized: onInitialized
        ? (_, context) => onInitialized(connector, context)
        : undefined,
    },
    impl,
  );

  const connector: WasmMotherDuckDbConnector = {
    ...base,
    getConnection() {
      if (!connection) {
        throw new Error('MotherDuck connection not initialized');
      }
      return connection;
    },
    get type() {
      return 'wasm-motherduck' as const;
    },
  };

  return connector;
}
