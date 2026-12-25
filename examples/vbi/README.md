# SQLRooms Headless VBI Example

Demonstrates `@sqlrooms/vbi` running live against DuckDB-WASM in the browser:

- **DuckDB-WASM → Headless VBI (`registerDuckDbVbiConnector`)**: Compiles all chart types and Canvas `PivotTable` views via `@visactor/vquery`'s native DuckDB SQL compiler into standard read-only `SELECT ... GROUP BY` queries.
- **Interactive Explorer (`VbiChartBuilder`)**: Switch across 36+ Canvas charts and Canvas `PivotTable` with automatic encoding transitions (`transitionDimensionEncodings` / `transitionMeasureEncodings`), dimension/measure shelves, and live DSL/SQL inspection.
- **Yjs CRDT Undo/Redo & Peer Sync**: Built-in Yjs `UndoManager` and live peer mirror synchronized via `applyUpdate`.
- **Light / Dark Theme Sync**: Native SQLRooms `ThemeSwitch` automatically re-themes VChart and VTable Canvas instances.

## Running locally

From the repository root:

```bash
pnpm build
pnpm dev vbi-example
```
