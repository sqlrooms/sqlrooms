import {describe, expect, test} from '@jest/globals';
import type {DuckDbConnector} from '@sqlrooms/duckdb';
import {BaseRoomConfig, type DuckDbExtension} from '@sqlrooms/room-config';
import {createStore} from 'zustand';
import {
  createRoomShellSlice,
  type RoomShellSliceState,
} from '../src/RoomShellSlice';

type SliceProps = Parameters<typeof createRoomShellSlice>[0];

function createTestStore({
  type = 'wasm',
  failOn,
  execute = async () => undefined,
  ...props
}: Pick<SliceProps, 'extensionRepositories' | 'config'> & {
  type?: string;
  failOn?: string;
  execute?: (sql: string, signal?: AbortSignal) => Promise<unknown>;
} = {}) {
  const calls: string[] = [];
  const connector = {
    type,
    execute: (sql: string, options?: {signal?: AbortSignal}) => {
      calls.push(sql);
      return {
        result:
          sql === failOn
            ? Promise.reject(new Error('Download failed'))
            : execute(sql, options?.signal),
      };
    },
  } as unknown as DuckDbConnector;
  const store = createStore<RoomShellSliceState>()((set, get, api) =>
    createRoomShellSlice({connector, ...props})(
      set as any,
      get as any,
      api as any,
    ),
  );
  // Stub the DuckDB-backed helpers so only the extension statements and the
  // table creation are recorded, in order.
  store.setState((state) => ({
    db: {
      ...state.db,
      connectors: undefined,
      initialize: async () => undefined,
      getConnector: async () => connector,
      getTables: async () => [],
      createTableFromQuery: async (tableName: string, query: string) => {
        calls.push(`CREATE ${tableName} AS ${query}`);
        return {tableName, rowCount: 1};
      },
      getTableRowCount: async () => 1,
      refreshTableSchemas: async () => [],
    } as unknown as RoomShellSliceState['db'],
  }));
  return {store, calls};
}

const h3: DuckDbExtension = {name: 'h3', repository: 'community'};
const LOAD_H3 = ['INSTALL h3 FROM community', 'LOAD h3'];

const sqlDataSource = {
  type: 'sql' as const,
  tableName: 'cells',
  sqlQuery: 'SELECT 1',
};

describe('room extensions', () => {
  test('loads saved extensions before data source queries', async () => {
    const {store, calls} = createTestStore({
      config: {
        extensions: [{name: 'spatial'}, h3],
        dataSources: [sqlDataSource],
      },
    });

    await store.getState().room.initialize();
    const loadAll = ['INSTALL spatial FROM core', 'LOAD spatial', ...LOAD_H3];
    expect(calls.slice(0, 4)).toEqual(loadAll);
    expect(calls.at(-1)).toBe('CREATE cells AS SELECT 1');

    // Also when the database was closed and is opened again.
    await store.getState().room.destroy();
    calls.length = 0;
    await store.getState().room.initialize();
    expect(calls).toEqual(loadAll);
    expect(store.getState().room.extensionErrors).toEqual({});
  });

  test('loads extensions of a new config before its queries', async () => {
    const {store, calls} = createTestStore();
    const {room} = store.getState();

    room.setConfig({title: 'Room', dataSources: [], extensions: [h3]});
    await room.addDataSource(sqlDataSource);

    expect(calls).toEqual([...LOAD_H3, 'CREATE cells AS SELECT 1']);
  });

  test('adds, replaces and removes extensions', async () => {
    const {store, calls} = createTestStore();
    const {room} = store.getState();
    const getExtensions = () => store.getState().room.config.extensions;

    await room.addExtension(h3);
    expect(calls).toEqual(LOAD_H3);
    expect(getExtensions()).toEqual([h3]);

    await room.addExtension({name: 'H3', repository: 'community'});
    expect(getExtensions()).toEqual([{name: 'H3', repository: 'community'}]);

    room.removeExtension('h3');
    expect(getExtensions()).toEqual([]);
  });

  test('opens the room if an extension cannot be loaded', async () => {
    const {store, calls} = createTestStore({
      config: {
        extensions: [{name: 'broken'}, h3],
        dataSources: [sqlDataSource],
      },
      failOn: 'INSTALL broken FROM core',
    });

    await store.getState().room.initialize();

    const {extensionErrors, dataSourceStates} = store.getState().room;
    expect(extensionErrors).toEqual({broken: 'Download failed'});
    expect(calls).toEqual(expect.arrayContaining(LOAD_H3));
    expect(dataSourceStates.cells?.status).toBe('READY');

    store.getState().room.removeExtension('broken');
    expect(store.getState().room.extensionErrors).toEqual({});
  });

  test('ignores the failure of an extension removed while loading', async () => {
    let fail = (_error: Error) => {};
    const pending = new Promise((_, reject) => (fail = reject));
    const {store} = createTestStore({
      config: {extensions: [h3]},
      execute: () => pending,
    });

    const initialized = store.getState().room.initialize();
    await new Promise((resolve) => setTimeout(resolve));
    store.getState().room.removeExtension('h3');
    fail(new Error('Download failed'));
    await initialized;

    expect(store.getState().room.extensionErrors).toEqual({});
  });

  test('keeps newer results when an older load finishes', async () => {
    let failH3 = true;
    let finishSlow = () => {};
    const slow = new Promise<void>((resolve) => (finishSlow = resolve));
    const {store} = createTestStore({
      config: {extensions: [h3, {name: 'slow'}]},
      execute: async (sql) => {
        if (sql.includes('broken')) throw new Error('Not found');
        if (sql.includes('h3') && failH3) throw new Error('Download failed');
        if (sql.includes('slow')) await slow;
      },
    });
    const {room} = store.getState();

    const initialized = room.initialize();
    await new Promise((resolve) => setTimeout(resolve));
    expect(store.getState().room.extensionErrors).toEqual({
      h3: 'Download failed',
    });

    failH3 = false;
    await room.addExtension(h3);
    room.setConfig({
      ...store.getState().room.config,
      extensions: [{name: 'broken'}],
    });
    await room.addDataSource(sqlDataSource);
    expect(store.getState().room.extensionErrors).toEqual({
      broken: 'Not found',
    });

    finishSlow();
    await initialized;
    expect(store.getState().room.extensionErrors).toEqual({
      broken: 'Not found',
    });
  });

  test.each([
    [
      'removed',
      (room: RoomShellSliceState['room']) => room.removeExtension('H3'),
    ],
    [
      'replaced by a new config',
      (room: RoomShellSliceState['room']) =>
        room.setConfig({title: 'Room', dataSources: []}),
    ],
  ])('does not save an extension %s while loading', async (_, change) => {
    let finish = () => {};
    const pending = new Promise<void>((resolve) => (finish = resolve));
    const {store} = createTestStore({execute: () => pending});

    const added = store.getState().room.addExtension(h3);
    change(store.getState().room);
    finish();

    await expect(added).rejects.toThrow('was not added');
    expect(store.getState().room.config.extensions ?? []).toEqual([]);
  });

  test('loads extensions added while a batch of queries runs', async () => {
    let finish = () => {};
    const pending = new Promise<void>((resolve) => (finish = resolve));
    const other = {...sqlDataSource, tableName: 'other'};
    const config = {title: 'Room', dataSources: [sqlDataSource, other]};
    const {store, calls} = createTestStore({
      config: {...config, extensions: [{name: 'spatial'}]},
      execute: () => pending,
    });

    const initialized = store.getState().room.initialize();
    await new Promise((resolve) => setTimeout(resolve));
    store
      .getState()
      .room.setConfig({...config, extensions: [{name: 'spatial'}, h3]});
    finish();
    await initialized;

    const firstQuery = calls.findIndex((sql) => sql.startsWith('CREATE'));
    expect(calls.slice(0, firstQuery)).toEqual(expect.arrayContaining(LOAD_H3));
    expect(calls.filter((sql) => sql.startsWith('CREATE'))).toHaveLength(2);
  });

  test('runs a query once if another source is added while loading', async () => {
    const {store, calls} = createTestStore({
      config: {extensions: [h3]},
      execute: () => new Promise((resolve) => setTimeout(resolve, 5)),
    });
    const {room} = store.getState();

    await Promise.all([
      room.addDataSource(sqlDataSource),
      room.addDataSource({...sqlDataSource, tableName: 'other'}),
    ]);

    expect(calls.filter((sql) => sql.startsWith('CREATE')).sort()).toEqual([
      'CREATE cells AS SELECT 1',
      'CREATE other AS SELECT 1',
    ]);
  });

  test('cancels loading without recording an error', async () => {
    const {store, calls} = createTestStore({
      config: {extensions: [h3]},
      execute: (_, signal) =>
        new Promise((_, reject) =>
          signal?.addEventListener('abort', () => reject(signal.reason)),
        ),
    });
    const controller = new AbortController();

    const added = store
      .getState()
      .room.addOrUpdateSqlQueryDataSource(
        'cells',
        'SELECT 1',
        undefined,
        controller.signal,
      );
    await new Promise((resolve) => setTimeout(resolve));
    controller.abort();

    await expect(added).rejects.toThrow('abort');
    expect(calls).toEqual(['INSTALL h3 FROM community']);
    expect(store.getState().room.extensionErrors).toEqual({});
  });

  test('reports an error for any valid extension name', async () => {
    const {store} = createTestStore({
      config: {extensions: [{name: '__proto__', repository: 'acme'}]},
    });
    await store.getState().room.initialize();
    expect(Object.keys(store.getState().room.extensionErrors)).toEqual([
      '__proto__',
    ]);
  });

  test('keeps the error of a failed query if its old table exists', async () => {
    const {store} = createTestStore();
    store.setState((state) => ({
      db: {
        ...state.db,
        tables: [{tableName: 'cells'}],
        createTableFromQuery: async () => {
          throw new Error('Function h3 does not exist');
        },
      } as unknown as RoomShellSliceState['db'],
    }));

    await store.getState().room.addDataSource(sqlDataSource);
    await new Promise((resolve) => setTimeout(resolve));

    expect(store.getState().room.dataSourceStates.cells?.status).toBe('ERROR');
  });
});

describe('extensionRepositories', () => {
  test('maps labels to repositories defined by the app', async () => {
    const {store, calls} = createTestStore({
      type: 'ws',
      extensionRepositories: {
        community: {allow: ['H3']},
        acme: {registeredName: 'extensions.acme.com', allow: 'all'},
        mirror: {url: 'https://mirror.acme.com', allow: ['spatial']},
      },
    });
    const {room} = store.getState();

    await room.addExtension(h3);
    await room.addExtension({name: 'geo', repository: 'acme'});
    await room.addExtension({name: 'spatial', repository: 'mirror'});

    expect(calls).toEqual([
      ...LOAD_H3,
      'INSTALL geo FROM extensions.acme.com',
      'LOAD geo FROM extensions.acme.com',
      "INSTALL spatial FROM 'https://mirror.acme.com'",
      'LOAD spatial',
    ]);
  });

  test.each<[string, string, DuckDbExtension, SliceProps]>([
    ['core on a server', 'ws', {name: 'spatial'}, {}],
    ['community on a server', 'ws', h3, {}],
    ['an unknown label', 'wasm', {name: 'x', repository: 'acme'}, {}],
    ['core_nightly', 'wasm', {name: 'x', repository: 'core_nightly'}, {}],
    [
      'an inherited object key',
      'wasm',
      {name: 'x', repository: 'constructor'},
      {},
    ],
    [
      'an extension that is not listed',
      'wasm',
      {name: 'shellfs', repository: 'community'},
      {extensionRepositories: {community: {allow: ['h3']}}},
    ],
    [
      'a default that the app replaced',
      'wasm',
      h3,
      {extensionRepositories: {core: {allow: 'all'}}},
    ],
  ])('blocks %s', async (_, type, extension, props) => {
    const added = createTestStore({type, ...props});
    await expect(
      added.store.getState().room.addExtension(extension),
    ).rejects.toThrow('allow');
    expect(added.calls).toEqual([]);
    expect(added.store.getState().room.config.extensions).toBeUndefined();

    const saved = createTestStore({
      type,
      ...props,
      config: {extensions: [extension]},
    });
    await saved.store.getState().room.initialize();
    expect(saved.calls).toEqual([]);
    expect(saved.store.getState().room.extensionErrors).toEqual({
      [extension.name]: expect.stringContaining('allow'),
    });
  });

  test('does not accept a URL from a room', async () => {
    const extension = {name: 'x', repository: 'https://example.com'};
    expect(
      BaseRoomConfig.safeParse({title: 'Room', extensions: [extension]})
        .success,
    ).toBe(false);

    // Also when the config was not validated.
    const {store, calls} = createTestStore({config: {extensions: [extension]}});
    await store.getState().room.initialize();
    expect(calls).toEqual([]);
    expect(store.getState().room.extensionErrors.x).toContain('not allowed');
  });
});
