/**
 * React-free entry point: `@sqlrooms/room-store/core`.
 *
 * Everything the package root exports except what needs React: the
 * `RoomStateProvider` context and its hooks, and `createRoomStore` /
 * `createRoomStoreCreator`, which return a `useRoomStore` hook. Hosts that do
 * not render React (Vue apps, workers, Node tools) create the store with
 * {@link createVanillaRoomStore} instead. The root keeps re-exporting all of
 * it, so React apps need no change.
 *
 * Modules reachable from this entry must not import `react` or `react-dom`
 * (zustand counts: import it as `zustand/vanilla`, not `zustand`);
 * `pnpm check:core-entries` bundles it and fails if they do. Some exported
 * types, such as `RoomCommandInputComponent`, still name React's
 * `ComponentType`, so TypeScript users without `@types/react` may need
 * `skipLibCheck`.
 *
 * @packageDocumentation
 */

export {
  createBaseRoomSlice,
  createBaseSlice,
  createRoomSlice,
  createSlice,
  createVanillaRoomStore,
  isRoomSliceWithDestroy,
  isRoomSliceWithInitialize,
} from './RoomStoreCore';
export type {
  BaseRoomStore,
  BaseRoomStoreState,
  CreateBaseRoomSliceProps,
  CreateRoomStoreOptions,
  SliceFunctions,
} from './RoomStoreCore';

export type {StateCreator, StoreApi} from 'zustand/vanilla';
export {
  createPersistHelpers,
  persistSliceConfigs,
} from './createPersistHelpers';
export {createRoomStorePersistence} from './createRoomStorePersistence';
export type {
  CreateRoomStorePersistenceOptions,
  RoomStorePersistence,
  RoomStorePersistenceChangePredicate,
  RoomStorePersistenceSnapshotEquivalence,
  RoomStorePersistenceSnapshotCodec,
} from './createRoomStorePersistence';
export {createPersistenceController} from './PersistenceController';
export type {
  CreatePersistenceControllerOptions,
  PersistenceAdapter,
  PersistenceController,
  PersistenceControllerListener,
  PersistenceControllerState,
  PersistenceSaveMetadata,
  PersistenceSaveReason,
} from './PersistenceController';

export {
  createCommandSlice,
  createRoomCommandExecutionContext,
  doesCommandRequireInput,
  exportCommandInputSchema,
  getCommandKeystrokes,
  getCommandInputComponent,
  getCommandShortcut,
  hasCommandSliceState,
  invokeCommandFromStore,
  listCommandsFromStore,
  registerCommandsForOwner,
  resolveCommandPolicyMetadata,
  unregisterCommandsForOwner,
  validateCommandInput,
} from './CommandSlice';
export type {
  CommandSliceState,
  CreateCommandSliceProps,
  RoomCommandDescriptor,
  RoomCommandExecuteOutput,
  RoomCommandKeystrokes,
  RoomCommandInvocation,
  RoomCommandInvokeFailureEvent,
  RoomCommandInvokeErrorEvent,
  RoomCommandInvocationOptions,
  RoomCommandInvokeStartEvent,
  RoomCommandInvokeSuccessEvent,
  RoomCommandMiddleware,
  RoomCommandMiddlewareNext,
  RegisteredRoomCommand,
  RoomCommand,
  RoomCommandInputComponent,
  RoomCommandInputComponentProps,
  RoomCommandListOptions,
  RoomCommandPolicyMetadata,
  RoomCommandPortableSchema,
  RoomCommandResult,
  RoomCommandRiskLevel,
  RoomCommandSurface,
  RoomCommandUiMetadata,
  RoomCommandExecutionContext,
  RoomCommandPredicate,
} from './CommandSlice';
export {
  createCommandCliAdapter,
  createCommandMcpAdapter,
  invokeCommandWithPolicy,
} from './CommandAdapters';
export type {
  CommandCliAdapter,
  CommandCliAdapterOptions,
  CommandInvocationPolicyOptions,
  CommandMcpAdapter,
  CommandMcpAdapterOptions,
  CommandMcpToolDescriptor,
  GuardedCommandInvocationOptions,
} from './CommandAdapters';

// Re-export from @sqlrooms/room-config
// Values also export their corresponding types automatically (Zod pattern)
export {
  BaseDataSource,
  BaseRoomConfig,
  createDefaultBaseRoomConfig,
  DataSource,
  DataSourceTypes,
  DuckDbExtension,
  DEFAULT_ROOM_TITLE,
  FileDataSource,
  isFileDataSource,
  isSpatialLoadFileOptions,
  isSqlQueryDataSource,
  isUrlDataSource,
  LoadFile,
  LoadFileOptions,
  MAIN_VIEW,
  SpatialLoadFileOptions,
  SpatialLoadOptions,
  SqlQueryDataSource,
  StandardLoadFileOptions,
  StandardLoadOptions,
  UrlDataSource,
  LayoutNodeKey,
  LayoutPanelNode,
  LayoutSplitNode,
  LayoutTabsNode,
  LayoutNode,
  LayoutConfig,
  isLayoutPanelNode,
  isLayoutSplitNode,
  isLayoutTabsNode,
  createDefaultLayout,
} from '@sqlrooms/room-config';

export type {LayoutDirection} from '@sqlrooms/room-config';
