/**
 * React-free entry point: `@sqlrooms/duckdb/core`.
 *
 * Everything the package root exports except the React hooks (`useSql`,
 * `useDuckDbQuery`, `useDuckDb`, `useDataTable`, `useExportToCsv`,
 * `useCopyAsTsv` and `useStoreWithDuckDb`): the DuckDB slice, the connectors,
 * schema loading and the `@sqlrooms/duckdb-core` helpers, for hosts that do
 * not render React (Vue apps, workers, Node tools). The root keeps
 * re-exporting all of it, so React apps need no change.
 *
 * Not to be confused with the separate `@sqlrooms/duckdb-core` package, which
 * holds the connector interface and SQL helpers and is re-exported here.
 *
 * Modules reachable from this entry must not import `react` or `react-dom`,
 * so they import other SQLRooms packages through their `/core` entries;
 * `pnpm check:core-entries` bundles it and fails if they do.
 *
 * @packageDocumentation
 */

export {DuckDBAccessMode} from '@duckdb/duckdb-wasm';
export type {DuckDBBundles, DuckDBConfig} from '@duckdb/duckdb-wasm';

export {
  isSpatialLoadFileOptions,
  LoadFileOptions,
  SpatialLoadFileOptions,
} from '@sqlrooms/room-config';

export {
  createDuckDbConnector,
  createWasmDuckDbConnector,
  isWasmDuckDbConnector,
  type DuckDbConnectorOptions,
  type DuckDbConnectorType,
  type WasmDuckDbConnector,
  type WasmDuckDbConnectorOptions,
} from './connectors/createDuckDbConnector';

export {
  createWebSocketDuckDbConnector,
  type WebSocketDuckDbConnector,
  type WebSocketDuckDbConnectionStatus,
  type WebSocketDuckDbConnectorOptions,
} from './connectors/WebSocketDuckDbConnector';

export {
  createDuckDbSlice,
  createDefaultLoadTableSchemasFilter,
  defaultLoadSchemaCatalogFilter,
  defaultLoadTableSchemasFilter,
  type CreateDuckDbSliceProps,
  type DuckDbSliceState,
} from './DuckDbSliceCore';

export {
  HIDDEN_APP_SCHEMA_PREFIX,
  HIDDEN_NAME_PREFIX,
  isHiddenCatalogName,
  isHiddenName,
} from './hiddenNames';

export {
  loadSchemaCatalog,
  type LoadSchemaCatalogFilterFunction,
  type LoadSchemaCatalogOptions,
  type LoadTableSchemasFilterFunction,
  type SchemaCatalogFilterEntry,
  type LoadTableSchemasFilter,
  type LoadTableSchemasOptions,
} from './loadTableSchemas';

// Re-export from @sqlrooms/duckdb-core
export {isReadOnlySqlSelect} from '@sqlrooms/duckdb-core';
export {
  arrowTableToJson,
  columnTypeCategoryToSelectorType,
  createBaseDuckDbConnector,
  createDbSchemaTrees,
  detectFileFormat,
  createTypedRowAccessor,
  escapeId,
  escapeVal,
  findTableInSchemaTrees,
  getAllTablesFromSchemaTrees,
  getArrowColumnTypeCategory,
  getColumnTypeCategory,
  getColValAsNumber,
  getDuckDbTypeCategory,
  getFullTableIdentity,
  getRawSqlTableReference,
  getSqlErrorWithPointer,
  getTableDisplayName,
  getTableIdentity,
  getUnqualifiedSqlIdentifier,
  isColumnCategorical,
  isColumnNumeric,
  isColumnQuantitative,
  isColumnTemporal,
  isNumericDuckType,
  isQualifiedTableName,
  joinStatements,
  literalToSQL,
  load,
  loadDuckDbExtensions,
  makeLoadExtensionsSql,
  loadCSV,
  loadJSON,
  loadObjects,
  loadParquet,
  loadSpatial,
  makeLimitQuery,
  makeQualifiedTableName,
  parseFullTableIdentity,
  parseQualifiedSqlIdentifier,
  parseTableIdentity,
  parseTableIdentityToQualifiedName,
  quoteParsedRawSqlTableReference,
  quoteTableReference,
  rejectOnAbort,
  resolveTableReference,
  sanitizeQuery,
  separateLastStatement,
  splitSqlStatements,
  sqlFrom,
  getFunctionSuggestions,
  getFunctionDocumentation,
  type BaseDuckDbConnectorImpl,
  type BaseDuckDbConnectorOptions,
  type ColumnNodeObject,
  type ColumnTypeCategory,
  type ColumnTypeLike,
  type DatabaseNodeObject,
  type DetectedFileFormat,
  type DetectFileFormatInput,
  type DataTable,
  type DbSchemaNode,
  type DuckDbConnector,
  type DuckDbExtensionSpec,
  type FunctionSuggestion,
  type SplitSqlStatementsOptions,
  type FullTableIdentity,
  type GroupedFunctionSuggestion,
  type NodeObject,
  type QualifiedTableName,
  type QueryHandle,
  type QueryOptions,
  type RawSqlTableReference,
  type ResolveTableReferenceResult,
  type SchemaNodeObject,
  type SchemaWithTables,
  type SeparatedStatements,
  type TableColumn,
  type TableIdentity,
  type TableNodeObject,
  type TypedRowAccessor,
} from '@sqlrooms/duckdb-core';
