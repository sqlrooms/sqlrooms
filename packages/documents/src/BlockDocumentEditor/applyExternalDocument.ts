import {history, redo, redoDepth, undo, undoDepth} from '@tiptap/pm/history';
import type {Node as ProseMirrorNode} from '@tiptap/pm/model';
import type {EditorState, Transaction} from '@tiptap/pm/state';
import {BLOCK_DOCUMENT_TITLE_NODE_NAME} from './extensions/BlockDocumentTitleNode';
import {setBlockAttributes} from './updateBlockAttributes';

type Block = {node: ProseMirrorNode; pos: number; key?: string};

function topLevelBlocks(doc: ProseMirrorNode): Block[] {
  const blocks: Block[] = [];
  const seen = new Set<string>();
  doc.forEach((node, pos) => {
    // Splitting a block copies its ID. Only the first occurrence keeps it.
    const key = blockKey(node);
    if (key && !seen.has(key)) {
      seen.add(key);
      blocks.push({node, pos, key});
    } else {
      blocks.push({node, pos});
    }
  });
  return blocks;
}

function blockKey(node: ProseMirrorNode): string | undefined {
  // The title has no ID, but there is only ever one.
  if (node.type.name === BLOCK_DOCUMENT_TITLE_NODE_NAME) return node.type.name;
  return typeof node.attrs.id === 'string' && node.attrs.id
    ? `id:${node.attrs.id}`
    : undefined;
}

// Reconfiguring preserves history by plugin key while keeping other plugins
// from running on the preview transactions. Each branch starts at the live doc.
function blocksWithHistory(state: EditorState, current: Block[]) {
  const start = state.reconfigure({plugins: [history()]});
  const edited = new Set<ProseMirrorNode>();
  function preview(command: typeof undo, depth: number) {
    let cursor = start;
    const advance = (tr: Transaction) => {
      cursor = cursor.apply(tr);
      // Unchanged blocks retain their node identity across transactions.
      const unchanged = new Set(cursor.doc.children);
      for (const {node} of current) {
        if (!unchanged.has(node)) edited.add(node);
      }
    };
    for (let i = 0; i < depth; i++) {
      if (!command(cursor, advance)) break;
    }
  }
  preview(undo, undoDepth(start));
  preview(redo, redoDepth(start));
  return edited;
}

/**
 * Pairs `[currentIndex, nextIndex]` of blocks with the same ID, limited to the
 * largest set that keeps its order. A moved block is left out, so moving one
 * block does not count as replacing all the blocks it moved past.
 */
function matchBlocks(
  state: EditorState,
  current: Block[],
  next: Block[],
): [number, number][] {
  const currentIndexes = new Map<string, number>();
  current.forEach(({key}, index) => {
    if (key !== undefined) currentIndexes.set(key, index);
  });
  const pairs = next.flatMap(({key}, nextIndex): [number, number][] => {
    const index = key === undefined ? undefined : currentIndexes.get(key);
    return index === undefined ? [] : [[index, nextIndex]];
  });

  if (pairs.every(([index], i) => !i || pairs[i - 1]![0] < index)) return pairs;

  // A swap alone cannot tell us which block moved.
  const edited = blocksWithHistory(state, current);

  // Longest increasing subsequence, breaking ties by the number of edited
  // blocks retained. The bonus for all edits together is less than one match.
  const scores: number[] = [];
  const previous: number[] = [];
  let last = -1;
  pairs.forEach(([index], i) => {
    const weight = pairs.length + 1 + Number(edited.has(current[index]!.node));
    scores[i] = weight;
    previous[i] = -1;
    for (let j = 0; j < i; j++) {
      if (pairs[j]![0] < index && scores[j]! + weight > scores[i]!) {
        scores[i] = scores[j]! + weight;
        previous[i] = j;
      }
    }
    if (last < 0 || scores[i]! > scores[last]!) last = i;
  });
  const matches: [number, number][] = [];
  for (let i = last; i >= 0; i = previous[i]!) matches.unshift(pairs[i]!);
  return matches;
}

/** Whether two nodes differ in their attributes at most. */
function sameContent(a: ProseMirrorNode, b: ProseMirrorNode): boolean {
  return a.type === b.type && a.content.eq(b.content);
}

/**
 * Turns the editor's document into `nextDoc`, a version that came from
 * outside the editor, such as an agent's command.
 *
 * Only blocks that differ are touched, and the transaction is kept out of the
 * undo history. Undo then reverts the person's own edits and leaves changes to
 * other blocks alone. Replacing the whole document would instead discard the
 * positions that the person's earlier edits refer to.
 *
 * If both changed the same block, undo either has no effect on it or, for
 * blocks without editable content such as charts, restores its earlier
 * attributes.
 */
export function applyExternalDocument(
  state: EditorState,
  nextDoc: ProseMirrorNode,
): Transaction {
  const tr = state.tr;
  const current = topLevelBlocks(tr.doc);
  const next = topLevelBlocks(nextDoc);
  const matches = matchBlocks(state, current, next);

  // Work backwards so that earlier positions stay valid.
  let currentEnd = current.length;
  let nextEnd = next.length;
  for (let i = matches.length - 1; i >= -1; i--) {
    const [currentIndex, nextIndex] = matches[i] ?? [-1, -1];

    // Unmatched blocks after this match: inserted, removed, moved, or waiting
    // for normalization to assign their ID.
    const removed = current.slice(currentIndex + 1, currentEnd);
    const added = next.slice(nextIndex + 1, nextEnd);
    const onlyAttributesChanged =
      removed.length === added.length &&
      removed.every(
        ({node, key}, j) =>
          key === undefined && sameContent(node, added[j]!.node),
      );
    if (onlyAttributesChanged) {
      removed.forEach((block, j) =>
        setBlockAttributes(tr, block.pos, added[j]!.node.attrs),
      );
    } else {
      const from = current[currentIndex + 1]?.pos ?? tr.doc.content.size;
      const lastRemoved = removed[removed.length - 1];
      const to = lastRemoved
        ? lastRemoved.pos + lastRemoved.node.nodeSize
        : from;
      if (added.length > 0) {
        tr.replaceWith(
          from,
          to,
          added.map(({node}) => node),
        );
      } else {
        tr.delete(from, to);
      }
    }

    if (i < 0) break;
    const block = current[currentIndex]!;
    const nextNode = next[nextIndex]!.node;
    if (sameContent(block.node, nextNode)) {
      if (!block.node.eq(nextNode)) {
        setBlockAttributes(tr, block.pos, nextNode.attrs);
      }
    } else {
      tr.replaceWith(block.pos, block.pos + block.node.nodeSize, nextNode);
    }
    currentEnd = currentIndex;
    nextEnd = nextIndex;
  }

  return tr.setMeta('addToHistory', false);
}
