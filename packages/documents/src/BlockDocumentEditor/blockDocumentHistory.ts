import {UndoRedo} from '@tiptap/extensions';
import {history, isHistoryTransaction} from '@tiptap/pm/history';
import type {Node} from '@tiptap/pm/model';
import {Plugin, TextSelection, type Transaction} from '@tiptap/pm/state';
import {
  type Mappable,
  Mapping,
  ReplaceAroundStep,
  ReplaceStep,
  Step,
  type StepMap,
} from '@tiptap/pm/transform';
import {BlockMap} from './applyExternalDocument';

// A lift removes two wrapper tokens but preserves the gap between them.
// Only a single deleted interval can hide the whole range until its mirror.
function removesRange(map: StepMap, from: number, to: number) {
  let removed = false;
  map.forEach((start, end) => {
    if (start <= from && to <= end && start < end) removed = true;
  });
  return removed;
}

// Carry the endpoints forward once. While a later local edit has removed
// the entire range, the gap has no content to validate. Let ProseMirror
// recover the original offsets through the matching undo in one operation.
function preservesRange(mapping: Mapping, from: number, to: number) {
  for (let i = mapping.from; i < mapping.to; i++) {
    const map = mapping.maps[i]!;
    if (map instanceof BlockMap && !map.preservesRange(from, to)) return false;

    const mirror = mapping.getMirror(i);
    if (
      mirror !== undefined &&
      mirror > i &&
      mirror < mapping.to &&
      removesRange(map, from, to)
    ) {
      const pair = mapping.slice(i, mirror + 1);
      from = pair.map(from, 1);
      to = pair.map(to, -1);
      i = mirror;
    } else {
      from = map.map(from, 1);
      to = map.map(to, -1);
    }
  }
  return true;
}

/**
 * Only the step knows whether its endpoints describe an insertion or a
 * range. Keep this distinction through inversion, typing merges and redo.
 */
class HistoryReplaceStep extends ReplaceStep {
  static from(step: ReplaceStep) {
    return new HistoryReplaceStep(step.from, step.to, step.slice);
  }

  override invert(doc: Node) {
    return HistoryReplaceStep.from(super.invert(doc));
  }

  override merge(other: Step): ReplaceStep | null {
    const merged = super.merge(other);
    return merged && HistoryReplaceStep.from(merged);
  }

  override map(mapping: Mappable): ReplaceStep | null {
    if (this.from === this.to) {
      // Follow the right neighbor even if the left neighbor moved past it.
      const anchor = mapping.mapResult(this.from, 1);
      return anchor.deletedAcross
        ? null
        : new HistoryReplaceStep(anchor.pos, anchor.pos, this.slice);
    }

    if (
      mapping instanceof Mapping &&
      !preservesRange(mapping, this.from, this.to)
    ) {
      return null;
    }
    const mapped = super.map(mapping);
    return mapped && HistoryReplaceStep.from(mapped);
  }
}

// Delegate to the original step to preserve its structural checks. A lift
// or wrap must not capture external blocks in the gap it carries along.
class HistoryAroundStep extends Step {
  constructor(private readonly step: ReplaceAroundStep) {
    super();
  }

  apply(doc: Node) {
    return this.step.apply(doc);
  }
  getMap() {
    return this.step.getMap();
  }
  invert(doc: Node) {
    return new HistoryAroundStep(this.step.invert(doc));
  }
  toJSON() {
    return this.step.toJSON();
  }

  map(mapping: Mappable): Step | null {
    const {from, to, gapFrom, gapTo} = this.step;
    if (
      mapping instanceof Mapping &&
      (!preservesRange(mapping, from, to) ||
        !preservesRange(mapping, gapFrom, gapTo))
    ) {
      return null;
    }
    const mapped = this.step.map(mapping);
    return mapped && new HistoryAroundStep(mapped);
  }
}

function historyStep(step: Step) {
  if (step instanceof ReplaceStep) return HistoryReplaceStep.from(step);
  if (step instanceof ReplaceAroundStep) return new HistoryAroundStep(step);
  return step;
}

// A saved selection is mapped independently of the editor's live selection.
function textBookmark(
  anchor: number,
  head: number,
): ReturnType<TextSelection['getBookmark']> {
  return {
    anchor,
    head,
    map(mapping) {
      const a = mapping.map(anchor);
      const h = mapping.map(head);
      const crossed = anchor < head ? a > h : a < h;
      const start = Math.min(a, h);
      return crossed ? textBookmark(start, start) : textBookmark(a, h);
    },
    resolve(doc) {
      return TextSelection.between(doc.resolve(anchor), doc.resolve(head));
    },
  };
}

// ProseMirror snapshots the live selection both when recording an edit and
// when moving it to the opposite history branch. Protect both bookmarks.
class BlockTextSelection extends TextSelection {
  override getBookmark() {
    return textBookmark(this.anchor, this.head);
  }

  override map(doc: Node, mapping: Mappable) {
    return this.getBookmark().map(mapping).resolve(doc);
  }
}

/** Keep ProseMirror's history grouping, selection bookmarks and native undo handlers. */
export function blockDocumentHistory(options?: Parameters<typeof history>[0]) {
  const base = history(options);
  const field = base.spec.state!;
  return new Plugin({
    ...base.spec,
    appendTransaction(_transactions, _old, state) {
      const {selection} = state;
      if (
        !(selection instanceof TextSelection) ||
        selection instanceof BlockTextSelection ||
        selection.$anchor.index(0) === selection.$head.index(0)
      ) {
        return null;
      }
      return state.tr.setSelection(
        new BlockTextSelection(selection.$anchor, selection.$head),
      );
    },
    state: {
      ...field,
      apply(tr, value, state, next) {
        if (
          !tr.docChanged ||
          tr.getMeta('addToHistory') === false ||
          isHistoryTransaction(tr)
        ) {
          return field.apply(tr, value, state, next);
        }
        // Give only the history plugin a view with block-aware inverses.
        // The original steps have already run and remain intact for other plugins.
        const steps = tr.steps.map(historyStep);
        const recorded: Transaction = Object.create(tr, {
          steps: {value: steps},
        });
        return field.apply(recorded, value, state, next);
      },
    },
  });
}

/** Use the same block-aware history for Tiptap commands and keyboard shortcuts. */
export const BlockDocumentUndoRedo = UndoRedo.extend({
  addProseMirrorPlugins() {
    return [blockDocumentHistory(this.options)];
  },
});
