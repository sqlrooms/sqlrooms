/**
 * Prefix of the database, schema and table names that SQLRooms hides from the
 * data source panel, `db.tables` and agent tools. Matched case-insensitively.
 */
export const HIDDEN_NAME_PREFIX = '__sqlrooms';

/**
 * Prefix for schemas that hold an app's own hidden tables, for example
 * `__sqlrooms_app_myapp`. Tables in these schemas stay queryable by SQL but
 * are hidden like SQLRooms' internal objects. The `_app_` part keeps app
 * schemas apart from the ones SQLRooms packages create, such as
 * `__sqlrooms_external`.
 */
export const HIDDEN_APP_SCHEMA_PREFIX = '__sqlrooms_app_';

/** DuckDB's temporary database catalog. */
const DUCKDB_TEMP_DATABASE = 'temp';

/**
 * Whether a single database, schema or table name is hidden: it starts with
 * {@link HIDDEN_NAME_PREFIX}, ignoring case.
 */
export function isHiddenName(name: string | null | undefined): boolean {
  return (
    typeof name === 'string' &&
    name.toLowerCase().startsWith(HIDDEN_NAME_PREFIX)
  );
}

/**
 * Whether a database, schema or table, given by its path, is hidden from the
 * data source panel, `db.tables` and agent tools. True when any given part is
 * a hidden name (see {@link isHiddenName}) or the database is DuckDB's `temp`
 * catalog. Pass only `database` to check a database, or `database` and
 * `schema` to check a schema.
 *
 * @example
 * isHiddenCatalogName({schema: '__sqlrooms_app_myapp', table: 'cache'}); // true
 * isHiddenCatalogName({database: 'temp'}); // true
 * isHiddenCatalogName({schema: 'main', table: 'sales'}); // false
 */
export function isHiddenCatalogName(path: {
  database?: string | null;
  schema?: string | null;
  table?: string | null;
}): boolean {
  return (
    path.database === DUCKDB_TEMP_DATABASE ||
    isHiddenName(path.database) ||
    isHiddenName(path.schema) ||
    isHiddenName(path.table)
  );
}
