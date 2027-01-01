import {createWasmDuckDbConnector} from '../src/connectors/WasmDuckDbConnector';

// These checks run before the connector touches DuckDB-Wasm, so they work
// without a Worker or an initialized database.
describe('WasmDuckDbConnector temp objects', () => {
  const tempError = /temp tables aren't supported by the DuckDB-Wasm connector/;

  it('rejects temp: true in loadFile', async () => {
    const connector = createWasmDuckDbConnector();
    await expect(
      connector.loadFile('data.csv', 'staging', {method: 'auto', temp: true}),
    ).rejects.toThrow(tempError);
    await expect(
      connector.loadFile('data.csv', 'staging', {
        method: 'read_csv',
        temp: true,
      }),
    ).rejects.toThrow(/^loadFile: /);
  });

  it('rejects temp: true in loadObjects', async () => {
    const connector = createWasmDuckDbConnector();
    await expect(
      connector.loadObjects([{id: 1}], 'staging', {temp: true}),
    ).rejects.toThrow(/^loadObjects: temp tables aren't supported/);
  });

  it('does not reject non-temp loads for being temp', async () => {
    const connector = createWasmDuckDbConnector();
    // Uninitialized, so these fail later, for a different reason.
    await expect(
      connector.loadFile('data.csv', 'regular', {method: 'auto'}),
    ).rejects.toThrow('DuckDB connection not initialized');
    await expect(
      connector.loadObjects([{id: 1}], 'regular', {temp: false}),
    ).rejects.toThrow('DuckDB connection not initialized');
  });
});

describe('WasmDuckDbConnector destroy() during initialize()', () => {
  // A worker that never answers, like one whose script failed to load.
  class SilentWorker {
    static instances: SilentWorker[] = [];
    terminated = false;
    constructor() {
      SilentWorker.instances.push(this);
    }
    addEventListener() {}
    removeEventListener() {}
    postMessage() {}
    terminate() {
      this.terminated = true;
    }
  }

  const globals = globalThis as unknown as Record<string, unknown>;
  const original = {
    Worker: globals.Worker,
    window: globals.window,
    location: globals.location,
  };
  const bundles = {
    mvp: {mainModule: '/duckdb.wasm', mainWorker: '/duckdb.worker.js'},
  };
  const destroyedError = 'DuckDB connector was destroyed during initialization';

  beforeEach(() => {
    SilentWorker.instances = [];
    globals.Worker = SilentWorker;
    globals.window = globalThis;
    globals.location = {origin: 'http://localhost'};
  });

  afterEach(() => {
    Object.assign(globals, original);
  });

  it('rejects initialize() and terminates the worker', async () => {
    const connector = createWasmDuckDbConnector({bundles});
    const initPromise = connector.initialize();
    initPromise.catch(() => {});
    while (SilentWorker.instances.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    await connector.destroy();

    await expect(initPromise).rejects.toThrow(destroyedError);
    expect(SilentWorker.instances.map((w) => w.terminated)).toEqual([true]);
  });

  it('does not start a worker after destroy()', async () => {
    const connector = createWasmDuckDbConnector({bundles});
    const initPromise = connector.initialize();
    initPromise.catch(() => {});

    await connector.destroy();

    await expect(initPromise).rejects.toThrow(destroyedError);
    expect(SilentWorker.instances).toEqual([]);
  });
});
