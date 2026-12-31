import {expect, it} from '@jest/globals';
import {readFileSync} from 'node:fs';
import {ChartConfig, createDefaultChartTypes} from '@sqlrooms/mosaic';

const guide = readFileSync(
  new URL('../../skills/sqlrooms/references/charts.md', import.meta.url),
  'utf8',
);

/** Settings examples from each "Choosing a chart" entry, keyed by chart type. */
function readSettingsExamples(): Map<string, unknown[]> {
  const section = guide.split('## Choosing a chart')[1]!;
  return new Map(
    [...section.matchAll(/^- `([\w-]+)`:(.*(?:\n {2}.*)*)/gm)].map(
      ([, chartType, entry]) => [
        chartType!,
        [...entry!.matchAll(/`(\{.*\})`/g)].map(([, json]) =>
          JSON.parse(json!),
        ),
      ],
    ),
  );
}

it('documents a chart configuration accepted by the production browser renderer', () => {
  const example = JSON.parse(guide.match(/```json\n([\s\S]*?)\n```/)![1]!);
  expect(ChartConfig.parse(example)).toMatchObject({
    chartType: 'count-plot',
    settings: {metric: 'aggregate', valueField: 'metric'},
  });
});

it('documents working settings for every built-in chart type', () => {
  const examples = readSettingsExamples();
  const builtInTypes = createDefaultChartTypes({includeCustomSpec: false});
  expect([...examples.keys()].sort()).toEqual(
    builtInTypes.map(({id}) => id).sort(),
  );
  for (const [chartType, settingsList] of examples) {
    expect(settingsList.length).toBeGreaterThan(0);
    for (const settings of settingsList) {
      const config = {chartType, settings};
      // Parsing strips unknown keys, so check that every documented key survives.
      expect(ChartConfig.parse(config)).toMatchObject(config);
    }
  }
});
