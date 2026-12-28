import type {DuckDbConnector} from './DuckDbConnector';

/**
 * A DuckDB extension to install and load, e.g. `{name: 'spatial'}` or
 * `{name: 'h3', repository: 'community'}`.
 */
export type DuckDbExtensionSpec = {
  /** Extension name, e.g. `spatial` or `h3`. */
  name: string;
  /**
   * Repository to install the extension from: a named repository such as
   * `community` or `core_nightly`, or a repository URL. Omit for core
   * extensions.
   */
  repository?: string;
};

const IDENTIFIER = /^[A-Za-z0-9_]+$/;

/**
 * Builds the `INSTALL …; LOAD …` statements for the given extensions.
 * Extension names must be plain identifiers; a repository is either a plain
 * identifier (e.g. `community`) or a quoted string (e.g. a URL).
 *
 * @throws If an extension name is not a plain identifier.
 */
export function makeLoadExtensionsSql(
  extensions: readonly DuckDbExtensionSpec[],
): string[] {
  const statements: string[] = [];
  for (const {name, repository} of dedupeExtensions(extensions)) {
    if (!IDENTIFIER.test(name)) {
      throw new Error(`Invalid DuckDB extension name: ${JSON.stringify(name)}`);
    }
    const repo = repository?.trim();
    const from = !repo
      ? ''
      : IDENTIFIER.test(repo)
        ? ` FROM ${repo}`
        : ` FROM '${repo.replace(/'/g, "''")}'`;
    statements.push(`INSTALL ${name}${from}`, `LOAD ${name}`);
  }
  return statements;
}

/**
 * Installs and loads DuckDB extensions on a connector, in order. `INSTALL` is
 * a cheap no-op for an extension that is already installed, so this can run
 * before every query that needs the extensions.
 *
 * This does not check whether an extension is trusted: callers must check lists
 * that come from saved files, agents or other untrusted sources.
 *
 * @param connector - The connector to load the extensions on.
 * @param extensions - The extensions to install and load.
 * @param options - Optional abort signal.
 */
export async function loadDuckDbExtensions(
  connector: DuckDbConnector,
  extensions: readonly DuckDbExtensionSpec[] | undefined,
  options?: {signal?: AbortSignal},
): Promise<void> {
  if (!extensions?.length) return;
  for (const sql of makeLoadExtensionsSql(extensions)) {
    await connector.execute(sql, {signal: options?.signal}).result;
  }
}

function dedupeExtensions(extensions: readonly DuckDbExtensionSpec[]) {
  const byName = new Map<string, DuckDbExtensionSpec>();
  for (const extension of extensions) {
    const name = extension.name.trim();
    if (name && !byName.has(name.toLowerCase())) {
      byName.set(name.toLowerCase(), {...extension, name});
    }
  }
  return [...byName.values()];
}
