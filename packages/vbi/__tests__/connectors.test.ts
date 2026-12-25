import {
  makeQualifiedTableName,
  type DataTable,
  type DuckDbConnector,
  type QueryHandle,
} from '@sqlrooms/duckdb-core';
import {createVBI} from '@visactor/vbi';
import * as arrow from 'apache-arrow';
import {
  arrowDecimalToVbiValue,
  arrowTableToVbiRows,
  createDuckDbVbiConnector,
  createInMemoryVbiConnector,
  extractSchemaFromArrowTable,
  inferSchemaFromRows,
  mapArrowTypeToVbiType,
  mapDataTableToVbiSchema,
  mapDuckDbTypeToVbiType,
  parseSafeNumericString,
  registerDuckDbVbiConnector,
  registerInMemoryVbiConnector,
  validateReadOnlyDuckDbSql,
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
      if (sql.includes('json_serialize_sql')) {
        return [
          {
            json_serialize_sql: JSON.stringify({
              error: false,
              statements: [{node: {type: 'SELECT_NODE'}}],
            }),
          },
        ];
      }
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

  it('decodes real Apache Arrow Decimal, BigInt, DateDay, and Timestamp vectors from DuckDB', async () => {
    // 128-bit two's complement for -45.67 (unscaled = -4567n) and 123.45 (unscaled = 12345n)
    const negUnscaled = (1n << 128n) - 4567n;
    const decLimbs = new Uint32Array([
      12345,
      0,
      0,
      0,
      Number(negUnscaled & 0xffffffffn),
      Number((negUnscaled >> 32n) & 0xffffffffn),
      Number((negUnscaled >> 64n) & 0xffffffffn),
      Number((negUnscaled >> 96n) & 0xffffffffn),
    ]);

    const realArrowTable = new arrow.Table({
      region: arrow.vectorFromArray(['NA', 'EU']),
      order_date: arrow.makeVector({
        data: Int32Array.from([20089, 20090]), // 2025-01-01, 2025-01-02
        type: new arrow.DateDay(),
      }),
      created_at: arrow.makeVector({
        data: BigInt64Array.from([1735689600000000n, 1735776000000000n]),
        type: new arrow.TimestampMicrosecond(),
      }),
      amount: arrow.makeVector({
        data: decLimbs,
        type: new arrow.Decimal(2, 18, 128),
      }),
      order_count: arrow.makeVector({
        data: BigInt64Array.from([42n, 9007199254740993n]),
        type: new arrow.Int64(),
      }),
    });

    const duckDb = {
      query: () => createQueryHandle(Promise.resolve(realArrowTable)),
    } as unknown as DuckDbConnector;

    const handle = createDuckDbVbiConnector({
      duckDb,
      tableName: 'sales',
      schema: [
        {name: 'region', type: 'string'},
        {name: 'order_date', type: 'date'},
        {name: 'created_at', type: 'timestamp'},
        {name: 'amount', type: 'number'},
        {name: 'order_count', type: 'number'},
      ],
    });

    const result = await handle.connector.query({
      connectorId: handle.connectorId,
      schema: [
        {name: 'region', type: 'string'},
        {name: 'order_date', type: 'date'},
        {name: 'created_at', type: 'timestamp'},
        {name: 'amount', type: 'number'},
        {name: 'order_count', type: 'number'},
      ],
      queryDSL: {select: [{field: 'region'}, {field: 'amount'}]},
    });

    expect(result.dataset).toEqual([
      {
        region: 'NA',
        order_date: '2025-01-01',
        created_at: '2025-01-01T00:00:00.000Z',
        amount: 123.45,
        order_count: 42,
      },
      {
        region: 'EU',
        order_date: '2025-01-02',
        created_at: '2025-01-02T00:00:00.000Z',
        amount: -45.67,
        order_count: '9007199254740993',
      },
    ]);
  });

  it('reuses SQLRooms DataTable schema directly without DESCRIBE and supports 3-part catalog tables', async () => {
    const {duckDb, queries} = createMockDuckDb(() => [
      {region: 'NA', total: 500},
    ]);

    const dataTable: DataTable = {
      table: makeQualifiedTableName({
        database: 'warehouse',
        schema: 'analytics',
        table: 'events.2026',
      }),
      isView: false,
      database: 'warehouse',
      schema: 'analytics',
      tableName: 'events.2026',
      columns: [
        {name: 'region', type: 'VARCHAR'},
        {name: 'is_active', type: 'BOOLEAN'},
        {name: 'revenue', type: 'DECIMAL(18, 2)'},
        {name: 'event_date', type: 'DATE'},
      ],
    };

    expect(mapDataTableToVbiSchema(dataTable)).toEqual([
      {name: 'region', type: 'string'},
      {name: 'is_active', type: 'string'},
      {name: 'revenue', type: 'number'},
      {name: 'event_date', type: 'date'},
    ]);

    let lastSql = '';
    const handle = createDuckDbVbiConnector({
      duckDb,
      tableName: dataTable,
      onSqlCompiled: (sql) => {
        lastSql = sql;
      },
    });

    const schema = await handle.connector.discoverSchema();
    expect(schema).toHaveLength(4);
    expect(queries.filter((q) => q.startsWith('DESCRIBE'))).toHaveLength(0);

    await handle.connector.query({
      connectorId: handle.connectorId,
      schema,
      queryDSL: {
        select: [
          {field: 'region'},
          {field: 'revenue', alias: 'total', aggr: {func: 'sum'}},
        ],
        groupBy: ['region'],
      },
    });

    expect(lastSql).toMatch(/^WITH "__vbi_source" AS \(/);
    expect(lastSql).toContain('"warehouse"."analytics"."events.2026"');
    expect(lastSql).toContain('CAST("is_active" AS VARCHAR) AS "is_active"');
  });

  it('parses quoted dotted table names without splitting inside quotes', () => {
    const {duckDb} = createMockDuckDb(() => []);
    const handle = createDuckDbVbiConnector({
      duckDb,
      tableName: '"analytics"."events.2026"',
      schema: [
        {name: 'region', type: 'string'},
        {name: 'revenue', type: 'number'},
      ],
    });

    const sql = handle.compileSql({
      select: [{field: 'region'}],
    });
    expect(sql).toContain('"analytics"."events.2026"');
  });

  it('rejects multi-statement SQL and validates read-only SELECT before DESCRIBE by default', async () => {
    const {duckDb, queries} = createMockDuckDb((sql) => {
      if (sql.includes('json_serialize_sql')) {
        if (sql.includes('DELETE')) {
          return [
            {
              json_serialize_sql: JSON.stringify({
                error: false,
                statements: [{node: {type: 'DELETE_QUERY_NODE'}}],
              }),
            },
          ];
        }
        return [
          {
            json_serialize_sql: JSON.stringify({
              error: false,
              statements: [{node: {type: 'SELECT_NODE'}}],
            }),
          },
        ];
      }
      if (sql.startsWith('DESCRIBE')) {
        return [{column_name: 'region', column_type: 'VARCHAR'}];
      }
      return [{region: 'NA'}];
    });

    expect(() =>
      createDuckDbVbiConnector({
        duckDb,
        sql: 'SELECT * FROM sales; DROP TABLE sales',
      }),
    ).toThrow(/single read-only SQL SELECT/);

    expect(await validateReadOnlyDuckDbSql(duckDb, 'SELECT * FROM sales')).toBe(
      true,
    );
    expect(await validateReadOnlyDuckDbSql(duckDb, 'DELETE FROM sales')).toBe(
      false,
    );

    // Custom SQL validates read-only SELECT by default BEFORE running DESCRIBE
    const guardedWrite = createDuckDbVbiConnector({
      duckDb,
      sql: 'DELETE FROM sales',
    });
    const beforeWriteCount = queries.length;
    await expect(guardedWrite.connector.discoverSchema()).rejects.toThrow(
      /non-read-only SQL/,
    );
    expect(
      queries.slice(beforeWriteCount).some((q) => q.startsWith('DESCRIBE')),
    ).toBe(false);

    const guardedSelect = createDuckDbVbiConnector({
      duckDb,
      sql: 'SELECT region FROM sales',
    });
    const result = await guardedSelect.connector.query({
      connectorId: guardedSelect.connectorId,
      schema: [],
      queryDSL: {select: [{field: 'region'}]},
    });
    expect(result.dataset).toEqual([{region: 'NA'}]);
  });

  it('prevents disposing an older registration from unregistering its replacement and casts strings when raw types are unknown', async () => {
    const {duckDb} = createMockDuckDb(() => []);
    const vbi = createVBI();
    const first = registerDuckDbVbiConnector(vbi, {
      connectorId: 'duckdb:shared',
      duckDb,
      tableName: 'sales_v1',
      schema: [{name: 'flag', type: 'string'}],
    });
    const second = registerDuckDbVbiConnector(vbi, {
      connectorId: 'duckdb:shared',
      duckDb,
      tableName: 'sales_v2',
      schema: [{name: 'flag', type: 'string'}],
    });

    // Without DESCRIBE raw metadata, logical string columns cast safely to VARCHAR
    expect(first.compileSql({select: [{field: 'flag'}]})).toContain(
      'CAST("flag" AS VARCHAR) AS "flag"',
    );

    // Disposing the stale handle must NOT remove the newer replacement
    first.dispose();
    expect(vbi.connectors.has('duckdb:shared')).toBe(true);
    expect(await vbi.connectors.get('duckdb:shared')).toBe(second.connector);

    second.dispose();
    expect(vbi.connectors.has('duckdb:shared')).toBe(false);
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

  it('extracts native Apache Arrow schema and decodes Decimal/Int64/Date/Timestamp in memory', async () => {
    const hugeDec = 12345678901234567890n;
    const hugeLimbs = new Uint32Array([
      Number(hugeDec & 0xffffffffn),
      Number((hugeDec >> 32n) & 0xffffffffn),
      Number((hugeDec >> 64n) & 0xffffffffn),
      Number((hugeDec >> 96n) & 0xffffffffn),
    ]);

    expect(arrowDecimalToVbiValue(hugeLimbs, 2)).toBe('123456789012345678.90');
    expect(mapArrowTypeToVbiType(new arrow.Decimal(2, 18, 128))).toBe('number');
    expect(mapArrowTypeToVbiType(new arrow.Int64())).toBe('number');
    expect(mapArrowTypeToVbiType(new arrow.DateDay())).toBe('date');
    expect(mapArrowTypeToVbiType(new arrow.TimestampMicrosecond())).toBe(
      'timestamp',
    );
    expect(
      mapArrowTypeToVbiType(
        new arrow.Dictionary(new arrow.Utf8(), new arrow.Int32()),
      ),
    ).toBe('string');

    const arrowTable = new arrow.Table({
      region: arrow.vectorFromArray(['NA', 'NA', 'EU']),
      order_date: arrow.makeVector({
        data: Int32Array.from([20089, 20090, 20091]),
        type: new arrow.DateDay(),
      }),
      event_ts: arrow.makeVector({
        data: BigInt64Array.from([
          1735689600000000n,
          1735776000000000n,
          1735862400000000n,
        ]),
        type: new arrow.TimestampMicrosecond(),
      }),
      revenue: arrow.makeVector({
        data: new Uint32Array([10050, 0, 0, 0, 20025, 0, 0, 0, 5000, 0, 0, 0]),
        type: new arrow.Decimal(2, 18, 128),
      }),
      units: arrow.makeVector({
        data: BigInt64Array.from([10n, 20n, 5n]),
        type: new arrow.Int64(),
      }),
    });

    expect(extractSchemaFromArrowTable(arrowTable)).toEqual([
      {name: 'region', type: 'string'},
      {name: 'order_date', type: 'date'},
      {name: 'event_ts', type: 'timestamp'},
      {name: 'revenue', type: 'number'},
      {name: 'units', type: 'number'},
    ]);

    const convertedRows = arrowTableToVbiRows(arrowTable);
    expect(convertedRows[0]).toEqual({
      region: 'NA',
      order_date: '2025-01-01',
      event_ts: '2025-01-01T00:00:00.000Z',
      revenue: 100.5,
      units: 10,
    });

    const handle = createInMemoryVbiConnector({arrowTable});
    const schema = await handle.connector.discoverSchema();
    expect(schema).toEqual(extractSchemaFromArrowTable(arrowTable));

    const result = await handle.connector.query({
      connectorId: handle.connectorId,
      schema,
      queryDSL: {
        select: [
          {field: 'region'},
          {field: 'revenue', alias: 'sum_rev', aggr: {func: 'sum'}},
          {field: 'units', alias: 'sum_units', aggr: {func: 'sum'}},
        ],
        groupBy: ['region'],
      },
    });

    const byRegion = new Map(result.dataset.map((row) => [row.region, row]));
    expect(byRegion.get('NA')).toMatchObject({sum_rev: 300.75, sum_units: 30});
    expect(byRegion.get('EU')).toMatchObject({sum_rev: 50, sum_units: 5});

    await handle.close();
  });

  it('scans all rows for type inference and safely coerces SQL numeric strings without mangling IDs', async () => {
    expect(parseSafeNumericString('42.50')).toBe(42.5);
    expect(parseSafeNumericString('-1200')).toBe(-1200);
    expect(parseSafeNumericString('0')).toBe(0);
    expect(parseSafeNumericString('0.50')).toBe(0.5);
    expect(parseSafeNumericString('123456789012345')).toBe(123456789012345);
    // Leading-zero codes/IDs must remain strings
    expect(parseSafeNumericString('00123')).toBeNull();
    expect(parseSafeNumericString('07')).toBeNull();
    expect(parseSafeNumericString('00.5')).toBeNull();
    // >15-digit unsafe integers/decimals must remain strings
    expect(parseSafeNumericString('9007199254740993')).toBeNull();
    expect(parseSafeNumericString('1234567890123456')).toBeNull();
    expect(parseSafeNumericString('1234567890123456.78')).toBeNull();

    // 250 leading nulls (past the legacy 200-row sample window) followed by numeric strings
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < 250; i += 1) {
      rows.push({
        region: 'NA',
        sparse_decimal: null,
        late_mixed: i,
        zip_code: '00123',
        snowflake_id: '9007199254740993',
      });
    }
    rows.push(
      {
        region: 'NA',
        sparse_decimal: '42.50',
        late_mixed: 'not-a-number',
        zip_code: '02139',
        snowflake_id: '9007199254740994',
      },
      {
        region: 'NA',
        sparse_decimal: '57.50',
        late_mixed: 100,
        zip_code: '07030',
        snowflake_id: '9007199254740995',
      },
    );

    const inferred = inferSchemaFromRows(rows);
    expect(inferred).toEqual([
      {name: 'region', type: 'string'},
      {name: 'sparse_decimal', type: 'number'},
      {name: 'late_mixed', type: 'string'},
      {name: 'zip_code', type: 'string'},
      {name: 'snowflake_id', type: 'string'},
    ]);

    const handle = createInMemoryVbiConnector({rows});
    const schema = await handle.connector.discoverSchema();
    const result = await handle.connector.query({
      connectorId: handle.connectorId,
      schema,
      queryDSL: {
        select: [
          {field: 'sparse_decimal', alias: 'total', aggr: {func: 'sum'}},
        ],
      },
    });
    expect(result.dataset).toEqual([{total: 100}]);
    await handle.close();
  });

  it('preserves __proto__ columns in arrowTableToVbiRows and keeps unsafe Arrow Int64 columns exact in memory', async () => {
    const protoCols: Record<string, arrow.Vector> = {
      label: arrow.vectorFromArray(['a', 'b']),
    };
    Object.defineProperty(protoCols, '__proto__', {
      value: arrow.vectorFromArray(['alpha', 'beta']),
      enumerable: true,
      configurable: true,
      writable: true,
    });
    const protoTable = new arrow.Table(protoCols);
    const protoRows = arrowTableToVbiRows(protoTable);
    expect(
      Object.prototype.hasOwnProperty.call(protoRows[0], '__proto__'),
    ).toBe(true);
    expect(protoRows[0]?.['__proto__']).toBe('alpha');
    expect(protoRows[1]?.['__proto__']).toBe('beta');

    const mixedInt64Table = new arrow.Table({
      region: arrow.vectorFromArray(['NA', 'NA']),
      safe_units: arrow.makeVector({
        data: BigInt64Array.from([10n, 20n]),
        type: new arrow.Int64(),
      }),
      unsafe_id: arrow.makeVector({
        data: BigInt64Array.from([9007199254740993n, 9007199254740994n]),
        type: new arrow.Int64(),
      }),
    });

    const handle = createInMemoryVbiConnector({arrowTable: mixedInt64Table});
    const schema = await handle.connector.discoverSchema();
    expect(schema).toEqual([
      {name: 'region', type: 'string'},
      {name: 'safe_units', type: 'number'},
      {name: 'unsafe_id', type: 'string'},
    ]);

    const exactResult = await handle.connector.query({
      connectorId: handle.connectorId,
      schema,
      queryDSL: {
        select: [
          {field: 'unsafe_id'},
          {field: 'safe_units', alias: 'total_units', aggr: {func: 'sum'}},
        ],
        groupBy: ['unsafe_id'],
      },
    });
    expect(exactResult.dataset.map((row) => row.unsafe_id).sort()).toEqual([
      '9007199254740993',
      '9007199254740994',
    ]);
    expect(
      exactResult.dataset.reduce(
        (sum, row) => sum + Number(row.total_units ?? 0),
        0,
      ),
    ).toBe(30);

    await handle.close();
  });
});
