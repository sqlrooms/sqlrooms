---
title: Community Integrations
description: SQLRooms integrations maintained outside the SQLRooms repository, and how to build your own.
outline: deep
---

# Community Integrations

These packages connect SQLRooms to other libraries. They are developed, released and
supported by their own maintainers, so please report issues in their repositories.

| Package                                                                    | What it adds              | Source                                                                      |
| -------------------------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------- |
| [`@kepler.gl/sqlrooms`](https://www.npmjs.com/package/@kepler.gl/sqlrooms) | Kepler.gl geospatial maps | [kepler.gl](https://github.com/keplergl/kepler.gl/tree/master/src/sqlrooms) |

To add yours, open a pull request that edits this page. It should be published on npm,
have a README with setup steps, and include a small example that runs.

## Build your own

An integration is a regular npm package that uses SQLRooms' public API. It typically
exports a [slice](/state-management), React components, or both.
`@kepler.gl/sqlrooms` is a good model: it lives in the repository of the library it
wraps, uses that project's npm scope, and has peer dependencies on SQLRooms.

### Use your own npm scope

The `@sqlrooms` scope is for packages maintained in the SQLRooms repository. Use
your project's scope, for example `@your-project/sqlrooms`.

### Make SQLRooms packages peer dependencies

The app and your package must share one copy of each `@sqlrooms/*` package. With two
copies of the room store, your components can't see the app's state. List the
packages you import, and React, as peer dependencies:

```json
{
  "peerDependencies": {
    "@sqlrooms/duckdb": "^0.29.0",
    "@sqlrooms/room-shell": "^0.29.0",
    "react": ">=18"
  },
  "devDependencies": {
    "@sqlrooms/duckdb": "0.29.0",
    "@sqlrooms/room-shell": "0.29.0"
  }
}
```

SQLRooms is still at `0.x`, so `^0.29.0` does not include `0.30.0`. Each minor
release may contain breaking changes: test against it, then widen the range and
publish a new version. Check the [upgrade guide](/upgrade-guide) for what changed.

### Import only public exports

Import from a package's documented entry points, not from its `dist` or `src`
folders. If you need something that isn't exported,
[open an issue](https://github.com/sqlrooms/sqlrooms/issues).

### Cover Tailwind classes

If your components use Tailwind classes, tell users to add your package as a source
in their stylesheet:

```css
@source '../node_modules/@your-project/sqlrooms/dist/';
```

### Test against nightlies

SQLRooms publishes a snapshot under the `nightly` tag when its package code changes.
Running your tests against it shows breakage before a release does. Use the same
nightly for every `@sqlrooms/*` package.

Nightlies are prereleases, so they don't match a range like `^0.29.0`. In a
test-only checkout, force them with your package manager's `overrides` or
`resolutions`, and list every `@sqlrooms/*` package that gets installed. You can look
up the current version with:

```bash
npm view @sqlrooms/room-shell@nightly version
```
