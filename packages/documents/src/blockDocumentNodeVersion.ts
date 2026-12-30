import {getSchema} from '@tiptap/core';
import type {Schema} from '@tiptap/pm/model';
import {createBlockDocumentExtensions} from './BlockDocumentEditor/extensions/createBlockDocumentExtensions';
import type {BlockDocumentNode} from './BlockDocumentSliceConfig';

let editorSchema: Schema | undefined;

// ProseMirror silently discards extra fields on known nodes and marks.
// Use the stored representation when round-tripping would hide such edits.
function hasExtraFields(node: BlockDocumentNode, schema: Schema): boolean {
  const attrs = schema.nodes[node.type]?.spec.attrs;
  return (
    Object.keys(node).some(
      (key) => !['type', 'attrs', 'content', 'marks', 'text'].includes(key),
    ) ||
    (node.type === 'text'
      ? node.content !== undefined
      : node.text !== undefined) ||
    Object.keys(node.attrs ?? {}).some(
      (key) => !Object.hasOwn(attrs ?? {}, key),
    ) ||
    !!node.marks?.some((mark) => {
      const markAttrs = schema.marks[mark.type]?.spec.attrs;
      return (
        Object.keys(mark).some((key) => key !== 'type' && key !== 'attrs') ||
        Object.keys(mark.attrs ?? {}).some(
          (key) => !Object.hasOwn(markAttrs ?? {}, key),
        )
      );
    }) ||
    !!node.content?.some((child) => hasExtraFields(child, schema))
  );
}

function toEditorForm(node: BlockDocumentNode): unknown {
  editorSchema ??= getSchema(createBlockDocumentExtensions());
  // Command-only metadata disappears on the first editor save.
  if (node.attrs?.intent !== undefined) {
    const attrs = {...node.attrs};
    delete attrs.intent;
    node = {...node, attrs};
  }
  if (hasExtraFields(node, editorSchema)) return node;
  try {
    return editorSchema.nodeFromJSON(node).toJSON();
  } catch {
    // Unknown node or mark type.
    return node;
  }
}

function sortKeys(_key: string, value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

/** cyrb53: a synchronous, non-cryptographic 53-bit string hash. */
function hashString(value: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * Returns the version of a top-level block, computed from its stored node
 * except for top-level intent. Treat it as opaque and only compare it for equality.
 *
 * The version changes whenever the block's content or settings change. It does
 * not depend on the block's position, on object key order, or on editor defaults.
 * Losing unrecognized fields on save counts as a change. For stateful blocks
 * it covers the reference and its settings, excluding the backing state.
 */
export function blockDocumentNodeVersion(node: BlockDocumentNode): string {
  return hashString(JSON.stringify(toEditorForm(node), sortKeys));
}
