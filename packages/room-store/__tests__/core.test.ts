import {describe, expect, it} from '@jest/globals';
import * as core from '../src/core';
import * as root from '../src/index';

/**
 * Root values that need React. Every other root value must also be exported by
 * `@sqlrooms/room-store/core`, so a new export has to be placed consciously.
 */
const REACT_ONLY = [
  'RoomStateContext',
  'RoomStateProvider',
  'createRoomStore',
  'createRoomStoreCreator',
  'useBaseRoomStore',
  'useRoomStoreApi',
];

describe('@sqlrooms/room-store/core', () => {
  it('exports every root value except the React ones', () => {
    const expected = Object.keys(root)
      .filter((name) => !REACT_ONLY.includes(name))
      .sort();
    expect(Object.keys(core).sort()).toEqual(expected);
  });

  it('re-exports the same bindings as the root', () => {
    for (const name of Object.keys(core) as (keyof typeof core)[]) {
      expect(core[name]).toBe(root[name]);
    }
  });

  it('creates and initializes a room store without React', async () => {
    // Like `createRoomStore`, it initializes the room only on the client.
    (globalThis as any).window = {};
    try {
      const roomStore = core.createVanillaRoomStore<
        core.BaseRoomStoreState & core.CommandSliceState
      >((set, get, store) => ({
        ...core.createBaseRoomSlice()(set, get, store),
        ...core.createCommandSlice()(set, get, store),
      }));

      expect(core.hasCommandSliceState(roomStore.getState())).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(roomStore.getState().room.initialized).toBe(true);
    } finally {
      delete (globalThis as any).window;
    }
  });
});
