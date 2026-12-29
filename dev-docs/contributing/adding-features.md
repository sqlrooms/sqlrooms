# Adding Features

> When: adding a new package, visualization, or modifying DuckDB schema.

## Does It Need a New Package?

Every published package adds a public API to document, version and keep working
through refactors. Add one to this repository only if all of these are true:

- **It has a reason to be separate:** a heavy or optional dependency, a different
  runtime (for example Node.js or React-free), or at least two real consumers.
- **It has a named maintainer** who will review changes and keep it working.
- **It doesn't largely overlap** with an existing package. If it replaces one, plan
  the removal in the same proposal.

Keep a feature's persisted config schema in the feature's own package. If it must be
importable without React, add a `/config` subpath. Split it into its own package only
when packages that can't depend on each other share it, as with `room-config` and
`ai-config`.

Name the reason and the maintainer in the PR description. For anything large, open
an issue before writing the code.

If it doesn't qualify, use one of these instead:

- **Subpath export** of an existing package, for example `@sqlrooms/duckdb/core`,
  when only the entry point needs to be separate.
- **Example** under `examples/`, when it demonstrates an integration rather than
  offering a reusable API. Examples also add dependencies and CI time, so each one
  should show something the others don't.
- **Community package** in the author's own repository, when it wraps a third-party
  library that the author maintains or knows best. See
  [Community integrations](../../docs/community-integrations.md).

## Experimental Packages

The deciding question is who fixes a package when core changes:

| Tier         | Where                 | Who fixes it after a core change     |
| ------------ | --------------------- | ------------------------------------ |
| Core         | `packages/*`          | SQLRooms maintainers, in the same PR |
| Experimental | `experimental/*`      | SQLRooms maintainers, in the same PR |
| Community    | The author's own repo | The package's author                 |

Experimental packages are published as `@sqlrooms/*` with the same version as core,
but their API may change or be removed in any release. Breaking changes still go in
the [upgrade guide](../../docs/upgrade-guide.md).

- Packages in `packages/` must not depend on experimental ones, not even as dev
  dependencies. `pnpm check:experimental-deps` enforces this. Apps, examples and
  other experimental packages may depend on them.
- Start the README with the **Experimental** notice, start the `description` in
  `package.json` with `Experimental:`, and list the package under "Experimental
  Packages" in `docs/.vitepress/api-packages.json`. `pnpm docs:check` fails if that
  group doesn't match the folder.
- `mcp` is private for now, so it is not published to npm.

**Graduating:** move a package to `packages/` and drop the notices when it has a
named maintainer, tests for its main behavior, documentation for its public API, at
least one real consumer beyond its own example, and no planned breaking changes.
Because core can't depend on experimental packages, any it depends on must graduate
first or in the same PR, or the dependency must be removed.

**Removing:** propose removal when a package has no known users or no maintainer, or
when something else replaces it. Deprecate it on npm, add an upgrade guide entry,
then delete it. Published versions stay on npm.

## Adding a New Feature Package

1. Create the package directory: `packages/my-feature/`, or `experimental/my-feature/` if its API isn't settled
2. Copy `package.json` from a similar package (e.g. `packages/utils/`) and update `name`, `description`, and entry points
3. pnpm workspaces auto-detects it via the `packages/*` and `experimental/*` globs in `pnpm-workspace.yaml`
4. Create a slice: `export const createMyFeatureSlice = () => (set, get, store) => ({...})`
5. Export the state type: `export type MyFeatureSliceState = {...}`
6. Add a TypeDoc config (`typedoc.json`) if the package has a public API

## Choosing the Right Surface

Use a slice when the feature owns persisted or coordinated state. Most non-trivial features still start here: the slice is the source of truth, and UI, commands, blocks, and artifacts should delegate to it.

Use an artifact when the feature needs workspace identity: tab presence, title, current selection, open/close/delete/rename lifecycle, layout integration, or AI context as a first-class workspace object.

Use a stateful block when the feature should be embedded inside a `BlockDocument` but still needs backing slice state. Define the block contract in the feature package, then let the host app register it with `@sqlrooms/documents`. If the same feature also needs a tab, wrap the same stateful block definition with the artifact bridge instead of maintaining a separate artifact implementation.

Use a document block when the state belongs to the `BlockDocument` content itself, such as paragraphs, headings, lists, image references, or standalone chart configuration. Keep document blocks portable and command-friendly.

Use a cell when the unit participates in notebook execution: dependencies, DAG ordering, query/result ownership, execution status, or notebook-scoped variables. Do not make a generic block executable unless it explicitly participates in the notebook model.

Use a panel when the feature is an app surface or tool area, not a persisted workspace resource. Panels can render artifacts or blocks, but panel registration alone should not become the state model.

## Modifying DuckDB Schema

1. Update schema types in the `duckdb-core` package (`src/types.ts`)
2. If data source handling changes, update the loader in `room-shell`
3. Update `db.addTable()` or `db.loadTableSchemas()` in the `duckdb` slice as needed

## Adding a New Visualization

1. Create `packages/my-viz/`
2. Implement a slice with viz state
3. Create React components that consume `useRoomStore`
4. Add to an example app under `examples/` to demonstrate usage

## Adding Documentation Media (Git LFS)

`docs/public/media/` uses Git LFS. Before adding screenshots or video:

```bash
brew install git-lfs   # macOS
git lfs install
git lfs pull
```

Then add media files normally — LFS handles them automatically.

## Tailwind source entries

Run `pnpm generate:tailwind-sources` when adding a component package or changing
SQLRooms dependencies. Commit the generated `tailwind.css` files and package
metadata. Each entry registers local `src` and `dist` files and imports entries
from styled dependencies; never reference a package manager’s internal layout.
The generator includes packages with TSX and packages composing them through
runtime dependencies. Optional/peer UI integrations should be imported explicitly
by their consuming app, since they may not be installed.

`pnpm check:tailwind-sources` verifies the entries, published file lists, exports
(where an export map exists), and CSS side effects. Keep JavaScript entry points
free of Tailwind CSS imports so SSR and JavaScript tree shaking remain unchanged.
Document a new CSS entry in the package README.

After `pnpm build sql-editor`, run `pnpm test:tailwind-consumer` to pack the SQL
editor graph, install an isolated pnpm consumer, and check production CSS and
Chromium layout against published files and workspace sources. Install the test
browser with `pnpm dlx playwright@1.62.1 install chromium` first. Set
`KEEP_TAILWIND_CONSUMER=1` to retain the temporary consumer for inspection.
