import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  jest,
  test,
} from '@jest/globals';
import {
  makeQualifiedTableName,
  type DataTable,
  type DuckDbConnector,
} from '@sqlrooms/duckdb';
import {createStore} from 'zustand';
import {
  createRoomShellSlice,
  type RoomShellSliceState,
} from '../src/RoomShellSlice';
import {DataSourceStatus} from '../src/types';

type FakeResponse = {
  status: number;
  body?: string;
  contentType?: string;
  /** Delay the response until this promise resolves. */
  until?: Promise<void>;
};

/**
 * Minimal XMLHttpRequest stand-in: answers with the response set for the URL in
 * `responsesByUrl`, else `nextResponse`, and records URLs.
 */
let nextResponse: FakeResponse;
const responsesByUrl = new Map<string, FakeResponse>();
const requestedUrls: string[] = [];
class FakeXhr {
  status = 0;
  response: ArrayBuffer | null = null;
  responseType = '';
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onprogress: (() => void) | null = null;
  private contentType: string | undefined;
  private url = '';
  open(_method: string, url: string) {
    this.url = url;
    requestedUrls.push(url);
  }
  setRequestHeader() {}
  getResponseHeader() {
    return this.contentType ?? null;
  }
  send() {
    const res = responsesByUrl.get(this.url) ?? nextResponse;
    void (res.until ?? Promise.resolve()).then(() => {
      if (res.status === 0) {
        this.onerror?.();
        return;
      }
      this.status = res.status;
      this.contentType = res.contentType;
      this.response = new TextEncoder().encode(res.body ?? '')
        .buffer as ArrayBuffer;
      this.onload?.();
    });
  }
}

beforeAll(() => {
  (globalThis as any).XMLHttpRequest = FakeXhr;
});
afterAll(() => {
  delete (globalThis as any).XMLHttpRequest;
});

function createTestStore() {
  const loadFile = jest.fn(async () => {});
  const connector = {loadFile} as unknown as DuckDbConnector;
  const store = createStore<RoomShellSliceState>()((set, get, api) =>
    createRoomShellSlice({connector})(set as any, get as any, api as any),
  );
  // Stub the DuckDB-backed helpers that run after a load.
  store.setState((state) => ({
    db: {
      ...state.db,
      getTableRowCount: async () => 1,
      refreshTableSchemas: async () => [],
    },
  }));
  return {store, loadFile};
}

describe('URL data sources', () => {
  test('passes the response Content-Type to the connector as File.type', async () => {
    const {store, loadFile} = createTestStore();
    nextResponse = {status: 200, body: 'a,b\n1,2\n', contentType: 'text/csv'};
    const url = 'https://api.example.com/export?format=csv';

    await store
      .getState()
      .room.addDataSource({type: 'url', url, tableName: 't'});

    expect(requestedUrls.at(-1)).toBe(url);
    expect(loadFile).toHaveBeenCalledTimes(1);
    const [file, tableName, loadOptions] = loadFile.mock
      .calls[0] as unknown as [File, string, unknown];
    expect(file.name).toBe(url);
    expect(file.type).toBe('text/csv');
    expect(tableName).toBe('t');
    expect(loadOptions).toEqual({replace: true});
    const {roomFilesProgress, roomFiles, config} = store.getState().room;
    expect(roomFilesProgress[url]).toEqual({status: 'done'});
    expect(roomFiles.map((f) => f.pathname)).toEqual([url]);
    expect(config.dataSources).toEqual([{type: 'url', url, tableName: 't'}]);
  });

  test.each([
    [
      0,
      'The server did not allow this site to read the file (CORS), or it is unreachable.',
    ],
    [
      403,
      'Access denied (HTTP 403). The file may be private or require credentials.',
    ],
    [404, 'File not found (HTTP 404).'],
    [500, 'Download failed (HTTP 500).'],
  ])('reports HTTP status %i as a readable error', async (status, message) => {
    const {store, loadFile} = createTestStore();
    nextResponse = {status};
    const url = `https://example.com/data-${status}.csv`;
    jest.spyOn(console, 'error').mockImplementation(() => {});

    await store
      .getState()
      .room.addDataSource({type: 'url', url, tableName: 't'});

    expect(loadFile).not.toHaveBeenCalled();
    const {roomFilesProgress, dataSourceStates} = store.getState().room;
    expect(roomFilesProgress[url]).toEqual({status: 'error', message});
    expect(dataSourceStates.t).toEqual({status: 'ERROR', message});
  });

  test('reports load errors separately from download errors', async () => {
    const {store, loadFile} = createTestStore();
    loadFile.mockRejectedValueOnce(new Error('Catalog Error: bad file'));
    nextResponse = {status: 200, body: 'x'};
    const url = 'https://example.com/data.csv';
    jest.spyOn(console, 'error').mockImplementation(() => {});

    await store
      .getState()
      .room.addDataSource({type: 'url', url, tableName: 't'});

    expect(store.getState().room.roomFilesProgress[url]).toEqual({
      status: 'error',
      message: 'Could not load the file: Catalog Error: bad file',
    });
  });

  test('does not mark a replacement source as failed', async () => {
    const {store} = createTestStore();
    let respond!: () => void;
    nextResponse = {status: 404, until: new Promise((r) => (respond = r))};
    const oldUrl = 'https://example.com/old.csv';
    const newUrl = 'https://example.com/new.csv';
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const oldLoad = store
      .getState()
      .room.addDataSource({type: 'url', url: oldUrl, tableName: 't'});
    // Replace the table's source while the old download is in flight.
    await store
      .getState()
      .room.addDataSource(
        {type: 'url', url: newUrl, tableName: 't'},
        DataSourceStatus.READY,
      );
    respond();
    await oldLoad;

    const {roomFilesProgress, dataSourceStates} = store.getState().room;
    expect(roomFilesProgress[oldUrl]).toMatchObject({status: 'error'});
    expect(dataSourceStates.t).toEqual({status: DataSourceStatus.READY});
  });
});

/**
 * A store whose fake DuckDB catalog holds the tables that loads created.
 * `refreshTableSchemas` publishes them as a new `db.tables` array, as the real
 * one does, so the room-shell table-change subscription runs.
 */
function createCatalogStore() {
  const catalog = new Set<string>();
  // What each table holds. Like DuckDB, an existing table is kept unless the
  // load replaces it.
  const contents = new Map<string, string>();
  const loadFile = jest.fn(
    async (file: File, tableName: string, opts?: {replace?: boolean}) => {
      const text = await file.text();
      if (text === 'corrupt') throw new Error('Invalid Input Error');
      if (!catalog.has(tableName) || opts?.replace) {
        contents.set(tableName, text);
      }
      catalog.add(tableName);
    },
  );
  const connector = {loadFile} as unknown as DuckDbConnector;
  const store = createStore<RoomShellSliceState>()((set, get, api) =>
    createRoomShellSlice({connector})(set as any, get as any, api as any),
  );
  const toDataTable = (tableName: string): DataTable => ({
    table: makeQualifiedTableName({table: tableName}),
    tableName,
    isView: false,
    columns: [],
  });
  const refreshTableSchemas = async () => {
    const tables = [...catalog].map(toDataTable);
    store.setState((state) => ({db: {...state.db, tables}}));
    return tables;
  };
  // SQL sources materialize through db.connectors.runQuery. A query waits for
  // its entry in `sqlGates`, if any.
  const sqlGates = new Map<string, Promise<void>>();
  const runQuery = jest.fn(
    async ({
      sql,
      materializedName,
    }: {
      sql: string;
      materializedName: string;
    }) => {
      await sqlGates.get(sql);
      if (sql.includes('fail')) throw new Error(`Query failed: ${sql}`);
      catalog.add(materializedName);
      contents.set(materializedName, sql);
      return {relationName: materializedName};
    },
  );
  store.setState((state) => ({
    db: {
      ...state.db,
      getTableRowCount: async () => 1,
      refreshTableSchemas,
      connectors: {...state.db.connectors, runQuery},
    } as typeof state.db,
  }));
  const status = (tableName: string) =>
    store.getState().room.dataSourceStates[tableName];
  /** Waits for un-awaited schema refreshes and status updates to settle. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return {
    store,
    catalog,
    contents,
    loadFile,
    runQuery,
    sqlGates,
    refreshTableSchemas,
    status,
    settle,
  };
}

describe('data source status across schema refreshes', () => {
  const urlA = 'https://example.com/a.csv';
  const urlB = 'https://example.com/b.csv';
  const urlOther = 'https://example.com/other.csv';

  beforeEach(() => {
    responsesByUrl.clear();
    responsesByUrl.set(urlA, {status: 200, body: 'x'});
    responsesByUrl.set(urlB, {status: 404});
    responsesByUrl.set(urlOther, {status: 200, body: 'x'});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  test('a failed replacement stays failed when an unrelated table loads', async () => {
    const {store, status, settle} = createCatalogStore();
    const {room} = store.getState();
    await room.addDataSource({type: 'url', url: urlA, tableName: 't'});
    await settle();
    expect(status('t')).toEqual({status: DataSourceStatus.READY});

    // Replace t's source with one that fails; the old table t still exists.
    await room.addDataSource({type: 'url', url: urlB, tableName: 't'});
    await settle();
    const failed = {
      status: DataSourceStatus.ERROR,
      message: 'File not found (HTTP 404).',
    };
    expect(status('t')).toEqual(failed);

    // Loading another table changes db.tables and runs the subscription.
    const tablesBefore = store.getState().db.tables;
    await room.addDataSource({type: 'url', url: urlOther, tableName: 'u'});
    await settle();
    expect(store.getState().db.tables).not.toBe(tablesBefore);
    expect(status('u')).toEqual({status: DataSourceStatus.READY});
    expect(status('t')).toEqual(failed);
    expect(store.getState().room.areDatasetsReady()).toBe(false);
  });

  test('a successful load of the failed source clears its error', async () => {
    const {store, status, settle} = createCatalogStore();
    const {room} = store.getState();
    await room.addDataSource({type: 'url', url: urlA, tableName: 't'});
    await room.addDataSource({type: 'url', url: urlB, tableName: 't'});
    await settle();
    expect(status('t')?.status).toBe(DataSourceStatus.ERROR);

    // The server recovers and the same source is added again.
    responsesByUrl.set(urlB, {status: 200, body: 'x'});
    await room.addDataSource({type: 'url', url: urlB, tableName: 't'});
    await settle();

    expect(status('t')).toEqual({status: DataSourceStatus.READY});
    expect(store.getState().room.roomFilesProgress[urlB]).toEqual({
      status: 'done',
    });
    expect(store.getState().room.areDatasetsReady()).toBe(true);
  });

  test('an unfinished replacement is not marked ready by an unrelated load', async () => {
    const {store, status, settle} = createCatalogStore();
    const {room} = store.getState();
    await room.addDataSource({type: 'url', url: urlA, tableName: 't'});

    let respond!: () => void;
    responsesByUrl.set(urlB, {
      status: 200,
      body: 'x',
      until: new Promise((r) => (respond = r)),
    });
    const replacement = room.addDataSource({
      type: 'url',
      url: urlB,
      tableName: 't',
    });
    await room.addDataSource({type: 'url', url: urlOther, tableName: 'u'});
    await settle();
    expect(status('t')).toEqual({status: DataSourceStatus.PENDING});

    respond();
    await replacement;
    await settle();
    expect(status('t')).toEqual({status: DataSourceStatus.READY});
  });

  test('an obsolete load does not mark the replacement ready', async () => {
    const {store, status, settle} = createCatalogStore();
    const {room} = store.getState();
    let respond!: () => void;
    responsesByUrl.set(urlA, {
      status: 200,
      body: 'x',
      until: new Promise((r) => (respond = r)),
    });
    const obsolete = room.addDataSource({
      type: 'url',
      url: urlA,
      tableName: 't',
    });
    // Replace the source while A is in flight; the replacement fails.
    await room.addDataSource({type: 'url', url: urlB, tableName: 't'});
    respond();
    await obsolete;
    await settle();

    expect(status('t')).toEqual({
      status: DataSourceStatus.ERROR,
      message: 'File not found (HTTP 404).',
    });
  });

  test('re-adding a source that loaded earlier loads it again', async () => {
    const {store, loadFile, status, settle} = createCatalogStore();
    const {room} = store.getState();
    await room.addDataSource({type: 'url', url: urlA, tableName: 't'});
    await room.addDataSource({type: 'url', url: urlB, tableName: 't'});
    await settle();
    expect(status('t')?.status).toBe(DataSourceStatus.ERROR);

    // A's earlier download finished, but t holds whatever loaded last.
    await room.addDataSource({type: 'url', url: urlA, tableName: 't'});
    await settle();

    expect(status('t')).toEqual({status: DataSourceStatus.READY});
    expect(loadFile).toHaveBeenCalledTimes(2);
  });

  test('a source added again while it loads is loaded once', async () => {
    const {store, loadFile, status, settle} = createCatalogStore();
    const {room} = store.getState();
    let respond!: () => void;
    responsesByUrl.set(urlA, {
      status: 200,
      body: 'x',
      until: new Promise((r) => (respond = r)),
    });
    const first = room.addDataSource({type: 'url', url: urlA, tableName: 't'});
    const second = room.addDataSource({type: 'url', url: urlA, tableName: 't'});
    respond();
    await Promise.all([first, second]);
    await settle();

    expect(loadFile).toHaveBeenCalledTimes(1);
    expect(status('t')).toEqual({status: DataSourceStatus.READY});
  });

  test.each([
    ['url', {type: 'url', url: urlA, tableName: 't'}],
    ['file', {type: 'file', fileName: 'a.csv', tableName: 't'}],
  ] as const)(
    're-adding a %s source replaces the table contents',
    async (_type, source) => {
      const {store, contents, status} = createCatalogStore();
      const serve = (body: string) => {
        responsesByUrl.set(urlA, {status: 200, body});
        store.setState((state) => ({
          room: {
            ...state.room,
            fileDataSourceLoader: async () => new TextEncoder().encode(body),
          },
        }));
      };
      const {room} = store.getState();
      serve('v1');
      await room.addDataSource(source);
      expect(contents.get('t')).toBe('v1');

      serve('v2');
      await room.addDataSource(source);
      expect(contents.get('t')).toBe('v2');
      expect(status('t')).toEqual({status: DataSourceStatus.READY});

      // A failed load keeps the old table but is reported.
      serve('corrupt');
      await room.addDataSource(source);
      expect(contents.get('t')).toBe('v2');
      expect(status('t')?.status).toBe(DataSourceStatus.ERROR);
    },
  );

  test('an explicit replace: false is passed on', async () => {
    const {store, loadFile} = createCatalogStore();
    const loadOptions = {method: 'read_csv', replace: false} as const;
    await store.getState().room.addDataSource({
      type: 'url',
      url: urlA,
      tableName: 't',
      loadOptions,
    });
    expect(loadFile.mock.calls[0]?.[2]).toEqual(loadOptions);
  });

  test('an obsolete download does not overwrite the replacement', async () => {
    const {store, contents, loadFile, status} = createCatalogStore();
    const {room} = store.getState();
    let respond!: () => void;
    responsesByUrl.set(urlA, {
      status: 200,
      body: 'A',
      until: new Promise((r) => (respond = r)),
    });
    responsesByUrl.set(urlB, {status: 200, body: 'B'});
    const obsolete = room.addDataSource({
      type: 'url',
      url: urlA,
      tableName: 't',
    });
    await room.addDataSource({type: 'url', url: urlB, tableName: 't'});
    respond();
    await obsolete;

    expect(contents.get('t')).toBe('B');
    expect(loadFile).toHaveBeenCalledTimes(1);
    expect(status('t')).toEqual({status: DataSourceStatus.READY});
  });

  test('a replacement waits for a query already writing its table', async () => {
    const {store, contents, sqlGates, status, settle} = createCatalogStore();
    const {room} = store.getState();
    let release!: () => void;
    sqlGates.set('SELECT slow', new Promise((r) => (release = r)));
    responsesByUrl.set(urlB, {status: 200, body: 'B'});
    const obsolete = room.addDataSource({
      type: 'sql',
      sqlQuery: 'SELECT slow',
      tableName: 't',
    });
    const replacement = room.addDataSource({
      type: 'url',
      url: urlB,
      tableName: 't',
    });
    await settle();
    expect(status('t')).toEqual({status: DataSourceStatus.PENDING});
    release();
    await Promise.all([obsolete, replacement]);

    expect(contents.get('t')).toBe('B');
    expect(status('t')).toEqual({status: DataSourceStatus.READY});
  });

  test('a URL still loading into one table also loads into another', async () => {
    const {store, contents, status} = createCatalogStore();
    const {room} = store.getState();
    let respond!: () => void;
    responsesByUrl.set(urlA, {
      status: 200,
      body: 'A',
      until: new Promise((r) => (respond = r)),
    });
    const loads = ['t', 'u'].map((tableName) =>
      room.addDataSource({type: 'url', url: urlA, tableName}),
    );
    respond();
    await Promise.all(loads);

    expect([contents.get('t'), contents.get('u')]).toEqual(['A', 'A']);
    expect(status('t')).toEqual({status: DataSourceStatus.READY});
    expect(status('u')).toEqual({status: DataSourceStatus.READY});
  });

  test('initialization does not reload a table from an earlier session', async () => {
    const {store, catalog, contents, loadFile, refreshTableSchemas, status} =
      createCatalogStore();
    catalog.add('t');
    contents.set('t', 'persisted');
    store.setState((state) => ({
      db: {
        ...state.db,
        // As the real one, doesn't wait for the schemas.
        initialize: async () => {
          setTimeout(() => void refreshTableSchemas(), 0);
        },
      },
      room: {
        ...state.room,
        config: {
          ...state.room.config,
          dataSources: [{type: 'url', url: urlA, tableName: 't'}],
        },
      },
    }));

    await store.getState().room.initialize();

    expect(loadFile).not.toHaveBeenCalled();
    expect(contents.get('t')).toBe('persisted');
    expect(status('t')).toEqual({status: DataSourceStatus.READY});
  });

  test('a SQL source replaced during an earlier query is not run', async () => {
    const {store, runQuery, sqlGates, status, settle} = createCatalogStore();
    let release!: () => void;
    sqlGates.set('SELECT slow', new Promise((r) => (release = r)));
    // Two SQL sources that load in one batch, the slow one first.
    store.setState((state) => ({
      room: {
        ...state.room,
        config: {
          ...state.room.config,
          dataSources: [
            {type: 'sql', sqlQuery: 'SELECT slow', tableName: 's1'},
            {type: 'sql', sqlQuery: 'SELECT 2', tableName: 's2'},
          ],
        },
      },
    }));
    const {room} = store.getState();
    const batch = room.addDataSource({
      type: 'sql',
      sqlQuery: 'SELECT slow',
      tableName: 's1',
    });
    // Replace s2 while s1's query runs; the replacement fails.
    await room.addDataSource({type: 'url', url: urlB, tableName: 's2'});
    release();
    await batch;
    await settle();

    expect(runQuery.mock.calls.map(([{sql}]) => sql)).toEqual(['SELECT slow']);
    expect(status('s1')).toEqual({status: DataSourceStatus.READY});
    expect(status('s2')).toEqual({
      status: DataSourceStatus.ERROR,
      message: 'File not found (HTTP 404).',
    });
  });

  test('a failed SQL replacement stays failed across schema refreshes', async () => {
    const {store, status, settle} = createCatalogStore();
    const {room} = store.getState();
    await room.addDataSource({
      type: 'sql',
      sqlQuery: 'SELECT 1',
      tableName: 's',
    });
    await settle();
    expect(status('s')).toEqual({status: DataSourceStatus.READY});

    await room.addDataSource({
      type: 'sql',
      sqlQuery: 'SELECT fail',
      tableName: 's',
    });
    await settle();
    await room.addDataSource({type: 'url', url: urlOther, tableName: 'u'});
    await settle();

    expect(status('s')).toEqual({
      status: DataSourceStatus.ERROR,
      message: 'Error: Query failed: SELECT fail',
    });
  });

  test('sources whose table already exists start ready', async () => {
    const {store, catalog, refreshTableSchemas, status} = createCatalogStore();
    // A table persisted from an earlier session, and a source for it.
    catalog.add('t');
    store.setState((state) => ({
      room: {
        ...state.room,
        config: {
          ...state.room.config,
          dataSources: [
            {type: 'url', url: urlA, tableName: 't'},
            {type: 'url', url: urlOther, tableName: 'missing'},
          ],
        },
      },
    }));

    await refreshTableSchemas();

    expect(status('t')).toEqual({status: DataSourceStatus.READY});
    expect(status('missing')).toEqual({status: DataSourceStatus.PENDING});
  });
});
