Main SQLRooms application shell and default Room slice composition.

`@sqlrooms/room-shell` bundles:

- base room lifecycle (`room-store`)
- DuckDB slice (`@sqlrooms/duckdb`)
- layout slice (`@sqlrooms/layout`)
- React shell UI (`RoomShell`, sidebar/layout/loading components)

Use this package as the default entry point for most SQLRooms apps.

## Installation

```bash
npm install @sqlrooms/room-shell @sqlrooms/duckdb @sqlrooms/ui
```

## Quick start

```tsx
import {
  createRoomShellSlice,
  createRoomStore,
  RoomShell,
  RoomShellSliceState,
} from '@sqlrooms/room-shell';
import {DatabaseIcon} from 'lucide-react';

function DataPanel() {
  return <div className="p-2">Data panel</div>;
}

function MainPanel() {
  return <div className="p-2">Main panel</div>;
}

type RoomState = RoomShellSliceState;

export const {roomStore, useRoomStore} = createRoomStore<RoomState>(
  (set, get, store) => ({
    ...createRoomShellSlice({
      config: {
        title: 'My SQLRooms App',
        dataSources: [
          {
            type: 'url',
            tableName: 'earthquakes',
            url: 'https://huggingface.co/datasets/sqlrooms/earthquakes/resolve/main/earthquakes.parquet',
          },
        ],
      },
      layout: {
        config: {
          type: 'split',
          direction: 'row',
          children: [{type: 'panel', id: 'data', defaultSize: '28%'}, 'main'],
        },
        panels: {
          data: {
            title: 'Data',
            icon: DatabaseIcon,
            component: DataPanel,
          },
          main: {
            title: 'Main',
            icon: () => null,
            component: MainPanel,
          },
        },
      },
    })(set, get, store),
  }),
);

export function App() {
  return (
    <RoomShell roomStore={roomStore} className="h-screen">
      <RoomShell.Sidebar />
      <RoomShell.LayoutComposer />
      <RoomShell.LoadingProgress />
      <RoomShell.CommandPalette />
    </RoomShell>
  );
}
```

## URL data sources

A `url` data source is downloaded in the browser and then loaded into DuckDB.

- The URL's extension selects the reader, as for local files. With the browser
  (WASM) connector, a query string or fragment is ignored, and a URL without an
  extension (e.g. `https://api.example.com/export`) is loaded with a reader
  picked from the response `Content-Type` or the first bytes, unless
  `loadOptions.method` names a reader (see `detectFileFormat` in
  `@sqlrooms/duckdb`).
- If the download or load fails, `roomFilesProgress[url]` gets
  `{status: 'error', message}` and `dataSourceStates[tableName]` gets
  `{status: 'ERROR', message}`. The message says whether the server blocked the
  request (CORS) or was unreachable, denied access (401/403), did not find the
  file (404), or failed to load the file.

### Data source status

`dataSourceStates[tableName].status` follows the table's current source (file,
URL or SQL), not just whether a table with that name exists:

- A source whose table already exists when it is first seen, for example from an
  earlier session, starts `READY`; otherwise it starts `PENDING` and is loaded.
- Only a load of the current source sets `READY` or `ERROR`. If the source is
  replaced while it loads, the old load's result is ignored and does not
  overwrite the replacement's table.
- A failed source stays `ERROR`, with its message, even while an older table
  with its name still exists and other tables load. `areDatasetsReady()` stays
  `false` meanwhile.
- Adding a source with `addDataSource` loads it, even if it loaded or failed
  before, unless that same file or URL is still loading into the table. A
  successful load replaces the table and clears an earlier error; a failed one
  keeps the old table. Set `loadOptions.replace` to `false` to keep an existing
  table instead of replacing it.

## DuckDB extensions

A room can list the DuckDB extensions it needs in `config.extensions`. They are
loaded into the whole database when the room is initialized, before data source
queries run, so SQL cells and charts can use them too:

```ts
await room.addExtension({name: 'h3', repository: 'community'});
// Saved as config.extensions: [{name: 'h3', repository: 'community'}]
room.removeExtension('h3');
```

Agents and the command palette can use the `room.add-extension` and
`room.remove-extension` commands.

If an extension of a saved room cannot be loaded, the room still opens. The
reason is stored in `room.extensionErrors` and `RoomShell` shows a warning. After
`setConfig`, new extensions are loaded before the next data source query runs.

### Allowed repositories

Extensions are native code, and the list may come from a room file or an agent.
A room therefore only saves a repository label, never a URL, and the app decides
what each label stands for:

```ts
createRoomShellSlice({
  extensionRepositories: {
    core: {allow: 'all'},
    community: {allow: ['h3']},
    // DuckDB 2.0+: a repository with its own signing key, see below
    acme: {registeredName: 'extensions.acme.com', allow: 'all'},
    // A mirror of extensions signed by DuckDB
    mirror: {url: 'https://mirror.acme.com', allow: ['spatial']},
  },
});
```

By default, all core and community extensions are allowed on the sandboxed WASM
connector, and none on other connectors. Passing `extensionRepositories` replaces
these defaults. On a DuckDB server an extension has the server's privileges, so
allow extensions there by name: some community extensions can run shell commands.

To host your own extensions:

- **DuckDB 2.0+:** the app registers the repository and its signing key on the
  database with [`CREATE EXTENSION REPOSITORY`](https://duckdb.org/docs/2.0/extensions/extension_repositories.html),
  then uses that name as `registeredName`. SQLRooms does not register it for you.
- **Older versions, including the bundled DuckDB-WASM:** use `url`. DuckDB only
  accepts extensions signed with its own keys, unless you turn on
  `allow_unsigned_extensions`, which turns off signature checks for every
  extension.
- **Browser:** the server must allow cross-origin requests (CORS) and host WASM
  builds for your DuckDB version.

## Common room actions

```tsx
import {useRoomStore} from './store';
import {Button} from '@sqlrooms/ui';

function RoomActions() {
  const setRoomTitle = useRoomStore((state) => state.room.setRoomTitle);
  const addDataSource = useRoomStore((state) => state.room.addDataSource);
  const removeDataSource = useRoomStore((state) => state.room.removeDataSource);
  const addRoomFile = useRoomStore((state) => state.room.addRoomFile);

  return (
    <div className="flex gap-2">
      <Button onClick={() => setRoomTitle('Updated title')}>Rename room</Button>
      <Button
        onClick={() =>
          void addDataSource({
            type: 'sql',
            tableName: 'top_quakes',
            sqlQuery:
              'SELECT * FROM earthquakes ORDER BY Magnitude DESC LIMIT 100',
          })
        }
      >
        Add SQL data source
      </Button>
      <Button onClick={() => void removeDataSource('top_quakes')}>
        Remove SQL data source
      </Button>
      <Button
        onClick={async () => {
          const file = new File(['id,name\n1,Alice'], 'people.csv', {
            type: 'text/csv',
          });
          await addRoomFile(file);
        }}
      >
        Add file
      </Button>
    </div>
  );
}
```

## Hiding internal tables

Apps sometimes keep tables that users should not pick from, such as a staging
table for a pending replacement. Pass a table filter to the DuckDB slice through
`createDbProps.duckDb`. It receives the default filter, which hides
`__sqlrooms*` names and DuckDB's `temp` database, as its third argument; build
on it so that hiding is kept:

```ts
createRoomShellSlice({
  // ...
  createDbProps: {
    duckDb: {
      loadTableSchemasFilter: (table, metadata, defaultFilter) =>
        defaultFilter(table, metadata) && !table.table.startsWith('staging_'),
    },
  },
})(set, get, store);
```

Matching tables disappear from `db.tables` and the data source panel after the
next schema refresh, but stay queryable by SQL. Use `loadSchemaCatalogFilter`
only to hide whole schemas or databases; see
[`@sqlrooms/duckdb`](../duckdb/README.md#table-visibility-and-catalog-inspection).

Unlike a temp table, a hidden table is not dropped for you. In a file-backed
database it survives a crash or reload, keeps its name, and is hard to spot
because it is hidden. Create it with `CREATE OR REPLACE`, and drop leftovers on
startup.

## Persistence

Use `persistSliceConfigs` with schemas:

```tsx
import {
  BaseRoomConfig,
  LayoutConfig,
  createRoomStore,
  persistSliceConfigs,
} from '@sqlrooms/room-shell';

const persistence = {
  name: 'my-room-storage',
  sliceConfigSchemas: {
    room: BaseRoomConfig,
    layout: LayoutConfig,
  },
};

createRoomStore(
  persistSliceConfigs(persistence, (set, get, store) => ({
    // compose slices here
  })),
);
```

For host-owned storage such as DuckDB-backed project files, prefer
`createRoomStorePersistence` alongside these schema helpers. It is the default
room-store integration for explicit hydration, dirty tracking, save scheduling,
final flush, and save status without repeating Zustand subscription and
saved-snapshot wiring in every app.

Use `createPersistenceController` directly only for lower-level integrations that
need the same save policy outside a Zustand room store.

## Guarded command invocation

`@sqlrooms/room-shell` re-exports `invokeCommandWithPolicy()`,
`createCommandCliAdapter()`, and `createCommandMcpAdapter()` from
`@sqlrooms/room-store`. External and agent-facing integrations must use these
guarded APIs rather than invoking commands directly. They re-check command
availability and require explicit confirmation for high-risk or
confirmation-gated commands. See the
[room-store command guide](../room-store/README.md#guarded-command-invocation)
for usage and fail-closed semantics.

## Related packages

- `@sqlrooms/sql-editor`
- `@sqlrooms/ai`
- `@sqlrooms/mosaic`
- `@sqlrooms/vega`

## DuckDB workspace persistence

`createDuckDbPersistStorage<T>(connector, {namespace})` adapts a DuckDB connector
for `persistSliceConfigs`. The default metadata namespace is `__sqlrooms`; an
alternate application can supply its own namespace. The server must create that
namespace. Storage provides `controller`, `flush()` and `completeHydration(state)`.
Call `completeHydration` only after schema validation, merge and application
initialization succeed. Until then, writes are suppressed so an unsupported or
failed restore cannot overwrite saved metadata. Subscribe to the controller with
its listener API; `getState()` returns a copy and is not a React snapshot getter.
A host that replaces or closes the adapter must call `dispose()` to remove its
browser lifecycle handlers.
A managed close must flush and check `error`, `dirty` and `saving` before claiming
persistence succeeded.
The adapter requests a browser unload warning while changes are dirty or saving.
Flushing when the page becomes hidden is best effort; browser shutdown cannot
guarantee completion of asynchronous writes. Explicit close and reload flows must
await `flush()` and stay open if it rejects. Failed metadata table initialization
is retried on the next load, save, or removal.

## Tailwind CSS

Import this package’s source entry in your app’s main CSS, alongside the SQLRooms
theme preset. It includes sources from transitive SQLRooms dependencies under pnpm.

```css
@import '@sqlrooms/ui/tailwind-preset.css';
@import '@sqlrooms/room-shell/tailwind.css';
```

See the [Tailwind setup guide](https://sqlrooms.org/getting-started#configure-tailwind-css)
for package selection, workspace development, and migration details.
