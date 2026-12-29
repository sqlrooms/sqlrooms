/**
 * Fails if a package in `packages/` depends on one in `experimental/`.
 *
 * Experimental packages may change or be removed at any time, so core packages
 * must not rely on them, not even as dev or optional peer dependencies. Apps,
 * examples and other experimental packages may.
 */
import {fileURLToPath} from 'node:url';
import {listPackages} from './package-dirs.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
];

const experimental = new Set(
  (await listPackages(root, ['experimental'])).map(({pkg}) => pkg.name),
);
const problems = (await listPackages(root, ['packages'])).flatMap(
  ({dir, pkg}) =>
    DEPENDENCY_FIELDS.flatMap((field) =>
      Object.keys(pkg[field] ?? {})
        .filter((name) => experimental.has(name))
        .map((name) => `${dir}/package.json: ${name} (${field})`),
    ),
);

if (problems.length > 0) {
  console.error('Core packages must not depend on experimental packages:');
  for (const problem of problems) console.error(`- ${problem}`);
  console.error(
    'Move the shared code into a core package, or see "Experimental packages" in dev-docs/contributing/adding-features.md.',
  );
  process.exit(1);
}

console.log(
  `No core package depends on the ${experimental.size} experimental packages.`,
);
