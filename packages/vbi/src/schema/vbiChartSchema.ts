import {
  getAvailableChartTypes,
  getMissingRequiredChannels,
  zVBIChartDSL,
  type ChartRequiredChannels,
  type VBIChartDSL,
  type VBIChartDSLInput,
} from '@visactor/vbi';
import {z} from 'zod';

/**
 * All VBI chart and table types supported by `@visactor/vbi` and `@visactor/vseed`.
 */
export const VBI_CHART_TYPES = getAvailableChartTypes() as [
  string,
  ...string[],
];

/**
 * Strict Zod v4 schema for valid VBI chart types.
 */
export const VbiChartTypeSchema = z.enum(VBI_CHART_TYPES);

export type VbiChartType = z.infer<typeof VbiChartTypeSchema>;

/**
 * Strict Zod v4 schema for a VBI dimension specification.
 */
export const VbiDimensionSpecSchema = z.object({
  id: z.string().min(1).optional(),
  field: z.string().min(1),
  alias: z.string().min(1).optional(),
  encoding: z
    .enum([
      'xAxis',
      'yAxis',
      'angle',
      'color',
      'detail',
      'tooltip',
      'label',
      'row',
      'column',
      'player',
      'hierarchy',
      'source',
      'target',
    ])
    .optional(),
  aggregate: z
    .object({
      func: z.enum([
        'toYear',
        'toQuarter',
        'toMonth',
        'toWeek',
        'toDay',
        'toHour',
        'toMinute',
        'toSecond',
      ]),
    })
    .optional(),
});

/**
 * Strict Zod v4 schema for a VBI measure specification.
 */
export const VbiMeasureSpecSchema = z.object({
  id: z.string().min(1).optional(),
  field: z.string().min(1),
  alias: z.string().min(1).optional(),
  encoding: z
    .enum([
      'primaryYAxis',
      'secondaryYAxis',
      'yAxis',
      'xAxis',
      'angle',
      'radius',
      'size',
      'color',
      'label',
      'tooltip',
      'column',
      'detail',
      'value',
      'q1',
      'q3',
      'min',
      'max',
      'median',
      'outliers',
      'x0',
      'x1',
    ])
    .optional(),
  aggregate: z
    .discriminatedUnion('func', [
      z.object({
        func: z.enum([
          'count',
          'countDistinct',
          'sum',
          'avg',
          'min',
          'max',
          'variance',
          'variancePop',
          'stddev',
          'median',
        ]),
      }),
      z.object({
        func: z.literal('quantile'),
        quantile: z.number().min(0).max(1).optional(),
      }),
    ])
    .default({func: 'sum'}),
});

/**
 * Strict, JSON-Schema-exportable Zod v4 schema for VBI chart specifications.
 *
 * Unlike `zVBIChartDSL` (which uses `z.custom<any>()` for `chartType`), this
 * schema strictly enumerates every supported VBI chart type and supports
 * `z.toJSONSchema()` for LLM structured outputs and code-editor validation.
 */
export const VbiChartSpecSchema = z.object({
  uuid: z.string().optional(),
  connectorId: z.string().min(1),
  chartType: VbiChartTypeSchema,
  dimensions: z.array(VbiDimensionSpecSchema),
  measures: z.array(VbiMeasureSpecSchema),
  theme: z.enum(['light', 'dark']).default('light'),
  locale: z.enum(['zh-CN', 'en-US']).default('en-US'),
  limit: z.number().int().min(1).optional(),
  version: z.number().int().min(0).default(0),
});

export type VbiChartSpec = z.infer<typeof VbiChartSpecSchema>;
export type VbiChartSpecInput = z.input<typeof VbiChartSpecSchema>;

export type VbiChartValidationResult =
  | {
      valid: true;
      dsl: VBIChartDSL;
    }
  | {
      valid: false;
      errors: string[];
      missingChannels?: ChartRequiredChannels;
    };

function normalizeChartSpecToDSLInput(spec: VbiChartSpec): VBIChartDSLInput {
  return {
    uuid: spec.uuid ?? '',
    connectorId: spec.connectorId,
    chartType: spec.chartType,
    dimensions: spec.dimensions.map((dimension, index) => ({
      id: dimension.id ?? `dim_${index}_${dimension.field}`,
      field: dimension.field,
      alias: dimension.alias ?? dimension.field,
      ...(dimension.encoding ? {encoding: dimension.encoding} : {}),
      ...(dimension.aggregate ? {aggregate: dimension.aggregate} : {}),
    })),
    measures: spec.measures.map((measure, index) => ({
      id: measure.id ?? `mea_${index}_${measure.field}`,
      field: measure.field,
      alias: measure.alias ?? measure.field,
      aggregate: measure.aggregate,
      ...(measure.encoding ? {encoding: measure.encoding} : {}),
    })),
    theme: spec.theme,
    locale: spec.locale,
    ...(spec.limit !== undefined ? {limit: spec.limit} : {}),
    version: spec.version,
  };
}

/**
 * Validates an arbitrary input against both the strict Zod v4 chart schema,
 * VBI's canonical `zVBIChartDSL`, and required encoding channels for the
 * selected `chartType`.
 */
export function validateVbiChartDsl(input: unknown): VbiChartValidationResult {
  const strictParsed = VbiChartSpecSchema.safeParse(input);
  if (!strictParsed.success) {
    return {
      valid: false,
      errors: strictParsed.error.issues.map((issue) => {
        const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
        return `${path}${issue.message}`;
      }),
    };
  }

  const normalizedInput = normalizeChartSpecToDSLInput(strictParsed.data);
  const vbiParsed = zVBIChartDSL.safeParse(normalizedInput);
  if (!vbiParsed.success) {
    return {
      valid: false,
      errors: vbiParsed.error.issues.map((issue) => {
        const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
        return `${path}${issue.message}`;
      }),
    };
  }

  const missingChannels = getMissingRequiredChannels(vbiParsed.data.chartType, {
    dimensions: vbiParsed.data.dimensions.map((d) =>
      'encoding' in d ? {encoding: d.encoding} : {},
    ),
    measures: vbiParsed.data.measures.map((m) =>
      'encoding' in m ? {encoding: m.encoding} : {},
    ),
  });

  if (
    missingChannels.dimensions.length > 0 ||
    missingChannels.measures.length > 0
  ) {
    const messages: string[] = [];
    if (missingChannels.dimensions.length > 0) {
      messages.push(
        `Chart type "${vbiParsed.data.chartType}" requires dimension encoding(s): ${missingChannels.dimensions.join(', ')}`,
      );
    }
    if (missingChannels.measures.length > 0) {
      messages.push(
        `Chart type "${vbiParsed.data.chartType}" requires measure encoding(s): ${missingChannels.measures.join(', ')}`,
      );
    }
    return {
      valid: false,
      errors: messages,
      missingChannels,
    };
  }

  return {
    valid: true,
    dsl: vbiParsed.data,
  };
}

/**
 * Generates a standard JSON Schema (Draft 2020-12) for `VbiChartSpecSchema`
 * using Zod v4's built-in `z.toJSONSchema`. Useful for Monaco/CodeMirror
 * validation and external LLM structured output schemas.
 */
export function getVbiChartJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(VbiChartSpecSchema) as Record<string, unknown>;
}

export {zVBIChartDSL};
export type {VBIChartDSL, VBIChartDSLInput};
