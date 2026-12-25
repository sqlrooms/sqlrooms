import type {
  ChangeChartTypeOptions,
  VBIChartBuilder,
  VBIChartDSL,
  VBISchema,
} from '@visactor/vbi';
import type {VSeed} from '@visactor/vseed';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

export interface UseVbiChartOptions {
  /** Headless VBI chart builder instance. */
  builder: VBIChartBuilder | null;
  /** Whether to automatically run `builder.buildVSeed()` when DSL changes. Defaults to `true`. */
  autoExecute?: boolean;
}

export interface UseVbiChartResult {
  /** Current reactive snapshot of the `VBIChartDSL`. */
  dsl: VBIChartDSL | null;
  /** Latest built `VSeed` specification ready for Canvas rendering. */
  vseed: VSeed | null;
  /** Discovered schema fields from the builder's registered connector. */
  schema: VBISchema;
  /** Whether schema discovery or `buildVSeed()` is currently running. */
  isLoading: boolean;
  /** Error thrown during schema discovery or `buildVSeed()`. */
  error: Error | null;
  /** Whether Yjs UndoManager has an undo step available. */
  canUndo: boolean;
  /** Whether Yjs UndoManager has a redo step available. */
  canRedo: boolean;
  /** Re-executes `builder.buildVSeed()` immediately. */
  refresh: () => Promise<void>;
  /** Undoes the last Yjs DSL transaction. */
  undo: () => void;
  /** Redoes the previously undone Yjs DSL transaction. */
  redo: () => void;
  /** Switches chart type while preserving compatible encodings via VBI encoding transitions. */
  changeChartType: (
    chartType: string,
    options?: ChangeChartTypeOptions,
  ) => void;
  /** Encodes the underlying Yjs document as a binary CRDT update. */
  encodeStateAsUpdate: (targetStateVector?: Uint8Array) => Uint8Array | null;
  /** Applies a binary Yjs CRDT update from another peer or persistence layer. */
  applyUpdate: (update: Uint8Array, transactionOrigin?: unknown) => void;
}

interface BuilderSnapshot {
  dsl: VBIChartDSL | null;
  canUndo: boolean;
  canRedo: boolean;
  revision: number;
}

const EMPTY_SNAPSHOT: BuilderSnapshot = {
  dsl: null,
  canUndo: false,
  canRedo: false,
  revision: 0,
};

const EMPTY_SCHEMA: VBISchema = [];

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' ||
      error.message.toLowerCase().includes('abort'))
  );
}

/**
 * React hook subscribing to a Headless `VBIChartBuilder`, syncing its Yjs CRDT
 * state via `useSyncExternalStore`, undo/redo availability, schema discovery,
 * and cancellable `VSeed` execution.
 */
export function useVbiChart({
  builder,
  autoExecute = true,
}: UseVbiChartOptions): UseVbiChartResult {
  const snapshotRef = useRef<{
    builder: VBIChartBuilder | null;
    snapshot: BuilderSnapshot;
  }>({
    builder: null,
    snapshot: EMPTY_SNAPSHOT,
  });

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!builder) {
        return () => undefined;
      }
      return builder.subscribe((state) => {
        const prevRev =
          snapshotRef.current.builder === builder
            ? snapshotRef.current.snapshot.revision
            : 0;
        snapshotRef.current = {
          builder,
          snapshot: {
            dsl: state.dsl,
            canUndo: state.canUndo,
            canRedo: state.canRedo,
            revision: prevRev + 1,
          },
        };
        onStoreChange();
      });
    },
    [builder],
  );

  const getSnapshot = useCallback((): BuilderSnapshot => {
    if (!builder) {
      return EMPTY_SNAPSHOT;
    }
    if (snapshotRef.current.builder !== builder) {
      snapshotRef.current = {
        builder,
        snapshot: {
          dsl: builder.build(),
          canUndo: builder.undoManager.canUndo(),
          canRedo: builder.undoManager.canRedo(),
          revision: 1,
        },
      };
    }
    return snapshotRef.current.snapshot;
  }, [builder]);

  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const {dsl, canUndo, canRedo, revision} = snapshot;
  const connectorId = dsl?.connectorId ?? '';

  const [schemaEntry, setSchemaEntry] = useState<{
    key: string;
    schema: VBISchema;
    error: Error | null;
  }>({
    key: '',
    schema: EMPTY_SCHEMA,
    error: null,
  });

  const schemaKey =
    builder && connectorId ? `${builder.getUUID()}:${connectorId}` : '';

  useEffect(() => {
    if (!builder || !connectorId) {
      return;
    }

    let cancelled = false;
    builder
      .getSchema()
      .then((discovered) => {
        if (!cancelled) {
          setSchemaEntry({key: schemaKey, schema: discovered, error: null});
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSchemaEntry({
            key: schemaKey,
            schema: EMPTY_SCHEMA,
            error: err instanceof Error ? err : new Error(String(err)),
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [builder, connectorId, schemaKey]);

  const [manualRefreshCount, setManualRefreshCount] = useState(0);
  const queryKey = builder
    ? `${builder.getUUID()}:${revision}:${manualRefreshCount}`
    : '';
  const isBuilderEmpty = !builder || builder.isEmpty();

  const [queryEntry, setQueryEntry] = useState<{
    key: string;
    vseed: VSeed | null;
    error: Error | null;
  }>({
    key: '',
    vseed: null,
    error: null,
  });

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!autoExecute || !builder || isBuilderEmpty) {
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    builder
      .buildVSeed({signal: controller.signal})
      .then((nextSeed) => {
        if (!controller.signal.aborted) {
          setQueryEntry({
            key: queryKey,
            vseed: nextSeed as VSeed,
            error: null,
          });
        }
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) {
          return;
        }
        setQueryEntry({
          key: queryKey,
          vseed: null,
          error: err instanceof Error ? err : new Error(String(err)),
        });
      });

    return () => {
      controller.abort();
    };
  }, [autoExecute, builder, isBuilderEmpty, queryKey]);

  const refresh = useCallback(async () => {
    if (!builder) {
      return;
    }
    if (autoExecute) {
      setManualRefreshCount((count) => count + 1);
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    if (builder.isEmpty()) {
      setQueryEntry({key: queryKey, vseed: null, error: null});
      return;
    }
    try {
      const nextSeed = (await builder.buildVSeed({
        signal: controller.signal,
      })) as VSeed;
      if (!controller.signal.aborted) {
        setQueryEntry({key: queryKey, vseed: nextSeed, error: null});
      }
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) {
        return;
      }
      setQueryEntry({
        key: queryKey,
        vseed: null,
        error: err instanceof Error ? err : new Error(String(err)),
      });
    }
  }, [autoExecute, builder, queryKey]);

  const undo = useCallback(() => {
    builder?.undoManager.undo();
  }, [builder]);

  const redo = useCallback(() => {
    builder?.undoManager.redo();
  }, [builder]);

  const changeChartType = useCallback(
    (chartType: string, options?: ChangeChartTypeOptions) => {
      builder?.chartType.changeChartType(chartType, options);
    },
    [builder],
  );

  const encodeStateAsUpdate = useCallback(
    (targetStateVector?: Uint8Array) =>
      builder ? builder.encodeStateAsUpdate(targetStateVector) : null,
    [builder],
  );

  const applyUpdate = useCallback(
    (update: Uint8Array, transactionOrigin?: unknown) => {
      builder?.applyUpdate(update, transactionOrigin);
    },
    [builder],
  );

  const schema =
    schemaKey && schemaEntry.key === schemaKey
      ? schemaEntry.schema
      : EMPTY_SCHEMA;
  const schemaError =
    schemaKey && schemaEntry.key === schemaKey ? schemaEntry.error : null;

  const isLoading = Boolean(
    autoExecute && builder && !isBuilderEmpty && queryEntry.key !== queryKey,
  );
  const vseed =
    builder && !isBuilderEmpty && queryEntry.key === queryKey
      ? queryEntry.vseed
      : null;
  const queryError =
    builder && !isBuilderEmpty && queryEntry.key === queryKey
      ? queryEntry.error
      : null;

  return {
    dsl,
    vseed,
    schema,
    isLoading,
    error: queryError ?? schemaError,
    canUndo,
    canRedo,
    refresh,
    undo,
    redo,
    changeChartType,
    encodeStateAsUpdate,
    applyUpdate,
  };
}
