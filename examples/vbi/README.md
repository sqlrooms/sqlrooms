# SQLRooms Visual Analytics Example (`@sqlrooms/vbi`)

Demonstrates `@sqlrooms/vbi` running live against DuckDB-WASM in a SQLRooms room:

- **Store-Native DuckDB Binding (`useDuckDbVbiConnector`)**: Binds `useDuckDb()` and `useDataTable()` from `@sqlrooms/duckdb` directly to `@sqlrooms/vbi` with automatic lifecycle registration and read-only DuckDB `SELECT ... GROUP BY` compilation.
- **Interactive Visual Explorer (`VbiChartBuilder`)**: Explore sales data across 36+ Canvas charts and Canvas PivotTable views with drag-and-drop shelves, nested AND/OR filters, Undo/Redo, and a collapsible read-only SQL drawer.
- **Light / Dark Theme Sync**: Native SQLRooms `ThemeSwitch` automatically re-themes VChart and VTable Canvas instances.

## Running locally

From the repository root:

```bash
pnpm build
pnpm dev vbi-example
```
