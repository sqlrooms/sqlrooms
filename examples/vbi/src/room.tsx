import {useDuckDb} from '@sqlrooms/duckdb';
import {
  createRoomShellSlice,
  createRoomStore,
  RoomShell,
  type RoomShellSliceState,
} from '@sqlrooms/room-shell';
import {Badge, Button, Spinner, ThemeProvider, ThemeSwitch} from '@sqlrooms/ui';
import {
  createVBI,
  createVbiChartFromUpdate,
  registerDuckDbVbiConnector,
  VbiChart,
  VbiChartBuilder,
  type VBIChartBuilder,
  type VBIChartDSLInput,
} from '@sqlrooms/vbi';
import {GitCompareArrows, Sparkles} from 'lucide-react';
import {useEffect, useMemo, useState, type FC} from 'react';
import {SAMPLE_SALES_DATA} from './sampleData';

export type RoomState = RoomShellSliceState;

const {roomStore, useRoomStore} = createRoomStore<RoomState>(
  (set, get, store) => ({
    ...createRoomShellSlice({
      config: {
        title: 'Headless VBI + DuckDB-WASM',
        dataSources: [],
      },
    })(set, get, store),
  }),
);

interface DemoPreset {
  id: string;
  label: string;
  buildDsl: (connectorId: string) => VBIChartDSLInput;
}

const DEMO_PRESETS: readonly DemoPreset[] = [
  {
    id: 'stacked-column',
    label: 'Filter Tree + Column',
    buildDsl: (connectorId) => ({
      connectorId,
      chartType: 'column',
      dimensions: [
        {id: 'd_region', field: 'region', alias: 'Region', encoding: 'xAxis'},
        {
          id: 'd_category',
          field: 'category',
          alias: 'Category',
          encoding: 'color',
        },
      ],
      measures: [
        {
          id: 'm_revenue',
          field: 'revenue',
          alias: 'Revenue ($)',
          encoding: 'yAxis',
          aggregate: {func: 'sum'},
        },
      ],
      whereFilter: {
        id: 'root',
        op: 'or',
        conditions: [
          {
            id: 'grp_high_value',
            op: 'and',
            conditions: [
              {
                id: 'f_region',
                field: 'region',
                op: 'in',
                value: ['North America', 'Europe', 'Asia Pacific'],
              },
              {
                id: 'f_rev',
                field: 'revenue',
                op: 'gt',
                value: 25000,
              },
            ],
          },
          {
            id: 'f_bi',
            field: 'category',
            op: 'eq',
            value: 'BI Visualization',
          },
        ],
      },
      theme: 'light',
      locale: 'en-US',
      version: 0,
    }),
  },
  {
    id: 'pivot-table',
    label: 'Canvas PivotTable',
    buildDsl: (connectorId) => ({
      connectorId,
      chartType: 'pivotTable',
      dimensions: [
        {id: 'd_region', field: 'region', alias: 'Region', encoding: 'row'},
        {
          id: 'd_category',
          field: 'category',
          alias: 'Category',
          encoding: 'row',
        },
        {
          id: 'd_quarter',
          field: 'order_quarter',
          alias: 'Quarter',
          encoding: 'column',
        },
      ],
      measures: [
        {
          id: 'm_revenue',
          field: 'revenue',
          alias: 'Revenue',
          aggregate: {func: 'sum'},
        },
        {
          id: 'm_profit',
          field: 'profit',
          alias: 'Profit',
          aggregate: {func: 'sum'},
        },
      ],
      theme: 'light',
      locale: 'en-US',
      version: 0,
    }),
  },
  {
    id: 'dual-axis',
    label: 'Dual Axis',
    buildDsl: (connectorId) => ({
      connectorId,
      chartType: 'dualAxis',
      dimensions: [
        {
          id: 'd_quarter',
          field: 'order_quarter',
          alias: 'Quarter',
          encoding: 'xAxis',
        },
      ],
      measures: [
        {
          id: 'm_revenue',
          field: 'revenue',
          alias: 'Revenue ($)',
          encoding: 'primaryYAxis',
          aggregate: {func: 'sum'},
        },
        {
          id: 'm_units',
          field: 'units',
          alias: 'Units Sold',
          encoding: 'secondaryYAxis',
          aggregate: {func: 'sum'},
        },
      ],
      theme: 'light',
      locale: 'en-US',
      version: 0,
    }),
  },
  {
    id: 'line-trend',
    label: 'Trend Line',
    buildDsl: (connectorId) => ({
      connectorId,
      chartType: 'line',
      dimensions: [
        {
          id: 'd_quarter',
          field: 'order_quarter',
          alias: 'Quarter',
          encoding: 'xAxis',
        },
        {id: 'd_region', field: 'region', alias: 'Region', encoding: 'color'},
      ],
      measures: [
        {
          id: 'm_profit',
          field: 'profit',
          alias: 'Profit ($)',
          encoding: 'yAxis',
          aggregate: {func: 'sum'},
        },
      ],
      theme: 'light',
      locale: 'en-US',
      version: 0,
    }),
  },
  {
    id: 'heatmap',
    label: 'Heatmap',
    buildDsl: (connectorId) => ({
      connectorId,
      chartType: 'heatmap',
      dimensions: [
        {
          id: 'd_quarter',
          field: 'order_quarter',
          alias: 'Quarter',
          encoding: 'xAxis',
        },
        {
          id: 'd_category',
          field: 'category',
          alias: 'Category',
          encoding: 'yAxis',
        },
      ],
      measures: [
        {
          id: 'm_revenue',
          field: 'revenue',
          alias: 'Revenue ($)',
          encoding: 'color',
          aggregate: {func: 'sum'},
        },
      ],
      theme: 'light',
      locale: 'en-US',
      version: 0,
    }),
  },
  {
    id: 'scatter',
    label: 'Scatter',
    buildDsl: (connectorId) => ({
      connectorId,
      chartType: 'scatter',
      dimensions: [
        {id: 'd_region', field: 'region', alias: 'Region', encoding: 'color'},
        {
          id: 'd_category',
          field: 'category',
          alias: 'Category',
          encoding: 'detail',
        },
      ],
      measures: [
        {
          id: 'm_revenue',
          field: 'revenue',
          alias: 'Revenue ($)',
          encoding: 'xAxis',
          aggregate: {func: 'sum'},
        },
        {
          id: 'm_profit',
          field: 'profit',
          alias: 'Profit ($)',
          encoding: 'yAxis',
          aggregate: {func: 'sum'},
        },
        {
          id: 'm_units',
          field: 'units',
          alias: 'Units',
          encoding: 'size',
          aggregate: {func: 'sum'},
        },
      ],
      theme: 'light',
      locale: 'en-US',
      version: 0,
    }),
  },
  {
    id: 'donut',
    label: 'Donut',
    buildDsl: (connectorId) => ({
      connectorId,
      chartType: 'donut',
      dimensions: [
        {
          id: 'd_category',
          field: 'category',
          alias: 'Category',
          encoding: 'color',
        },
      ],
      measures: [
        {
          id: 'm_revenue',
          field: 'revenue',
          alias: 'Revenue ($)',
          encoding: 'angle',
          aggregate: {func: 'sum'},
        },
      ],
      theme: 'light',
      locale: 'en-US',
      version: 0,
    }),
  },
  {
    id: 'radar',
    label: 'Radar',
    buildDsl: (connectorId) => ({
      connectorId,
      chartType: 'radar',
      dimensions: [
        {
          id: 'd_category',
          field: 'category',
          alias: 'Category',
          encoding: 'angle',
        },
        {id: 'd_region', field: 'region', alias: 'Region', encoding: 'color'},
      ],
      measures: [
        {
          id: 'm_profit',
          field: 'profit',
          alias: 'Avg Profit',
          encoding: 'radius',
          aggregate: {func: 'avg'},
        },
      ],
      theme: 'light',
      locale: 'en-US',
      version: 0,
    }),
  },
];

const VbiWorkspace: FC = () => {
  const db = useDuckDb();
  const loadTableSchemas = useRoomStore((state) => state.db.loadTableSchemas);
  const [tableReady, setTableReady] = useState(false);
  const [compiledSql, setCompiledSql] = useState<string>('');
  const [activePresetId, setActivePresetId] =
    useState<string>('stacked-column');
  const [showCrdtMirror, setShowCrdtMirror] = useState(false);
  const [syncCount, setSyncCount] = useState(0);

  const vbi = useMemo(() => createVBI(), []);
  const [builder, setBuilder] = useState<VBIChartBuilder | null>(null);
  const [mirrorBuilder, setMirrorBuilder] = useState<VBIChartBuilder | null>(
    null,
  );

  useEffect(() => {
    let disposed = false;
    let disposeConnector: (() => void) | undefined;
    let primaryBuilder: VBIChartBuilder | undefined;
    let mirrorChartBuilder: VBIChartBuilder | undefined;
    let onDocUpdate: ((update: Uint8Array) => void) | undefined;

    const init = async () => {
      await db.initialize();
      await db.loadObjects(SAMPLE_SALES_DATA, 'sales_analytics', {
        replace: true,
      });
      await loadTableSchemas();

      if (disposed) return;

      const handle = registerDuckDbVbiConnector(vbi, {
        connectorId: 'duckdb:sales_analytics',
        duckDb: db,
        tableName: 'sales_analytics',
        onSqlCompiled: (sql) => setCompiledSql(sql),
      });
      disposeConnector = handle.dispose;

      const initialDsl = DEMO_PRESETS[0]!.buildDsl(handle.connectorId);
      const primary = vbi.chart.create(initialDsl);
      const mirror = createVbiChartFromUpdate(
        primary.encodeStateAsUpdate(),
        undefined,
        'crdt-init',
      );
      primaryBuilder = primary;
      mirrorChartBuilder = mirror;

      onDocUpdate = (update: Uint8Array) => {
        mirror.applyUpdate(update, 'crdt-sync');
        setSyncCount((count) => count + 1);
      };
      primary.doc.on('update', onDocUpdate);

      setBuilder(primary);
      setMirrorBuilder(mirror);
      setTableReady(true);
    };

    void init();

    return () => {
      disposed = true;
      if (primaryBuilder && onDocUpdate) {
        primaryBuilder.doc.off('update', onDocUpdate);
      }
      primaryBuilder?.undoManager.destroy();
      primaryBuilder?.doc.destroy();
      mirrorChartBuilder?.undoManager.destroy();
      mirrorChartBuilder?.doc.destroy();
      disposeConnector?.();
    };
  }, [db, loadTableSchemas, vbi]);

  const applyPreset = (preset: DemoPreset) => {
    if (!builder) return;
    setActivePresetId(preset.id);
    builder.replaceDSL(preset.buildDsl('duckdb:sales_analytics'));
  };

  if (!tableReady || !builder) {
    return (
      <div className="flex h-full w-full items-center justify-center gap-2 text-sm">
        <Spinner className="h-5 w-5" />
        <span>Initializing DuckDB-WASM &amp; Headless VBI…</span>
      </div>
    );
  }

  return (
    <div className="bg-background text-foreground flex h-screen w-screen flex-col overflow-hidden">
      {/* Top Bar */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <Sparkles className="text-primary h-4 w-4" />
          <h1 className="text-sm font-semibold">
            @sqlrooms/vbi — Headless VBI + DuckDB-WASM
          </h1>
          <Badge variant="secondary" className="text-[11px]">
            {SAMPLE_SALES_DATA.length} rows in DuckDB-WASM
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {DEMO_PRESETS.map((preset) => (
            <Button
              key={preset.id}
              type="button"
              size="sm"
              variant={activePresetId === preset.id ? 'default' : 'outline'}
              className="h-7 px-2.5 text-xs"
              data-testid={`preset-${preset.id}`}
              onClick={() => applyPreset(preset)}
            >
              {preset.label}
            </Button>
          ))}

          <Button
            type="button"
            size="sm"
            variant={showCrdtMirror ? 'default' : 'outline'}
            className="h-7 gap-1 px-2.5 text-xs"
            data-testid="crdt-mirror-toggle"
            onClick={() => setShowCrdtMirror((prev) => !prev)}
          >
            <GitCompareArrows className="h-3.5 w-3.5" />
            <span>Yjs Peer Sync ({syncCount})</span>
          </Button>

          <ThemeSwitch />
        </div>
      </header>

      {/* Main Content */}
      <main className="flex min-h-0 flex-1 gap-3 p-3">
        <div className="min-h-0 flex-1">
          <VbiChartBuilder
            builder={builder}
            compiledSql={compiledSql}
            title="Sales Analytics (DuckDB-WASM)"
            minHeight={540}
          />
        </div>

        {showCrdtMirror && mirrorBuilder && (
          <aside
            data-testid="crdt-mirror-panel"
            className="bg-card flex w-[420px] shrink-0 flex-col overflow-hidden rounded-lg border"
          >
            <div className="flex items-center justify-between border-b px-3 py-2">
              <span className="text-xs font-semibold">
                Yjs CRDT Peer Mirror (Live applyUpdate)
              </span>
              <Badge variant="outline" className="text-[10px]">
                {syncCount} updates
              </Badge>
            </div>
            <div className="min-h-0 flex-1 p-3">
              <VbiChart builder={mirrorBuilder} minHeight={360} />
            </div>
          </aside>
        )}
      </main>
    </div>
  );
};

export const Room: FC = () => (
  <ThemeProvider defaultTheme="light" storageKey="sqlrooms-vbi-example-theme">
    <RoomShell className="h-screen w-screen" roomStore={roomStore}>
      <VbiWorkspace />
    </RoomShell>
  </ThemeProvider>
);
