# Charts

Use `block-document.create-chart-block` with `artifactId`, canonical `tableName`,
and a chart `config`. For a numeric measure grouped by a category, the browser's
built-in horizontal bar chart uses this configuration:

```json
{
  "chartType": "count-plot",
  "settings": {
    "field": "category",
    "metric": "aggregate",
    "valueField": "metric",
    "aggregate": "sum"
  }
}
```

Choose fields from the actual schema and match the analytical intent. A histogram
is for a numeric distribution, not category totals. `chartType: "bar"` with
`x`/`y` encodings is not a built-in browser chart configuration.

To change the displayed title, read the chart block, preserve its ID, table
binding and configuration, and update the block's `caption` through
`block-document.update-block`. Confirm the new value with `block-document.get`.

## Choosing a chart

Pick the chart type that answers the question, using the browser's built-in types.
Each entry shows the `settings` shape for that `chartType`. Use these exact keys:
unknown keys are dropped without an error, which leaves a broken chart.

- `histogram`: the distribution of one numeric field.
  `{"field": "amount"}`
- `count-plot`: category frequencies, totals, or rankings when there are a modest
  number of categories. This counts rows; to aggregate a measure, see above.
  `{"field": "category"}`
- `line-chart`: trends over time or another ordered field. For a date or time `x`,
  set `xInterval` to a sensible grain; the chart aggregates to it.
  `{"x": "day", "xInterval": "month", "yFields": [{"field": "amount", "aggregate": "sum"}]}`
  To count rows instead, omit `yFields`:
  `{"x": "day", "xInterval": "month", "metric": "count"}`
- `scatter-plot`: the relationship between two numeric fields when the row count
  is manageable.
  `{"x": "width", "y": "height"}`
- `heatmap`: dense relationships, binned numeric comparisons, or a high-row-count
  alternative to a scatter plot. Both fields are numeric.
  `{"x": "width", "y": "height"}`
- `box-plot`: comparing a numeric distribution (`y`) across a few groups (`x`).
  `{"x": "category", "y": "amount"}`

Use a map for spatial data (see [maps](maps.md)). If no built-in type fits,
choose the closest supported one or say what is missing; do not invent chart types.
