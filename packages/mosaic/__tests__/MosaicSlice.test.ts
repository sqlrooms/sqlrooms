import {
  defaultLoadSchemaCatalogFilter,
  defaultLoadTableSchemasFilter,
  type DuckDbConnector,
  type DuckDbSliceState,
} from '@sqlrooms/duckdb';
import {
  createBaseRoomSlice,
  type BaseRoomStoreState,
} from '@sqlrooms/room-store';
import {
  Coordinator,
  coordinator as defaultCoordinator,
} from '@uwdata/mosaic-core';
import {createStore} from 'zustand';
import {
  createMosaicSlice,
  DEFAULT_MOSAIC_PREAGG_SCHEMA,
  type MosaicPreAggregateOptions,
  type MosaicSliceState,
} from '../src/MosaicSlice';

function createTestStore(
  coordinator: Coordinator,
  preagg?: MosaicPreAggregateOptions,
) {
  return createStore<BaseRoomStoreState & MosaicSliceState>()((...args) => ({
    ...createBaseRoomSlice()(...args),
    ...createMosaicSlice({
      coordinator,
      preagg,
    })(...args),
  }));
}

function createStubDuckDbConnector(): DuckDbConnector {
  return {
    type: 'stub',
    initialize: async () => {},
    destroy: async () => {},
    execute: () => {
      throw new Error('Not implemented');
    },
    query: () => {
      throw new Error('Not implemented');
    },
    queryJson: () => {
      throw new Error('Not implemented');
    },
    loadFile: async () => {},
    loadArrow: async () => {},
    loadObjects: async () => {},
  } as unknown as DuckDbConnector;
}

function createDuckDbTestStore(
  preagg?: MosaicPreAggregateOptions,
  stubConnector: DuckDbConnector = createStubDuckDbConnector(),
) {
  return createStore<
    BaseRoomStoreState & DuckDbSliceState & MosaicSliceState
  >()((...args) => ({
    ...createBaseRoomSlice()(...args),
    db: {
      getConnector: async () => stubConnector,
    } as unknown as DuckDbSliceState['db'],
    ...createMosaicSlice({
      preagg,
    })(...args),
  }));
}

describe('MosaicSlice', () => {
  afterEach(() => {
    // A fresh coordinator also drops the schema record MosaicSlice keeps per
    // coordinator, so tests do not depend on each other's schema names.
    defaultCoordinator(new Coordinator());
  });

  it('initializes a supplied coordinator without a DuckDB slice', async () => {
    const coordinator = new Coordinator();
    const store = createTestStore(coordinator);

    expect(store.getState()).not.toHaveProperty('db');

    await store.getState().mosaic.initialize();

    expect(store.getState().mosaic.connection).toMatchObject({
      status: 'ready',
      coordinator,
    });
  });

  it('applies pre-aggregate options to the coordinator', async () => {
    const coordinator = new Coordinator();
    const store = createTestStore(coordinator, {
      schema: '__sqlrooms_mosaic_cache.mosaic',
      enabled: false,
    });

    await store.getState().mosaic.initialize();

    expect(coordinator.preaggregator.schema).toBe(
      '__sqlrooms_mosaic_cache.mosaic',
    );
    expect(coordinator.preaggregator.enabled).toBe(false);
    expect(store.getState().mosaic.connection).toMatchObject({
      status: 'ready',
      coordinator,
    });
  });

  it('applies a schema-only pre-aggregate config', async () => {
    const coordinator = new Coordinator();
    const store = createTestStore(coordinator, {
      schema: '__sqlrooms_mosaic_cache.mosaic',
    });

    await store.getState().mosaic.initialize();

    expect(coordinator.preaggregator.schema).toBe(
      '__sqlrooms_mosaic_cache.mosaic',
    );
    expect(coordinator.preaggregator.enabled).toBe(true);
  });

  it('applies an enabled-only pre-aggregate config', async () => {
    const coordinator = new Coordinator();
    const store = createTestStore(coordinator, {enabled: false});

    await store.getState().mosaic.initialize();

    expect(coordinator.preaggregator.schema).toBe('mosaic');
    expect(coordinator.preaggregator.enabled).toBe(false);
  });

  it('preserves pre-aggregate defaults when config is omitted', async () => {
    const coordinator = new Coordinator();
    const store = createTestStore(coordinator);

    await store.getState().mosaic.initialize();

    expect(coordinator.preaggregator.schema).toBe('mosaic');
    expect(coordinator.preaggregator.enabled).toBe(true);
  });

  it('defaults DuckDB-backed pre-aggregate schema to __sqlrooms_mosaic', async () => {
    const store = createDuckDbTestStore();

    await store.getState().mosaic.initialize();

    expect(defaultCoordinator().preaggregator.schema).toBe(
      DEFAULT_MOSAIC_PREAGG_SCHEMA,
    );
    expect(defaultCoordinator().preaggregator.enabled).toBe(true);
  });

  it('keeps __sqlrooms_mosaic when DuckDB-backed preagg only sets enabled or undefined schema', async () => {
    const store = createDuckDbTestStore({schema: undefined, enabled: false});

    await store.getState().mosaic.initialize();

    expect(defaultCoordinator().preaggregator.schema).toBe(
      DEFAULT_MOSAIC_PREAGG_SCHEMA,
    );
    expect(defaultCoordinator().preaggregator.enabled).toBe(false);
  });

  it('allows overriding the DuckDB-backed pre-aggregate schema', async () => {
    const store = createDuckDbTestStore({schema: 'custom_mosaic'});

    await store.getState().mosaic.initialize();

    expect(defaultCoordinator().preaggregator.schema).toBe('custom_mosaic');
  });

  it('preserves another room explicit cache schema on the shared coordinator', async () => {
    const sharedConnector = createStubDuckDbConnector();
    const roomA = createDuckDbTestStore(
      {schema: '__sqlrooms_mosaic_cache.mosaic'},
      sharedConnector,
    );
    const roomB = createDuckDbTestStore(undefined, sharedConnector);
    const roomC = createDuckDbTestStore({enabled: false}, sharedConnector);

    await roomA.getState().mosaic.initialize();
    await roomB.getState().mosaic.initialize();

    expect(defaultCoordinator().preaggregator.schema).toBe(
      '__sqlrooms_mosaic_cache.mosaic',
    );
    expect(defaultCoordinator().preaggregator.enabled).toBe(true);

    await roomC.getState().mosaic.initialize();

    expect(defaultCoordinator().preaggregator.schema).toBe(
      '__sqlrooms_mosaic_cache.mosaic',
    );
    expect(defaultCoordinator().preaggregator.enabled).toBe(false);
  });

  it('preserves an explicit mosaic schema for another unconfigured room on the same connector', async () => {
    const sharedConnector = createStubDuckDbConnector();
    const roomA = createDuckDbTestStore({schema: 'mosaic'}, sharedConnector);
    const roomB = createDuckDbTestStore(undefined, sharedConnector);

    await roomA.getState().mosaic.initialize();
    await roomB.getState().mosaic.initialize();

    expect(defaultCoordinator().preaggregator.schema).toBe('mosaic');
  });

  it('does not inherit an explicit schema configured for another connector', async () => {
    const roomA = createDuckDbTestStore({schema: 'cache_a.mosaic'});
    const roomB = createDuckDbTestStore();

    await roomA.getState().mosaic.initialize();
    await roomB.getState().mosaic.initialize();

    expect(defaultCoordinator().preaggregator.schema).toBe(
      DEFAULT_MOSAIC_PREAGG_SCHEMA,
    );
  });

  it('applies the default when an explicit mosaic schema belongs to another connector', async () => {
    const roomA = createDuckDbTestStore({schema: 'mosaic'});
    const roomB = createDuckDbTestStore();

    await roomA.getState().mosaic.initialize();
    await roomB.getState().mosaic.initialize();

    expect(defaultCoordinator().preaggregator.schema).toBe(
      DEFAULT_MOSAIC_PREAGG_SCHEMA,
    );
  });

  it('forgets an explicit schema once the default has replaced it', async () => {
    const roomA = createDuckDbTestStore({schema: 'cache_a.mosaic'});
    const roomB = createDuckDbTestStore();

    await roomA.getState().mosaic.initialize();
    await roomB.getState().mosaic.initialize();
    defaultCoordinator().preaggregator.schema = 'cache_a.mosaic';
    await roomB.getState().mosaic.initialize();

    expect(defaultCoordinator().preaggregator.schema).toBe('cache_a.mosaic');
  });

  it('preserves an externally configured schema on the shared coordinator', async () => {
    defaultCoordinator().preaggregator.schema = 'external_cache.mosaic';
    const store = createDuckDbTestStore();

    await store.getState().mosaic.initialize();

    expect(defaultCoordinator().preaggregator.schema).toBe(
      'external_cache.mosaic',
    );
  });

  it('hides DEFAULT_MOSAIC_PREAGG_SCHEMA under default DuckDB schema filters', () => {
    expect(
      defaultLoadTableSchemasFilter({
        database: 'memory',
        schema: DEFAULT_MOSAIC_PREAGG_SCHEMA,
        table: 'preagg_123',
      }),
    ).toBe(false);
    expect(
      defaultLoadSchemaCatalogFilter({
        type: 'schema',
        database: 'memory',
        schema: DEFAULT_MOSAIC_PREAGG_SCHEMA,
      }),
    ).toBe(false);
  });
});
