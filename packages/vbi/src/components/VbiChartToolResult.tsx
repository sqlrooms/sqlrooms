import type {DuckDbConnector} from '@sqlrooms/duckdb-core';
import {Badge, Button, cn} from '@sqlrooms/ui';
import type {VBIChartBuilder} from '@visactor/vbi';
import type {
  ChartEditorLocale,
  ChartEditorMode,
  HostThemeToken,
} from '@visactor/vbi-component';
import {Check, Code2, SlidersHorizontal} from 'lucide-react';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {DuckDbTableTarget} from '../connectors/duckDbVbiConnector';
import {useDuckDbVbiConnector} from '../hooks/useDuckDbVbiConnector';
import {useVbiChart} from '../hooks/useVbiChart';
import type {
  VbiChartToolOutput,
  VbiChartToolParameters,
} from '../tools/vbiChartTool';
import {formatChartTypeLabel} from './chartUiUtils';
import {VbiChart} from './VbiChart';
import {VbiChartBuilder} from './VbiChartBuilder';

export type VbiChartToolResultState =
  | 'input-streaming'
  | 'input-available'
  | 'output-available'
  | 'output-error'
  | 'approval-requested'
  | 'approval-responded'
  | 'output-denied';

/**
 * Props for `VbiChartToolResult`.
 *
 * Structurally compatible with `@sqlrooms/ai-core`'s
 * `ToolRendererProps<VbiChartToolOutput, VbiChartToolParameters>` so it can be
 * registered directly in `createAiSlice({ toolRenderers })` alongside
 * `createVbiChartTool`, mirroring `@sqlrooms/vega`'s `VegaChartToolResult`.
 */
export type VbiChartToolResultProps = {
  output: VbiChartToolOutput | undefined;
  input?: VbiChartToolParameters;
  toolCallId?: string;
  state?: VbiChartToolResultState;
  errorText?: string;
  approvalId?: string;
  /** Optional class name for the outer wrapper. */
  className?: string;
  /**
   * Optional DuckDB table fallback when the tool output omits both `tableName`
   * and `sqlQuery`.
   */
  defaultTableName?: DuckDbTableTarget;
  /**
   * Optional explicit DuckDB connector override.
   * Defaults to the active SQLRooms room store connector (`useDuckDb()`).
   */
  duckDb?: DuckDbConnector;
  /** Whether users can toggle into the interactive visual explorer. Defaults to `true`. */
  editable?: boolean;
  /** Initial display mode (`'view'` compact chart or `'edit'` full explorer). Defaults to `'view'`. */
  defaultMode?: ChartEditorMode;
  /** Explicit light/dark theme override. Defaults to syncing with `@sqlrooms/ui`'s `useTheme()`. */
  theme?: 'light' | 'dark';
  /** Optional host design token overrides forwarded to `VbiChartBuilder` in edit mode. */
  themeToken?: HostThemeToken;
  /** UI and chart locale passed to `VbiChartBuilder` in edit mode. Defaults to `'en-US'`. */
  locale?: ChartEditorLocale;
  /** Minimum height in pixels for compact view mode. Defaults to `360`. */
  minHeight?: number;
  /**
   * When `true`, enforces read-only SQL validation via DuckDB's
   * `json_serialize_sql` + `isReadOnlySqlSelect`.
   */
  enforceReadOnlySql?: boolean;
};

function inferTableNameFromConnectorId(
  connectorId: string | undefined,
): string | undefined {
  if (!connectorId || !connectorId.startsWith('duckdb:')) {
    return undefined;
  }
  const suffix = connectorId.slice('duckdb:'.length).trim();
  if (!suffix || suffix === 'sql') {
    return undefined;
  }
  return suffix;
}

/**
 * Renders the output of `createVbiChartTool` inside SQLRooms AI chat turns.
 *
 * Binds directly to the active SQLRooms room store's DuckDB connector via
 * `useDuckDbVbiConnector`, renders a fast Canvas `<VbiChart />` preview by
 * default, and lets users toggle into the interactive `<VbiChartBuilder />`
 * visual explorer to refine filters, encodings, or chart types in place.
 */
export function VbiChartToolResult({
  output,
  input,
  className,
  defaultTableName,
  duckDb,
  editable = true,
  defaultMode = 'view',
  theme,
  themeToken,
  locale = 'en-US',
  minHeight = 360,
  enforceReadOnlySql,
}: VbiChartToolResultProps): ReactNode {
  const instanceId = useId();
  const dsl = output?.success ? output.dsl : null;
  const sqlQuery = output?.sqlQuery;
  const resolvedTableName: DuckDbTableTarget | undefined = sqlQuery
    ? undefined
    : (output?.tableName ??
      defaultTableName ??
      inferTableNameFromConnectorId(dsl?.connectorId));

  const hasSource = Boolean(dsl && (sqlQuery || resolvedTableName));
  const scopedConnectorId = hasSource
    ? `${dsl?.connectorId || (sqlQuery ? 'duckdb:sql' : 'duckdb:tool')}:result:${instanceId}`
    : undefined;

  const {vbi, connectorId, handle, compiledSql} = useDuckDbVbiConnector({
    connectorId: scopedConnectorId,
    duckDb,
    ...(sqlQuery ? {sqlQuery} : {tableName: resolvedTableName}),
    enabled: hasSource,
    enforceReadOnlySql,
  });

  const dslKey = useMemo(() => (dsl ? JSON.stringify(dsl) : ''), [dsl]);
  const dslRef = useRef(dsl);
  useEffect(() => {
    dslRef.current = dsl;
  }, [dsl]);

  const [builder, setBuilder] = useState<VBIChartBuilder | null>(null);
  const [mode, setMode] = useState<ChartEditorMode>(defaultMode);
  const [sqlDrawerOpen, setSqlDrawerOpen] = useState(false);

  useEffect(() => {
    const currentDsl = dslRef.current;
    if (!dslKey || !currentDsl || !connectorId) {
      return;
    }

    const nextBuilder = vbi.chart.create({
      ...currentDsl,
      connectorId,
    });
    setBuilder(nextBuilder);

    return () => {
      nextBuilder.undoManager.destroy();
      nextBuilder.doc.destroy();
      setBuilder(null);
    };
  }, [vbi, connectorId, dslKey]);

  const {dsl: liveDsl, schema: liveSchema} = useVbiChart({
    builder,
    autoExecute: false,
  });

  const effectiveSql = useMemo(() => {
    if (builder?.isEmpty()) {
      return '';
    }
    if (builder && handle && liveDsl) {
      try {
        return handle.compileSql(
          builder.buildVQuery(),
          liveSchema.length > 0 ? liveSchema : undefined,
          {silent: true},
        );
      } catch {
        // Fall through to latest executed or tool-compiled SQL
      }
    }
    return compiledSql || output?.compiledSql || '';
  }, [builder, handle, liveDsl, liveSchema, compiledSql, output?.compiledSql]);

  if (!dsl || !hasSource) {
    return null;
  }

  const activeChartType = liveDsl?.chartType ?? dsl.chartType;
  const chartLabel = formatChartTypeLabel(activeChartType);
  const isEditing = editable && mode === 'edit';

  return (
    <div
      data-testid="vbi-tool-result"
      className={cn('flex max-w-full flex-col gap-2', className)}
    >
      {input?.reasoning && (
        <p className="text-tiny text-muted-foreground">{input.reasoning}</p>
      )}

      {isEditing && builder ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-end">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2 text-xs"
              data-testid="vbi-tool-done-button"
              onClick={() => setMode('view')}
            >
              <Check className="h-3.5 w-3.5" />
              <span>Done</span>
            </Button>
          </div>
          <VbiChartBuilder
            builder={builder}
            compiledSql={effectiveSql}
            title={chartLabel}
            theme={theme}
            themeToken={themeToken}
            locale={locale}
            minHeight={Math.max(minHeight, 520)}
          />
        </div>
      ) : (
        <div className="bg-card text-card-foreground flex flex-col overflow-hidden rounded-lg border">
          <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5">
            <Badge
              variant="secondary"
              data-testid="vbi-tool-chart-type"
              className="h-5 px-1.5 text-[10px]"
            >
              {chartLabel}
            </Badge>

            <div className="flex items-center gap-1">
              {effectiveSql && (
                <Button
                  type="button"
                  size="sm"
                  variant={sqlDrawerOpen ? 'default' : 'outline'}
                  className="h-7 gap-1 px-2 text-xs"
                  data-testid="vbi-tool-sql-toggle"
                  onClick={() => setSqlDrawerOpen((prev) => !prev)}
                >
                  <Code2 className="h-3.5 w-3.5" />
                  <span>SQL</span>
                </Button>
              )}

              {editable && builder && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 px-2 text-xs"
                  data-testid="vbi-tool-edit-button"
                  onClick={() => setMode('edit')}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>Edit</span>
                </Button>
              )}
            </div>
          </div>

          <VbiChart
            builder={builder}
            theme={theme}
            minHeight={minHeight}
            className="rounded-none"
          />

          {effectiveSql && sqlDrawerOpen && (
            <div
              data-testid="vbi-tool-sql-panel"
              className="bg-muted/20 flex flex-col gap-1.5 border-t p-3 text-xs"
            >
              <div className="text-muted-foreground font-semibold">
                SQL Query
              </div>
              <pre className="bg-background overflow-x-auto rounded border p-2 font-mono text-[11px] whitespace-pre-wrap">
                {effectiveSql}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
