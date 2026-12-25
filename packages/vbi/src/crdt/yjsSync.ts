import {VBIChartBuilder, type VBIChartBuilderOptions} from '@visactor/vbi';
import * as Y from 'yjs';

/**
 * Creates a `VBIChartBuilder` hydrated from a binary Yjs CRDT state update
 * produced by `builder.encodeStateAsUpdate()`.
 *
 * Starting from an empty `Y.Doc` guarantees deterministic peer replication
 * without clientID LWW tie-break conflicts against locally pre-populated keys.
 */
export function createVbiChartFromUpdate(
  update: Uint8Array,
  options?: VBIChartBuilderOptions,
  transactionOrigin?: unknown,
): VBIChartBuilder {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, update, transactionOrigin);
  return new VBIChartBuilder(doc, options);
}
