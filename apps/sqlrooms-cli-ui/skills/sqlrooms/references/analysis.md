# Analysis design

Use this when building several charts or maps that answer one question, in a
document or a dashboard.

- Build a path: overview first, then breakdowns, then detail. Each view should
  answer a different question. Start with 3–5 strong views; refine afterwards.
- Give views short, specific titles that name the measure, aggregation, and
  grouping, such as "Monthly revenue" or "Orders by region".
- Aggregate, group, or limit before plotting high-cardinality or row-level data.
- When editing existing work, read it first and change the intended view while
  preserving its purpose, unless asked to repurpose it.

Exploring a dataset: start with its shape (row count, ranges, common categories,
gaps), then cover complementary aspects such as distribution, trend, relationship,
and segment. Stop at a useful first pass; do not spend the whole run querying.

Tracking metrics (KPIs): identify the headline measure, its time grain, and the
denominators or guardrails it needs. Show the trend before segment breakdowns.
Do not present raw counts as a KPI when a rate or time window is required but
unavailable; say so.

Explaining a change: set the comparison frame first (period, cohort, segment, or
baseline). Confirm candidate drivers with queries before adding views, then show
the trend, segment contributions, and distribution shifts. Correlation is not a
root cause; state the uncertainty when the data cannot support a causal claim.
