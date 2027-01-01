import {createStore} from 'zustand';
import {createNodeDuckDbConnector} from '@sqlrooms/duckdb-node';
import {
  createDuckDbSlice,
  defaultLoadSchemaCatalogFilter,
  DuckDbSliceState,
  type CreateDuckDbSliceProps,
} from '../src/DuckDbSlice';
import {createBaseRoomSlice, BaseRoomStoreState} from '@sqlrooms/room-store';
import * as arrow from 'apache-arrow';
import {
  type DataTable,
  DuckDbConnector,
  getTableIdentity,
  makeQualifiedTableName,
} from '@sqlrooms/duckdb-core';
import {loadSchemaCatalog} from '../src/loadTableSchemas';

type TestStoreState = BaseRoomStoreState & DuckDbSliceState;

/**
 * Creates a test store with DuckDbSlice using a real Node.js DuckDB connector.
 */
function createTestStore(
  options: Omit<CreateDuckDbSliceProps, 'connector'> = {},
) {
  const connector = createNodeDuckDbConnector({
    dbPath: ':memory:',
  });

  return createStore<TestStoreState>()((...args) => ({
    ...createBaseRoomSlice()(...args),
    ...createDuckDbSlice({connector, ...options})(...args),
  }));
}

describe('DuckDbSlice', () => {
  let store: ReturnType<typeof createTestStore>;

  beforeEach(async () => {
    store = createTestStore();
    await store.getState().db.initialize();
  });

  afterEach(async () => {
    await store.getState().db.destroy();
  });

  describe('initialize', () => {
    it('should initialize the connector', async () => {
      // Re-create to test fresh initialization
      const newStore = createTestStore();
      await newStore.getState().db.initialize();
      expect(newStore.getState().db.connector).toBeDefined();
      await newStore.getState().db.destroy();
    });
  });

  describe('createTableFromQuery', () => {
    it('should create a table from a simple SELECT query', async () => {
      const result = await store
        .getState()
        .db.createTableFromQuery('test_table', 'SELECT 1 as id, 2 as value');

      expect(result.tableName).toBe('test_table');
      expect(result.rowCount).toBe(1);

      // Verify the table exists and has correct data
      const connector = await store.getState().db.getConnector();
      const table = await connector.query('SELECT * FROM test_table');
      expect(table.numRows).toBe(1);
    });

    it('should create a table with multiple rows', async () => {
      const result = await store
        .getState()
        .db.createTableFromQuery(
          'numbers',
          'SELECT * FROM (VALUES (1), (2), (3)) AS t(num)',
        );

      expect(result.rowCount).toBe(3);
    });

    it('should replace existing table by default', async () => {
      await store
        .getState()
        .db.createTableFromQuery('replaceable', 'SELECT 1 as value');

      const result = await store
        .getState()
        .db.createTableFromQuery('replaceable', 'SELECT 2 as value');

      expect(result.rowCount).toBe(1);

      const connector = await store.getState().db.getConnector();
      const table = await connector.queryJson<{value: number}>(
        'SELECT * FROM replaceable',
      );
      const rows = Array.from(table);
      expect(rows[0]?.value).toBe(2);
    });

    it('should create a view when view option is true', async () => {
      const result = await store
        .getState()
        .db.createTableFromQuery('test_view', 'SELECT 1 as id', {view: true});

      expect(result.tableName).toBe('test_view');
      expect(result.rowCount).toBeUndefined(); // Views don't have row count

      // Verify the view exists in duckdb_views()
      const connector = await store.getState().db.getConnector();
      const viewCheck = await connector.queryJson<{view_name: string}>(
        "SELECT view_name FROM duckdb_views() WHERE view_name = 'test_view'",
      );
      const views = Array.from(viewCheck);
      expect(views.length).toBe(1);
      expect(views[0]?.view_name).toBe('test_view');

      // Also verify we can query from it
      const viewResult = await connector.query('SELECT * FROM test_view');
      expect(viewResult.numRows).toBe(1);
    });

    it('should create a temp table when temp option is true', async () => {
      const result = await store
        .getState()
        .db.createTableFromQuery('temp_table', 'SELECT 1 as id', {temp: true});

      expect(result.rowCount).toBe(1);

      // Verify the temp table exists
      const connector = await store.getState().db.getConnector();
      const tempResult = await connector.query('SELECT * FROM temp_table');
      expect(tempResult.numRows).toBe(1);
    });

    it('should reject temp: true with the Wasm connector', async () => {
      // Stand-in for the Wasm connector, which runs each query on its own
      // connection: any temp object would vanish when that connection closes.
      const nodeConnector = createNodeDuckDbConnector({dbPath: ':memory:'});
      const sentQueries: string[] = [];
      const wasmLikeConnector = {
        ...nodeConnector,
        type: 'wasm' as const,
        query: (
          sql: string,
          options?: Parameters<DuckDbConnector['query']>[1],
        ) => {
          sentQueries.push(sql);
          return nodeConnector.query(sql, options);
        },
      } as DuckDbConnector;
      const wasmStore = createStore<TestStoreState>()((...args) => ({
        ...createBaseRoomSlice()(...args),
        ...createDuckDbSlice({connector: wasmLikeConnector})(...args),
      }));
      await wasmStore.getState().db.initialize();

      for (const view of [false, true]) {
        await expect(
          wasmStore
            .getState()
            .db.createTableFromQuery('staging', 'SELECT 1 AS id', {
              temp: true,
              view,
            }),
        ).rejects.toThrow(
          "createTableFromQuery: temp tables aren't supported by the DuckDB-Wasm connector",
        );
      }
      // Rejected before any CREATE statement reaches DuckDB.
      expect(sentQueries.filter((sql) => /\bCREATE\b/i.test(sql))).toEqual([]);

      // Non-temp tables still work with the same connector.
      await expect(
        wasmStore
          .getState()
          .db.createTableFromQuery('regular', 'SELECT 1 AS id'),
      ).resolves.toMatchObject({rowCount: 1});

      await wasmStore.getState().db.destroy();
    });

    it('should handle multiple statements when allowMultipleStatements is true', async () => {
      const result = await store.getState().db.createTableFromQuery(
        'result_table',
        `
          CREATE TABLE source AS SELECT 1 as a, 2 as b;
          SELECT a + b as sum FROM source
        `,
        {allowMultipleStatements: true},
      );

      expect(result.rowCount).toBe(1);

      const connector = await store.getState().db.getConnector();
      const sumResult = await connector.queryJson<{sum: number}>(
        'SELECT * FROM result_table',
      );
      const rows = Array.from(sumResult);
      expect(rows[0]?.sum).toBe(3);
    });

    it('should throw error for multiple statements without allowMultipleStatements', async () => {
      await expect(
        store
          .getState()
          .db.createTableFromQuery(
            'fail_table',
            'CREATE TABLE t1 (id INT); SELECT 1',
          ),
      ).rejects.toThrow('Query must contain exactly one statement');
    });

    it('should throw error for non-SELECT final statement', async () => {
      await expect(
        store
          .getState()
          .db.createTableFromQuery('fail_table', 'CREATE TABLE t1 (id INT)'),
      ).rejects.toThrow('Final statement must be a valid SELECT statement');
    });
  });

  describe('findTable', () => {
    it('finds the current-schema table from an unqualified name', async () => {
      const connector = await store.getState().db.getConnector();
      await connector.query('CREATE TABLE simple_lookup (id INT)');
      await store.getState().db.refreshTableSchemas();

      expect(store.getState().db.findTable('simple_lookup')).toMatchObject({
        table: {table: 'simple_lookup'},
      });
    });

    it('finds tables from quoted qualified SQL references', async () => {
      const connector = await store.getState().db.getConnector();
      await connector.query('CREATE SCHEMA "analytics.2026"');
      await connector.query(
        'CREATE TABLE "analytics.2026"."daily events" (id INT)',
      );
      const tables = await store.getState().db.refreshTableSchemas();
      const table = tables.find(
        (candidate) => candidate.table.table === 'daily events',
      );

      expect(table).toBeDefined();
      expect(getTableIdentity(table!.table)).toBe(
        '"analytics.2026"."daily events"',
      );
      expect(table!.table.toFullString()).toBe(
        `"${store.getState().db.currentDatabase}"."analytics.2026"."daily events"`,
      );
      expect(
        store.getState().db.findTable('"analytics.2026"."daily events"'),
      ).toBe(table);
      expect(
        store.getState().db.findTable(getTableIdentity(table!.table)),
      ).toBe(table);
    });

    it('opens legacy saved table references through lazy runtime resolution', async () => {
      const connector = await store.getState().db.getConnector();
      await connector.query('CREATE TABLE events (id INT)');
      await connector.query("ATTACH ':memory:' AS remote");
      await connector.query('CREATE TABLE remote.main.events (id INT)');
      const tables = await store.getState().db.refreshTableSchemas();
      const defaultDatabase = store.getState().db.currentDatabase;
      const local = tables.find(
        (candidate) =>
          candidate.table.database === defaultDatabase &&
          candidate.table.schema === 'main' &&
          candidate.table.table === 'events',
      );
      const remote = tables.find(
        (candidate) =>
          candidate.table.database === 'remote' &&
          candidate.table.schema === 'main' &&
          candidate.table.table === 'events',
      );

      expect(local).toBeDefined();
      expect(remote).toBeDefined();
      expect(store.getState().db.findTable('events')).toBe(local);
      expect(store.getState().db.findTable('"main"."events"')).toBe(local);
      expect(
        store.getState().db.findTable(`"${defaultDatabase}"."main"."events"`),
      ).toBe(local);
      expect(store.getState().db.findTable('"remote"."main"."events"')).toBe(
        remote,
      );
    });

    it('resolves stale default database refs by unique schema/table when metadata marks them as default', async () => {
      const connector = await store.getState().db.getConnector();
      await connector.query('CREATE TABLE stale_default_db_lookup (id INT)');
      const tables = await store.getState().db.refreshTableSchemas();
      const table = tables.find(
        (candidate) =>
          candidate.table.table === 'stale_default_db_lookup' &&
          candidate.table.schema === 'main',
      );

      expect(table).toBeDefined();
      expect(
        store.getState().db.findTable(
          makeQualifiedTableName({
            database: 'renamed-file',
            schema: 'main',
            table: 'stale_default_db_lookup',
            defaultDatabase: 'renamed-file',
          }),
        ),
      ).toBe(table);
    });

    it('does not resolve explicit database-qualified misses by schema/table fallback', async () => {
      const connector = await store.getState().db.getConnector();
      await connector.query('CREATE TABLE explicit_database_miss (id INT)');
      await store.getState().db.refreshTableSchemas();

      expect(
        store
          .getState()
          .db.findTable('"remote"."main"."explicit_database_miss"'),
      ).toBeUndefined();
    });

    it('parses dotted strings as qualified references and quoted dots as literal names', async () => {
      const connector = await store.getState().db.getConnector();
      await connector.query('CREATE TABLE "events.2026" (id INT)');
      await connector.query('CREATE SCHEMA events');
      await connector.query('CREATE TABLE events."2026" (id INT)');
      const tables = await store.getState().db.refreshTableSchemas();
      const dottedTable = tables.find(
        (candidate) =>
          candidate.table.schema === 'main' &&
          candidate.table.table === 'events.2026',
      );
      const qualifiedTable = tables.find(
        (candidate) =>
          candidate.table.schema === 'events' &&
          candidate.table.table === '2026',
      );

      expect(dottedTable).toBeDefined();
      expect(qualifiedTable).toBeDefined();
      expect(store.getState().db.findTable('events.2026')).toBe(qualifiedTable);
      expect(store.getState().db.findTable('"events.2026"')).toBe(dottedTable);
      expect(store.getState().db.findTable('events."2026"')).toBe(
        qualifiedTable,
      );
    });

    it('keeps findTableByName as a deprecated alias', async () => {
      const connector = await store.getState().db.getConnector();
      await connector.query('CREATE TABLE alias_lookup (id INT)');
      await store.getState().db.refreshTableSchemas();

      expect(store.getState().db.findTableByName('alias_lookup')).toBe(
        store.getState().db.findTable('alias_lookup'),
      );
    });
  });

  describe('addTable', () => {
    it('should load objects using connector.loadObjects', async () => {
      const data = [
        {id: 1, name: 'Alice'},
        {id: 2, name: 'Bob'},
      ];

      const connector = await store.getState().db.getConnector();
      await connector.loadObjects(data, 'users');

      const table = await connector.query('SELECT * FROM users ORDER BY id');
      expect(table.numRows).toBe(2);
    });

    it('should load Arrow table using connector.loadArrow', async () => {
      const arrowTable = arrow.tableFromJSON([
        {id: 1, value: 100},
        {id: 2, value: 200},
      ]);

      const connector = await store.getState().db.getConnector();
      await connector.loadArrow(arrowTable, 'arrow_table');

      const table = await connector.query(
        'SELECT * FROM arrow_table ORDER BY id',
      );
      expect(table.numRows).toBe(2);
    });
  });

  describe('dropTable', () => {
    it('should drop an existing table', async () => {
      // First create a table
      await store
        .getState()
        .db.createTableFromQuery('to_drop', 'SELECT 1 as id');

      // Verify it exists
      const connector = await store.getState().db.getConnector();
      let exists = true;
      try {
        await connector.query('SELECT * FROM to_drop');
      } catch {
        exists = false;
      }
      expect(exists).toBe(true);

      // Drop it
      await store.getState().db.dropTable('to_drop');

      // Verify it's gone
      await expect(connector.query('SELECT * FROM to_drop')).rejects.toThrow();
    });

    it('should reject dropping a view', async () => {
      await store
        .getState()
        .db.createTableFromQuery('view_via_drop_table', 'SELECT 1 as id', {
          view: true,
        });

      await expect(
        store.getState().db.dropTable('view_via_drop_table'),
      ).rejects.toThrow('Use dropRelation() to remove views.');
    });

    it('does not drop a local table for an explicit database-qualified miss', async () => {
      await store
        .getState()
        .db.createTableFromQuery('drop_database_miss', 'SELECT 1 as id');
      const connector = await store.getState().db.getConnector();

      await store
        .getState()
        .db.dropTable('"remote"."main"."drop_database_miss"')
        .catch(() => undefined);

      await expect(
        connector.query('SELECT * FROM drop_database_miss'),
      ).resolves.toBeTruthy();
    });
  });

  describe('dropRelation', () => {
    it('should drop an existing view', async () => {
      await store
        .getState()
        .db.createTableFromQuery('view_to_drop', 'SELECT 1 as id', {
          view: true,
        });

      const connector = await store.getState().db.getConnector();
      await expect(
        connector.query('SELECT * FROM view_to_drop'),
      ).resolves.toBeTruthy();

      await store.getState().db.dropRelation('view_to_drop');

      await expect(
        connector.query('SELECT * FROM view_to_drop'),
      ).rejects.toThrow();
    });
  });

  describe('loadTableSchemas', () => {
    it('should load table schemas using queryJson', async () => {
      // Create some tables
      await store
        .getState()
        .db.createTableFromQuery('schema_test1', 'SELECT 1 as id, 2 as value');

      // Use queryJson directly since loadTableSchemas uses complex query
      const connector = await store.getState().db.getConnector();
      const result = await connector.queryJson<{table_name: string}>(
        "SELECT table_name FROM information_schema.tables WHERE table_name = 'schema_test1'",
      );
      const rows = Array.from(result);

      expect(rows.length).toBe(1);
      expect(rows[0]?.table_name).toBe('schema_test1');
    });
  });

  describe('loadSchemaCatalog', () => {
    it('should preserve empty schemas and empty attached database main schemas', async () => {
      const connector = await store.getState().db.getConnector();

      await connector.query('CREATE SCHEMA empty_schema');
      await connector.query("ATTACH ':memory:' AS attached_empty");
      await connector.query('CREATE TABLE main.visible_table (id INT)');

      const catalog = await loadSchemaCatalog(connector, {
        filterFunction: defaultLoadSchemaCatalogFilter,
      });

      expect(
        catalog.find(
          (entry) =>
            entry.database === 'memory' && entry.schema === 'empty_schema',
        ),
      ).toEqual({database: 'memory', schema: 'empty_schema', tables: []});

      expect(
        catalog.find(
          (entry) =>
            entry.database === 'attached_empty' && entry.schema === 'main',
        ),
      ).toEqual({database: 'attached_empty', schema: 'main', tables: []});

      expect(
        catalog
          .find(
            (entry) => entry.database === 'memory' && entry.schema === 'main',
          )
          ?.tables.map((table) => table.tableName),
      ).toContain('visible_table');
    });

    it('should hide the temp database catalog by default', async () => {
      const connector = await store.getState().db.getConnector();

      await connector.query('CREATE TEMP TABLE temp_table (id INT)');

      const catalog = await loadSchemaCatalog(connector, {
        filterFunction: defaultLoadSchemaCatalogFilter,
      });

      expect(catalog.some((entry) => entry.database === 'temp')).toBe(false);
    });

    it('should keep schemas when a table catalog filter removes their tables', async () => {
      const connector = await store.getState().db.getConnector();

      await connector.query('CREATE SCHEMA filtered_schema');
      await connector.query(
        'CREATE TABLE filtered_schema.hidden_table (id INT)',
      );

      const catalog = await loadSchemaCatalog(connector, {
        filterFunction: (entry) =>
          entry.type === 'table'
            ? entry.table.table !== 'hidden_table'
            : defaultLoadSchemaCatalogFilter(entry),
      });

      expect(
        catalog.find(
          (entry) =>
            entry.database === 'memory' && entry.schema === 'filtered_schema',
        ),
      ).toEqual({database: 'memory', schema: 'filtered_schema', tables: []});
    });
  });

  describe('refreshTableSchemas', () => {
    it('hides app schemas from db.tables and the catalog by default', async () => {
      const connector = await store.getState().db.getConnector();
      await connector.query(`
        CREATE TABLE sales AS SELECT 1 AS id;
        CREATE SCHEMA __sqlrooms_app_myapp;
        CREATE TABLE __sqlrooms_app_myapp.cache AS SELECT 1 AS id;
      `);
      const tables = await store.getState().db.refreshTableSchemas();

      expect(tables.map((table) => table.table.table)).toEqual(['sales']);
      const tree = JSON.stringify(store.getState().db.schemaTrees);
      expect(tree).not.toContain('__sqlrooms_app_myapp');
      expect(tree).toContain('sales');
      // Hidden tables stay queryable.
      const result = await connector.query(
        'SELECT * FROM __sqlrooms_app_myapp.cache',
      );
      expect(result.numRows).toBe(1);
    });

    it.each(['database', 'schema', 'table'])(
      'keeps selectable tables when the catalog hides their %s',
      async (hiddenType) => {
        const filtered = createTestStore({
          loadTableSchemasFilter: (name) => name.table === 'selectable_rows',
          loadSchemaCatalogFilter: (entry) => entry.type !== hiddenType,
        });
        try {
          await filtered.getState().db.initialize();
          const connector = await filtered.getState().db.getConnector();
          await connector.query('CREATE TABLE selectable_rows (value INT)');
          const tables = await filtered.getState().db.refreshTableSchemas();
          expect(tables.map((table) => table.table.table)).toEqual([
            'selectable_rows',
          ]);
          expect(
            (await filtered.getState().db.loadTableSchemas()).map((table) =>
              getTableIdentity(table.table),
            ),
          ).toEqual(tables.map((table) => getTableIdentity(table.table)));
          expect(
            filtered.getState().db.findTable('selectable_rows'),
          ).toBeDefined();
          expect(
            JSON.stringify(filtered.getState().db.schemaTrees),
          ).not.toContain('selectable_rows');
        } finally {
          await filtered.getState().db.destroy();
        }
      },
    );

    it('disables catalog filtering with null while keeping the table filter', async () => {
      const filtered = createTestStore({
        loadTableSchemasFilter: () => false,
        loadSchemaCatalogFilter: null,
      });
      try {
        await filtered.getState().db.initialize();
        const connector = await filtered.getState().db.getConnector();
        await connector.query('CREATE TABLE catalog_only (value INT)');
        expect(await filtered.getState().db.refreshTableSchemas()).toEqual([]);
        expect(JSON.stringify(filtered.getState().db.schemaTrees)).toContain(
          'catalog_only',
        );
      } finally {
        await filtered.getState().db.destroy();
      }
    });

    it('filters selectable tables using metadata while retaining an independent catalog', async () => {
      const filtered = createTestStore({
        loadTableSchemasFilter: (name, metadata) =>
          metadata?.isView === false && name.database === name.defaultDatabase,
        loadSchemaCatalogFilter: () => true,
      });
      try {
        await filtered.getState().db.initialize();
        const connector = await filtered.getState().db.getConnector();
        await connector.query(
          'CREATE TABLE physical_rows AS SELECT 1 AS value',
        );
        await connector.query(
          'CREATE VIEW inspected_view AS SELECT * FROM physical_rows',
        );
        await connector.query("ATTACH ':memory:' AS external_catalog");
        await connector.query(
          'CREATE TABLE external_catalog.main.attached_rows (value INT)',
        );
        const tables = await filtered.getState().db.refreshTableSchemas();
        expect(tables.map((table) => table.table.table)).toContain(
          'physical_rows',
        );
        expect(tables.map((table) => table.table.table)).not.toContain(
          'inspected_view',
        );
        expect(tables.map((table) => table.table.table)).not.toContain(
          'attached_rows',
        );
        expect(JSON.stringify(filtered.getState().db.schemaTrees)).toContain(
          'inspected_view',
        );
        const loaded = await filtered.getState().db.loadTableSchemas();
        expect(loaded.map((table) => table.table.table)).toContain(
          'physical_rows',
        );
        expect(loaded.map((table) => table.table.table)).not.toContain(
          'inspected_view',
        );
      } finally {
        await filtered.getState().db.destroy();
      }
    });

    describe('default hiding', () => {
      /** Creates an ordinary, an app-internal and a SQLRooms-internal table. */
      async function refreshWithTables(
        options: Omit<CreateDuckDbSliceProps, 'connector'> = {},
      ) {
        const filtered = createTestStore(options);
        await filtered.getState().db.initialize();
        const connector = await filtered.getState().db.getConnector();
        await connector.query(`
          CREATE TABLE visible AS SELECT 1 AS id;
          CREATE TABLE staging_replacement AS SELECT 1 AS id;
          CREATE TABLE __sqlrooms_internal AS SELECT 1 AS id;
          CREATE SCHEMA scratch;
          CREATE TABLE scratch.notes AS SELECT 1 AS id;
        `);
        await filtered.getState().db.refreshTableSchemas();
        const {tables, schemaTrees} = filtered.getState().db;
        return {
          store: filtered,
          tableNames: tables.map((t) => t.table.table).sort(),
          tree: JSON.stringify(schemaTrees),
        };
      }

      it('hides __sqlrooms* names without custom filters', async () => {
        const {store: filtered, tableNames, tree} = await refreshWithTables();
        try {
          expect(tableNames).toEqual([
            'notes',
            'staging_replacement',
            'visible',
          ]);
          expect(tree).toContain('staging_replacement');
          expect(tree).toContain('"scratch"');
          expect(tree).not.toContain('__sqlrooms_internal');
        } finally {
          await filtered.getState().db.destroy();
        }
      });

      it('passes the default table filter as the third argument', async () => {
        const {
          store: filtered,
          tableNames,
          tree,
        } = await refreshWithTables({
          loadTableSchemasFilter: (table, metadata, defaultFilter) =>
            defaultFilter(table, metadata) &&
            !table.table.startsWith('staging_'),
        });
        try {
          expect(tableNames).toEqual(['notes', 'visible']);
          // Without a catalog filter, the table filter also applies to the tree.
          expect(tree).not.toContain('staging_replacement');
          expect(tree).not.toContain('__sqlrooms_internal');
          // Hidden tables stay queryable.
          const connector = await filtered.getState().db.getConnector();
          const result = await connector.query(
            'SELECT * FROM staging_replacement',
          );
          expect(result.numRows).toBe(1);
        } finally {
          await filtered.getState().db.destroy();
        }
      });

      it('passes the default catalog filter as the third argument', async () => {
        const {
          store: filtered,
          tableNames,
          tree,
        } = await refreshWithTables({
          loadSchemaCatalogFilter: (entry, metadata, defaultFilter) =>
            defaultFilter(entry, metadata) &&
            !(entry.type === 'schema' && entry.schema === 'scratch'),
        });
        try {
          // The catalog filter does not change selectable tables.
          expect(tableNames).toEqual([
            'notes',
            'staging_replacement',
            'visible',
          ]);
          expect(tree).not.toContain('"scratch"');
          expect(tree).not.toContain('__sqlrooms_internal');
          expect(tree).toContain('staging_replacement');
        } finally {
          await filtered.getState().db.destroy();
        }
      });

      it('keeps tables hidden by the table filter when both filters are set', async () => {
        const {
          store: filtered,
          tableNames,
          tree,
        } = await refreshWithTables({
          loadTableSchemasFilter: (table, metadata, defaultFilter) =>
            defaultFilter(table, metadata) &&
            !table.table.startsWith('staging_'),
          loadSchemaCatalogFilter: (entry, metadata, defaultFilter) =>
            defaultFilter(entry, metadata) &&
            !(entry.type === 'schema' && entry.schema === 'scratch'),
        });
        try {
          expect(tableNames).toEqual(['notes', 'visible']);
          // The catalog default applies the app's table filter, not only the
          // built-in one, so staging_* stays out of the tree.
          expect(tree).not.toContain('staging_replacement');
          expect(tree).not.toContain('"scratch"');
          expect(tree).not.toContain('__sqlrooms_internal');
          expect(tree).toContain('visible');
        } finally {
          await filtered.getState().db.destroy();
        }
      });

      it('replaces the default when a filter ignores the third argument', async () => {
        const {store: filtered, tableNames} = await refreshWithTables({
          loadTableSchemasFilter: (table) =>
            !table.table.startsWith('staging_'),
        });
        try {
          expect(tableNames).toEqual([
            '__sqlrooms_internal',
            'notes',
            'visible',
          ]);
        } finally {
          await filtered.getState().db.destroy();
        }
      });
    });

    it('should issue a single catalog metadata query per refresh', async () => {
      const connector = createNodeDuckDbConnector({dbPath: ':memory:'});
      const querySql: string[] = [];
      const countedConnector: DuckDbConnector = {
        ...connector,
        query(sql, options) {
          querySql.push(sql);
          return connector.query(sql, options);
        },
      };
      const countedStore = createStore<TestStoreState>()((...args) => ({
        ...createBaseRoomSlice()(...args),
        ...createDuckDbSlice({connector: countedConnector})(...args),
      }));

      try {
        await countedStore.getState().db.initialize();
        await countedStore.getState().db.refreshTableSchemas();
        querySql.length = 0;

        await countedStore.getState().db.refreshTableSchemas();

        expect(querySql).toHaveLength(2);
        expect(querySql[0]).toContain('current_schema()');
        expect(querySql[1]).toContain('FROM duckdb_schemas()');
      } finally {
        await countedStore.getState().db.destroy();
      }
    });
  });

  describe('loadTableRowCount', () => {
    it('should return the row count of a table', async () => {
      await store
        .getState()
        .db.createTableFromQuery(
          'count_test',
          'SELECT * FROM (VALUES (1), (2), (3), (4), (5)) AS t(num)',
        );

      const count = await store.getState().db.loadTableRowCount('count_test');
      expect(count).toBe(5);
    });
  });

  describe('executeSql', () => {
    it('should execute a query using connector directly', async () => {
      await store
        .getState()
        .db.createTableFromQuery('exec_test', 'SELECT 42 as answer');

      // Use connector.query directly for simpler testing
      const connector = await store.getState().db.getConnector();
      const result = await connector.query('SELECT * FROM exec_test');

      expect(result.numRows).toBe(1);
    });

    it('re-runs an in-flight query when the version changes', async () => {
      const sql = 'SELECT val FROM metrics';
      const connector = createNodeDuckDbConnector({dbPath: ':memory:'});
      let runs = 0;
      let markFirstRunRead = () => {};
      const firstRunRead = new Promise<void>((resolve) => {
        markFirstRunRead = resolve;
      });
      let finishFirstRun = () => {};
      const firstRunGate = new Promise<void>((resolve) => {
        finishFirstRun = resolve;
      });
      // The first run reads its rows before the UPDATE but settles after it,
      // like a slow SELECT on its own Wasm connection.
      const query: DuckDbConnector['query'] = (queryStr, options) => {
        const handle = connector.query(queryStr, options);
        if (queryStr !== sql || ++runs > 1) return handle;
        const result = handle.result.then(async (table) => {
          markFirstRunRead();
          await firstRunGate;
          return table;
        });
        return Object.assign(result, {
          result,
          signal: handle.signal,
          cancel: handle.cancel,
        });
      };
      const slowStore = createStore<TestStoreState>()((...args) => ({
        ...createBaseRoomSlice()(...args),
        ...createDuckDbSlice({connector: {...connector, query}})(...args),
      }));
      const {db} = slowStore.getState();

      try {
        await db.connector.initialize();
        await connector.query('CREATE TABLE metrics AS SELECT 10 AS val');

        const first = db.executeSql(sql, 1);
        await firstRunRead;
        await connector.query('UPDATE metrics SET val = 42');
        const second = db.executeSql(sql, 2);
        const sameVersion = db.executeSql(sql, 2);
        // Let both calls look up the cache while the first run is in flight
        await new Promise((resolve) => setTimeout(resolve));
        finishFirstRun();

        const tables = await Promise.all([first, second, sameVersion]);
        expect(tables.map((t) => t?.getChild('val')?.get(0))).toEqual([
          10, 42, 42,
        ]);
        expect(runs).toBe(2);
      } finally {
        finishFirstRun();
        await db.destroy();
      }
    });
  });

  describe('sqlSelectToJson', () => {
    it('should return error for invalid SQL', async () => {
      const result = await store
        .getState()
        .db.sqlSelectToJson('INVALID SQL STATEMENT');

      // Invalid SQL should have error set (could be false or error message)
      expect(result.error !== undefined).toBe(true);
    });
  });

  describe('setTableRowCount', () => {
    it('should set table row count in state', async () => {
      // setTableRowCount stores with qualified name format
      store.getState().db.setTableRowCount({table: 'my_table'}, 100);

      // Check the actual keys to understand the format
      const rowCounts = store.getState().db.tableRowCounts;
      const keys = Object.keys(rowCounts);

      // There should be one entry with our row count
      expect(keys.length).toBe(1);
      expect(rowCounts[keys[0] as string]).toBe(100);
    });
  });

  describe('loadTableSchemas filter bypass', () => {
    it('should filter out internal tables by default', async () => {
      // Create an internal table
      await store
        .getState()
        .db.createTableFromQuery(
          '__sqlrooms_internal',
          'SELECT 1 as id, 2 as value',
        );

      // Create a normal table
      await store
        .getState()
        .db.createTableFromQuery('normal_table', 'SELECT 1 as id, 2 as value');

      // Load all tables without bypass - should not include internal table
      const tables = await store.getState().db.loadTableSchemas();

      // Should not include the internal table
      expect(tables.find((t) => t.table.table === '__sqlrooms_internal')).toBe(
        undefined,
      );

      // Should include the normal table
      expect(
        tables.find((t) => t.table.table === 'normal_table'),
      ).toBeDefined();
    });

    it('should allow addTable with internal table names', async () => {
      const data = [
        {id: 1, name: 'Alice'},
        {id: 2, name: 'Bob'},
      ];

      // This should not throw "Failed to add table"
      const table = await store
        .getState()
        .db.addTable('__sqlrooms_users', data);

      expect(table).toBeDefined();
      expect(table.table.table).toBe('__sqlrooms_users');

      // Verify it exists in the database
      const connector = await store.getState().db.getConnector();
      const result = await connector.query(
        'SELECT * FROM __sqlrooms_users ORDER BY id',
      );
      expect(result.numRows).toBe(2);
    });

    it('should allow checkTableExists with internal table names', async () => {
      // Create an internal table
      await store
        .getState()
        .db.createTableFromQuery(
          '__sqlrooms_check',
          'SELECT 1 as id, 2 as value',
        );

      // checkTableExists should find it
      const exists = await store
        .getState()
        .db.checkTableExists('__sqlrooms_check');

      expect(exists).toBe(true);
    });

    it('should allow dropTable with internal table names', async () => {
      // Create an internal table
      await store
        .getState()
        .db.createTableFromQuery(
          '__sqlrooms_drop_test',
          'SELECT 1 as id, 2 as value',
        );

      // Verify it exists
      const connector = await store.getState().db.getConnector();
      const beforeDrop = await connector.query(
        'SELECT * FROM __sqlrooms_drop_test',
      );
      expect(beforeDrop.numRows).toBe(1);

      // Drop it - should not throw
      await store.getState().db.dropTable('__sqlrooms_drop_test');

      // Verify it's gone
      await expect(
        connector.query('SELECT * FROM __sqlrooms_drop_test'),
      ).rejects.toThrow();
    });

    it('should allow dropRelation with internal view names', async () => {
      // Create an internal view
      await store
        .getState()
        .db.createTableFromQuery('__sqlrooms_view', 'SELECT 1 as id', {
          view: true,
        });

      // Verify it exists
      const connector = await store.getState().db.getConnector();
      const beforeDrop = await connector.query('SELECT * FROM __sqlrooms_view');
      expect(beforeDrop.numRows).toBe(1);

      // Drop it - should not throw
      await store.getState().db.dropRelation('__sqlrooms_view');

      // Verify it's gone
      await expect(
        connector.query('SELECT * FROM __sqlrooms_view'),
      ).rejects.toThrow();
    });

    it('should filter internal schemas by default', async () => {
      const connector = await store.getState().db.getConnector();

      // Create an internal schema and table
      await connector.query('CREATE SCHEMA __sqlrooms_schema');
      await connector.query(
        'CREATE TABLE __sqlrooms_schema.test_table (id INT)',
      );

      // Create a normal schema and table
      await connector.query('CREATE SCHEMA normal_schema');
      await connector.query('CREATE TABLE normal_schema.test_table (id INT)');

      // Load all tables without bypass
      const tables = await store.getState().db.loadTableSchemas();

      // Should not include tables from internal schema
      expect(
        tables.find(
          (t) =>
            t.table.schema === '__sqlrooms_schema' &&
            t.table.table === 'test_table',
        ),
      ).toBe(undefined);

      // Should include tables from normal schema
      expect(
        tables.find(
          (t) =>
            t.table.schema === 'normal_schema' &&
            t.table.table === 'test_table',
        ),
      ).toBeDefined();
    });

    it('should allow exact lookup of tables in internal schemas', async () => {
      const connector = await store.getState().db.getConnector();

      // Create an internal schema and table
      await connector.query('CREATE SCHEMA __sqlrooms_test_schema');
      await connector.query(
        'CREATE TABLE __sqlrooms_test_schema.my_table (id INT)',
      );

      // checkTableExists should find it with qualified name
      const exists = await store.getState().db.checkTableExists({
        schema: '__sqlrooms_test_schema',
        table: 'my_table',
      });

      expect(exists).toBe(true);
    });
  });

  describe('dataVersion', () => {
    it('starts at 0 and increments on refreshTableSchemas even when schemas are unchanged', async () => {
      const freshStore = createStore<BaseRoomStoreState & DuckDbSliceState>()(
        (set, get, api) => ({
          ...createBaseRoomSlice()(set, get, api),
          ...createDuckDbSlice({
            connector: createNodeDuckDbConnector(),
          })(set, get, api),
        }),
      );

      try {
        expect(freshStore.getState().db.dataVersion).toBe(0);

        const connector = await freshStore.getState().db.getConnector();
        await connector.query(
          'CREATE TABLE metrics AS SELECT 1::INT AS id, 10.0::DOUBLE AS val',
        );
        await freshStore.getState().db.refreshTableSchemas();

        const versionAfterCreate = freshStore.getState().db.dataVersion;
        const tablesAfterCreate = freshStore.getState().db.tables;
        const treesAfterCreate = freshStore.getState().db.schemaTrees;
        expect(versionAfterCreate).toBe(1);

        // Mutate values while keeping identical schema and row count
        await connector.query('UPDATE metrics SET val = 42.0');
        await freshStore.getState().db.refreshTableSchemas();

        expect(freshStore.getState().db.dataVersion).toBe(
          versionAfterCreate + 1,
        );
        // References stay stable when schemas and metadata did not change
        expect(freshStore.getState().db.tables).toBe(tablesAfterCreate);
        expect(freshStore.getState().db.schemaTrees).toBe(treesAfterCreate);
      } finally {
        await freshStore.getState().db.destroy();
      }
    });

    it('does not increment when a refresh fails, and recovers on the next one', async () => {
      const captured: unknown[] = [];
      const connector = createNodeDuckDbConnector({dbPath: ':memory:'});
      let shouldFail = true;
      const query: DuckDbConnector['query'] = (queryStr, options) => {
        if (shouldFail) {
          shouldFail = false;
          throw new Error('boom');
        }
        return connector.query(queryStr, options);
      };
      const failOnceStore = createStore<TestStoreState>()((...args) => ({
        ...createBaseRoomSlice({
          captureException: (err) => captured.push(err),
        })(...args),
        ...createDuckDbSlice({connector: {...connector, query}})(...args),
      }));

      try {
        await failOnceStore.getState().db.refreshTableSchemas();
        expect(captured).toHaveLength(1);
        expect(failOnceStore.getState().db.dataVersion).toBe(0);

        await failOnceStore.getState().db.refreshTableSchemas();
        expect(captured).toHaveLength(1);
        expect(failOnceStore.getState().db.dataVersion).toBe(1);
      } finally {
        await failOnceStore.getState().db.destroy();
      }
    });

    /** A store whose connector runs `query` in place of the real one. */
    function createRefreshTestStore(
      wrapQuery: (connector: DuckDbConnector) => DuckDbConnector['query'],
    ) {
      const captured: unknown[] = [];
      const connector = createNodeDuckDbConnector({dbPath: ':memory:'});
      const refreshStore = createStore<TestStoreState>()((...args) => ({
        ...createBaseRoomSlice({
          captureException: (err) => captured.push(err),
        })(...args),
        ...createDuckDbSlice({
          connector: {...connector, query: wrapQuery(connector)},
        })(...args),
      }));
      return {captured, connector, refreshStore};
    }

    // Every refresh pass starts with this query.
    const isRefreshPassStart = (queryStr: string) =>
      queryStr.includes('current_schema()');
    const tableNames = (tables: DataTable[]) =>
      tables.map((t) => t.table.table);

    // One letter per refresh pass: S loads the catalog, F fails. Call k is
    // made while pass k - 1 is in flight, so it has to wait for pass k.
    const passOutcomes = [1, 2, 3].flatMap((length) =>
      Array.from({length: 2 ** length}, (_, bits) =>
        Array.from({length}, (_, i) => ((bits >> i) & 1 ? 'F' : 'S')).join(''),
      ),
    );

    it.each(passOutcomes)(
      'gives each overlapping call the result of its own pass (%s)',
      async (outcomes) => {
        let passes = 0;
        const calls: Promise<DataTable[]>[] = [];
        const {captured, connector, refreshStore} = createRefreshTestStore(
          (real) => (queryStr, options) => {
            if (calls.length > 0 && isRefreshPassStart(queryStr)) {
              passes += 1;
              if (passes < outcomes.length) {
                calls.push(refreshStore.getState().db.refreshTableSchemas());
              }
              if (outcomes[passes - 1] === 'F') throw new Error('boom');
            }
            return real.query(queryStr, options);
          },
        );

        try {
          const {db} = refreshStore.getState();
          await db.getConnector();
          await connector.query('CREATE TABLE overlap AS SELECT 1::INT AS id');

          calls.push(db.refreshTableSchemas());
          const results: DataTable[][] = [];
          for (let i = 0; i < outcomes.length; i++) {
            results.push(await calls[i]!);
          }

          const loaded = [...outcomes].filter((o) => o === 'S').length;
          expect(passes).toBe(outcomes.length);
          expect(results.map(tableNames)).toEqual(
            [...outcomes].map((o) => (o === 'S' ? ['overlap'] : [])),
          );
          expect(captured).toHaveLength(outcomes.length - loaded);
          expect(refreshStore.getState().db.dataVersion).toBe(loaded);
          expect(tableNames(refreshStore.getState().db.tables)).toEqual(
            loaded > 0 ? ['overlap'] : [],
          );
          expect(refreshStore.getState().db.isRefreshingTableSchemas).toBe(
            false,
          );
        } finally {
          await refreshStore.getState().db.destroy();
        }
      },
    );

    it('shares one pass between the calls made during the same refresh', async () => {
      let passes = 0;
      const {connector, refreshStore} = createRefreshTestStore(
        (real) => (queryStr, options) => {
          if (isRefreshPassStart(queryStr)) passes += 1;
          return real.query(queryStr, options);
        },
      );

      const refreshing: boolean[] = [];
      const unsubscribe = refreshStore.subscribe((state, previous) => {
        if (
          state.db.isRefreshingTableSchemas !==
          previous.db.isRefreshingTableSchemas
        ) {
          refreshing.push(state.db.isRefreshingTableSchemas);
        }
      });

      try {
        const {db} = refreshStore.getState();
        await db.getConnector();
        await connector.query('CREATE TABLE overlap AS SELECT 1::INT AS id');

        const results = await Promise.all([
          db.refreshTableSchemas(),
          db.refreshTableSchemas(),
          db.refreshTableSchemas(),
        ]);

        expect(passes).toBe(2);
        // Stays on between the pass in flight and the queued one
        expect(refreshing).toEqual([true, false]);
        expect(results.map(tableNames)).toEqual([
          ['overlap'],
          ['overlap'],
          ['overlap'],
        ]);
        expect(refreshStore.getState().db.dataVersion).toBe(2);
      } finally {
        unsubscribe();
        await refreshStore.getState().db.destroy();
      }
    });

    it('runs a refresh requested from a store listener', async () => {
      let passes = 0;
      const {refreshStore} = createRefreshTestStore(
        (real) => (queryStr, options) => {
          if (isRefreshPassStart(queryStr)) passes += 1;
          return real.query(queryStr, options);
        },
      );
      const {db} = refreshStore.getState();
      let requested: Promise<DataTable[]> | undefined;
      // The first refresh is still settling when the listener runs.
      const unsubscribe = refreshStore.subscribe((state, previous) => {
        if (!requested && state.db.dataVersion !== previous.db.dataVersion) {
          requested = db.refreshTableSchemas();
        }
      });

      try {
        await db.refreshTableSchemas();
        await requested;

        expect(passes).toBe(2);
        expect(refreshStore.getState().db.dataVersion).toBe(2);
      } finally {
        unsubscribe();
        await db.destroy();
      }
    });

    it('queues behind the pass in flight for a listener that sees it start', async () => {
      // dataVersion at the start of each pass: 1 means the pass before it
      // had already committed, so the two did not run at the same time.
      const versionAtPassStart: number[] = [];
      const {refreshStore} = createRefreshTestStore(
        (real) => (queryStr, options) => {
          if (isRefreshPassStart(queryStr)) {
            versionAtPassStart.push(refreshStore.getState().db.dataVersion);
          }
          return real.query(queryStr, options);
        },
      );
      const {db} = refreshStore.getState();
      let requested: Promise<DataTable[]> | undefined;
      const unsubscribe = refreshStore.subscribe((state) => {
        if (!requested && state.db.isRefreshingTableSchemas) {
          requested = db.refreshTableSchemas();
        }
      });

      try {
        await db.refreshTableSchemas();
        await requested;

        expect(versionAtPassStart).toEqual([0, 1]);
        expect(refreshStore.getState().db.isRefreshingTableSchemas).toBe(false);
      } finally {
        unsubscribe();
        await db.destroy();
      }
    });

    it('lists a table added while a refresh is in flight and keeps it', async () => {
      let holdCatalog = false;
      let markCatalogRead = () => {};
      const catalogRead = new Promise<void>((resolve) => {
        markCatalogRead = resolve;
      });
      let releaseCatalog = () => {};
      const catalogGate = new Promise<void>((resolve) => {
        releaseCatalog = resolve;
      });
      // The first pass reads the catalog before `added` exists and only gets
      // the result after addTable() has asked for its own refresh.
      const {refreshStore} = createRefreshTestStore(
        (real) => (queryStr, options) => {
          const handle = real.query(queryStr, options);
          if (!holdCatalog || isRefreshPassStart(queryStr)) return handle;
          const result = handle.result.then(async (table) => {
            markCatalogRead();
            await catalogGate;
            return table;
          });
          return Object.assign(result, {
            result,
            signal: handle.signal,
            cancel: handle.cancel,
          });
        },
      );
      const {db} = refreshStore.getState();
      const hasAdded = () =>
        tableNames(refreshStore.getState().db.tables).includes('added');
      const visibility: boolean[] = [];
      const unsubscribe = refreshStore.subscribe(() => {
        if (visibility.at(-1) !== hasAdded()) visibility.push(hasAdded());
      });

      try {
        await db.getConnector();
        holdCatalog = true;
        const refresh = db.refreshTableSchemas();
        await catalogRead;
        holdCatalog = false;

        let markRefreshRequested = () => {};
        const refreshRequested = new Promise<void>((resolve) => {
          markRefreshRequested = resolve;
        });
        refreshStore.setState((state) => ({
          db: {
            ...state.db,
            refreshTableSchemas: () => {
              markRefreshRequested();
              return db.refreshTableSchemas();
            },
          },
        }));
        let addTableSettled = false;
        const added = db.addTable('added', [{id: 1}]).finally(() => {
          addTableSettled = true;
        });
        await refreshRequested;
        releaseCatalog();
        // The pass in flight read the catalog too early to list the table,
        expect(tableNames(await refresh)).toEqual([]);
        // so addTable() is still waiting for the pass it asked for.
        expect(addTableSettled).toBe(false);
        const table = await added;

        expect(table).toBe(db.findTable('added'));
        // Listed once, and never taken out again by the earlier pass
        expect(visibility).toEqual([false, true]);
      } finally {
        unsubscribe();
        releaseCatalog();
        await db.destroy();
      }
    });

    it('resolves addTable() when the refresh fails, without listing the table', async () => {
      let failRefresh = false;
      const {captured, refreshStore} = createRefreshTestStore(
        (real) => (queryStr, options) => {
          if (failRefresh && isRefreshPassStart(queryStr)) {
            throw new Error('boom');
          }
          return real.query(queryStr, options);
        },
      );
      const {db} = refreshStore.getState();

      try {
        await db.refreshTableSchemas();
        failRefresh = true;
        const table = await db.addTable('added', [{id: 1}]);

        expect(table.table.table).toBe('added');
        expect(captured).toHaveLength(1);
        expect(db.findTable('added')).toBeUndefined();

        failRefresh = false;
        await db.refreshTableSchemas();
        expect(db.findTable('added')?.columns).toEqual(table.columns);
      } finally {
        await db.destroy();
      }
    });

    it('runs the refresh when a listener throws as it starts', async () => {
      const {captured, connector, refreshStore} = createRefreshTestStore(
        (real) => real.query,
      );
      const {db} = refreshStore.getState();
      const unsubscribe = refreshStore.subscribe((state, previous) => {
        if (
          state.db.isRefreshingTableSchemas &&
          !previous.db.isRefreshingTableSchemas
        ) {
          throw new Error('listener');
        }
      });

      try {
        await db.getConnector();
        await connector.query('CREATE TABLE overlap AS SELECT 1::INT AS id');

        expect(tableNames(await db.refreshTableSchemas())).toEqual(['overlap']);
        expect(captured).toEqual([new Error('listener')]);
        expect(refreshStore.getState().db.isRefreshingTableSchemas).toBe(false);
      } finally {
        unsubscribe();
        await db.destroy();
      }
    });

    it('reports a refresh as running as soon as it is requested', async () => {
      const {refreshStore} = createRefreshTestStore((real) => real.query);
      const {db} = refreshStore.getState();

      try {
        const refresh = db.refreshTableSchemas();
        expect(refreshStore.getState().db.isRefreshingTableSchemas).toBe(true);
        await refresh;
        expect(refreshStore.getState().db.isRefreshingTableSchemas).toBe(false);
      } finally {
        await db.destroy();
      }
    });
  });
});
