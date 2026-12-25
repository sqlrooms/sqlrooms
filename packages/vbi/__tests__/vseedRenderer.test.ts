import {jest} from '@jest/globals';
import type {VSeed} from '@visactor/vseed';

const mockVChartRenderSync = jest.fn();
const mockVChartResizeSync = jest.fn();
const mockVChartRelease = jest.fn();
const mockVChartGetDataURL = jest.fn(
  async () => 'data:image/png;base64,VCHART',
);

const mockVTableResize = jest.fn();
const mockVTableRelease = jest.fn();
const mockVTableExportImg = jest.fn(() => 'data:image/png;base64,VTABLE');
const mockVTableOn = jest.fn();

class MockVChart {
  renderSync = mockVChartRenderSync;
  resizeSync = mockVChartResizeSync;
  release = mockVChartRelease;
  getDataURL = mockVChartGetDataURL;
}

class MockListTable {
  resize = mockVTableResize;
  release = mockVTableRelease;
  exportImg = mockVTableExportImg;
}

class MockPivotTable {
  resize = mockVTableResize;
  release = mockVTableRelease;
  exportImg = mockVTableExportImg;
}

class MockPivotChart {
  resize = mockVTableResize;
  release = mockVTableRelease;
  exportImg = mockVTableExportImg;
  on = mockVTableOn;
  updateFilterRules = jest.fn();
}

jest.unstable_mockModule('@visactor/vchart', () => ({
  default: MockVChart,
}));

jest.unstable_mockModule('@visactor/vtable', () => ({
  ListTable: MockListTable,
  PivotTable: MockPivotTable,
  PivotChart: MockPivotChart,
  register: {chartModule: jest.fn()},
}));

const {mountVSeed} = await import('../src/rendering/vseedRenderer');

describe('mountVSeed async PNG export (getDataURL)', () => {
  const container = {
    getBoundingClientRect: () => ({width: 640, height: 400}),
  } as unknown as HTMLElement;

  beforeEach(() => {
    mockVChartRenderSync.mockClear();
    mockVChartGetDataURL.mockClear();
    mockVChartRelease.mockClear();
    mockVTableExportImg.mockClear();
    mockVTableRelease.mockClear();
  });

  it('awaits VChart.getDataURL() Promise<string> cleanly', async () => {
    const vseed = {
      chartType: 'column',
      dataset: [{region: 'NA', revenue: 100}],
      dimensions: [{id: 'region', alias: 'Region'}],
      measures: [{id: 'revenue', alias: 'Revenue'}],
      theme: 'light',
      locale: 'en-US',
    } as unknown as VSeed;

    const handle = mountVSeed(container, vseed, {theme: 'light'});
    expect(handle.kind).toBe('vchart');
    expect(mockVChartRenderSync).toHaveBeenCalledTimes(1);

    const dataUrl = await handle.getDataURL();
    expect(mockVChartGetDataURL).toHaveBeenCalledTimes(1);
    expect(dataUrl).toBe('data:image/png;base64,VCHART');

    handle.release();
    expect(mockVChartRelease).toHaveBeenCalledTimes(1);
  });

  it('exports PivotTable PNG via VTable exportImg() asynchronously', async () => {
    const vseed = {
      chartType: 'pivotTable',
      dataset: [{region: 'NA', quarter: 'Q1', revenue: 100}],
      dimensions: [
        {id: 'region', alias: 'Region', encoding: 'row'},
        {id: 'quarter', alias: 'Quarter', encoding: 'column'},
      ],
      measures: [{id: 'revenue', alias: 'Revenue'}],
      theme: 'dark',
      locale: 'en-US',
    } as unknown as VSeed;

    const handle = mountVSeed(container, vseed, {theme: 'dark'});
    expect(handle.kind).toBe('pivotTable');

    const dataUrl = await handle.getDataURL();
    expect(mockVTableExportImg).toHaveBeenCalledTimes(1);
    expect(dataUrl).toBe('data:image/png;base64,VTABLE');

    handle.release();
    expect(mockVTableRelease).toHaveBeenCalledTimes(1);
  });
});
