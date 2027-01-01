A powerful wrapper around DuckDB-WASM that provides React hooks and utilities for working with DuckDB in browser environments.

## Features

### React Integration & Type Safety

- **React Hooks**: Seamless integration with React applications via `useSql` and `useDataTable`
- **React-free entry**: The slice, connectors and helpers without React, from `@sqlrooms/duckdb/core` ([learn more](#without-react))
- **Runtime Validation**: Optional Zod schema validation for query results with type transformations
- **Typed Row Accessors**: Type-safe row access with validation and multiple iteration methods

### Data Management

- **File Operations**: Import data from various file formats (CSV, JSON, Parquet) with auto-detection
- **Arrow Integration**: Work directly with Apache Arrow tables for efficient columnar data processing
- **Schema Management**: Comprehensive database, schema, and table discovery and management
- **Qualified Table Names**: Full support for `database.schema.table` naming convention

### Performance & Operations

- **Query Deduplication**: Automatic deduplication of identical running queries to prevent duplicate execution
- **Query Cancellation**: Cancel running queries with full composability support via `QueryHandle` interface ([learn more](https://sqlrooms.org/query-cancellation))
- **Data Export**: Export query results to CSV files with pagination for large datasets
- **Batch Processing**: Handle large datasets efficiently with built-in pagination support

### SQL Statement Utilities

`isReadOnlySqlSelect(parsed)` is re-exported from `@sqlrooms/duckdb-core`. It
validates the complete `json_serialize_sql` result, including nested CTEs, before
read-only consumers execute SQL. It does not authorize functions or external
sources. `createTableFromQuery` also requires its final query to pass this guard;
preceding statements remain available through `allowMultipleStatements`.

`splitSqlStatements` splits DuckDB SQL without treating semicolons inside quoted
strings, dollar-quoted strings, or comments as statement boundaries. Comments are
removed safely by default; preserve them when the original SQL will be rewritten
or re-executed:

```ts
import {splitSqlStatements} from '@sqlrooms/duckdb';

const statements = splitSqlStatements(sql, {removeComments: false});
```

## Installation

```bash
npm install @sqlrooms/duckdb
```

## Basic Usage

### Using the SQL Hook

```tsx
import {useSql} from '@sqlrooms/duckdb';

function UserList() {
  // Basic usage with TypeScript types
  const {data, isLoading, error} = useSql<{id: number; name: string}>({
    query: 'SELECT id, name FROM users',
  });

  if (isLoading) return <div>Loading...</div>;
  if (error) return <div>Error: {error.message}</div>;
  if (!data) return null;

  return (
    <ul>
      {Array.from(data.rows()).map((user) => (
        <li key={user.id}>{user.name}</li>
      ))}
    </ul>
  );
}
```

For more information and examples on using the `useSql` hook, see the [useSql API documentation](/api/duckdb/functions/useSql).

### Reacting to Data Updates (`db.dataVersion`)

`db.tables` and `db.schemaTrees` keep their references while the loaded
metadata is unchanged, and are replaced together when either changes. That
metadata includes columns and the estimated `rowCount`, but not cell values, so
an `UPDATE` can leave both unchanged.
`db.dataVersion` is a monotonic counter that each successful schema refresh
increments once. A `db.refreshTableSchemas()` call made while a refresh is
running waits for the next refresh, so it reflects every write made before the
call; calls made during the same refresh share that next one.
Pass it as `version` to `useSql()` (or subscribe to it directly) to re-run
queries whenever table data may have changed:

```tsx
import {useSql} from '@sqlrooms/duckdb';
import {useRoomStore} from './store';

function RowCount() {
  const dataVersion = useRoomStore((state) => state.db.dataVersion);
  const {data, error} = useSql<{count: number}>({
    query: 'SELECT COUNT(*)::INT AS count FROM users',
    version: dataVersion,
  });

  if (error) return <span>Error: {error.message}</span>;
  // Previous data stays available while a new version loads
  if (!data) return <span>Loading...</span>;
  return <span>{data.getRow(0).count}</span>;
}
```

`db.createTableFromQuery()` and direct connector writes do not refresh the
schemas themselves. Await `db.refreshTableSchemas()` after them, otherwise
`db.dataVersion` does not change and the queries keep their old results:

```tsx
const {db} = roomStore.getState();

await db.createTableFromQuery('users', 'SELECT * FROM staged_users');
await db.refreshTableSchemas();

const connector = await db.getConnector();
await connector.query('UPDATE users SET active = true');
await db.refreshTableSchemas();
```

`db.dataVersion` counts refreshes, not data changes: a refresh with no write,
such as the one at startup or a manual refresh, also increments it and re-runs
every query that uses it. Do not write and refresh, or call
`db.refreshTableSchemas()`, in response to a `db.dataVersion` change; that loops
forever:

```tsx
// Never settles: the refresh increments dataVersion and runs the effect again
useEffect(() => {
  void (async () => {
    await db.createTableFromQuery('derived', 'SELECT * FROM users');
    await db.refreshTableSchemas();
  })();
}, [dataVersion]);
```

Write derived tables where the source data is written, and refresh once after
the last write.

### Table visibility and catalog inspection

By default, any database, schema or table whose name starts with `__sqlrooms`
(ignoring case), and DuckDB's `temp` database, is hidden from `db.tables`, the
data source panel (`db.schemaTrees`) and the agent table tools (`list_tables` in
`@sqlrooms/ai` and `@sqlrooms/mcp`). Hidden tables stay queryable by SQL.

To keep an app's own helper tables out of these lists, put them in a schema named
with `HIDDEN_APP_SCHEMA_PREFIX` (`__sqlrooms_app_`), for example
`__sqlrooms_app_myapp`. The `_app_` part keeps app schemas apart from the ones
SQLRooms packages create, such as `__sqlrooms_external`. A hidden table is not
dropped for you, so create it with `CREATE OR REPLACE` and clean up leftovers.

```ts
import {HIDDEN_APP_SCHEMA_PREFIX, isHiddenCatalogName} from '@sqlrooms/duckdb';

const schema = `${HIDDEN_APP_SCHEMA_PREFIX}myapp`;
await connector.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
await connector.query(
  `CREATE OR REPLACE TABLE ${schema}.cache AS SELECT * FROM sales`,
);

isHiddenCatalogName({schema, table: 'cache'}); // true
```

Use `isHiddenCatalogName({database, schema, table})`, or `isHiddenName(name)`
for a single name, wherever you list tables yourself, so your surface hides the
same names as SQLRooms.

`createDuckDbSlice({loadTableSchemasFilter})` filters `db.tables` and
`db.loadTableSchemas()`, which provide table choices for charts and explorers.
Its callback receives `(qualifiedName, metadata)`; metadata includes `isView` and
columns. For example, `(table, metadata) => metadata?.isView === false` limits
selectors to physical tables. Existing callbacks accepting only the name continue
to work.

`loadSchemaCatalogFilter` independently controls `db.schemaTrees`. Supply it when
the catalog should retain relations excluded from table selectors, such as views
that remain available for SQL inspection. Table callbacks also receive metadata
as a second argument; database/schema callbacks do not. When omitted, the table
filter applies to catalog table entries too. `null` disables the respective filter.
Hiding a database, schema, or table from the catalog does not remove tables
accepted by `loadTableSchemasFilter` from `db.tables`.

A custom filter replaces the default one, which hides `__sqlrooms*` names and
DuckDB's `temp` database. Each filter receives that default as its third
argument, so build on it to add rules and keep the default hiding:

```ts
import {createDuckDbSlice} from '@sqlrooms/duckdb';

createDuckDbSlice({
  // Also hides these tables from `db.schemaTrees`, since no catalog filter is set.
  loadTableSchemasFilter: (table, metadata, defaultFilter) =>
    defaultFilter(table, metadata) && !table.table.startsWith('staging_'),
});
```

Add `loadSchemaCatalogFilter` only to hide whole schemas or databases from the
catalog, again building on its default:
`(entry, metadata, defaultFilter) => defaultFilter(entry, metadata) && !(entry.type === 'schema' && entry.schema === 'scratch')`.
Its default is what the catalog shows without it: your `loadTableSchemasFilter`
for table entries, and the built-in default for databases and schemas. So
tables hidden by the table filter stay hidden from the catalog too.
With `loadTableSchemasFilter: null`, nothing is hidden by default, so the
catalog filter's default keeps every entry, including `temp` and `__sqlrooms*`
databases.
With `@sqlrooms/room-shell`, pass these options as
`createRoomShellSlice({createDbProps: {duckDb: {...}}})`.

### Monitoring WebSocket DuckDB Connections

`createWebSocketDuckDbConnector()` exposes the persistent WebSocket lifecycle
through `connectionStatus`, `subscribeConnectionStatus()`, and the optional
`onConnectionStatusChange` callback. Use this for live UI affordances such as
lost-connection dialogs. Call `reconnect()` to reopen the socket and rerun the
connector initialization SQL without destroying the connector instance.

```tsx
import {createWebSocketDuckDbConnector} from '@sqlrooms/duckdb';

const connector = createWebSocketDuckDbConnector({
  wsUrl: 'ws://localhost:4000',
  onConnectionStatusChange: (status) => {
    console.log('DuckDB WebSocket status:', status);
  },
});

const unsubscribe = connector.subscribeConnectionStatus((status) => {
  if (status === 'disconnected') {
    console.warn('DuckDB WebSocket disconnected');
  }
});

await connector.reconnect();
```

### Looking up Table Metadata

Use `useDataTable()` in React components or `db.findTable()` from the room
store. String references are parsed like SQL identifiers, so use quotes for
literal dots in table names.

```tsx
import {useDataTable} from '@sqlrooms/duckdb';

function TableColumns() {
  const table = useDataTable('"memory"."main"."earthquakes"');

  return (
    <ul>
      {table?.columns.map((column) => (
        <li key={column.name}>{column.name}</li>
      ))}
    </ul>
  );
}
```

### Using Zod for Runtime Validation

```tsx
import {useSql} from '@sqlrooms/duckdb';
import {z} from 'zod';

const userSchema = z.object({
  id: z.number(),
  name: z.string(),
  email: z.string().email(),
  created_at: z.string().transform((str) => new Date(str)),
});

function ValidatedUserList() {
  const {data, isLoading, error} = useSql(userSchema, {
    query: 'SELECT id, name, email, created_at FROM users',
  });

  if (isLoading) return <div>Loading...</div>;
  if (error) {
    if (error instanceof z.ZodError) {
      return <div>Validation Error: {error.errors[0].message}</div>;
    }
    return <div>Error: {error.message}</div>;
  }
  if (!data) return null;

  return (
    <ul>
      {data.toArray().map((user) => (
        <li key={user.id}>
          {user.name} ({user.email}) - Joined:{' '}
          {user.created_at.toLocaleDateString()}
        </li>
      ))}
    </ul>
  );
}
```

### Accessing the Underlying Arrow Table and Schema

You can access the underlying Arrow table and schema of a `useSql()` query result. This is especially useful if you want to pass the data to a library that expect an Apache Arrow Table as input without additional data transformation:

```tsx
import {useSql} from '@sqlrooms/duckdb';

function ArrowTableSchemaExample() {
  const {data, isLoading, error} = useSql({
    query: 'SELECT id, name FROM users',
  });

  if (isLoading) return <div>Loading...</div>;
  if (error) return <div>Error: {error.message}</div>;
  if (!data || !data.arrowTable) return null;

  const {arrowTable} = data;
  const fields = arrowTable.schema.fields;
  const numRows = arrowTable.numRows;

  return (
    <table>
      <thead>
        <tr>
          {fields.map((field) => (
            <th key={field.name}>{field.name}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {Array.from({length: numRows}).map((_, rowIdx) => (
          <tr key={rowIdx}>
            {fields.map((field, colIdx) => (
              <td key={field.name}>
                {String(arrowTable.getChildAt(colIdx)?.get(rowIdx) ?? '')}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
```

## Working with Tables

### Using the Store for Direct Database Operations

```tsx
import {useRoomStore} from './store';
import {Button} from '@sqlrooms/ui';

function DatabaseManager() {
  const createTableFromQuery = useRoomStore(
    (state) => state.db.createTableFromQuery,
  );
  const addTable = useRoomStore((state) => state.db.addTable);
  const dropTable = useRoomStore((state) => state.db.dropTable);
  const tables = useRoomStore((state) => state.db.tables);
  const refreshTableSchemas = useRoomStore(
    (state) => state.db.refreshTableSchemas,
  );

  // Create a table from a query
  const handleCreateTable = async () => {
    const result = await createTableFromQuery(
      'filtered_users',
      'SELECT * FROM users WHERE active = true',
    );
    console.log(`Created table with ${result.rowCount} rows`);
  };

  // Add a table from JavaScript objects
  const handleAddTable = async () => {
    const users = [
      {id: 1, name: 'Alice', email: 'alice@example.com'},
      {id: 2, name: 'Bob', email: 'bob@example.com'},
    ];
    await addTable('new_users', users);
  };

  // Drop a table
  const handleDropTable = async () => {
    await dropTable('old_table');
  };

  return (
    <div>
      <Button onClick={handleCreateTable}>Create Filtered Users Table</Button>
      <Button onClick={handleAddTable}>Add New Users Table</Button>
      <Button onClick={handleDropTable}>Drop Old Table</Button>
      <Button onClick={refreshTableSchemas}>Refresh Schemas</Button>

      <h3>Available Tables:</h3>
      <ul>
        {tables.map((table) => (
          <li key={table.table.toString()}>
            {table.table.toString()} ({table.columns.length} columns)
          </li>
        ))}
      </ul>
    </div>
  );
}
```

### Working with Qualified Table Names

```tsx
import {quoteTableReference, resolveTableReference} from '@sqlrooms/duckdb';
import {useRoomStore} from './store';
import {Button} from '@sqlrooms/ui';

function QualifiedTableOps() {
  const qualifyTableName = useRoomStore((state) => state.db.qualifyTableName);
  const createTableFromQuery = useRoomStore(
    (state) => state.db.createTableFromQuery,
  );
  const dropTable = useRoomStore((state) => state.db.dropTable);
  const checkTableExists = useRoomStore((state) => state.db.checkTableExists);

  const run = async () => {
    // Store-aware qualification knows which database is the default.
    const qualifiedTable = qualifyTableName({
      database: 'mydb',
      schema: 'public',
      table: 'users',
    });
    // toString() is the canonical portable table ID; toFullString() includes
    // the database when explicit catalog qualification is needed.
    const tableSql = quoteTableReference(qualifiedTable.toString());
    const resolved = resolveTableReference([{table: qualifiedTable}], 'users');

    await createTableFromQuery(qualifiedTable, 'SELECT * FROM source_table');
    console.log('Quoted table reference:', tableSql);
    console.log('Fully qualified reference:', qualifiedTable.toFullString());
    console.log('Resolved table:', resolved.table?.table.toString());
    const tableExists = await checkTableExists(qualifiedTable);
    console.log('Table exists after create:', tableExists);
    await dropTable(qualifiedTable);
  };

  return <Button onClick={() => void run()}>Run qualified table ops</Button>;
}
```

### Loading the Schema Catalog

Use `loadSchemaCatalog()` when you need the database/schema/table hierarchy,
including empty schemas and attached databases whose `main` schema has no
tables yet. The catalog filter receives typed entries for databases, schemas,
and tables, so schema visibility does not depend on fake table names.
Related option and filter types are exported for callers that wrap these
helpers in their own APIs.

```ts
import {
  defaultLoadSchemaCatalogFilter,
  loadSchemaCatalog,
} from '@sqlrooms/duckdb';

const catalog = await loadSchemaCatalog(connector, {
  filterFunction: (entry) =>
    entry.type === 'schema' && entry.schema === 'scratch'
      ? false
      : defaultLoadSchemaCatalogFilter(entry),
});
```

## Loading Data from Files

### Using Load Functions Directly

```tsx
import {loadCSV, loadJSON, loadParquet, loadObjects} from '@sqlrooms/duckdb';
import {useRoomStore} from './store';
import {Button} from '@sqlrooms/ui';

function DataLoader() {
  const getConnector = useRoomStore((state) => state.db.getConnector);

  const handleLoadCSV = async (file: File) => {
    const connector = await getConnector();

    // Generate SQL to load CSV file
    const sql = loadCSV('my_table', file.name, {
      auto_detect: true,
      replace: true,
    });

    // Execute the load operation
    await connector.query(sql).result;
  };

  const handleLoadObjects = async () => {
    const connector = await getConnector();
    const data = [
      {id: 1, name: 'Alice'},
      {id: 2, name: 'Bob'},
    ];

    // Generate SQL to load objects
    const sql = loadObjects('users', data, {replace: true});
    await connector.query(sql).result;
  };

  return (
    <div>
      <input
        type="file"
        accept=".csv"
        onChange={(e) => {
          if (e.target.files?.[0]) handleLoadCSV(e.target.files[0]);
        }}
      />
      <Button onClick={handleLoadObjects}>Load Sample Data</Button>
    </div>
  );
}
```

### Using the Connector Directly

```tsx
import * as arrow from 'apache-arrow';
import {useRoomStore} from './store';

function AdvancedDataLoader() {
  const getConnector = useRoomStore((state) => state.db.getConnector);

  const handleFileUpload = async (file: File) => {
    try {
      const connector = await getConnector();
      await connector.loadFile(file, 'uploaded_data', {
        method: 'auto', // Auto-detect file type
        replace: true,
        temp: false,
      });
    } catch (error) {
      console.error('Failed to load uploaded file:', error);
    }
  };

  const handleLoadArrowTable = async (arrowTable: arrow.Table) => {
    try {
      const connector = await getConnector();
      await connector.loadArrow(arrowTable, 'arrow_data');
    } catch (error) {
      console.error('Failed to load Arrow table:', error);
    }
  };

  return (
    <input
      type="file"
      accept=".csv,.json,.parquet"
      onChange={(e) => {
        if (e.target.files?.[0]) {
          void handleFileUpload(e.target.files[0]);
        }
      }}
    />
  );
}
```

### Temporary tables and the Wasm connector

The Wasm connector runs each query on its own connection, and DuckDB temp
tables exist only on the connection that created them. So with that connector,
`loadFile`, `loadObjects` and `db.createTableFromQuery` reject `temp: true`. To
keep an internal table out of the table list, create a regular table and hide it
with [`loadTableSchemasFilter`/`loadSchemaCatalogFilter`](#table-visibility-and-catalog-inspection).
For a connection-scoped temp table (for example, for Mosaic queries), use the
connector's long-lived connection, which `connector.query()` does not see:

```ts
await connector.getConnection().query('CREATE TEMP TABLE scratch AS SELECT 1');
```

### Detecting the File Format

`detectFileFormat` identifies which DuckDB reader fits a file when its name
alone doesn't tell, e.g. a URL with a query string or no extension. It checks the
extension of the file name or URL (ignoring a query string), then the content
type, then the first bytes (`PAR1`, `ARROW1`, or a leading `[`/`{` for JSON). It
only picks the reader: delimiters (including tabs), headers, column types and
JSON layouts (including NDJSON) are left to DuckDB.

```ts
import {detectFileFormat} from '@sqlrooms/duckdb';

detectFileFormat({fileName: 'https://host/data.parquet?sig=abc'}); // 'parquet'
detectFileFormat({fileName: 'export', contentType: 'text/csv'}); // 'csv'

const bytes = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
detectFileFormat({fileName: file.name, contentType: file.type, bytes});
// 'csv' | 'json' | 'parquet' | 'arrow' | undefined
```

Each format maps to a `loadOptions.method`: `'csv'` → `'read_csv'`, `'json'` →
`'read_json'`, `'parquet'` → `'read_parquet'`. Arrow IPC has no reader method;
load it with `loadArrow` instead (e.g. via `tableFromIPC` from `apache-arrow`).

It returns `undefined` when nothing identifies the format. That doesn't mean the
file is unsupported: DuckDB or one of its extensions may still read it, so keep
DuckDB's own loading path (`method: 'auto'`) in that case.

The WASM connector uses it as a fallback. When `loadFile` gets a browser `File`
whose name has no extension, and `loadOptions.method` is omitted or `'auto'`,
it picks `read_csv`, `read_json` or `read_parquet` from the file's `type` and
first bytes, using `read_csv` when neither identifies the format. Files with an
extension keep DuckDB's own loading path; a URL's query string and fragment are
dropped from the name DuckDB sees, and suffixes such as `.csv.gz` are kept.

## Exporting Data to CSV

```tsx
import {useExportToCsv} from '@sqlrooms/duckdb';
import {Button} from '@sqlrooms/ui';

function ExportButton() {
  const {exportToCsv} = useExportToCsv();

  const handleExport = async () => {
    await exportToCsv('SELECT * FROM users ORDER BY name', 'users_export.csv');
  };

  return <Button onClick={handleExport}>Export to CSV</Button>;
}
```

## Low-Level DuckDB Access

### Basic direct usage

```tsx
import {roomStore} from './store';

async function executeCustomQuery() {
  // Plain TS/JS usage: read connector from the store API directly.
  const connector = roomStore.getState().db.connector;

  // QueryHandle is promise-like – await it directly
  const result = await connector.query('SELECT COUNT(*) AS count FROM users');

  // Inspect Arrow table
  const count = result.getChildAt(0)?.get(0);
  console.log(`Total users: ${count}`);
}
```

### Cancellation examples

```tsx
import {roomStore} from './store';

async function cancelExample() {
  const connector = roomStore.getState().db.connector;

  // 1. Manual cancel via the handle
  const query = connector.query('SELECT * FROM large_table');
  setTimeout(() => query.cancel(), 2000); // cancel after 2 s
  await query; // throws if cancelled

  // 2. Composable cancellation – many queries, one controller
  const controller = new AbortController();
  const q1 = connector.query('SELECT 1', {signal: controller.signal});
  const q2 = connector.query('SELECT 2', {signal: controller.signal});
  controller.abort(); // cancels q1 & q2
  await Promise.allSettled([q1, q2]);
}
```

### Advanced operations with the Zustand store

```tsx
import {Button} from '@sqlrooms/ui';

function AdvancedOperations() {
  const executeSql = useRoomStore((s) => s.db.executeSql);
  const sqlSelectToJson = useRoomStore((s) => s.db.sqlSelectToJson);
  const checkTableExists = useRoomStore((s) => s.db.checkTableExists);

  const handleAdvancedQuery = async () => {
    // Cached execution with deduplication
    const query = await executeSql('SELECT * FROM users LIMIT 10');
    if (query) {
      const rows = await query; // await handle directly
      console.log('Query result:', rows);
    }

    // Parse SQL to JSON (analysis tool)
    const parsed = await sqlSelectToJson('SELECT id, name FROM users');
    console.log('Parsed query:', parsed);

    // Pass a signal to be able to cancel it, e.g. if the SQL changes meanwhile
    const controller = new AbortController();
    const parsing = sqlSelectToJson('SELECT 1', {signal: controller.signal});
    controller.abort(); // `parsing` rejects
    await parsing.catch(() => console.log('Cancelled'));

    // Safety check before destructive operations
    const exists = await checkTableExists('users');
    console.log('Table exists:', exists);
  };

  return <Button onClick={handleAdvancedQuery}>Run Advanced Operations</Button>;
}
```

For more information, visit the SQLRooms documentation.

## Without React

The package has two entry points:

| Import                  | Contains                                                                                                                                                      | Pulls React |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `@sqlrooms/duckdb`      | Everything in `/core`, plus the React hooks (`useSql`, `useDuckDbQuery`, `useDuckDb`, `useDataTable`, `useExportToCsv`, `useCopyAsTsv`, `useStoreWithDuckDb`) | Yes         |
| `@sqlrooms/duckdb/core` | `createDuckDbSlice()`, the connectors, `loadSchemaCatalog()`, and the `@sqlrooms/duckdb-core` re-exports                                                      | No          |

`@sqlrooms/duckdb/core` is this package's React-free entry point. It is not the
separate `@sqlrooms/duckdb-core` package, which holds the connector interface
and the SQL helpers; both entries of `@sqlrooms/duckdb` re-export it.

Use `@sqlrooms/duckdb/core` in hosts that do not render React, such as a Vue
app, a worker or a Node tool, together with `@sqlrooms/room-store/core`. This
example runs on a browser page: the Wasm connector starts its own Web Worker,
which needs `window`:

```ts
import {
  BaseRoomStoreState,
  createBaseRoomSlice,
  createVanillaRoomStore,
} from '@sqlrooms/room-store/core';
import {
  createDuckDbSlice,
  createWasmDuckDbConnector,
  DuckDbSliceState,
} from '@sqlrooms/duckdb/core';

type RoomState = BaseRoomStoreState & DuckDbSliceState;

const roomStore = createVanillaRoomStore<RoomState>((set, get, store) => ({
  ...createBaseRoomSlice()(set, get, store),
  ...createDuckDbSlice({connector: createWasmDuckDbConnector()})(
    set,
    get,
    store,
  ),
}));

const connector = await roomStore.getState().db.getConnector();
const result = await connector.query('SELECT 42 AS answer');
```

Other hosts need another connector, and bundling does not change that:

- In Node, pass `createNodeDuckDbConnector()` from `@sqlrooms/duckdb-node`.
- In a Web Worker, use a connector that does not start a worker of its own,
  such as `createWebSocketDuckDbConnector()`.

There is no `window` in either, so the room is not initialized automatically:
run `await roomStore.getState().room.initialize()` before relying on the DuckDB
commands (see `createVanillaRoomStore()` in `@sqlrooms/room-store`).

`react` is an optional peer dependency, so it is not installed for apps that
only import `/core`. Like the root, `/core` targets bundlers and transpilers:
its re-exports are extensionless, so native Node ESM cannot load it directly
yet. TypeScript projects on `moduleResolution: "node"`, which ignores `exports`
maps, find its types through a `typesVersions` entry. Import from the root or
from `/core`, not from files under `dist/`: those deep imports still resolve
through a `./dist/*` passthrough in the package's `exports` map, but they are
not public API and the passthrough will be removed in a future major release.

## Tailwind CSS

Import this package’s source entry in your app’s main CSS, alongside the SQLRooms
theme preset. It includes sources from transitive SQLRooms dependencies under pnpm.

```css
@import '@sqlrooms/ui/tailwind-preset.css';
@import '@sqlrooms/duckdb/tailwind.css';
```

See the [Tailwind setup guide](https://sqlrooms.org/getting-started#configure-tailwind-css)
for package selection, workspace development, and migration details.
