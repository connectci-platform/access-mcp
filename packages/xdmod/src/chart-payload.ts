import {
  measureKind,
  STATISTICS,
  type BuilderInput,
  type ChartPayload,
  type DataEndSource,
  type MeasureKind,
  type Unit,
  type Warning,
} from "@connectci/xdmod-charts";
import { toBuilderInput, type ResourceDays } from "./chart-input.js";

export { measureKind };

export const ORDERED_DIMENSIONS: ReadonlySet<string> = new Set([
  "jobsize",
  "jobwalltime",
  "jobwaittime",
  "nodecount",
  "gpu_count",
]);

function parseDate(s: string): { y: number; m: number; d: number } {
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  return { y, m, d };
}

function fmt(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function addDay(s: string): string {
  const { y, m, d } = parseDate(s);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

function periodStartOf(unit: Unit, s: string): string {
  const { y, m } = parseDate(s);
  if (unit === "Day") return s.slice(0, 10);
  if (unit === "Month") return fmt(y, m, 1);
  if (unit === "Quarter") return fmt(y, Math.floor((m - 1) / 3) * 3 + 1, 1);
  return fmt(y, 1, 1);
}

function nextPeriodStart(unit: Unit, start: string): string {
  const { y, m } = parseDate(start);
  if (unit === "Day") return addDay(start);
  const step = unit === "Month" ? 1 : unit === "Quarter" ? 3 : 12;
  const total = y * 12 + (m - 1) + step;
  return fmt(Math.floor(total / 12), (total % 12) + 1, 1);
}

function periodEnd(unit: Unit, start: string): string {
  if (unit === "Day") return start;
  const next = nextPeriodStart(unit, start);
  const { y, m, d } = parseDate(next);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

export function periodStarts(unit: Unit, start: string, end: string): string[] {
  const out: string[] = [];
  let cur = periodStartOf(unit, start);
  const last = end.slice(0, 10);
  while (cur <= last) {
    out.push(cur);
    cur = nextPeriodStart(unit, cur);
  }
  return out;
}

export function effectiveUnit(requested: string | undefined, start: string, end: string): Unit {
  if (
    requested === "Day" ||
    requested === "Month" ||
    requested === "Quarter" ||
    requested === "Year"
  ) {
    return requested;
  }
  const s = parseDate(start);
  const e = parseDate(end);
  const months = (e.y - s.y) * 12 + (e.m - s.m) + (e.d >= s.d ? 0 : -1);
  if (months < 6) return "Day";
  if (months < 120) return "Month";
  return "Quarter";
}

/** XDMoD's description is HTML; the panel wants plain text. */
export function plainDescription(html: string): string {
  return html
    .replace(/(?<![.!?:;,])\s*<br\s*\/?>\s*/gi, ". ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** XDMoD starts a description with the measure's label and a colon. */
function stripLabel(text: string, label: string): string {
  const prefix = `${label}:`;
  return label && text.toLowerCase().startsWith(prefix.toLowerCase())
    ? text.slice(prefix.length).trim()
    : text;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A period's name as people say it: Oct 1, 2026 / Oct 2026 / Q4 2026 / 2026. */
export function periodLabel(unit: Unit, start: string): string {
  const { y, m, d } = parseDate(start);
  if (unit === "Day") return `${MONTHS[m - 1]} ${d}, ${y}`;
  if (unit === "Month") return `${MONTHS[m - 1]} ${y}`;
  if (unit === "Quarter") return `Q${Math.floor((m - 1) / 3) + 1} ${y}`;
  return String(y);
}

/** The line that keeps a reader from taking a half-empty last period for a drop. */
export function partialPeriodNote(payload: ChartPayload): string | undefined {
  if (!payload.last_data_period_partial || !payload.data_through || !payload.unit) return undefined;
  const own = periodStartOf(payload.unit, payload.data_through);
  const later = payload.counted.end > periodEnd(payload.unit, own);
  const period = periodLabel(payload.unit, payload.data_through);
  // A period start isn't the day data stops: the period may be full.
  if (payload.data_through_precision !== "day") {
    return later
      ? `XDMoD has no data after ${period}, so the ${period} value may cover only part of that period. ` +
          "Don't read it as a change."
      : undefined;
  }
  return (
    `XDMoD has data only through ${periodLabel("Day", payload.data_through)}, so the ` +
    `${period} value may cover only part of that period` +
    `${later ? ", and later periods have no data yet" : ""}. Don't read it as a change.`
  );
}

/** The line that keeps a reader from taking an aggregate cut short for the whole range. */
export function aggregateDataNote(payload: ChartPayload): string | undefined {
  if (payload.dataset_type !== "aggregate" || !payload.data_through) return undefined;
  return (
    `XDMoD has data only through ${periodLabel("Day", payload.data_through)}, but the range asked for ` +
    `runs to ${periodLabel("Day", payload.requested.end)}, so these values leave out the rest of the range.`
  );
}

const MAX_LISTED_NAMES = 6;

/** "A", "A and B", "A, B and C", past six "A, B, C, D, E, F and 12 more". */
function listNames(names: string[]): string {
  if (names.length > MAX_LISTED_NAMES) {
    return `${names.slice(0, MAX_LISTED_NAMES).join(", ")} and ${names.length - MAX_LISTED_NAMES} more`;
  }
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The line that says which series or bars stop before the rest of the chart,
 * worded only as strongly as is known, with names that stop on the same date
 * together.
 */
export function earlyEndNote(payload: ChartPayload): string | undefined {
  const items =
    payload.dataset_type === "timeseries"
      ? (payload.series ?? []).map((s) => ({ ...s, precision: s.data_through_precision }))
      : (payload.categories ?? []).map((c) => ({ ...c, precision: "day" as const }));
  const groups = new Map<string, { source: DataEndSource; when: string; names: string[] }>();
  for (const i of items) {
    if (!i.data_through) continue;
    const when =
      i.precision === "period" && payload.unit
        ? periodLabel(payload.unit, i.data_through)
        : periodLabel("Day", i.data_through);
    const source = i.data_through_source ?? "series";
    const key = `${source}|${when}`;
    const group = groups.get(key) ?? { source, when, names: [] };
    group.names.push(i.name);
    groups.set(key, group);
  }
  if (groups.size === 0) return undefined;
  const text = [...groups.values()]
    .map((g) =>
      g.source === "resource"
        ? `XDMoD has no data from ${listNames(g.names)} after ${g.when}`
        : `nothing is recorded for ${listNames(g.names)} after ${g.when}`
    )
    .join("; ");
  return `${text[0].toUpperCase()}${text.slice(1)}.`;
}

/** The line that keeps a page of results past the first from reading as the first. */
export function offsetNote(payload: ChartPayload, shown: number): string | undefined {
  const offset = payload.offset ?? 0;
  if (offset <= 0 || shown === 0) return undefined;
  const first = offset + 1;
  const last = offset + shown;
  const n = offset;
  // XDMoD pages an ordered dimension in bucket order, not by value.
  return payload.dimension.ordered
    ? `These are buckets ${first} to ${last} in XDMoD's order: the first ${n} ` +
        `${n === 1 ? "is" : "are"} left out (offset ${n}).`
    : `These are ranks ${first} to ${last} by value: XDMoD's top ${n} ` +
        `${n === 1 ? "is" : "are"} left out (offset ${n}).`;
}

/** XDMoD numbers ranked names ("1. NCSA DELTA GPU"). */
function stripRank(name: string): string {
  return name.replace(/^\d+\.\s+/, "");
}

/** The warnings that apply, in the contract's order, worded for ACCESS. */
function warningsFor(payload: ChartPayload): Warning[] {
  const out: Warning[] = [];
  if (payload.realm === "Jobs" && payload.last_period_incomplete) {
    out.push({
      code: "waiting-not-counted",
      text: "Jobs still waiting aren't counted, and the last few days may be incomplete.",
    });
  }
  if (
    payload.group_by === "resource" &&
    (payload.statistic === "total_cpu_hours" || payload.statistic === "avg_cpu_hours")
  ) {
    out.push({
      code: "not-comparable-across-resources",
      text:
        "CPU hours don't allow for each resource's compute power per core, so they aren't " +
        "comparable across resources. ACE measures are.",
    });
  }
  if (payload.statistic.startsWith("avg_")) {
    out.push({
      code: "mean-of-jobs",
      text: "This is an average per job, so a few long jobs can pull it up.",
    });
  }
  return out;
}

/** Builds the payload from XDMoD's already-fetched, already-trimmed answers, by rules/README.md. */
export function buildFromInput(input: BuilderInput): ChartPayload {
  const { request, label, today, dimension_order: dimensionOrder } = input;
  const kind = measureKind(request.statistic);
  const requested = { start: request.start_date, end: request.end_date };
  const unitOfMeasure = STATISTICS[request.statistic]?.unit;
  const hasMore = input.has_more;

  const payload: ChartPayload = {
    version: 1,
    realm: request.realm,
    statistic: request.statistic,
    group_by: request.group_by,
    dataset_type: request.dataset_type,
    requested,
    counted: { ...requested },
    last_period_incomplete: false,
    measure: {
      label,
      description: stripLabel(plainDescription(input.description), label),
      kind,
      missing: kind === "total" ? "zero" : "gap",
      ...(unitOfMeasure ? { unit: unitOfMeasure } : {}),
    },
    dimension: { name: request.group_by, ordered: ORDERED_DIMENSIONS.has(request.group_by) },
    filters: { notes: request.filters_notes },
    data_through: null,
    data_through_precision: null,
    last_data_period_partial: false,
    has_more: hasMore,
    others_count: input.others_count === undefined ? (hasMore ? null : 0) : input.others_count,
    ranked_by: "value",
    offset: request.offset,
    link: input.link,
    source: "XDMoD",
    retrieved: today,
  };
  if (input.time_zone) payload.time_basis = { zone: input.time_zone };
  if (input.instance) payload.instance = input.instance;

  if (request.dataset_type === "timeseries") {
    const unit = effectiveUnit(request.unit, request.start_date, request.end_date);
    const starts = periodStarts(unit, request.start_date, request.end_date);
    if (starts.length === 0) {
      throw new Error(`No periods between ${request.start_date} and ${request.end_date}`);
    }
    const grid = new Set(starts);
    payload.unit = unit;
    payload.series = (input.series ?? []).map((s) => {
      for (const start of Object.keys(s.values)) {
        if (!grid.has(start)) throw new Error(`XDMoD periods don't match the ${unit} grid`);
      }
      return {
        name: stripRank(s.name),
        points: starts.map((start) => ({ start, value: s.values[start] ?? null })),
      };
    });
    for (const start of starts) {
      if (payload.series.some((sr) => sr.points.find((pt) => pt.start === start)?.value != null)) {
        payload.data_through = start;
      }
    }
    payload.counted = { start: starts[0], end: periodEnd(unit, starts[starts.length - 1]) };
    const probe = input.latest_data_day;
    let fromProbe = false;
    // The series' own last period wins. The realm-wide day only sharpens it
    // when it falls inside that same period.
    if (
      probe &&
      payload.data_through != null &&
      probe >= payload.data_through &&
      probe <= periodEnd(unit, periodStartOf(unit, payload.data_through))
    ) {
      payload.data_through = probe;
      fromProbe = true;
    }
    if (payload.data_through != null) {
      payload.data_through_precision = unit === "Day" || fromProbe ? "day" : "period";
      const own = periodStartOf(unit, payload.data_through);
      const laterEmpty = starts[starts.length - 1] > own;
      const cutShort = fromProbe && payload.data_through < periodEnd(unit, own);
      payload.last_data_period_partial = laterEmpty || cutShort;
    }
    payload.last_period_incomplete = payload.counted.end >= today;
    markEarlySeries(payload, unit, kind, resourceDaysFor(request.group_by, input.resource_days));
  } else {
    let categories: NonNullable<ChartPayload["categories"]> = (input.categories ?? []).map((c) => ({
      name: stripRank(c.name),
      value: c.value,
    }));
    if (dimensionOrder && dimensionOrder.length > 0 && payload.dimension.ordered) {
      // XDMoD leaves out a bucket with no jobs. Of a count or total, that
      // bucket is 0, so it is shown, but only when every bucket came back and
      // none was filtered or paged away.
      const fill =
        input.dimension_complete &&
        kind === "total" &&
        categories.length > 0 &&
        !hasMore &&
        request.offset === 0 &&
        !request.dimension_filtered;
      if (fill) {
        const have = new Set(categories.map((c) => c.name));
        for (const name of dimensionOrder) {
          if (!have.has(name)) categories.push({ name, value: 0 });
        }
      }
      const rank = (name: string) => {
        const i = dimensionOrder.indexOf(name);
        return i === -1 ? dimensionOrder.length : i;
      };
      categories = categories
        .map((c, i) => ({ c, i }))
        .sort((a, b) => rank(a.c.name) - rank(b.c.name) || a.i - b.i)
        .map(({ c }) => c);
    }
    payload.categories = categories;
    // An aggregate has no periods to read the end of data from, so the realm's
    // latest data day says whether XDMoD's data reaches the end asked for.
    payload.last_period_incomplete = requested.end.slice(0, 10) >= today;
    const probe = input.latest_data_day;
    if (probe && probe < requested.end.slice(0, 10)) {
      payload.data_through = probe;
      payload.data_through_precision = "day";
    }
    const probed = resourceDaysFor(request.group_by, input.resource_days);
    if (probed) {
      const end = payload.data_through ?? requested.end.slice(0, 10);
      for (const c of categories) {
        const day = probed.days[c.name];
        if (day && day < end && day >= requested.start.slice(0, 10)) {
          c.data_through = day;
          c.data_through_source = "resource";
        }
      }
    }
  }
  payload.warnings = warningsFor(payload);
  return payload;
}

/** The existing hc_jsonstore entry point: the adapter, then the shared builder. */
export function buildChartPayload(input: Parameters<typeof toBuilderInput>[0]): ChartPayload {
  return buildFromInput(toBuilderInput(input));
}

/** Per-resource days apply only when the chart's series or bars are resources. */
function resourceDaysFor(
  groupBy: string,
  probed: ResourceDays | null | undefined
): ResourceDays | null | undefined {
  return groupBy === "resource" ? probed : undefined;
}

/**
 * Settles what each series' trailing empty periods mean. Of a count or
 * total by resource, a period with nothing in it is 0 up to that resource's
 * last day, which the probe knows. Any other series that stops early keeps
 * its gaps and is marked, worded only as strongly as is known. An average's
 * empty periods stay gaps.
 *
 * `probed` is undefined when the series aren't resources, and null when they
 * are but the per-resource probe failed.
 */
function markEarlySeries(
  payload: ChartPayload,
  unit: Unit,
  kind: MeasureKind,
  probed: ResourceDays | null | undefined
): void {
  if (payload.data_through == null) return;
  const chartPeriod = periodStartOf(unit, payload.data_through);
  const chartEnd =
    payload.data_through_precision === "day" ? payload.data_through : periodEnd(unit, chartPeriod);
  // Only trailing periods: earlier empty ones already read as 0 to the client.
  const fillThrough = (points: { start: string; value: number | null }[], from: number, lastStart: string) => {
    if (kind !== "total") return;
    for (let i = from + 1; i < points.length && points[i].start <= lastStart; i++) points[i].value = 0;
  };
  for (const s of payload.series ?? []) {
    let last = -1;
    s.points.forEach((p, i) => {
      if (p.value !== null) last = i;
    });
    if (last === -1) continue;
    const own = s.points[last].start;
    const ownEnd = periodEnd(unit, own);
    if (probed === undefined) {
      // Not resources: the chart's data end comes from its newest series, and
      // a resource behind this one may stop earlier (Anvil's queues), so its
      // empty periods stay gaps and are said only as nothing recorded.
      if (own < chartPeriod) {
        s.data_through = own;
        s.data_through_precision = unit === "Day" ? "day" : "period";
        s.data_through_source = "series";
      }
      continue;
    }
    const day = probed?.days[s.name];
    if (probed && day && day >= own) {
      // The resource has data through `day`: empty periods up to it are 0.
      fillThrough(s.points, last, periodStartOf(unit, day < chartEnd ? day : chartEnd));
      if (day < chartEnd) {
        s.data_through = day;
        s.data_through_precision = "day";
        s.data_through_source = "resource";
      }
      continue;
    }
    if (own >= chartPeriod) continue;
    s.data_through = own;
    s.data_through_precision = unit === "Day" ? "day" : "period";
    // Absent from a probe that covers the end of its last period, the
    // resource has had no data since; otherwise why it stops is unknown.
    s.data_through_source = probed && !day && ownEnd >= dayBefore(probed.since) ? "resource" : "series";
  }
}

function dayBefore(s: string): string {
  const { y, m, d } = parseDate(s);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}
