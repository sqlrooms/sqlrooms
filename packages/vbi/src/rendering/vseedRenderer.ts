import VChart, {type ISpec} from '@visactor/vchart';
import {
  Builder as VSeedBuilder,
  ColorIdEncoding,
  isPivotChart,
  isPivotTable,
  isTable,
  isVChart,
  registerAll,
  type VSeed,
} from '@visactor/vseed';
import {
  ListTable,
  PivotChart,
  PivotTable,
  register,
  type ListTableConstructorOptions,
  type PivotChartConstructorOptions,
  type PivotTableConstructorOptions,
} from '@visactor/vtable';

let renderersRegistered = false;

/**
 * Idempotently registers all VSeed chart/table builders and the VChart module
 * for VTable PivotChart rendering.
 */
export function ensureVbiRenderersRegistered(): void {
  if (renderersRegistered) {
    return;
  }
  registerAll();
  register.chartModule('vchart', VChart);
  renderersRegistered = true;
}

export type VbiRenderedKind = 'vchart' | 'table' | 'pivotTable' | 'pivotChart';

export interface MountedVSeedHandle {
  /** Which underlying VisActor renderer was instantiated. */
  kind: VbiRenderedKind;
  /** Underlying VChart / VTable runtime instance. */
  instance: VChart | ListTable | PivotTable | PivotChart;
  /** Resizes the rendered canvas to match container dimensions. */
  resize: () => void;
  /** Exports the rendered Canvas visualization as a PNG data URL. */
  getDataURL: () => Promise<string>;
  /** Releases all Canvas / DOM resources cleanly. */
  release: () => void;
}

export interface MountVSeedOptions {
  /** Optional theme override applied when building the VSeed spec. */
  theme?: 'light' | 'dark';
}

/**
 * Compiles a `VSeed` object into its underlying VChart or VTable spec without
 * mounting a DOM Canvas. Useful for unit testing and server-side inspection.
 */
export function buildVSeedRenderSpec(
  vseed: VSeed,
  options: MountVSeedOptions = {},
): {kind: VbiRenderedKind; spec: unknown} {
  ensureVbiRenderersRegistered();
  const effectiveSeed: VSeed = options.theme
    ? ({...vseed, theme: options.theme} as VSeed)
    : vseed;
  const spec = VSeedBuilder.from(effectiveSeed).build();

  if (isPivotChart(effectiveSeed)) {
    return {kind: 'pivotChart', spec};
  }
  if (isVChart(effectiveSeed)) {
    return {kind: 'vchart', spec};
  }
  if (isTable(effectiveSeed)) {
    return {kind: 'table', spec};
  }
  if (isPivotTable(effectiveSeed)) {
    return {kind: 'pivotTable', spec};
  }
  throw new Error(
    `Unsupported VSeed chartType: ${String(effectiveSeed.chartType)}`,
  );
}

/**
 * Mounts a `VSeed` specification onto a DOM container using VChart (for charts)
 * or VTable (`ListTable`, `PivotTable`, `PivotChart`).
 */
export function mountVSeed(
  container: HTMLElement,
  vseed: VSeed,
  options: MountVSeedOptions = {},
): MountedVSeedHandle {
  const {kind, spec} = buildVSeedRenderSpec(vseed, options);

  if (kind === 'pivotChart') {
    const tableInstance = new PivotChart(
      container,
      spec as PivotChartConstructorOptions,
    );

    tableInstance.on(
      'legend_item_click',
      (args: {value: string[] | number[]}) => {
        tableInstance.updateFilterRules([
          {
            filterKey: ColorIdEncoding,
            filteredValues: args.value,
          },
        ]);
      },
    );

    tableInstance.on('legend_change', (args: {value: [number, number]}) => {
      const [minValue, maxValue] = args.value;
      tableInstance.updateFilterRules([
        {
          filterFunc: (record: Record<string, number>) => {
            const colorField = record[ColorIdEncoding];
            const value =
              typeof colorField === 'string' ? record[colorField] : undefined;
            return (
              typeof value === 'number' &&
              value >= minValue &&
              value <= maxValue
            );
          },
        },
      ]);
    });

    return {
      kind,
      instance: tableInstance,
      resize: () => {
        tableInstance.resize();
      },
      getDataURL: async () => tableInstance.exportImg(),
      release: () => {
        tableInstance.release();
      },
    };
  }

  if (kind === 'vchart') {
    const vchart = new VChart(spec as ISpec, {dom: container});
    try {
      vchart.renderSync();
    } catch (error) {
      vchart.release();
      throw error;
    }
    return {
      kind,
      instance: vchart,
      resize: () => {
        const rect = container.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          vchart.resizeSync(rect.width, rect.height);
        }
      },
      getDataURL: async () => await vchart.getDataURL(),
      release: () => {
        vchart.release();
      },
    };
  }

  if (kind === 'table') {
    const tableInstance = new ListTable(
      container,
      spec as ListTableConstructorOptions,
    );
    return {
      kind,
      instance: tableInstance,
      resize: () => {
        tableInstance.resize();
      },
      getDataURL: async () => tableInstance.exportImg(),
      release: () => {
        tableInstance.release();
      },
    };
  }

  const pivotInstance = new PivotTable(
    container,
    spec as PivotTableConstructorOptions,
  );
  return {
    kind,
    instance: pivotInstance,
    resize: () => {
      pivotInstance.resize();
    },
    getDataURL: async () => pivotInstance.exportImg(),
    release: () => {
      pivotInstance.release();
    },
  };
}
