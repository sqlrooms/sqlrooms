import {
  HIDDEN_APP_SCHEMA_PREFIX,
  isHiddenCatalogName,
  isHiddenName,
} from '../src/hiddenNames';

describe('isHiddenName', () => {
  it.each([
    ['__sqlrooms', true],
    ['__sqlrooms_external', true],
    ['__sqlroomsCache', true],
    [`${HIDDEN_APP_SCHEMA_PREFIX}myapp`, true],
    ['__SQLROOMS_APP_MYAPP', true],
    ['sales', false],
    ['_sqlrooms', false],
    ['main', false],
    [undefined, false],
    [null, false],
  ])('%s -> %s', (name, hidden) => {
    expect(isHiddenName(name)).toBe(hidden);
  });
});

describe('isHiddenCatalogName', () => {
  it('hides a table when any part of its path is hidden', () => {
    expect(isHiddenCatalogName({schema: 'main', table: '__sqlrooms_x'})).toBe(
      true,
    );
    expect(
      isHiddenCatalogName({schema: '__sqlrooms_app_myapp', table: 'cache'}),
    ).toBe(true);
    expect(
      isHiddenCatalogName({
        database: '__sqlrooms_mosaic_cache',
        schema: 'main',
        table: 'events',
      }),
    ).toBe(true);
    expect(isHiddenCatalogName({schema: 'main', table: 'sales'})).toBe(false);
  });

  it("hides DuckDB's temp database", () => {
    expect(isHiddenCatalogName({database: 'temp'})).toBe(true);
    expect(
      isHiddenCatalogName({database: 'temp', schema: 'main', table: 't'}),
    ).toBe(true);
    expect(isHiddenCatalogName({database: 'memory', schema: 'main'})).toBe(
      false,
    );
  });
});
