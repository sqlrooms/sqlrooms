import {jest} from '@jest/globals';
import {closeHistory, redo, undo} from '@tiptap/pm/history';
import {Fragment, type Node, Schema, Slice} from '@tiptap/pm/model';
import {EditorState, TextSelection, type Transaction} from '@tiptap/pm/state';
import {setBlockAttributes} from '../src/BlockDocumentEditor/updateBlockAttributes';
import {blockDocumentHistory} from '../src/BlockDocumentEditor/blockDocumentHistory';
import {
  applyExternalDocument,
  BlockMap,
} from '../src/BlockDocumentEditor/applyExternalDocument';

const id = {default: null};
const schema = new Schema({
  marks: {bold: {}},
  nodes: {
    doc: {content: 'block+'},
    blockDocumentTitle: {group: 'block', content: 'text*'},
    paragraph: {group: 'block', content: 'text*', attrs: {id}},
    blockquote: {group: 'block', content: 'block+', attrs: {id}},
    chart: {group: 'block', attrs: {id, config: {default: null}}},
    text: {},
  },
});

const title = (text: string) =>
  schema.node('blockDocumentTitle', null, schema.text(text));
const p = (blockId: string | null, text = '') =>
  schema.node('paragraph', {id: blockId}, text ? schema.text(text) : []);
const chart = (blockId: string, config: string) =>
  schema.node('chart', {id: blockId, config});
const doc = (...blocks: Node[]) => schema.node('doc', null, blocks);

function createEditor(initial: Node) {
  let state = EditorState.create({
    doc: initial,
    plugins: [blockDocumentHistory()],
  });
  const dispatch = (tr: Transaction) => {
    state = state.apply(tr);
  };
  const positionOf = (blockId: string) => {
    let found = -1;
    state.doc.forEach((node, pos) => {
      if (found < 0 && node.attrs.id === blockId) found = pos;
    });
    return found;
  };
  return {
    blocks: () => state.doc.children.map((n) => n.textContent || n.attrs),
    doc: () => state.doc,
    selection: () => state.selection,
    edit: (change: (tr: Transaction) => Transaction) =>
      dispatch(change(state.tr)),
    type: (blockId: string, text: string) =>
      dispatch(state.tr.insertText(text, positionOf(blockId) + 1)),
    positionOf,
    external(next: Node) {
      const tr = applyExternalDocument(state, next);
      expect(tr.doc.eq(next)).toBe(true);
      dispatch(tr);
      return tr;
    },
    undo: () => undo(state, dispatch),
    redo: () => redo(state, dispatch),
  };
}

describe('applyExternalDocument', () => {
  it('leaves an unchanged document alone', () => {
    const editor = createEditor(doc(title('T'), p('a', 'A')));
    expect(editor.external(doc(title('T'), p('a', 'A'))).docChanged).toBe(
      false,
    );
  });

  it('undoes only the local edit after another block changed', () => {
    const editor = createEditor(doc(title('T'), p('a', 'A'), p('b', 'B')));
    editor.type('a', 'human ');
    editor.external(doc(title('T'), p('a', 'human A'), p('b', 'agent B')));
    editor.undo();
    expect(editor.blocks()).toEqual(['T', 'A', 'agent B']);
  });

  it('cannot undo an external change', () => {
    const editor = createEditor(doc(p('a', 'A')));
    editor.external(doc(p('a', 'agent')));
    expect(editor.undo()).toBe(false);
    expect(editor.blocks()).toEqual(['agent']);
  });

  it('undoes a local edit between two changed blocks', () => {
    const editor = createEditor(doc(p('a', 'A'), p('b', 'B'), p('c', 'C')));
    editor.type('b', 'human ');
    editor.external(doc(p('a', 'agent'), p('b', 'human B'), p('c', 'agent')));
    editor.undo();
    expect(editor.blocks()).toEqual(['agent', 'B', 'agent']);
  });

  it('undoes a local edit after blocks were inserted, removed and moved', () => {
    const editor = createEditor(
      doc(p('a', 'A'), p('b', 'B'), p('c', 'C'), p('d', 'D')),
    );
    editor.type('b', 'human ');
    editor.external(
      doc(p('d', 'D'), p('new', 'new'), p('b', 'human B'), p('c', 'C')),
    );
    editor.undo();
    expect(editor.blocks()).toEqual(['D', 'new', 'B', 'C']);
  });

  it('restores a locally deleted block without reverting another block', () => {
    const editor = createEditor(doc(p('a', 'A'), p('b', 'B')));
    editor.edit((tr) => tr.delete(0, p('a', 'A').nodeSize));
    editor.external(doc(p('b', 'agent')));
    editor.undo();
    expect(editor.blocks()).toEqual(['A', 'agent']);
  });

  it('keeps an external rewrite of the text the user edited', () => {
    const editor = createEditor(doc(p('a', 'A'), p('b', 'B')));
    editor.type('a', 'human ');
    editor.external(doc(p('a', 'agent'), p('b', 'B')));
    editor.undo();
    expect(editor.blocks()).toEqual(['agent', 'B']);
  });

  it('keeps a chart in place when undoing a local change to it', () => {
    const editor = createEditor(doc(chart('a', '1'), p('b', 'B')));
    editor.edit((tr) =>
      tr.setNodeMarkup(0, undefined, {id: 'a', config: 'human'}),
    );
    editor.external(doc(chart('a', 'agent'), p('b', 'B')));
    editor.undo();
    expect(editor.blocks()).toEqual([{id: 'a', config: '1'}, 'B']);
  });

  it('does not undo typing in a replacement with identical text', () => {
    const editor = createEditor(doc(p('a', 'A')));
    editor.type('a', 'human ');
    const replacement = doc(p('b', 'human A'));
    editor.external(replacement);
    editor.undo();
    expect(editor.doc().eq(replacement)).toBe(true);
  });

  it('does not undo chart settings on a replacement chart', () => {
    const editor = createEditor(doc(chart('a', '1'), p('c', 'C')));
    editor.edit((tr) => setBlockAttributes(tr, 0, {config: 'human'}));
    const replacement = doc(chart('b', 'agent'), p('c', 'C'));
    editor.external(replacement);
    editor.undo();
    expect(editor.doc().toJSON()).toEqual(replacement.toJSON());
  });

  it.each(['a', 'b'])(
    'keeps typing in %s undoable across an adjacent swap',
    (id) => {
      const editor = createEditor(doc(p('a', 'A'), p('b', 'B'), p('c', 'C')));
      editor.type(id, 'human ');
      const swapped = doc(
        p('b', id === 'b' ? 'human B' : 'B'),
        p('a', id === 'a' ? 'human A' : 'A'),
        p('c', 'C'),
      );
      editor.external(swapped);
      editor.undo();
      expect(editor.blocks()).toEqual(['B', 'A', 'C']);
      editor.redo();
      expect(editor.doc().eq(swapped)).toBe(true);
    },
  );

  it('preserves an older undo event across an adjacent swap', () => {
    const editor = createEditor(doc(p('a', 'A'), p('b', 'B'), p('c', 'C')));
    editor.type('a', 'first ');
    editor.edit(closeHistory);
    editor.type('c', 'last ');
    editor.external(doc(p('b', 'B'), p('a', 'first A'), p('c', 'last C')));

    expect(editor.undo()).toBe(true);
    expect(editor.blocks()).toEqual(['B', 'first A', 'C']);
    expect(editor.undo()).toBe(true);
    expect(editor.blocks()).toEqual(['B', 'A', 'C']);
  });

  it('preserves a later redo event across an adjacent swap', () => {
    const editor = createEditor(doc(p('a', 'A'), p('b', 'B'), p('c', 'C')));
    editor.type('c', 'first ');
    editor.edit(closeHistory);
    editor.type('a', 'last ');
    editor.undo();
    editor.undo();
    editor.external(doc(p('b', 'B'), p('a', 'A'), p('c', 'C')));

    expect(editor.redo()).toBe(true);
    expect(editor.blocks()).toEqual(['B', 'A', 'first C']);
    expect(editor.redo()).toBe(true);
    expect(editor.blocks()).toEqual(['B', 'last A', 'first C']);
  });

  it('keeps both edits undoable when the edited blocks swap', () => {
    const editor = createEditor(doc(p('a', 'A'), p('b', 'B'), p('c', 'C')));
    editor.type('a', 'first ');
    editor.edit(closeHistory);
    editor.type('b', 'last ');
    const swapped = doc(p('b', 'last B'), p('a', 'first A'), p('c', 'agent C'));
    editor.external(swapped);
    editor.undo();
    expect(editor.blocks()).toEqual(['B', 'first A', 'agent C']);
    editor.undo();
    expect(editor.blocks()).toEqual(['B', 'A', 'agent C']);
    editor.redo();
    editor.redo();
    expect(editor.doc().eq(swapped)).toBe(true);
  });

  it('keeps typing undoable after moving a block past two others', () => {
    const editor = createEditor(doc(p('a', 'A'), p('b', 'B'), p('c', 'C')));
    editor.type('a', 'first ');
    editor.external(doc(p('b', 'B'), p('c', 'C'), p('a', 'first A')));
    editor.undo();
    expect(editor.blocks()).toEqual(['B', 'C', 'A']);
  });

  it('does not undo a split through a newly inserted chart', () => {
    const editor = createEditor(doc(p('a', 'AB'), p('c', 'C')));
    editor.type('c', 'first ');
    editor.edit(closeHistory);
    editor.edit((tr) => tr.split(2));
    editor.external(doc(p('a', 'A'), p('b', 'B'), p('c', 'first C')));
    const inserted = doc(
      p('a', 'A'),
      chart('x', 'agent'),
      p('b', 'B'),
      p('c', 'first C'),
    );
    editor.external(inserted);
    editor.undo();
    expect(editor.doc().eq(inserted)).toBe(true);
    editor.undo();
    expect(editor.blocks()).toEqual([
      'A',
      {id: 'x', config: 'agent'},
      'B',
      'C',
    ]);
  });

  it('keeps typing on either side of an inserted chart undoable', () => {
    const editor = createEditor(doc(p('a', 'A'), p('b', 'B')));
    editor.edit((tr) => tr.insertText('!', 2));
    editor.edit(closeHistory);
    editor.type('b', '?');
    editor.external(doc(p('a', 'A!'), chart('x', 'agent'), p('b', '?B')));
    editor.undo();
    editor.undo();
    expect(editor.blocks()).toEqual(['A', {id: 'x', config: 'agent'}, 'B']);
  });

  it('keeps a split undoable when both halves move together', () => {
    const editor = createEditor(doc(p('a', 'AB'), p('c', 'C')));
    editor.edit((tr) => tr.split(2));
    editor.external(doc(p('a', 'A'), p('b', 'B'), p('c', 'C')));
    editor.external(doc(p('c', 'C'), p('a', 'A'), p('b', 'B')));
    editor.undo();
    expect(editor.blocks()).toEqual(['C', 'AB']);
  });

  it('restores a deleted block as an insertion after its neighbors swap', () => {
    const editor = createEditor(doc(p('a', 'A'), p('b', 'B'), p('c', 'C')));
    editor.edit((tr) => tr.delete(3, 6));
    const reordered = doc(p('c', 'C'), p('x', 'X'), p('a', 'A'));
    editor.external(reordered);
    editor.undo();
    expect(editor.blocks()).toEqual(['B', 'C', 'X', 'A']);
    editor.redo();
    expect(editor.doc().eq(reordered)).toBe(true);
  });

  it('skips undo of a multi-paragraph paste across an inserted chart', () => {
    const editor = createEditor(doc(p('a', 'AZ')));
    const paste = new Slice(
      Fragment.fromArray([p('a', 'X'), p('b', 'Y')]),
      1,
      1,
    );
    editor.edit((tr) => tr.replace(2, 2, paste));
    const inserted = doc(p('a', 'AX'), chart('x', 'agent'), p('b', 'YZ'));
    editor.external(inserted);
    editor.undo();
    expect(editor.doc().eq(inserted)).toBe(true);
    expect(editor.redo()).toBe(false);
  });

  it('skips a pasted range when an interior block is replaced at the same size', () => {
    const editor = createEditor(doc(p('a', 'A')));
    editor.edit((tr) => tr.insert(3, [p('b', 'B'), p('c', 'C'), p('d', 'D')]));
    const replaced = doc(p('a', 'A'), p('b', 'B'), p('x', 'X'), p('d', 'D'));
    editor.external(replaced);
    editor.undo();
    expect(editor.doc().eq(replaced)).toBe(true);
  });

  it('undoes a pasted range that moves intact and preserves its new neighbors', () => {
    const editor = createEditor(doc(p('a', 'A')));
    editor.edit((tr) => tr.insert(3, [p('b', 'B'), p('c', 'C')]));
    const moved = doc(
      p('b', 'B'),
      p('c', 'C'),
      chart('x', 'agent'),
      p('a', 'A'),
    );
    editor.external(moved);
    editor.undo();
    expect(editor.blocks()).toEqual([{id: 'x', config: 'agent'}, 'A']);
    editor.redo();
    expect(editor.doc().eq(moved)).toBe(true);
  });

  it('restores the last character when both neighbors were rewritten', () => {
    const editor = createEditor(doc(p('a', 'A'), p('b', 'B'), p('c', 'C')));
    editor.edit((tr) => tr.delete(4, 5));
    const rewritten = doc(p('a', 'agent A'), p('b'), p('c', 'agent C'));
    editor.external(rewritten);
    editor.undo();
    expect(editor.blocks()).toEqual(['agent A', 'B', 'agent C']);
    editor.redo();
    expect(editor.doc().eq(rewritten)).toBe(true);
  });

  it('maps each external update a bounded number of times during undo', () => {
    const editor = createEditor(doc(p('a', 'A'), p('b', 'B')));
    editor.type('a', 'human ');
    const updates = 100;
    for (let i = 0; i < updates; i++) {
      editor.external(doc(p('a', 'human A'), p('b', String(i))));
    }
    // Count lookups instead of timing the test on different CI machines.
    const lookup = jest.spyOn(BlockMap.prototype, 'mapResult');
    try {
      editor.undo();
      expect(editor.blocks()).toEqual(['A', '99']);
      expect(lookup.mock.calls.length).toBeLessThan(updates * 20);
    } finally {
      lookup.mockRestore();
    }
  });

  it('restores a deletion between two rewritten neighbors', () => {
    const editor = createEditor(
      doc(p('a', 'A'), p('b', 'B'), p('c', 'C'), p('d', 'D')),
    );
    editor.edit((tr) => tr.delete(3, 6));
    const rewritten = doc(p('a', 'agent A'), p('c', 'agent C'), p('d', 'D'));
    editor.external(rewritten);
    editor.undo();
    expect(editor.blocks()).toEqual(['agent A', 'B', 'agent C', 'D']);
    editor.redo();
    expect(editor.doc().eq(rewritten)).toBe(true);
  });

  it('recovers typing in a deleted block after undo restores it across a reorder', () => {
    const editor = createEditor(doc(p('a', 'A'), p('b', 'B'), p('c', 'C')));
    editor.type('b', 'human ');
    editor.edit(closeHistory);
    editor.edit((tr) => tr.delete(3, editor.positionOf('c')));
    const reordered = doc(p('c', 'C'), p('x', 'X'), p('a', 'A'));
    editor.external(reordered);
    editor.undo();
    expect(editor.blocks()).toEqual(['human B', 'C', 'X', 'A']);
    editor.undo();
    expect(editor.blocks()).toEqual(['B', 'C', 'X', 'A']);
    editor.redo();
    editor.redo();
    expect(editor.doc().eq(reordered)).toBe(true);
  });

  it('does not restore bold on a paragraph inserted between formatted blocks', () => {
    const bold = schema.mark('bold');
    const strong = (id: string, text: string) =>
      schema.node('paragraph', {id}, schema.text(text, [bold]));
    const a = strong('a', 'A'),
      b = strong('b', 'B');
    const editor = createEditor(doc(a, b));
    editor.edit((tr) => tr.removeMark(1, 5, bold));
    const x = p('x', 'X');
    const inserted = doc(p('a', 'A'), x, p('b', 'B'));
    editor.external(inserted);
    editor.undo();
    expect(editor.doc().eq(doc(a, x, b))).toBe(true);
    editor.redo();
    expect(editor.doc().eq(inserted)).toBe(true);
  });

  it('does not mistake an external empty paragraph for an unnormalized split', () => {
    const editor = createEditor(doc(p('a', 'A'), p('c', 'C')));
    editor.edit((tr) => tr.split(2));
    const inserted = doc(p('a', 'A'), p('x'), p('b'), p('c', 'C'));
    editor.external(inserted);
    editor.undo();
    expect(editor.doc().eq(inserted)).toBe(true);
  });

  it.each([
    [2, 6],
    [6, 2],
  ])(
    'collapses crossed history bookmarks after a reorder (%i to %i)',
    (anchor, head) => {
      const editor = createEditor(
        doc(p('a', 'AA'), p('b', 'BB'), p('c', 'CC')),
      );
      editor.edit((tr) =>
        tr.setSelection(TextSelection.create(tr.doc, anchor, head)),
      );
      editor.edit((tr) => tr.addMark(2, 6, schema.mark('bold')));
      const [a, b, c] = editor.doc().children;
      const moved = doc(b!, c!, a!);
      editor.external(moved);
      editor.undo();
      expect(editor.selection().empty).toBe(true);
      expect(editor.blocks()).toEqual(['BB', 'CC', 'AA']);
      editor.redo();
      expect(editor.doc().eq(moved)).toBe(true);
      expect(editor.selection().empty).toBe(true);
      editor.edit((tr) => tr.insertText('!'));
      expect(editor.doc().child(1).eq(c!)).toBe(true);
    },
  );

  it.each([true, false])(
    'guards lift and insertion undo with external chart = %s',
    (insertChart) => {
      const a = p('a', 'A'),
        b = p('b', 'B'),
        c = p('c', 'C');
      const quote = schema.node('blockquote', {id: 'quote'}, [b, c]);
      const editor = createEditor(doc(a));
      editor.edit((tr) => tr.insert(a.nodeSize, quote));
      editor.edit(closeHistory);
      editor.edit((tr) =>
        tr.lift(tr.doc.resolve(5).blockRange(tr.doc.resolve(8))!, 0),
      );
      const lifted = doc(
        a,
        b,
        ...(insertChart ? [chart('x', 'agent')] : []),
        c,
      );
      editor.external(lifted);
      editor.undo();
      expect(editor.doc().eq(insertChart ? lifted : doc(a, quote))).toBe(true);
      editor.undo();
      expect(editor.doc().eq(insertChart ? lifted : doc(a))).toBe(true);
      editor.redo();
      editor.redo();
      expect(editor.doc().eq(lifted)).toBe(true);
    },
  );

  it('keeps typing undoable when a missing ID is assigned', () => {
    const editor = createEditor(doc(p(null, 'A')));
    editor.edit((tr) => tr.insertText('human ', 1));
    editor.external(doc(p('a', 'human A')));
    editor.undo();
    expect(editor.doc().eq(doc(p('a', 'A')))).toBe(true);
  });

  it('keeps a split undoable after normalization assigns the new ID', () => {
    const editor = createEditor(doc(p('a', 'AB'), p('c', 'C')));
    editor.edit((tr) => tr.split(2));
    editor.external(doc(p('a', 'A'), p('b', 'B'), p('c', 'C')));
    editor.undo();
    expect(editor.blocks()).toEqual(['AB', 'C']);
  });

  it('reaches any target document', () => {
    let seed = 1;
    const random = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const randomDoc = () => {
      const ids = ['a', 'b', 'c', 'd', 'e', 'f']
        .map((blockId) => [random(1000), blockId] as const)
        .sort(([x], [y]) => x - y)
        .slice(0, 1 + random(6));
      return doc(
        title(`T${random(2)}`),
        ...ids.map(([, blockId]) =>
          random(3) === 0
            ? chart(blockId, `${random(2)}`)
            : p(random(6) === 0 ? null : blockId, `${random(3)}`),
        ),
      );
    };
    for (let i = 0; i < 500; i++) {
      createEditor(randomDoc()).external(randomDoc());
    }
  });
});
