import type {Node as ProseMirrorNode} from '@tiptap/pm/model';
import type {Transaction} from '@tiptap/pm/state';
import {AttrStep, type StepMap} from '@tiptap/pm/transform';
import {BLOCK_DOCUMENT_TITLE_NODE_NAME} from './extensions/BlockDocumentTitleNode';

type Block = {node: ProseMirrorNode; pos: number; key?: string};

function blockKey(node: ProseMirrorNode): string | undefined {
  // The title has no ID, but there is only ever one.
  if (node.type.name === BLOCK_DOCUMENT_TITLE_NODE_NAME) return node.type.name;
  return typeof node.attrs.id === 'string' && node.attrs.id
    ? `id:${node.attrs.id}`
    : undefined;
}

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

/**
 * Pairs `[currentIndex, nextIndex]` of blocks with the same ID, limited to the
 * largest set that keeps its order. A moved block is left out, so moving one
 * block does not count as replacing all the blocks it moved past.
 */
function matchBlocks(current: Block[], next: Block[]): [number, number][] {
  const currentIndexes = new Map(current.map(({key}, index) => [key, index]));
  const pairs = next.flatMap(({key}, nextIndex): [number, number][] => {
    const index = key && currentIndexes.get(key);
    return typeof index === 'number' ? [[index, nextIndex]] : [];
  });

  // Edits, insertions and deletions usually leave the shared blocks in order.
  // In that case every pair belongs to the longest increasing subsequence.
  if (pairs.every(([index], i) => i === 0 || pairs[i - 1]![0] < index)) {
    return pairs;
  }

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

// History retains only step maps for changes excluded from undo. Give this
// attribute change its own identity map so history can recognize the assigned
// instance without modifying ProseMirror's shared empty map.
class InstanceBackfillStep extends AttrStep {
  override getMap(): StepMap {
    return Object.create(super.getMap(), {instanceBackfill: {value: this}});
  }
}

/** Returns the editor-assigned instance recorded on a normalization map. */
export function instanceBackfill(map: StepMap) {
  if (
    'instanceBackfill' in map &&
    map.instanceBackfill instanceof InstanceBackfillStep
  ) {
    return map.instanceBackfill;
  }
}

/**
 * Attribute steps do not move or delete positions, so undo steps recorded for
 * the block stay valid.
 */
function setBlockAttributes(
  tr: Transaction,
  {node, pos}: Block,
  next: ProseMirrorNode,
  normalizing: boolean,
) {
  for (const [name, value] of Object.entries(next.attrs)) {
    if (node.attrs[name] === value) continue;
    if (normalizing && name === 'blockInstanceId') {
      tr.step(new InstanceBackfillStep(pos, name, value));
    } else {
      tr.setNodeAttribute(pos, name, value);
    }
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
 * A moved or rewritten block is replaced, so earlier edits in it can no longer
 * be undone.
 */
export function applyExternalDocument(
  tr: Transaction,
  nextDoc: ProseMirrorNode,
  source: 'external' | 'editor-normalization' = 'external',
): Transaction {
  const normalizing = source === 'editor-normalization';
  const current = topLevelBlocks(tr.doc);
  const next = topLevelBlocks(nextDoc);
  const matches = matchBlocks(current, next);

  // Work backwards so that earlier positions stay valid.
  let currentEnd = current.length;
  let nextEnd = next.length;
  for (let i = matches.length - 1; i >= -1; i--) {
    const [currentIndex, nextIndex] = matches[i] ?? [-1, -1];

    // Identical content cannot distinguish a split awaiting an ID from
    // another writer's replacement. Only the editor's own echo can backfill.
    const removed = current.slice(currentIndex + 1, currentEnd);
    const added = next.slice(nextIndex + 1, nextEnd);
    const onlyMissingIds =
      normalizing &&
      removed.length === added.length &&
      removed.every(
        ({node, key}, j) => !key && sameContent(node, added[j]!.node),
      );
    if (onlyMissingIds) {
      removed.forEach((block, j) =>
        setBlockAttributes(tr, block, added[j]!.node, true),
      );
    } else if (removed.length || added.length) {
      const from = current[currentIndex + 1]?.pos ?? tr.doc.content.size;
      const to = removed.reduce((end, {node}) => end + node.nodeSize, from);
      tr.replaceWith(
        from,
        to,
        added.map(({node}) => node),
      );
    }

    if (i < 0) break;
    const block = current[currentIndex]!;
    const nextNode = next[nextIndex]!.node;
    if (sameContent(block.node, nextNode)) {
      if (!block.node.eq(nextNode)) {
        setBlockAttributes(tr, block, nextNode, normalizing);
      }
    } else {
      tr.replaceWith(block.pos, block.pos + block.node.nodeSize, nextNode);
    }
    currentEnd = currentIndex;
    nextEnd = nextIndex;
  }

  return tr.setMeta('addToHistory', false);
}
