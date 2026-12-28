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

  const materialize = (
    sql: string,
    materializedName = 'result',
    signal?: AbortSignal,
  ) =>
    store.getState().db.connectors.runQuery({
      sql,
      queryType: 'arrow',
      materialize: true,
      materializedName,
      signal,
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
    "PIVOT items ON k IN ('delete') USING sum(v)",
    'PIVOT (SELECT k AS updated_at, v FROM items) ON updated_at USING sum(v)',
    "SELECT ';)' AS a, $$;)$$ AS b, $x$ ); DROP TABLE items; $x$ AS c",
    'SELECT 1 /* ; ) */ AS "a;)" -- ); DROP TABLE items',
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
    'SELECT $$a$$); CREATE TABLE injected AS (SELECT $$b$$',
    'INSTALL json',
    'SET threads = 1',
    'CALL pragma_version()',
    'DELETE FROM items RETURNING *',
    'WITH x AS (DELETE FROM items RETURNING *) SELECT * FROM x',
    '',
  ])('rejects %j', async (sql) => {
    await expect(materialize(sql)).rejects.toThrow();
    expect(await tableExists('injected')).toBe(false);
  });

  // DuckDB 2.0 runs these, older versions reject them later.
  it.each([
    'WITH x AS (DELETE FROM items RETURNING *) PIVOT x ON k USING sum(v)',
    'WITH x AS (/**/update items SET v = 0 RETURNING *) PIVOT x ON k USING sum(v)',
    "WITH x AS (COPY items TO 'items.csv') PIVOT items ON k USING sum(v)",
  ])('rejects a PIVOT that may change data: %s', async (sql) => {
    await expect(materialize(sql)).rejects.toThrow('only reads data');
  });

  it('cancels while the query is being checked', async () => {
    const controller = new AbortController();
    const query = jest
      .spyOn(connector, 'query')
      .mockImplementation(
        ((_sql: string, options?: {signal?: AbortSignal}) =>
          new Promise((_, reject) =>
            options?.signal?.addEventListener('abort', () =>
              reject(options.signal?.reason),
            ),
          )) as unknown as typeof connector.query,
      );
    try {
      const result = materialize('SELECT 1', 'result', controller.signal);
      await new Promise((resolve) => setTimeout(resolve));
      controller.abort();
      await expect(result).rejects.toThrow('abort');
      expect(query).toHaveBeenCalledTimes(1);

      await expect(
        materialize('SELECT 1', 'result', controller.signal),
      ).rejects.toThrow('abort');
      expect(query).toHaveBeenCalledTimes(1);
    } finally {
      query.mockRestore();
    }
  });

  it('does not run SQL from the relation name', async () => {
    const name =
      '"x" AS (SELECT 1); CREATE TABLE injected AS (SELECT 1); SELECT 1 AS "y"';
    await materialize('SELECT 1', name);
    expect(await tableExists('injected')).toBe(false);
    expect(await tableExists(name)).toBe(true);
  });
});
