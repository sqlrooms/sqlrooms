import type {VBIConnector, VBIInstance} from '@visactor/vbi';

const activeRegistrationTokens = new WeakMap<object, Map<string, symbol>>();
const connectorRevisions = new Map<string, number>();
const connectorListeners = new Map<string, Set<() => void>>();

function getTokenMap(registry: object): Map<string, symbol> {
  let map = activeRegistrationTokens.get(registry);
  if (!map) {
    map = new Map<string, symbol>();
    activeRegistrationTokens.set(registry, map);
  }
  return map;
}

function bumpConnectorRevision(connectorId: string): number {
  const next = (connectorRevisions.get(connectorId) ?? 0) + 1;
  connectorRevisions.set(connectorId, next);
  const listeners = connectorListeners.get(connectorId);
  if (listeners) {
    for (const listener of [...listeners]) {
      listener();
    }
  }
  return next;
}

/**
 * Returns the monotonic registration revision for a given `connectorId`.
 * Incremented whenever a connector is replaced under the same `connectorId`.
 */
export function getConnectorRevision(connectorId: string): number {
  if (!connectorId) {
    return 0;
  }
  return connectorRevisions.get(connectorId) ?? 0;
}

/**
 * Subscribes to source replacements registered under `connectorId`.
 * Compatible with React's `useSyncExternalStore`.
 */
export function subscribeConnectorRevision(
  connectorId: string,
  listener: () => void,
): () => void {
  if (!connectorId) {
    return () => undefined;
  }
  let listeners = connectorListeners.get(connectorId);
  if (!listeners) {
    listeners = new Set<() => void>();
    connectorListeners.set(connectorId, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      connectorListeners.delete(connectorId);
    }
  };
}

/**
 * Registers a `VBIConnector` under `connectorId` with ownership tracking so
 * disposing an older handle cannot unregister a newer replacement registered
 * under the same `connectorId`, and notifies active chart consumers when a
 * source is replaced under the same `connectorId`.
 */
export function registerOwnedConnector<TQueryDSL, TSeedDSL>(
  connectors: Pick<
    VBIInstance<TQueryDSL, TSeedDSL>,
    'connectors'
  >['connectors'],
  connectorId: string,
  connector: VBIConnector,
): () => void {
  const tokenMap = getTokenMap(connectors);
  const token = Symbol(connectorId);
  tokenMap.set(connectorId, token);
  connectors.register(connectorId, async () => connector);
  bumpConnectorRevision(connectorId);

  let disposed = false;
  return () => {
    if (disposed) {
      return;
    }
    disposed = true;
    if (tokenMap.get(connectorId) === token) {
      tokenMap.delete(connectorId);
      connectors.unregister(connectorId);
    }
  };
}
