import type { BuilderInput, Unit } from "@connectci/xdmod-charts";

/** Each resource's last day with data, from a probe of the days since `since`. */
export type ResourceDays = NonNullable<BuilderInput["resource_days"]>;

export interface ChartDataParams {
  realm: string;
  group_by: string;
  statistic: string;
  start_date: string;
  end_date: string;
  dataset_type: string;
  display_type?: string;
  combine_type?: string;
  limit?: number;
  offset?: number;
  log_scale?: string;
  aggregation_unit?: string;
  filters?: Record<string, string | string[]>;
}

export interface ChartInfo {
  description?: string;
  chart_title?: string;
  group_description?: string;
  hc_jsonstore?: { data?: { name?: string; x?: unknown[]; y?: unknown[] }[] };
  [key: string]: unknown;
}

/** XDMoD's own clock: period starts are local midnight on the US East Coast. */
export const XDMOD_TIME_ZONE = "America/New_York";
export const ACCESS_XDMOD_INSTANCE = { name: "ACCESS XDMoD", url: "https://xdmod.access-ci.org" };

const UNITS: readonly string[] = ["Day", "Month", "Quarter", "Year"];

export const isGapConnector = (name: string) => name.toLowerCase().includes("gap connector");

/**
 * Each average's per-period denominator, by realm: the statistic that counts
 * what it divides by. Source: XDMoD 11's statistic definitions,
 * /etc/xdmod/datawarehouse.d/ref/Jobs-statistics.json, where each average is
 * COALESCE(SUM(x) / SUM(<denominator>), 0), so a period with nothing to
 * average comes back as 0 and only the denominator tells it from a real 0.
 * The same map as xdmod-mcp's DENOMINATORS (src/xdmod_mcp/chart_input.py).
 * An average not listed keeps XDMoD's values as sent.
 */
export const DENOMINATORS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  Jobs: {
    avg_waitduration_hours: "started_job_count",
    avg_wallduration_hours: "running_job_count",
    avg_cpu_hours: "running_job_count",
    avg_gpu_hours: "running_job_count",
    avg_node_hours: "running_job_count",
    avg_processors: "running_job_count",
    avg_gpus: "running_job_count",
    avg_job_size_weighted_by_cpu_hours: "total_cpu_hours",
    avg_job_size_weighted_by_gpu_hours: "total_gpu_hours",
  },
};

export const denominatorOf = (realm: string, statistic: string): string | undefined =>
  DENOMINATORS[realm]?.[statistic];

const RANK = /^[0-9]+\.\s+/;
const unranked = (name: unknown) => String(name ?? "").replace(RANK, "");

/**
 * The average's chart with a null wherever its denominator, fetched with the
 * same request, counted nothing: a period of a timeseries, or a group of an
 * aggregate. Names are matched without XDMoD's rank prefixes, since the
 * denominator is ranked by its own values. A group the denominator's answer
 * doesn't name keeps its value; within a named timeseries, a period it has no
 * value for counted nothing.
 */
export function gapUncounted(average: ChartInfo, counts: ChartInfo, timeseries: boolean): ChartInfo {
  const store = average.hc_jsonstore;
  const traces = store?.data;
  const countTraces = counts.hc_jsonstore?.data ?? [];
  if (!store || !traces) return average;
  if (timeseries) {
    const byName = new Map<string, Map<string, unknown>>();
    for (const t of countTraces) {
      if (!t.name || isGapConnector(t.name)) continue;
      const xs = t.x ?? [];
      const ys = t.y ?? [];
      byName.set(unranked(t.name), new Map(xs.map((x, i) => [xToDate(x, i), ys[i]])));
    }
    const data = traces.map((t) => {
      const count = t.name ? byName.get(unranked(t.name)) : undefined;
      if (!count || !t.y) return t;
      const xs = t.x ?? [];
      const y = t.y.map((v, i) => (typeof v === "number" && !(Number(count.get(xToDate(xs[i], i)) ?? 0) > 0) ? null : v));
      return { ...t, y };
    });
    return { ...average, hc_jsonstore: { ...store, data } };
  }
  const trace = traces[0];
  const countTrace = countTraces[0];
  if (!trace?.x || !trace.y || !countTrace?.x) return average;
  const countYs = countTrace.y ?? [];
  const byName = new Map(countTrace.x.map((x, i) => [unranked(x), countYs[i]]));
  const y = trace.y.map((v, i) => {
    const name = unranked(trace.x![i]);
    if (typeof v !== "number" || !byName.has(name)) return v;
    return Number(byName.get(name) ?? 0) > 0 ? v : null;
  });
  return { ...average, hc_jsonstore: { ...store, data: [{ ...trace, y }, ...traces.slice(1)] } };
}

/**
 * Pairs a timeseries trace's period starts with its values, dropping gaps.
 * XDMoD sends each start as epoch milliseconds at local midnight on the
 * US East Coast, so the UTC date is the period's calendar date.
 */
export function timeseriesPoints(series: {
  x?: unknown[];
  y?: unknown[];
}): { start: string; value: number }[] {
  const xs = series.x ?? [];
  const ys = series.y ?? [];
  const points: { start: string; value: number }[] = [];
  for (let i = 0; i < ys.length; i++) {
    const value = ys[i];
    if (typeof value !== "number") continue;
    points.push({ start: xToDate(xs[i], i), value });
  }
  return points;
}

function xToDate(x: unknown, i: number): string {
  return typeof x === "number"
    ? new Date(x).toISOString().slice(0, 10)
    : String(x ?? `period ${i + 1}`);
}

/**
 * The hc_jsonstore adapter: turns XDMoD's chart (epoch-millisecond period
 * starts, rank-prefixed names, gap-connector traces) into the shared
 * BuilderInput. `chartInfo` must already have been through trimToLimit (in
 * index.ts, which the text output also needs), which applied the limit and
 * worked out `hasMore` and `othersCount`; this does not apply the limit. It
 * does drop gap connectors and series with no values, so a raw chart without
 * a limit also converts.
 */
export function toBuilderInput(input: {
  params: ChartDataParams;
  chartInfo: ChartInfo;
  matchNotes: string[];
  label: string;
  today: string;
  hasMore: boolean;
  /** Series or categories left out past the limit; null when XDMoD didn't say. */
  othersCount?: number | null;
  dimensionOrder?: string[];
  /** dimensionOrder lists every value XDMoD has for the dimension. */
  dimensionComplete?: boolean;
  /** The latest day XDMoD holds data for in this realm, when known. */
  latestDataDay?: string | null;
  /** The latest day each resource has data for, by name, when known. */
  resourceDays?: ResourceDays | null;
  /** Null when the public portal can't open this chart, as with filters. */
  link: string | null;
}): BuilderInput {
  const { params, chartInfo } = input;
  const traces = chartInfo.hc_jsonstore?.data ?? [];
  const timeseries = params.dataset_type === "timeseries";

  const out: BuilderInput = {
    request: {
      realm: params.realm,
      statistic: params.statistic,
      group_by: params.group_by,
      dataset_type: timeseries ? "timeseries" : "aggregate",
      start_date: params.start_date,
      end_date: params.end_date,
      filters_notes: input.matchNotes,
      dimension_filtered: params.filters?.[params.group_by] !== undefined,
      offset: params.offset ?? 0,
      limit: params.limit ?? 0,
    },
    label: input.label,
    description: chartInfo.description ?? "",
    today: input.today,
    others_count: input.othersCount === undefined ? (input.hasMore ? null : 0) : input.othersCount,
    has_more: input.hasMore,
    latest_data_day: input.latestDataDay ?? null,
    resource_days: input.resourceDays ?? null,
    link: input.link,
    time_zone: XDMOD_TIME_ZONE,
    instance: ACCESS_XDMOD_INSTANCE,
  };
  if (params.aggregation_unit && UNITS.includes(params.aggregation_unit)) {
    out.request.unit = params.aggregation_unit as Unit;
  }
  if (input.dimensionOrder) out.dimension_order = input.dimensionOrder;
  if (input.dimensionComplete !== undefined) out.dimension_complete = input.dimensionComplete;

  if (timeseries) {
    out.series = [];
    for (const t of traces) {
      if (!t.name || isGapConnector(t.name)) continue;
      const points = timeseriesPoints(t);
      if (points.length === 0) continue;
      const values: Record<string, number> = {};
      for (const p of points) {
        if (p.start in values) {
          throw new Error(`XDMoD sent two values for ${p.start} in ${t.name}`);
        }
        values[p.start] = p.value;
      }
      out.series.push({ name: t.name, values });
    }
  } else {
    const trace = traces[0];
    const ys = trace?.y ?? [];
    out.categories = (trace?.x ?? []).map((x, i) => ({
      name: String(x),
      value: typeof ys[i] === "number" ? (ys[i] as number) : null,
    }));
  }
  if (params.limit === undefined) out.request.limit = (out.series ?? out.categories)!.length;
  return out;
}
