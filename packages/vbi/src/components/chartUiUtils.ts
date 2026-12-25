import {useTheme} from '@sqlrooms/ui';
import {useSyncExternalStore} from 'react';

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

/**
 * Formats an internal chart type identifier (e.g. `'pivotTable'`, `'dualAxis'`)
 * into a clean human-readable label for end-user UI badges.
 */
export function formatChartTypeLabel(chartType: string): string {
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

/**
 * Resolves the effective `'light' | 'dark'` theme from an explicit override or
 * SQLRooms's `@sqlrooms/ui` `useTheme()` (including `'system'` OS preference).
 */
export function useEffectiveVbiTheme(
  explicitTheme?: 'light' | 'dark',
): 'light' | 'dark' {
  const {theme: sqlRoomsTheme} = useTheme();
  const resolvedSystemDark = useSyncExternalStore(
    subscribeSystemDarkMode,
    getSystemDarkModeSnapshot,
    () => false,
  );

  return (
    explicitTheme ??
    (sqlRoomsTheme === 'dark' ||
    (sqlRoomsTheme === 'system' && resolvedSystemDark)
      ? 'dark'
      : 'light')
  );
}
