export {createTypedRowAccessor} from './typedRowAccessor';
export type {TypedRowAccessor} from './typedRowAccessor';

export {
  createBaseDuckDbConnector,
  rejectOnAbort,
  type BaseDuckDbConnectorOptions,
  type BaseDuckDbConnectorImpl,
} from './BaseDuckDbConnector';

export {
  literalToSQL,
  sqlFrom,
  load,
  loadCSV,
  loadJSON,
  loadParquet,
  loadSpatial,
  loadObjects,
} from './load/load';

export {
  detectFileFormat,
  type DetectedFileFormat,
  type DetectFileFormatInput,
} from './load/detectFileFormat';

export {
  type QueryOptions,
  type QueryHandle,
  type DuckDbConnector,
} from './DuckDbConnector';

export {arrowTableToJson} from './arrow-utils';

export {
  loadDuckDbExtensions,
  makeLoadExtensionsSql,
  type DuckDbExtensionSpec,
} from './extensions';

export {
  isQualifiedTableName,
  makeQualifiedTableName,
  parseQualifiedSqlIdentifier,
  parseTableIdentity,
  parseFullTableIdentity,
  parseTableIdentityToQualifiedName,
  getTableIdentity,
  getFullTableIdentity,
  getRawSqlTableReference,
  quoteParsedRawSqlTableReference,
  getTableDisplayName,
  quoteTableReference,
  resolveTableReference,
  getUnqualifiedSqlIdentifier,
  escapeVal,
  escapeId,
  isNumericDuckType,
  getColValAsNumber,
  getSqlErrorWithPointer,
  splitSqlStatements,
  sanitizeQuery,
  makeLimitQuery,
  separateLastStatement,
  joinStatements,
  type TableIdentity,
  type FullTableIdentity,
  type RawSqlTableReference,
  type QualifiedTableName,
  type ResolveTableReferenceResult,
  type SeparatedStatements,
  type SplitSqlStatementsOptions,
} from './duckdb-utils';

export {
  columnTypeCategoryToSelectorType,
  getColumnTypeCategory,
  getDuckDbTypeCategory,
  getArrowColumnTypeCategory,
  isColumnCategorical,
  isColumnNumeric,
  isColumnQuantitative,
  isColumnTemporal,
  type ColumnTypeCategory,
  type ColumnTypeLike,
} from './schema-tree/typeCategories';

export {createDbSchemaTrees} from './schema-tree/schemaTree';
export {
  getAllTablesFromSchemaTrees,
  findTableInSchemaTrees,
} from './schema-tree/schemaTreeUtils';

export {
  type DbSchemaNode,
  type NodeObject,
  type ColumnNodeObject,
  type TableNodeObject,
  type SchemaNodeObject,
  type DatabaseNodeObject,
  type SchemaWithTables,
} from './schema-tree/types';

export {type TableColumn, type DataTable} from './types';

export {getFunctionSuggestions} from './get-function-suggestions';
export {isReadOnlySqlSelect} from './sqlSelect';
export {getFunctionDocumentation} from './get-function-documentation';
export {
  type FunctionSuggestion,
  type GroupedFunctionSuggestion,
} from './duckdb-function-utils';
