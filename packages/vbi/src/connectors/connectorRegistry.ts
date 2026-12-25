import type {VBIConnector, VBIInstance} from '@visactor/vbi';

const activeRegistrationTokens = new WeakMap<object, Map<string, symbol>>();

function getTokenMap(registry: object): Map<string, symbol> {
  let map = activeRegistrationTokens.get(registry);
  if (!map) {
    map = new Map<string, symbol>();
    activeRegistrationTokens.set(registry, map);
  }
  return map;
}

/**
 * Registers a `VBIConnector` under `connectorId` with ownership tracking so
 * disposing an older handle cannot unregister a newer replacement registered
 * under the same `connectorId`.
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
