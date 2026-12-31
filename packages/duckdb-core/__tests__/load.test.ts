import {load, loadCSV, loadParquet, loadSpatial} from '../src/load/load';

describe('load', () => {
  it('escapes single quotes in the file name', () => {
    expect(load('auto', 'sales', "/data/O'Brien.csv")).toBe(
      "CREATE TABLE IF NOT EXISTS sales AS SELECT * FROM '/data/O''Brien.csv'",
    );
    expect(loadParquet('sales', "https://host/O'Brien.parquet")).toBe(
      "CREATE TABLE IF NOT EXISTS sales AS SELECT * FROM read_parquet('https://host/O''Brien.parquet')",
    );
    expect(loadSpatial('areas', "/data/O'Brien.geojson")).toContain(
      "st_read('/data/O''Brien.geojson')",
    );
  });

  it('escapes single quotes in reader options', () => {
    expect(loadCSV('sales', 'sales.csv', {quote: "'"})).toContain("quote=''''");
    expect(
      loadCSV('sales', 'sales.csv', {
        nullstr: ["n'a", '-'],
        columns: {"owner's name": 'VARCHAR'},
      }),
    ).toContain("nullstr=['n''a', '-'], columns={'owner''s name': 'VARCHAR'}");
  });
});
