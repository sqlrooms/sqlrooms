import {describe, expect, it, jest} from '@jest/globals';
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

  it('leaves initialization to the caller in hosts without window', async () => {
    // Workers and Node tools have no `window`: the store is created, but the
    // slices' `initialize` only runs when the caller runs `room.initialize()`.
    const initialize = jest.fn(async () => {});
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const roomStore = core.createVanillaRoomStore<
        core.BaseRoomStoreState & {feature: {initialize: () => Promise<void>}}
      >((set, get, store) => ({
        ...core.createBaseRoomSlice()(set, get, store),
        feature: {initialize},
      }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(initialize).not.toHaveBeenCalled();

      await roomStore.getState().room.initialize();
      expect(initialize).toHaveBeenCalledTimes(1);
      expect(roomStore.getState().room.initialized).toBe(false);
      // That is the documented use here, not a mistake to warn about.
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('still warns when the React store is created without window', () => {
    // `createRoomStore` feeds React components, so running it on a server
    // (during SSR, say) is more likely a mistake.
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      root
        .createRoomStoreCreator<core.BaseRoomStoreState>()(
          core.createBaseRoomSlice,
        )
        .createRoomStore();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});
