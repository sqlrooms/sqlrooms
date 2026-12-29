import type {Editor} from '@tiptap/core';
import type {Transaction} from '@tiptap/pm/state';

/**
 * Record individual attribute steps. Tiptap's default setNodeMarkup replaces
 * a leaf node, so undo can restore the whole old chart over a different one.
 */
export function setBlockAttributes(
  tr: Transaction,
  pos: number,
  attrs: Record<string, unknown>,
): Transaction {
  const node = tr.doc.nodeAt(pos);
  if (node) {
    for (const [name, value] of Object.entries(attrs)) {
      if (node.attrs[name] !== value) tr.setNodeAttribute(pos, name, value);
    }
  }
  return tr;
}

/** Provides a node view updater whose undo steps expire when the block is removed. */
export function blockAttributeUpdater({
  editor,
  getPos,
}: {
  editor: Editor;
  getPos: () => number | undefined;
}) {
  return (attrs: Record<string, unknown>) => {
    editor.commands.command(({tr}) => {
      const pos = getPos();
      if (pos === undefined) return false;
      setBlockAttributes(tr, pos, attrs);
      return true;
    });
  };
}
