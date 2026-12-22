import {describe, expect, test} from '@jest/globals';
import type {DuckDbConnector} from '@sqlrooms/duckdb';
import {createStore} from 'zustand';
import {
  createRoomShellSlice,
  type RoomShellSliceState,
} from '../src/RoomShellSlice';

function createTestStore() {
  const calls: string[] = [];
  const connector = {
    execute: (sql: string) => {
      calls.push(sql);
      return {result: Promise.resolve()};
    },
  } as unknown as DuckDbConnector;
  const store = createStore<RoomShellSliceState>()((set, get, api) =>
    createRoomShellSlice({connector})(set as any, get as any, api as any),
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
});
