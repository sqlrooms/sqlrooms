Core Zod schemas and types for persisted Room configuration.

Use this package when you need to validate, type, or serialize the persisted configuration portion of a SQLRooms app.

## Installation

```bash
npm install @sqlrooms/room-config
```

## Main exports

- `BaseRoomConfig`, `createDefaultBaseRoomConfig()`, `DEFAULT_ROOM_TITLE`
- `DuckDbExtension`: an entry of the room config's optional `extensions` list, with a `name` and a `repository` label such as `community`
- data source schemas: `DataSource`, `FileDataSource`, `UrlDataSource`, `SqlQueryDataSource`
- data source type guards: `isFileDataSource`, `isUrlDataSource`, `isSqlQueryDataSource`
- file load option schemas/types (`LoadFileOptions`, `StandardLoadFileOptions`, etc.)
- layout schemas and helpers: `LayoutConfig`, `LayoutNode` and its node types, `isLayout*Node` type guards, `createDefaultLayout()`, `getLayoutNodeId()`

## Basic usage

### Validate room config

```ts
import {BaseRoomConfig} from '@sqlrooms/room-config';

const roomConfig = BaseRoomConfig.parse({
  title: 'Earthquakes Explorer',
  description: 'Browser-based analytics app',
  dataSources: [
    {
      type: 'url',
      tableName: 'earthquakes',
      url: 'https://huggingface.co/datasets/sqlrooms/earthquakes/resolve/main/earthquakes.parquet',
    },
    {
      type: 'sql',
      tableName: 'top_quakes',
      sqlQuery: 'SELECT * FROM earthquakes ORDER BY Magnitude DESC LIMIT 100',
    },
  ],
});
```

### Create defaults

```ts
import {createDefaultBaseRoomConfig} from '@sqlrooms/room-config';

const defaultConfig = createDefaultBaseRoomConfig();
```

## Layout

`createDefaultLayout()` returns a layout with only the main view (`'main'`). Use
`LayoutConfig` to validate a custom one:

```ts
import {LayoutConfig} from '@sqlrooms/room-config';

const layout = LayoutConfig.parse({
  type: 'split',
  id: 'workspace',
  direction: 'row',
  children: [
    {type: 'panel', id: 'data', defaultSize: '30%'},
    {type: 'panel', id: 'main', defaultSize: '70%'},
  ],
});
```

### Layout node types

`LayoutConfig` is `LayoutNode | null`. A `LayoutNode` is one of:

| Type     | Description                                                   |
| -------- | ------------------------------------------------------------- |
| `string` | Leaf panel key (e.g. `'main'`, `'data'`)                      |
| `panel`  | Leaf with sizing constraints (`defaultSize`, `minSize`, etc.) |
| `split`  | Resizable panel group (rendered via `react-resizable-panels`) |
| `tabs`   | Tabbed container with collapsible areas                       |
| `dock`   | Docking container with a nested layout tree                   |
| `grid`   | Scrollable dashboard grid with draggable/resizable panels     |

#### Panel node

```ts
{type: 'panel', id: 'sidebar', defaultSize: '25%', minSize: '150px', collapsible: true}
```

#### Split node

```ts
{
  type: 'split',
  id: 'sidebar-and-editor',
  direction: 'row',
  children: [
    {type: 'panel', id: 'left', defaultSize: '30%'},
    {type: 'panel', id: 'right'},
  ],
}
```

#### Tabs node

```ts
{
  type: 'tabs',
  id: 'sidebar',
  children: ['data', 'schema'],
  activeTabIndex: 0,
  collapsible: true,
}
```

#### Dock node

```ts
{
  type: 'dock',
  id: 'docking-area',
  root: {
    type: 'split',
    id: 'editor-and-preview',
    direction: 'row',
    children: [
      {type: 'panel', id: 'editor', defaultSize: '70%'},
      {type: 'panel', id: 'preview', defaultSize: '30%'},
    ],
  },
  defaultSize: '100%',
}
```

#### Grid node

```ts
{
  type: 'grid',
  id: 'dashboard-grid',
  breakpoints: {lg: 768, sm: 0},
  cols: {lg: 12, sm: 6},
  rowHeight: 220,
  compactType:  'vertical',
  preventCollision: false,
  resizeHandles: ['e', 's', 'w', 'se', 'sw'],
  children: [
    {type: 'panel', id: 'chart-a', panel: 'chart'},
    {type: 'panel', id: 'chart-b', panel: 'chart'},
  ],
}
```

### Backward compatibility

Legacy binary-tree split configs are still migrated via `z.preprocess`, but the old `mosaic` node shape is no longer part of the public schema.

## Use with persistence

```ts
import {BaseRoomConfig, LayoutConfig} from '@sqlrooms/room-config';
import {
  createRoomShellSlice,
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

const {roomStore} = createRoomStore(
  persistSliceConfigs(persistence, (set, get, store) => ({
    ...createRoomShellSlice({
      config: {
        title: 'My Room',
        dataSources: [],
      },
    })(set, get, store),
  })),
);
```
