import {getSchema} from '@tiptap/core';
import type {Schema} from '@tiptap/pm/model';
import {createBlockDocumentExtensions} from './BlockDocumentEditor/extensions/createBlockDocumentExtensions';
import type {BlockDocumentNode} from './BlockDocumentSliceConfig';

let editorSchema: Schema | undefined;

/**
 * The node as the editor saves it. Commands store only the attributes they were
 * given, while the editor fills in defaults and drops attributes it does not
 * know, such as `intent`, in every block when any block is edited. Comparing
 * stored nodes directly would report those rewrites as changes.
 */
function toEditorForm(node: BlockDocumentNode): unknown {
  editorSchema ??= getSchema(createBlockDocumentExtensions());
  try {
    return editorSchema.nodeFromJSON(node).toJSON();
  } catch {
    // The editor cannot hold this node, so it cannot rewrite it either.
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
 * Returns the version of a top-level block, computed from its complete stored
 * node. Treat it as opaque and only compare it for equality.
 *
 * The version changes whenever the block's content or settings change. It does
 * not depend on the block's position, on object key order, or on whether the
 * editor has saved the block since. For a stateful block it covers the reference
 * and its settings, not the backing state.
 */
export function blockDocumentNodeVersion(node: BlockDocumentNode): string {
  return hashString(JSON.stringify(toEditorForm(node), sortKeys));
}
