import {jest} from '@jest/globals';
import {ThemeProvider} from '@sqlrooms/ui';
import {fireEvent, render, screen, waitFor} from '@testing-library/react';
import type {VBIChartBuilder} from '@visactor/vbi';
import type {VSeed} from '@visactor/vseed';

const mockRelease = jest.fn();
const mockResize = jest.fn();
const mockMountVSeed = jest.fn(() => ({
  kind: 'vchart' as const,
  instance: {} as never,
  resize: mockResize,
  release: mockRelease,
}));

const mockChartEditorProps: Array<Record<string, unknown>> = [];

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
    mockRelease.mockClear();
  });

  it('mounts VSeed, syncs dark theme, and calls release() cleanly on unmount', () => {
    const vseed = {
      chartType: 'column',
      dataset: ROWS,
      dimensions: [{id: 'region', alias: 'Region'}],
      measures: [{id: 'revenue', alias: 'Revenue'}],
      theme: 'light',
      locale: 'en-US',
    } as unknown as VSeed;

    const {unmount} = render(
      <ThemeProvider defaultTheme="dark">
        <VbiChart vseed={vseed} />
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
      'column',
    );

    // Switch to Canvas PivotTable via ChartEditor -> updates Yjs UndoManager
    fireEvent.click(screen.getByTestId('mock-switch-pivot'));
    await waitFor(() => {
      expect(screen.getByTestId('vbi-active-chart-type')).toHaveTextContent(
        'pivotTable',
      );
    });
    expect(screen.getByTestId('vbi-undo-button')).not.toBeDisabled();

    // Undo back to column
    fireEvent.click(screen.getByTestId('vbi-undo-button'));
    await waitFor(() => {
      expect(screen.getByTestId('vbi-active-chart-type')).toHaveTextContent(
        'column',
      );
    });
    expect(screen.getByTestId('vbi-redo-button')).not.toBeDisabled();

    // Toggle DSL / SQL inspector
    fireEvent.click(screen.getByTestId('vbi-inspector-toggle'));
    expect(screen.getByTestId('vbi-inspector-panel')).toHaveTextContent(
      'SELECT region, sum(revenue) FROM sales GROUP BY region',
    );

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
