import * as core from '../src/core';
import * as root from '../src/index';

// d3 ships ESM only, which this package's CommonJS Jest setup does not load.
// The exported names are under test here, not the formatting.
jest.mock('d3-color', () => ({color: jest.fn()}));
jest.mock('d3-format', () => ({format: () => jest.fn()}));
jest.mock('d3-time-format', () => ({timeFormat: () => jest.fn()}));

/**
 * Root values that need React. Every other root value must also be exported by
 * `@sqlrooms/utils/core`, so a new export has to be placed consciously.
 */
const REACT_ONLY = ['renderComponentToDomElement', 'renderComponentToString'];

describe('@sqlrooms/utils/core', () => {
  it('exports every root value except the React renderers', () => {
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
});
