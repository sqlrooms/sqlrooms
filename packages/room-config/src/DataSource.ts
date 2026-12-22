import {LoadFileOptions} from './LoadOptions';
import {z} from 'zod';

/**
 * Enum representing the supported types of data sources
 * @enum {string}
 */
export const DataSourceTypes = z.enum(['file', 'url', 'sql']);
export type DataSourceTypes = z.infer<typeof DataSourceTypes>;

/**
 * Base interface for all data source configurations
 * @interface BaseDataSource
 */
export const BaseDataSource = z.object({
  /** Type of the data source */
  type: DataSourceTypes,
  /**
   * Unique table name used to store the data loaded from the data source.
   * This name will be used to reference the data in SQL queries.
   */
  tableName: z
    .string()
    .describe(
      'Unique table name used to store the data loaded from the data source.',
    ),
});
export type BaseDataSource = z.infer<typeof BaseDataSource>;

/**
 * Configuration for file-based data sources
 * @interface FileDataSource
 * @extends {BaseDataSource}
 */
export const FileDataSource = BaseDataSource.extend({
  type: z.literal(DataSourceTypes.enum.file),
  /** Path to the data file */
  fileName: z
    .string()
    .describe('Currently only CSV and Parquet files are supported.'),
  /** Optional configuration for file loading */
  loadOptions: LoadFileOptions.optional(),
});
export type FileDataSource = z.infer<typeof FileDataSource>;

/**
 * Configuration for URL-based data sources
 * @interface UrlDataSource
 * @extends {BaseDataSource}
 */
export const UrlDataSource = BaseDataSource.extend({
  type: z.literal(DataSourceTypes.enum.url),
  /** URL from which to fetch the data */
  url: z
    .string()
    .describe(
      'URL to fetch data from. The file extension selects the reader (e.g. CSV, JSON, Parquet). ' +
        'For a URL without an extension, the browser (WASM) connector picks CSV, JSON or Parquet ' +
        'from the response Content-Type or content, unless loadOptions.method names a reader.',
    ),
  /** Optional configuration for file loading */
  loadOptions: LoadFileOptions.optional().describe(
    'Options for loading the file.',
  ),
  /** Optional HTTP method to use for the request */
  httpMethod: z
    .string()
    .optional()
    .describe('HTTP method to use for the request.'),
  /** Optional headers to include in the request */
  headers: z
    .record(z.string(), z.string())
    .optional()
    .describe('Headers to include in the request.'),
});
export type UrlDataSource = z.infer<typeof UrlDataSource>;

/**
 * A DuckDB extension that must be installed and loaded before a query runs.
 */
export const DuckDbExtension = z.object({
  /** Extension name, e.g. `spatial` or `h3`. */
  name: z
    .string()
    .regex(/^[A-Za-z0-9_]+$/, 'Invalid DuckDB extension name')
    .describe('DuckDB extension name, e.g. "spatial" or "h3".'),
  /**
   * Repository to install the extension from, e.g. `community`, or a
   * repository URL. Omit for core extensions.
   */
  repository: z
    .string()
    .optional()
    .describe(
      'Repository to install from, e.g. "community" or a URL. Omit for core extensions.',
    ),
});
export type DuckDbExtension = z.infer<typeof DuckDbExtension>;

/**
 * Configuration for SQL query-based data sources
 * @interface SqlQueryDataSource
 * @extends {BaseDataSource}
 */
export const SqlQueryDataSource = BaseDataSource.extend({
  type: z.literal(DataSourceTypes.enum.sql),
  /** SQL query to execute for data retrieval */
  sqlQuery: z.string().describe('SQL query to execute.'),
  /** DuckDB extensions to install and load before running the query */
  extensions: z
    .array(DuckDbExtension)
    .optional()
    .describe(
      'DuckDB extensions to install and load before running the query.',
    ),
});
export type SqlQueryDataSource = z.infer<typeof SqlQueryDataSource>;

/**
 * Union type representing all possible data source configurations
 * Discriminated union based on the 'type' field
 * @type {DataSource}
 */
export const DataSource = z
  .discriminatedUnion('type', [
    FileDataSource,
    UrlDataSource,
    SqlQueryDataSource,
  ])
  .describe('Data source specification.');
export type DataSource = z.infer<typeof DataSource>;

/**
 * Type guard to check if a data source is a FileDataSource
 */
export function isFileDataSource(ds: DataSource): ds is FileDataSource {
  return ds.type === DataSourceTypes.enum.file;
}

/**
 * Type guard to check if a data source is a UrlDataSource
 */
export function isUrlDataSource(ds: DataSource): ds is UrlDataSource {
  return ds.type === DataSourceTypes.enum.url;
}

/**
 * Type guard to check if a data source is a SqlQueryDataSource
 */
export function isSqlQueryDataSource(ds: DataSource): ds is SqlQueryDataSource {
  return ds.type === DataSourceTypes.enum.sql;
}
