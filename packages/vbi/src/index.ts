/**
 * {@include ../README.md}
 * @packageDocumentation
 */

// DuckDB, Arrow & In-Memory VBI Connectors
export {
  arrowCellToVbiValue,
  arrowDecimalToVbiValue,
  arrowTableToVbiRows,
  extractSchemaFromArrowTable,
  hasArrowSchema,
  mapArrowTypeToVbiType,
  type VbiCellValue,
} from './connectors/arrowUtils';

export {
  createDuckDbVbiConnector,
  isDuckDbDataTable,
  mapDataTableToVbiSchema,
  mapDuckDbTypeToVbiType,
  registerDuckDbVbiConnector,
  validateReadOnlyDuckDbSql,
  type DuckDbTableTarget,
  type DuckDbVbiConnectorHandle,
  type DuckDbVbiConnectorOptions,
} from './connectors/duckDbVbiConnector';

export {
  createInMemoryVbiConnector,
  inferSchemaFromRows,
  parseSafeNumericString,
  registerInMemoryVbiConnector,
  type InMemoryVbiConnectorHandle,
  type InMemoryVbiConnectorOptions,
} from './connectors/inMemoryVbiConnector';

// Zod v4 Validation & JSON Schema Exports
export {
  getVbiChartJsonSchema,
  validateVbiChartDsl,
  VBI_CHART_TYPES,
  VbiChartSpecSchema,
  VbiChartTypeSchema,
  VbiDimensionSpecSchema,
  VbiHavingFilterLeafSchema,
  VbiHavingGroupSchema,
  VbiMeasureAggregateSchema,
  VbiMeasureSpecSchema,
  VbiWhereFilterLeafSchema,
  VbiWhereGroupSchema,
  zVBIChartDSL,
  type VbiChartSpec,
  type VbiChartSpecInput,
  type VbiChartType,
  type VbiChartValidationResult,
  type VBIChartDSL,
  type VBIChartDSLInput,
  type VbiHavingFilterLeafSpec,
  type VbiHavingGroupSpec,
  type VbiWhereFilterLeafSpec,
  type VbiWhereGroupSpec,
} from './schema/vbiChartSchema';

// AI SDK Visualization Tool
export {
  createVbiChartTool,
  DEFAULT_VBI_CHART_DESCRIPTION,
  VbiChartToolParameters,
  type VbiChartToolOptions,
  type VbiChartToolOutput,
} from './tools/vbiChartTool';

// VSeed Canvas Renderer Helpers
export {
  buildVSeedRenderSpec,
  ensureVbiRenderersRegistered,
  mountVSeed,
  type MountedVSeedHandle,
  type MountVSeedOptions,
  type VbiRenderedKind,
} from './rendering/vseedRenderer';

// Yjs CRDT Sync Helper
export {createVbiChartFromUpdate} from './crdt/yjsSync';

// React Hooks & Components
export {
  useDuckDbVbiConnector,
  type UseDuckDbVbiConnectorOptions,
  type UseDuckDbVbiConnectorResult,
} from './hooks/useDuckDbVbiConnector';

export {
  useVbiChart,
  type UseVbiChartOptions,
  type UseVbiChartResult,
} from './hooks/useVbiChart';

export {VbiChart, type VbiChartProps} from './components/VbiChart';

export {
  SQLROOMS_VBI_DARK_THEME_TOKEN,
  SQLROOMS_VBI_LIGHT_THEME_TOKEN,
  VbiChartBuilder,
  type VbiChartBuilderProps,
} from './components/VbiChartBuilder';

export {
  VbiChartToolResult,
  type VbiChartToolResultProps,
  type VbiChartToolResultState,
} from './components/VbiChartToolResult';

// Re-export VBI Component types for advanced composition
export type {
  ChartEditorLocale,
  ChartEditorMode,
  ChartEditorProps,
  HostThemeToken,
} from '@visactor/vbi-component';

// Re-export core Headless VBI primitives for ergonomic composition
export {
  createEmptyChart,
  createVBI,
  getAvailableChartTypes,
  getMissingRequiredChannels,
  getRecommendedDimensionEncodingsForChartType,
  getRecommendedMeasureEncodingsForChartType,
  getRequiredChannelsForChartType,
  getSupportedAggregatesForFieldType,
  getSupportedDimensionEncodingsForChartType,
  getSupportedMeasureEncodingsForChartType,
  transitionDimensionEncodings,
  transitionMeasureEncodings,
  VBIChartBuilder,
  type VBIConnector,
  type VBIInstance,
  type VBIQueryResult,
  type VBISchema,
} from '@visactor/vbi';
