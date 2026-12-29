import type {Node as ProseMirrorNode} from '@tiptap/pm/model';
import type {Transaction} from '@tiptap/pm/state';
import {BLOCK_DOCUMENT_TITLE_NODE_NAME} from './extensions/BlockDocumentTitleNode';

type Block = {node: ProseMirrorNode; pos: number};

function topLevelBlocks(doc: ProseMirrorNode): Block[] {
  const blocks: Block[] = [];
  doc.forEach((node, pos) => blocks.push({node, pos}));
  return blocks;
}

function blockKey(node: ProseMirrorNode): string | undefined {
  // The title has no ID, but there is only ever one.
  if (node.type.name === BLOCK_DOCUMENT_TITLE_NODE_NAME) return node.type.name;
  return typeof node.attrs.id === 'string' ? node.attrs.id : undefined;
}

/**
 * Pairs `[currentIndex, nextIndex]` of blocks with the same ID, limited to the
 * largest set that keeps its order. A moved block is left out, so moving one
 * block does not count as replacing all the blocks it moved past.
 */
function matchBlocks(current: Block[], next: Block[]): [number, number][] {
  const currentIndexes = new Map<string, number>();
  current.forEach(({node}, index) => {
    const key = blockKey(node);
    // Splitting a block copies its ID; the first occurrence keeps it.
    if (key !== undefined && !currentIndexes.has(key)) {
      currentIndexes.set(key, index);
    }
  });
  const pairs = next.flatMap(({node}, nextIndex): [number, number][] => {
    const key = blockKey(node);
    const index = key === undefined ? undefined : currentIndexes.get(key);
    return index === undefined ? [] : [[index, nextIndex]];
  });

  // Longest increasing subsequence of the current indexes.
  const lengths: number[] = [];
  const previous: number[] = [];
  let last = -1;
  pairs.forEach(([index], i) => {
    lengths[i] = 1;
    previous[i] = -1;
    for (let j = 0; j < i; j++) {
      if (pairs[j]![0] < index && lengths[j]! + 1 > lengths[i]!) {
        lengths[i] = lengths[j]! + 1;
        previous[i] = j;
      }
    }
    if (last < 0 || lengths[i]! > lengths[last]!) last = i;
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
 * Attribute steps do not move or delete positions, so undo steps recorded for
 * the block stay valid.
 */
function setBlockAttributes(
  tr: Transaction,
  {node, pos}: Block,
  next: ProseMirrorNode,
) {
  for (const [name, value] of Object.entries(next.attrs)) {
    if (node.attrs[name] !== value) tr.setNodeAttribute(pos, name, value);
  }
}

/**
 * Turns the transaction's document into `nextDoc`, a version that came from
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
  tr: Transaction,
  nextDoc: ProseMirrorNode,
): Transaction {
  const current = topLevelBlocks(tr.doc);
  const next = topLevelBlocks(nextDoc);
  const matches = matchBlocks(current, next);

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
      removed.every(({node}, j) => sameContent(node, added[j]!.node));
    if (onlyAttributesChanged) {
      removed.forEach((block, j) =>
        setBlockAttributes(tr, block, added[j]!.node),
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
      if (!block.node.eq(nextNode)) setBlockAttributes(tr, block, nextNode);
    } else {
      tr.replaceWith(block.pos, block.pos + block.node.nodeSize, nextNode);
    }
    currentEnd = currentIndex;
    nextEnd = nextIndex;
  }

  return tr.setMeta('addToHistory', false);
}
