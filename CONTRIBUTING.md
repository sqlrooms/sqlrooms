# Contributing to _SQLRooms_

We want to make contributing to this project as easy and transparent as possible.

## Code of Conduct

SQLRooms has a Code of Conduct that we expect project participants to adhere
to. Please read [the full text](https://github.com/sqlrooms/sqlrooms/blob/HEAD/CODE_OF_CONDUCT.md) so that you can understand
what actions will and will not be tolerated.

## Our Development Process

Repository development and testing require Node.js `^24.22.1 || >=26.12.1` and the pnpm
version declared in `package.json`. Published packages may support older Node.js
versions independently of this repository tooling requirement.

We use example applications to test and validate changes. You can run the examples by following these steps:

```bash
# Install dependencies
pnpm install
# Build the packages
pnpm build
# Go to an example directory
cd examples/ai  # or any other example
# Run the example
pnpm dev
```

If you've added a new feature, changed the configuration or public methods, please:

1. Add a new example or modify existing ones to demonstrate the functionality
2. Make sure examples which might be affected by the changes continue to work after your changes
3. Suggest appropriate changes to the documentation

## Pull Requests

CI checks Prettier formatting for TypeScript, TSX, and Markdown files using the
repository's Prettier configuration and ignore rules. Run `pnpm format:check`
before submitting a PR, and use `pnpm format:ts` to fix formatting issues.

Before proposing a new package, read [when a package belongs in this repository](dev-docs/contributing/adding-features.md#does-it-need-a-new-package).
Integrations with third-party libraries are often a better fit as a
[community package](docs/community-integrations.md).

We actively welcome pull requests. If you want to submit one, please follow the following process:

1. Fork the repo and create your branch from `main`
2. Make changes
3. Make sure the project builds after your changes
4. Make changes to the documentation if applicable
5. Submit a PR on GitHub

## Releases

Releases and `rc` prereleases are cut manually via the
[NPM Publish](.github/workflows/npm-publish.yml) workflow. In addition, a
nightly job publishes a snapshot of all `@sqlrooms/*` packages under the
`nightly` dist-tag whenever package code changed since the previous nightly or
release: `src/` (excluding tests), `package.json`, `tsconfig.json` or
`packages/ui/tailwind-preset.css`. Versions look like
`0.29.1-nightly.52.d7f2dd6`. Nightlies create no commits, tags or GitHub
releases. To try one:

```bash
pnpm add @sqlrooms/room-shell@nightly
```

Install all `@sqlrooms/*` packages from the same nightly to keep their versions
in sync. The nightly can also be triggered manually by running the workflow
with `version: nightly`.

## License

By contributing to _SQLRooms_, you agree that your contributions will be licensed its MIT license.
