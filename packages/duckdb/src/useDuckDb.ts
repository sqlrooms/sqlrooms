import {DuckDbConnector} from '@sqlrooms/duckdb-core';
import {useStoreWithDuckDb} from './useStoreWithDuckDb';

export function useDuckDb(): DuckDbConnector {
  const connector = useStoreWithDuckDb((state) => state.db.connector);
  return connector;
}
