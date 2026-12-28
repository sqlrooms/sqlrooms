import {describe, expect, jest, test} from '@jest/globals';
import {makeQualifiedTableName, type DataTable} from '@sqlrooms/duckdb';
import {createLocalRoomCapabilities} from '../src/createLocalRoomCapabilities';

function makeTable(
  table: string,
  path: {database?: string; schema?: string} = {},
): DataTable {
  const qualified = makeQualifiedTableName({
    database: path.database,
    schema: path.schema ?? 'main',
    table,
  });
  return {
    table: qualified,
    isView: false,
    database: path.database,
    schema: path.schema ?? 'main',
    tableName: table,
    columns: [{name: 'id', type: 'INTEGER'}],
  };
}

describe('list_tables capability', () => {
  test('hides the same names as the data source panel', async () => {
    // A custom or null table filter can leave hidden names in db.tables.
    const tables = [
      makeTable('sales'),
      makeTable('cache', {schema: '__sqlrooms_app_myapp'}),
      makeTable('__sqlrooms_scratch'),
      makeTable('events', {database: '__sqlrooms_mosaic_cache'}),
      makeTable('pending', {database: 'temp'}),
      makeTable('ui_state', {schema: 'room_meta'}),
    ];
    const store = {
      getState: () => ({
        db: {tables, refreshTableSchemas: jest.fn(async () => tables)},
      }),
    };
    const listTables = createLocalRoomCapabilities({
      store: store as any,
      metaNamespace: 'room_meta',
    }).find((capability) => capability.name === 'list_tables')!;

    const result = (await listTables.execute({}, {} as any)) as {
      ok: true;
      data: {tables: {tableName: string}[]};
    };

    expect(result.data.tables.map((table) => table.tableName)).toEqual([
      'sales',
    ]);
  });
});
