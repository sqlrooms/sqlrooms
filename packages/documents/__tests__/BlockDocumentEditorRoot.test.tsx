/**
 * @jest-environment jsdom
 */
import {jest} from '@jest/globals';
import {Node} from '@tiptap/core';
import type {Editor} from '@tiptap/react';
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import type {
  BlockDocumentContent,
  BlockDocumentNode,
} from '../src/BlockDocumentSliceConfig';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.unstable_mockModule('../src/block-settings/useBlockSettingsStore', () => ({
  useBlockSettingsStore: () => undefined,
}));
jest.unstable_mockModule(
  '../src/BlockDocumentEditor/BlockDocumentInsertItems',
  () => ({createDefaultBlockDocumentInsertItems: () => []}),
);
// The real node views need UI packages that these tests do not exercise.
for (const [file, name] of [
  ['BlockDocumentChartNode', 'blockDocumentChart'],
  ['BlockDocumentStatefulBlockNode', 'blockDocumentStatefulBlock'],
  ['BlockDocumentImageNode', 'blockDocumentImage'],
  ['BlockDocumentChartImageNode', 'blockDocumentChartImage'],
] as const) {
  jest.unstable_mockModule(
    `../src/BlockDocumentEditor/extensions/${file}`,
    () => ({
      [file]: Node.create({
        name,
        group: 'block',
        atom: true,
        renderHTML: () => ['div'],
      }),
    }),
  );
}

const {BlockDocumentEditorRoot} =
  await import('../src/BlockDocumentEditor/BlockDocumentEditorRoot');

const p = (id: string, text: string): BlockDocumentNode => ({
  type: 'paragraph',
  attrs: {id},
  content: [{type: 'text', text}],
});

async function renderEditorWith(
  content: BlockDocumentNode[],
  passSyncSourceId: boolean,
) {
  let editor!: Editor;
  let value: BlockDocumentContent = {type: 'doc', content};
  let sourceId: string | undefined;
  let nextId = 0;
  const generateBlockId = () => `generated-${nextId++}`;
  const root = createRoot(
    document.body.appendChild(document.createElement('div')),
  );
  const render = () =>
    act(async () =>
      root.render(
        <BlockDocumentEditorRoot
          documentId="document"
          value={value}
          syncSourceId={passSyncSourceId ? sourceId : undefined}
          generateBlockId={generateBlockId}
          onChange={(next, metadata) => {
            value = next;
            sourceId = metadata?.sourceId;
          }}
          onEditorReady={(ready) => {
            editor = ready;
          }}
        />,
      ),
    );
  await render();
  await render();

  return {
    ids: () => value.content.map((node) => node.attrs?.id),
    texts: () => value.content.map((node) => node.content?.[0]?.text),
    /** Leave the emitted value pending so an external update can arrive first. */
    editBeforeEcho: (change: (editor: Editor) => void) =>
      act(async () => change(editor)),
    /** Runs an editor change, then renders the value it saved. */
    async edit(change: (editor: Editor) => void) {
      await act(async () => change(editor));
      await render();
    },
    /** Changes the stored value the way a command does. */
    async external(next: BlockDocumentNode[]) {
      value = {type: 'doc', content: next};
      sourceId = undefined;
      await render();
    },
    endOf(id: string) {
      let end = -1;
      editor.state.doc.forEach((node, pos) => {
        if (node.attrs.id === id) end = pos + node.nodeSize - 1;
      });
      return end;
    },
    unmount: () => act(async () => root.unmount()),
  };
}

describe.each([
  ['with syncSourceId', true],
  ['without syncSourceId', false],
])('BlockDocumentEditorRoot undo %s', (_name, passSyncSourceId) => {
  const renderEditor = (content: BlockDocumentNode[]) =>
    renderEditorWith(content, passSyncSourceId);

  it('keeps an external change to another block', async () => {
    const view = await renderEditor([p('a', 'A'), p('b', 'B')]);
    await view.edit((editor) => {
      editor.commands.insertContentAt(view.endOf('a'), ' human');
    });
    await view.external([p('a', 'A human'), p('b', 'agent')]);
    expect(view.texts()).toEqual(['A human', 'agent']);

    await view.edit((editor) => editor.commands.undo());
    expect(view.texts()).toEqual(['A', 'agent']);

    await view.edit((editor) => editor.commands.redo());
    expect(view.texts()).toEqual(['A human', 'agent']);
    await view.unmount();
  });

  it('keeps pending redo when other blocks swap', async () => {
    const view = await renderEditor([p('a', 'A'), p('b', 'B'), p('c', 'C')]);
    await view.edit((editor) => {
      editor.commands.insertContentAt(view.endOf('a'), ' human');
    });
    await view.edit((editor) => editor.commands.undo());
    await view.external([p('a', 'A'), p('c', 'C'), p('b', 'B')]);
    await view.edit((editor) => editor.commands.redo());
    expect(view.texts()).toEqual(['A human', 'C', 'B']);
    expect(view.ids()).toEqual(['a', 'c', 'b']);
    await view.unmount();
  });

  it('keeps external blocks when undo restores a deleted paragraph after a reorder', async () => {
    const view = await renderEditor([p('a', 'A'), p('b', 'B'), p('c', 'C')]);
    await view.edit((editor) => {
      const from = view.endOf('a') + 1;
      editor.commands.deleteRange({from, to: view.endOf('b') + 1});
    });
    expect(view.ids()).toEqual(['a', 'c']);
    await view.external([p('c', 'C'), p('x', 'X'), p('a', 'A')]);
    await view.edit((editor) => editor.commands.undo());
    expect(view.ids()).toEqual(['b', 'c', 'x', 'a']);
    await view.edit((editor) => editor.commands.redo());
    expect(view.ids()).toEqual(['c', 'x', 'a']);
    await view.unmount();
  });

  it('collapses crossed selections while the editor is blurred', async () => {
    const view = await renderEditor([p('a', 'AA'), p('b', 'BB'), p('c', 'CC')]);
    await view.edit((editor) => {
      editor.commands.setTextSelection({
        from: view.endOf('a') - 1,
        to: view.endOf('b') - 1,
      });
    });
    await view.external([p('b', 'BB'), p('c', 'CC'), p('a', 'AA')]);
    await view.edit((editor) => {
      expect(editor.isFocused).toBe(false);
      expect(editor.state.selection.empty).toBe(true);
      editor.commands.insertContent('!');
    });
    expect(view.texts()).toEqual(['B!B', 'CC', 'AA']);
    await view.unmount();
  });

  it('preserves an external replacement that arrives before the split ID echo', async () => {
    const view = await renderEditor([p('a', 'AB')]);
    await view.editBeforeEcho((editor) => {
      editor.commands.setTextSelection(view.endOf('a') - 1);
      editor.commands.splitBlock();
    });
    expect(view.texts()).toEqual(['A', 'B']);
    expect(view.ids()[1]).not.toBe('x');
    await view.external([p('a', 'A'), p('x', 'B')]);
    await view.edit((editor) => editor.commands.undo());
    expect(view.ids()).toEqual(['a', 'x']);
    expect(view.texts()).toEqual(['A', 'B']);
    await view.unmount();
  });

  it('undoes a paragraph split that was given a new block ID', async () => {
    const view = await renderEditor([p('a', 'AB'), p('c', 'C')]);
    await view.edit((editor) => {
      editor.commands.setTextSelection(view.endOf('a') - 1);
      editor.commands.splitBlock();
    });
    expect(view.texts()).toEqual(['A', 'B', 'C']);
    expect(new Set(view.ids()).size).toBe(3);

    await view.edit((editor) => editor.commands.undo());
    expect(view.texts()).toEqual(['AB', 'C']);
    expect(view.ids()).toEqual(['a', 'c']);
    await view.unmount();
  });
});
