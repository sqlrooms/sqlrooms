/**
 * @jest-environment jsdom
 */
import {describe, expect, test} from '@jest/globals';
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {
  createBaseRoomSlice,
  RoomStateProvider,
  type BaseRoomStoreState,
} from '@sqlrooms/room-store';
import {createStore} from 'zustand';
import {RoomShell} from '../src/RoomShell';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe('RoomShell', () => {
  test('renders static content without a room store', async () => {
    window.matchMedia ??= (() => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    const container = document.createElement('div');
    const root = createRoot(container);

    await act(async () => root.render(<RoomShell>Static content</RoomShell>));
    expect(container.textContent).toContain('Static content');

    await act(async () => root.unmount());
  });
});

describe('RoomShell.LoadingProgress', () => {
  test('renders with a base-only room store', async () => {
    const store = createStore<BaseRoomStoreState>()(createBaseRoomSlice());
    const container = document.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <RoomStateProvider roomStore={store}>
          <RoomShell.LoadingProgress />
        </RoomStateProvider>,
      );
    });

    expect(container.textContent).toBe('');

    await act(async () => root.unmount());
  });
});
