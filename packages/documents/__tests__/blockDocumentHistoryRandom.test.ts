import {closeHistory, redo, undo} from '@tiptap/pm/history';
import {type Node, Schema} from '@tiptap/pm/model';
import {EditorState, type Transaction} from '@tiptap/pm/state';
import {liftTarget} from '@tiptap/pm/transform';
import {applyExternalDocument} from '../src/BlockDocumentEditor/applyExternalDocument';
import {blockDocumentHistory} from '../src/BlockDocumentEditor/blockDocumentHistory';

const id = {default: null};
const schema = new Schema({
  marks: {bold: {}},
  nodes: {
    doc: {content: 'block+'},
    paragraph: {group: 'block', content: 'text*', attrs: {id}},
    blockquote: {group: 'block', content: 'block+', attrs: {id}},
    chart: {group: 'block', attrs: {id, config: {default: null}}},
    text: {},
  },
});
const bold = schema.mark('bold');
const p = (blockId: string, text: string) =>
  schema.node('paragraph', {id: blockId}, schema.text(text));
const chart = (blockId: string, config: string) =>
  schema.node('chart', {id: blockId, config});
const doc = (blocks: readonly Node[]) => schema.node('doc', null, blocks);

/** A person's edits interleaved with an agent's, in a repeatable order. */
function createSession(run: number, includeCopies = false) {
  let seed = run * 7919 + 1;
  const random = (n: number) => ((seed = (seed * 48271) % 2147483647) >> 3) % n;
  let nextId = 0;
  const initial = doc([p('a', 'AAAA'), p('b', 'BBBB'), chart('c', '1')]);
  let state = EditorState.create({
    doc: initial,
    plugins: [blockDocumentHistory()],
  });
  const dispatch = (tr: Transaction) => {
    state = state.apply(tr);
  };
  const sync = (
    blocks: readonly Node[],
    source: 'external' | 'editor-normalization',
  ) => dispatch(applyExternalDocument(state.tr, doc(blocks), source));
  // Blocks the agent wrote. The person never edits these.
  const agentBlocks = new Map<string, Node>();
  const log: string[] = [];

  function personEdits() {
    const own: {node: Node; pos: number; index: number}[] = [];
    state.doc.forEach((node, pos, index) => {
      if (!agentBlocks.has(node.attrs.id)) own.push({node, pos, index});
    });
    if (own.length === 0) return;
    const {node, pos, index} = own[random(own.length)]!;
    const end = pos + node.nodeSize;
    const tr = state.tr;
    const kind = random(8);
    if (kind <= 1 && node.isTextblock) {
      tr.insertText('human', pos + 1 + random(node.content.size + 1));
    } else if (kind === 2 && node.isTextblock && node.content.size > 1) {
      tr.split(pos + 2 + random(node.content.size - 1));
    } else if (kind === 3) {
      tr.insert(pos, [p(`p${nextId++}`, 'L'), p(`p${nextId++}`, 'M')]);
    } else if (kind === 4 && state.doc.childCount > 1) {
      tr.delete(pos, end);
    } else if (kind === 5 && node.isTextblock) {
      tr.wrap(tr.doc.resolve(pos + 1).blockRange()!, [
        {type: schema.nodes.blockquote!, attrs: {id: `p${nextId++}`}},
      ]);
    } else if (kind === 5 && node.type.name === 'blockquote') {
      const range = tr.doc.resolve(pos + 2).blockRange()!;
      tr.lift(range, liftTarget(range)!);
    } else if (kind === 6) {
      const following = own.find((block) => block.index === index + 1);
      const to = following ? end + following.node.nodeSize : end;
      if (tr.doc.rangeHasMark(pos, to, bold.type)) tr.removeMark(pos, to, bold);
      else tr.addMark(pos, to, bold);
    } else if (kind === 7 && node.type.name === 'chart') {
      tr.setNodeMarkup(pos, undefined, {...node.attrs, config: `p${nextId++}`});
    }
    if (!tr.docChanged) return;
    log.push(`person:${kind}`);
    // Edits in quick succession are undone together.
    dispatch(random(3) ? closeHistory(tr) : tr);

    // The editor assigns IDs after the edit, outside the undo history.
    const seen = new Set<string>();
    sync(
      state.doc.children.map((block) => {
        const known = block.attrs.id && !seen.has(block.attrs.id);
        const blockId = known ? block.attrs.id : `p${nextId++}`;
        seen.add(blockId);
        return known
          ? block
          : block.type.create({...block.attrs, id: blockId}, block.content);
      }),
      'editor-normalization',
    );
  }

  function agentEdits() {
    const blocks = [...state.doc.children];
    const index = random(blocks.length);
    const kind = random(includeCopies ? 5 : 4);
    if (kind === 3) {
      const [moved] = blocks.splice(index, 1);
      blocks.splice(random(blocks.length + 1), 0, moved!);
    } else if (kind === 4) {
      // A new block can have exactly the same content as its predecessor.
      const old = blocks[index]!;
      const blockId = `x${nextId++}`;
      const block = old.type.create({...old.attrs, id: blockId}, old.content);
      blocks[index] = block;
      agentBlocks.delete(old.attrs.id);
      agentBlocks.set(blockId, block);
    } else {
      // Insert a block, or rewrite an existing one.
      const blockId = kind === 2 ? blocks[index]!.attrs.id : `x${nextId}`;
      const block = random(2)
        ? chart(blockId, `agent ${nextId++}`)
        : p(blockId, `agent ${nextId++}`);
      blocks.splice(index, kind === 2 ? 1 : 0, block);
      agentBlocks.set(blockId, block);
    }
    log.push(`agent:${kind}`);
    sync(blocks, 'external');
  }

  return {
    initial,
    random,
    log,
    personEdits,
    agentEdits,
    doc: () => state.doc,
    undo: () => undo(state, dispatch),
    redo: () => redo(state, dispatch),
    lostAgentBlocks: () =>
      [...agentBlocks.values()].filter(
        (block) => !state.doc.children.some((current) => current.eq(block)),
      ),
  };
}

describe('blockDocumentHistory with random edits', () => {
  it.each([false, true])(
    'never changes or removes blocks that an agent wrote (include identical copies: %s)',
    (includeCopies) => {
      for (let run = 1; run <= 2000; run++) {
        const session = createSession(run, includeCopies);
        for (let i = 0; i < 8; i++) {
          if (session.random(2)) session.personEdits();
          else session.agentEdits();
        }
        for (const step of [session.undo, session.redo, session.undo]) {
          while (step()) {
            session.doc().check();
            const lost = session.lostAgentBlocks().map(String);
            expect({run, log: session.log, lost}).toMatchObject({lost: []});
          }
        }
      }
    },
  );

  it('undoes and redoes everything when nothing changed externally', () => {
    for (let run = 1; run <= 500; run++) {
      const session = createSession(run);
      for (let i = 0; i < 8; i++) session.personEdits();
      const edited = session.doc();
      while (session.undo());
      expect(session.doc().toJSON()).toEqual(session.initial.toJSON());
      while (session.redo());
      expect(session.doc().textContent).toBe(edited.textContent);
      expect(session.doc().childCount).toBe(edited.childCount);
    }
  });
});
