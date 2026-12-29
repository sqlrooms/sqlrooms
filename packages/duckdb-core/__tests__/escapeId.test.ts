import {escapeId} from '../src/duckdb-utils';

describe('escapeId', () => {
  it.each([
    ['my_table', '"my_table"'],
    ['my"table', '"my""table"'],
    ['"', '""""'],
  ])('quotes %s', (id, expected) => {
    expect(escapeId(id)).toBe(expected);
  });

  it.each(['"my_table"', '"my""table"', '"db"."schema"."table"'])(
    'keeps the already quoted %s',
    (id) => {
      expect(escapeId(id)).toBe(id);
    },
  );

  it('escapes SQL that only starts and ends with a quote', () => {
    expect(escapeId('"a" AS (SELECT 1); DROP TABLE "b"')).toBe(
      '"""a"" AS (SELECT 1); DROP TABLE ""b"""',
    );
  });
});
