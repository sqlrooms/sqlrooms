import type {DuckDbConnector, QueryHandle} from '@sqlrooms/duckdb-core';
import {createVBI} from '@visactor/vbi';
import {
  createDuckDbVbiConnector,
  createInMemoryVbiConnector,
  inferSchemaFromRows,
  mapDuckDbTypeToVbiType,
  registerDuckDbVbiConnector,
  registerInMemoryVbiConnector,
} from '../src';

function createMockArrowTable(rows: Record<string, unknown>[]) {
  return {
    numRows: rows.length,
    toArray: () => rows,
  } as unknown as Awaited<ReturnType<DuckDbConnector['query']>>;
}

function createQueryHandle<T>(promise: Promise<T>): QueryHandle<T> {
  const controller = new AbortController();
  return {
    result: promise,
    signal: controller.signal,
    cancel: async () => {
      controller.abort();
    },
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
    finally: promise.finally.bind(promise),
  };
}

function createMockDuckDb(
  handler: (sql: string) => Record<string, unknown>[],
): {
  duckDb: DuckDbConnector;
  queries: string[];
} {
  const queries: string[] = [];
  const duckDb = {
    initialize: async () => undefined,
    destroy: async () => undefined,
    execute: (sql: string) => {
      queries.push(sql);
      return createQueryHandle(Promise.resolve(undefined));
    },
    query: (sql: string) => {
      queries.push(sql);
      return createQueryHandle(
        Promise.resolve(createMockArrowTable(handler(sql))),
      );
    },
    queryJson: (sql: string) => {
      queries.push(sql);
      return createQueryHandle(Promise.resolve(handler(sql)));
    },
    loadFile: async () => undefined,
    loadArrow: async () => undefined,
    loadObjects: async () => undefined,
  } as unknown as DuckDbConnector;

  return {duckDb, queries};
}

describe('mapDuckDbTypeToVbiType', () => {
  it('maps DuckDB SQL types to VBI logical types', () => {
    expect(mapDuckDbTypeToVbiType('INTEGER')).toBe('number');
    expect(mapDuckDbTypeToVbiType('BIGINT')).toBe('number');
    expect(mapDuckDbTypeToVbiType('DOUBLE')).toBe('number');
    expect(mapDuckDbTypeToVbiType('DECIMAL(18, 2)')).toBe('number');
    expect(mapDuckDbTypeToVbiType('DATE')).toBe('date');
    expect(mapDuckDbTypeToVbiType('TIMESTAMP')).toBe('timestamp');
    expect(mapDuckDbTypeToVbiType('TIMESTAMPTZ')).toBe('timestamp');
    expect(mapDuckDbTypeToVbiType('TIME')).toBe('datetime');
    expect(mapDuckDbTypeToVbiType('VARCHAR')).toBe('string');
    expect(mapDuckDbTypeToVbiType('BOOLEAN')).toBe('string');
  });
});

describe('createDuckDbVbiConnector', () => {
  it('requires either tableName or sql (and not both)', () => {
    const {duckDb} = createMockDuckDb(() => []);
    expect(() => createDuckDbVbiConnector({duckDb})).toThrow(
      /either `tableName` or `sql`/,
    );
    expect(() =>
      createDuckDbVbiConnector({duckDb, tableName: 'sales', sql: 'SELECT 1'}),
    ).toThrow(/not both/);
  });

  it('discovers schema via DESCRIBE, caches it, and compiles read-only DuckDB SQL', async () => {
    const {duckDb, queries} = createMockDuckDb((sql) => {
      if (sql.startsWith('DESCRIBE')) {
        return [
          {column_name: 'region', column_type: 'VARCHAR'},
          {column_name: 'category', column_type: 'VARCHAR'},
          {column_name: 'revenue', column_type: 'DOUBLE'},
        ];
      }
      return [
        {d_region: 'North America', m_rev: BigInt(125000)},
        {d_region: 'Europe', m_rev: 98000},
      ];
    });

    const compiledStatements: string[] = [];
    const vbi = createVBI();
    const handle = registerDuckDbVbiConnector(vbi, {
      connectorId: 'duckdb:sales',
      duckDb,
      tableName: 'sales',
      onSqlCompiled: (sql) => compiledStatements.push(sql),
    });

    const builder = vbi.chart.create({
      connectorId: handle.connectorId,
      chartType: 'column',
      dimensions: [
        {id: 'd_region', field: 'region', alias: 'Region', encoding: 'xAxis'},
      ],
      measures: [
        {
          id: 'm_rev',
          field: 'revenue',
          alias: 'Revenue',
          encoding: 'yAxis',
          aggregate: {func: 'sum'},
        },
      ],
      theme: 'light',
      locale: 'en-US',
      version: 0,
    });

    const schema1 = await builder.getSchema();
    const schema2 = await builder.getSchema();
    expect(schema1).toEqual([
      {name: 'region', type: 'string'},
      {name: 'category', type: 'string'},
      {name: 'revenue', type: 'number'},
    ]);
    expect(schema2).toEqual(schema1);
    expect(queries.filter((q) => q.startsWith('DESCRIBE'))).toHaveLength(1);

    const vseed = await builder.buildVSeed();
    expect(vseed.chartType).toBe('column');
    expect(vseed.dataset).toEqual([
      {d_region: 'North America', m_rev: 125000},
      {d_region: 'Europe', m_rev: 98000},
    ]);

    expect(compiledStatements).toHaveLength(1);
    const sql = compiledStatements[0]!;
    expect(sql.toLowerCase()).toContain('select');
    expect(sql.toLowerCase()).toContain('group by');
    expect(sql.toLowerCase()).toContain('sum("revenue")');

    handle.invalidateSchemaCache();
    await builder.getSchema();
    expect(queries.filter((q) => q.startsWith('DESCRIBE'))).toHaveLength(2);

    handle.dispose();
    expect(vbi.connectors.has(handle.connectorId)).toBe(false);
  });

  it('compiles PivotTable to plain read-only SELECT ... GROUP BY (no dynamic PIVOT)', async () => {
    const {duckDb} = createMockDuckDb((sql) => {
      if (sql.startsWith('DESCRIBE')) {
        return [
          {column_name: 'region', column_type: 'VARCHAR'},
          {column_name: 'quarter', column_type: 'VARCHAR'},
          {column_name: 'revenue', column_type: 'DOUBLE'},
        ];
      }
      return [
        {d_region: 'North America', d_quarter: '2025-Q1', m_rev: 150000},
        {d_region: 'Europe', d_quarter: '2025-Q1', m_rev: 110000},
      ];
    });

    let lastSql = '';
    const vbi = createVBI();
    const handle = registerDuckDbVbiConnector(vbi, {
      connectorId: 'duckdb:pivot_sales',
      duckDb,
      tableName: {schema: 'analytics', table: 'sales'},
      onSqlCompiled: (sql) => {
        lastSql = sql;
      },
    });

    const builder = vbi.chart.create({
      connectorId: handle.connectorId,
      chartType: 'pivotTable',
      dimensions: [
        {id: 'd_region', field: 'region', alias: 'Region', encoding: 'row'},
        {
          id: 'd_quarter',
          field: 'quarter',
          alias: 'Quarter',
          encoding: 'column',
        },
      ],
      measures: [
        {
          id: 'm_rev',
          field: 'revenue',
          alias: 'Revenue',
          aggregate: {func: 'sum'},
        },
      ],
      theme: 'light',
      locale: 'en-US',
      version: 0,
    });

    const vseed = await builder.buildVSeed();
    expect(vseed.chartType).toBe('pivotTable');
    expect(lastSql.toUpperCase()).not.toContain('PIVOT ');
    expect(lastSql.toLowerCase()).toMatch(/^select\s/);
    expect(lastSql.toLowerCase()).toContain('group by');
    expect(lastSql).toContain('"analytics"."sales"');

    handle.dispose();
  });

  it('wraps custom SQL queries and non-VARCHAR string columns safely in a CTE', async () => {
    const {duckDb} = createMockDuckDb((sql) => {
      if (sql.startsWith('DESCRIBE')) {
        return [
          {column_name: 'is_active', column_type: 'BOOLEAN'},
          {column_name: 'revenue', column_type: 'DOUBLE'},
        ];
      }
      return [{d_active: 'true', m_rev: 420}];
    });

    let lastSql = '';
    const handle = createDuckDbVbiConnector({
      duckDb,
      sql: 'SELECT is_active, revenue FROM raw_orders WHERE revenue > 0;',
      onSqlCompiled: (compiled) => {
        lastSql = compiled;
      },
    });

    const schema = await handle.connector.discoverSchema();
    const result = await handle.connector.query({
      connectorId: handle.connectorId,
      schema,
      queryDSL: {
        select: [
          {field: 'is_active', alias: 'd_active'},
          {field: 'revenue', alias: 'm_rev', aggr: {func: 'sum'}},
        ],
        groupBy: ['is_active'],
      },
    });

    expect(result.dataset).toEqual([{d_active: 'true', m_rev: 420}]);
    expect(lastSql).toMatch(/^WITH "__vbi_source" AS \(/);
    expect(lastSql).toContain('CAST("is_active" AS VARCHAR) AS "is_active"');
  });

  it('deduplicates concurrent DESCRIBE calls on a fresh connector', async () => {
    let describeCount = 0;
    const {duckDb} = createMockDuckDb((sql) => {
      if (sql.startsWith('DESCRIBE')) {
        describeCount += 1;
        return [
          {column_name: 'region', column_type: 'VARCHAR'},
          {column_name: 'revenue', column_type: 'DOUBLE'},
        ];
      }
      return [{region: 'North America', total: 100}];
    });

    const handle = createDuckDbVbiConnector({
      duckDb,
      tableName: 'sales',
    });

    const [s1, s2, q] = await Promise.all([
      handle.connector.discoverSchema(),
      handle.connector.discoverSchema(),
      handle.connector.query({
        connectorId: handle.connectorId,
        schema: [],
        queryDSL: {
          select: [
            {field: 'region'},
            {field: 'revenue', alias: 'total', aggr: {func: 'sum'}},
          ],
          groupBy: ['region'],
        },
      }),
    ]);

    expect(describeCount).toBe(1);
    expect(s1).toEqual(s2);
    expect(q.dataset).toEqual([{region: 'North America', total: 100}]);
  });

  it('respects AbortSignal before running queries', async () => {
    const {duckDb, queries} = createMockDuckDb(() => []);
    const handle = createDuckDbVbiConnector({
      duckDb,
      tableName: 'sales',
      schema: [
        {name: 'region', type: 'string'},
        {name: 'revenue', type: 'number'},
      ],
    });
    const controller = new AbortController();
    controller.abort();

    await expect(
      handle.connector.query({
        connectorId: handle.connectorId,
        schema: [
          {name: 'region', type: 'string'},
          {name: 'revenue', type: 'number'},
        ],
        queryDSL: {select: [{field: 'region'}]},
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(queries).toHaveLength(0);
  });
});

describe('createInMemoryVbiConnector', () => {
  const sampleRows = [
    {
      order_date: '2025-01-15',
      region: 'North America',
      category: 'Cloud',
      revenue: 100,
    },
    {
      order_date: '2025-01-20',
      region: 'North America',
      category: 'BI',
      revenue: 150,
    },
    {
      order_date: '2025-02-10',
      region: 'Europe',
      category: 'Cloud',
      revenue: 80,
    },
  ];

  it('infers logical VBI schema from JS rows', () => {
    expect(inferSchemaFromRows(sampleRows)).toEqual([
      {name: 'order_date', type: 'date'},
      {name: 'region', type: 'string'},
      {name: 'category', type: 'string'},
      {name: 'revenue', type: 'number'},
    ]);
  });

  it('executes grouped VQueryDSL aggregations via InMemoryQueryAdapter', async () => {
    const vbi = createVBI();
    const handle = registerInMemoryVbiConnector(vbi, {
      connectorId: 'memory:sales',
      rows: sampleRows,
    });

    const builder = vbi.chart.create({
      connectorId: handle.connectorId,
      chartType: 'column',
      dimensions: [
        {id: 'd_region', field: 'region', alias: 'Region', encoding: 'xAxis'},
      ],
      measures: [
        {
          id: 'm_revenue',
          field: 'revenue',
          alias: 'Revenue',
          encoding: 'yAxis',
          aggregate: {func: 'sum'},
        },
      ],
      theme: 'light',
      locale: 'en-US',
      version: 0,
    });

    const vseed = await builder.buildVSeed();
    const byRegion = new Map(
      (vseed.dataset as Record<string, unknown>[]).map((row) => [
        row.d_region,
        row.m_revenue,
      ]),
    );
    expect(byRegion.get('North America')).toBe(250);
    expect(byRegion.get('Europe')).toBe(80);

    await handle.dispose();
    expect(vbi.connectors.has(handle.connectorId)).toBe(false);
  });

  it('supports direct createInMemoryVbiConnector usage with explicit close()', async () => {
    const handle = createInMemoryVbiConnector({rows: sampleRows});
    const schema = await handle.connector.discoverSchema();
    const result = await handle.connector.query({
      connectorId: handle.connectorId,
      schema,
      queryDSL: {
        select: [{field: 'revenue', alias: 'total', aggr: {func: 'sum'}}],
      },
    });
    expect(result.dataset).toEqual([{total: 330}]);
    await handle.close();
  });
});
