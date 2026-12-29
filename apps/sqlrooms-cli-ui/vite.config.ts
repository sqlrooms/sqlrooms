import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import topLevelAwait from 'vite-plugin-top-level-await';
import wasm from 'vite-plugin-wasm';
import {createCliDevProxy} from './cliDevProxy.mjs';
import scaffoldsPlugin from './plugins/scaffolds.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const apiProxyTarget =
  process.env.SQLROOMS_CLI_API_PROXY_TARGET ?? 'http://localhost:4273';

type ViteAlias = {find: string | RegExp; replacement: string};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getSqlroomsPackageAliases(): ViteAlias[] {
  return ['packages', 'experimental']
    .map((root) => path.resolve(__dirname, '../..', root))
    .flatMap((root) =>
      fs
        .readdirSync(root, {withFileTypes: true})
        .filter((dirent) => dirent.isDirectory())
        .map((dirent) => path.join(root, dirent.name)),
    )
    .flatMap((pkgDir) => {
      const packageJsonPath = path.join(pkgDir, 'package.json');
      const sourceIndexPath = path.join(pkgDir, 'src/index.ts');

      if (!fs.existsSync(packageJsonPath) || !fs.existsSync(sourceIndexPath)) {
        return [];
      }

      const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as {
        name?: string;
      };

      if (!pkg.name?.startsWith('@sqlrooms/')) return [];

      const escapedName = escapeRegExp(pkg.name);
      const aliases: ViteAlias[] = [
        {
          find: new RegExp(`^${escapedName}$`),
          replacement: sourceIndexPath,
        },
        {
          find: new RegExp(`^${escapedName}/`),
          replacement: `${path.join(pkgDir, 'src')}/`,
        },
      ];

      if (pkg.name === '@sqlrooms/ui') {
        aliases.unshift({
          find: /^@sqlrooms\/ui\/tailwind-preset\.css$/,
          replacement: path.join(pkgDir, 'tailwind-preset.css'),
        });
      }

      return aliases;
    });
}

export default defineConfig({
  base: './',
  plugins: [react(), topLevelAwait(), wasm(), scaffoldsPlugin(), tailwindcss()],
  resolve: {
    alias: [
      ...getSqlroomsPackageAliases(),
      {
        find: 'node:zlib',
        replacement: fileURLToPath(
          new URL(
            '../../experimental/webcontainer/src/shims/node-zlib.ts',
            import.meta.url,
          ),
        ),
      },
    ],
  },
  build: {
    target: 'esnext',
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    port: 3100,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    },
    proxy: createCliDevProxy(apiProxyTarget),
  },
  preview: {
    port: 3101,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    },
  },
});
