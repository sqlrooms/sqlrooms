import {readFile, readdir} from 'node:fs/promises';
import path from 'node:path';

/** Workspace folders that hold `@sqlrooms/*` packages. */
export const PACKAGE_ROOTS = ['packages', 'experimental'];

/**
 * Lists the packages in `packages/` and `experimental/`.
 *
 * Folders without a `package.json` are skipped, and so are missing roots:
 * releases before `experimental/` was added only have `packages/`.
 *
 * @param {string} root Repository root.
 * @param {string[]} [roots] Folders to look in, relative to `root`.
 * @returns {Promise<{base: string, dir: string, pkg: any}[]>} Absolute and
 *   root-relative package folders with their parsed `package.json`.
 */
export async function listPackages(root, roots = PACKAGE_ROOTS) {
  const packages = [];
  for (const packageRoot of roots) {
    let entries;
    try {
      entries = await readdir(path.join(root, packageRoot), {
        withFileTypes: true,
      });
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = `${packageRoot}/${entry.name}`;
      const base = path.join(root, packageRoot, entry.name);
      let manifest;
      try {
        manifest = await readFile(path.join(base, 'package.json'), 'utf8');
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      packages.push({base, dir, pkg: JSON.parse(manifest)});
    }
  }
  return packages;
}

/** Lists the `@sqlrooms/*` packages that are published to npm. */
export async function listPublicPackages(root) {
  return (await listPackages(root)).filter(
    ({pkg}) => pkg.name?.startsWith('@sqlrooms/') && !pkg.private,
  );
}
