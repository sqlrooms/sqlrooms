import {
  isWasmDuckDbConnector,
  type DuckDbConnector,
  type DuckDbExtensionSpec,
} from '@sqlrooms/duckdb';
import type {DuckDbExtension} from '@sqlrooms/room-config';

/**
 * A repository that an app lets its rooms install DuckDB extensions from.
 */
export type DuckDbExtensionRepository = {
  /** Names of the allowed extensions, or `'all'`. */
  allow: 'all' | readonly string[];
  /**
   * URL to install from. DuckDB only loads extensions from a URL if they are
   * signed with its own keys, unless the app has turned signature checks off.
   */
  url?: string;
  /**
   * Name of a repository that the app has added to the database with
   * `CREATE EXTENSION REPOSITORY`, which trusts the repository's own signing
   * key. Requires DuckDB 2.0+.
   */
  registeredName?: string;
};

/**
 * Repositories by the label that rooms refer to them with. Without a `url` or
 * `registeredName`, the label is the name of a repository built into DuckDB,
 * such as `core` or `community`.
 */
export type DuckDbExtensionRepositories = Record<
  string,
  DuckDbExtensionRepository
>;

/**
 * Repositories used when the app does not define any. Extensions are native
 * code: WASM runs them in the browser sandbox, but on any other connector they
 * have the privileges of the database process, so nothing is allowed there.
 */
function getDefaultRepositories(
  connector: DuckDbConnector,
): DuckDbExtensionRepositories {
  return isWasmDuckDbConnector(connector)
    ? {core: {allow: 'all'}, community: {allow: 'all'}}
    : {};
}

/**
 * Resolves an extension requested by a room to what DuckDB should install.
 *
 * @throws If the app does not define the repository or allow the extension.
 */
export function resolveDuckDbExtension(
  {name, repository: label = 'core'}: DuckDbExtension,
  connector: DuckDbConnector,
  repositories = getDefaultRepositories(connector),
): DuckDbExtensionSpec {
  const repository = Object.hasOwn(repositories, label)
    ? repositories[label]
    : undefined;
  if (!repository) {
    throw new Error(
      `DuckDB extension "${name}" is not allowed: this app does not allow the repository "${label}". See the extensionRepositories option of createRoomShellSlice.`,
    );
  }
  const {allow, url, registeredName} = repository;
  if (
    allow !== 'all' &&
    !allow.some((allowed) => allowed.toLowerCase() === name.toLowerCase())
  ) {
    throw new Error(
      `DuckDB extension "${name}" from the repository "${label}" is not allowed by this app. See the extensionRepositories option of createRoomShellSlice.`,
    );
  }
  return registeredName
    ? {name, repository: registeredName, registered: true}
    : // Always name the repository, so that DuckDB does not accept a copy that
      // was installed from another one.
      {name, repository: url ?? label};
}
