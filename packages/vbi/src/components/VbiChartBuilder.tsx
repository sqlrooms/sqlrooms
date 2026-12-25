import {Badge, Button, cn, Spinner, useTheme} from '@sqlrooms/ui';
import type {VBIChartBuilder} from '@visactor/vbi';
import type {
  ChartEditorLocale,
  ChartEditorMode,
  HostThemeToken,
} from '@visactor/vbi-component';
import {Code2, Redo2, Undo2} from 'lucide-react';
import {
  lazy,
  Suspense,
  useMemo,
  useState,
  useSyncExternalStore,
  type FC,
} from 'react';
import {useVbiChart} from '../hooks/useVbiChart';

const LazyVbiChartEditor = lazy(async () => {
  const mod = await import('@visactor/vbi-component/chart-editor');
  return {default: mod.ChartEditor};
});

/**
 * Default light-mode `HostThemeToken` aligning `@visactor/vbi-component`
 * with SQLRooms's `@sqlrooms/ui` design tokens.
 */
export const SQLROOMS_VBI_LIGHT_THEME_TOKEN: HostThemeToken = {
  colorPrimary: '#2563eb',
  colorBgContainer: 'hsl(0 0% 100%)',
  colorBgLayout: 'hsl(240 4.8% 95.9%)',
  colorBgElevated: 'hsl(0 0% 100%)',
  colorText: 'hsl(240 10% 3.9%)',
  colorTextSecondary: 'hsl(240 3.8% 46.1%)',
  colorBorder: 'hsl(240 5.9% 90%)',
  colorBorderSecondary: 'hsl(240 5.9% 90%)',
  borderRadius: 8,
};

/**
 * Default dark-mode `HostThemeToken` aligning `@visactor/vbi-component`
 * with SQLRooms's `@sqlrooms/ui` dark design tokens.
 */
export const SQLROOMS_VBI_DARK_THEME_TOKEN: HostThemeToken = {
  colorPrimary: '#3b82f6',
  colorBgContainer: 'hsl(240 10% 3.9%)',
  colorBgLayout: 'hsl(240 5.9% 10%)',
  colorBgElevated: 'hsl(240 5.9% 10%)',
  colorText: 'hsl(0 0% 98%)',
  colorTextSecondary: 'hsl(240 5% 64.9%)',
  colorBorder: 'hsl(240 3.7% 15.9%)',
  colorBorderSecondary: 'hsl(240 3.7% 15.9%)',
  borderRadius: 8,
};

const CHART_TYPE_LABELS: Record<string, string> = {
  table: 'Table',
  pivotTable: 'Pivot Table',
  column: 'Column',
  columnParallel: 'Grouped Column',
  columnPercent: '100% Column',
  bar: 'Bar',
  barParallel: 'Grouped Bar',
  barPercent: '100% Bar',
  line: 'Line',
  area: 'Area',
  areaPercent: '100% Area',
  dualAxis: 'Dual Axis',
  pie: 'Pie',
  donut: 'Donut',
  rose: 'Rose',
  roseParallel: 'Grouped Rose',
  scatter: 'Scatter',
  bubble: 'Bubble',
  heatmap: 'Heatmap',
  radar: 'Radar',
  funnel: 'Funnel',
  treemap: 'Treemap',
  sunburst: 'Sunburst',
  circlePacking: 'Circle Packing',
  sankey: 'Sankey',
  waterfall: 'Waterfall',
  boxPlot: 'Box Plot',
  histogram: 'Histogram',
  raceColumn: 'Race Column',
  raceBar: 'Race Bar',
  raceScatter: 'Race Scatter',
  raceLine: 'Race Line',
  racePie: 'Race Pie',
  raceDonut: 'Race Donut',
  wordcloud: 'Word Cloud',
  liquid: 'Liquid',
  linearProgress: 'Progress Bar',
  circularProgress: 'Circular Progress',
  gauge: 'Gauge',
};

function formatChartTypeLabel(chartType: string): string {
  const mapped = CHART_TYPE_LABELS[chartType];
  if (mapped) {
    return mapped;
  }
  return chartType
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, (ch) => ch.toUpperCase());
}

function subscribeSystemDarkMode(onChange: () => void): () => void {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return () => undefined;
  }
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  mq.addEventListener('change', onChange);
  return () => {
    mq.removeEventListener('change', onChange);
  };
}

function getSystemDarkModeSnapshot(): boolean {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export interface VbiChartBuilderProps {
  /** Headless `VBIChartBuilder` instance owning the chart state and UndoManager. */
  builder: VBIChartBuilder;
  /** Controlled mode (`'edit'` visual workbench or `'view'` clean preview). */
  mode?: ChartEditorMode;
  /** Initial uncontrolled mode. Defaults to `'edit'`. */
  defaultMode?: ChartEditorMode;
  /** Callback invoked when switching between `'view'` and `'edit'` modes. */
  onModeChange?: (mode: ChartEditorMode) => void;
  /** Explicit light/dark theme override. Defaults to syncing with `@sqlrooms/ui`'s `useTheme()`. */
  theme?: 'light' | 'dark';
  /** Optional host design token overrides merged over the SQLRooms default theme tokens. */
  themeToken?: HostThemeToken;
  /** UI and chart locale passed to `@visactor/vbi-component`. Defaults to `'en-US'`. */
  locale?: ChartEditorLocale;
  /** Whether to hide the inner toolbar locale selector. Defaults to `false`. */
  hideLocale?: boolean;
  /** Optional compiled read-only DuckDB SQL displayed in the collapsible SQL drawer. */
  compiledSql?: string;
  /** Optional title displayed in the SQLRooms header bar. Defaults to `'Visual Explorer'`. */
  title?: string;
  /** Optional class name for the root container. */
  className?: string;
  /** Minimum height of the workbench container in pixels. Defaults to `540`. */
  minHeight?: number;
  /** Whether to render the top SQLRooms header bar with Undo/Redo and SQL drawer toggle. Defaults to `true`. */
  showHeader?: boolean;
  /** Whether to show the read-only SQL drawer toggle when `compiledSql` is available. Defaults to `true`. */
  showInspector?: boolean;
}

/**
 * Full-featured interactive chart & pivot explorer for SQLRooms,
 * powered by lazily-loaded `@visactor/vbi-component` (`<ChartEditor />`) and
 * synced with `@sqlrooms/ui` themes.
 */
export const VbiChartBuilder: FC<VbiChartBuilderProps> = ({
  builder,
  mode,
  defaultMode = 'edit',
  onModeChange,
  theme: explicitTheme,
  themeToken,
  locale = 'en-US',
  hideLocale = false,
  compiledSql,
  title = 'Visual Explorer',
  className,
  minHeight = 540,
  showHeader = true,
  showInspector = true,
}) => {
  const {theme: sqlRoomsTheme} = useTheme();
  const resolvedSystemDark = useSyncExternalStore(
    subscribeSystemDarkMode,
    getSystemDarkModeSnapshot,
    () => false,
  );

  const effectiveTheme: 'light' | 'dark' =
    explicitTheme ??
    (sqlRoomsTheme === 'dark' ||
    (sqlRoomsTheme === 'system' && resolvedSystemDark)
      ? 'dark'
      : 'light');

  // Observe builder state & UndoManager without running duplicate buildVSeed queries
  // (ChartEditor executes queries via its own LRU-cached useVisualQuery hook).
  const {dsl, canUndo, canRedo, undo, redo} = useVbiChart({
    builder,
    autoExecute: false,
  });

  const [sqlDrawerOpen, setSqlDrawerOpen] = useState(false);

  const mergedThemeToken = useMemo<HostThemeToken>(() => {
    const base =
      effectiveTheme === 'dark'
        ? SQLROOMS_VBI_DARK_THEME_TOKEN
        : SQLROOMS_VBI_LIGHT_THEME_TOKEN;
    return themeToken ? {...base, ...themeToken} : base;
  }, [effectiveTheme, themeToken]);

  const canShowSql = Boolean(showInspector && compiledSql);

  return (
    <div
      data-testid="vbi-chart-builder"
      data-vbi-theme={effectiveTheme}
      className={cn(
        'bg-card text-card-foreground flex h-full w-full flex-col overflow-hidden rounded-lg border',
        className,
      )}
      style={{minHeight}}
    >
      {showHeader && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold">{title}</span>
            {dsl?.chartType && (
              <Badge
                variant="secondary"
                data-testid="vbi-active-chart-type"
                className="h-5 px-1.5 text-[10px]"
              >
                {formatChartTypeLabel(dsl.chartType)}
              </Badge>
            )}
          </div>

          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2 text-xs"
              aria-label="Undo"
              data-testid="vbi-undo-button"
              disabled={!canUndo}
              onClick={undo}
            >
              <Undo2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Undo</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2 text-xs"
              aria-label="Redo"
              data-testid="vbi-redo-button"
              disabled={!canRedo}
              onClick={redo}
            >
              <Redo2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Redo</span>
            </Button>
            {canShowSql && (
              <Button
                type="button"
                size="sm"
                variant={sqlDrawerOpen ? 'default' : 'outline'}
                className="h-7 gap-1 px-2 text-xs"
                data-testid="vbi-sql-toggle"
                onClick={() => setSqlDrawerOpen((prev) => !prev)}
              >
                <Code2 className="h-3.5 w-3.5" />
                <span>SQL</span>
              </Button>
            )}
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="min-h-0 min-w-0 flex-1">
          <Suspense
            fallback={
              <div
                data-testid="vbi-editor-loading"
                className="text-muted-foreground flex h-full w-full items-center justify-center gap-2 text-sm"
              >
                <Spinner className="h-4 w-4" />
                <span>Loading Visual Explorer…</span>
              </div>
            }
          >
            <LazyVbiChartEditor
              builder={builder}
              border={false}
              mode={mode}
              defaultMode={defaultMode}
              onModeChange={onModeChange}
              theme={effectiveTheme}
              themeToken={mergedThemeToken}
              locale={locale}
              hideTheme
              hideLocale={hideLocale}
              className="h-full w-full"
            />
          </Suspense>
        </div>

        {showHeader && canShowSql && sqlDrawerOpen && (
          <div
            data-testid="vbi-sql-panel"
            className="bg-muted/20 flex w-full shrink-0 flex-col gap-2 overflow-auto border-t p-3 text-xs lg:w-96 lg:border-t-0 lg:border-l"
          >
            <div className="text-muted-foreground font-semibold">SQL Query</div>
            <pre className="bg-background overflow-x-auto rounded border p-2 font-mono text-[11px] whitespace-pre-wrap">
              {compiledSql}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
};
