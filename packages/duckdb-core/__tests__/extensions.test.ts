import type {DuckDbConnector} from '../src/DuckDbConnector';
import {loadDuckDbExtensions, makeLoadExtensionsSql} from '../src/extensions';

describe('makeLoadExtensionsSql', () => {
  it('installs core and repository extensions before loading them', () => {
    expect(
      makeLoadExtensionsSql([
        {name: 'spatial'},
        {name: 'h3', repository: 'community'},
        {name: 'custom', repository: "https://example.com/it's"},
      ]),
    ).toEqual([
      'INSTALL spatial',
      'LOAD spatial',
      'INSTALL h3 FROM community',
      'LOAD h3',
      "INSTALL custom FROM 'https://example.com/it''s'",
      'LOAD custom',
    ]);
  });

  it('installs and loads from a registered repository by name', () => {
    expect(
      makeLoadExtensionsSql([
        {name: 'geo', repository: 'ext-1.example.org', registered: true},
      ]),
    ).toEqual([
      'INSTALL geo FROM ext-1.example.org',
      'LOAD geo FROM ext-1.example.org',
    ]);
  });

  it.each(['', 'acme; DROP TABLE t', 'https://example.com', 'a--b', undefined])(
    'rejects the registered repository name %j',
    (repository) => {
      expect(() =>
        makeLoadExtensionsSql([{name: 'geo', repository, registered: true}]),
      ).toThrow('Invalid DuckDB extension repository name');
    },
  );

  it('skips duplicates and blank names', () => {
    expect(
      makeLoadExtensionsSql([
        {name: 'h3', repository: 'community'},
        {name: ' '},
        {name: 'H3'},
      ]),
    ).toEqual(['INSTALL h3 FROM community', 'LOAD h3']);
  });

  it('rejects names that are not plain identifiers', () => {
    expect(() => makeLoadExtensionsSql([{name: 'h3; DROP TABLE t'}])).toThrow(
      'Invalid DuckDB extension name',
    );
  });
});

describe('loadDuckDbExtensions', () => {
  it('runs the statements in order on the connector', async () => {
    const executed: string[] = [];
    const connector = {
      execute: (sql: string) => {
        executed.push(sql);
        return {result: Promise.resolve()};
      },
    } as unknown as DuckDbConnector;
    await loadDuckDbExtensions(connector, [{name: 'spatial'}]);
    expect(executed).toEqual(['INSTALL spatial', 'LOAD spatial']);
  });

  it('does nothing without extensions', async () => {
    const connector = {
      execute: () => {
        throw new Error('should not run');
      },
    } as unknown as DuckDbConnector;
    await loadDuckDbExtensions(connector, undefined);
    await loadDuckDbExtensions(connector, []);
  });
});
