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
  VbiChart,
  VbiChartBuilder,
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
      'duckdb:main.sales',
    );
    expect(screen.getByTestId('hook-table')).toHaveTextContent('sales');
    expect(sharedVbi.connectors.has('duckdb:main.sales')).toBe(true);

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
    expect(sharedVbi.connectors.has('duckdb:main.sales')).toBe(false);

    // Re-enabling and unmounting cleans up cleanly
    rerender(
      <ThemeProvider defaultTheme="light">
        <Harness tableName="sales" enabled />
      </ThemeProvider>,
    );
    expect(sharedVbi.connectors.has('duckdb:main.sales')).toBe(true);

    unmount();
    expect(sharedVbi.connectors.has('duckdb:main.sales')).toBe(false);
  });
});
