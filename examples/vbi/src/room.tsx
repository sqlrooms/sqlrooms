import {useDuckDb} from '@sqlrooms/duckdb';
import {
  createRoomShellSlice,
  createRoomStore,
  RoomShell,
  type RoomShellSliceState,
} from '@sqlrooms/room-shell';
import {Badge, Button, Spinner, ThemeProvider, ThemeSwitch} from '@sqlrooms/ui';
import {
  useDuckDbVbiConnector,
  useVbiChart,
  VbiChartBuilder,
  type VBIChartBuilder,
  type VBIChartDSLInput,
} from '@sqlrooms/vbi';
import {BarChart3} from 'lucide-react';
import {useEffect, useMemo, useState, type FC} from 'react';
import {SAMPLE_SALES_DATA} from './sampleData';

export type RoomState = RoomShellSliceState;

const {roomStore, useRoomStore} = createRoomStore<RoomState>(
  (set, get, store) => ({
    ...createRoomShellSlice({
      config: {
        title: 'Sales Analytics Studio',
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
    label: 'Sales by Region',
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
    label: 'Regional Pivot',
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
    label: 'Revenue vs Units',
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
    label: 'Profit Trend',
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
    label: 'Category Heatmap',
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
    label: 'Revenue vs Profit',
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
    label: 'Category Breakdown',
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
    label: 'Regional Profile',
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

const AnalyticsWorkspace: FC = () => {
  const db = useDuckDb();
  const loadTableSchemas = useRoomStore((state) => state.db.loadTableSchemas);
  const [tableReady, setTableReady] = useState(false);
  const [initError, setInitError] = useState<Error | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [activePresetId, setActivePresetId] =
    useState<string>('stacked-column');
  const [builder, setBuilder] = useState<VBIChartBuilder | null>(null);

  useEffect(() => {
    let cancelled = false;
    const loadSampleTable = async () => {
      try {
        await db.initialize();
        await db.loadObjects(SAMPLE_SALES_DATA, 'sales_analytics', {
          replace: true,
        });
        await loadTableSchemas();
        if (!cancelled) {
          setInitError(null);
          setTableReady(true);
        }
      } catch (err) {
        if (!cancelled) {
          setInitError(err instanceof Error ? err : new Error(String(err)));
          setTableReady(false);
        }
      }
    };
    void loadSampleTable();
    return () => {
      cancelled = true;
    };
  }, [db, loadTableSchemas, retryCount]);

  // Store-native hook binding SQLRooms's DuckDB connector & cached table metadata
  const {vbi, connectorId, handle} = useDuckDbVbiConnector({
    connectorId: 'duckdb:sales_analytics',
    tableName: 'sales_analytics',
    enabled: tableReady,
  });

  useEffect(() => {
    if (!tableReady || !connectorId) {
      return;
    }

    const initialDsl = DEMO_PRESETS[0]!.buildDsl(connectorId);
    const nextBuilder = vbi.chart.create(initialDsl);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBuilder(nextBuilder);

    return () => {
      nextBuilder.undoManager.destroy();
      nextBuilder.doc.destroy();
      setBuilder(null);
    };
  }, [tableReady, connectorId, vbi]);

  // Observe active chart state without re-running queries so the SQL drawer
  // always reflects the displayed chart even on ChartEditor cache hits.
  const {dsl: activeDsl, schema: activeSchema} = useVbiChart({
    builder,
    autoExecute: false,
  });

  const activeSql = useMemo(() => {
    if (!builder || !handle || !activeDsl || builder.isEmpty()) {
      return '';
    }
    try {
      return handle.compileSql(
        builder.buildVQuery(),
        activeSchema.length > 0 ? activeSchema : undefined,
        {silent: true},
      );
    } catch {
      return '';
    }
  }, [builder, handle, activeDsl, activeSchema]);

  const applyPreset = (preset: DemoPreset) => {
    if (!builder || !connectorId) return;
    setActivePresetId(preset.id);
    builder.replaceDSL(preset.buildDsl(connectorId));
  };

  if (initError) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-destructive text-sm font-medium">
          Failed to initialize DuckDB workspace
        </p>
        <p className="text-muted-foreground max-w-md font-mono text-xs whitespace-pre-wrap">
          {initError.message}
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            setInitError(null);
            setRetryCount((count) => count + 1);
          }}
        >
          Retry
        </Button>
      </div>
    );
  }

  if (!tableReady || !builder) {
    return (
      <div className="flex h-full w-full items-center justify-center gap-2 text-sm">
        <Spinner className="h-5 w-5" />
        <span>Loading DuckDB workspace…</span>
      </div>
    );
  }

  return (
    <div className="bg-background text-foreground flex h-screen w-screen flex-col overflow-hidden">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <BarChart3 className="text-primary h-4 w-4" />
          <h1 className="text-sm font-semibold">Sales Analytics Studio</h1>
          <Badge variant="secondary" className="text-[11px]">
            sales_analytics · {SAMPLE_SALES_DATA.length} rows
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

          <ThemeSwitch />
        </div>
      </header>

      <main className="flex min-h-0 flex-1 p-3">
        <div className="min-h-0 flex-1">
          <VbiChartBuilder
            builder={builder}
            compiledSql={activeSql}
            title="Sales Analytics"
            minHeight={540}
          />
        </div>
      </main>
    </div>
  );
};

export const Room: FC = () => (
  <ThemeProvider defaultTheme="light" storageKey="sqlrooms-vbi-example-theme">
    <RoomShell className="h-screen w-screen" roomStore={roomStore}>
      <AnalyticsWorkspace />
    </RoomShell>
  </ThemeProvider>
);
