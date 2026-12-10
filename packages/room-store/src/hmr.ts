import type {StoreApi} from 'zustand/vanilla';

/**
 * Store API retained by the development HMR registry.
 *
 * Stores created with Zustand DevTools expose `devtools.cleanup`; callers that
 * replace a retained store must invoke it to release the old connection.
 */
export type HmrStoreApi<RS = any> = StoreApi<RS> & {
  devtools?: {cleanup: () => void};
};

/**
 * Dev-only: HMR store preservation utilities.
 * These are isolated and tree-shakable in production builds.
 *
 * Returns null in production, so all usages should be guarded with:
 * `if (DEV_HMR) { ... }`
 *
 *  The problem this solves is that during hot module replacement (HMR), the
 *  store module would get re-executed,but the closure's store variable would be
 *  undefined, causing the error when components tried to use useRoomStore.
 *
 *  The fix adds three key changes:
 *
 *  1. Creates a persistent registry on the window object that survives hot
 *     reloads. This stores all store instances by unique IDs.
 *  2. Each store creator gets a unique ID. Since the counter resets on hot
 *     reload but stores are created in the same order, the IDs remain
 *     consistent across reloads.
 *  3. Before creating a new store, it checks if one already exists in the
 *     registry from a previous hot reload. If found, it reuses the existing
 *     store, preserving all state and preventing initialization errors.
 *
 *  This ensures that:
 *  - Store state is preserved across hot reloads
 *  - No "Room store not initialized" errors during development
 *  - The store initialization only happens once, not on every hot reload
 *
 */
/** Whether development-only instrumentation should be enabled. */
export const IS_DEV = process.env.NODE_ENV === 'development';

export const DEV_HMR = (() => {
  if (!IS_DEV) {
    return null;
  }

  // Only initialize in development mode
  const registry =
    typeof window !== 'undefined'
      ? ((window as any).__SQLROOMS_STORE_REGISTRY__ ??= new Map<
          string,
          HmrStoreApi
        >())
      : new Map<string, HmrStoreApi>();
  let idCounter = 0;

  return {
    nextId: () => `store_${idCounter++}`,
    get: (id: string) => registry.get(id),
    set: (id: string, store: HmrStoreApi) => registry.set(id, store),
    delete: (id: string) => registry.delete(id),
  };
})();
