import {UndoRedo} from '@tiptap/extensions';
import {history, isHistoryTransaction} from '@tiptap/pm/history';
import {Fragment, type Node, Slice} from '@tiptap/pm/model';
import {Plugin, type Transaction} from '@tiptap/pm/state';
import {type Mappable, Step, StepResult} from '@tiptap/pm/transform';

type Range = {from: number; to: number};

/** The ranges a step replaces, reformats or changes attributes in. */
function stepRanges(step: Step, doc: Node): Range[] {
  const {from, to, pos, steps} = step as {
    from?: number;
    to?: number;
    pos?: number;
    steps?: Step[];
  };
  if (from !== undefined && to !== undefined) return [{from, to}];
  if (pos !== undefined) {
    return [{from: pos, to: pos + (doc.nodeAt(pos)?.nodeSize ?? 0)}];
  }
  // Undoing a formatting change across blocks combines a step per text node.
  if (steps) return steps.flatMap((part) => stepRanges(part, doc));
  // Rather skip an unknown step than let it change someone else's block.
  return [{from: 0, to: doc.content.size}];
}

// IDs are assigned to new blocks after the edit that created them, so a
// changed ID does not mean that the content changed.
function withoutBlockIds(fragment: Fragment): Fragment {
  const nodes: Node[] = [];
  fragment.forEach((node) => {
    if (node.isText) {
      nodes.push(node);
      return;
    }
    const attrs = 'id' in node.attrs ? {...node.attrs, id: null} : node.attrs;
    const content = withoutBlockIds(node.content);
    nodes.push(node.type.create(attrs, content, node.marks));
  });
  return Fragment.fromArray(nodes);
}

function contentIn(doc: Node, {from, to}: Range): Slice {
  const {content, openStart, openEnd} = doc.slice(from, to);
  return new Slice(withoutBlockIds(content), openStart, openEnd);
}

function isInTextBlock(doc: Node, {from, to}: Range): boolean {
  if (to > doc.content.size) return false;
  const $from = doc.resolve(from);
  return $from.parent.isTextblock && $from.sameParent(doc.resolve(to));
}

/**
 * An undo or redo step that applies only while its ranges are still as the
 * person left them. Otherwise ProseMirror skips the step, so undoing a paste
 * cannot delete a chart that an agent inserted into the pasted blocks.
 */
class GuardedStep extends Step {
  private constructor(
    private readonly step: Step,
    /** The content to find, or `null` if each range is within a text block. */
    private readonly expected: Slice[] | null,
  ) {
    super();
  }

  /** Inverts a step that applies to `doc` and guards the result. */
  static invertOf(step: Step, doc: Node): Step {
    const inverted = step.invert(doc);
    const after = step.apply(doc).doc;
    if (!after) return inverted;
    const ranges = stepRanges(inverted, after);
    // External changes replace whole blocks, which already drops the steps
    // inside them. These steps only have to stay within one block, in case it
    // was split since. Not comparing content lets ProseMirror merge typing.
    return new GuardedStep(
      inverted,
      ranges.every((range) => isInTextBlock(after, range))
        ? null
        : ranges.map((range) => contentIn(after, range)),
    );
  }

  private isUnchangedIn(doc: Node): boolean {
    const {expected} = this;
    const ranges = stepRanges(this.step, doc);
    if (!expected) return ranges.every((range) => isInTextBlock(doc, range));
    return (
      ranges.length === expected.length &&
      ranges.every(
        (range, i) =>
          range.to <= doc.content.size &&
          contentIn(doc, range).eq(expected[i]!),
      )
    );
  }

  apply(doc: Node) {
    return this.isUnchangedIn(doc)
      ? this.step.apply(doc)
      : StepResult.fail('The content changed since this edit');
  }

  merge(other: Step) {
    if (!(other instanceof GuardedStep) || this.expected || other.expected) {
      return null;
    }
    const merged = this.step.merge(other.step);
    return merged && new GuardedStep(merged, null);
  }

  getMap() {
    return this.step.getMap();
  }

  invert(doc: Node) {
    return GuardedStep.invertOf(this.step, doc);
  }

  map(mapping: Mappable) {
    const mapped = this.step.map(mapping);
    return mapped && new GuardedStep(mapped, this.expected);
  }

  toJSON() {
    return this.step.toJSON();
  }
}

/** ProseMirror's history, recording guarded steps. */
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
        // History stores the inverse of each step. Only the history plugin sees
        // this view of the transaction; the original steps stay as they are.
        const steps = tr.steps.map((step) => ({
          invert: (doc: Node) => GuardedStep.invertOf(step, doc),
        }));
        const recorded: Transaction = Object.create(tr, {
          steps: {value: steps},
        });
        return field.apply(recorded, value, state, next);
      },
    },
  });
}

/** Tiptap's undo and redo commands and shortcuts on top of the guarded history. */
export const BlockDocumentUndoRedo = UndoRedo.extend({
  addProseMirrorPlugins() {
    return [blockDocumentHistory(this.options)];
  },
});
