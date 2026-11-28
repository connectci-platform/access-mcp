/**
 * Writes the shared builder fixtures (xdmod-charts/fixtures/*.json) from access-mcp's
 * buildChartPayload test cases.
 *
 *   node scripts/export-chart-fixtures.ts <fixtures dir, e.g. ../xdmod-charts/fixtures>
 *
 * Only each case's input is converted, by toBuilderInput. The expected payload is
 * written out here by hand from rules/README.md, taken from what the test case pins,
 * never produced by buildFromInput: a fixture the builder wrote for itself would prove
 * nothing. The names are synthetic or public ACCESS resource names.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { toBuilderInput } from "../packages/xdmod/src/chart-input.ts";
import type { ChartDataParams } from "../packages/xdmod/src/chart-input.ts";

type Args = Parameters<typeof toBuilderInput>[0];
type Trace = { name?: string; x?: unknown[]; y?: unknown[] };
type Points = Record<string, unknown>[];

const target = process.argv[2];
if (!target) {
  console.error("usage: node scripts/export-chart-fixtures.ts <fixtures dir>");
  process.exit(1);
}
const out = resolve(target);

const ms = (date: string) => Date.parse(`${date}T05:00:00Z`);
const LINK = "https://xdmod.example/chart";
const ZONE = { zone: "America/New_York" };
const INSTANCE = { name: "ACCESS XDMoD", url: "https://xdmod.access-ci.org" };
const WARNING_TEXT: Record<string, string> = {
  "waiting-not-counted": "Jobs still waiting aren't counted, and the last few days may be incomplete.",
  "not-comparable-across-resources":
    "CPU hours don't allow for each resource's compute power per core, so they aren't comparable across resources. ACE measures are.",
  "mean-of-jobs": "This is an average per job, so a few long jobs can pull it up.",
};
const warnings = (...codes: string[]) => codes.map((code) => ({ code, text: WARNING_TEXT[code] }));

const base: ChartDataParams = {
  realm: "Jobs",
  group_by: "resource",
  statistic: "job_count",
  start_date: "2026-08-01",
  end_date: "2026-11-08",
  dataset_type: "timeseries",
  aggregation_unit: "Month",
  limit: 10,
};

const trace = (name: string, starts: string[], ys: (number | null)[]): Trace => ({
  name,
  x: starts.map(ms),
  y: ys,
});
const pts = (starts: string[], values: (number | null)[]): Points =>
  starts.map((start, i) => ({ start, value: values[i] }));
const MONTHS = ["2026-08-01", "2026-09-01", "2026-10-01"];
const monthly = (name: string, ys: (number | null)[]) => trace(name, MONTHS, ys);
const mpts = (values: (number | null)[]) => pts(MONTHS, values);
const bucketTrace = (x: string[], y: number[]): Trace => ({ name: "m", x, y });

interface Case {
  name: string;
  description: string;
  params?: Partial<ChartDataParams>;
  data: Trace[];
  args?: Partial<Args>;
  expected: Record<string, unknown>;
}

/** What a timeseries payload says unless the case says otherwise. */
const timeseries = (o: Record<string, unknown>) => ({
  version: 1,
  realm: "Jobs",
  statistic: "job_count",
  group_by: "resource",
  dataset_type: "timeseries",
  unit: "Month",
  requested: { start: "2026-08-01", end: "2026-11-08" },
  counted: { start: "2026-08-01", end: "2026-11-30" },
  last_period_incomplete: true,
  measure: { label: "Number of Jobs Ended", description: "Jobs run", kind: "total", missing: "zero", unit: "jobs" },
  dimension: { name: "resource", ordered: false },
  filters: { notes: [] },
  time_basis: ZONE,
  instance: INSTANCE,
  warnings: warnings("waiting-not-counted"),
  offset: 0,
  data_through: null,
  data_through_precision: null,
  others_count: 0,
  last_data_period_partial: false,
  has_more: false,
  ranked_by: "value",
  link: LINK,
  source: "XDMoD",
  retrieved: "2026-11-09",
  ...o,
});

/** The same for an aggregate: counted equals requested, no unit. */
const aggregate = (o: Record<string, unknown>) => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- destructured only to omit from `rest`
  const { unit: _unit, ...rest } = timeseries({
    counted: { start: "2026-08-01", end: "2026-11-08" },
    last_period_incomplete: false,
    warnings: [],
    dataset_type: "aggregate",
    ...o,
  });
  return rest;
};

const AVG = { label: "Number of Jobs Ended", description: "Jobs run", kind: "average", missing: "gap", unit: "hours" };
// A short range that has ended: three whole months, no incomplete period, so no Jobs warning.
const ENDED = { end_date: "2026-10-31" };
const endedTs = (o: Record<string, unknown>) =>
  timeseries({
    requested: { start: "2026-08-01", end: "2026-10-31" },
    counted: { start: "2026-08-01", end: "2026-10-31" },
    last_period_incomplete: false,
    warnings: [],
    ...o,
  });
const SINCE = "2026-07-13";
const BUCKETS = ["1", "2 - 4", "5 - 8", "> 8"];
const bucketsParams = { dataset_type: "aggregate", group_by: "jobsize" };
const bucketsData = [bucketTrace(["5 - 8", "1"], [4, 9])];
const bucketsArgs = { dimensionOrder: BUCKETS, dimensionComplete: true };
const ordered = { name: "jobsize", ordered: true };

const cases: Case[] = [
  {
    name: "timeseries-month-gaps",
    description: "Timeseries by month: empty periods are null, a gap-connector trace is dropped, the last period is incomplete.",
    data: [
      trace("Anvil", ["2026-09-01", "2026-11-01"], [5, 7]),
      trace("Anvil gap connector", ["2026-09-01"], [5]),
    ],
    expected: timeseries({
      series: [{ name: "Anvil", points: pts(["2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01"], [null, 5, null, 7]) }],
      data_through: "2026-11-01",
      data_through_precision: "period",
    }),
  },
  {
    name: "cpu-hours-by-resource-incomplete",
    description: "total_cpu_hours by resource with an incomplete last period: unit core-hours, two warnings in order.",
    params: { statistic: "total_cpu_hours" },
    data: [trace("Anvil", ["2026-09-01", "2026-11-01"], [5, 7])],
    expected: timeseries({
      statistic: "total_cpu_hours",
      measure: { label: "Number of Jobs Ended", description: "Jobs run", kind: "total", missing: "zero", unit: "core-hours" },
      series: [{ name: "Anvil", points: pts(["2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01"], [null, 5, null, 7]) }],
      data_through: "2026-11-01",
      data_through_precision: "period",
      warnings: warnings("waiting-not-counted", "not-comparable-across-resources"),
    }),
  },
  {
    name: "average-leaves-gaps",
    description: "An average: missing periods stay null and the measure is a gap kind, with the mean-of-jobs warning.",
    params: { statistic: "avg_waitduration_hours" },
    data: [trace("Anvil", ["2026-09-01", "2026-11-01"], [5, 7])],
    expected: timeseries({
      statistic: "avg_waitduration_hours",
      measure: AVG,
      series: [{ name: "Anvil", points: pts(["2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01"], [null, 5, null, 7]) }],
      data_through: "2026-11-01",
      data_through_precision: "period",
      warnings: warnings("waiting-not-counted", "mean-of-jobs"),
    }),
  },
  {
    name: "timeseries-complete-last-period",
    description: "Counted range ends before today: last_period_incomplete is false and there is no Jobs warning.",
    params: { ...ENDED },
    data: [monthly("Anvil", [1, 2, 3])],
    expected: endedTs({
      series: [{ name: "Anvil", points: mpts([1, 2, 3]) }],
      data_through: "2026-10-01",
      data_through_precision: "period",
    }),
  },
  {
    name: "no-series-values",
    description: "A series with no values is dropped by the adapter, so there are no series and data_through is null.",
    params: { end_date: "2026-09-30" },
    data: [trace("Anvil", ["2026-08-01"], [null])],
    expected: timeseries({
      requested: { start: "2026-08-01", end: "2026-09-30" },
      counted: { start: "2026-08-01", end: "2026-09-30" },
      last_period_incomplete: false,
      warnings: [],
      series: [],
    }),
  },
  {
    name: "rank-prefixes-on-series",
    description: "Rank prefixes are stripped from series names; a series that stops before the chart's last period is marked.",
    params: { end_date: "2026-09-30" },
    data: [
      trace("1. NCSA DELTA GPU", ["2026-08-01", "2026-09-01"], [3, null]),
      trace("2. NCSA DELTA CPU", ["2026-08-01", "2026-09-01"], [1, 2]),
    ],
    expected: timeseries({
      requested: { start: "2026-08-01", end: "2026-09-30" },
      counted: { start: "2026-08-01", end: "2026-09-30" },
      last_period_incomplete: false,
      warnings: [],
      series: [
        {
          name: "NCSA DELTA GPU",
          points: pts(["2026-08-01", "2026-09-01"], [3, null]),
          data_through: "2026-08-01",
          data_through_precision: "period",
          data_through_source: "series",
        },
        { name: "NCSA DELTA CPU", points: pts(["2026-08-01", "2026-09-01"], [1, 2]) },
      ],
      data_through: "2026-09-01",
      data_through_precision: "period",
    }),
  },
  {
    name: "partial-last-month",
    description: "The last period with data is followed by empty periods: last_data_period_partial is true.",
    data: [monthly("Anvil", [12, 11, 0.05])],
    expected: timeseries({
      series: [{ name: "Anvil", points: pts([...MONTHS, "2026-11-01"], [12, 11, 0.05, null]) }],
      data_through: "2026-10-01",
      data_through_precision: "period",
      last_data_period_partial: true,
    }),
  },
  {
    name: "partial-last-day",
    description: "Day units: data_through has day precision and later days are empty.",
    params: { aggregation_unit: "Day", start_date: "2026-09-29", end_date: "2026-10-03" },
    data: [trace("Anvil", ["2026-10-01"], [1])],
    expected: timeseries({
      unit: "Day",
      requested: { start: "2026-09-29", end: "2026-10-03" },
      counted: { start: "2026-09-29", end: "2026-10-03" },
      last_period_incomplete: false,
      warnings: [],
      series: [
        {
          name: "Anvil",
          points: pts(["2026-09-29", "2026-09-30", "2026-10-01", "2026-10-02", "2026-10-03"], [null, null, 1, null, null]),
        },
      ],
      data_through: "2026-10-01",
      data_through_precision: "day",
      last_data_period_partial: true,
    }),
  },
  {
    name: "label-stripped-from-description",
    description: "The description is plain text with the leading label removed; an empty chart has no series.",
    params: { statistic: "avg_waitduration_hours" },
    data: [],
    args: {
      label: "Wait Hours: Per Job",
      chartInfo: {
        description:
          "<b>Wait Hours: Per Job</b>: The average hours a job waited.<br/><i>Wait Time: </i>Time from submission &amp; start.",
        hc_jsonstore: { data: [] },
      },
    },
    expected: timeseries({
      statistic: "avg_waitduration_hours",
      measure: {
        label: "Wait Hours: Per Job",
        description: "The average hours a job waited. Wait Time: Time from submission & start.",
        kind: "average",
        missing: "gap",
        unit: "hours",
      },
      series: [],
      warnings: warnings("waiting-not-counted", "mean-of-jobs"),
    }),
  },
  {
    name: "probe-day-inside-last-month",
    description: "The realm's latest data day falls inside the last period: data_through is that day, with day precision, and the period is partial.",
    params: { ...ENDED },
    data: [monthly("Anvil", [12, 11, 0.05])],
    args: { latestDataDay: "2026-10-01" },
    expected: endedTs({
      series: [{ name: "Anvil", points: mpts([12, 11, 0.05]) }],
      data_through: "2026-10-01",
      data_through_precision: "day",
      last_data_period_partial: true,
    }),
  },
  {
    name: "probe-day-after-range",
    description: "A latest data day after the range is ignored: the series' own last period stands, precision period.",
    params: { ...ENDED },
    data: [monthly("Anvil", [12, 11, 0.05])],
    args: { latestDataDay: "2026-11-05" },
    expected: endedTs({
      series: [{ name: "Anvil", points: mpts([12, 11, 0.05]) }],
      data_through: "2026-10-01",
      data_through_precision: "period",
    }),
  },
  {
    name: "probe-day-last-day-of-period",
    description: "A latest data day on the last day of the period: day precision, not partial.",
    params: { ...ENDED },
    data: [monthly("Anvil", [12, 11, 0.05])],
    args: { latestDataDay: "2026-10-31" },
    expected: endedTs({
      series: [{ name: "Anvil", points: mpts([12, 11, 0.05]) }],
      data_through: "2026-10-31",
      data_through_precision: "day",
    }),
  },
  {
    name: "series-ended-before-probe-day",
    description: "A series that ended earlier wins over a later realm-wide day: data_through stays the series' day.",
    params: { aggregation_unit: "Day", start_date: "2026-10-18", end_date: "2026-11-08" },
    data: [trace("Anvil", ["2026-10-18", "2026-10-19"], [4, 5])],
    args: { latestDataDay: "2026-11-08" },
    expected: timeseries({
      unit: "Day",
      requested: { start: "2026-10-18", end: "2026-11-08" },
      counted: { start: "2026-10-18", end: "2026-11-08" },
      last_period_incomplete: false,
      warnings: [],
      series: [
        {
          name: "Anvil",
          points: pts(
            Array.from({ length: 22 }, (_, i) => new Date(Date.UTC(2026, 9, 18 + i)).toISOString().slice(0, 10)),
            [4, 5, ...Array<null>(20).fill(null)]
          ),
        },
      ],
      data_through: "2026-10-19",
      data_through_precision: "day",
      last_data_period_partial: true,
    }),
  },
  {
    name: "calendar-december-into-january",
    description: "Months roll from December into January; counted runs to the end of January.",
    params: { start_date: "2026-12-01", end_date: "2027-01-05" },
    data: [trace("Anvil", ["2026-12-01", "2027-01-01"], [1, 2])],
    expected: timeseries({
      requested: { start: "2026-12-01", end: "2027-01-05" },
      counted: { start: "2026-12-01", end: "2027-01-31" },
      series: [{ name: "Anvil", points: pts(["2026-12-01", "2027-01-01"], [1, 2]) }],
      data_through: "2027-01-01",
      data_through_precision: "period",
    }),
  },
  {
    name: "calendar-range-ends-at-month-end",
    description: "A range that ends on a month's last day counts exactly to it.",
    params: { start_date: "2026-08-01", end_date: "2026-09-30" },
    data: [trace("Anvil", ["2026-08-01", "2026-09-01"], [1, 2])],
    expected: timeseries({
      requested: { start: "2026-08-01", end: "2026-09-30" },
      counted: { start: "2026-08-01", end: "2026-09-30" },
      last_period_incomplete: false,
      warnings: [],
      series: [{ name: "Anvil", points: pts(["2026-08-01", "2026-09-01"], [1, 2]) }],
      data_through: "2026-09-01",
      data_through_precision: "period",
    }),
  },
  {
    name: "early-end-fills-to-resource-last-day",
    description: "A count by resource: empty periods up to the resource's last day are 0, and a day inside the last period is marked source resource.",
    params: { ...ENDED, filters: { fieldofscience: "field-a" } },
    data: [monthly("Bridges 2 RM", [1, 2, 3]), monthly("Texas A&M U ACES", [4, null, null])],
    args: {
      matchNotes: ["Field of science: field-a"],
      resourceDays: { since: SINCE, days: { "Bridges 2 RM": "2026-10-31", "Texas A&M U ACES": "2026-10-30" } },
    },
    expected: endedTs({
      filters: { notes: ["Field of science: field-a"] },
      series: [
        { name: "Bridges 2 RM", points: mpts([1, 2, 3]) },
        {
          name: "Texas A&M U ACES",
          points: mpts([4, 0, 0]),
          data_through: "2026-10-30",
          data_through_precision: "day",
          data_through_source: "resource",
        },
      ],
      data_through: "2026-10-01",
      data_through_precision: "period",
    }),
  },
  {
    name: "early-end-fill-stops-at-last-day",
    description: "The fill goes only as far as the period holding the resource's last day; later periods stay null.",
    params: { ...ENDED },
    data: [monthly("Bridges 2 RM", [1, 2, 3]), monthly("Anvil", [4, null, null])],
    args: { resourceDays: { since: SINCE, days: { "Bridges 2 RM": "2026-10-31", Anvil: "2026-09-19" } } },
    expected: endedTs({
      series: [
        { name: "Bridges 2 RM", points: mpts([1, 2, 3]) },
        {
          name: "Anvil",
          points: mpts([4, 0, null]),
          data_through: "2026-09-19",
          data_through_precision: "day",
          data_through_source: "resource",
        },
      ],
      data_through: "2026-10-01",
      data_through_precision: "period",
    }),
  },
  {
    name: "early-end-day-inside-last-period",
    description: "A resource whose last day is inside the chart's last period is marked with that day, with nothing to fill.",
    params: { ...ENDED },
    data: [monthly("Bridges 2 RM", [1, 2, 3]), monthly("Anvil", [1, 2, 3])],
    args: { resourceDays: { since: SINCE, days: { "Bridges 2 RM": "2026-10-31", Anvil: "2026-10-19" } } },
    expected: endedTs({
      series: [
        { name: "Bridges 2 RM", points: mpts([1, 2, 3]) },
        {
          name: "Anvil",
          points: mpts([1, 2, 3]),
          data_through: "2026-10-19",
          data_through_precision: "day",
          data_through_source: "resource",
        },
      ],
      data_through: "2026-10-01",
      data_through_precision: "period",
    }),
  },
  {
    name: "early-end-resource-retired",
    description: "A resource the probe never saw, whose last period ended after the probe began: it stopped there, source resource.",
    params: { ...ENDED },
    data: [monthly("Bridges 2 RM", [1, 2, 3]), monthly("Retired RM", [1, null, null])],
    args: { resourceDays: { since: "2026-08-15", days: { "Bridges 2 RM": "2026-10-31" } } },
    expected: endedTs({
      series: [
        { name: "Bridges 2 RM", points: mpts([1, 2, 3]) },
        {
          name: "Retired RM",
          points: mpts([1, null, null]),
          data_through: "2026-08-01",
          data_through_precision: "period",
          data_through_source: "resource",
        },
      ],
      data_through: "2026-10-01",
      data_through_precision: "period",
    }),
  },
  {
    name: "early-end-without-probe",
    description: "The per-resource probe failed: gaps stay, the marker says only that the series has nothing recorded.",
    params: { ...ENDED },
    data: [monthly("Bridges 2 RM", [1, 2, 3]), monthly("Anvil", [1, 2, null])],
    args: { resourceDays: null },
    expected: endedTs({
      series: [
        { name: "Bridges 2 RM", points: mpts([1, 2, 3]) },
        {
          name: "Anvil",
          points: mpts([1, 2, null]),
          data_through: "2026-09-01",
          data_through_precision: "period",
          data_through_source: "series",
        },
      ],
      data_through: "2026-10-01",
      data_through_precision: "period",
    }),
  },
  {
    name: "early-end-probe-window-too-short",
    description: "A probe that began after the series' last period ended can't say why it stopped: source series.",
    params: { ...ENDED },
    data: [monthly("Bridges 2 RM", [1, 2, 3]), monthly("Old RM", [1, null, null])],
    args: { resourceDays: { since: "2026-10-01", days: { "Bridges 2 RM": "2026-10-31" } } },
    expected: endedTs({
      series: [
        { name: "Bridges 2 RM", points: mpts([1, 2, 3]) },
        {
          name: "Old RM",
          points: mpts([1, null, null]),
          data_through: "2026-08-01",
          data_through_precision: "period",
          data_through_source: "series",
        },
      ],
      data_through: "2026-10-01",
      data_through_precision: "period",
    }),
  },
  {
    name: "early-end-other-dimension-never-filled",
    description: "By queue the resource days are ignored: no zero fill, the series that stops early is marked source series.",
    params: { ...ENDED, group_by: "queue", statistic: "total_cpu_hours" },
    data: [monthly("queue-a", [1, 2, 3]), monthly("queue-b", [5, 6, null])],
    args: { resourceDays: { since: SINCE, days: { "queue-b": "2026-10-30" } } },
    expected: endedTs({
      statistic: "total_cpu_hours",
      group_by: "queue",
      measure: { label: "Number of Jobs Ended", description: "Jobs run", kind: "total", missing: "zero", unit: "core-hours" },
      dimension: { name: "queue", ordered: false },
      series: [
        { name: "queue-a", points: mpts([1, 2, 3]) },
        {
          name: "queue-b",
          points: mpts([5, 6, null]),
          data_through: "2026-09-01",
          data_through_precision: "period",
          data_through_source: "series",
        },
      ],
      data_through: "2026-10-01",
      data_through_precision: "period",
    }),
  },
  {
    name: "early-end-daily-by-queue",
    description: "A daily chart by queue: queues that stop keep gaps and are marked with their last day, source series.",
    params: { group_by: "queue", aggregation_unit: "Day", start_date: "2026-10-18", end_date: "2026-10-21" },
    data: [
      trace("queue-a", ["2026-10-18", "2026-10-19", "2026-10-20", "2026-10-21"], [1, 2, 3, 4]),
      trace("queue-b", ["2026-10-18", "2026-10-19", "2026-10-20", "2026-10-21"], [7, 8, null, null]),
      trace("queue-c", ["2026-10-18", "2026-10-19", "2026-10-20", "2026-10-21"], [7, 8, null, null]),
    ],
    expected: timeseries({
      group_by: "queue",
      dimension: { name: "queue", ordered: false },
      unit: "Day",
      requested: { start: "2026-10-18", end: "2026-10-21" },
      counted: { start: "2026-10-18", end: "2026-10-21" },
      last_period_incomplete: false,
      warnings: [],
      series: [
        { name: "queue-a", points: pts(["2026-10-18", "2026-10-19", "2026-10-20", "2026-10-21"], [1, 2, 3, 4]) },
        {
          name: "queue-b",
          points: pts(["2026-10-18", "2026-10-19", "2026-10-20", "2026-10-21"], [7, 8, null, null]),
          data_through: "2026-10-19",
          data_through_precision: "day",
          data_through_source: "series",
        },
        {
          name: "queue-c",
          points: pts(["2026-10-18", "2026-10-19", "2026-10-20", "2026-10-21"], [7, 8, null, null]),
          data_through: "2026-10-19",
          data_through_precision: "day",
          data_through_source: "series",
        },
      ],
      data_through: "2026-10-21",
      data_through_precision: "day",
    }),
  },
  {
    name: "early-end-average-other-dimension",
    description: "An average by another dimension stays a gap and is marked source series.",
    params: { ...ENDED, group_by: "fieldofscience", statistic: "avg_waitduration_hours" },
    data: [monthly("field-a", [1, 2, 3]), monthly("field-b", [5, null, null])],
    expected: endedTs({
      statistic: "avg_waitduration_hours",
      group_by: "fieldofscience",
      measure: AVG,
      dimension: { name: "fieldofscience", ordered: false },
      warnings: warnings("mean-of-jobs"),
      series: [
        { name: "field-a", points: mpts([1, 2, 3]) },
        {
          name: "field-b",
          points: mpts([5, null, null]),
          data_through: "2026-08-01",
          data_through_precision: "period",
          data_through_source: "series",
        },
      ],
      data_through: "2026-10-01",
      data_through_precision: "period",
    }),
  },
  {
    name: "early-end-average-by-resource-not-filled",
    description: "An average by resource is never filled, and with the resource's data reaching the end there is no marker.",
    params: { ...ENDED, statistic: "avg_waitduration_hours" },
    data: [monthly("Bridges 2 RM", [1, 2, 3]), monthly("Anvil", [1, null, null])],
    args: { resourceDays: { since: SINCE, days: { "Bridges 2 RM": "2026-10-31", Anvil: "2026-10-31" } } },
    expected: endedTs({
      statistic: "avg_waitduration_hours",
      measure: AVG,
      warnings: warnings("mean-of-jobs"),
      series: [
        { name: "Bridges 2 RM", points: mpts([1, 2, 3]) },
        { name: "Anvil", points: mpts([1, null, null]) },
      ],
      data_through: "2026-10-01",
      data_through_precision: "period",
    }),
  },
  {
    name: "early-end-several-resources",
    description: "Several resources stop on different days: each gets its own marker.",
    params: { ...ENDED },
    data: [
      monthly("Bridges 2 RM", [1, 2, 3]),
      monthly("Anvil", [1, 2, 3]),
      monthly("Delta", [1, 2, 3]),
      monthly("Expanse", [1, 2, 3]),
    ],
    args: {
      resourceDays: {
        since: SINCE,
        days: { "Bridges 2 RM": "2026-10-31", Anvil: "2026-10-30", Delta: "2026-10-30", Expanse: "2026-10-19" },
      },
    },
    expected: endedTs({
      series: [
        { name: "Bridges 2 RM", points: mpts([1, 2, 3]) },
        { name: "Anvil", points: mpts([1, 2, 3]), data_through: "2026-10-30", data_through_precision: "day", data_through_source: "resource" },
        { name: "Delta", points: mpts([1, 2, 3]), data_through: "2026-10-30", data_through_precision: "day", data_through_source: "resource" },
        { name: "Expanse", points: mpts([1, 2, 3]), data_through: "2026-10-19", data_through_precision: "day", data_through_source: "resource" },
      ],
      data_through: "2026-10-01",
      data_through_precision: "period",
    }),
  },
  {
    name: "early-end-daily-series-stops",
    description: "A daily chart with no resource probe: the series that stops is marked with its last day, source series.",
    params: { aggregation_unit: "Day", start_date: "2026-11-06", end_date: "2026-11-08" },
    data: [
      trace("Bridges 2 RM", ["2026-11-06", "2026-11-07", "2026-11-08"], [1, 2, 3]),
      trace("Anvil", ["2026-11-06", "2026-11-07", "2026-11-08"], [1, null, null]),
    ],
    args: { resourceDays: null },
    expected: timeseries({
      unit: "Day",
      requested: { start: "2026-11-06", end: "2026-11-08" },
      counted: { start: "2026-11-06", end: "2026-11-08" },
      last_period_incomplete: false,
      warnings: [],
      series: [
        { name: "Bridges 2 RM", points: pts(["2026-11-06", "2026-11-07", "2026-11-08"], [1, 2, 3]) },
        {
          name: "Anvil",
          points: pts(["2026-11-06", "2026-11-07", "2026-11-08"], [1, null, null]),
          data_through: "2026-11-06",
          data_through_precision: "day",
          data_through_source: "series",
        },
      ],
      data_through: "2026-11-08",
      data_through_precision: "day",
    }),
  },
  {
    name: "aggregate-unordered",
    description: "An aggregate by a nominal dimension keeps XDMoD's order.",
    params: { dataset_type: "aggregate" },
    data: [{ x: ["Anvil", "Bridges 2 RM"], y: [9, 3] }],
    expected: aggregate({
      categories: [
        { name: "Anvil", value: 9 },
        { name: "Bridges 2 RM", value: 3 },
      ],
      data_through: null,
      data_through_precision: null,
    }),
  },
  {
    name: "aggregate-empty",
    description: "An aggregate with no data has no categories.",
    params: { dataset_type: "aggregate" },
    data: [],
    expected: aggregate({ categories: [] }),
  },
  {
    name: "aggregate-nominal-not-reordered",
    description: "A nominal dimension is never reordered, even when an order was supplied.",
    params: { dataset_type: "aggregate" },
    data: [{ x: ["cluster-a", "cluster-b"], y: [1, 2] }],
    args: { dimensionOrder: ["cluster-b", "cluster-a"] },
    expected: aggregate({
      categories: [
        { name: "cluster-a", value: 1 },
        { name: "cluster-b", value: 2 },
      ],
    }),
  },
  {
    name: "aggregate-ordered-bucket-order",
    description: "An ordered dimension is sorted into XDMoD's bucket order.",
    params: bucketsParams,
    data: [bucketTrace(["5 - 8", "1", "2 - 4"], [30, 20, 10])],
    args: { dimensionOrder: ["1", "2 - 4", "5 - 8"] },
    expected: aggregate({
      group_by: "jobsize",
      dimension: ordered,
      categories: [
        { name: "1", value: 20 },
        { name: "2 - 4", value: 10 },
        { name: "5 - 8", value: 30 },
      ],
    }),
  },
  {
    name: "aggregate-unknown-bucket-last",
    description: "A bucket missing from the dimension's order sorts after the listed ones.",
    params: bucketsParams,
    data: [bucketTrace(["9+", "2 - 4", "1"], [1, 2, 3])],
    args: { dimensionOrder: ["1", "2 - 4"] },
    expected: aggregate({
      group_by: "jobsize",
      dimension: ordered,
      categories: [
        { name: "1", value: 3 },
        { name: "2 - 4", value: 2 },
        { name: "9+", value: 1 },
      ],
    }),
  },
  {
    name: "aggregate-fills-empty-buckets",
    description: "Of a count, buckets XDMoD left out are 0 when the bucket list is complete and nothing is filtered or paged.",
    params: bucketsParams,
    data: bucketsData,
    args: bucketsArgs,
    expected: aggregate({
      group_by: "jobsize",
      dimension: ordered,
      categories: [
        { name: "1", value: 9 },
        { name: "2 - 4", value: 0 },
        { name: "5 - 8", value: 4 },
        { name: "> 8", value: 0 },
      ],
    }),
  },
  {
    name: "aggregate-no-fill-for-average",
    description: "An average never gets empty buckets filled with 0.",
    params: { ...bucketsParams, statistic: "avg_waitduration_hours" },
    data: bucketsData,
    args: bucketsArgs,
    expected: aggregate({
      statistic: "avg_waitduration_hours",
      group_by: "jobsize",
      measure: AVG,
      warnings: warnings("mean-of-jobs"),
      dimension: ordered,
      categories: [
        { name: "1", value: 9 },
        { name: "5 - 8", value: 4 },
      ],
    }),
  },
  {
    name: "aggregate-no-fill-incomplete-buckets",
    description: "No fill when the bucket list may be cut short.",
    params: bucketsParams,
    data: bucketsData,
    args: { ...bucketsArgs, dimensionComplete: false },
    expected: aggregate({
      group_by: "jobsize",
      dimension: ordered,
      categories: [
        { name: "1", value: 9 },
        { name: "5 - 8", value: 4 },
      ],
    }),
  },
  {
    name: "aggregate-no-fill-when-more",
    description: "No fill when more categories were left out; others_count is null as XDMoD gave no count.",
    params: bucketsParams,
    data: bucketsData,
    args: { ...bucketsArgs, hasMore: true },
    expected: aggregate({
      group_by: "jobsize",
      dimension: ordered,
      has_more: true,
      others_count: null,
      categories: [
        { name: "1", value: 9 },
        { name: "5 - 8", value: 4 },
      ],
    }),
  },
  {
    name: "aggregate-no-fill-with-offset",
    description: "No fill when the page does not start at the first bucket.",
    params: { ...bucketsParams, offset: 1 },
    data: bucketsData,
    args: bucketsArgs,
    expected: aggregate({
      group_by: "jobsize",
      dimension: ordered,
      offset: 1,
      categories: [
        { name: "1", value: 9 },
        { name: "5 - 8", value: 4 },
      ],
    }),
  },
  {
    name: "aggregate-no-fill-when-bucket-filtered",
    description: "No fill when the request filters the dimension it groups by.",
    params: { ...bucketsParams, filters: { jobsize: "1" } },
    data: bucketsData,
    args: { ...bucketsArgs, matchNotes: ["Job size: 1"], link: null },
    expected: aggregate({
      group_by: "jobsize",
      dimension: ordered,
      filters: { notes: ["Job size: 1"] },
      link: null,
      categories: [
        { name: "1", value: 9 },
        { name: "5 - 8", value: 4 },
      ],
    }),
  },
  {
    name: "aggregate-has-more-others-count",
    description: "Past the limit: has_more is true and others_count is the count XDMoD gave plus what the adapter cut.",
    params: { dataset_type: "aggregate", limit: 2 },
    data: [{ x: ["1. cluster-a", "2. cluster-b"], y: [9, 5] }],
    args: { hasMore: true, othersCount: 38 },
    expected: aggregate({
      has_more: true,
      others_count: 38,
      categories: [
        { name: "cluster-a", value: 9 },
        { name: "cluster-b", value: 5 },
      ],
    }),
  },
  {
    name: "aggregate-offset-page",
    description: "A page past the top: offset is carried and rank prefixes are stripped.",
    params: { dataset_type: "aggregate", offset: 3 },
    data: [{ x: ["4. cluster-d", "5. cluster-e"], y: [4, 3] }],
    expected: aggregate({
      offset: 3,
      categories: [
        { name: "cluster-d", value: 4 },
        { name: "cluster-e", value: 3 },
      ],
    }),
  },
  {
    name: "aggregate-incomplete-with-probe-day",
    description: "The range reaches today and the realm's data stops before it: data_through is the latest data day.",
    params: { dataset_type: "aggregate", start_date: "2026-01-01", end_date: "2026-11-09" },
    data: [{ x: ["cluster-a", "cluster-b"], y: [2, 1] }],
    args: { latestDataDay: "2026-10-01" },
    expected: aggregate({
      requested: { start: "2026-01-01", end: "2026-11-09" },
      counted: { start: "2026-01-01", end: "2026-11-09" },
      last_period_incomplete: true,
      warnings: warnings("waiting-not-counted"),
      categories: [
        { name: "cluster-a", value: 2 },
        { name: "cluster-b", value: 1 },
      ],
      data_through: "2026-10-01",
      data_through_precision: "day",
    }),
  },
  {
    name: "aggregate-probe-reaches-end",
    description: "The latest data day reaches the end asked for: no data_through.",
    params: { dataset_type: "aggregate", start_date: "2026-01-01", end_date: "2026-11-09" },
    data: [{ x: ["cluster-a", "cluster-b"], y: [2, 1] }],
    args: { latestDataDay: "2026-11-09" },
    expected: aggregate({
      requested: { start: "2026-01-01", end: "2026-11-09" },
      counted: { start: "2026-01-01", end: "2026-11-09" },
      last_period_incomplete: true,
      warnings: warnings("waiting-not-counted"),
      categories: [
        { name: "cluster-a", value: 2 },
        { name: "cluster-b", value: 1 },
      ],
    }),
  },
  {
    name: "aggregate-marks-resources-that-stop",
    description: "A category whose resource's last day is before the chart's end is marked source resource; one before the range start is not.",
    params: { dataset_type: "aggregate", start_date: "2026-10-01", end_date: "2026-11-09" },
    data: [{ x: ["cluster-a", "cluster-b", "cluster-c"], y: [3, 2, 1] }],
    args: {
      latestDataDay: "2026-11-08",
      resourceDays: { since: SINCE, days: { "cluster-a": "2026-11-08", "cluster-b": "2026-10-19", "cluster-c": "2026-09-01" } },
    },
    expected: aggregate({
      requested: { start: "2026-10-01", end: "2026-11-09" },
      counted: { start: "2026-10-01", end: "2026-11-09" },
      last_period_incomplete: true,
      warnings: warnings("waiting-not-counted"),
      categories: [
        { name: "cluster-a", value: 3 },
        { name: "cluster-b", value: 2, data_through: "2026-10-19", data_through_source: "resource" },
        { name: "cluster-c", value: 1 },
      ],
      data_through: "2026-11-08",
      data_through_precision: "day",
    }),
  },
];

mkdirSync(out, { recursive: true });
for (const c of cases) {
  const params = { ...base, ...c.params };
  const chartInfo = { description: "Jobs run", hc_jsonstore: { data: c.data } };
  const input = toBuilderInput({
    params,
    chartInfo,
    matchNotes: [],
    label: "Number of Jobs Ended",
    today: "2026-11-09",
    hasMore: false,
    link: LINK,
    ...c.args,
  });
  const fixture = { description: c.description, producers: ["ts", "py"], input, expected: c.expected };
  writeFileSync(resolve(out, `${c.name}.json`), `${JSON.stringify(fixture, null, 2)}\n`);
}
console.log(`wrote ${cases.length} fixtures to ${out}`);
