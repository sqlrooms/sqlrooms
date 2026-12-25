import type {DuckDbConnector, QueryHandle} from '@sqlrooms/duckdb-core';
import {
  createVBI,
  createVbiChartTool,
  getVbiChartJsonSchema,
  validateVbiChartDsl,
  VbiChartSpecSchema,
} from '../src';

function createQueryHandle<T>(promise: Promise<T>): QueryHandle<T> {
  const controller = new AbortController();
  return {
    result: promise,
    signal: controller.signal,
    cancel: async () => controller.abort(),
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
    finally: promise.finally.bind(promise),
  };
}

describe('VbiChartSpecSchema & validateVbiChartDsl', () => {
  it('validates a well-formed column chart DSL', () => {
    const result = validateVbiChartDsl({
      connectorId: 'duckdb:sales',
      chartType: 'column',
      dimensions: [{field: 'region', encoding: 'xAxis'}],
      measures: [
        {field: 'revenue', encoding: 'yAxis', aggregate: {func: 'sum'}},
      ],
    });

    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.dsl.chartType).toBe('column');
      expect(result.dsl.dimensions).toHaveLength(1);
      expect(result.dsl.measures).toHaveLength(1);
      expect(result.dsl.theme).toBe('light');
    }
  });

  it('validates a PivotTable DSL with row and column encodings', () => {
    const result = validateVbiChartDsl({
      connectorId: 'duckdb:sales',
      chartType: 'pivotTable',
      dimensions: [
        {field: 'region', encoding: 'row'},
        {field: 'quarter', encoding: 'column'},
      ],
      measures: [{field: 'revenue', aggregate: {func: 'sum'}}],
    });

    expect(result.valid).toBe(true);
  });

  it('rejects unsupported chart types with actionable Zod errors', () => {
    const result = validateVbiChartDsl({
      connectorId: 'duckdb:sales',
      chartType: 'notARealChartType',
      dimensions: [],
      measures: [],
    });

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.errors.join(' ')).toMatch(/chartType/);
    }
  });

  it('rejects charts missing required channels (scatter, heatmap, pie)', () => {
    const scatter = validateVbiChartDsl({
      connectorId: 'duckdb:sales',
      chartType: 'scatter',
      dimensions: [{field: 'region', encoding: 'color'}],
      measures: [
        {field: 'revenue', encoding: 'xAxis', aggregate: {func: 'sum'}},
      ],
    });
    expect(scatter.valid).toBe(false);
    if (!scatter.valid) {
      expect(scatter.missingChannels?.measures).toEqual(['yAxis']);
    }

    const heatmap = validateVbiChartDsl({
      connectorId: 'duckdb:sales',
      chartType: 'heatmap',
      dimensions: [{field: 'region', encoding: 'xAxis'}],
      measures: [
        {field: 'revenue', encoding: 'color', aggregate: {func: 'sum'}},
      ],
    });
    expect(heatmap.valid).toBe(false);
    if (!heatmap.valid) {
      expect(heatmap.missingChannels?.dimensions).toEqual(['yAxis']);
    }
  });

  it('preserves nested AND/OR whereFilter, havingFilter, and queryMode', () => {
    const result = validateVbiChartDsl({
      connectorId: 'duckdb:sales',
      chartType: 'column',
      dimensions: [{field: 'region', encoding: 'xAxis'}],
      measures: [
        {field: 'revenue', encoding: 'yAxis', aggregate: {func: 'sum'}},
      ],
      whereFilter: {
        op: 'or',
        conditions: [
          {
            op: 'and',
            conditions: [
              {field: 'region', op: 'in', value: ['North America', 'Europe']},
              {field: 'revenue', op: 'gt', value: 25000},
            ],
          },
          {field: 'category', op: 'eq', value: 'BI Visualization'},
        ],
      },
      havingFilter: {
        op: 'and',
        conditions: [
          {
            field: 'revenue',
            aggregate: {func: 'sum'},
            op: 'gt',
            value: 50000,
          },
        ],
      },
      queryMode: 'aggregate',
    });

    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.dsl.queryMode).toBe('aggregate');
      expect(result.dsl.whereFilter.op).toBe('or');
      expect(result.dsl.whereFilter.conditions).toHaveLength(2);
      const nestedGroup = result.dsl.whereFilter.conditions[0];
      expect(nestedGroup && 'conditions' in nestedGroup).toBe(true);
      if (nestedGroup && 'conditions' in nestedGroup) {
        expect(nestedGroup.op).toBe('and');
        expect(nestedGroup.conditions).toHaveLength(2);
      }
      expect(result.dsl.havingFilter.conditions).toHaveLength(1);
    }
  });

  it('exports a standard JSON Schema via Zod v4 z.toJSONSchema', () => {
    const jsonSchema = getVbiChartJsonSchema() as {
      type?: string;
      properties?: {
        chartType?: {enum?: string[]};
        dimensions?: unknown;
        measures?: unknown;
        whereFilter?: unknown;
        havingFilter?: unknown;
        queryMode?: unknown;
      };
    };

    expect(jsonSchema.type).toBe('object');
    expect(jsonSchema.properties?.chartType?.enum).toContain('pivotTable');
    expect(jsonSchema.properties?.chartType?.enum).toContain('column');
    expect(jsonSchema.properties?.chartType?.enum).toContain('dualAxis');
    expect(jsonSchema.properties?.whereFilter).toBeDefined();
    expect(jsonSchema.properties?.havingFilter).toBeDefined();
    expect(jsonSchema.properties?.queryMode).toBeDefined();
    expect(
      VbiChartSpecSchema.safeParse({
        connectorId: 'c1',
        chartType: 'pie',
        dimensions: [{field: 'region', encoding: 'color'}],
        measures: [{field: 'rev', encoding: 'angle', aggregate: {func: 'sum'}}],
      }).success,
    ).toBe(true);
  });
});

describe('createVbiChartTool', () => {
  it('validates DSL and returns structured output when valid', async () => {
    const chartTool = createVbiChartTool();
    const output = await chartTool.execute!(
      {
        dsl: {
          connectorId: 'duckdb:sales',
          chartType: 'bar',
          dimensions: [{field: 'region', encoding: 'yAxis'}],
          measures: [
            {field: 'revenue', encoding: 'xAxis', aggregate: {func: 'sum'}},
          ],
          theme: 'light',
          locale: 'en-US',
          version: 0,
        },
        reasoning: 'Compare revenue across regions.',
      },
      {toolCallId: 'call-1', messages: []},
    );

    expect(output).toMatchObject({
      success: true,
    });
    if ('dsl' in output) {
      expect(output.dsl?.chartType).toBe('bar');
    }
  });

  it('returns actionable error feedback when required channels are missing', async () => {
    const chartTool = createVbiChartTool();
    const output = await chartTool.execute!(
      {
        dsl: {
          connectorId: 'duckdb:sales',
          chartType: 'pie',
          dimensions: [{field: 'region', encoding: 'color'}],
          measures: [
            {field: 'revenue', encoding: 'yAxis', aggregate: {func: 'sum'}},
          ],
          theme: 'light',
          locale: 'en-US',
          version: 0,
        },
        reasoning: 'Pie chart with wrong encoding.',
      },
      {toolCallId: 'call-2', messages: []},
    );

    expect(output).toMatchObject({
      success: false,
      dsl: null,
    });
    if ('details' in output) {
      expect(output.details).toContain('angle');
    }

    const modelOutput = chartTool.toModelOutput?.({
      toolCallId: 'call-2',
      input: {} as never,
      output: output as never,
    });
    expect(modelOutput).toBeDefined();
  });

  it('compiles and dry-run validates SQL against DuckDB connector when provided', async () => {
    const executedSql: string[] = [];
    const mockDuckDb = {
      query: (sql: string) => {
        executedSql.push(sql);
        if (sql.startsWith('DESCRIBE')) {
          return createQueryHandle(
            Promise.resolve({
              numRows: 2,
              toArray: () => [
                {column_name: 'region', column_type: 'VARCHAR'},
                {column_name: 'revenue', column_type: 'DOUBLE'},
              ],
            }),
          );
        }
        return createQueryHandle(
          Promise.resolve({
            numRows: 1,
            toArray: () => [{1: 1}],
          }),
        );
      },
    } as unknown as DuckDbConnector;

    const chartTool = createVbiChartTool({
      defaultTableName: 'sales',
      getDuckDbConnector: () => mockDuckDb,
    });

    const output = await chartTool.execute!(
      {
        dsl: {
          connectorId: 'duckdb:sales',
          chartType: 'pivotTable',
          dimensions: [{field: 'region', encoding: 'row'}],
          measures: [{field: 'revenue', aggregate: {func: 'sum'}}],
          theme: 'light',
          locale: 'en-US',
          version: 0,
        },
        reasoning: 'Pivot table by region.',
      },
      {toolCallId: 'call-3', messages: []},
    );

    expect(output).toMatchObject({success: true});
    if ('compiledSql' in output) {
      expect(output.compiledSql?.toLowerCase()).toContain('select');
      expect(output.compiledSql?.toUpperCase()).not.toContain('PIVOT ');
    }
    expect(executedSql.some((s) => s.includes('LIMIT 1'))).toBe(true);
  });

  it('does not clobber an existing registered connector under the same connectorId', async () => {
    const vbi = createVBI();
    const existingConnector = {
      discoverSchema: async () => [{name: 'region', type: 'string'}],
      query: async () => ({dataset: [{region: 'sentinel'}]}),
    };
    const connectorId = 'duckdb:shared_sales_connector';
    vbi.connectors.register(connectorId, async () => existingConnector);

    const mockDuckDb = {
      query: (sql: string) => {
        if (sql.startsWith('DESCRIBE')) {
          return createQueryHandle(
            Promise.resolve({
              numRows: 2,
              toArray: () => [
                {column_name: 'region', column_type: 'VARCHAR'},
                {column_name: 'revenue', column_type: 'DOUBLE'},
              ],
            }),
          );
        }
        return createQueryHandle(
          Promise.resolve({numRows: 1, toArray: () => [{1: 1}]}),
        );
      },
    } as unknown as DuckDbConnector;

    const chartTool = createVbiChartTool({
      defaultTableName: 'sales',
      getDuckDbConnector: () => mockDuckDb,
    });

    try {
      const output = await chartTool.execute!(
        {
          dsl: {
            connectorId,
            chartType: 'column',
            dimensions: [{field: 'region', encoding: 'xAxis'}],
            measures: [
              {field: 'revenue', encoding: 'yAxis', aggregate: {func: 'sum'}},
            ],
            theme: 'light',
            locale: 'en-US',
            version: 0,
          },
          reasoning: 'Validate without clobbering global connector map.',
        },
        {toolCallId: 'call-4', messages: []},
      );

      expect(output).toMatchObject({success: true});
      const resolved = await vbi.connectors.get(connectorId);
      expect(resolved).toBe(existingConnector);
    } finally {
      vbi.connectors.unregister(connectorId);
    }
  });

  it('rejects multi-statement or non-read-only LLM sqlQuery when enforceReadOnlySql is enabled', async () => {
    const mockDuckDb = {
      query: (sql: string) => {
        if (sql.includes('json_serialize_sql')) {
          return createQueryHandle(
            Promise.resolve({
              numRows: 1,
              toArray: () => [
                {
                  json_serialize_sql: JSON.stringify({
                    error: false,
                    statements: [{node: {type: 'DELETE_QUERY_NODE'}}],
                  }),
                },
              ],
            }),
          );
        }
        return createQueryHandle(
          Promise.resolve({numRows: 0, toArray: () => []}),
        );
      },
    } as unknown as DuckDbConnector;

    const chartTool = createVbiChartTool({
      getDuckDbConnector: () => mockDuckDb,
      enforceReadOnlySql: true,
    });

    const output = await chartTool.execute!(
      {
        dsl: {
          connectorId: 'duckdb:sql',
          chartType: 'column',
          dimensions: [{field: 'region', encoding: 'xAxis'}],
          measures: [
            {field: 'revenue', encoding: 'yAxis', aggregate: {func: 'sum'}},
          ],
          theme: 'light',
          locale: 'en-US',
          version: 0,
        },
        sqlQuery: 'DELETE FROM sales',
        reasoning: 'Attempt non-read-only SQL.',
      },
      {toolCallId: 'call-5', messages: []},
    );

    expect(output).toMatchObject({
      success: false,
      dsl: null,
    });
    if ('error' in output) {
      expect(output.error).toMatch(/non-read-only SQL/i);
    }
  });

  it('treats valid dry-run queries returning 0 rows as successful with informational feedback', async () => {
    const mockDuckDb = {
      query: (sql: string) => {
        if (sql.startsWith('DESCRIBE')) {
          return createQueryHandle(
            Promise.resolve({
              numRows: 2,
              toArray: () => [
                {column_name: 'region', column_type: 'VARCHAR'},
                {column_name: 'revenue', column_type: 'DOUBLE'},
              ],
            }),
          );
        }
        return createQueryHandle(
          Promise.resolve({numRows: 0, toArray: () => []}),
        );
      },
    } as unknown as DuckDbConnector;

    const chartTool = createVbiChartTool({
      defaultTableName: 'sales',
      getDuckDbConnector: () => mockDuckDb,
    });

    const output = await chartTool.execute!(
      {
        dsl: {
          connectorId: 'duckdb:sales',
          chartType: 'column',
          dimensions: [{field: 'region', encoding: 'xAxis'}],
          measures: [
            {field: 'revenue', encoding: 'yAxis', aggregate: {func: 'sum'}},
          ],
          theme: 'light',
          locale: 'en-US',
          version: 0,
        },
        reasoning: 'Valid filter that happens to match 0 rows.',
      },
      {toolCallId: 'call-6', messages: []},
    );

    expect(output).toMatchObject({success: true, tableName: 'sales'});
    if ('dsl' in output) {
      expect(output.dsl?.chartType).toBe('column');
      expect(output.details).toContain('0 rows');
    }
  });

  it('validates compiled SQL with validateReadOnlyDuckDbSql when enforceReadOnlySql is enabled for defaultTableName', async () => {
    const executedSql: string[] = [];
    const mockDuckDb = {
      query: (sql: string) => {
        executedSql.push(sql);
        if (sql.startsWith('DESCRIBE')) {
          return createQueryHandle(
            Promise.resolve({
              numRows: 2,
              toArray: () => [
                {column_name: 'region', column_type: 'VARCHAR'},
                {column_name: 'revenue', column_type: 'DOUBLE'},
              ],
            }),
          );
        }
        if (sql.includes('json_serialize_sql')) {
          return createQueryHandle(
            Promise.resolve({
              numRows: 1,
              toArray: () => [
                {
                  json_serialize_sql: JSON.stringify({
                    error: false,
                    statements: [{node: {type: 'DELETE_QUERY_NODE'}}],
                  }),
                },
              ],
            }),
          );
        }
        return createQueryHandle(
          Promise.resolve({numRows: 1, toArray: () => [{1: 1}]}),
        );
      },
    } as unknown as DuckDbConnector;

    const chartTool = createVbiChartTool({
      defaultTableName: 'sales',
      getDuckDbConnector: () => mockDuckDb,
      enforceReadOnlySql: true,
    });

    const output = await chartTool.execute!(
      {
        dsl: {
          connectorId: 'duckdb:sales',
          chartType: 'column',
          dimensions: [{field: 'region', encoding: 'xAxis'}],
          measures: [
            {field: 'revenue', encoding: 'yAxis', aggregate: {func: 'sum'}},
          ],
          theme: 'light',
          locale: 'en-US',
          version: 0,
        },
        reasoning: 'Verify compiled SQL read-only guard.',
      },
      {toolCallId: 'call-7', messages: []},
    );

    expect(output).toMatchObject({success: false, dsl: null});
    expect(executedSql.some((s) => s.includes('json_serialize_sql'))).toBe(
      true,
    );
    expect(executedSql.some((s) => s.includes('LIMIT 1'))).toBe(false);
  });
});
