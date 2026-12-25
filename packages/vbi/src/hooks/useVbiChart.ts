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
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  getConnectorRevision,
  subscribeConnectorRevision,
} from '../connectors/connectorRegistry';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface UseVbiChartOptions {
  /** Headless VBI chart builder instance. */
  builder: VBIChartBuilder | null;
  /** Whether to automatically run `builder.buildVSeed()` when DSL changes. Defaults to `true`. */
  autoExecute?: boolean;
  /** Optional external source version counter to invalidate schema & queries when a connector changes out of band. */
  sourceVersion?: number;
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

const builderInstanceIds = new WeakMap<VBIChartBuilder, number>();
let nextBuilderInstanceId = 1;

function getBuilderInstanceKey(builder: VBIChartBuilder): string {
  let id = builderInstanceIds.get(builder);
  if (id === undefined) {
    id = nextBuilderInstanceId;
    nextBuilderInstanceId += 1;
    builderInstanceIds.set(builder, id);
  }
  return `${id}:${builder.getUUID()}`;
}

function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return true;
  }
  return error instanceof Error && error.name === 'AbortError';
}

function isSnapshotEqual(
  prev: BuilderSnapshot,
  nextDsl: VBIChartDSL,
  nextCanUndo: boolean,
  nextCanRedo: boolean,
): boolean {
  if (prev.canUndo !== nextCanUndo || prev.canRedo !== nextCanRedo) {
    return false;
  }
  if (prev.dsl === nextDsl) {
    return true;
  }
  if (!prev.dsl) {
    return false;
  }
  try {
    return JSON.stringify(prev.dsl) === JSON.stringify(nextDsl);
  } catch {
    return false;
  }
}

/**
 * React hook subscribing to a Headless `VBIChartBuilder`, syncing its Yjs CRDT
 * state via `useSyncExternalStore`, undo/redo availability, schema discovery,
 * and cancellable `VSeed` execution.
 */
export function useVbiChart({
  builder,
  autoExecute = true,
  sourceVersion = 0,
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

      const unsubscribe = builder.subscribe((state) => {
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

      // Re-read builder state on subscription attach to capture any mutations
      // that occurred between initial getSnapshot() and subscribe() without
      // breaking snapshot identity when state is unchanged.
      const currentDsl = builder.build();
      const currentCanUndo = builder.undoManager.canUndo();
      const currentCanRedo = builder.undoManager.canRedo();
      const isSameBuilder = snapshotRef.current.builder === builder;
      if (
        !isSameBuilder ||
        !isSnapshotEqual(
          snapshotRef.current.snapshot,
          currentDsl,
          currentCanUndo,
          currentCanRedo,
        )
      ) {
        const prevRev = isSameBuilder
          ? snapshotRef.current.snapshot.revision
          : 0;
        snapshotRef.current = {
          builder,
          snapshot: {
            dsl: currentDsl,
            canUndo: currentCanUndo,
            canRedo: currentCanRedo,
            revision: prevRev + 1,
          },
        };
        onStoreChange();
      }

      return unsubscribe;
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
  const builderInstanceKey = builder ? getBuilderInstanceKey(builder) : '';

  const subscribeConnector = useCallback(
    (onStoreChange: () => void) =>
      subscribeConnectorRevision(connectorId, onStoreChange),
    [connectorId],
  );
  const getConnectorSnapshot = useCallback(
    () => getConnectorRevision(connectorId),
    [connectorId],
  );
  const connectorRevision = useSyncExternalStore(
    subscribeConnector,
    getConnectorSnapshot,
    getConnectorSnapshot,
  );

  const [schemaRetryCount, setSchemaRetryCount] = useState(0);
  const [schemaEntry, setSchemaEntry] = useState<{
    key: string;
    schema: VBISchema;
    error: Error | null;
  }>({
    key: '',
    schema: EMPTY_SCHEMA,
    error: null,
  });

  const schemaEntryRef = useRef(schemaEntry);
  useEffect(() => {
    schemaEntryRef.current = schemaEntry;
  }, [schemaEntry]);

  const schemaKey =
    builder && connectorId
      ? `${builderInstanceKey}:${connectorId}:${connectorRevision}:${sourceVersion}:${schemaRetryCount}`
      : '';

  const latestSchemaKeyRef = useRef(schemaKey);
  useIsomorphicLayoutEffect(() => {
    latestSchemaKeyRef.current = schemaKey;
  }, [schemaKey]);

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
  const [manualPendingKey, setManualPendingKey] = useState<string | null>(null);
  const queryKey = builder
    ? `${builderInstanceKey}:${revision}:${connectorRevision}:${sourceVersion}:${manualRefreshCount}`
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

  // Cancel any in-flight automatic or manual query whenever builder changes or unmounts.
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, [builder]);

  const recoverSchemaIfStale = useCallback(
    (
      activeBuilder: VBIChartBuilder,
      expectedSchemaKey: string,
      signal: AbortSignal,
    ) => {
      if (
        !expectedSchemaKey ||
        signal.aborted ||
        latestSchemaKeyRef.current !== expectedSchemaKey
      ) {
        return;
      }
      const current = schemaEntryRef.current;
      if (current.key === expectedSchemaKey && !current.error) {
        return;
      }
      void activeBuilder
        .getSchema()
        .then((discovered) => {
          if (
            !signal.aborted &&
            latestSchemaKeyRef.current === expectedSchemaKey
          ) {
            setSchemaEntry({
              key: expectedSchemaKey,
              schema: discovered,
              error: null,
            });
          }
        })
        .catch(() => {
          // Keep existing schemaEntry state if rediscovery still fails
        });
    },
    [],
  );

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
          recoverSchemaIfStale(builder, schemaKey, controller.signal);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted && isAbortError(err)) {
          return;
        }
        if (controller.signal.aborted) {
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
  }, [
    autoExecute,
    builder,
    isBuilderEmpty,
    queryKey,
    schemaKey,
    recoverSchemaIfStale,
  ]);

  const refresh = useCallback(async () => {
    if (!builder) {
      return;
    }
    if (schemaEntryRef.current.error) {
      setSchemaRetryCount((count) => count + 1);
    }
    if (autoExecute) {
      setManualRefreshCount((count) => count + 1);
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    if (builder.isEmpty()) {
      setManualPendingKey(null);
      setQueryEntry({key: queryKey, vseed: null, error: null});
      return;
    }
    setManualPendingKey(queryKey);
    try {
      const nextSeed = (await builder.buildVSeed({
        signal: controller.signal,
      })) as VSeed;
      if (!controller.signal.aborted) {
        setQueryEntry({key: queryKey, vseed: nextSeed, error: null});
        recoverSchemaIfStale(builder, schemaKey, controller.signal);
      }
    } catch (err) {
      if (controller.signal.aborted) {
        return;
      }
      setQueryEntry({
        key: queryKey,
        vseed: null,
        error: err instanceof Error ? err : new Error(String(err)),
      });
    } finally {
      setManualPendingKey((current) => (current === queryKey ? null : current));
    }
  }, [autoExecute, builder, queryKey, schemaKey, recoverSchemaIfStale]);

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

  const isDiscoveringSchema = Boolean(
    schemaKey && schemaEntry.key !== schemaKey,
  );
  const isAutoQueryLoading = Boolean(
    autoExecute && builder && !isBuilderEmpty && queryEntry.key !== queryKey,
  );
  const isManualQueryLoading = Boolean(
    !autoExecute && builder && !isBuilderEmpty && manualPendingKey === queryKey,
  );
  const isLoading =
    isAutoQueryLoading || isManualQueryLoading || isDiscoveringSchema;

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
