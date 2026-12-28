import * as arrow from 'apache-arrow';
import {
  createBaseDuckDbConnector,
  rejectOnAbort,
  type BaseDuckDbConnectorImpl,
  type DuckDbConnector,
} from '../src';

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

function createStubImpl(overrides: Partial<BaseDuckDbConnectorImpl> = {}) {
  const calls: string[] = [];
  const impl: BaseDuckDbConnectorImpl = {
    async initializeInternal() {
      calls.push('initializeInternal');
    },
    async destroyInternal() {
      calls.push('destroyInternal');
    },
    async executeQueryInternal(query) {
      calls.push(`query:${query}`);
      return arrow.tableFromArrays({});
    },
    ...overrides,
  };
  return {impl, calls};
}

describe('createBaseDuckDbConnector onInitialized', () => {
  it('runs initializeInternal, initializationQuery, then onInitialized in order once across concurrent calls', async () => {
    const {impl, calls} = createStubImpl();
    const hookStarted = createDeferred<void>();
    const hookGate = createDeferred<void>();
    const received: DuckDbConnector[] = [];

    const connector = createBaseDuckDbConnector(
      {
        initializationQuery: 'SELECT 1',
        onInitialized: async (conn) => {
          calls.push('onInitialized:start');
          received.push(conn);
          hookStarted.resolve();
          await hookGate.promise;
          await conn.query('SELECT 2');
          calls.push('onInitialized:end');
        },
      },
      impl,
    );

    const p1 = connector.initialize();
    const p2 = connector.initialize();

    await hookStarted.promise;
    expect(calls).toEqual([
      'initializeInternal',
      'query:SELECT 1',
      'onInitialized:start',
    ]);

    hookGate.resolve();
    await Promise.all([p1, p2]);

    expect(calls).toEqual([
      'initializeInternal',
      'query:SELECT 1',
      'onInitialized:start',
      'query:SELECT 2',
      'onInitialized:end',
    ]);
    expect(received).toEqual([connector]);

    // Subsequent initialize() is a no-op
    await connector.initialize();
    expect(calls).toHaveLength(5);
  });

  it('retries only onInitialized when it throws, without re-running initializeInternal or initializationQuery', async () => {
    const {impl, calls} = createStubImpl();
    let attempts = 0;

    const connector = createBaseDuckDbConnector(
      {
        initializationQuery: 'SELECT 1',
        onInitialized: async () => {
          attempts += 1;
          calls.push(`onInitialized:${attempts}`);
          if (attempts === 1) {
            throw new Error('transient failure');
          }
        },
      },
      impl,
    );

    await expect(connector.initialize()).rejects.toThrow('transient failure');
    expect(calls).toEqual([
      'initializeInternal',
      'query:SELECT 1',
      'onInitialized:1',
    ]);

    // Second call skips initializeInternal and initializationQuery
    await connector.initialize();
    expect(calls).toEqual([
      'initializeInternal',
      'query:SELECT 1',
      'onInitialized:1',
      'onInitialized:2',
    ]);

    // Third call is a no-op once succeeded
    await connector.initialize();
    expect(calls).toHaveLength(4);
  });

  it('resets both initialization stages after destroy()', async () => {
    const {impl, calls} = createStubImpl();

    const connector = createBaseDuckDbConnector(
      {
        initializationQuery: 'SELECT 1',
        onInitialized: () => {
          calls.push('onInitialized');
        },
      },
      impl,
    );

    await connector.initialize();
    await connector.destroy();
    await connector.initialize();

    expect(calls).toEqual([
      'initializeInternal',
      'query:SELECT 1',
      'onInitialized',
      'destroyInternal',
      'initializeInternal',
      'query:SELECT 1',
      'onInitialized',
    ]);
  });

  it('does not deadlock when default loadObjects or loadFile runs inside onInitialized', async () => {
    const {impl, calls} = createStubImpl();

    const connector = createBaseDuckDbConnector(
      {
        onInitialized: async (conn) => {
          await conn.loadObjects([{id: 1}], 'seed_objects');
          await conn.loadFile('seed.csv', 'seed_file');
          calls.push('onInitialized:done');
        },
      },
      impl,
    );

    await connector.initialize();
    expect(
      calls.some((c) => c.startsWith('query:') && c.includes('seed_objects')),
    ).toBe(true);
    expect(
      calls.some((c) => c.startsWith('query:') && c.includes('seed_file')),
    ).toBe(true);
    expect(calls.at(-1)).toBe('onInitialized:done');
  });

  it('closes what a stale open created if destroy() is called while initializeInternal is in flight', async () => {
    const openGate = createDeferred<void>();
    const {impl, calls} = createStubImpl({
      async initializeInternal() {
        calls.push('initializeInternal:start');
        await openGate.promise;
        calls.push('initializeInternal:end');
      },
    });

    const connector = createBaseDuckDbConnector(
      {
        initializationQuery: 'SELECT 1',
        onInitialized: () => {
          calls.push('onInitialized');
        },
      },
      impl,
    );

    const initPromise = connector.initialize();
    const destroyPromise = connector.destroy();

    // Rejects at once, even though the open has not settled
    await expect(initPromise).rejects.toThrow(
      'DuckDB connector was destroyed during initialization',
    );
    expect(calls).toEqual(['initializeInternal:start']);

    openGate.resolve();
    await destroyPromise;
    expect(calls).toEqual([
      'initializeInternal:start',
      'initializeInternal:end',
      'destroyInternal',
    ]);

    // A fresh initialize() after destroy() runs cleanly
    await connector.initialize();
    expect(calls).toContain('query:SELECT 1');
    expect(calls).toContain('onInitialized');
  });

  it('passes a signal to initializeInternal so destroy() can end an open that hangs', async () => {
    const {impl, calls} = createStubImpl({
      initializeInternal: (signal) =>
        rejectOnAbort(new Promise<void>(() => {}), signal),
    });
    const connector = createBaseDuckDbConnector({}, impl);

    const initPromise = connector.initialize();
    initPromise.catch(() => {});
    await connector.destroy();

    await expect(initPromise).rejects.toThrow(
      'DuckDB connector was destroyed during initialization',
    );
    expect(calls).toEqual(['destroyInternal']);
  });

  it('initialize() called while destroy() is running waits for it before opening again', async () => {
    const closeGate = createDeferred<void>();
    const {impl, calls} = createStubImpl({
      async destroyInternal() {
        calls.push('destroyInternal:start');
        await closeGate.promise;
        calls.push('destroyInternal:end');
      },
    });
    const connector = createBaseDuckDbConnector({}, impl);

    await connector.initialize();
    const destroyPromise = connector.destroy();
    const initPromise = connector.initialize();
    closeGate.resolve();
    await Promise.all([destroyPromise, initPromise]);

    expect(calls).toEqual([
      'initializeInternal',
      'destroyInternal:start',
      'destroyInternal:end',
      'initializeInternal',
    ]);
  });

  it('closes the connection when initializationQuery fails, so a retry does not leak it', async () => {
    let failing = true;
    const {impl, calls} = createStubImpl({
      async executeQueryInternal(query) {
        calls.push(`query:${query}`);
        if (failing) throw new Error('bad init SQL');
        return arrow.tableFromArrays({});
      },
    });
    const connector = createBaseDuckDbConnector(
      {initializationQuery: 'SELECT 1'},
      impl,
    );

    await expect(connector.initialize()).rejects.toThrow('bad init SQL');
    failing = false;
    await connector.initialize();

    expect(calls).toEqual([
      'initializeInternal',
      'query:SELECT 1',
      'destroyInternal',
      'initializeInternal',
      'query:SELECT 1',
    ]);
  });

  it('does not mark connector initialized if destroy() is called while onInitialized is in flight', async () => {
    const hookStarted = createDeferred<void>();
    const hookGate = createDeferred<void>();
    const signals: AbortSignal[] = [];
    const {impl} = createStubImpl();

    const connector = createBaseDuckDbConnector(
      {
        onInitialized: async (_, {signal}) => {
          signals.push(signal);
          if (signals.length === 1) {
            hookStarted.resolve();
            await hookGate.promise;
          }
        },
      },
      impl,
    );

    const initPromise = connector.initialize();
    await hookStarted.promise;

    // Rejects without waiting for the hook
    initPromise.catch(() => {});
    await connector.destroy();
    await expect(initPromise).rejects.toThrow(
      'DuckDB connector was destroyed during initialization',
    );
    expect(signals[0]?.aborted).toBe(true);

    // The stale hook finishing must not end the next lifecycle early
    const secondInit = connector.initialize();
    hookGate.resolve();
    await secondInit;
    expect(signals).toHaveLength(2);
    expect(signals[1]?.aborted).toBe(false);
  });
});
