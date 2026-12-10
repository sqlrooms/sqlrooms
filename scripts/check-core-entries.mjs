/**
 * Checks the React-free `/core` entry points of the packages listed below.
 *
 * For each package it:
 *
 * 1. bundles the built `/core` entry with esbuild and fails if the module graph
 *    reaches `react` or `react-dom` (or any of their subpaths). Dependencies
 *    under node_modules are followed too, so an indirect path such as
 *    `zustand` → `zustand/react` → `react` is caught. What counts is
 *    reachability, not the tree-shaken output: a host that does not bundle
 *    (plain Node, a test runner) loads every module in the graph;
 * 2. bundles the package root the same way and fails if it does NOT reach
 *    React. The roots ship React hooks and components, so this is a negative
 *    control: a detector that sees nothing cannot pass silently;
 * 3. resolves the root, `/core`, `/package.json`, `/tailwind.css` and every
 *    built `dist/` file through the package's own `exports` map, so the
 *    `./dist/*` passthrough that keeps today's deep imports working cannot be
 *    dropped by accident;
 * 4. resolves the types of the root, `/core` and every built `dist/` module the
 *    way TypeScript does with `moduleResolution: "node"` (node10), which
 *    ignores `exports` maps, from a consumer that installed the package.
 *
 * Run after `pnpm build`.
 */
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readdir, rm, symlink} from 'node:fs/promises';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const PACKAGES = ['room-store', 'duckdb', 'utils'];
const REACT = ['react', 'react-dom'];
const isReact = (specifier) =>
  REACT.some((name) => specifier === name || specifier.startsWith(`${name}/`));

/**
 * Resolves `specifier` the way Node does from inside the package, i.e. through
 * its own `exports` map (package self-reference).
 */
function resolveFromPackage(base, specifier) {
  return createRequire(path.join(base, 'package.json')).resolve(specifier);
}

/**
 * Bundles `entry` and returns the import chain from it to the first React
 * module it reaches, or `undefined` if it reaches none.
 */
async function findReactChain(entry) {
  const {metafile} = await build({
    entryPoints: [entry],
    absWorkingDir: root,
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    platform: 'browser',
    logLevel: 'silent',
    external: REACT.flatMap((name) => [name, `${name}/*`]),
  });
  const start = path.relative(root, entry);
  const parents = new Map([[start, undefined]]);
  const queue = [start];
  while (queue.length > 0) {
    const file = queue.shift();
    for (const {path: target, external} of metafile.inputs[file]?.imports ??
      []) {
      if (external && isReact(target)) {
        const chain = [target];
        for (let at = file; at !== undefined; at = parents.get(at)) {
          chain.unshift(at);
        }
        return chain;
      }
      if (!external && !parents.has(target)) {
        parents.set(target, file);
        queue.push(target);
      }
    }
  }
  return undefined;
}

/**
 * Creates a consumer directory whose `node_modules/@sqlrooms` links each
 * package, as an install would. Returns a file inside it to resolve from.
 */
async function createConsumer() {
  const consumer = await mkdtemp(path.join(os.tmpdir(), 'sqlrooms-core-'));
  const scope = path.join(consumer, 'node_modules', '@sqlrooms');
  await mkdir(scope, {recursive: true});
  for (const directory of PACKAGES) {
    await symlink(
      path.join(root, 'packages', directory),
      path.join(scope, directory),
      'dir',
    );
  }
  return {
    from: path.join(consumer, 'index.ts'),
    dispose: () => rm(consumer, {recursive: true}),
  };
}

/**
 * Resolves the types of `specifier` from `from` the way TypeScript does with
 * `moduleResolution: "node"` (node10).
 */
function resolveTypesNode10(specifier, from) {
  return ts.resolveModuleName(
    specifier,
    from,
    {moduleResolution: ts.ModuleResolutionKind.Node10},
    ts.sys,
  ).resolvedModule?.resolvedFileName;
}

async function listBuiltFiles(dist) {
  const files = await readdir(dist, {recursive: true, withFileTypes: true});
  return files
    .filter((file) => file.isFile())
    .map((file) =>
      path
        .relative(dist, path.join(file.parentPath, file.name))
        .split(path.sep)
        .join('/'),
    );
}

const consumer = await createConsumer();
const failures = [];
for (const directory of PACKAGES) {
  const base = path.join(root, 'packages', directory);
  const {name, main} = createRequire(import.meta.url)(
    path.join(base, 'package.json'),
  );
  try {
    assert.equal(
      resolveFromPackage(base, name),
      path.join(base, main),
      `${name}: the root entry must resolve to "main"`,
    );
    for (const file of ['package.json', 'tailwind.css']) {
      assert.equal(
        resolveFromPackage(base, `${name}/${file}`),
        path.join(base, file),
      );
    }
    // Before the exports map, bundlers and CommonJS also resolved these
    // without the `.js` extension, and `dist` as a directory.
    const dist = path.join(base, 'dist');
    const deepImports = [[`${name}/dist`, path.join(dist, 'index.js')]];
    for (const file of await listBuiltFiles(dist)) {
      deepImports.push([`${name}/dist/${file}`, path.join(dist, file)]);
      if (file.endsWith('.js')) {
        deepImports.push([
          `${name}/dist/${file.slice(0, -'.js'.length)}`,
          path.join(dist, file),
        ]);
      }
    }
    for (const [specifier, file] of deepImports) {
      let resolved;
      try {
        resolved = resolveFromPackage(base, specifier);
      } catch {
        // Reported below.
      }
      if (resolved !== file) {
        throw new Error(
          `${specifier} must keep resolving to ${path.relative(base, file)}`,
        );
      }
    }

    // TypeScript with `moduleResolution: "node"` reads `types` and
    // `typesVersions`, not `exports`.
    const typeImports = [
      [name, path.join(dist, 'index.d.ts')],
      [`${name}/core`, path.join(dist, 'core.d.ts')],
    ];
    for (const file of await listBuiltFiles(dist)) {
      if (file.endsWith('.d.ts')) {
        typeImports.push([
          `${name}/dist/${file.slice(0, -'.d.ts'.length)}`,
          path.join(dist, file),
        ]);
      }
    }
    for (const [specifier, file] of typeImports) {
      if (resolveTypesNode10(specifier, consumer.from) !== file) {
        throw new Error(
          `${specifier} must resolve to ${path.relative(base, file)} with moduleResolution "node"`,
        );
      }
    }

    const core = resolveFromPackage(base, `${name}/core`);
    const coreChain = await findReactChain(core);
    if (coreChain) {
      // Show dependencies as `zustand/esm/react.mjs`, not by their store path.
      const shown = coreChain.map((file) =>
        file.replace(/^.*node_modules\//, ''),
      );
      throw new Error(
        `${name}/core reaches React:\n    ${shown.join('\n  → ')}`,
      );
    }
    if (!(await findReactChain(path.join(base, main)))) {
      throw new Error(
        `${name} root does not reach React, so the detector is not seeing it`,
      );
    }
    console.log(`✓ ${name}/core is React-free`);
  } catch (error) {
    failures.push(error);
    console.error(`✗ ${error.message}`);
  }
}

await consumer.dispose();

if (failures.length > 0) {
  process.exitCode = 1;
}
