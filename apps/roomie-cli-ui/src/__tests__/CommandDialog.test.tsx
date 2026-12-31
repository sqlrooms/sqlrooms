/** @jest-environment jsdom */
import {expect, it, jest} from '@jest/globals';
import {act} from 'react';
import {createRoot} from 'react-dom/client';

const invokeCommand = jest
  .fn<
    (
      id: string,
      input: unknown,
      invocation: unknown,
    ) => Promise<{success: boolean}>
  >()
  .mockResolvedValue({success: true});
const state = {
  artifacts: {config: {currentArtifactId: 'document'}},
  db: {tables: []},
  commands: {invokeCommand},
};
let caption = 'Old';
jest.unstable_mockModule('../store', () => ({
  connector: {},
  roomStore: {getState: () => state},
  useRoomStore: (selector: (value: typeof state) => unknown) => selector(state),
}));
jest.unstable_mockModule('@sqlrooms/duckdb', () => ({
  getTableIdentity: String,
}));
jest.unstable_mockModule('../auth', () => ({authorizedFetch: jest.fn()}));
jest.unstable_mockModule('../Document', () => ({
  documentBlocks: () => [{id: 'a', type: 'chart', config: {}, caption}],
  documentBlockVersion: () => `version of ${caption}`,
}));
const {CommandDialog} = await import('../CommandDialog');

it('edits the current block content with the matching version', async () => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true});
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <CommandDialog title="Edit document blocks" onClose={() => {}} />,
    ),
  );
  // An agent changes the block after the dialog opened.
  caption = 'Agent';
  const select = host.querySelector('select')!;
  await act(async () => {
    select.value = 'a';
    select.dispatchEvent(new Event('change', {bubbles: true}));
  });
  caption = 'Later';
  // Another command can select a document with an identical local block.
  state.artifacts.config.currentArtifactId = 'another-document';
  await act(async () =>
    root.render(
      <CommandDialog title="Edit document blocks" onClose={() => {}} />,
    ),
  );
  const apply = [...host.querySelectorAll('button')].find(
    (button) => button.textContent === 'Apply',
  )!;
  await act(async () => apply.click());

  expect(invokeCommand).toHaveBeenCalledWith(
    'block-document.update-block',
    expect.objectContaining({
      artifactId: 'document',
      expectedVersion: 'version of Agent',
      block: expect.objectContaining({caption: 'Agent'}),
    }),
    {surface: 'palette'},
  );
  await act(async () => root.unmount());
});
