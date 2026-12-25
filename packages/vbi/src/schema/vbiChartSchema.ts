import {
  getAvailableChartTypes,
  getMissingRequiredChannels,
  zVBIChartDSL,
  type ChartRequiredChannels,
  type VBIChartDSL,
  type VBIChartDSLInput,
  type VBIHavingClause,
  type VBIHavingGroup,
  type VBIWhereClause,
  type VBIWhereGroup,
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
 * Strict Zod v4 schema for VBI measure aggregation specifications.
 */
export const VbiMeasureAggregateSchema = z.discriminatedUnion('func', [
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
]);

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
  aggregate: VbiMeasureAggregateSchema.default({func: 'sum'}),
});

const VbiFilterScalarValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);

const VbiFilterValueSchema = z.union([
  VbiFilterScalarValueSchema,
  z.array(VbiFilterScalarValueSchema),
  z.record(z.string(), z.unknown()),
]);

export const VbiWhereFilterLeafSchema = z.object({
  id: z.string().min(1).optional(),
  field: z.string().min(1),
  op: z.string().min(1),
  value: VbiFilterValueSchema.optional(),
});

export type VbiWhereFilterLeafSpec = z.infer<typeof VbiWhereFilterLeafSchema>;

export interface VbiWhereGroupSpec {
  id?: string;
  op: 'and' | 'or';
  conditions: Array<VbiWhereFilterLeafSpec | VbiWhereGroupSpec>;
}

/**
 * Recursive Zod v4 schema for nested AND/OR `whereFilter` groups.
 */
export const VbiWhereGroupSchema: z.ZodType<VbiWhereGroupSpec> = z.lazy(() =>
  z.object({
    id: z.string().min(1).optional(),
    op: z.enum(['and', 'or']),
    conditions: z.array(
      z.union([VbiWhereFilterLeafSchema, VbiWhereGroupSchema]),
    ),
  }),
);

export const VbiHavingFilterLeafSchema = z.object({
  id: z.string().min(1).optional(),
  field: z.string().min(1),
  aggregate: VbiMeasureAggregateSchema,
  op: z.string().min(1),
  value: VbiFilterValueSchema.optional(),
});

export type VbiHavingFilterLeafSpec = z.infer<typeof VbiHavingFilterLeafSchema>;

export interface VbiHavingGroupSpec {
  id?: string;
  op: 'and' | 'or';
  conditions: Array<VbiHavingFilterLeafSpec | VbiHavingGroupSpec>;
}

/**
 * Recursive Zod v4 schema for nested AND/OR `havingFilter` groups.
 */
export const VbiHavingGroupSchema: z.ZodType<VbiHavingGroupSpec> = z.lazy(() =>
  z.object({
    id: z.string().min(1).optional(),
    op: z.enum(['and', 'or']),
    conditions: z.array(
      z.union([VbiHavingFilterLeafSchema, VbiHavingGroupSchema]),
    ),
  }),
);

/**
 * Strict, JSON-Schema-exportable Zod v4 schema for VBI chart specifications.
 *
 * Unlike `zVBIChartDSL` (which uses `z.custom<any>()` for `chartType`), this
 * schema strictly enumerates every supported VBI chart type, supports nested
 * AND/OR `whereFilter` / `havingFilter` trees and `queryMode`, and exports
 * clean JSON Schema via `z.toJSONSchema()` for LLM structured outputs and
 * code-editor validation.
 */
export const VbiChartSpecSchema = z.object({
  uuid: z.string().optional(),
  connectorId: z.string().min(1),
  chartType: VbiChartTypeSchema,
  dimensions: z.array(VbiDimensionSpecSchema),
  measures: z.array(VbiMeasureSpecSchema),
  whereFilter: VbiWhereGroupSchema.optional(),
  havingFilter: VbiHavingGroupSchema.optional(),
  queryMode: z.enum(['aggregate', 'detail']).optional(),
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

function normalizeWhereGroup(
  group: VbiWhereGroupSpec,
  prefix = 'where',
): VBIWhereGroup {
  return {
    id: group.id ?? prefix,
    op: group.op,
    conditions: group.conditions.map<VBIWhereClause>((clause, index) => {
      const nextId = `${prefix}_${index}`;
      if ('conditions' in clause) {
        return normalizeWhereGroup(clause, clause.id ?? nextId);
      }
      return {
        id: clause.id ?? nextId,
        field: clause.field,
        op: clause.op,
        ...(clause.value !== undefined ? {value: clause.value} : {}),
      } as VBIWhereClause;
    }),
  };
}

function normalizeHavingGroup(
  group: VbiHavingGroupSpec,
  prefix = 'having',
): VBIHavingGroup {
  return {
    id: group.id ?? prefix,
    op: group.op,
    conditions: group.conditions.map<VBIHavingClause>((clause, index) => {
      const nextId = `${prefix}_${index}`;
      if ('conditions' in clause) {
        return normalizeHavingGroup(clause, clause.id ?? nextId);
      }
      return {
        id: clause.id ?? nextId,
        field: clause.field,
        aggregate: clause.aggregate,
        op: clause.op,
        ...(clause.value !== undefined ? {value: clause.value} : {}),
      };
    }),
  };
}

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
    ...(spec.whereFilter
      ? {whereFilter: normalizeWhereGroup(spec.whereFilter, 'root')}
      : {}),
    ...(spec.havingFilter
      ? {havingFilter: normalizeHavingGroup(spec.havingFilter, 'root')}
      : {}),
    ...(spec.queryMode !== undefined ? {queryMode: spec.queryMode} : {}),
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
