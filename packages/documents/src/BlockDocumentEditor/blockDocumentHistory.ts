import {UndoRedo} from '@tiptap/extensions';
import {history, isHistoryTransaction} from '@tiptap/pm/history';
import type {Node} from '@tiptap/pm/model';
import {Plugin, type Transaction} from '@tiptap/pm/state';
import {
  type Mappable,
  Mapping,
  ReplaceStep,
  type Step,
} from '@tiptap/pm/transform';
import {BlockMap} from './applyExternalDocument';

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
      map.mapResult(from, 1).deleted &&
      map.mapResult(to, -1).deleted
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
    )
      return null;
    const mapped = super.map(mapping);
    return mapped && HistoryReplaceStep.from(mapped);
  }
}

/** Keep ProseMirror's history grouping, selection bookmarks and native undo handlers. */
export function blockDocumentHistory(options?: Parameters<typeof history>[0]) {
  const base = history(options);
  const field = base.spec.state!;
  return new Plugin({
    ...base.spec,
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
        const steps = tr.steps.map((step) =>
          step instanceof ReplaceStep ? HistoryReplaceStep.from(step) : step,
        );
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
