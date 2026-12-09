import * as core from '../src/core';
import * as duckDbSlice from '../src/DuckDbSlice';
import * as root from '../src/index';

/**
 * Root values that need React. Every other root value must also be exported by
 * `@sqlrooms/duckdb/core`, so a new export has to be placed consciously.
 */
const REACT_ONLY = [
  'useCopyAsTsv',
  'useDataTable',
  'useDuckDb',
  'useDuckDbQuery',
  'useExportToCsv',
  'useSql',
  'useStoreWithDuckDb',
];

describe('@sqlrooms/duckdb/core', () => {
  it('exports every root value except the React hooks', () => {
    const expected = Object.keys(root)
      .filter((name) => !REACT_ONLY.includes(name))
      .sort();
    expect(Object.keys(core).sort()).toEqual(expected);
  });

  it('re-exports the same bindings as the root', () => {
    for (const name of Object.keys(core) as (keyof typeof core)[]) {
      expect(core[name]).toBe(root[name]);
    }
  });

  it('keeps DuckDbSlice exporting what it exported before', () => {
    // Deep imports of `@sqlrooms/duckdb/dist/DuckDbSlice.js` go through the
    // `./dist/*` passthrough, so the module must keep its exports, hook included.
    expect(Object.keys(duckDbSlice).sort()).toEqual([
      'createDefaultLoadTableSchemasFilter',
      'createDuckDbSlice',
      'defaultLoadSchemaCatalogFilter',
      'defaultLoadTableSchemasFilter',
      'useStoreWithDuckDb',
    ]);
    expect(duckDbSlice.useStoreWithDuckDb).toBe(root.useStoreWithDuckDb);
  });
});
