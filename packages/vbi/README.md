# @sqlrooms/vbi

Headless BI visualization, interactive Visual Query & Nested AND/OR Filter Tree workbench, Canvas PivotTable, DuckDB SQL connector, and Zod v4 validated AI chart tools for SQLRooms, powered by [VisActor VBI](https://github.com/VisActor/VBI) (`@visactor/vbi`, `@visactor/vbi-component`, `@visactor/vquery`, `@visactor/vseed`, `@visactor/vchart`, `@visactor/vtable`).

## Features

- **DuckDB-native SQL Connector (`createDuckDbVbiConnector`, `useDuckDbVbiConnector`)**: Bridges `@sqlrooms/duckdb` (`useDuckDb`, `useDataTable`) and `@sqlrooms/duckdb-core` (`DuckDbConnector`, `DataTable`, `QualifiedTableName`, `isReadOnlySqlSelect`) into VBI's `VBIConnector` using `@visactor/vquery`'s native `duckdb` SQL compiler. Decodes Arrow `Decimal`, `BigInt`, `Date`, and `Timestamp` vectors with full precision and compiles all 36+ chart types and Canvas `PivotTable` views into standard read-only `SELECT ... GROUP BY` statements.
- **In-Memory Connector (`createInMemoryVbiConnector`)**: Queries pre-fetched JavaScript rows or Apache Arrow tables in memory using `@visactor/vquery`'s `InMemoryQueryAdapter`, extracting schemas directly from Apache Arrow `table.schema.fields` or full-row inference with safe string-encoded SQL numeric coercion.
- **Strict Zod v4 Schema & AI Tool (`VbiChartSpecSchema`, `getVbiChartJsonSchema`, `createVbiChartTool`)**: Validates LLM-generated `VBIChartDSL` specifications against Zod v4 schemas and required encoding channels before execution, and exports standard JSON Schema via `z.toJSONSchema`.
- **Canvas Chart & PivotTable Rendering (`VbiChart`)**: Renders VChart charts and VTable `ListTable` / `PivotTable` / `PivotChart` instances with automatic SQLRooms light/dark theme sync, `ResizeObserver` sizing, and deterministic `release()` teardown.
- **Full Visual Query Workbench (`VbiChartBuilder`)**: Lazily loads `@visactor/vbi-component`'s `<ChartEditor />` wired to `VBIChartBuilder` with SQLRooms theme tokens, featuring:
  - **Nested AND/OR Filter Tree** (`whereFilter` & `havingFilter`) with visual logic rails, expression preview, and DuckDB distinct-value search
  - **Drag-and-drop Visual Channel Mapping** (`xAxis`, `yAxis`, `primaryYAxis`, `secondaryYAxis`, `color`, `size`, `angle`, `radius`, `row`, `column`, `hierarchy`, `source`, `target`, `player`) with lossless encoding transitions across 36+ charts & Canvas `PivotTable`
  - **BI Essentials**: date granularities (`toYear`..`toSecond`), statistical aggregations (`sum`, `avg`, `count`, `countDistinct`, `min`, `max`, `median`, `quantile`, `stddev`), number formatting, Aggregate vs Detail mode, row limit, `view <-> edit` toggle, CSV/PNG export, fullscreen, Undo/Redo, and a collapsible read-only SQL preview drawer.

## Installation

```bash
pnpm add @sqlrooms/vbi
```

## Styling

Import the package Tailwind source entry and `@visactor/vbi-component`'s scoped stylesheet (no Tailwind preflight) in your app's CSS alongside `@sqlrooms/ui/tailwind-preset.css`:

```css
@import '@sqlrooms/ui/tailwind-preset.css';
@import '@sqlrooms/vbi/tailwind.css';
@import '@visactor/vbi-component/styles.css';
```

## Usage

### 1. Connect SQLRooms DuckDB Store to Headless VBI

```tsx
import {
  useDuckDbVbiConnector,
  useVbiChart,
  VbiChartBuilder,
} from '@sqlrooms/vbi';
import {useMemo} from 'react';

function SalesExplorer() {
  // Automatically binds useDuckDb() + useDataTable('sales') with lifecycle cleanup
  const {vbi, connectorId, handle} = useDuckDbVbiConnector({
    tableName: 'sales',
  });

  const builder = useMemo(
    () =>
      connectorId
        ? vbi.chart.create({
            connectorId,
            chartType: 'column',
            dimensions: [
              {id: 'd1', field: 'region', alias: 'Region', encoding: 'xAxis'},
            ],
            measures: [
              {
                id: 'm1',
                field: 'revenue',
                alias: 'Revenue',
                encoding: 'yAxis',
                aggregate: {func: 'sum'},
              },
            ],
            theme: 'light',
            locale: 'en-US',
            version: 0,
          })
        : null,
    [vbi, connectorId],
  );

  // Compile SQL from the active builder state so the SQL drawer stays accurate
  // even when ChartEditor restores cached views after Undo/Redo
  const {dsl, schema} = useVbiChart({builder, autoExecute: false});
  const activeSql = useMemo(() => {
    if (!builder || !handle || !dsl || builder.isEmpty()) return '';
    try {
      return handle.compileSql(
        builder.buildVQuery(),
        schema.length > 0 ? schema : undefined,
        {silent: true},
      );
    } catch {
      return '';
    }
  }, [builder, handle, dsl, schema]);

  if (!builder) return null;
  return <VbiChartBuilder builder={builder} compiledSql={activeSql} />;
}
```

For headless / non-React usage, use `createDuckDbVbiConnector` or `registerDuckDbVbiConnector` directly with a `DuckDbConnector` and a table name, `QualifiedTableName`, `DataTable`, or read-only `sql` query.

### 2. Schema-Validated AI Chart Tool & Chat Renderer

Register `createVbiChartTool` and `VbiChartToolResult` directly in `createAiSlice` (mirroring `@sqlrooms/vega`'s `createVegaChartTool` + `VegaChartToolResult`):

```tsx
import {
  createVbiChartTool,
  getVbiChartJsonSchema,
  VbiChartToolResult,
} from '@sqlrooms/vbi';

// Inside createAiSlice({ tools, toolRenderers }):
const tools = {
  vbiChart: createVbiChartTool({
    defaultTableName: 'sales',
    getDuckDbConnector: () => roomStore.getState().db.getConnector(),
  }),
};

const toolRenderers = {
  vbiChart: VbiChartToolResult,
};

// Export JSON Schema for code editors or structured outputs
const jsonSchema = getVbiChartJsonSchema();
```

`VbiChartToolResult` binds to the room store's DuckDB connector via `useDuckDbVbiConnector`, renders a fast Canvas `<VbiChart />` preview in AI chat turns, and lets users click **Edit** to open the interactive `<VbiChartBuilder />` explorer in place.

> **Package scope:** Like `@sqlrooms/vega` and `@sqlrooms/recharts`, `@sqlrooms/vbi` stays decoupled from experimental `@sqlrooms/cells` / `@sqlrooms/notebook` runtimes so apps can adopt VBI charts and pivots without pulling in notebook or Vega dependencies.

### 3. Yjs CRDT Sync & Undo/Redo

Every `VBIChartBuilder` is backed by a Yjs `Y.Doc` and `UndoManager`:

```ts
import {createVbiChartFromUpdate} from '@sqlrooms/vbi';

builder.chartType.changeChartType('pivotTable');
builder.undoManager.undo();

// Sync chart state across peers
const update = builder.encodeStateAsUpdate();
const peerBuilder = createVbiChartFromUpdate(update);
builder.doc.on('update', (delta) => peerBuilder.applyUpdate(delta));
```
