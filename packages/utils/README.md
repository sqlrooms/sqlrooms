Shared utility functions used across SQLRooms packages and apps.

## Installation

```bash
npm install @sqlrooms/utils
```

## String and formatting helpers

```ts
import {
  capitalize,
  camelCaseToTitle,
  truncate,
  formatBytes,
  formatNumber,
  formatDate,
  formatDateTime,
  formatTimeRelative,
} from '@sqlrooms/utils';

capitalize('hello'); // "Hello"
camelCaseToTitle('tableRowCount'); // "Table Row Count"
truncate('This is a long sentence', 10); // "This is..."

formatBytes(1048576); // "1 MB"
formatNumber(1234567.89); // "1,234,568"
formatDate(new Date()); // "2026-02-23"
formatDateTime(new Date()); // "Mon 2026-02-23 02:15 PM"
formatTimeRelative(Date.now() - 60_000); // "a minute ago"
```

`formatTimeRelative` takes an optional second argument, the point to measure
from; it defaults to now. Passing it explicitly keeps the result a pure function
of its inputs, which is what lets a React component recompute the label on a
clock tick instead of relying on a hidden read of the current time:

```ts
formatTimeRelative(completedAt, now); // "18 minutes ago", relative to `now`
```

## File/table name helpers

```ts
import {
  convertToValidColumnOrTableName,
  convertToUniqueColumnOrTableName,
  generateUniqueName,
  splitFilePath,
  generateUniquePath,
} from '@sqlrooms/utils';

convertToValidColumnOrTableName('My File.csv'); // "My_File"
convertToUniqueColumnOrTableName('sales.csv', ['sales']); // "sales_1"
generateUniqueName('query', ['query', 'query_1']); // "query_2"

splitFilePath('folder/data.parquet');
// { dir: "folder", name: "data", ext: "parquet", filename: "data.parquet" }

generateUniquePath('results.csv', ['results.csv']); // "results_1.csv"
```

## Network and JSON helpers

```ts
import {
  safeJsonParse,
  downloadFile,
  downloadFileWithMetadata,
  isDownloadFileError,
  uploadFile,
  postData,
} from '@sqlrooms/utils';

const parsed = safeJsonParse('{"ok": true}'); // { ok: true }
const invalid = safeJsonParse('{'); // undefined

// downloadFile / uploadFile / postData are Promise-based XHR helpers.
// downloadFileWithMetadata also returns the HTTP status and Content-Type.
try {
  const {data, contentType} = await downloadFileWithMetadata(url);
} catch (error) {
  if (isDownloadFileError(error)) {
    // error.status is the HTTP status, or 0 for network/CORS failures
  }
}
```

## Other useful exports

- `memoizeOnce`
- `opacifyHex`
- `formatCount`, `formatCountShort`, `shorten`
- decimal helpers:
  - `isNegativeDecimal`
  - `negateDecimal`
  - `toDecimalString`
  - `toDecimalNumber`
  - `fromDecimalString`

## Without React

The package has two entry points:

| Import                 | Contains                                                                                    | Pulls React |
| ---------------------- | ------------------------------------------------------------------------------------------- | ----------- |
| `@sqlrooms/utils`      | Everything in `/core`, plus `renderComponentToString()` and `renderComponentToDomElement()` | Yes         |
| `@sqlrooms/utils/core` | Every other helper                                                                          | No          |

Use `@sqlrooms/utils/core` in hosts that do not render React, such as a Vue
app, a worker or a Node tool:

```ts
import {formatBytes, safeJsonParse} from '@sqlrooms/utils/core';
```

`react` and `react-dom` are optional peer dependencies, so they are not
installed for apps that only import `/core`. Like the root, `/core` targets
bundlers and transpilers: its re-exports are extensionless, so native Node ESM
cannot load it directly yet. TypeScript projects on `moduleResolution: "node"`,
which ignores `exports` maps, find its types through a `typesVersions` entry.
Import from the root or from `/core`, not from
files under `dist/`: those deep imports still resolve through a `./dist/*`
passthrough in the package's `exports` map, but they are not public API and the
passthrough will be removed in a future major release.

## Tailwind CSS

Import this package’s source entry in your app’s main CSS, alongside the SQLRooms
theme preset. It includes sources from transitive SQLRooms dependencies under pnpm.

```css
@import '@sqlrooms/ui/tailwind-preset.css';
@import '@sqlrooms/utils/tailwind.css';
```

See the [Tailwind setup guide](https://sqlrooms.org/getting-started#configure-tailwind-css)
for package selection, workspace development, and migration details.
