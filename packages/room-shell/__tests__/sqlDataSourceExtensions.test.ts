import {describe, expect, test} from '@jest/globals';
import type {DuckDbConnector} from '@sqlrooms/duckdb';
import {createStore} from 'zustand';
import {
  createRoomShellSlice,
  type RoomShellSliceState,
} from '../src/RoomShellSlice';

type SliceProps = Parameters<typeof createRoomShellSlice>[0];

function createTestStore({
  type = 'wasm',
  ...props
}: Pick<SliceProps, 'allowDuckDbExtension'> & {type?: string} = {}) {
  const calls: string[] = [];
  const connector = {
    type,
    execute: (sql: string) => {
      calls.push(sql);
      return {result: Promise.resolve()};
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
      getConnector: async () => connector,
      getTables: async () => [],
      createTableFromQuery: async (tableName: string, query: string) => {
        calls.push(`CREATE ${tableName} AS ${query}`);
        return {tableName, rowCount: 1};
      },
      getTableRowCount: async () => 1,
      refreshTableSchemas: async () => [],
    } as RoomShellSliceState['db'],
  }));
  return {store, calls};
}

const extensions = [{name: 'h3', repository: 'community'}];

describe('SQL data source extensions', () => {
  test('loads extensions before creating the table and saves them', async () => {
    const {store, calls} = createTestStore();

    await store
      .getState()
      .room.addOrUpdateSqlQueryDataSource(
        'cells',
        'SELECT h3_latlng_to_cell(0, 0, 5)',
        undefined,
        undefined,
        {extensions},
      );

    expect(calls).toEqual([
      'INSTALL h3 FROM community',
      'LOAD h3',
      'CREATE cells AS SELECT h3_latlng_to_cell(0, 0, 5)',
    ]);
    expect(store.getState().room.config.dataSources).toEqual([
      {
        type: 'sql',
        tableName: 'cells',
        sqlQuery: 'SELECT h3_latlng_to_cell(0, 0, 5)',
        extensions,
      },
    ]);
  });

  test('loads saved extensions before re-running the query on load', async () => {
    const {store, calls} = createTestStore();

    await store.getState().room.addDataSource({
      type: 'sql',
      tableName: 'cells',
      sqlQuery: 'SELECT 1',
      extensions,
    });

    expect(calls).toEqual([
      'INSTALL h3 FROM community',
      'LOAD h3',
      'CREATE cells AS SELECT 1',
    ]);
    expect(store.getState().room.dataSourceStates.cells?.status).toBe('READY');
  });

  test('keeps saved extensions on edit unless they are cleared', async () => {
    const {store, calls} = createTestStore();
    const {addOrUpdateSqlQueryDataSource} = store.getState().room;
    await addOrUpdateSqlQueryDataSource(
      'cells',
      'SELECT 1',
      undefined,
      undefined,
      {extensions},
    );
    calls.length = 0;

    await addOrUpdateSqlQueryDataSource('renamed', 'SELECT 2', 'cells');
    expect(calls).toEqual([
      'INSTALL h3 FROM community',
      'LOAD h3',
      'CREATE renamed AS SELECT 2',
    ]);
    expect(store.getState().room.config.dataSources).toEqual([
      {type: 'sql', tableName: 'renamed', sqlQuery: 'SELECT 2', extensions},
    ]);

    await addOrUpdateSqlQueryDataSource(
      'renamed',
      'SELECT 3',
      'renamed',
      undefined,
      {extensions: []},
    );
    expect(store.getState().room.config.dataSources).toEqual([
      {type: 'sql', tableName: 'renamed', sqlQuery: 'SELECT 3'},
    ]);
  });

  test.each([
    ['a repository URL', 'wasm', 'https://example.com/ext'],
    ['a community extension on a server', 'ws', 'community'],
    ['an installed extension on a server', 'ws', undefined],
  ])('blocks %s by default', async (_, type, repository) => {
    const {store, calls} = createTestStore({type});
    const blocked = [{name: 'spatial'}, {name: 'shellfs', repository}];

    await expect(
      store
        .getState()
        .room.addOrUpdateSqlQueryDataSource(
          'cells',
          'SELECT 1',
          undefined,
          undefined,
          {extensions: blocked},
        ),
    ).rejects.toThrow('is not allowed in this room');
    await store.getState().room.addDataSource({
      type: 'sql',
      tableName: 'saved',
      sqlQuery: 'SELECT 1',
      extensions: blocked,
    });

    expect(calls).toEqual([]);
    expect(store.getState().room.dataSourceStates.saved).toMatchObject({
      status: 'ERROR',
      message: expect.stringContaining('is not allowed in this room'),
    });
  });

  test('uses the allowDuckDbExtension option of the app', async () => {
    const {store, calls} = createTestStore({
      type: 'ws',
      allowDuckDbExtension: ({name, repository}) =>
        name === 'h3' && repository === 'community',
    });

    await store.getState().room.addDataSource({
      type: 'sql',
      tableName: 'cells',
      sqlQuery: 'SELECT 1',
      extensions,
    });

    expect(calls).toEqual([
      'INSTALL h3 FROM community',
      'LOAD h3',
      'CREATE cells AS SELECT 1',
    ]);
  });
});
