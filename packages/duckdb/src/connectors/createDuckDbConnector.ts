import {DuckDbConnector} from '@sqlrooms/duckdb-core';
import {
  createWasmDuckDbConnector,
  WasmDuckDbConnector,
  WasmDuckDbConnectorOptions,
} from './WasmDuckDbConnector';
import {
  createWebSocketDuckDbConnector,
  WebSocketDuckDbConnectorOptions,
} from './WebSocketDuckDbConnector';

export type DuckDbConnectorType = 'wasm' | 'ws';

/**
 * Options for creating a DuckDB connector instance.
 * @deprecated Use `createWasmDuckDbConnector` or `createWebSocketDuckDbConnector` instead.
 * @public
 */
export type DuckDbConnectorOptions =
  | ({type: 'wasm'} & WasmDuckDbConnectorOptions)
  | {
      type: 'ws';
      /** WebSocket server URL */
      wsUrl?: string;
      /** SQL to run after connection */
      initializationQuery?: string;
      /** Optional hook invoked once per `initialize()` lifecycle */
      onInitialized?: WebSocketDuckDbConnectorOptions['onInitialized'];
    };

export function createDuckDbConnector(
  options: DuckDbConnectorOptions,
): DuckDbConnector {
  switch (options.type) {
    case 'wasm': {
      const {type, ...rest} = options;
      void type;
      return createWasmDuckDbConnector(rest);
    }
    case 'ws': {
      const {type, ...rest} = options;
      void type;
      return createWebSocketDuckDbConnector(rest);
    }
    default:
      throw new Error(
        `Unsupported DuckDB connector type: ${(options as {type: string}).type}`,
      );
  }
}

export {createWasmDuckDbConnector};
export type {WasmDuckDbConnector, WasmDuckDbConnectorOptions};

export function isWasmDuckDbConnector(
  connector: DuckDbConnector,
): connector is WasmDuckDbConnector {
  return (connector as any).type === 'wasm';
}
