import type * as arrow from 'apache-arrow';
import {CORE_DUCKDB_CONNECTION_ID} from './connectors/duckdb';
import type {
  ConnectorDriverDiagnostic,
  DbConnection,
  DbSliceConfig,
  RuntimeSupport,
} from './types';

/** Deep equality for JSON-like values, independent of object key order. */
export function isSameJsonValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  const aKeys = Object.keys(aRecord).filter((k) => aRecord[k] !== undefined);
  const bKeys = Object.keys(bRecord).filter((k) => bRecord[k] !== undefined);
  return (
    aKeys.length === bKeys.length &&
    aKeys.every((k) => isSameJsonValue(aRecord[k], bRecord[k]))
  );
}

/**
 * Whether driver diagnostics permit execution for a connection. Missing diagnostics
 * do not block execution, and core DuckDB is always available. This does not test
 * connectivity or guarantee that a connector or bridge has been registered.
 */
export function isConnectionAvailable(
  connection: DbConnection,
  diagnostics: ConnectorDriverDiagnostic[],
): boolean {
  return (
    connection.isCore ||
    !diagnostics.some(
      (diagnostic) =>
        diagnostic.id === connection.id &&
        diagnostic.engineId === connection.engineId &&
        !diagnostic.available,
    )
  );
}

export function isCoreDuckDbConnection(connectionId: string): boolean {
  return connectionId === CORE_DUCKDB_CONNECTION_ID;
}

export function getCoreDuckDbConnectionId(): string {
  return CORE_DUCKDB_CONNECTION_ID;
}

export function createDefaultDbConfig(
  config?: Partial<DbSliceConfig>,
): DbSliceConfig {
  const coreConnectionId =
    config?.coreConnectionId ?? CORE_DUCKDB_CONNECTION_ID;
  const runtime: RuntimeSupport = config?.currentRuntime ?? 'both';
  const connections = {...config?.connections};
  // Like registerConnection, never let a non-core definition take the core ID.
  if (!connections[coreConnectionId]?.isCore) {
    connections[coreConnectionId] = {
      id: coreConnectionId,
      engineId: 'duckdb',
      title: 'Core DuckDB',
      runtimeSupport: 'both',
      requiresBridge: false,
      isCore: true,
    };
  }
  return {
    currentRuntime: runtime,
    coreConnectionId,
    coreMaterialization: {
      strategy: 'attached_ephemeral',
      schemaName: '__sqlrooms_external',
      attachedDatabaseName: '__sqlrooms_ephemeral',
      ...config?.coreMaterialization,
    },
    connections,
  };
}

export function isRuntimeCompatible(
  current: RuntimeSupport,
  support: RuntimeSupport,
): boolean {
  return support === 'both' || current === support;
}

export function isDuplicateAttachError(
  error: unknown,
  attachedName: string,
): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const message =
    'message' in error && typeof error.message === 'string'
      ? error.message.toLowerCase()
      : '';
  const normalizedAttachedName = attachedName.toLowerCase();
  const duplicateAliasText = `database with name "${normalizedAttachedName}" already exists`;

  return (
    message.includes('already attached') || message.includes(duplicateAliasText)
  );
}

/**
 * Connector shape that can materialize Apache Arrow tables.
 */
export type ArrowMaterializingConnector = {
  loadArrow: (table: arrow.Table, tableName: string) => Promise<unknown>;
};

/**
 * Narrows an unknown connector value to one that supports Arrow materialization.
 */
export function hasLoadArrow(
  connector: unknown,
): connector is ArrowMaterializingConnector {
  return (
    typeof connector === 'object' &&
    connector !== null &&
    'loadArrow' in connector &&
    typeof connector.loadArrow === 'function'
  );
}
