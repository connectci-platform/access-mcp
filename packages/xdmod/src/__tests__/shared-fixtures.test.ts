import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { ChartFixture } from "@connectci/xdmod-charts";
import { buildFromInput } from "../chart-payload.js";

const require = createRequire(import.meta.url);
const dir = join(dirname(require.resolve("@connectci/xdmod-charts")), "..", "fixtures");
const fixtures = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => ({ f, fx: JSON.parse(readFileSync(join(dir, f), "utf8")) as ChartFixture }))
  .filter(({ fx }) => fx.producers.includes("ts"));

/** fixtures/README.md: deep equality, except warnings compare by code only. */
function comparable(payload: object) {
  const { warnings, ...rest } = payload as { warnings?: { code: string }[] };
  return { ...rest, warningCodes: warnings?.map((w) => w.code) };
}

describe("shared fixtures", () => {
  it("there is at least one fixture for ts", () => {
    expect(fixtures.length).toBeGreaterThan(0);
  });

  it.each(fixtures.map(({ f, fx }) => [f, fx] as const))(
    "every shared fixture for ts builds to its expected payload: %s",
    (_name, fx) => {
      expect(comparable(buildFromInput(fx.input))).toEqual(comparable(fx.expected));
    }
  );
});
