# @sqlrooms/db

DuckDB-centered orchestration for SQLRooms multi-database execution.

Most applications receive this slice through `createRoomShellSlice()`. Use
`createDbSlice()` directly when building a custom room store or connector host.

## Purpose

- Keep DuckDB as the core runtime for SQL execution DAG semantics.
- Register and route connector execution for external engines.
- Aggregate connector catalogs/schemas into one explorer view.
- Materialize non-DuckDB results into core DuckDB with a configurable policy.

## Basic setup

```ts
import {createDbSlice} from '@sqlrooms/db';
import {createBaseRoomSlice, createRoomStore} from '@sqlrooms/room-store';

const {roomStore} = createRoomStore((set, get, store) => ({
  ...createBaseRoomSlice()(set, get, store),
  ...createDbSlice()(set, get, store),
}));

await roomStore.getState().db.initialize();

const result = await roomStore.getState().db.connectors.runQuery({
  sql: 'select 42 as answer',
  queryType: 'arrow',
});
```

The core DuckDB connection is registered automatically. Existing DuckDB APIs,
including `useSql()` and `useDataTable()`, are re-exported from this package.

## Add an external connection

A direct connector runs in the current JavaScript runtime. A bridge delegates
execution to a server when a driver cannot run in the browser.

```ts
import {createHttpDbBridge} from '@sqlrooms/db';

const {db} = roomStore.getState();

db.connectors.registerBridge(createHttpDbBridge({id: 'server', baseUrl: '/'}));
db.connectors.registerConnection({
  id: 'warehouse',
  engineId: 'postgres',
  title: 'Warehouse',
  runtimeSupport: 'server',
  requiresBridge: true,
  bridgeId: 'server',
});

const result = await db.connectors.runQuery({
  connectionId: 'warehouse',
  sql: 'select * from orders',
  queryType: 'arrow',
  materialize: true,
  materializedName: 'orders',
});
```

Arrow results from external connections are materialized into core DuckDB by
default, allowing downstream SQLRooms features to query them through one local
execution graph. Set `materialize: false` when the caller will consume the
returned Arrow table directly.

Queries on the core connection are materialized only with `materialize: true`.
The SQL must then be a single read-only query; anything else is rejected. A
`PIVOT` without an `IN` list is also rejected if it contains a word such as
`delete` anywhere, because DuckDB cannot serialize it for a full check.

Use `registerConnector(connectionId, connector)` instead of a bridge when the
connector implements `DbConnector` in the current runtime. A registered
connector is bound to the definition it was built from: when
`registerConnection()` changes that definition, the cached connector is dropped
and the host must register a new one before direct queries run again. Connectors
dropped by `registerConnection()`, `removeConnection()` or a replacing
`registerConnector()` are destroyed once their in-flight queries finish.

## Connection ownership and availability

`db.config.connections` is the canonical registry of all connection definitions,
including connections with unavailable drivers. Initialize it through
`createDbSlice({config: {connections}})` and edit it with
`db.connectors.registerConnection()` / `removeConnection()`.
`registerConnection()` throws when asked to replace a core connection with a
non-core definition. `listConnections()` returns all definitions, including core DuckDB. Settings UI
and persistence consume this same registry; there is no separate settings copy.

Pass runtime driver diagnostics to `createDbSlice({diagnostics})`, or update them
with `db.connectors.setDiagnostics(diagnostics)`. The exported
`ConnectorDriverDiagnostic` schema describes availability and installation guidance.
Diagnostics live at `db.connectors.diagnostics`, separate from connection config.

`isConnectionAvailable(connection, diagnostics)` checks driver availability by
connection ID and engine ID. A missing diagnostic allows execution; core DuckDB
is always available. Unavailable connections remain configured, but `runQuery()`
rejects them, `testConnection()` returns false, and `listCatalog()` skips them.
Use the same helper when deriving connection options in execution UI. This check
does not replace registering a connector/bridge or testing actual connectivity.

Connection config can contain credentials. Hosts should redact it before adding
it to browser persistence or shared workspace state.

## Notes

- This package is intentionally additive and keeps `@sqlrooms/duckdb` APIs intact.
- Default materialization strategy is strict ephemeral attached database mode.
- `@sqlrooms/db/bridge` and `@sqlrooms/db/connectors/duckdb` are supported
  focused entry points for hosts that do not need the complete root export.

HTTP bridges accept explicit authorization through the existing `headers` option.
Bridge fetches reject redirects so credentials and query payloads stay on the
configured endpoint.

## Tailwind CSS

Import this package’s source entry in your app’s main CSS, alongside the SQLRooms
theme preset. It includes sources from transitive SQLRooms dependencies under pnpm.

```css
@import '@sqlrooms/ui/tailwind-preset.css';
@import '@sqlrooms/db/tailwind.css';
```

See the [Tailwind setup guide](https://sqlrooms.org/getting-started#configure-tailwind-css)
for package selection, workspace development, and migration details.
