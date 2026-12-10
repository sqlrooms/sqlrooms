/**
 * The React-free half of the room store: the base slice, slice helpers and the
 * store factory without its React hook. `./BaseRoomStore` adds the hook
 * (zustand's `useStore`, which imports React) and re-exports everything here,
 * so existing imports keep working. Served by `@sqlrooms/room-store/core`.
 *
 * Import zustand through `zustand/vanilla` here: the `zustand` root also
 * evaluates `zustand/react`, which imports React.
 */
import {produce} from 'immer';
import {StateCreator, StoreApi, createStore} from 'zustand/vanilla';
import {devtools} from 'zustand/middleware';
import {DEV_HMR, IS_DEV} from './hmr';

// Re-export for convenience
export type {StateCreator};

export interface SliceFunctions {
  initialize?: () => Promise<void>;
  destroy?: () => Promise<void>;
}

export type BaseRoomStoreState = {
  room: {
    initialized: boolean;
    initialize: () => Promise<void>;
    destroy: () => Promise<void>;
    captureException: (exception: unknown, captureContext?: unknown) => void;
  };
};

export type BaseRoomStore<RS extends BaseRoomStoreState> = StoreApi<RS>;

export type CreateBaseRoomSliceProps = {
  captureException?: BaseRoomStoreState['room']['captureException'];
};

/**
 * Options accepted as the last argument of a store creator's `createRoomStore`
 * (see `createRoomStoreCreator`) and by {@link createVanillaRoomStore}.
 */
export type CreateRoomStoreOptions = {
  /**
   * Optional store key used for dev HMR reuse.
   * Provide a project-specific key to force recreation when it changes.
   */
  storeKey?: string;
  /**
   * Whether to connect the store to the Redux DevTools extension.
   * Defaults to `false`. Set to `true` to enable it (only takes effect in
   * development; production never connects the extension).
   */
  devtools?: boolean;
};

/** @internal Arguments of a store creator's `createRoomStore`. */
export type CreateRoomStoreArgs<TFactory extends (...args: any[]) => any> = [
  ...Parameters<TFactory>,
  CreateRoomStoreOptions?,
];

export function createBaseRoomSlice(
  props?: CreateBaseRoomSliceProps,
): StateCreator<BaseRoomStoreState> {
  return (_set, _get, store) => ({
    room: {
      initialized: false,
      initialize: async () => {
        await Promise.all(
          Object.entries(store.getState())
            .filter(
              ([key, slice]) =>
                key !== 'room' && isRoomSliceWithInitialize(slice),
            )
            .map(async ([_key, slice]) => {
              await slice.initialize();
            }),
        );
      },
      destroy: async () => {
        await Promise.all(
          Object.entries(store.getState())
            .filter(
              ([key, slice]) => key !== 'room' && isRoomSliceWithDestroy(slice),
            )
            .map(async ([_key, slice]) => {
              await slice.destroy();
            }),
        );
      },
      captureException:
        props?.captureException ??
        ((exception: unknown) => console.error(exception)),
    },
  });
}
/** @deprecated Use createBaseRoomSlice instead */
export const createRoomSlice = createBaseRoomSlice;

export function createSlice<
  SliceState,
  StoreState extends SliceState = BaseRoomStoreState & SliceState,
>(
  sliceCreator: (...args: Parameters<StateCreator<StoreState>>) => SliceState,
): StateCreator<SliceState> {
  return (set, get, store) =>
    sliceCreator(set, get as () => StoreState, store as StoreApi<StoreState>);
}

/** @deprecated Use createSlice instead */
export const createBaseSlice = createSlice;

/**
 * Create a room store without React: the same store `createRoomStore` returns
 * as `roomStore` (Redux DevTools opt-in and room initialization on the
 * client), without the `useRoomStore` hook. Read and update it with
 * `getState`, `setState` and `subscribe`.
 *
 * Each call builds a new store. In development it is kept for HMR reuse only
 * when you pass a `storeKey`: a later call with the same key returns it, and
 * DevTools names it `RoomStore:<storeKey>` (just `RoomStore` without a key).
 * Run `await roomStore.getState().room.destroy()` before dropping a store, so
 * its slices release what they hold (the DuckDB slice shuts down its
 * connector).
 *
 * Like `createRoomStore`, it initializes the room only where `window` exists.
 * In a Web Worker or a Node tool it skips that: run
 * `await roomStore.getState().room.initialize()` yourself to run the slices'
 * `initialize` (the DuckDB slice, for example, registers its commands there).
 * `room.initialized` is set only by the automatic path.
 *
 * @param stateCreator - The room's state creator, typically the base slice
 *   combined with feature slices
 * @param options - DevTools opt-in, and a `storeKey` for dev HMR reuse
 * @returns The room store
 *
 * @example
 * const roomStore = createVanillaRoomStore<RoomState>((set, get, store) => ({
 *   ...createBaseRoomSlice()(set, get, store),
 *   ...createCommandSlice()(set, get, store),
 * }));
 * roomStore.subscribe((state) => render(state));
 */
export function createVanillaRoomStore<RS extends BaseRoomStoreState>(
  stateCreator: StateCreator<RS>,
  options?: CreateRoomStoreOptions,
): StoreApi<RS> {
  const {createRoomStore} = createRoomStoreFactory<RS, () => StateCreator<RS>>(
    () => stateCreator,
    {vanilla: true},
  );
  return createRoomStore(options);
}

/**
 * @internal The store-creation logic shared by `createRoomStoreCreator`, which
 * adds the React hook, and {@link createVanillaRoomStore}.
 */
export function createRoomStoreFactory<
  RS extends BaseRoomStoreState,
  TFactory extends (...args: any[]) => StateCreator<RS>,
>(
  stateCreatorFactory: TFactory,
  {
    vanilla = false,
  }: {
    /**
     * Set by {@link createVanillaRoomStore}, which builds a new factory on
     * every call. Its stores get no automatic dev HMR key: no later call could
     * reuse one, so registering it would keep the store alive for the life of
     * the page. Only an explicit `storeKey` registers it. Its documented hosts
     * include workers and Node, so it also skips the client-only warning.
     */
    vanilla?: boolean;
  } = {},
): {
  createRoomStore: (...args: CreateRoomStoreArgs<TFactory>) => StoreApi<RS>;
  getRoomStore: () => StoreApi<RS> | undefined;
} {
  const defaultStoreKey = vanilla ? undefined : DEV_HMR?.nextId();
  let store: StoreApi<RS> | undefined;
  let currentStoreKey: string | undefined = defaultStoreKey;

  function isCreateRoomStoreOptions(
    value: unknown,
  ): value is CreateRoomStoreOptions {
    return (
      typeof value === 'object' &&
      value !== null &&
      ('storeKey' in value || 'devtools' in value)
    );
  }

  function createRoomStore(
    ...args: CreateRoomStoreArgs<TFactory>
  ): StoreApi<RS> {
    const lastArg = args[args.length - 1];
    const options = isCreateRoomStoreOptions(lastArg) ? lastArg : undefined;
    const factoryArgs = (
      options ? args.slice(0, -1) : args
    ) as Parameters<TFactory>;
    const storeKey = DEV_HMR
      ? (options?.storeKey ?? defaultStoreKey)
      : undefined;

    // Dev-only: Check for existing store from previous hot reload
    if (DEV_HMR && storeKey) {
      if (currentStoreKey && currentStoreKey !== storeKey) {
        const previousStore = DEV_HMR.get(currentStoreKey);
        if (previousStore) {
          previousStore.devtools?.cleanup();
          const state = previousStore.getState();
          if (isRoomSliceWithDestroy(state.room)) {
            state.room.destroy().catch((error: unknown) => {
              state.room.captureException(error);
            });
          }
        }
        DEV_HMR.delete(currentStoreKey);
      }
      currentStoreKey = storeKey;

      const existingStore = DEV_HMR.get(storeKey);
      if (existingStore) {
        store = existingStore;
        return existingStore;
      }
    }

    store = createStore(
      devtools(stateCreatorFactory(...factoryArgs), {
        name: storeKey ? `RoomStore:${storeKey}` : 'RoomStore',
        // Off by default; opt in via the `devtools` option. Tests and
        // production should not require the browser extension.
        enabled: IS_DEV && (options?.devtools ?? false),
        // The Redux DevTools extension JSON.stringifies the whole state on
        // every action. Loaded data (e.g. integer columns) can contain BigInt
        // values, which JSON.stringify cannot serialize, throwing
        // "Do not know how to serialize a BigInt" inside setState. Convert
        // BigInt to a string so DevTools serialization stays safe.
        serialize: {
          replacer: (_key: string, value: unknown) =>
            typeof value === 'bigint' ? value.toString() : value,
        },
      }),
    );

    // Dev-only: Register store for HMR preservation
    if (DEV_HMR && currentStoreKey) {
      DEV_HMR.set(currentStoreKey, store);
    }

    if (typeof window !== 'undefined') {
      (async () => {
        try {
          // Initialize the room
          await store.getState().room.initialize();
          // Set initialized to true after initialization
          store.setState((state) =>
            produce(state, (draft) => {
              draft.room.initialized = true;
            }),
          );
        } catch (error) {
          store.getState().room.captureException(error);
        }
      })();
    } else if (!vanilla) {
      console.warn(
        'Skipping room store initialization. The room store should only be used on the client.',
      );
    }
    return store;
  }

  return {createRoomStore, getRoomStore: () => store};
}

export function isRoomSliceWithInitialize(
  slice: unknown,
): slice is Required<Pick<SliceFunctions, 'initialize'>> {
  return (
    typeof slice === 'object' &&
    slice !== null &&
    'initialize' in slice &&
    typeof slice.initialize === 'function'
  );
}

export function isRoomSliceWithDestroy(
  slice: unknown,
): slice is Required<Pick<SliceFunctions, 'destroy'>> {
  return (
    typeof slice === 'object' &&
    slice !== null &&
    'destroy' in slice &&
    typeof slice.destroy === 'function'
  );
}
