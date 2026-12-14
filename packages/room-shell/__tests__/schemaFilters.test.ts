/**
 * room-shell creates the DuckDB slice itself, so app filters must reach it
 * through `createDbProps.duckDb`. Filter behavior is tested in
 * `@sqlrooms/duckdb`; this only checks the forwarding, with `createDbSlice`
 * wrapped so no DuckDB runs.
 */
import {describe, expect, it, jest} from '@jest/globals';
import type {DuckDbConnector} from '@sqlrooms/duckdb';

const actualDb = await import('@sqlrooms/db');
const createDbSlice = jest.fn(actualDb.createDbSlice);
jest.unstable_mockModule('@sqlrooms/db', () => ({...actualDb, createDbSlice}));

const {createStore} = await import('zustand');
const {createRoomShellSlice} = await import('../src/RoomShellSlice');

type CreateRoomShellSliceProps = Parameters<typeof createRoomShellSlice>[0];

function createRoomShellStore(props: Partial<CreateRoomShellSliceProps>) {
  createDbSlice.mockClear();
  createStore()((...args) =>
    createRoomShellSlice({
      config: {title: 'Test', dataSources: []},
      ...props,
    })(...(args as Parameters<ReturnType<typeof createRoomShellSlice>>)),
  );
  return createDbSlice.mock.calls[0]?.[0];
}

const loadTableSchemasFilter = () => true;
const loadSchemaCatalogFilter = () => true;

describe('createRoomShellSlice schema filters', () => {
  it('forwards createDbProps.duckDb filters to the DuckDB slice', () => {
    const props = createRoomShellStore({
      createDbProps: {
        duckDb: {loadTableSchemasFilter, loadSchemaCatalogFilter},
      },
    });
    expect(props?.duckDb).toEqual({
      loadTableSchemasFilter,
      loadSchemaCatalogFilter,
    });
  });

  it('keeps the filters when a connector is also passed', () => {
    const connector = {} as DuckDbConnector;
    const props = createRoomShellStore({
      connector,
      createDbProps: {
        duckDb: {loadTableSchemasFilter, loadSchemaCatalogFilter},
      },
    });
    expect(props?.duckDb).toEqual({
      connector,
      loadTableSchemasFilter,
      loadSchemaCatalogFilter,
    });
  });

  it('passes no filters by default, so the DuckDB slice defaults apply', () => {
    const props = createRoomShellStore({connector: {} as DuckDbConnector});
    expect(props?.duckDb).toEqual({connector: expect.anything()});
  });
});
