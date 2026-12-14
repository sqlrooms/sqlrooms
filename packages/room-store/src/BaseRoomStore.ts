import {StoreApi, useStore} from 'zustand';
import {
  BaseRoomStoreState,
  CreateRoomStoreArgs,
  createRoomStoreFactory,
  StateCreator,
} from './RoomStoreCore';

// The React-free half lives in ./RoomStoreCore (served by
// `@sqlrooms/room-store/core`). Re-exported here so imports of this module,
// including deep imports of `dist/BaseRoomStore.js`, keep working.
export {
  createBaseRoomSlice,
  createBaseSlice,
  createRoomSlice,
  createSlice,
  isRoomSliceWithDestroy,
  isRoomSliceWithInitialize,
} from './RoomStoreCore';
export type {
  BaseRoomStore,
  BaseRoomStoreState,
  CreateBaseRoomSliceProps,
  CreateRoomStoreOptions,
  SliceFunctions,
  StateCreator,
} from './RoomStoreCore';

type RoomStoreApiMethods<RS extends BaseRoomStoreState> = Pick<
  StoreApi<RS>,
  'getState' | 'setState' | 'subscribe' | 'getInitialState'
>;
export type UseRoomStore<RS extends BaseRoomStoreState> = {
  <T>(selector: (state: RS) => T): T;
} & RoomStoreApiMethods<RS>;

/**
 * Create a room store with custom fields and methods
 * @param initialState - The initial state and config for the room
 * @param sliceCreators - The slices to add to the room store
 * @returns The room store and a hook for accessing the room store
 */
export function createRoomStore<RS extends BaseRoomStoreState>(
  stateCreator: StateCreator<RS>,
) {
  const factory = createRoomStoreCreator<BaseRoomStoreState & RS>();
  const storeCreator = factory(() => stateCreator);
  const roomStore = storeCreator.createRoomStore();

  function useRoomStoreHook<T>(selector: (state: RS) => T): T {
    return storeCreator.useRoomStore(selector);
  }
  const useRoomStore = withRoomStoreApi<RS>(useRoomStoreHook, () => roomStore);

  return {roomStore, useRoomStore};
}

/**
 * Factory to create a room store creator with custom params.
 *
 * @template RS - Room state type
 * @param stateCreatorFactory - A function that takes params and returns a Zustand state creator
 * @returns An object with createRoomStore(params) and useRoomStore(selector)
 *
 * @example
 * const {createRoomStore} = createRoomStoreCreator<MyRoomState>()(
 *   (projectId: string) => createMyRoomState(projectId),
 * );
 * createRoomStore('project-a', {storeKey: 'project-a'});
 */
export function createRoomStoreCreator<RS extends BaseRoomStoreState>() {
  return function <TFactory extends (...args: any[]) => StateCreator<RS>>(
    stateCreatorFactory: TFactory,
  ): {
    createRoomStore: (...args: CreateRoomStoreArgs<TFactory>) => StoreApi<RS>;
    useRoomStore: UseRoomStore<RS>;
  } {
    const {createRoomStore, getRoomStore} = createRoomStoreFactory<
      RS,
      TFactory
    >(stateCreatorFactory);

    function useRoomStoreHook<T>(selector: (state: RS) => T): T {
      const store = getRoomStore();
      if (!store)
        throw new Error(
          'Room store not initialized. Call createRoomStore first.',
        );
      return useStore(store, selector);
    }
    const useRoomStore = withRoomStoreApi<RS>(useRoomStoreHook, getRoomStore);

    return {createRoomStore, useRoomStore};
  };
}

function withRoomStoreApi<RS extends BaseRoomStoreState>(
  useRoomStore: <T>(selector: (state: RS) => T) => T,
  getStore: () => StoreApi<RS> | undefined,
): UseRoomStore<RS> {
  const getState: StoreApi<RS>['getState'] = () =>
    getStoreOrThrow(getStore).getState();
  const setState = ((...args: unknown[]) =>
    (getStoreOrThrow(getStore).setState as (...args: unknown[]) => void)(
      ...args,
    )) as StoreApi<RS>['setState'];
  const subscribe = ((...args: unknown[]) =>
    (getStoreOrThrow(getStore).subscribe as (...args: unknown[]) => unknown)(
      ...args,
    )) as StoreApi<RS>['subscribe'];
  const getInitialState: StoreApi<RS>['getInitialState'] = () =>
    getStoreOrThrow(getStore).getInitialState();

  return Object.assign(useRoomStore, {
    getState,
    setState,
    subscribe,
    getInitialState,
  });
}

function getStoreOrThrow<RS extends BaseRoomStoreState>(
  getStore: () => StoreApi<RS> | undefined,
): StoreApi<RS> {
  const store = getStore();
  if (!store) {
    throw new Error('Room store not initialized. Call createRoomStore first.');
  }
  return store;
}
