import { describe, it, expect } from "vitest";
import { toBuilderInput } from "../chart-input.js";
import type { ChartDataParams } from "../chart-input.js";

const ms = (date: string) => Date.parse(`${date}T05:00:00Z`);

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

function adapt(
  over: Partial<Omit<Parameters<typeof toBuilderInput>[0], "params">> & {
    params?: Partial<ChartDataParams>;
  } = {}
) {
  const { params, ...rest } = over;
  return toBuilderInput({
    params: { ...base, ...params },
    chartInfo: { description: "Jobs run", hc_jsonstore: { data: [] } },
    matchNotes: [],
    label: "Number of Jobs Ended",
    today: "2026-11-09",
    hasMore: false,
    link: "https://xdmod.example/chart",
    ...rest,
  });
}

describe("toBuilderInput", () => {
  it("turns epoch-millisecond period starts into dates keyed to values", () => {
    const input = adapt({
      chartInfo: {
        hc_jsonstore: {
          data: [{ name: "Anvil", x: [ms("2026-09-01"), ms("2026-11-01")], y: [5, 7] }],
        },
      },
    });
    expect(input.series).toEqual([{ name: "Anvil", values: { "2026-09-01": 5, "2026-11-01": 7 } }]);
    expect(input.categories).toBeUndefined();
  });

  it("leaves a null value out of a series", () => {
    const input = adapt({
      chartInfo: {
        hc_jsonstore: {
          data: [{ name: "A", x: [ms("2026-08-01"), ms("2026-09-01")], y: [3, null] }],
        },
      },
    });
    expect(input.series).toEqual([{ name: "A", values: { "2026-08-01": 3 } }]);
  });

  it("keeps XDMoD's rank prefixes for the builder to strip", () => {
    const input = adapt({
      chartInfo: {
        hc_jsonstore: {
          data: [
            { name: "1. NCSA DELTA GPU", x: [ms("2026-08-01")], y: [3] },
            { name: "2. NCSA DELTA CPU", x: [ms("2026-08-01")], y: [1] },
          ],
        },
      },
    });
    expect(input.series!.map((s) => s.name)).toEqual(["1. NCSA DELTA GPU", "2. NCSA DELTA CPU"]);
  });

  it("drops gap-connector traces and series with no values", () => {
    const input = adapt({
      chartInfo: {
        hc_jsonstore: {
          data: [
            { name: "Anvil", x: [ms("2026-09-01")], y: [5] },
            { name: "Anvil gap connector", x: [ms("2026-09-01")], y: [5] },
            { name: "Empty", x: [ms("2026-09-01")], y: [null] },
          ],
        },
      },
    });
    expect(input.series!.map((s) => s.name)).toEqual(["Anvil"]);
  });

  it("reads an aggregate's categories from the first trace", () => {
    const input = adapt({
      params: { dataset_type: "aggregate" },
      chartInfo: { hc_jsonstore: { data: [{ name: "m", x: ["1. A", "2. B"], y: [2, null] }] } },
    });
    expect(input.categories).toEqual([
      { name: "1. A", value: 2 },
      { name: "2. B", value: null },
    ]);
    expect(input.series).toBeUndefined();
  });

  it("carries the request, the probes and the access-mcp context", () => {
    const input = adapt({
      params: { filters: { queue: "normal" }, offset: 3 },
      matchNotes: ["queue normal"],
      latestDataDay: "2026-11-05",
      resourceDays: { since: "2026-07-13", days: { A: "2026-11-05" } },
      hasMore: true,
      othersCount: 4,
      dimensionOrder: ["1"],
      dimensionComplete: true,
    });
    expect(input).toMatchObject({
      request: {
        realm: "Jobs",
        statistic: "job_count",
        group_by: "resource",
        dataset_type: "timeseries",
        start_date: "2026-08-01",
        end_date: "2026-11-08",
        unit: "Month",
        filters_notes: ["queue normal"],
        dimension_filtered: false,
        offset: 3,
        limit: 10,
      },
      label: "Number of Jobs Ended",
      description: "Jobs run",
      today: "2026-11-09",
      has_more: true,
      others_count: 4,
      dimension_order: ["1"],
      dimension_complete: true,
      latest_data_day: "2026-11-05",
      resource_days: { since: "2026-07-13", days: { A: "2026-11-05" } },
      link: "https://xdmod.example/chart",
      time_zone: "America/New_York",
      instance: { name: "ACCESS XDMoD", url: "https://xdmod.access-ci.org" },
    });
  });

  it("says whether the request filters the dimension it groups by", () => {
    expect(adapt({ params: { filters: { resource: "Anvil" } } }).request.dimension_filtered).toBe(true);
    expect(adapt({ params: { filters: { queue: "normal" } } }).request.dimension_filtered).toBe(false);
    expect(adapt().request.dimension_filtered).toBe(false);
  });

  it("is 0 others with nothing left out, and null when there is more but no count", () => {
    expect(adapt().others_count).toBe(0);
    expect(adapt({ hasMore: true }).others_count).toBeNull();
  });

  it("throws when a series has two values for one period", () => {
    expect(() =>
      adapt({
        chartInfo: {
          hc_jsonstore: {
            data: [{ name: "A", x: [ms("2026-08-01"), ms("2026-08-01")], y: [1, 2] }],
          },
        },
      })
    ).toThrow(/two values for 2026-08-01 in A/);
  });

  it("sends a unit only when one was asked for", () => {
    expect(adapt({ params: { aggregation_unit: undefined } }).request.unit).toBeUndefined();
    expect(adapt({ params: { aggregation_unit: "Auto" } }).request.unit).toBeUndefined();
  });
});
