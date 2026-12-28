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
  ...props
}: Pick<SliceProps, 'extensionRepositories' | 'config'> & {
  type?: string;
  failOn?: string;
} = {}) {
  const calls: string[] = [];
  const connector = {
    type,
    execute: (sql: string) => {
      calls.push(sql);
      return {
        result:
          sql === failOn
            ? Promise.reject(new Error('Download failed'))
            : Promise.resolve(),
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
  test('loads saved extensions once, before data source queries', async () => {
    const {store, calls} = createTestStore({
      config: {
        extensions: [{name: 'spatial'}, h3],
        dataSources: [sqlDataSource],
      },
    });

    await store.getState().room.initialize();
    await store
      .getState()
      .room.addOrUpdateSqlQueryDataSource('more', 'SELECT 2');

    expect(calls).toEqual([
      'INSTALL spatial FROM core',
      'LOAD spatial',
      ...LOAD_H3,
      'CREATE cells AS SELECT 1',
      'CREATE more AS SELECT 2',
    ]);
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
    expect(calls).toEqual(LOAD_H3);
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
