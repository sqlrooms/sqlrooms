import {cn, Spinner, useTheme} from '@sqlrooms/ui';
import type {VBIChartBuilder} from '@visactor/vbi';
import type {VSeed} from '@visactor/vseed';
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type FC,
} from 'react';
import {useVbiChart} from '../hooks/useVbiChart';
import {mountVSeed, type MountedVSeedHandle} from '../rendering/vseedRenderer';

export interface VbiChartProps {
  /** Pre-built `VSeed` specification to render. */
  vseed?: VSeed | null;
  /** Optional `VBIChartBuilder` to observe and build `VSeed` from automatically. */
  builder?: VBIChartBuilder | null;
  /** Explicit theme override. Defaults to syncing with `@sqlrooms/ui`'s `useTheme()`. */
  theme?: 'light' | 'dark';
  /** Optional container class name. */
  className?: string;
  /** Optional container inline styles. */
  style?: CSSProperties;
  /** Minimum height in pixels when container height is auto. Defaults to `320`. */
  minHeight?: number;
  /** Message displayed when no dimensions/measures are configured yet. */
  emptyMessage?: string;
  /** Callback invoked when the VChart / VTable handle is mounted (e.g. for PNG export via `handle.getDataURL()`). */
  onReady?: (handle: MountedVSeedHandle) => void;
  /** Callback invoked if VChart or VTable throws while mounting. */
  onRenderError?: (error: Error) => void;
}

function subscribeSystemDarkMode(onChange: () => void): () => void {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return () => undefined;
  }
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  mq.addEventListener('change', onChange);
  return () => {
    mq.removeEventListener('change', onChange);
  };
}

function getSystemDarkModeSnapshot(): boolean {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/**
 * Canvas renderer for Headless VBI specifications via `@visactor/vseed`,
 * `@visactor/vchart` (36+ chart types), and `@visactor/vtable` (`ListTable`,
 * `PivotTable`, `PivotChart`).
 *
 * Automatically syncs with SQLRooms light/dark theme, observes container
 * resize via `ResizeObserver`, and releases Canvas resources cleanly on
 * unmount or update.
 */
export const VbiChart: FC<VbiChartProps> = ({
  vseed: externalVSeed,
  builder = null,
  theme: explicitTheme,
  className,
  style,
  minHeight = 320,
  emptyMessage = 'Add a dimension or measure to render a visualization.',
  onReady,
  onRenderError,
}) => {
  const {theme: sqlRoomsTheme} = useTheme();
  const resolvedSystemDark = useSyncExternalStore(
    subscribeSystemDarkMode,
    getSystemDarkModeSnapshot,
    () => false,
  );

  const builderState = useVbiChart({
    builder: externalVSeed === undefined ? builder : null,
    autoExecute: externalVSeed === undefined && Boolean(builder),
  });

  const activeVSeed =
    externalVSeed !== undefined ? externalVSeed : builderState.vseed;
  const isLoading =
    externalVSeed === undefined ? builderState.isLoading : false;
  const queryError = externalVSeed === undefined ? builderState.error : null;

  const effectiveTheme: 'light' | 'dark' =
    explicitTheme ??
    (sqlRoomsTheme === 'dark' ||
    (sqlRoomsTheme === 'system' && resolvedSystemDark)
      ? 'dark'
      : 'light');

  const [renderErrorState, setRenderErrorState] = useState<{
    vseed: VSeed;
    theme: 'light' | 'dark';
    error: Error;
  } | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<MountedVSeedHandle | null>(null);
  const onReadyRef = useRef(onReady);
  const onRenderErrorRef = useRef(onRenderError);

  useEffect(() => {
    onReadyRef.current = onReady;
    onRenderErrorRef.current = onRenderError;
  }, [onReady, onRenderError]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !activeVSeed) {
      return;
    }

    let cancelled = false;
    let handle: MountedVSeedHandle | null = null;
    try {
      handle = mountVSeed(container, activeVSeed, {theme: effectiveTheme});
      handleRef.current = handle;
      queueMicrotask(() => {
        if (!cancelled) {
          setRenderErrorState(null);
        }
      });
      onReadyRef.current?.(handle);
    } catch (err) {
      const normalized = err instanceof Error ? err : new Error(String(err));
      onRenderErrorRef.current?.(normalized);
      queueMicrotask(() => {
        if (!cancelled) {
          setRenderErrorState({
            vseed: activeVSeed,
            theme: effectiveTheme,
            error: normalized,
          });
        }
      });
      return () => {
        cancelled = true;
      };
    }

    let rafId: number | null = null;
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
        }
        rafId = requestAnimationFrame(() => {
          handle?.resize();
        });
      });
      resizeObserver.observe(container);
    }

    return () => {
      cancelled = true;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
      resizeObserver?.disconnect();
      handle?.release();
      if (handleRef.current === handle) {
        handleRef.current = null;
      }
    };
  }, [activeVSeed, effectiveTheme]);

  const activeRenderError =
    renderErrorState &&
    activeVSeed &&
    renderErrorState.vseed === activeVSeed &&
    renderErrorState.theme === effectiveTheme
      ? renderErrorState.error
      : null;

  const displayError = queryError ?? activeRenderError;

  return (
    <div
      className={cn(
        'bg-background relative flex h-full w-full flex-col overflow-hidden rounded-md',
        className,
      )}
      style={{minHeight, ...style}}
    >
      <div
        ref={containerRef}
        data-testid="vbi-chart-canvas-container"
        data-vbi-theme={effectiveTheme}
        data-vbi-chart-type={activeVSeed?.chartType ?? ''}
        className="h-full w-full flex-1"
      />

      {isLoading && (
        <div
          data-testid="vbi-chart-loading"
          className="bg-background/70 text-muted-foreground absolute inset-0 flex items-center justify-center gap-2 text-sm backdrop-blur-[1px]"
        >
          <Spinner className="h-4 w-4" />
          <span>Running query…</span>
        </div>
      )}

      {!isLoading && displayError && (
        <div
          role="alert"
          data-testid="vbi-chart-error"
          className="bg-background/95 absolute inset-0 flex flex-col items-center justify-center p-4 text-center"
        >
          <p className="text-destructive text-sm font-medium">
            Visualization error
          </p>
          <p className="text-muted-foreground mt-1 max-w-md font-mono text-xs whitespace-pre-wrap">
            {displayError.message}
          </p>
        </div>
      )}

      {!isLoading && !displayError && !activeVSeed && (
        <div
          data-testid="vbi-chart-empty"
          className="text-muted-foreground absolute inset-0 flex items-center justify-center p-4 text-sm"
        >
          {emptyMessage}
        </div>
      )}
    </div>
  );
};
