import {jest} from '@jest/globals';
import {
  makeQualifiedTableName,
  type DataTable,
  type DuckDbConnector,
  type QueryHandle,
} from '@sqlrooms/duckdb-core';
import {ThemeProvider} from '@sqlrooms/ui';
import {fireEvent, render, screen, waitFor} from '@testing-library/react';
import type {VBIChartBuilder} from '@visactor/vbi';
import type {VSeed} from '@visactor/vseed';
import {useMemo, type FC} from 'react';

const mockRelease = jest.fn();
const mockResize = jest.fn();
const mockGetDataURL = jest.fn(async () => 'data:image/png;base64,MOCK_VCHART');
const mockMountVSeed = jest.fn(() => ({
  kind: 'vchart' as const,
  instance: {} as never,
  resize: mockResize,
  getDataURL: mockGetDataURL,
  release: mockRelease,
}));

const mockStoreState: {
  connector: DuckDbConnector | null;
  tables: Record<string, DataTable | undefined>;
} = {
  connector: null,
  tables: {},
};

const mockChartEditorProps: Array<Record<string, unknown>> = [];

jest.unstable_mockModule('@sqlrooms/duckdb', async () => {
  const duckdbCore = await import('@sqlrooms/duckdb-core');
  return {
    ...duckdbCore,
    useDuckDb: () => {
      if (!mockStoreState.connector) {
        throw new Error('Mock DuckDb connector not configured');
      }
      return mockStoreState.connector;
    },
    useDataTable: (tableName: string | {table?: string} | undefined) => {
      if (!tableName) return undefined;
      const key = typeof tableName === 'string' ? tableName : tableName.table;
      return key ? mockStoreState.tables[key] : undefined;
    },
  };
});

jest.unstable_mockModule('../src/rendering/vseedRenderer', () => ({
  mountVSeed: mockMountVSeed,
  buildVSeedRenderSpec: jest.fn(),
  ensureVbiRenderersRegistered: jest.fn(),
}));

jest.unstable_mockModule('@visactor/vbi-component/chart-editor', () => ({
  ChartEditor: (props: Record<string, unknown>) => {
    mockChartEditorProps.push(props);
    const builder = props.builder as VBIChartBuilder;
    return (
      <div
        data-testid="mock-vbi-chart-editor"
        data-theme={String(props.theme ?? '')}
        data-locale={String(props.locale ?? '')}
      >
        <button
          type="button"
          data-testid="mock-switch-pivot"
          onClick={() => builder.chartType.changeChartType('pivotTable')}
        >
          Pivot
        </button>
        <button
          type="button"
          data-testid="mock-clear-fields"
          onClick={() => {
            for (const dim of builder.dimensions.toJSON()) {
              builder.dimensions.remove(dim.id);
            }
            for (const mea of builder.measures.toJSON()) {
              builder.measures.remove(mea.id);
            }
          }}
        >
          Clear Fields
        </button>
        <button
          type="button"
          data-testid="mock-add-fields"
          onClick={() => {
            builder.dimensions.add('region', (node) => {
              node.setAlias('Region').setEncoding('xAxis');
            });
            builder.measures.add('revenue', (node) => {
              node.setAlias('Revenue').setEncoding('yAxis');
            });
          }}
        >
          Add Fields
        </button>
      </div>
    );
  },
}));

const {
  createVBI,
  registerInMemoryVbiConnector,
  SQLROOMS_VBI_DARK_THEME_TOKEN,
  SQLROOMS_VBI_LIGHT_THEME_TOKEN,
  useDuckDbVbiConnector,
  useVbiChart,
  VbiChart,
  VbiChartBuilder,
  VbiChartToolResult,
} = await import('../src');

const ROWS = [
  {region: 'North America', category: 'Cloud', revenue: 300, profit: 110},
  {region: 'Europe', category: 'Cloud', revenue: 210, profit: 80},
  {region: 'Asia Pacific', category: 'BI', revenue: 260, profit: 95},
];

describe('VbiChart component', () => {
  beforeEach(() => {
    mockMountVSeed.mockClear();
    mockResize.mockClear();
    mockGetDataURL.mockClear();
    mockRelease.mockClear();
  });

  it('mounts VSeed, syncs dark theme, exposes async getDataURL via onReady, and calls release() cleanly on unmount', async () => {
    const vseed = {
      chartType: 'column',
      dataset: ROWS,
      dimensions: [{id: 'region', alias: 'Region'}],
      measures: [{id: 'revenue', alias: 'Revenue'}],
      theme: 'light',
      locale: 'en-US',
    } as unknown as VSeed;

    let readyHandle: {getDataURL: () => Promise<string>} | null = null;
    const {unmount} = render(
      <ThemeProvider defaultTheme="dark">
        <VbiChart
          vseed={vseed}
          onReady={(handle) => {
            readyHandle = handle;
          }}
        />
      </ThemeProvider>,
    );

    expect(mockMountVSeed).toHaveBeenCalledTimes(1);
    expect(mockMountVSeed).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      vseed,
      {theme: 'dark'},
    );
    expect(screen.getByTestId('vbi-chart-canvas-container')).toHaveAttribute(
      'data-vbi-theme',
      'dark',
    );
    expect(readyHandle).not.toBeNull();
    await expect(readyHandle!.getDataURL()).resolves.toBe(
      'data:image/png;base64,MOCK_VCHART',
    );

    unmount();
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });

  it('renders empty message when vseed is null', () => {
    render(
      <ThemeProvider defaultTheme="light">
        <VbiChart vseed={null} emptyMessage="Nothing selected" />
      </ThemeProvider>,
    );

    expect(screen.getByTestId('vbi-chart-empty')).toHaveTextContent(
      'Nothing selected',
    );
    expect(mockMountVSeed).not.toHaveBeenCalled();
  });

  it('does not remount when onRenderError changes and clears render error after a successful mount', async () => {
    const vseed1 = {
      chartType: 'column',
      dataset: ROWS,
      dimensions: [{id: 'region', alias: 'Region'}],
      measures: [{id: 'revenue', alias: 'Revenue'}],
      theme: 'light',
      locale: 'en-US',
    } as unknown as VSeed;
    const vseed2 = {...vseed1, chartType: 'bar'} as unknown as VSeed;

    mockMountVSeed.mockImplementationOnce(() => {
      throw new Error('Canvas mount failed');
    });

    const onErrorA = jest.fn();
    const onErrorB = jest.fn();

    const {rerender} = render(
      <ThemeProvider defaultTheme="light">
        <VbiChart vseed={vseed1} onRenderError={onErrorA} />
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('vbi-chart-error')).toHaveTextContent(
        'Canvas mount failed',
      );
    });
    expect(mockMountVSeed).toHaveBeenCalledTimes(1);

    // Changing onRenderError identity must NOT trigger another mount attempt
    rerender(
      <ThemeProvider defaultTheme="light">
        <VbiChart vseed={vseed1} onRenderError={onErrorB} />
      </ThemeProvider>,
    );
    expect(mockMountVSeed).toHaveBeenCalledTimes(1);

    // Subsequent successful mount clears the stored render error
    rerender(
      <ThemeProvider defaultTheme="light">
        <VbiChart vseed={vseed2} onRenderError={onErrorB} />
      </ThemeProvider>,
    );
    await waitFor(() => {
      expect(screen.queryByTestId('vbi-chart-error')).not.toBeInTheDocument();
    });
    expect(mockMountVSeed).toHaveBeenCalledTimes(2);
  });

  it('releases the mounted handle if onReady throws', async () => {
    const vseed = {
      chartType: 'column',
      dataset: ROWS,
      dimensions: [{id: 'region', alias: 'Region'}],
      measures: [{id: 'revenue', alias: 'Revenue'}],
      theme: 'light',
      locale: 'en-US',
    } as unknown as VSeed;

    const onRenderError = jest.fn();
    render(
      <ThemeProvider defaultTheme="light">
        <VbiChart
          vseed={vseed}
          onReady={() => {
            throw new Error('onReady boom');
          }}
          onRenderError={onRenderError}
        />
      </ThemeProvider>,
    );

    expect(mockMountVSeed).toHaveBeenCalledTimes(1);
    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(onRenderError).toHaveBeenCalledWith(
      expect.objectContaining({message: 'onReady boom'}),
    );
    await waitFor(() => {
      expect(screen.getByTestId('vbi-chart-error')).toHaveTextContent(
        'onReady boom',
      );
    });
  });
});

describe('VbiChartBuilder component', () => {
  beforeEach(() => {
    mockChartEditorProps.length = 0;
  });

  it('lazy-loads ChartEditor with SQLRooms theme tokens, handles Yjs undo/redo, and toggles DSL/SQL inspector', async () => {
    const vbi = createVBI();
    const handle = registerInMemoryVbiConnector(vbi, {
      connectorId: 'memory:builder_ui',
      rows: ROWS,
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

    render(
      <ThemeProvider defaultTheme="light">
        <VbiChartBuilder
          builder={builder}
          compiledSql="SELECT region, sum(revenue) FROM sales GROUP BY region"
          title="Revenue Explorer"
        />
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('mock-vbi-chart-editor')).toBeInTheDocument();
    });

    const lastProps = mockChartEditorProps[mockChartEditorProps.length - 1]!;
    expect(lastProps.theme).toBe('light');
    expect(lastProps.themeToken).toEqual(SQLROOMS_VBI_LIGHT_THEME_TOKEN);
    expect(screen.getByTestId('vbi-undo-button')).toBeDisabled();
    expect(screen.getByTestId('vbi-active-chart-type')).toHaveTextContent(
      'Column',
    );

    // Switch to Pivot Table via ChartEditor -> updates UndoManager
    fireEvent.click(screen.getByTestId('mock-switch-pivot'));
    await waitFor(() => {
      expect(screen.getByTestId('vbi-active-chart-type')).toHaveTextContent(
        'Pivot Table',
      );
    });
    expect(screen.getByTestId('vbi-undo-button')).not.toBeDisabled();

    // Undo back to Column
    fireEvent.click(screen.getByTestId('vbi-undo-button'));
    await waitFor(() => {
      expect(screen.getByTestId('vbi-active-chart-type')).toHaveTextContent(
        'Column',
      );
    });
    expect(screen.getByTestId('vbi-redo-button')).not.toBeDisabled();

    // Toggle SQL drawer — shows ONLY clean SQL (zero raw internal DSL JSON or jargon)
    const sqlToggle = screen.getByTestId('vbi-sql-toggle');
    expect(sqlToggle).toHaveTextContent('SQL');
    expect(sqlToggle.textContent).not.toMatch(/DSL|VBI|CRDT/i);
    fireEvent.click(sqlToggle);
    const sqlPanel = screen.getByTestId('vbi-sql-panel');
    expect(sqlPanel).toHaveTextContent(
      'SELECT region, sum(revenue) FROM sales GROUP BY region',
    );
    expect(sqlPanel.textContent).not.toMatch(/connectorId|VBIChartDSL|CRDT/i);

    await handle.dispose();
  });

  it('passes dark theme tokens when SQLRooms theme is dark', async () => {
    const vbi = createVBI();
    const builder = vbi.chart.create({
      connectorId: 'memory:dark',
      chartType: 'pivotTable',
      dimensions: [],
      measures: [],
      theme: 'dark',
      locale: 'en-US',
      version: 0,
    });

    render(
      <ThemeProvider defaultTheme="dark">
        <VbiChartBuilder builder={builder} />
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('mock-vbi-chart-editor')).toHaveAttribute(
        'data-theme',
        'dark',
      );
    });

    const lastProps = mockChartEditorProps[mockChartEditorProps.length - 1]!;
    expect(lastProps.themeToken).toEqual(SQLROOMS_VBI_DARK_THEME_TOKEN);
    builder.doc.destroy();
  });
});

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

describe('useDuckDbVbiConnector store-native hook', () => {
  beforeEach(() => {
    mockMountVSeed.mockClear();
    mockRelease.mockClear();
    mockStoreState.connector = null;
    mockStoreState.tables = {};
  });

  it('binds SQLRooms useDuckDb + useDataTable, registers before child effects, tracks compiledSql, and cleans up on unmount', async () => {
    const executedSql: string[] = [];
    mockStoreState.connector = {
      query: (sql: string) => {
        executedSql.push(sql);
        return createQueryHandle(
          Promise.resolve({
            numRows: 2,
            toArray: () => [
              {d_region: 'North America', m_rev: 300},
              {d_region: 'Europe', m_rev: 210},
            ],
          }),
        );
      },
    } as unknown as DuckDbConnector;

    const salesTable: DataTable = {
      table: makeQualifiedTableName({schema: 'main', table: 'sales'}),
      isView: false,
      schema: 'main',
      tableName: 'sales',
      columns: [
        {name: 'region', type: 'VARCHAR'},
        {name: 'revenue', type: 'DOUBLE'},
      ],
    };
    mockStoreState.tables.sales = salesTable;

    const sharedVbi = createVBI();
    const compiledLog: string[] = [];

    const Harness: FC<{tableName?: string; enabled?: boolean}> = ({
      tableName = 'sales',
      enabled = true,
    }) => {
      const {vbi, connectorId, compiledSql, dataTable, isReady} =
        useDuckDbVbiConnector({
          vbi: sharedVbi,
          tableName,
          enabled,
          onSqlCompiled: (sql) => compiledLog.push(sql),
        });

      const builder = useMemo(
        () =>
          connectorId
            ? vbi.chart.create({
                connectorId,
                chartType: 'column',
                dimensions: [
                  {
                    id: 'd_region',
                    field: 'region',
                    alias: 'Region',
                    encoding: 'xAxis',
                  },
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
              })
            : null,
        [vbi, connectorId],
      );

      return (
        <div>
          <span data-testid="hook-ready">{String(isReady)}</span>
          <span data-testid="hook-connector">{connectorId ?? ''}</span>
          <span data-testid="hook-table">{dataTable?.tableName ?? ''}</span>
          <span data-testid="hook-sql">{compiledSql}</span>
          <VbiChart builder={builder} />
        </div>
      );
    };

    const {rerender, unmount} = render(
      <ThemeProvider defaultTheme="light">
        <Harness tableName="sales" enabled />
      </ThemeProvider>,
    );

    expect(screen.getByTestId('hook-ready')).toHaveTextContent('true');
    expect(screen.getByTestId('hook-connector')).toHaveTextContent(
      'duckdb:sales',
    );
    expect(screen.getByTestId('hook-table')).toHaveTextContent('sales');
    expect(sharedVbi.connectors.has('duckdb:sales')).toBe(true);

    // Child VbiChart executes query automatically without DESCRIBE (reused DataTable columns!)
    await waitFor(() => {
      expect(screen.getByTestId('hook-sql').textContent).toContain('sum');
    });
    expect(executedSql.filter((q) => q.startsWith('DESCRIBE'))).toHaveLength(0);
    expect(compiledLog.length).toBeGreaterThanOrEqual(1);
    expect(mockMountVSeed).toHaveBeenCalled();

    // Disabling unregisters cleanly
    rerender(
      <ThemeProvider defaultTheme="light">
        <Harness tableName="sales" enabled={false} />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('hook-ready')).toHaveTextContent('false');
    expect(sharedVbi.connectors.has('duckdb:sales')).toBe(false);

    // Re-enabling and unmounting cleans up cleanly
    rerender(
      <ThemeProvider defaultTheme="light">
        <Harness tableName="sales" enabled />
      </ThemeProvider>,
    );
    expect(sharedVbi.connectors.has('duckdb:sales')).toBe(true);

    unmount();
    expect(sharedVbi.connectors.has('duckdb:sales')).toBe(false);
  });

  it('keeps default connectorId stable when metadata arrives, avoids store metadata for duckDb override, avoids key collisions, and notifies useVbiChart on source swap', async () => {
    const storeQueries: string[] = [];
    mockStoreState.connector = {
      query: (sql: string) => {
        storeQueries.push(sql);
        if (sql.startsWith('DESCRIBE')) {
          if (sql.includes('"sales_v2"')) {
            return createQueryHandle(
              Promise.resolve({
                numRows: 2,
                toArray: () => [
                  {column_name: 'country', column_type: 'VARCHAR'},
                  {column_name: 'revenue', column_type: 'DOUBLE'},
                ],
              }),
            );
          }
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
            toArray: () => [{d_region: 'NA', m_rev: 100}],
          }),
        );
      },
    } as unknown as DuckDbConnector;

    const overrideQueries: string[] = [];
    const overrideDuckDb = {
      query: (sql: string) => {
        overrideQueries.push(sql);
        if (sql.startsWith('DESCRIBE')) {
          return createQueryHandle(
            Promise.resolve({
              numRows: 1,
              toArray: () => [
                {column_name: 'override_col', column_type: 'VARCHAR'},
              ],
            }),
          );
        }
        return createQueryHandle(
          Promise.resolve({numRows: 0, toArray: () => []}),
        );
      },
    } as unknown as DuckDbConnector;

    // 1. Metadata arrives asynchronously: connectorId must stay 'duckdb:sales'
    const StableIdHarness: FC<{
      tableName?: string | {schema?: string; table: string};
      duckDb?: DuckDbConnector;
    }> = ({tableName = 'sales', duckDb}) => {
      const {connectorId, dataTable, handle} = useDuckDbVbiConnector({
        tableName,
        duckDb,
      });
      return (
        <div>
          <span data-testid="stable-id">{connectorId ?? ''}</span>
          <span data-testid="stable-has-dt">{String(Boolean(dataTable))}</span>
          <button
            type="button"
            data-testid="discover-btn"
            onClick={() => {
              void handle?.connector.discoverSchema();
            }}
          >
            Discover
          </button>
        </div>
      );
    };

    const {rerender: rerenderStable} = render(
      <StableIdHarness tableName="sales" />,
    );
    expect(screen.getByTestId('stable-id')).toHaveTextContent('duckdb:sales');
    expect(screen.getByTestId('stable-has-dt')).toHaveTextContent('false');

    // Store metadata populates later -> connectorId MUST stay 'duckdb:sales'
    mockStoreState.tables.sales = {
      table: makeQualifiedTableName({schema: 'main', table: 'sales'}),
      isView: false,
      schema: 'main',
      tableName: 'sales',
      columns: [
        {name: 'old_region', type: 'VARCHAR'},
        {name: 'revenue', type: 'DOUBLE'},
      ],
    };
    rerenderStable(<StableIdHarness tableName="sales" />);
    expect(screen.getByTestId('stable-id')).toHaveTextContent('duckdb:sales');
    expect(screen.getByTestId('stable-has-dt')).toHaveTextContent('true');

    // 2. Explicit duckDb override must NOT reuse room store DataTable metadata
    rerenderStable(
      <StableIdHarness tableName="sales" duckDb={overrideDuckDb} />,
    );
    expect(screen.getByTestId('stable-has-dt')).toHaveTextContent('false');
    fireEvent.click(screen.getByTestId('discover-btn'));
    await waitFor(() => {
      expect(overrideQueries.some((q) => q.startsWith('DESCRIBE'))).toBe(true);
    });

    // 3. Collision-free object target keys: {schema: 'a.b', table: 'c'} vs {schema: 'a', table: 'b.c'}
    const handlesBySchema = new Map<string, unknown>();
    const CollisionHarness: FC<{target: {schema: string; table: string}}> = ({
      target,
    }) => {
      const {handle} = useDuckDbVbiConnector({
        connectorId: 'duckdb:collision_test',
        tableName: target,
      });
      handlesBySchema.set(target.schema, handle);
      return null;
    };
    const {rerender: rerenderCollision} = render(
      <CollisionHarness target={{schema: 'a.b', table: 'c'}} />,
    );
    rerenderCollision(
      <CollisionHarness target={{schema: 'a', table: 'b.c'}} />,
    );
    expect(handlesBySchema.get('a.b')).toBeDefined();
    expect(handlesBySchema.get('a')).toBeDefined();
    expect(handlesBySchema.get('a.b')).not.toBe(handlesBySchema.get('a'));

    // 4. Changing tableName while keeping the same explicit connectorId refreshes useVbiChart schema
    const sharedVbi = createVBI();
    const fixedBuilder = sharedVbi.chart.create({
      connectorId: 'duckdb:swappable',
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

    const SwapHarness: FC<{tableName: string}> = ({tableName}) => {
      useDuckDbVbiConnector({
        vbi: sharedVbi,
        connectorId: 'duckdb:swappable',
        tableName,
      });
      const {schema} = useVbiChart({builder: fixedBuilder, autoExecute: false});
      return (
        <span data-testid="swap-schema">
          {schema.map((col) => col.name).join(',')}
        </span>
      );
    };

    const {rerender: rerenderSwap, unmount: unmountSwap} = render(
      <SwapHarness tableName="sales_v1" />,
    );
    await waitFor(() => {
      expect(screen.getByTestId('swap-schema')).toHaveTextContent(
        'region,revenue',
      );
    });

    rerenderSwap(<SwapHarness tableName="sales_v2" />);
    await waitFor(() => {
      expect(screen.getByTestId('swap-schema')).toHaveTextContent(
        'country,revenue',
      );
    });

    unmountSwap();
    fixedBuilder.undoManager.destroy();
    fixedBuilder.doc.destroy();
  });

  it('recovers from an initial schema discovery error when a subsequent build succeeds', async () => {
    let failDescribe = true;
    mockStoreState.connector = {
      query: (sql: string) => {
        if (sql.startsWith('DESCRIBE')) {
          if (failDescribe) {
            return createQueryHandle(
              Promise.reject(new Error('Temporary table not ready')),
            );
          }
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
            toArray: () => [{d_region: 'NA', m_rev: 500}],
          }),
        );
      },
    } as unknown as DuckDbConnector;

    const sharedVbi = createVBI();
    const builder = sharedVbi.chart.create({
      connectorId: 'duckdb:recoverable',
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

    const RecoveryHarness: FC = () => {
      useDuckDbVbiConnector({
        vbi: sharedVbi,
        connectorId: 'duckdb:recoverable',
        tableName: 'recoverable_sales',
      });
      const {schema, error, vseed} = useVbiChart({builder});
      return (
        <div>
          <span data-testid="rec-error">{error?.message ?? ''}</span>
          <span data-testid="rec-schema">
            {schema.map((c) => c.name).join(',')}
          </span>
          <span data-testid="rec-has-seed">{String(Boolean(vseed))}</span>
          <button
            type="button"
            data-testid="rec-edit"
            onClick={() => {
              builder.chartType.changeChartType('bar');
            }}
          >
            Edit
          </button>
        </div>
      );
    };

    const {unmount} = render(<RecoveryHarness />);
    await waitFor(() => {
      expect(screen.getByTestId('rec-error')).toHaveTextContent(
        'Temporary table not ready',
      );
    });

    // Source recovers -> DSL edit triggers automatic rebuild -> clears obsolete schema error!
    failDescribe = false;
    fireEvent.click(screen.getByTestId('rec-edit'));
    await waitFor(() => {
      expect(screen.getByTestId('rec-has-seed')).toHaveTextContent('true');
      expect(screen.getByTestId('rec-error')).toHaveTextContent('');
      expect(screen.getByTestId('rec-schema')).toHaveTextContent(
        'region,revenue',
      );
    });

    unmount();
    builder.undoManager.destroy();
    builder.doc.destroy();
  });

  it('ignores obsolete-key schema recovery completions during manual refresh with autoExecute=false', async () => {
    const sharedVbi = createVBI();
    const builder = sharedVbi.chart.create({
      connectorId: 'duckdb:manual_refresh_race',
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

    const schemaResult = [
      {name: 'region', type: 'string' as const},
      {name: 'revenue', type: 'number' as const},
    ];
    let getSchemaCallCount = 0;
    const getSchemaSpy = jest
      .spyOn(builder, 'getSchema')
      .mockImplementation(async () => {
        getSchemaCallCount += 1;
        if (getSchemaCallCount === 1) {
          throw new Error('Initial schema discovery failed');
        }
        return schemaResult;
      });

    let resolveBuild!: (seed: VSeed) => void;
    const buildSpy = jest.spyOn(builder, 'buildVSeed').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveBuild = resolve as (seed: VSeed) => void;
        }),
    );

    const ManualRaceHarness: FC = () => {
      const {schema, error, isLoading, vseed, refresh} = useVbiChart({
        builder,
        autoExecute: false,
      });
      return (
        <div>
          <span data-testid="race-error">{error?.message ?? ''}</span>
          <span data-testid="race-schema">
            {schema.map((c) => c.name).join(',')}
          </span>
          <span data-testid="race-loading">{String(isLoading)}</span>
          <span data-testid="race-has-seed">{String(Boolean(vseed))}</span>
          <button
            type="button"
            data-testid="race-refresh"
            onClick={() => {
              void refresh();
            }}
          >
            Refresh
          </button>
        </div>
      );
    };

    const {unmount} = render(<ManualRaceHarness />);

    await waitFor(() => {
      expect(screen.getByTestId('race-error')).toHaveTextContent(
        'Initial schema discovery failed',
      );
      expect(screen.getByTestId('race-loading')).toHaveTextContent('false');
    });

    // Trigger manual refresh: increments schemaKey (retry #1) while manual buildVSeed
    // captures the old schemaKey (retry #0).
    fireEvent.click(screen.getByTestId('race-refresh'));

    // New-key schema discovery succeeds before manual build completes.
    await waitFor(() => {
      expect(screen.getByTestId('race-schema')).toHaveTextContent(
        'region,revenue',
      );
      expect(screen.getByTestId('race-error')).toHaveTextContent('');
    });
    expect(getSchemaCallCount).toBe(2);

    // Now finish the manual build that captured the obsolete schemaKey.
    resolveBuild({
      chartType: 'column',
      dataset: ROWS,
      dimensions: [{id: 'd_region', alias: 'Region'}],
      measures: [{id: 'm_rev', alias: 'Revenue'}],
      theme: 'light',
      locale: 'en-US',
    } as unknown as VSeed);

    await waitFor(() => {
      expect(screen.getByTestId('race-has-seed')).toHaveTextContent('true');
      expect(screen.getByTestId('race-loading')).toHaveTextContent('false');
    });

    // Obsolete-key recovery must NOT overwrite current schema or trigger extra getSchema.
    expect(screen.getByTestId('race-schema')).toHaveTextContent(
      'region,revenue',
    );
    expect(screen.getByTestId('race-error')).toHaveTextContent('');
    expect(getSchemaCallCount).toBe(2);

    getSchemaSpy.mockRestore();
    buildSpy.mockRestore();
    unmount();
    builder.undoManager.destroy();
    builder.doc.destroy();
  });
});

describe('VbiChartToolResult AI chat renderer', () => {
  beforeEach(() => {
    mockMountVSeed.mockClear();
    mockRelease.mockClear();
    mockChartEditorProps.length = 0;
    mockStoreState.connector = {
      query: () =>
        createQueryHandle(
          Promise.resolve({
            numRows: 2,
            toArray: () => [
              {d_region: 'North America', m_rev: 300},
              {d_region: 'Europe', m_rev: 210},
            ],
          }),
        ),
    } as unknown as DuckDbConnector;
    mockStoreState.tables = {
      sales: {
        table: makeQualifiedTableName({schema: 'main', table: 'sales'}),
        isView: false,
        schema: 'main',
        tableName: 'sales',
        columns: [
          {name: 'region', type: 'VARCHAR'},
          {name: 'revenue', type: 'DOUBLE'},
        ],
      },
    };
  });

  it('returns null when output is missing or unsuccessful', () => {
    const {container} = render(
      <ThemeProvider defaultTheme="light">
        <VbiChartToolResult
          output={{
            success: false,
            details: 'Invalid spec',
            dsl: null,
            error: 'Invalid spec',
          }}
        />
      </ThemeProvider>,
    );

    expect(container.firstChild).toBeNull();
  });

  it('renders reasoning, live chart preview, SQL toggle, and interactive Edit <-> Done toggle', async () => {
    render(
      <ThemeProvider defaultTheme="light">
        <VbiChartToolResult
          state="output-available"
          toolCallId="tool-1"
          input={{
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
            reasoning: 'Compare revenue across regions.',
          }}
          output={{
            success: true,
            details: 'Created chart.',
            tableName: 'sales',
            compiledSql:
              'SELECT "region", sum("revenue") FROM "main"."sales" GROUP BY "region"',
            dsl: {
              uuid: 'tool-chart-1',
              connectorId: 'duckdb:sales',
              chartType: 'column',
              dimensions: [
                {
                  id: 'd_region',
                  field: 'region',
                  alias: 'Region',
                  encoding: 'xAxis',
                },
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
              whereFilter: {id: 'root', op: 'and', conditions: []},
              havingFilter: {id: 'root', op: 'and', conditions: []},
              theme: 'light',
              locale: 'en-US',
              version: 0,
            },
          }}
        />
      </ThemeProvider>,
    );

    expect(screen.getByTestId('vbi-tool-result')).toHaveTextContent(
      'Compare revenue across regions.',
    );
    expect(screen.getByTestId('vbi-tool-chart-type')).toHaveTextContent(
      'Column',
    );
    expect(screen.getByTestId('vbi-tool-result').textContent).not.toMatch(
      /VBIChartDSL|CRDT|connectorId/i,
    );

    // Wait for live DuckDB query & Canvas mount
    await waitFor(() => {
      expect(mockMountVSeed).toHaveBeenCalled();
    });

    // Toggle SQL preview
    fireEvent.click(screen.getByTestId('vbi-tool-sql-toggle'));
    expect(screen.getByTestId('vbi-tool-sql-panel')).toHaveTextContent(
      /SELECT .*sum\("revenue"\)/i,
    );

    // Switch into interactive edit mode -> lazy ChartEditor mounts
    fireEvent.click(screen.getByTestId('vbi-tool-edit-button'));
    await waitFor(() => {
      expect(screen.getByTestId('mock-vbi-chart-editor')).toBeInTheDocument();
    });

    // Mutate chart type inside edit mode, then click Done -> persists into view mode
    fireEvent.click(screen.getByTestId('mock-switch-pivot'));
    await waitFor(() => {
      expect(screen.getByTestId('vbi-active-chart-type')).toHaveTextContent(
        'Pivot Table',
      );
    });

    fireEvent.click(screen.getByTestId('vbi-tool-done-button'));
    expect(screen.getByTestId('vbi-tool-chart-type')).toHaveTextContent(
      'Pivot Table',
    );
  });

  it('isolates connector registrations across independently mounted tool results sharing duckdb:sql while preserving same-instance source updates', async () => {
    const executedSql: string[] = [];
    mockStoreState.connector = {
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
        if (sql.includes('sales_north')) {
          return createQueryHandle(
            Promise.resolve({
              numRows: 1,
              toArray: () => [{d_region: 'North', m_rev: 111}],
            }),
          );
        }
        if (sql.includes('sales_south')) {
          return createQueryHandle(
            Promise.resolve({
              numRows: 1,
              toArray: () => [{d_region: 'South', m_rev: 222}],
            }),
          );
        }
        if (sql.includes('sales_east')) {
          return createQueryHandle(
            Promise.resolve({
              numRows: 1,
              toArray: () => [{d_region: 'East', m_rev: 333}],
            }),
          );
        }
        return createQueryHandle(
          Promise.resolve({numRows: 0, toArray: () => []}),
        );
      },
    } as unknown as DuckDbConnector;

    const sharedDsl = {
      uuid: 'shared-sql-dsl',
      connectorId: 'duckdb:sql',
      chartType: 'column' as const,
      dimensions: [
        {
          id: 'd_region',
          field: 'region',
          alias: 'Region',
          encoding: 'xAxis' as const,
        },
      ],
      measures: [
        {
          id: 'm_rev',
          field: 'revenue',
          alias: 'Revenue',
          encoding: 'yAxis' as const,
          aggregate: {func: 'sum' as const},
        },
      ],
      whereFilter: {id: 'root', op: 'and' as const, conditions: []},
      havingFilter: {id: 'root', op: 'and' as const, conditions: []},
      theme: 'light' as const,
      locale: 'en-US' as const,
      version: 0,
    };

    const {rerender} = render(
      <ThemeProvider defaultTheme="light">
        <div data-testid="result-first">
          <VbiChartToolResult
            enforceReadOnlySql={false}
            output={{
              success: true,
              details: 'North chart',
              sqlQuery: 'SELECT region, revenue FROM sales_north',
              dsl: sharedDsl,
            }}
          />
        </div>
        <div data-testid="result-second">
          <VbiChartToolResult
            enforceReadOnlySql={false}
            output={{
              success: true,
              details: 'South chart',
              sqlQuery: 'SELECT region, revenue FROM sales_south',
              dsl: sharedDsl,
            }}
          />
        </div>
      </ThemeProvider>,
    );

    const getLatestDatasetFor = (wrapperTestId: string) => {
      const wrapper = screen.getByTestId(wrapperTestId);
      const matchingCalls = mockMountVSeed.mock.calls.filter(([el]) =>
        wrapper.contains(el as Node),
      );
      const lastCall = matchingCalls[matchingCalls.length - 1];
      return (lastCall?.[1] as {dataset?: unknown[]} | undefined)?.dataset;
    };

    await waitFor(() => {
      expect(getLatestDatasetFor('result-first')).toEqual([
        {d_region: 'North', m_rev: 111},
      ]);
      expect(getLatestDatasetFor('result-second')).toEqual([
        {d_region: 'South', m_rev: 222},
      ]);
    });

    // Both SQL previews match their own source queries
    const toggles = screen.getAllByTestId('vbi-tool-sql-toggle');
    fireEvent.click(toggles[0]!);
    fireEvent.click(toggles[1]!);
    const panels = screen.getAllByTestId('vbi-tool-sql-panel');
    expect(panels[0]).toHaveTextContent('sales_north');
    expect(panels[1]).toHaveTextContent('sales_south');

    // Intentional source replacement on the first mounted result refreshes ONLY the first result
    const secondMountCountBefore = mockMountVSeed.mock.calls.filter(([el]) =>
      screen.getByTestId('result-second').contains(el as Node),
    ).length;

    rerender(
      <ThemeProvider defaultTheme="light">
        <div data-testid="result-first">
          <VbiChartToolResult
            enforceReadOnlySql={false}
            output={{
              success: true,
              details: 'East chart',
              sqlQuery: 'SELECT region, revenue FROM sales_east',
              dsl: sharedDsl,
            }}
          />
        </div>
        <div data-testid="result-second">
          <VbiChartToolResult
            enforceReadOnlySql={false}
            output={{
              success: true,
              details: 'South chart',
              sqlQuery: 'SELECT region, revenue FROM sales_south',
              dsl: sharedDsl,
            }}
          />
        </div>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(getLatestDatasetFor('result-first')).toEqual([
        {d_region: 'East', m_rev: 333},
      ]);
    });

    const secondMountCountAfter = mockMountVSeed.mock.calls.filter(([el]) =>
      screen.getByTestId('result-second').contains(el as Node),
    ).length;
    expect(secondMountCountAfter).toBe(secondMountCountBefore);
    expect(getLatestDatasetFor('result-second')).toEqual([
      {d_region: 'South', m_rev: 222},
    ]);
  });

  it('clears the SQL preview when the live builder becomes empty and resumes compilation when fields are added back', async () => {
    render(
      <ThemeProvider defaultTheme="light">
        <VbiChartToolResult
          output={{
            success: true,
            details: 'Created chart.',
            tableName: 'sales',
            compiledSql:
              'SELECT "region", sum("revenue") FROM "main"."sales" GROUP BY "region"',
            dsl: {
              uuid: 'tool-chart-empty-sql',
              connectorId: 'duckdb:sales',
              chartType: 'column',
              dimensions: [
                {
                  id: 'd_region',
                  field: 'region',
                  alias: 'Region',
                  encoding: 'xAxis',
                },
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
              whereFilter: {id: 'root', op: 'and', conditions: []},
              havingFilter: {id: 'root', op: 'and', conditions: []},
              theme: 'light',
              locale: 'en-US',
              version: 0,
            },
          }}
        />
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(mockMountVSeed).toHaveBeenCalled();
    });

    // Open SQL preview in view mode and confirm SQL is shown initially
    fireEvent.click(screen.getByTestId('vbi-tool-sql-toggle'));
    expect(screen.getByTestId('vbi-tool-sql-panel')).toHaveTextContent(
      /SELECT .*sum\("revenue"\)/i,
    );

    // Enter edit mode -> SQL toggle is visible in VbiChartBuilder
    fireEvent.click(screen.getByTestId('vbi-tool-edit-button'));
    await waitFor(() => {
      expect(screen.getByTestId('mock-vbi-chart-editor')).toBeInTheDocument();
    });
    expect(screen.getByTestId('vbi-sql-toggle')).toBeInTheDocument();

    // Remove all dimensions and measures -> SQL preview must clear (no stale query)
    fireEvent.click(screen.getByTestId('mock-clear-fields'));
    await waitFor(() => {
      expect(screen.queryByTestId('vbi-sql-toggle')).not.toBeInTheDocument();
    });

    // Return to view mode while empty -> view-mode SQL toggle and panel remain hidden
    fireEvent.click(screen.getByTestId('vbi-tool-done-button'));
    expect(screen.queryByTestId('vbi-tool-sql-toggle')).not.toBeInTheDocument();
    expect(screen.queryByTestId('vbi-tool-sql-panel')).not.toBeInTheDocument();

    // Re-enter edit mode and add fields back -> live SQL compilation resumes
    fireEvent.click(screen.getByTestId('vbi-tool-edit-button'));
    await waitFor(() => {
      expect(screen.getByTestId('mock-vbi-chart-editor')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('mock-add-fields'));
    await waitFor(() => {
      expect(screen.getByTestId('vbi-sql-toggle')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('vbi-sql-toggle'));
    expect(screen.getByTestId('vbi-sql-panel')).toHaveTextContent(
      /SELECT .*sum\("revenue"\)/i,
    );
  });
});
