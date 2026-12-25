import {
  buildVSeedRenderSpec,
  createVBI,
  createVbiChartFromUpdate,
  registerInMemoryVbiConnector,
  transitionDimensionEncodings,
  transitionMeasureEncodings,
} from '../src';

const SAMPLE_ROWS = [
  {
    quarter: '2025-Q1',
    region: 'NA',
    category: 'Cloud',
    revenue: 120,
    profit: 40,
  },
  {
    quarter: '2025-Q1',
    region: 'EU',
    category: 'Cloud',
    revenue: 90,
    profit: 30,
  },
  {quarter: '2025-Q2', region: 'NA', category: 'BI', revenue: 160, profit: 60},
  {quarter: '2025-Q2', region: 'EU', category: 'BI', revenue: 110, profit: 38},
];

describe('Headless VBI chart transitions, Yjs UndoManager & CRDT sync', () => {
  it('transitions dimension and measure encodings cleanly across chart types', () => {
    const dimToBar = transitionDimensionEncodings('column', 'bar', [
      {id: 'd1', encoding: 'xAxis'},
      {id: 'd2', encoding: 'color'},
    ]);
    expect(dimToBar).toEqual(['yAxis', 'color']);

    const meaToBar = transitionMeasureEncodings('column', 'bar', [
      {id: 'm1', encoding: 'yAxis'},
    ]);
    expect(meaToBar).toEqual(['xAxis']);

    const meaToDual = transitionMeasureEncodings('column', 'dualAxis', [
      {id: 'm1', encoding: 'yAxis'},
      {id: 'm2', encoding: 'yAxis'},
    ]);
    expect(meaToDual).toEqual(['primaryYAxis', 'secondaryYAxis']);
  });

  it('supports Yjs UndoManager undo/redo and binary CRDT peer sync', () => {
    const vbi = createVBI();
    const initialDsl = {
      connectorId: 'memory:sync',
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
          aggregate: {func: 'sum' as const},
        },
      ],
      theme: 'light' as const,
      locale: 'en-US' as const,
      version: 0,
    };

    const builderA = vbi.chart.create(initialDsl);
    const builderB = createVbiChartFromUpdate(builderA.encodeStateAsUpdate());

    expect(builderA.undoManager.canUndo()).toBe(false);
    expect(builderA.undoManager.canRedo()).toBe(false);
    expect(builderB.chartType.getChartType()).toBe('column');

    // Switch column -> bar (axis swap: xAxis <-> yAxis)
    builderA.chartType.changeChartType('bar');
    expect(builderA.chartType.getChartType()).toBe('bar');
    expect(builderA.dimensions.toJSON()[0]?.encoding).toBe('yAxis');
    expect(builderA.measures.toJSON()[0]?.encoding).toBe('xAxis');
    expect(builderA.undoManager.canUndo()).toBe(true);

    // Switch bar -> pivotTable
    builderA.chartType.changeChartType('pivotTable');
    expect(builderA.chartType.getChartType()).toBe('pivotTable');

    // Sync binary Yjs CRDT state to peer builderB
    const update = builderA.encodeStateAsUpdate();
    builderB.applyUpdate(update);
    expect(builderB.chartType.getChartType()).toBe('pivotTable');

    // Undo twice on builderA -> back to column
    builderA.undoManager.undo();
    expect(builderA.chartType.getChartType()).toBe('bar');
    expect(builderA.undoManager.canRedo()).toBe(true);

    builderA.undoManager.undo();
    expect(builderA.chartType.getChartType()).toBe('column');
    expect(builderA.dimensions.toJSON()[0]?.encoding).toBe('xAxis');

    // Redo -> bar
    builderA.undoManager.redo();
    expect(builderA.chartType.getChartType()).toBe('bar');
  });
});

describe('VSeed spec compilation across charts and PivotTable', () => {
  it('builds valid VChart and VTable specs in light and dark themes', async () => {
    const vbi = createVBI();
    const handle = registerInMemoryVbiConnector(vbi, {
      connectorId: 'memory:vseed',
      rows: SAMPLE_ROWS,
    });

    const builder = vbi.chart.create({
      connectorId: handle.connectorId,
      chartType: 'column',
      dimensions: [
        {id: 'd_region', field: 'region', alias: 'Region', encoding: 'xAxis'},
        {
          id: 'd_quarter',
          field: 'quarter',
          alias: 'Quarter',
          encoding: 'color',
        },
      ],
      measures: [
        {
          id: 'm_revenue',
          field: 'revenue',
          alias: 'Revenue',
          encoding: 'yAxis',
          aggregate: {func: 'sum'},
        },
        {
          id: 'm_profit',
          field: 'profit',
          alias: 'Profit',
          encoding: 'yAxis',
          aggregate: {func: 'sum'},
        },
      ],
      theme: 'light',
      locale: 'en-US',
      version: 0,
    });

    const chartTypesToVerify: Array<{
      chartType: string;
      expectedKind: 'vchart' | 'table' | 'pivotTable' | 'pivotChart';
    }> = [
      {chartType: 'column', expectedKind: 'vchart'},
      {chartType: 'bar', expectedKind: 'vchart'},
      {chartType: 'line', expectedKind: 'vchart'},
      {chartType: 'area', expectedKind: 'vchart'},
      {chartType: 'pie', expectedKind: 'vchart'},
      {chartType: 'donut', expectedKind: 'vchart'},
      {chartType: 'scatter', expectedKind: 'vchart'},
      {chartType: 'dualAxis', expectedKind: 'vchart'},
      {chartType: 'heatmap', expectedKind: 'vchart'},
      {chartType: 'radar', expectedKind: 'vchart'},
      {chartType: 'funnel', expectedKind: 'vchart'},
      {chartType: 'table', expectedKind: 'table'},
      {chartType: 'pivotTable', expectedKind: 'pivotTable'},
    ];

    for (const {chartType, expectedKind} of chartTypesToVerify) {
      builder.chartType.changeChartType(chartType);
      const vseed = await builder.buildVSeed();

      const lightCompiled = buildVSeedRenderSpec(vseed, {theme: 'light'});
      expect(lightCompiled.kind).toBe(expectedKind);
      expect(lightCompiled.spec).toBeDefined();

      const darkCompiled = buildVSeedRenderSpec(vseed, {theme: 'dark'});
      expect(darkCompiled.kind).toBe(expectedKind);
      expect(darkCompiled.spec).toBeDefined();
    }

    await handle.dispose();
  });
});
