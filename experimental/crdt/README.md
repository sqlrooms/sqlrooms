> **Experimental:** This package's API and behavior may change between releases.

CRDT utilities for SQLRooms built on top of Loro Mirror. The package exposes `createCrdtSlice`, a Zustand slice helper that mirrors selected parts of your store into a Loro CRDT document, plus a small set of persistence and sync helpers.

## Installation

```bash
pnpm add @sqlrooms/crdt loro-crdt loro-mirror
```

## Quick start

Start `sqlrooms server` with `--experimental --experimental-sync` and configure
its browser origin/proxy as shown in the [sync example](../../examples/sync/README.md).
Use the example's [auth bootstrap](../../examples/sync/src/auth.ts) as `./auth`:
it exchanges a single-use launch ticket for a page credential, checks the backend
binding, and renews that credential before expiry. The native credential stays
in the local credential file; never embed it in frontend code. See the
[authentication guide](../../python/sqlrooms/AUTHENTICATION.md).

```ts
import {schema} from 'loro-mirror';
import {databaseUrl, pageToken} from './auth';
import {createRoomStore, persistSliceConfigs} from '@sqlrooms/room-shell';
import {BaseRoomConfig, LayoutConfig} from '@sqlrooms/room-config';
import {
  createCrdtSlice,
  createLocalStorageDocStorage,
  createWebSocketSyncConnector,
} from '@sqlrooms/crdt';

const mirrorSchema = schema({
  room: schema.LoroMap({config: schema.Ignore()}), // mirror only the config portions
  layout: schema.LoroMap({config: schema.Ignore()}),
});

const {roomStore, useRoomStore} = createRoomStore(
  persistSliceConfigs(
    {
      name: 'sqlrooms-sync-demo',
      sliceConfigSchemas: {room: BaseRoomConfig, layout: LayoutConfig},
    },
    (set, get, store) => ({
      ...createCrdtSlice({
        schema: mirrorSchema,
        bindings: [
          {
            key: 'room',
            select: (s) => s.room?.config,
            apply: (value) => set({room: {...get().room, config: value}}),
          },
          {
            key: 'layout',
            select: (s) => s.layout?.config,
            apply: (value) => set({layout: {...get().layout, config: value}}),
          },
        ],
        storage: createLocalStorageDocStorage('sqlrooms-sync-demo'),
        sync: createWebSocketSyncConnector({
          url: databaseUrl.href, // /ws/duckdb through the configured proxy
          token: pageToken, // sends {type: 'auth', token}, then waits for authAck
          roomId: 'demo-room',
          // If your server sends a snapshot on join (like sqlrooms server),
          // prefer updates-only to avoid re-sending full snapshots on reconnects.
          sendSnapshotOnConnect: false,
          // Still seed an empty server once after join (important if you load initial
          // state from local persistence without generating CRDT ops).
          sendSnapshotIfServerEmpty: true,
        }),
      })(set, get, store),
      // add your other slices here
    }),
  ),
);

// Call roomStore.getState().crdt.initialize() after creating the store to start sync
```

### Concepts

- **Bindings**: map each mirrored CRDT field to a piece of Zustand state. Provide `select` to choose the outbound data and optional `apply` to merge inbound CRDT updates. If `apply` is omitted, the binding writes to a top-level key.
- **Storage**: implement `CrdtDocStorage` to persist snapshots (localStorage helper included).
- **Sync**: plug a `CrdtSyncConnector` (websocket helper included) that forwards local updates and applies remote updates via `doc.import`.

See `examples/sync` for an end-to-end demonstration with the Python sync server.

When `createWebSocketSyncConnector` receives a `token`, it sends an initial
`{type: 'auth', token}` frame and waits for `authAck` before joining or sending
snapshots/updates. The token is never added to the URL. Servers must acknowledge
within five seconds; rejection or timeout closes the socket and uses the normal
reconnect policy. Without a token, the connector retains its direct join behavior.

## Syncing documents

`@sqlrooms/crdt/documents` exposes Loro Mirror bindings for the state of
[`@sqlrooms/documents`](https://github.com/sqlrooms/sqlrooms/tree/main/packages/documents).
It needs two optional peer dependencies:

```bash
pnpm add @sqlrooms/documents @sqlrooms/artifacts
```

```ts
import {createCrdtSlice} from '@sqlrooms/crdt';
import {createDocumentsCrdtMirror} from '@sqlrooms/crdt/documents';

createCrdtSlice({
  mirrors: {
    documentState: createDocumentsCrdtMirror(),
  },
});
```

`createDocumentsCrdtMirror()` syncs Markdown bodies, block document Tiptap JSON
content, document-owned assets, standalone chart block configs, block document
and Markdown artifact metadata, and their artifact tab order.
The current artifact selection is kept local.

The mirror syncs `block-document` and `markdown-document` artifact metadata without
legacy aliases. Pre-release sync snapshots and saved AI context are not migrated;
reset incompatible development state when upgrading.

Hosted dashboard state should continue to use the host app's Mosaic persistence,
or a future Mosaic-specific CRDT mirror.

## Testing & debugging

- Mirror emits `tags` metadata; we tag store-origin writes as `from-store` to avoid loops. Log `mirror.subscribe` in your app if you need deeper inspection.
- Use the `storage` hook to inject an in-memory or temp store in tests; pass a fake `sync` connector that captures `subscribeLocalUpdates` traffic for assertions.
- The websocket connector exposes `onStatus` for basic connection logging; attach console logs or telemetry there during development.
