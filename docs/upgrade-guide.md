---
outline: 2
---

# Upgrade Guide

This document provides detailed guidance for upgrading between different versions of SQLRooms packages. Each section outlines breaking changes, required code modifications, and implementation examples to ensure a smooth upgrade process.

When upgrading, please follow the version-specific instructions below that apply to your project. If you encounter any issues during the upgrade process, please refer to our [GitHub issues](https://github.com/sqlrooms/sqlrooms/issues) or contact support.

## 0.30.0 (upcoming)

### `@sqlrooms/duckdb`: resolvers must support `exports` maps

`@sqlrooms/duckdb` now imports `@sqlrooms/room-store/core` and
`@sqlrooms/utils/core`, the new React-free entry points, which exist only in
those packages' `exports` maps. Node, current bundlers and Jest 28 or later
resolve them; tools that ignore `exports` maps, such as webpack 4, do not.
`@sqlrooms/ai` and `@sqlrooms/documents` already require this for their own
subpath imports.

### Tailwind source discovery with pnpm

Keep the theme preset import and add a `tailwind.css` import for each public
SQLRooms UI package your app uses directly:

```css
@import '@sqlrooms/ui/tailwind-preset.css';
@import '@sqlrooms/sql-editor/tailwind.css';
@import '@sqlrooms/room-shell/tailwind.css';
```

These entries compose transitive sources, including `schema-tree` through
`sql-editor`. Remove SQLRooms-specific `@source` globs into `node_modules` or the
monorepo’s packages directory. Keep source declarations for your own app or other
libraries. Once all entry packages use this release, remove direct dependencies
added solely as CSS workarounds (for example, `@sqlrooms/schema-tree` if you do not
import it yourself). Upgrade SQLRooms packages together so dependency CSS entries
are available throughout the graph. Old source scans remain compatible, but are
redundant after migration. Existing JavaScript imports are unchanged.

This integration requires Tailwind 4.1.18 or later and works with published and
workspace packages. Theme variables and consumer utility overrides retain their
existing cascade. SSR does not gain JavaScript-side CSS imports. See the
[Tailwind setup guide](./getting-started#configure-tailwind-css) for custom themes
and package-level CSS pruning.

Schema tree rows now use a `1.375rem` minimum height instead of a fixed 22px
height. At the default font size they remain 22px and grow with larger text.
`BaseTreeNode.className` applies to the outer row; explicit height utilities can
still set a fixed height. For heights below the default minimum, also override
the minimum (for example, `min-h-0 h-4`).

### `@sqlrooms/duckdb`: Wasm connector rejects `temp: true` (breaking)

With the Wasm connector, `loadFile`, `loadObjects` and `db.createTableFromQuery`
now throw on `temp: true`, because each query runs on its own connection and
DuckDB temp tables are per-connection. Create a regular table instead and hide
it with `loadTableSchemasFilter`/`loadSchemaCatalogFilter`. If you read a temp
table only through Mosaic, create it with
`connector.getConnection().query('CREATE TEMP TABLE ...')`.

### `@sqlrooms/mosaic`: pre-aggregate tables default to `__sqlrooms_mosaic`

When `createMosaicSlice()` is backed by the room's DuckDB slice, Mosaic's
`preagg_*` cache tables are now written to the `__sqlrooms_mosaic` schema
(`DEFAULT_MOSAIC_PREAGG_SCHEMA`) instead of `mosaic`. The default
`@sqlrooms/duckdb` filters hide that schema, so the tables no longer appear in
`db.tables` or `db.schemaTrees`. A caller-supplied `coordinator` and an explicit
`preagg.schema` are unchanged.

To keep the previous schema:

```ts
createMosaicSlice({preagg: {schema: 'mosaic'}});
```

If you pass your own `loadTableSchemasFilter` or `loadSchemaCatalogFilter`, it
replaces the default filter. A filter that hides the `mosaic` schema by name
must now also hide `__sqlrooms_mosaic`, or call `defaultLoadTableSchemasFilter`
/ `defaultLoadSchemaCatalogFilter` first.

In a persistent database (OPFS or a file on disk), the old `mosaic.preagg_*`
tables are no longer used, but they stay in the file and still appear in
`db.tables`. Skip this cleanup if you kept `preagg: {schema: 'mosaic'}`: Mosaic
still uses those tables.

To remove them, first check that the schema holds nothing else. Mosaic names
its cache tables `preagg_` followed by a hexadecimal hash. This query lists
every other table and view of the schema in the current database, and must
return no rows:

```sql
SELECT table_name, table_type FROM information_schema.tables
WHERE table_catalog = current_database()
  AND table_schema = 'mosaic'
  AND NOT (table_type = 'BASE TABLE'
           AND regexp_full_match(table_name, 'preagg_[0-9a-f]{1,8}'));
```

Then drop the schema. `CASCADE` also drops any macros, sequences and types
defined in it:

```sql
DROP SCHEMA IF EXISTS mosaic CASCADE;
```

### `@sqlrooms/duckdb`, `@sqlrooms/ai`, `@sqlrooms/mcp`: one hidden-name check

The data source panel, `db.tables` and the agent table tools now share
`isHiddenCatalogName` from `@sqlrooms/duckdb`: any database, schema or table
whose name starts with `__sqlrooms` (now ignoring case), and DuckDB's `temp`
database, is hidden. Previously `list_tables` in `@sqlrooms/ai` hid only schemas
starting with `__sqlrooms_`, so with a custom or `null` table filter it could list
`__sqlrooms*` tables and databases, `read_table_schema` could read them, and the
table context in the default AI instructions could include them.

For an app's own hidden tables, use a schema named with `HIDDEN_APP_SCHEMA_PREFIX`
(`__sqlrooms_app_`), for example `__sqlrooms_app_myapp`.

### `@sqlrooms/duckdb`: schema filters receive the default filter

`loadTableSchemasFilter` and `loadSchemaCatalogFilter` on `createDuckDbSlice`
now get the default filter as a third argument, so a custom filter can keep the
default hiding: `(table, metadata, defaultFilter) => defaultFilter(table, metadata) && ...`.
The catalog filter's default applies your `loadTableSchemasFilter` to table
entries, so a catalog filter no longer needs to repeat its table rules.
If you pass a function that has its own optional third parameter directly,
wrap it so it only gets the first two arguments, for example
`(table, metadata) => myFilter(table, metadata)`.

### `@sqlrooms/layout-config` and `@sqlrooms/sql-editor-config` removed (breaking)

Both schema packages are now part of other packages. If you depend on them directly,
replace them in your dependencies with `@sqlrooms/room-config` or
`@sqlrooms/sql-editor`, and update the imports. The exported names are the same:

| Before                        | After                                                   |
| ----------------------------- | ------------------------------------------------------- |
| `@sqlrooms/layout-config`     | `@sqlrooms/room-config`                                 |
| `@sqlrooms/sql-editor-config` | `@sqlrooms/sql-editor/config` or `@sqlrooms/sql-editor` |

`@sqlrooms/sql-editor/config` doesn't load React. Persisted state is unchanged.

### `@sqlrooms/documents`: blocks no longer lose content (breaking types)

Reading a task list used to return only its first task, and code blocks, tables
and blockquotes were missing from `getBlocks()` and the document commands. Two
changes to `BlockDocumentBlock` fix this:

- **`todo`:** a list with several tasks has `items: [{checked, text}]` instead of
  `checked` and `text`, which are now optional in the type. A single task still
  uses `checked` and `text`, and existing input keeps working.
- **`unsupported`:** new block type for text content that the other types would
  lose part of. It has the Tiptap `nodeType` and the complete `node`. Nested
  lists, lists with paragraph IDs, ordered lists with custom numbering or a
  start other than 1, and headings below level 3 are
  now read this way too, so `update-block` rejects them instead of dropping
  content.

If you switch over `block.type`, handle `unsupported`. If you read `todo` blocks,
check `items` first. Saved documents do not need migrating.

### Experimental Loro sync removed (breaking)

SQLRooms no longer includes the experimental Loro sync path. **There is no
built-in replacement for shared editing in this release.**
[#1134](https://github.com/sqlrooms/sqlrooms/issues/1134) tracks its successor.
Local editing, workspace persistence and the DuckDB WebSocket connector are
unchanged.

| Removed                                                               | What to do                                            |
| --------------------------------------------------------------------- | ----------------------------------------------------- |
| `@sqlrooms/crdt`, including `@sqlrooms/crdt/documents`                | Stay on 0.29, or own the Loro integration in your app |
| `@sqlrooms/documents/crdt` and `createDocumentsCrdtMirror()`          | As above                                              |
| `@sqlrooms/canvas/crdt` and `createCanvasCrdtMirror()`                | Remove the import and persist the canvas locally      |
| `sqlrooms --experimental-sync` and `--sync`                           | Remove the flag; it now exits with an error           |
| `sync_enabled`, `allow_client_snapshots` and `sync_storage` in Python | Remove the argument                                   |
| `crdt-join` and `crdt-snapshot` WebSocket messages                    | None; the server replies with an error                |
| The `sync` and `canvas-sync` examples                                 | See `canvas` and `query-websocket`                    |

If a CRDT mirror was your app's only storage, edits are lost on reload once you
remove it. Add the slices your app needs to `sliceConfigSchemas` in
`persistSliceConfigs()`:

- **Canvas:** `canvas: CanvasSliceConfig` and `cells: CellsSliceConfig`. Cell
  content lives in the `cells` slice, and the canvas skips nodes whose cell is
  missing.
- **Documents:** `markdownDocuments: MarkdownDocumentsSliceConfig`,
  `blockDocuments: BlockDocumentsSliceConfig` and
  `artifacts: ArtifactsSliceConfig`, for the ones you use.

If you pass your own `partialize` or `merge`, update those callbacks to save and
restore the added slices too. They replace the generated ones, so adding a schema
alone has no effect.

`@sqlrooms/crdt` also turned off Immer's auto-freeze for the whole page. Without
it, state produced by Immer is frozen again, so code that mutates store state
directly will throw. Update state through slice actions or `produce()`.

#### Recover work from sync snapshots

The CLI saved synced documents to the regular workspace state as well, so most
workspaces reopen with their content. Work can exist only in a snapshot if a
session ended before the workspace was saved, or if an app used
`@sqlrooms/crdt` as its only storage.

Upgrading does not read, change or delete `sync_rooms` tables or browser data.
Stop SQLRooms, back up your files, and export the snapshots at any time:

1. Save this as `export_sync_snapshots.py`:

   ```python
   import json, pathlib, sys
   import duckdb
   from loro import LoroDoc

   source, output = map(pathlib.Path, sys.argv[1:3])
   output.mkdir(parents=True, exist_ok=True)
   if source.suffix == ".loro":
       snapshots = [(source.stem, source.read_bytes())]
   else:
       snapshots = []
       with duckdb.connect(str(source), read_only=True) as db:
           tables = db.execute(
               "SELECT schema_name FROM duckdb_tables() WHERE table_name = 'sync_rooms'"
           ).fetchall()
           for (schema,) in tables:
               name = schema.replace('"', '""')
               snapshots += db.execute(
                   f'SELECT room_id, snapshot FROM "{name}".sync_rooms'
               ).fetchall()
   for index, (room, data) in enumerate(snapshots):
       doc = LoroDoc()
       doc.import_(data)
       target = output / f"{source.stem}-{index}.json"
       content = {"room": room, "state": doc.get_deep_value()}
       with target.open("x", encoding="utf-8") as file:  # Never overwrite an export
           json.dump(content, file, indent=2, ensure_ascii=False)
       print(f"{room} -> {target}")
   if not snapshots:
       print("No sync snapshots found")
   ```

2. Run it on the workspace database. If you used `--meta-db`, run it on that file
   instead:

   ```sh
   uv run --no-project --with 'duckdb>=2,<2.1' --with 'loro>=1.10,<2' \
     python export_sync_snapshots.py workspace.duckdb recovered
   ```

3. Copy what you need from the JSON files into a new document. In CLI snapshots,
   `state.documentState` holds `markdownDocuments` (each with its `markdown`
   body), `blockDocuments` (Tiptap JSON) and `artifacts` (titles).

Each browser also kept its own copy in IndexedDB. To export it, open the same
address and port you used before, then run this in the browser console. If your app
passed `dbName` or `storeName` to `createIndexedDbDocStorage()`, change the first
two lines to match:

```js
const dbName = 'sqlrooms-crdt';
const storeName = 'docs';
const databases = await indexedDB.databases();
if (!databases.some(({name}) => name === dbName)) {
  throw new Error('No sync snapshots in this browser');
}
const done = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
const db = await done(indexedDB.open(dbName));
const store = db.transaction(storeName).objectStore(storeName);
const [keys, values] = await Promise.all([
  done(store.getAllKeys()),
  done(store.getAll()),
]);
db.close();
keys.forEach((key, index) => {
  // Some older snapshots were stored as base64 text.
  const value = values[index];
  const bytes =
    typeof value === 'string'
      ? Uint8Array.from(atob(value), (char) => char.charCodeAt(0))
      : value;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([bytes]));
  link.download = `${String(key).replace(/[^\w.-]+/g, '_')}.loro`;
  link.click();
});
```

Run the script on each downloaded `.loro` file; they can share one output folder. If your app used
`createLocalStorageDocStorage()`, its snapshot is a base64 string under the key
you chose; decode it to a `.loro` file first. Snapshots from in-memory servers
are not recoverable from the server after it stops.

### `@sqlrooms/kepler` moved to `@kepler.gl/sqlrooms` (breaking)

The Kepler.gl integration now lives in the
[kepler.gl repository](https://github.com/keplergl/kepler.gl/tree/master/src/sqlrooms)
and is published as `@kepler.gl/sqlrooms`. `@sqlrooms/kepler` and
`@sqlrooms/kepler-config` have been removed from this repository. Versions already
on npm stay available but are deprecated and will not receive further updates.

Swap the dependency and update imports:

```bash
npm uninstall @sqlrooms/kepler @sqlrooms/kepler-config
npm install @kepler.gl/sqlrooms
```

```ts
// Before
import {createKeplerSlice, KeplerMapContainer} from '@sqlrooms/kepler';
import {KeplerSliceConfig} from '@sqlrooms/kepler-config';

// After
import {createKeplerSlice, KeplerMapContainer} from '@kepler.gl/sqlrooms';
import {KeplerSliceConfig} from '@kepler.gl/sqlrooms/config';
```

The exported API is the same, with one type fix: `kepler.addConfigToMap(mapId,
config)` now takes the saved Kepler config, `NonNullable<KeplerMapSchema['config']>`,
instead of a whole `KeplerMapSchema` map entry. The function always parsed its
argument as a saved config, so pass `map.config` rather than `map`, and skip maps
whose `config` is undefined:

```ts
if (map.config) {
  kepler.addConfigToMap(map.id, map.config);
}
```

`@kepler.gl/sqlrooms` pins exact versions of `@sqlrooms/room-shell`,
`@sqlrooms/ui`, `@sqlrooms/duckdb-core`, and `@sqlrooms/s3-browser`. For example,
3.3.0-alpha.19 pins all four to `0.29.0`. Install every `@sqlrooms/*` package at
that same version. Otherwise npm installs a second copy inside
`@kepler.gl/sqlrooms`, and the app and Kepler end up with separate room stores.
Check the pins for the version you install, for example
`npm view @kepler.gl/sqlrooms@3.3.0-alpha.19 dependencies`.

Update your Tailwind CSS too, or the build fails or misses Kepler's classes.
`@kepler.gl/sqlrooms` has no `tailwind.css` entry, so add its `dist` folder as a
source.

If you import `@sqlrooms/kepler/tailwind.css`, replace that import. Import the
`@sqlrooms/room-shell` entry directly, because the old one included it:

```css
/* Before */
@import '@sqlrooms/kepler/tailwind.css';

/* After */
@import '@sqlrooms/room-shell/tailwind.css';
@source '../node_modules/@kepler.gl/sqlrooms/dist/';
```

The old entry also covered `@sqlrooms/s3-browser`. If you render `KeplerS3Browser`,
install `@sqlrooms/s3-browser` directly and add its `dist` folder as a source too:

```css
@source '../node_modules/@sqlrooms/s3-browser/dist/';
```

The `tailwind.css` entries were added after `0.29.0`. With that version, or if you
already scan `@sqlrooms/*/dist/`, add the new package next to that source:

```css
@source '../node_modules/@sqlrooms/*/dist/';
@source '../node_modules/@kepler.gl/sqlrooms/dist/';
```

`@source` paths are relative to the stylesheet. The example assumes it is at
`src/index.css`; adjust the `../` prefix if yours lives elsewhere.

### `@sqlrooms/s3-browser` and `@sqlrooms/s3-browser-config` removed (breaking)

Both packages are no longer maintained and are not part of new SQLRooms releases.
There is no direct replacement. Published versions stay available on npm, but they
depend on the SQLRooms version they were released with. To use them with newer
versions, copy the
[components](https://github.com/sqlrooms/sqlrooms/tree/v0.29.0/packages/s3-browser/src)
and [schemas](https://github.com/sqlrooms/sqlrooms/tree/v0.29.0/packages/s3-browser-config/src)
you need into your app.

`@kepler.gl/sqlrooms` versions up to at least 3.3.0-alpha.48 still need
`@sqlrooms/s3-browser`. With those, keep all `@sqlrooms/*` packages at `0.29.0`.

### `@sqlrooms/room-shell`: failed data sources keep their status

A schema refresh no longer marks every data source whose table exists as
`READY`. That used to hide a failed replacement while the previous table was
still there, so `areDatasetsReady()` could return `true` after a failed load.
Now only a load of the table's current source sets `READY` or `ERROR`. Sources
with no status yet still start `READY` when their table already exists.

If your code relied on a schema refresh to mark a source ready after loading its
table yourself, set the status explicitly, for example with
`addDataSource(dataSource, DataSourceStatus.READY)`. Adding a file or URL source
with `addDataSource` now downloads it again even if it loaded or failed before,
unless the same file or URL is still loading into that table.

File and URL sources now replace an existing table when they load; before, the
old table was silently kept unless `loadOptions.replace` was `true`. Set
`loadOptions.replace` to `false` to keep the old behavior. During room
initialization, a source whose table already exists is not loaded again. This
includes SQL sources, whose query could previously run again at startup.

## 0.29.0

### `@sqlrooms/documents`: canonical document names (breaking)

The prerelease document APIs now distinguish structured block documents from
Markdown documents. Block documents use the `block-document` artifact type
and `block-document.*` command IDs. Markdown artifacts and embedded Markdown
blocks use `markdown-document`, with `markdown-document.*` command IDs.

Update Markdown imports, selectors, persistence schemas, artifact registries,
and command callers:

| Previous API or key                                 | Replacement                                                         |
| --------------------------------------------------- | ------------------------------------------------------------------- |
| `createDocumentsSlice`                              | `createMarkdownDocumentsSlice`                                      |
| `createDefaultDocumentsConfig`                      | `createDefaultMarkdownDocumentsConfig`                              |
| `DocumentsSliceConfig` / `DocumentsSliceConfigType` | `MarkdownDocumentsSliceConfig` / `MarkdownDocumentsSliceConfigType` |
| `DocumentsSliceState`                               | `MarkdownDocumentsSliceState`                                       |
| `CreateDocumentsSliceProps`                         | `CreateMarkdownDocumentsSliceProps`                                 |
| `useStoreWithDocuments`                             | `useStoreWithMarkdownDocuments`                                     |
| `state.documents`                                   | `state.markdownDocuments`                                           |
| `createMarkdownCommands`                            | `createMarkdownDocumentCommands`                                    |
| `markdown.*` command IDs                            | `markdown-document.*` command IDs                                   |
| `markdown` artifact and embedded block type         | `markdown-document`                                                 |
| `buildKnowledgeIndex({documents, artifacts})`       | `buildKnowledgeIndex({markdownDocuments, artifacts})`               |

Persist `MarkdownDocumentsSliceConfig` under the `markdownDocuments` key.
`DocumentAsset` remains shared by both document families and keeps its name.

`createBlockDocumentCommands()` and `createPythonBlockCommands()` no longer
accept `artifactType`, `artifactLabel`, or `commandNamespace`. Remove those
options and use the canonical `block-document` type and `block-document.*`
IDs. Keep product-specific labels in the artifact registry; `commandGroup`
remains available for UI grouping. The block-document command factory also
retains `defaultTitle`.

`createBlockDocumentCommandIds()` no longer accepts a namespace argument.
`createBlockDocumentCommandAiAdapter()` no longer accepts
`isBlockDocumentArtifact`.

#### Persisted workspace data

The CLI migrates local workspace snapshots from `documents` to
`markdownDocuments` before schema validation, preserving Markdown bodies and
owned assets. When both keys exist, it retains disjoint records and gives
canonical records precedence for overlapping IDs. It also normalizes legacy
`markdown` artifact and embedded block types to `markdown-document` and keeps
its existing local `document`/`worksheet` migration to the appropriate family.

Applications that persist their own workspaces must perform the equivalent
migration before parsing with the new schema; the package schema does not
rename the outer slice key automatically. Preserve both the Markdown content
and the document-owned asset map when moving each record.

Saved AI context is not migrated. Reset saved sessions when upgrading; this does
not replace the local workspace migration above.

### `@sqlrooms/artifacts`: artifact AI sessions use pure many-to-many associations (breaking)

The prerelease-only one-to-one `artifactAi.aiSessionArtifacts` map,
`artifactCreators` map, and provenance-bearing link shape were removed.
`artifactAi.sessionArtifactLinks` is now the only persisted and runtime
representation of relationships between AI sessions and artifacts:

```ts
type ArtifactSessionLink = {
  sessionId: string;
  artifactId: string;
  linkedAt: number;
};
```

This is a clean prerelease break: `ArtifactAiConfigSchema` does not migrate the
removed fields or the previous `{createdAt, linkType}` link shape. If you need
to retain prerelease state, convert each relationship to an association and
rename its relationship timestamp from `createdAt` to `linkedAt`. Creation
provenance, when needed, should live in the artifact's domain metadata rather
than in its chat associations. Helper APIs now require
`sessionArtifactLinks`, and the deprecated one-to-one and creator-provenance
slice methods were removed:

- `setSessionArtifact` → `addSessionArtifactLink(sessionId, artifactId)`
- `clearSessionArtifact` → `removeAllLinksForSession`
- `getSessionArtifactId` → `getLatestArtifactForSession`
- `setArtifactCreator`, `getArtifactCreatorSessionId`, and
  `getCreatedArtifactIds` have no association-layer replacement

Artifact pinning is workspace state and has moved from the AI companion slice
to the base artifacts slice:

- `artifactAi.config.pinnedArtifactIds` →
  `artifacts.config.pinnedArtifactIds`
- `artifactAi.togglePinArtifact(id)` → `artifacts.togglePinArtifact(id)`
- `artifactAi.isPinnedArtifact(id)` → `artifacts.isPinnedArtifact(id)`

### `@sqlrooms/artifacts`: "Sheets" terminology migrated to "Artifacts" (breaking)

The concept of "sheets" has been replaced with "artifacts" to better represent the variety of content types (app builders, charts, maps, etc.) that can be created and managed.

#### API Changes

**Store namespace:**

- `state.sheets` → `state.artifacts`
- `createSheetsSlice` → `createArtifactsSlice`
- `SheetsSlice` → `ArtifactsSlice`

**Component renames:**

- `Sheets` → `Artifacts`
- `SheetsTabs` → `ArtifactTabs`
- `SheetsPanel` → `ArtifactsPanel`

**Type renames:**

- `Sheet` → `Artifact`
- `SheetType` → `ArtifactType`

#### Migration Example

Before:

```tsx
import {createSheetsSlice, SheetsSlice} from '@sqlrooms/sheets';

type RoomState = SheetsSlice & ...;

const store = createRoomStore<RoomState>((set, get, store) => ({
  ...createSheetsSlice()(set, get, store),
}));

const sheets = useRoomStore((state) => state.sheets.items);
```

After:

```tsx
import {createArtifactsSlice, ArtifactsSlice} from '@sqlrooms/artifacts';

type RoomState = ArtifactsSlice & ...;

const store = createRoomStore<RoomState>((set, get, store) => ({
  ...createArtifactsSlice()(set, get, store),
}));

const artifacts = useRoomStore((state) => state.artifacts.items);
```

### `@sqlrooms/kepler`: map tabs moved to `@sqlrooms/artifacts` (breaking)

Kepler no longer owns host-level tab selection. If your app supports multiple
user-managed maps, model each map as an artifact and let `ArtifactTabs` own the
selected tab, ordering, close/reopen, rename, and delete lifecycle.

#### API Changes

- `KeplerSliceConfig.currentMapId` was removed.
- Legacy Kepler tab state such as `openTabs` should move to layout/artifact tab
  state.
- `state.kepler.getCurrentMap()` and `state.kepler.setCurrentMapId(...)` were
  removed. Pass explicit map ids to Kepler APIs instead.
- `KeplerMapContainer`, `KeplerPlotContainer`, `KeplerSidePanels`, and Kepler
  slice actions should receive a `mapId` derived from the artifact panel or
  current artifact selection.

#### Migration Helper

Use `migrateKeplerTabsToArtifacts` when loading persisted Kepler configs that
still contain `maps`, `openTabs`, and `currentMapId`.

```ts
import {ArtifactsSliceConfig} from '@sqlrooms/artifacts';
import {
  KeplerSliceConfig,
  migrateKeplerTabsToArtifacts,
} from '@kepler.gl/sqlrooms/config';

const migrated = migrateKeplerTabsToArtifacts(rawKeplerConfig, {
  artifactType: 'kepler-map',
});

const keplerConfig = KeplerSliceConfig.parse(migrated.keplerConfig);
const artifactsConfig = ArtifactsSliceConfig.parse(migrated.artifactsConfig);
```

Then initialize the slices with the migrated configs and apply
`migrated.hiddenArtifactIds` to the artifact tabs layout node if you need to
preserve maps that were closed under the old Kepler tab model.

#### Before

```ts
const currentMap = useRoomStore((state) => state.kepler.getCurrentMap());

<KeplerMapContainer mapId={currentMap?.id ?? ''} />;
```

#### After

```tsx
const mapId = artifactIdFromPanelMeta;

<KeplerMapContainer mapId={mapId} />;
```

### `@sqlrooms/kepler`: `addTableToMap` now prefers an object parameter

`state.kepler.addTableToMap` now accepts a single object parameter. The older
positional signature remains supported for compatibility, but host apps should
migrate to the object form because the API now separates the table reference,
Kepler `addDataToMap` options, config, and optional dataset id override.

#### Before

```ts
await state.kepler.addTableToMap(
  mapId,
  tableName,
  {
    autoCreateLayers: false,
    centerMap: false,
  },
  config,
);
```

#### After

```ts
await state.kepler.addTableToMap({
  mapId,
  tableName,
  options: {
    autoCreateLayers: false,
    centerMap: false,
  },
  config,
});
```

If your app restores a previously saved Kepler layer or filter and must load the
table under an existing `dataId`, pass `datasetId` explicitly:

```ts
await state.kepler.addTableToMap({
  mapId,
  tableName: savedDataId,
  options: {
    autoCreateLayers: false,
    centerMap: false,
  },
  datasetId: savedDataId,
});
```

For normal add-table flows, omit `datasetId`. Kepler will derive the persisted
dataset id from the configured `tableSelection.getDatasetIdForTable` policy.

### `@sqlrooms/duckdb-core`, `@sqlrooms/duckdb`: schema catalog loader and `createDbSchemaTrees()` input changed (breaking)

`createDbSchemaTrees()` now takes a grouped `SchemaWithTables[]` instead of a flat `DataTable[]`, and the loader pair changed:

- `loadSchemasWithTables()` → replaced by `loadSchemaCatalog()` (single metadata query, preserves empty schemas and empty `main` schemas of attached databases)
- Filter API: instead of a single `(QualifiedTableName) => boolean` invoked with a fake `table === ''` for schemas, the new `loadSchemaCatalogFilter` receives a typed `SchemaCatalogFilterEntry` discriminated union (`{type: 'database' | 'schema' | 'table', ...}`)
- `DuckDbSlice` accepts a new `loadSchemaCatalogFilter` prop alongside `loadTableSchemasFilter`. If you only set `loadTableSchemasFilter`, it is bridged for `entry.type === 'table'` only — schemas/databases fall through to `defaultLoadSchemaCatalogFilter`, so any reserved schemas/databases you previously hid via the table filter must move to a `loadSchemaCatalogFilter`.

#### Signature change

```ts
// Before
function createDbSchemaTrees(tables: DataTable[]): DbSchemaNode[];

// After
function createDbSchemaTrees(schemas: SchemaWithTables[]): DbSchemaNode[];

type SchemaWithTables = {
  database: string;
  schema: string;
  tables: DataTable[];
};
```

`SchemaWithTables` is exported from both `@sqlrooms/duckdb-core` and `@sqlrooms/duckdb`.

#### Before

```ts
import {createDbSchemaTrees, type DataTable} from '@sqlrooms/duckdb-core';

const tables: DataTable[] = await loadTableSchemas(connector);
const trees = createDbSchemaTrees(tables);
```

#### After

Use the new `loadSchemaCatalog()` from `@sqlrooms/duckdb`, which returns `SchemaWithTables[]` directly:

```ts
import {createDbSchemaTrees} from '@sqlrooms/duckdb-core';
import {
  defaultLoadSchemaCatalogFilter,
  loadSchemaCatalog,
} from '@sqlrooms/duckdb';

const schemas = await loadSchemaCatalog(connector, {
  filterFunction: (entry) =>
    entry.type === 'schema' && entry.schema === 'scratch'
      ? false
      : defaultLoadSchemaCatalogFilter(entry),
});
const trees = createDbSchemaTrees(schemas);
```

If you only have a flat `DataTable[]`, group it before passing to `createDbSchemaTrees`:

```ts
const grouped = new Map<string, SchemaWithTables>();
for (const t of tables) {
  const key = `${t.database}\x00${t.schema}`;
  let g = grouped.get(key);
  if (!g) {
    g = {database: t.database ?? '', schema: t.schema, tables: []};
    grouped.set(key, g);
  }
  g.tables.push(t);
}
const trees = createDbSchemaTrees(Array.from(grouped.values()));
```

### `@sqlrooms/duckdb-node`: query results now use DuckDB Arrow IPC (breaking)

`@sqlrooms/duckdb-node` now converts query results with DuckDB's `nanoarrow`
extension instead of reconstructing Arrow tables from JavaScript values. This
preserves DuckDB's declared types and fixes lossy handling of timestamps,
decimals, and binary data, but it changes both initialization requirements and
the JavaScript values returned by `query()`.

#### Make `nanoarrow` available during initialization

The connector installs and loads DuckDB's `nanoarrow` community extension when
it initializes. Initialization now fails if the extension cannot be installed
or loaded. Environments without outbound network access must populate DuckDB's
extension cache before creating the connector.

If you use a restricted CI or production environment, exercise connector
initialization in that environment before deployment. Do not treat
`nanoarrow` as an optional enhancement: it is the conversion path used by the
Node connector.

#### Update code that consumes Arrow values

Values returned by `query()` now follow their Arrow types instead of inferred
JavaScript types. In particular:

- `BIGINT` is Arrow `Int64` and is exposed as JavaScript `bigint`.
- `DATE` remains Arrow `Date32` instead of being inferred from a JavaScript
  date value.
- `DECIMAL` retains its declared precision and scale.
- `BLOB` remains Arrow `Binary` and preserves arbitrary bytes.

Code that converts `query()` results to plain objects or serializes them with
`JSON.stringify` must handle values such as `bigint` explicitly.

For JSON-facing code, prefer `queryJson()`. Its row accessor converts safe
integers to JavaScript numbers, unsafe integers and decimals to strings, and
applies the same conversion recursively inside lists, structs, and maps.

#### Arrow loading is now supported

`loadArrow()` now accepts both Arrow tables and IPC byte streams. The Node API
does not currently register in-memory Arrow buffers directly, so the connector
uses a short-lived local file while DuckDB reads the IPC stream. Environments
that restrict temporary-file creation must provide a writable operating-system
temporary directory.

### `@sqlrooms/ai-core`, `@sqlrooms/ai`: Upgraded to AI SDK v6 with `ToolLoopAgent` (breaking)

The AI SDK dependency has been upgraded from v5 to v6. Tool execution now uses `ToolLoopAgent` instead of `streamText`. If you only use `createAiSlice` without customization, no changes are needed — the transport layer is updated internally.

### `@sqlrooms/ai-config`, `@sqlrooms/ai-core`, `@sqlrooms/ai`: chat session terminology

The public AI session API now uses chat terminology. Existing analysis-named
exports remain available as compatibility aliases during the migration window,
but new code should use the chat-named APIs.

#### API Changes

- `AnalysisSessionSchema` is deprecated in favor of `ChatSessionSchema`.
- `isAnalysisSessionEmpty` is deprecated in favor of `isChatSessionEmpty`.
- `AnalysisResultsContainer` is deprecated in favor of `ChatMessagesContainer`
  or the preferred compound component API, `Chat.Messages`.
- `AnalysisResult` is deprecated in favor of `ChatTurnView`.
- `AnalysisAnswer` is deprecated in favor of `MessageContent`.
- `processAnalysisAnswerContent` is deprecated in favor of
  `processMessageContent`.
- `AnalysisResultSchema`, `getAnalysisResults`, `addAnalysisResult`,
  `deleteAnalysisResult`, and `cleanupPendingAnalysisResults` remain
  compatibility APIs for existing apps.
- New code should prefer `uiMessages` and derived `ChatTurn` helpers such as
  `getChatTurnsFromUiMessages`.
- Persisted legacy `analysisResults` is still accepted when loading old rooms,
  but `ChatSessionSchema` no longer emits `analysisResults` in parsed session
  state and new sessions no longer persist it.

#### Migration Example

Before:

```ts
import {AnalysisSessionSchema, isAnalysisSessionEmpty} from '@sqlrooms/ai';
```

After:

```ts
import {ChatSessionSchema, isChatSessionEmpty} from '@sqlrooms/ai';
```

If you render the built-in chat UI, prefer the compound component:

```tsx
<Chat.Root>
  <Chat.Messages />
</Chat.Root>
```

For custom chat rendering, derive turns from `uiMessages`:

```ts
import {getChatTurnsFromUiMessages} from '@sqlrooms/ai';

const turns = getChatTurnsFromUiMessages(session.uiMessages, {
  isRunning: session.isRunning,
});
```

#### Sub-agent composition

The tool-as-agent pattern now uses `ToolLoopAgent` + `streamSubAgent`:

```ts
// Before (v5)
const result = await streamText({
  model,
  system: instructions,
  messages: [{role: 'user', content: prompt}],
  tools,
  maxSteps: 10,
});

// After (v6)
import {ToolLoopAgent, stepCountIs} from 'ai';
import {streamSubAgent} from '@sqlrooms/ai';

const agent = new ToolLoopAgent({
  model,
  instructions,
  tools,
  stopWhen: stepCountIs(10),
  temperature: 0,
});
const resultText = await streamSubAgent(agent, prompt, abortSignal);
```

#### `addToolResult` → `addToolOutput`

```ts
// Before
addToolResult({toolCallId, result: {...}});

// After — note: `tool` is a new required field in v6
addToolOutput({tool: toolName, toolCallId, output: {...}});
```

#### `ToolRendererProps` new states

Tool renderers may now receive three additional states for approval workflows: `approval-requested`, `approval-responded`, and `output-denied`. Update any exhaustive switch/if-else on `state` in custom renderers.

#### Remote transport

If you use `createRemoteChatTransportFactory`, your server-side route must migrate from `streamText` to `ToolLoopAgent` + `createAgentUIStreamResponse`. The transport now sends `instructions`, `maxSteps`, and `temperature` in the request body.

> **Note:** The [`ai-nextjs` example](https://github.com/sqlrooms/sqlrooms/blob/main/examples/ai-nextjs/src/app/api/chat/route.ts) shows a reference implementation that intentionally ignores these client-supplied fields and uses server-controlled defaults for security. Production endpoints should decide whether to trust client-supplied values for `instructions`, `maxSteps`, and `temperature` based on their security model.

### `@sqlrooms/kepler`: `initialKeplerState` was replaced with `createInitialMapKeplerState` (breaking)

`createKeplerSlice()` no longer accepts a static `initialKeplerState` object.

Use `createInitialMapKeplerState` instead. It is called whenever a map's kepler state is initialized, so consumers can override the default map state and, if needed, derive things like the basemap style from the current theme by calling `getTheme()`.

#### Before

```ts
createKeplerSlice({
  initialKeplerState: {
    mapStyle: {
      styleType: 'positron',
    },
  },
});
```

#### After

```ts
import {getTheme} from '@sqlrooms/ui';

createKeplerSlice({
  createInitialMapKeplerState: ({defaultInitialMapKeplerState}) => ({
    ...defaultInitialMapKeplerState,
    mapStyle: {
      ...defaultInitialMapKeplerState.mapStyle,
      styleType: getTheme() === 'dark' ? 'dark-matter' : 'positron',
    },
  }),
});
```

### `@sqlrooms/ui`: `toast` export now uses Sonner (breaking)

The top-level `toast` export from `@sqlrooms/ui` now points to Sonner's API.

- **Before**: `toast({...})` used SQLRooms' legacy Radix-based object API.
- **After**: `toast.success(...)`, `toast.error(...)`, etc. use Sonner.

If you still need the old API temporarily, import `legacyToast` from `@sqlrooms/ui`.

#### Before

```tsx
import {toast} from '@sqlrooms/ui';

toast({
  variant: 'default',
  title: 'Table created',
  description: 'File loaded',
});
```

#### After (Sonner)

```tsx
import {toast} from '@sqlrooms/ui';

toast.success('Table created', {
  description: 'File loaded',
});
```

#### Temporary compatibility option

```tsx
import {legacyToast} from '@sqlrooms/ui';

legacyToast({
  variant: 'default',
  title: 'Table created',
  description: 'File loaded',
});
```

### `@sqlrooms/ai`, `@sqlrooms/vega`, `@sqlrooms/ai-rag`: Tools migrated to native AI SDK format (breaking)

All built-in tools and the tool authoring API now use the AI SDK's `tool()` factory instead of the OpenAssistant format. The `@openassistant/utils` dependency has been removed.

#### Custom tools: before

```ts
import {z} from 'zod';

const myTool = {
  name: 'my_tool',
  description: 'Does something',
  parameters: z.object({text: z.string()}),
  execute: async ({text}) => ({
    llmResult: {success: true, details: `Result: ${text}`},
    additionalData: {processed: text},
  }),
  component: MyToolResult, // renderer attached to tool
};
```

#### Custom tools: after

```ts
import {tool} from 'ai';
import {z} from 'zod';

const myTool = tool({
  description: 'Does something',
  inputSchema: z.object({text: z.string()}),
  execute: async ({text}) => ({
    // flat output — no llmResult / additionalData nesting
    success: true,
    details: `Result: ${text}`,
    processed: text,
  }),
  // optional: control what the LLM sees (defaults to full JSON)
  toModelOutput: ({output}) => ({type: 'text', value: output.details}),
});
// renderer is registered separately — see toolRenderers below
```

### `@sqlrooms/ai-core`, `@sqlrooms/ai`: Tool renderers decoupled from tools (breaking)

Tool renderers (`component`) are no longer attached to individual tools. They are now registered once in `createAiSlice` via the new `toolRenderers` option, typed against the tools map.

#### Before

```ts
createAiSlice({
  tools: {
    query: createQueryTool(store), // had component: QueryToolResult
    chart: createVegaChartTool(), // had component: VegaChartToolResult
  },
  // ...
});
```

#### After

```ts
import {createDefaultAiTools, createDefaultAiToolRenderers} from '@sqlrooms/ai';
import {VegaChartToolResult} from '@sqlrooms/vega';

createAiSlice({
  tools: {
    ...createDefaultAiTools(store),
    chart: createVegaChartTool(),
  },
  toolRenderers: {
    ...createDefaultAiToolRenderers(), // includes QueryToolResult
    chart: VegaChartToolResult,
    // myCustomTool: MyCustomToolResult,
  },
  // ...
});
```

### `@sqlrooms/ai`: Tool output type renames (breaking)

The `llmResult`/`additionalData` split has been replaced with a single flat output type per tool.

| Package            | Old type                                                 | New type                                |
| ------------------ | -------------------------------------------------------- | --------------------------------------- |
| `@sqlrooms/ai`     | `QueryToolLlmResult` + `QueryToolAdditionalData`         | `QueryToolOutput`                       |
| `@sqlrooms/ai`     | `QueryToolOutput.errorMessage`                           | `QueryToolOutput.error`                 |
| `@sqlrooms/vega`   | `VegaChartToolLlmResult` + `VegaChartToolAdditionalData` | `VegaChartToolOutput`                   |
| `@sqlrooms/vega`   | `VegaChartToolArgs` (type alias)                         | removed — use `VegaChartToolParameters` |
| `@sqlrooms/vega`   | `VegaChartToolContext`                                   | removed                                 |
| `@sqlrooms/ai-rag` | `RagToolAdditionalData` + `RagToolContext`               | removed — use `RagToolOutput`           |

### `@sqlrooms/ai`: `QueryToolResult` props changed (breaking)

`QueryToolResult` now receives `ToolRendererProps<QueryToolOutput, QueryToolParameters>` instead of standalone props. If you render it directly, update the call-site:

#### Before

```tsx
<QueryToolResult
  title="My query"
  sqlQuery={sql}
  showSql={false}
  formatValue={myFormatter}
/>
```

#### After

Use `createQueryToolRenderer` and register it in `toolRenderers`:

```ts
import {createQueryToolRenderer} from '@sqlrooms/ai';

toolRenderers: {
  query: createQueryToolRenderer({showSql: false, formatValue: myFormatter}),
}
```

### `@sqlrooms/vega`: `createVegaChartTool` options removed (breaking)

The `embedOptions`, `editable`, and `editorMode` options have been removed from `createVegaChartTool`. Pass them directly as props to `VegaChartToolResult` instead.

#### Before

```ts
createVegaChartTool({editable: false, editorMode: 'sql'});
```

#### After

```tsx
import {VegaChartToolResult} from '@sqlrooms/vega';

// In your toolRenderers:
toolRenderers: {
  chart: (props) => <VegaChartToolResult {...props} editable={false} editorMode="sql" />,
}
```

### `@sqlrooms/ai-rag`: `ragToolRenderer` exported separately (breaking)

The RAG tool renderer is no longer attached to the tool. Import and register it explicitly.

#### Before

```ts
// renderer was bundled inside createRagTool() as `component`
tools: {
  search_documentation: createRagTool();
}
```

#### After

```ts
import {createRagTool, ragToolRenderer} from '@sqlrooms/ai-rag';

tools: {search_documentation: createRagTool()},
toolRenderers: {search_documentation: ragToolRenderer},
```

### `@sqlrooms/ai-core`: In-chat tool result editing removed (breaking)

The `setSessionToolAdditionalData` API and the `toolAdditionalData` session field have been removed. In-chat editing of tool results (e.g. inline Vega chart spec editing) is no longer supported — charts and other tool outputs are now rendered read-only within the chat.

```ts
// Before
state.ai.setSessionToolAdditionalData(sessionId, toolCallId, data);

// After — remove the call entirely; no replacement needed.
```

If you were using `toolAdditionalData` to persist user edits to charts, extract the chart into a first-class entity stored independently of the chat instead. Persisted sessions with `toolAdditionalData` are automatically cleaned up on load.

### `@sqlrooms/ai`: Remote transport — drop `data-tool-additional-output` custom chunk (breaking)

If you have a custom Next.js (or other server-side) route that manually wrote `data-tool-additional-output` data chunks to ferry `additionalData` to the client, you can remove that code entirely.

#### Before

```ts
// app/api/chat/route.ts
result.pipeThrough(
  new TransformStream({
    async onChunk({chunk}) {
      if (chunk.type === 'tool-result') {
        writer.write({
          type: 'data-tool-additional-output',
          transient: true,
          data: {
            toolCallId: chunk.toolCallId,
            toolName: chunk.toolName,
            output: getToolAdditionalData(chunk.toolCallId),
          },
        });
      }
    },
  }),
);
```

#### After

Remove the `onChunk` handler. `createAgentUIStreamResponse` embeds the full tool `execute()` output directly into the `UIMessage` stream as a `tool-result` part, which the renderer receives via `ToolRendererProps.output`. No side-channel is needed.

```ts
// chatTransport.ts — inside the local transport factory
return createAgentUIStreamResponse({
  agent,
  uiMessages: sanitizeMessagesForLLM(fixIncompleteToolCalls(messagesCopy)),
  abortSignal,
});
```

**Why this works:** Previously, `execute()` returned `{llmResult, additionalData}` — the UI data (`additionalData`) was separate and had to be sent manually. Now `execute()` returns a single flat output object. The AI SDK propagates the full output to the client through the standard `UIMessage` parts, so `ToolRendererProps.output` is populated automatically without any custom data chunks.

### `@sqlrooms/ai-core`: Removed exports

- `convertToAiSDKTools` — removed (tools are now native AI SDK tools)
- `findToolComponent` — replaced by `findToolRenderer`
- `VegaChartToolParametersType` from `@sqlrooms/vega` — removed (use `VegaChartToolParameters` directly)

### `@sqlrooms/ai-core`: Composer and prompt suggestions rebuilt on unstyled primitives (breaking)

`Chat.Composer` and `Chat.PromptSuggestions` are now recipes built on a new
public primitive layer — `useChatComposer()` / `usePromptSuggestions()` and a
set of `asChild`-capable, unstyled components (`Input`, `Send`, `Stop`,
`DropTarget` for the composer; `Root`, `Item`, `VisibilityToggle`, `Dismiss`
for suggestions). See the "Composable composer and prompt-suggestions
primitives" section of the [`@sqlrooms/ai-core` README](https://github.com/sqlrooms/sqlrooms/blob/main/packages/ai-core/README.md)
for the full layering and API.

Three behavior changes ship alongside the new primitives:

- **`Chat.Composer`'s `onRun` is now a chat-wide pre-send veto, not a
  per-control one.** It is registered on the composer state rather than wired
  into the composer's own button and keymap, so it also runs for sends that
  originate elsewhere under the same `<Chat>` root — clicking a prompt
  suggestion, or a host calling `useChatComposer().send()`. This is deliberate:
  a policy the composer enforces and a suggestion row bypasses is a policy two
  surfaces disagree about. Two consequences to check: `onRun` may now fire for
  a prompt the user never typed into the composer, and two `Chat.Composer`s
  under one root share one registry, so both `onRun`s run for either surface's
  sends (a duplicate warns in development). Give independent surfaces their own
  `<Chat>` root. `onRun` is still skipped entirely when sending is not possible,
  so it never fires for a send that does not happen.
- **Local-agent `Enter` while streaming no longer stops the run.** It is now
  a no-op, matching session mode: `Enter` sends when ready, and never
  cancels a run in flight.
- **`Chat.PromptSuggestions` now defaults to a full-width vertical list**
  with click-to-send and CSS-ellipsis truncation (plus a native `title` for
  the full text), replacing the previous horizontal card carousel that
  filled the prompt for editing and truncated by character count. A
  horizontal layout is still available — build it directly from the
  suggestions primitives, as `examples/ai-rag` now does.

### `@sqlrooms/layout`, `@sqlrooms/layout-config`: Layout config refactored (breaking)

The layout system now uses explicit panel identity and dock boundaries instead
of path-based lookup. `LayoutConfig` is `LayoutNode | null` directly — the
outer `{ type: 'mosaic', nodes: ... }` wrapper is gone. Type names have been
renamed from `MosaicLayout*` to `Layout*`, and `react-resizable-panels` now
handles all layout rendering.

The following APIs and properties were removed:

- `getPanelByPath`
- `useGetPanelByPath`
- `useGetPanelInfoByPath`
- `draggable` on split and tabs nodes
- `pathSegment` on split and tabs nodes

**Limited automatic migration:** The Zod schema uses `z.preprocess` to detect and convert **only** legacy binary tree formats (`{first, second, direction, splitPercentage?}`) to the new n-ary format with `children` arrays.

**Manual migration required for:**

- The outer `{ type: 'mosaic', nodes: ... }` wrapper (must be removed)
- N-ary `splitPercentages` arrays on nodes that already use `children` arrays (must be converted to per-child `defaultSize`)
- Any other v1 layout formats not in binary tree shape

#### Layout config: remove the outer wrapper

The `{ type: 'mosaic', nodes: ... }` wrapper and `LayoutTypes` enum are no longer needed.

##### Before

```ts
import {LayoutTypes} from '@sqlrooms/layout-config';

const layout = {
  type: LayoutTypes.enum.mosaic,
  nodes: {
    type: 'split',
    direction: 'row',
    children: ['data', 'main'],
    splitPercentages: [30, 70],
  },
};
```

##### After

```ts
import {LayoutConfig} from '@sqlrooms/layout-config';

const layout: LayoutConfig = {
  type: 'split',
  direction: 'row',
  children: [
    {type: 'panel', id: 'data', defaultSize: '30%'},
    {type: 'panel', id: 'main', defaultSize: '70%'},
  ],
};
```

#### `splitPercentages` replaced by per-node sizing

`splitPercentages` and `savedPercentages` on split nodes have been removed. Sizing is now specified on individual child nodes via `defaultSize`, `minSize`, `maxSize`, `collapsedSize`, and `collapsible`.

##### Before

```ts
{
  type: 'split',
  direction: 'row',
  children: ['sidebar', 'main'],
  splitPercentages: [25, 75],
}
```

##### After

```ts
{
  type: 'split',
  direction: 'row',
  children: [
    {type: 'panel', id: 'sidebar', defaultSize: '25%', minSize: '150px'},
    'main',
  ],
}
```

Size values accept CSS units (`'200px'`, `'25%'`, `'1rem'`). A plain string without a unit suffix is treated as a percentage.

#### New `type: 'panel'` leaf node

A new `panel` node type allows specifying sizing constraints on individual panels:

```ts
{
  type: 'panel',
  id: 'sidebar',
  defaultSize: '25%',
  minSize: '150px',
  maxSize: '50%',
  collapsedSize: '0px',
  collapsible: true,
}
```

Plain string keys (e.g. `'main'`) still work as leaf nodes without sizing constraints.

#### Type renames

All `MosaicLayout*` types have been renamed to `Layout*`. The old names are still exported as deprecated aliases.

| Old name                      | New name                |
| ----------------------------- | ----------------------- |
| `MosaicLayoutConfig`          | `LayoutConfig`          |
| `MosaicLayoutNode`            | `LayoutNode`            |
| `MosaicLayoutSplitNode`       | `LayoutSplitNode`       |
| `MosaicLayoutTabsNode`        | `LayoutTabsNode`        |
| `MosaicLayoutMosaicNode`      | `LayoutMosaicNode`      |
| `MosaicLayoutParent`          | `LayoutSplitNode`       |
| `MosaicLayoutDirection`       | `LayoutDirection`       |
| `MosaicLayoutNodeKey`         | `LayoutNodeKey`         |
| `isMosaicLayoutParent()`      | `isLayoutSplitNode()`   |
| `isMosaicLayoutSplitNode()`   | `isLayoutSplitNode()`   |
| `isMosaicLayoutTabsNode()`    | `isLayoutTabsNode()`    |
| `isMosaicLayoutMosaicNode()`  | `isLayoutMosaicNode()`  |
| `createDefaultMosaicLayout()` | `createDefaultLayout()` |
| `DEFAULT_MOSAIC_LAYOUT`       | _(removed)_             |
| `LayoutTypes`                 | _(removed)_             |

Deprecated helper renames in `@sqlrooms/layout`:

| Old name                       | New name                  |
| ------------------------------ | ------------------------- |
| `makeMosaicStack`              | `makeLayoutStack`         |
| `visitMosaicLeafNodes`         | `visitLayoutLeafNodes`    |
| `getVisibleMosaicLayoutPanels` | `getVisibleLayoutPanels`  |
| `findMosaicNodePathByKey`      | `findLayoutNodePathByKey` |
| `removeMosaicNodeByKey`        | `removeLayoutNodeByKey`   |

#### Panel `placement` is deprecated

The `placement` property on panel info (`'sidebar'`, `'main'`, etc.) is deprecated and no longer used. Panel location is now determined entirely by the layout tree structure, not by a property on the panel definition.

##### Before

```ts
panels: {
  data: {title: 'Data', component: DataPanel, placement: 'sidebar'},
}
```

##### After

```ts
panels: {
  data: {title: 'Data', component: DataPanel},
}
```

Panel location is controlled by the layout configuration structure (e.g., which `split`, `tabs`, or `panel` node references the panel key).

#### New `LayoutRenderer` component

`LayoutRenderer` is the new top-level renderer that handles all node types (`split`, `tabs`, `mosaic`, `panel`, and string leaves). `MosaicLayout` is still available for rendering mosaic-only sub-trees.

#### Render callbacks API

`createLayoutSlice` now accepts `renderPanel` and `renderTabStrip` callbacks for custom rendering:

```ts
createLayoutSlice({
  config: {
    /* ... */
  },
  panels: {
    /* ... */
  },
  renderPanel: (context) => {
    // Return custom JSX or undefined to use default
  },
  renderTabStrip: (context) => {
    // Return custom tab strip JSX or undefined for default
  },
});
```

#### Panel padding removed from `LeafLayoutPanel` (breaking)

`LeafLayoutPanel` no longer applies `p-2` padding by default. Panel components must now add their own padding.

##### Before

Panel content inherited `p-2` padding from `LeafLayoutPanel`:

```tsx
export const MyPanel: RoomPanelComponent = () => {
  return <div>My content</div>;
};
```

##### After

Add `p-2` to your panel component:

```tsx
export const MyPanel: RoomPanelComponent = () => {
  return <div className="p-2">My content</div>;
};
```

#### Area-based panel management

Named `tabs` nodes (with an `id`) act as areas with new management methods:

```ts
state.layout.setActivePanel(areaId, panelId);
state.layout.addPanelToArea(areaId, panelId);
state.layout.removePanelFromArea(areaId, panelId);
state.layout.setAreaCollapsed(areaId, collapsed);
state.layout.toggleAreaCollapsed(areaId);
state.layout.getAreaPanels(areaId);
state.layout.getActivePanel(areaId);
state.layout.isAreaCollapsed(areaId);
```

#### `react-mosaic-component` removed

`react-mosaic-component` has been removed and replaced with `react-resizable-panels` for all layout rendering. The layout tree structure changed from a binary format (`first`/`second`) to an n-ary format (`children[]`). Binary tree layouts are migrated automatically via `z.preprocess`, but other formats require manual migration (see above).

## 0.28.0

### Tailwind v3 to v4

Tailwind in SQLRooms is now upgraded from v3 to v4.

For the full migration checklist and additional breaking changes, see the official Tailwind upgrade guide: [https://tailwindcss.com/docs/upgrade-guide](https://tailwindcss.com/docs/upgrade-guide).

You can use the official migration tool directly in your repository:

```sh
npx @tailwindcss/upgrade
```

#### Manual steps

The main migration step is moving template/content discovery from `tailwind.config.js` into your global CSS using `@source` directives (see `examples/query/src/index.css` for a complete example).

##### Step 1

Move content paths from `tailwind.config.js` to global css `index.css`. Also, add `index.html` and pay attention to relative paths since `index.css` is usually located under `src/` folder while `tailwind.config.js` is in the root.

```css
/* index.css */

@import 'tailwindcss';

@import '@sqlrooms/ui/tailwind-preset.css';

@source '../index.html';
@source './**/*.{ts,tsx}';
@source '../node_modules/@sqlrooms/*/dist/';

/* styles */
```

##### Step 2

Remove `tailwind.config.js`

##### Step 3

Remove `@layer base { ... }` from `index.css`

Before:

```css
/* index.css */

@layer base {
  :root {
    --background: 0 0% 100%;
    --foreground: 222.2 84% 4.9%;
    /* ... */
  }

  .dark {
    --background: 222.2 84% 4.9%;
    --foreground: 210 40% 98%;
    /* ... */
  }
}
```

After:

```css
/* index.css */

:root {
  --background: 0 0% 100%;
  --foreground: 222.2 84% 4.9%;
  /* ... */
}

.dark {
  --background: 222.2 84% 4.9%;
  --foreground: 210 40% 98%;
  /* ... */
}
```

##### Step 4: For Vite projects

- Install `@tailwindcss/vite` and add it to your `vite.config.js` file,

```bash
pnpm add -D @tailwindcss/vite
```

```javascript
// vite.config.js

import {defineConfig} from 'vite';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
});
```

- Remove `autoprefixer` and `postcss`
- Remove `postcss.config.js`

##### Step 4: For NextJS projects

Update `postcss.config.js`

Before:

```javascript
// postcss.config.js

const config = {
  plugins: ['@tailwindcss/postcss'],
};

export default config;
```

After:

```javascript
// postcss.config.js

const config = {
  plugins: {
    '@tailwindcss/postcss': {},
  },
};
export default config;
```

## 0.27.0-rc.0

### @sqlrooms/mosaic

- `useMosaic` hook removed: Use `MosaicSlice` and `useMosaicClient` instead

The `useMosaic` hook has been replaced with a more robust slice-based architecture. You now need to:

1. Add `MosaicSlice` to your room store
2. Check connection status via the store
3. Use `useMosaicClient` for reactive data queries

#### Before

```tsx
import {useMosaic} from '@sqlrooms/mosaic';

function MyComponent() {
  const {isMosaicLoading, mosaicConnector} = useMosaic();

  if (isMosaicLoading) {
    return <div>Loading...</div>;
  }

  // Use mosaicConnector directly
  // ...
}
```

#### After

**Step 1: Add MosaicSlice to your store**

```tsx
import {createMosaicSlice, MosaicSliceState} from '@sqlrooms/mosaic';
import {createRoomStore, RoomShellSliceState} from '@sqlrooms/room-shell';

export type RoomState = RoomShellSliceState & MosaicSliceState;

export const {roomStore, useRoomStore} = createRoomStore<RoomState>(
  (set, get, store) => ({
    // ... other slices
    ...createMosaicSlice()(set, get, store),
  }),
);
```

**Step 2: Check connection status via store**

```tsx
import {useRoomStore} from './store';

function MyComponent() {
  const mosaicConn = useRoomStore((state) => state.mosaic.connection);

  if (mosaicConn.status === 'loading') {
    return <div>Loading...</div>;
  }

  if (mosaicConn.status === 'error') {
    return <div>Error: {mosaicConn.error.message}</div>;
  }

  // Mosaic is ready when status === 'ready'
  // Access connector via mosaicConn.connector if needed
}
```

**Step 3: Use `useMosaicClient` for reactive queries**

```tsx
import {Query, useMosaicClient} from '@sqlrooms/mosaic';

function MapView() {
  const {data, isLoading, client} = useMosaicClient({
    selectionName: 'brush',
    query: (filter: any) => {
      return Query.from('earthquakes')
        .select('Latitude', 'Longitude', 'Magnitude')
        .where(filter);
    },
  });

  if (isLoading) {
    return <div>Loading data...</div>;
  }

  // Use data for visualization
  return <div>Data loaded: {data?.numRows} rows</div>;
}
```

For more details, see the [Mosaic API documentation](/api/mosaic/) and the [DeckGL + Mosaic example](https://github.com/sqlrooms/examples/tree/main/deckgl-mosaic).

### @sqlrooms/ai

#### Per-session chat + analysis state

AI chat state is now **scoped per session** (instead of a single global chat instance). This enables multiple sessions to stream concurrently without overwriting each other when you switch sessions.

- **Removed global state**: `state.ai.prompt`, `state.ai.isRunning` (now per-session)
- **Breaking method signature changes**:
  - `startAnalysis(sendMessage)` → `startAnalysis(sessionId)`
  - `cancelAnalysis()` → `cancelAnalysis(sessionId)`
- **New per-session accessors**:
  - `getPrompt(sessionId)` / `setPrompt(sessionId, prompt)`
  - `getIsRunning(sessionId)` / `setIsRunning(sessionId, isRunning)`
- **New hook**: `useSessionChat(sessionId)` for session-scoped chat (replaces legacy single-instance patterns)
- **Lifecycle**: session chat execution is owned by the AI slice. Starting a run
  does not require a mounted React chat provider.

#### Before

```tsx
const prompt = useRoomStore((s) => s.ai.prompt);
const isRunning = useRoomStore((s) => s.ai.isRunning);

// startAnalysis used to take a sendMessage fn (global chat instance)
await useRoomStore.getState().ai.startAnalysis(sendMessage);
```

#### After

```tsx
const currentSession = useRoomStore((s) => s.ai.getCurrentSession());
const sessionId = currentSession?.id;

const prompt = useRoomStore((s) =>
  sessionId ? s.ai.getPrompt(sessionId) : '',
);
const isRunning = useRoomStore((s) =>
  sessionId ? s.ai.getIsRunning(sessionId) : false,
);

if (sessionId) {
  await useRoomStore.getState().ai.startAnalysis(sessionId);
}
```

#### Recommended UI composition

Use `Chat.Root` once at the top of your AI UI tree to provide the compound chat
presentation context:

```tsx
import {Chat} from '@sqlrooms/ai';

export function MyAiPanel() {
  return (
    <Chat.Root>
      <Chat.Sessions />
      <Chat.Messages />
      <Chat.Composer />
    </Chat.Root>
  );
}
```

## 0.26.0-rc.5

- There's no combined config in the store anymore. We decided to split the config into individual slices' configs to avoid confusion and simplify the store typing.

      state.config.title -> state.room.config.title
      state.config.dataSources -> state.room.config.dataSources
      state.config.sqlEditor -> state.sqlEditor.config
      state.config.layout -> state.layout.config
      ...

  If you were saving the combined config, make sure to update the persistence logic (check out the examples).

- createStore, createSlice now only have one generic type parameter

- room.setRoomConfig removed, use .setConfig in all individual slices

- RoomState renamed to BaseRoomStoreState (meant to be internal) and RoomStore interface renamed to BaseRoomStore to avoid confusion with RoomState/RoomStore introduced in many of the examples

- room.onSaveConfig, hasUnsavedChanges, lastSavedConfig were removed.

## 0.25.0-rc.1

- createAiSlice init parameters changed:
  - Instead of customTools and toolsOptions use tools + createDefaultAiTools(store, toolsOptions)
  - getInstructions must be provided, but can use createDefaultAiInstructions(store)

## 0.24.28-rc.1

- Discuss config separated from RoomConfig to make it easier to persist separately and to simplify typing (`state.discuss.config` instead of `state.config.discuss`)

```tsx
const discussConfig = useRoomStore((state) => state.discuss.config);
```

After:

```tsx
const discussConfig = useRoomStore((state) => state.config.discuss);
```

If you were persisting this state, you will likely need a migration.

You should also remove `.merge(DiscussSliceConfig)` when defining your `RoomConfig`

## 0.19.0

We are trying to make the package structure more logical, especially, for new users of the SQLRooms framework. Sorry for the more renaming.

- Package `@sqlrooms/core` (previously, `@sqlrooms/project`) renamed to `@sqlrooms/room-store`.

- The layout-related state and functions were moved to the new `LayoutSlice` added to `@sqlrooms/layout` which is namespaced as `layout`:
  - `panels`
  - `setLayout`
  - `togglePanel`
  - `tooglePanelPin`

Before:

```tsx
const togglePanel = useRoomStore((state) => state.room.togglePanel);
```

After:

```tsx
const togglePanel = useRoomStore((state) => state.layout.togglePanel);
```

## 0.18.0

`QueryHandle` returned from `.query()` is now implementing `PromiseLike` and can be awaited. So adding `.result`, which was introduced in [0.16.0](#_0-16-0), is not necessary anymore.

### Old

```tsx
const result = await connector.query('SELECT * FROM some_table').result;
```

### New

```tsx
const result = await connector.query('SELECT * FROM some_table');
```

## 0.17.0

This release focuses on standardizing terminology across the codebase and improving the developer experience for new users. We are replacing the concept of "project" with "room" to better align with the SQLRooms name. "Room" is an established concept in collaborative apps and fits well with the overall vision of the project.

### Package name changes

- `@sqlrooms/project` renamed to `@sqlrooms/core` (renamed again to `@sqlrooms/room-store` in [0.19.0](#_0-19-0), sorry)
- `@sqlrooms/project-config` renamed to `@sqlrooms/room-config`
- `@sqlrooms/project-builder` renamed to `@sqlrooms/room-shell`

### Component name changes

- `ProjectBuilder` is replaced by `RoomShell`
- `ProjectBuilderProvider` is removed (in favor of `RoomShell`)
- `ProjectBuilderState` renamed to `RoomShellSliceState`
- `createProjectBuilderStore` renamed to `createRoomStore`
- `createProjectBuilderSlice` renamed to `createRoomShellSlice`
- `ProjectBuilderPanel` renamed to `RoomPanel`
- `ProjectBuilderPanelHeader` renamed to `RoomPanelHeader`

#### Old way to set up a project

```tsx
<ProjectBuilderProvider projectStore={projectStore}>
  <div className="flex h-full w-full">
    <div className="bg-muted/50 flex h-full flex-col px-1 py-2">
      <ProjectBuilderSidebarButtons />
    </div>
    <div className="flex h-full w-full flex-col">
      <ProjectBuilder />
    </div>
  </div>
</ProjectBuilderProvider>
```

#### New

```tsx
<RoomShell className="h-screen" roomStore={roomStore}>
  <RoomShell.Sidebar />
  <RoomShell.LayoutComposer />
  <RoomShell.LoadingProgress />
  <RoomShell.CommandPalette />
</RoomShell>
```

### State name changes

- `state.project` namespace renamed to `state.room`

#### Old

```tsx
const dataSources = useProjectStore((state) => state.project.dataSources);
```

#### New

```tsx
const dataSources = useRoomStore((state) => state.room.dataSources);
```

## 0.16.3

### @sqlrooms/duckdb

The `BaseDuckDbConnector` and `WasmDuckDbConnector` are now provided as factory functions rather than classes. Use `createWasmDuckDbConnector()` or the generic `createDuckDbConnector({type: 'wasm'})` to obtain a connector instance.

#### Before

```typescript
import {WasmDuckDbConnector} from '@sqlrooms/duckdb';

const connector = new WasmDuckDbConnector();
```

#### After

```typescript
import {createWasmDuckDbConnector} from '@sqlrooms/duckdb';

const connector = createWasmDuckDbConnector();
```

## 0.16.0

### @sqlrooms/duckdb

The DuckDbConnector now supports query cancellation through a unified `QueryHandle` interface with full composability support. All query methods (`execute`, `query`, `queryJson`) now return a `QueryHandle` that provides immediate access to cancellation functionality and signal composability. [Read more…](https://sqlrooms.org/query-cancellation)

#### Old

```tsx
const result = await connector.query('SELECT * FROM some_table');
```

#### New

::: warning
Since [0.18.0](#_0-18-0) `QueryHandle` returned from `.query()` is implementing `PromiseLike` and can be awaited. So adding `.result` is not necessary anymore.
:::

```tsx
const result = await connector.query('SELECT * FROM some_table').result;
```

## 0.14.0

### @sqlrooms/ui

- `sqlroomsTailwindPreset` prefix parameter was removed

## 0.9.0

### @sqlrooms/project-builder

- `createProjectSlice` renamed into `createProjectBuilderSlice`

- `createProjectStore` renamed into `createProjectBuilderStore`

- `ProjectState` renamed into `ProjectBuilderState`

- `projectId` and `setProjectId` removed: add custom state if necessary

- `INITIAL_BASE_PROJECT_STATE` renamed into `INITIAL_PROJECT_BUILDER_STATE`

- A number of project store props and moved from `.project` to `.db`:
  - `.tables`
  - `.addTable`
  - `.getTable`
  - `.getTables`
  - `.getTableRowCount`
  - `.getTableSchema`
  - `.getTableSchemas`
  - `.checkTableExists`
  - `.dropTable`
  - `.createTableFromQuery`
  - `.setTableRowCount`
  - `.findTableByName`
  - `.refreshTableSchemas`

- `useBaseProjectStore` was renamed into `useBaseProjectBuilderStore`, but it's better to use `useProjectStore` returned by `createProjectBuilderStore` instead

- `processDroppedFile()` is removed: Use `ProjectStore.addProjectFile` directly.

- `ProjectStore.replaceProjectFile` is removed: Use `ProjectStore.addProjectFile` instead.

- `ProjectStore.addProjectFile` parameter changes: The function now takes a File or a pathname instead of the result of `processDroppedFile()`.

- `ProjectStore.addProjectFile` behavior changes: The function will no longer attempt to create unique table names, but will overwrite the created table.

- `ProjectStore.areViewsReadyToRender` and `onDataUpdated` were removed

- `ProjectStore.setTables` removed: use `state.db.refreshTableSchemas()` instead.

- `ProjectStore.isReadOnly` was removed: pass `isReadOnly` as a prop to respective components instead

### @sqlrooms/duckdb

- `useDuckDb()` now returns an instance of [`DuckDbConnector`](api/duckdb/interfaces/DuckDbConnector) to enable support for external DuckDB

- `getDuckDb` was removed: Use `useDuckDb()` instead

- `getDuckTableSchemas` was removed: use `const getTableSchemas = useProjectStore(state => state.db.getTableSchemas)`

- `exportToCsv` was removed: Use `useExportToCsv` instead

### @sqlrooms/mosaic

- `getMosaicConnector` removed: Use `useMosaic` instead

### @sqlrooms/ai

- `TOOLS` is not exported anymore: use `useProjectStore(state => state.ai.tools)` instead

## 0.8.0

### @sqlrooms/project-builder

- `project.config` moved to top level of `ProjectStore`

This was done to simplify persistence. To migrate you need to pull it up in your slice creation code.

Before:

```typescript
const {projectStore, useProjectStore} = createProjectStore<
  RoomConfig,
  RoomState
>(
    (set, get, store) => ({
      ...createProjectSlice<RoomConfig>({
        project: {
          config: {
            ...
          },
          ...
        }
      })
    })
);
```

After:

```typescript
const {projectStore, useProjectStore} = createProjectStore<
  RoomConfig,
  RoomState
>(
    (set, get, store) => ({
      ...createProjectSlice<RoomConfig>({
        config: {
          ...
        },
        project: {
          ...
        }
      })
    })
);
```

Check the [AI example store code](https://github.com/sqlrooms/examples/blob/main/ai/src/store.ts).

### @sqlrooms/ai

- Model provider in `getApiKey`

`getApiKey` property of `createAiSlice` now takes `modelProvider`:

```typescript
...createAiSlice({
getApiKey: (modelProvider: string) => {
  return get()?.apiKeys[modelProvider] || '';
},
})(set, get, store),

```

- Combining `useScrollToBottom` and `useScrollToBottomButton`

`useScrollToBottom` is now combined with `useScrollToBottomButton`. `useScrollToBottom` now takes `dataToObserve`, `containerRef`, `endRef`. When the data changes, the hook will scroll to the bottom of the container.

- Vega Chart Tool is now a custom tool

The Vega Chart Tool is no longer included by default and must be explicitly provided as a custom tool to `createAiSlice`. You need to import it from `@sqlrooms/vega` and add it to the `customTools` object:

```typescript
import {createVegaChartTool} from '@sqlrooms/vega';

...createAiSlice({
  getApiKey: (modelProvider: string) => {
    return get()?.apiKeys[modelProvider] || '';
  },
  // Add custom tools
  customTools: {
    // Add the VegaChart tool from the vega package
    chart: createVegaChartTool(),
    // Other custom tools...
  },
})(set, get, store),
```

This change allows for more flexibility in configuring the chart tool and reduces bundle size for applications that don't need chart functionality.
