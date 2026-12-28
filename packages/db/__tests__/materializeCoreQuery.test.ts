import {jest} from '@jest/globals';
import {createNodeDuckDbConnector} from '@sqlrooms/duckdb-node';
import {
  createBaseRoomSlice,
  type BaseRoomStoreState,
} from '@sqlrooms/room-store';
import {createStore} from 'zustand';
import {createDbSlice} from '../src/DbSlice';
import type {DbSliceState} from '../src/types';

type TestState = BaseRoomStoreState & DbSliceState;

jest.setTimeout(30000);

describe('materializing a query on the core connection', () => {
  const connector = createNodeDuckDbConnector({dbPath: ':memory:'});
  const store = createStore<TestState>()((...args) => ({
    ...createBaseRoomSlice()(...args),
    ...createDbSlice({duckDb: {connector}})(...args),
  }));

  const materialize = (sql: string, materializedName = 'result') =>
    store.getState().db.connectors.runQuery({
      sql,
      queryType: 'arrow',
      materialize: true,
      materializedName,
    });
  const tableExists = async (name: string) => {
    const rows = await connector.queryJson(
      `SELECT 1 FROM duckdb_tables() WHERE table_name = '${name}'`,
    );
    return Array.from(rows).length > 0;
  };

  beforeAll(async () => {
    await connector.initialize();
    await connector.execute(
      `CREATE TABLE items AS SELECT * FROM (VALUES ('a', 1), ('b', 2)) t(k, v)`,
    );
  });
  afterAll(() => connector.destroy());

  it.each([
    'SELECT * FROM items',
    'SELECT * FROM items;',
    'SELECT * FROM items -- comment',
    'FROM items',
    'WITH x AS (SELECT * FROM items) SELECT * FROM x',
    'SELECT 1 UNION ALL SELECT 2',
    'PIVOT items ON k USING sum(v)',
    'SELECT * FROM (PIVOT items ON k USING sum(v))',
  ])('materializes %s', async (sql) => {
    const {relationName} = await materialize(sql);
    const rows = await connector.queryJson(`SELECT * FROM ${relationName}`);
    expect(Array.from(rows).length).toBeGreaterThan(0);
  });

  it.each([
    'SELECT 1); CREATE TABLE injected AS (SELECT 1',
    'PIVOT items ON k USING sum(v)); CREATE TABLE injected AS (SELECT 1',
    'SELECT 1; CREATE TABLE injected AS SELECT 1',
    'CREATE TABLE injected AS SELECT 1',
    'INSTALL json',
    '',
  ])('rejects %j', async (sql) => {
    await expect(materialize(sql)).rejects.toThrow();
    expect(await tableExists('injected')).toBe(false);
  });

  it('does not run SQL from the relation name', async () => {
    const name =
      '"x" AS (SELECT 1); CREATE TABLE injected AS (SELECT 1); SELECT 1 AS "y"';
    await materialize('SELECT 1', name);
    expect(await tableExists('injected')).toBe(false);
    expect(await tableExists(name)).toBe(true);
  });
});
