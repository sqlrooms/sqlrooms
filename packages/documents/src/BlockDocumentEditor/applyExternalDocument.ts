import type {Node as ProseMirrorNode, Slice} from '@tiptap/pm/model';
import type {EditorState, Transaction} from '@tiptap/pm/state';
import {ReplaceStep, StepMap} from '@tiptap/pm/transform';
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

// Only retain offsets in history. Keeping nodes here would pin old documents.
type Span = {from: number; to: number; size: number};

/**
 * A normal replacement map drops positions inside the replaced range. Keep
 * positions within surviving blocks relative to their IDs, even when their
 * order changes. At a shared boundary, assoc selects the left or right block.
 */
class BlockMap extends StepMap {
  private readonly brokenJoins = new Set<number>();

  constructor(
    private readonly start: number,
    private readonly oldSize: number,
    private readonly newSize: number,
    private readonly spans: Span[],
  ) {
    super([start, oldSize, newSize]);
    // Every internal boundary in the replaced range is gone unless
    // both neighbors survived and are still adjacent in the same order.
    spans.forEach((span, i) => {
      const left = spans[i - 1];
      const right = spans[i + 1];
      const end = span.from + span.size;
      if (
        span.from >= start &&
        (!left ||
          left.from + left.size !== span.from ||
          left.to + left.size !== span.to)
      ) {
        this.brokenJoins.add(span.from);
      }
      if (
        end <= start + oldSize &&
        (!right || right.from !== end || right.to !== span.to + span.size)
      ) {
        this.brokenJoins.add(end);
      }
    });
  }

  override mapResult(pos: number, assoc = 1) {
    const token = assoc < 0 ? pos - 1 : pos;
    const span = this.spans.find(
      ({from, size}) => token >= from && token < from + size,
    );
    if (!span) return super.mapResult(pos, assoc);

    const mapped = span.to + (pos - span.from);
    // Undoing a split deletes the closing and opening tokens around a join.
    // When those tokens separate, mark both inward-facing endpoints deleted
    // across so ReplaceStep.map drops the join. Outward-facing text edits
    // still map normally. A replacement covering the point gives us the
    // deletion flags while keeping the mapped position unchanged.
    if (
      span.size > 1 &&
      this.brokenJoins.has(pos + assoc) &&
      (assoc < 0 ? pos === span.from + 1 : pos === span.from + span.size - 1)
    ) {
      return new StepMap([mapped - 1, 2, 1]).mapResult(mapped, 1);
    }
    return StepMap.empty.mapResult(mapped);
  }

  override map(pos: number, assoc = 1) {
    return this.mapResult(pos, assoc).pos;
  }

  override invert(): StepMap {
    const reversed = this.spans.map(({from, to, size}) => ({
      from: to,
      to: from,
      size,
    }));
    return new BlockMap(
      this.start,
      this.newSize,
      this.oldSize,
      reversed.sort((a, b) => a.from - b.from),
    );
  }
}

/** Local, non-history replacement with a position map for surviving blocks. */
class BlockReplaceStep extends ReplaceStep {
  constructor(
    from: number,
    to: number,
    slice: Slice,
    private readonly spans: Span[],
  ) {
    super(from, to, slice);
  }

  override getMap() {
    return new BlockMap(
      this.from,
      this.to - this.from,
      this.slice.size,
      this.spans,
    );
  }
}

/** Whether two nodes differ in their attributes at most. */
function sameContent(a: ProseMirrorNode, b: ProseMirrorNode): boolean {
  return a.type === b.type && a.content.eq(b.content);
}

/**
 * Turns the editor's document into `nextDoc`, a version that came from
 * outside the editor, such as an agent's command.
 *
 * Keep the update out of undo history and map existing history positions
 * through the update by block ID. This lets undo follow a moved block without
 * reverting external edits to its neighbors.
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
  const byKey = new Map(next.map((block) => [block.key, block]));
  const existingKeys = new Set(current.map(({key}) => key));
  const spans: Span[] = [];

  // Apply attribute changes in place, including IDs assigned after a split.
  // A distinct valid ID always represents a replacement.
  current.forEach(({node, pos, key}, i) => {
    const target = key ? byKey.get(key) : next[i];
    if (!key && target?.key && existingKeys.has(target.key)) return;
    if (!target || !sameContent(node, target.node)) return;
    if (!node.eq(target.node)) setBlockAttributes(tr, pos, target.node.attrs);
    spans.push({from: pos, to: target.pos, size: node.nodeSize});
  });

  // Trim unchanged edges at whole-block boundaries. A move must be one
  // step so history can follow every block through the permutation.
  const before = tr.doc;
  let first = 0;
  let from = 0;
  let oldEnd = before.childCount;
  let newEnd = nextDoc.childCount;
  while (
    first < oldEnd &&
    first < newEnd &&
    before.child(first).eq(nextDoc.child(first))
  ) {
    from += before.child(first++).nodeSize;
  }
  let suffix = 0;
  while (
    oldEnd > first &&
    newEnd > first &&
    before.child(oldEnd - 1).eq(nextDoc.child(newEnd - 1))
  ) {
    suffix += before.child(--oldEnd).nodeSize;
    newEnd--;
  }
  if (oldEnd > first || newEnd > first) {
    const to = before.content.size - suffix;
    const slice = nextDoc.slice(from, nextDoc.content.size - suffix);
    // The default map handles positions outside the replacement. Include
    // just the immediate neighbors to detect joins across its edges.
    const affected = spans.filter(
      (span) => span.from <= to && span.from + span.size >= from,
    );
    tr.step(new BlockReplaceStep(from, to, slice, affected));
  }
  return tr.setMeta('addToHistory', false);
}
