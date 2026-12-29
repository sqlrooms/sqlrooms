import {closeHistory, redo, undo} from '@tiptap/pm/history';
import {Fragment, type Node, Schema, Slice} from '@tiptap/pm/model';
import {EditorState, TextSelection, type Transaction} from '@tiptap/pm/state';
import {blockDocumentHistory} from '../src/BlockDocumentEditor/blockDocumentHistory';
import {applyExternalDocument} from '../src/BlockDocumentEditor/applyExternalDocument';

const id = {default: null};
const schema = new Schema({
  marks: {bold: {}},
  nodes: {
    doc: {content: 'block+'},
    blockDocumentTitle: {group: 'block', content: 'text*'},
    paragraph: {group: 'block', content: 'text*', attrs: {id}},
    blockquote: {group: 'block', content: 'block+', attrs: {id}},
    blockDocumentStatefulBlock: {
      group: 'block',
      attrs: {
        id,
        blockType: {default: 'map'},
        blockInstanceId: {default: null},
        ownership: {default: 'owned'},
      },
    },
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
    edit: (change: (tr: Transaction) => Transaction) =>
      dispatch(change(state.tr)),
    type: (blockId: string, text: string) =>
      dispatch(state.tr.insertText(text, positionOf(blockId) + 1)),
    positionOf,
    normalize(next: Node) {
      dispatch(applyExternalDocument(state.tr, next, 'editor-normalization'));
      expect(state.doc.eq(next)).toBe(true);
    },
    external(next: Node) {
      const tr = applyExternalDocument(state.tr, next);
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

  it('updates only the changed chart in a large ordered document', () => {
    const blocks = Array.from({length: 10_000}, (_, i) => p(String(i), 'text'));
    blocks[5000] = chart('5000', 'initial');
    const editor = createEditor(doc(...blocks));
    blocks[5000] = chart('5000', 'updated');
    expect(editor.external(doc(...blocks)).steps).toHaveLength(1);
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

  it('undoes local chart settings only while they are unchanged', () => {
    const editor = createEditor(doc(chart('a', '1'), p('b', 'B')));
    editor.edit((tr) =>
      tr.setNodeMarkup(0, undefined, {id: 'a', config: 'human'}),
    );
    editor.external(doc(chart('a', 'human'), p('b', 'agent')));
    editor.undo();
    expect(editor.blocks()).toEqual([{id: 'a', config: '1'}, 'agent']);
    editor.redo();

    editor.external(doc(chart('a', 'agent'), p('b', 'agent')));
    editor.undo();
    expect(editor.blocks()).toEqual([{id: 'a', config: 'agent'}, 'agent']);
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
    editor.edit((tr) => tr.setNodeAttribute(0, 'config', 'human'));
    const replacement = doc(chart('b', 'agent'), p('c', 'C'));
    editor.external(replacement);
    editor.undo();
    expect(editor.doc().toJSON()).toEqual(replacement.toJSON());
  });

  it('keeps an identical replacement chart when undoing a node view edit', () => {
    const editor = createEditor(doc(chart('a', 'old'), p('c', 'C')));
    editor.edit((tr) =>
      tr.setNodeMarkup(0, undefined, {id: 'a', config: 'new'}),
    );
    const replacement = doc(chart('x', 'new'), p('c', 'C'));
    editor.external(replacement);
    editor.undo();
    expect(editor.doc().eq(replacement)).toBe(true);
    expect(editor.redo()).toBe(false);
  });

  it.each(['C', ''])(
    'preserves a replacement with identical text "%s" inside a paste',
    (text) => {
      const editor = createEditor(doc(p('a', 'A')));
      editor.edit((tr) =>
        tr.insert(3, [p('b', 'B'), p('c', text), p('d', 'D')]),
      );
      const replacement = doc(
        p('a', 'A'),
        p('b', 'B'),
        p('x', text),
        p('d', 'D'),
      );
      editor.external(replacement);
      editor.undo();
      expect(editor.doc().eq(replacement)).toBe(true);
      expect(editor.redo()).toBe(false);
    },
  );

  it.each([null, 'b'])(
    'protects a replacement after a pasted ID %s was normalized',
    (id) => {
      const editor = createEditor(doc(p('a', 'A')));
      editor.edit((tr) => tr.insert(3, [p('b', 'B'), p(id, 'C'), p('d', 'D')]));
      editor.normalize(doc(p('a', 'A'), p('b', 'B'), p('c', 'C'), p('d', 'D')));
      const replacement = doc(
        p('a', 'A'),
        p('b', 'B'),
        p('x', 'C'),
        p('d', 'D'),
      );
      editor.external(replacement);
      editor.undo();
      expect(editor.doc().eq(replacement)).toBe(true);
    },
  );

  it.each([true, false])(
    'undoes an owned copy only while its normalized instance survives (external change: %s)',
    (changed) => {
      const block = (id: string, blockInstanceId: string) =>
        schema.node('blockDocumentStatefulBlock', {id, blockInstanceId});
      const original = block('a', 'map-1');
      const editor = createEditor(doc(original));
      editor.edit((tr) => tr.insert(1, original));
      const normalized = doc(original, block('b', 'b'));
      editor.normalize(normalized);
      const external = doc(original, block('b', 'external'));
      if (changed) editor.external(external);
      editor.undo();
      expect(editor.doc().eq(changed ? external : doc(original))).toBe(true);
      if (!changed) {
        editor.redo();
        expect(editor.doc().eq(normalized)).toBe(true);
      }
    },
  );

  it.each([null, 'external', 'b'])(
    'tracks a generated instance when the copy ID is taken (external instance: %s)',
    (externalId) => {
      const block = (id: string, blockInstanceId: string) =>
        schema.node('blockDocumentStatefulBlock', {id, blockInstanceId});
      const original = block('a', 'b');
      const editor = createEditor(doc(original));
      editor.edit((tr) => tr.insert(1, block('b', 'b')));
      const normalized = doc(original, block('b', 'generated'));
      editor.normalize(normalized);
      if (externalId) {
        const replacement = doc(original, block('b', externalId));
        editor.external(replacement);
        editor.undo();
        expect(editor.doc().eq(replacement)).toBe(true);
      } else {
        editor.undo();
        expect(editor.doc().eq(doc(original))).toBe(true);
        editor.redo();
        expect(editor.doc().eq(normalized)).toBe(true);
      }
    },
  );

  it('protects a replacement after the split ID has been assigned', () => {
    const editor = createEditor(doc(p('a', 'AB')));
    editor.edit((tr) => tr.split(2));
    editor.normalize(doc(p('a', 'A'), p('b', 'B')));
    const replacement = doc(p('a', 'A'), p('x', 'B'));
    editor.external(replacement);
    editor.undo();
    expect(editor.doc().eq(replacement)).toBe(true);
  });

  it('drops undo for a moved block and keeps it for the others', () => {
    const editor = createEditor(doc(p('a', 'A'), p('b', 'B'), p('c', 'C')));
    editor.type('b', 'first ');
    editor.edit(closeHistory);
    editor.type('a', 'last ');
    editor.external(doc(p('b', 'first B'), p('c', 'C'), p('a', 'last A')));
    editor.undo();
    expect(editor.blocks()).toEqual(['first B', 'C', 'last A']);
    editor.undo();
    expect(editor.blocks()).toEqual(['B', 'C', 'last A']);
  });

  it('does not undo a split through a newly inserted chart', () => {
    const editor = createEditor(doc(p('a', 'AB'), p('c', 'C')));
    editor.type('c', 'first ');
    editor.edit(closeHistory);
    editor.edit((tr) => tr.split(2));
    editor.normalize(doc(p('a', 'A'), p('b', 'B'), p('c', 'first C')));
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
    editor.normalize(doc(p('a', 'A'), p('b', 'B'), p('c', 'C')));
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

  it('keeps a chart inserted into typing that was split', () => {
    const editor = createEditor(doc(p('a', 'A')));
    editor.type('a', 'human ');
    editor.edit(closeHistory);
    editor.edit((tr) => tr.split(3));
    editor.external(doc(p('a', 'hu'), chart('x', 'agent'), p('b', 'man A')));
    const inserted = editor.doc();
    editor.undo();
    editor.undo();
    expect(editor.doc().eq(inserted)).toBe(true);
  });

  it('undoes consecutive typing in one step', () => {
    const editor = createEditor(doc(p('a', 'A'), p('b', 'B')));
    for (const [i, letter] of [...'typed '].entries()) {
      editor.edit((tr) => tr.insertText(letter, i + 1));
    }
    editor.external(doc(p('a', 'typed A'), p('b', 'agent')));
    editor.undo();
    expect(editor.blocks()).toEqual(['A', 'agent']);
    editor.redo();
    expect(editor.blocks()).toEqual(['typed A', 'agent']);
  });

  it('keeps charts inserted into a paste that was partly deleted', () => {
    const editor = createEditor(doc(p('a', 'A')));
    editor.edit((tr) => tr.insert(0, [p('x', 'X'), p('y', 'Y')]));
    editor.edit(closeHistory);
    editor.type('x', 'human ');
    editor.edit(closeHistory);
    editor.edit((tr) =>
      tr.delete(editor.positionOf('y'), editor.positionOf('a')),
    );
    editor.external(doc(p('x', 'human X'), chart('c', 'agent'), p('a', 'A')));
    editor.undo();
    editor.undo();
    editor.undo();
    expect(editor.blocks()).toEqual([
      'X',
      {id: 'c', config: 'agent'},
      'Y',
      'A',
    ]);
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
    'does not select an unrelated block after a reorder (%i to %i)',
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
      expect(editor.blocks()).toEqual(['BB', 'CC', 'AA']);
      editor.redo();
      expect(editor.doc().eq(moved)).toBe(true);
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
    editor.normalize(doc(p('a', 'human A')));
    editor.undo();
    expect(editor.doc().eq(doc(p('a', 'A')))).toBe(true);
  });

  it('keeps a split undoable after normalization assigns the new ID', () => {
    const editor = createEditor(doc(p('a', 'AB'), p('c', 'C')));
    editor.edit((tr) => tr.split(2));
    editor.normalize(doc(p('a', 'A'), p('b', 'B'), p('c', 'C')));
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
