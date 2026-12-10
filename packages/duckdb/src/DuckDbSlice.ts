// The slice lives in DuckDbSliceCore.ts, which the React-free `/core` entry
// imports. This module adds the React hook and keeps `dist/DuckDbSlice.js`
// exporting what it always has, for deep imports through the `./dist/*`
// passthrough.
import {BaseRoomStoreState, useBaseRoomStore} from '@sqlrooms/room-store';
import type {DuckDbSliceState} from './DuckDbSliceCore';

export * from './DuckDbSliceCore';

/**
 * @internal
 * Select values from the room store that includes the DuckDB slice.
 *
 * This is a typed wrapper around `useBaseRoomStore` that narrows the
 * state to `RoomStateWithDuckDb` so selectors can access `db` safely.
 *
 * @typeParam T - The selected slice of state returned by the selector
 * @param selector - Function that selects a value from the store state
 * @returns The selected value of type `T`
 */
export function useStoreWithDuckDb<T>(
  selector: (state: BaseRoomStoreState & DuckDbSliceState) => T,
): T {
  return useBaseRoomStore<DuckDbSliceState, T>((state) => selector(state));
}
