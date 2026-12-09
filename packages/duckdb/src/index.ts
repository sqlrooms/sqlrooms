/**
 * {@include ../README.md}
 * @packageDocumentation
 */

// Everything that works without React. Add new exports there, not here,
// unless they need React.
export * from './core';

export {useStoreWithDuckDb} from './useStoreWithDuckDb';

export {useExportToCsv, type UseExportToCsvReturn} from './use-export-to-csv';

export {
  useCopyAsTsv,
  type CopyAsTsvOptions,
  type CopyAsTsvResult,
  type UseCopyAsTsvReturn,
} from './use-copy-as-tsv';

export {useDuckDb} from './useDuckDb';
export {useDataTable} from './useDataTable';

export {
  useDuckDbQuery,
  useSql,
  type DuckDbQueryResult,
  type UseSqlQueryResult,
} from './useSql';
