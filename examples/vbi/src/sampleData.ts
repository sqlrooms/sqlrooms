export interface SalesRecord extends Record<string, unknown> {
  order_date: string;
  order_quarter: string;
  region: string;
  category: string;
  segment: string;
  revenue: number;
  profit: number;
  units: number;
  discount_pct: number;
}

const QUARTERS = [
  {label: '2024-Q1', date: '2024-02-15'},
  {label: '2024-Q2', date: '2024-05-15'},
  {label: '2024-Q3', date: '2024-08-15'},
  {label: '2024-Q4', date: '2024-11-15'},
  {label: '2025-Q1', date: '2025-02-15'},
  {label: '2025-Q2', date: '2025-05-15'},
] as const;

const REGIONS = [
  'North America',
  'Europe',
  'Asia Pacific',
  'Latin America',
] as const;
const CATEGORIES = [
  'Cloud Analytics',
  'Data Pipelines',
  'BI Visualization',
  'Governance',
] as const;
const SEGMENTS = ['Enterprise', 'Mid-Market', 'Startup'] as const;

const REGION_FACTOR: Record<(typeof REGIONS)[number], number> = {
  'North America': 1.38,
  Europe: 1.12,
  'Asia Pacific': 1.24,
  'Latin America': 0.72,
};

const CATEGORY_BASE: Record<
  (typeof CATEGORIES)[number],
  {revenue: number; margin: number; units: number}
> = {
  'Cloud Analytics': {revenue: 42000, margin: 0.34, units: 36},
  'Data Pipelines': {revenue: 31000, margin: 0.29, units: 48},
  'BI Visualization': {revenue: 36500, margin: 0.38, units: 52},
  Governance: {revenue: 21500, margin: 0.42, units: 24},
};

const SEGMENT_FACTOR: Record<
  (typeof SEGMENTS)[number],
  {revenue: number; discount: number}
> = {
  Enterprise: {revenue: 1.45, discount: 12},
  'Mid-Market': {revenue: 0.95, discount: 8},
  Startup: {revenue: 0.55, discount: 15},
};

/**
 * Deterministic multi-dimensional analytical dataset loaded directly into
 * DuckDB-WASM on startup for zero-latency offline chart & PivotTable demos.
 */
export const SAMPLE_SALES_DATA: SalesRecord[] = (() => {
  const rows: SalesRecord[] = [];
  QUARTERS.forEach((quarter, qIdx) => {
    const growth = 1 + qIdx * 0.085 + (qIdx % 2 === 1 ? 0.04 : 0);
    REGIONS.forEach((region, rIdx) => {
      CATEGORIES.forEach((category, cIdx) => {
        const segment = SEGMENTS[(qIdx + rIdx + cIdx) % SEGMENTS.length]!;
        const base = CATEGORY_BASE[category];
        const wave =
          1 + Math.sin((qIdx + 1) * 1.1 + rIdx * 0.9 + cIdx * 0.7) * 0.14;
        const revenue = Math.round(
          base.revenue *
            REGION_FACTOR[region] *
            SEGMENT_FACTOR[segment].revenue *
            growth *
            wave,
        );
        const profit = Math.round(
          revenue * (base.margin + (((rIdx + cIdx) % 3) - 1) * 0.03),
        );
        const units = Math.max(
          8,
          Math.round(base.units * REGION_FACTOR[region] * growth * wave),
        );
        const discount_pct = Number(
          (
            SEGMENT_FACTOR[segment].discount +
            ((qIdx + cIdx) % 4) * 1.5
          ).toFixed(1),
        );
        rows.push({
          order_date: quarter.date,
          order_quarter: quarter.label,
          region,
          category,
          segment,
          revenue,
          profit,
          units,
          discount_pct,
        });
      });
    });
  });
  return rows;
})();
