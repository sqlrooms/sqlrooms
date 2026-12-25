import type {DuckDbConnector} from '@sqlrooms/duckdb-core';
import {createVBI, type VBIChartDSL} from '@visactor/vbi';
import {tool} from 'ai';
import {z} from 'zod';
import {
  createDuckDbVbiConnector,
  type DuckDbTableTarget,
} from '../connectors/duckDbVbiConnector';
import {
  VBI_CHART_TYPES,
  VbiChartSpecSchema,
  validateVbiChartDsl,
} from '../schema/vbiChartSchema';

/**
 * Zod v4 input schema for the AI VBI chart tool.
 */
export const VbiChartToolParameters = z.object({
  dsl: VbiChartSpecSchema.describe(
    'Strict, schema-validated Headless VBI chart or pivot table specification.',
  ),
  tableName: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Optional DuckDB table name to query when not using a custom sqlQuery.',
    ),
  sqlQuery: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Optional read-only DuckDB SELECT query used as the virtual source table.',
    ),
  reasoning: z
    .string()
    .describe('Brief explanation of why this chart type and encodings fit.'),
});

export type VbiChartToolParameters = z.infer<typeof VbiChartToolParameters>;

export type VbiChartToolOutput = {
  success: boolean;
  details: string;
  dsl: VBIChartDSL | null;
  compiledSql?: string;
  tableName?: string;
  sqlQuery?: string;
  error?: string;
};

/**
 * Default tool description guiding AI agents to produce valid `VBIChartDSL`.
 */
export const DEFAULT_VBI_CHART_DESCRIPTION = `Create a deterministic, schema-validated Headless VBI visualization (36+ Canvas charts, ListTable, or Canvas PivotTable) backed by DuckDB.

Supported chart types include: ${VBI_CHART_TYPES.join(', ')}.

Guidelines:
- Always provide a valid \`chartType\`, \`dimensions\`, and \`measures\` matching the table schema.
- For multi-dimensional cross-tabulations, prefer \`chartType: "pivotTable"\` with \`row\` / \`column\` dimension encodings — VBI compiles to standard read-only \`SELECT ... GROUP BY\` SQL without requiring DuckDB's dynamic \`PIVOT\` syntax.
- For column/line/area charts, encode dimensions on \`xAxis\` (and optionally \`color\`) and measures on \`yAxis\`.
- For bar charts, encode dimensions on \`yAxis\` and measures on \`xAxis\`.
- For pie/donut charts, encode dimensions on \`color\` and measures on \`angle\`.
- For scatter plots, encode two measures on \`xAxis\` and \`yAxis\`.`;

export interface VbiChartToolOptions {
  /** Custom tool description shown to the LLM. */
  description?: string;
  /** Default DuckDB table used when the tool call omits `tableName` and `sqlQuery`. */
  defaultTableName?: DuckDbTableTarget;
  /**
   * Optional DuckDB connector resolver. When supplied, the tool compiles the
   * VBI DSL via `@visactor/vquery`'s DuckDB dialect and validates execution
   * with `LIMIT 1` so the LLM can self-correct invalid columns or SQL errors.
   */
  getDuckDbConnector?: () => DuckDbConnector | Promise<DuckDbConnector>;
  /**
   * When `true`, validates LLM-supplied `sqlQuery` and compiled DuckDB queries
   * against DuckDB's `json_serialize_sql` + SQLRooms's `isReadOnlySqlSelect`.
   */
  enforceReadOnlySql?: boolean;
  /**
   * Optional custom DSL validator run after Zod validation.
   */
  validateDsl?: (
    dsl: VBIChartDSL,
    abortSignal?: AbortSignal,
  ) => Promise<{valid: true} | {valid: false; error: string}>;
}

/**
 * Creates an AI SDK tool that validates and compiles Headless VBI chart and
 * pivot table specifications using strict Zod v4 schemas.
 *
 * Directly addresses schema validation for LLM-generated visualizations by
 * rejecting malformed DSLs and missing required channels with actionable error
 * feedback before rendering.
 */
export function createVbiChartTool({
  description = DEFAULT_VBI_CHART_DESCRIPTION,
  defaultTableName,
  getDuckDbConnector,
  enforceReadOnlySql,
  validateDsl,
}: VbiChartToolOptions = {}) {
  return tool({
    description,
    inputSchema: VbiChartToolParameters,
    execute: async (params, options): Promise<VbiChartToolOutput> => {
      const abortSignal = options?.abortSignal;
      if (abortSignal?.aborted) {
        return {
          success: false,
          details: 'VBI chart creation was aborted.',
          dsl: null,
          error: 'Aborted',
        };
      }

      const validation = validateVbiChartDsl(params.dsl);
      if (!validation.valid) {
        return {
          success: false,
          details: `Invalid VBI chart DSL:\n- ${validation.errors.join('\n- ')}\nPlease fix these issues and call the tool again.`,
          dsl: null,
          error: validation.errors.join('; '),
        };
      }

      const validatedDsl = validation.dsl;

      if (validateDsl) {
        const customCheck = await validateDsl(validatedDsl, abortSignal);
        if (!customCheck.valid) {
          return {
            success: false,
            details: `VBI DSL validation failed: ${customCheck.error}. Please fix the DSL and call this tool again.`,
            dsl: null,
            error: customCheck.error,
          };
        }
      }

      let compiledSql: string | undefined;
      let matchedZeroRows = false;
      if (getDuckDbConnector) {
        const targetTable = params.tableName ?? defaultTableName;
        const targetSql = params.sqlQuery;
        if (targetTable || targetSql) {
          try {
            const duckDb = await getDuckDbConnector();
            const connectorHandle = createDuckDbVbiConnector({
              connectorId: validatedDsl.connectorId,
              duckDb,
              ...(enforceReadOnlySql !== undefined ? {enforceReadOnlySql} : {}),
              ...(targetSql ? {sql: targetSql} : {tableName: targetTable}),
            });
            const vbi = createVBI();
            const builder = vbi.chart.create(validatedDsl);
            let vqueryDsl: ReturnType<typeof builder.buildVQuery>;
            try {
              vqueryDsl = builder.buildVQuery();
            } finally {
              builder.undoManager.destroy();
              builder.doc.destroy();
            }
            const schema = await connectorHandle.connector.discoverSchema();
            compiledSql = connectorHandle.compileSql(vqueryDsl, schema);

            const checkResult = await duckDb.query(
              `SELECT 1 FROM (${compiledSql}) AS __vbi_validate LIMIT 1`,
              {signal: abortSignal},
            );
            matchedZeroRows = checkResult.numRows === 0;
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error);
            return {
              success: false,
              details: `DuckDB query validation failed: ${message}. Please verify field names and aggregations and try again.`,
              dsl: null,
              compiledSql,
              tableName: params.tableName,
              sqlQuery: params.sqlQuery,
              error: message,
            };
          }
        }
      }

      return {
        success: true,
        details: matchedZeroRows
          ? `Created VBI ${validatedDsl.chartType} specification successfully (note: query currently matches 0 rows).`
          : `Created VBI ${validatedDsl.chartType} specification successfully.`,
        dsl: validatedDsl,
        compiledSql,
        tableName: params.tableName,
        sqlQuery: params.sqlQuery,
      };
    },
    toModelOutput: ({output}) => ({
      type: 'text',
      value: JSON.stringify({
        success: output.success,
        details: output.details,
        ...(output.compiledSql ? {compiledSql: output.compiledSql} : {}),
        ...(output.error ? {error: output.error} : {}),
      }),
    }),
  });
}
