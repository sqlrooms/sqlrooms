import {
  createWebSocketDuckDbConnector,
  type WebSocketDuckDbConnector,
} from '../src/connectors/WebSocketDuckDbConnector';

class MockWebSocket {
  static OPEN = 1;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.OPEN;
  binaryType = 'arraybuffer';
  onopen: (() => void) | null = null;
  onmessage: ((event: {data: string}) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: Array<Record<string, unknown>> = [];

  constructor(public url: string) {
    MockWebSocket.instances.push(this);
    queueMicrotask(() => {
      this.onopen?.();
    });
  }

  send(raw: string) {
    const msg = JSON.parse(raw) as Record<string, unknown>;
    this.sent.push(msg);
    if (msg.type === 'arrow' && typeof msg.queryId === 'string') {
      queueMicrotask(() => {
        this.onmessage?.({
          data: JSON.stringify({type: 'ok', queryId: msg.queryId}),
        });
      });
    }
  }

  close() {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.();
  }
}

describe('WebSocketDuckDbConnector onInitialized', () => {
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    MockWebSocket.instances = [];
    (globalThis as unknown as {WebSocket: typeof MockWebSocket}).WebSocket =
      MockWebSocket;
  });

  afterEach(() => {
    globalThis.WebSocket = originalWebSocket;
  });

  it('invokes onInitialized once per initialize() lifecycle and does not re-run it on reconnect()', async () => {
    const events: string[] = [];
    let receivedConnector: WebSocketDuckDbConnector | null = null;

    const connector = createWebSocketDuckDbConnector({
      wsUrl: 'ws://localhost:4000',
      initializationQuery: 'SELECT 1',
      onInitialized: async (conn) => {
        receivedConnector = conn;
        events.push(`onInitialized:${conn.type}:${conn.connectionStatus}`);
        await conn.query('SELECT 2');
      },
    });

    await connector.initialize();

    expect(receivedConnector).toBe(connector);
    expect(events).toEqual(['onInitialized:ws:connected']);
    expect(MockWebSocket.instances[0]?.sent.map((m) => m.sql)).toEqual([
      'SELECT 1',
      'SELECT 2',
    ]);

    // Simulate socket drop + reconnect(): reruns initializationQuery only
    MockWebSocket.instances[0]?.close();
    await connector.reconnect();

    expect(events).toEqual(['onInitialized:ws:connected']);
    expect(MockWebSocket.instances[1]?.sent.map((m) => m.sql)).toEqual([
      'SELECT 1',
    ]);

    // destroy() + initialize() runs onInitialized again
    await connector.destroy();
    await connector.initialize();
    expect(events).toEqual([
      'onInitialized:ws:connected',
      'onInitialized:ws:connected',
    ]);

    await connector.destroy();
  });

  it('destroy() ends an initialize() that waits for a server that never answers', async () => {
    const connector = createWebSocketDuckDbConnector({authToken: 'token'});
    const initPromise = connector.initialize();
    initPromise.catch(() => {});

    await connector.destroy();

    await expect(initPromise).rejects.toThrow(
      'DuckDB connector was destroyed during initialization',
    );
    expect(connector.connectionStatus).toBe('idle');
  });
});
