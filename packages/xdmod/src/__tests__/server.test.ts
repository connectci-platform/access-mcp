import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import { MAX_SERIES } from "@connectci/xdmod-charts";

const require = createRequire(import.meta.url);
const { version } = require("../../package.json");

// Mock fetch globally
const mockFetch = vi.fn();
const { mockGetRequestContext } = vi.hoisted(() => ({
  mockGetRequestContext: vi.fn(() => ({ includeStructuredContent: true }) as { includeStructuredContent?: boolean } | undefined),
}));
vi.stubGlobal("fetch", mockFetch);

// Prevent process.exit from killing vitest
vi.spyOn(process, "exit").mockImplementation((() => {}) as never);

// Mock the base server — include start() so main() doesn't crash
vi.mock("@access-mcp/shared", async (importOriginal) => {
  // The real helpers, so the tests exercise the actual 4xx-only rule and log shape.
  const actual = await importOriginal<typeof import("@access-mcp/shared")>();
  return {
  callerSafeUpstreamError: actual.callerSafeUpstreamError,
  logUpstreamFailure: actual.logUpstreamFailure,
  // The agent's /tools calls ask for structuredContent; tests that check the
  // other callers override this.
  getRequestContext: mockGetRequestContext,
  BaseAccessServer: class MockBaseAccessServer {
    constructor(
      public serverName: string,
      public version: string,
      public baseURL?: string
    ) {}
    httpClient = { get: vi.fn() };
    logger = actual.createLogger("test-xdmod");
    async start() {}
  },
  handleApiError: vi.fn((error: unknown) =>
    error instanceof Error ? error.message : "Unknown error"
  ),
  };
});

// Sample menu data matching XDMoD API response format
const SAMPLE_MENU_DATA = [
  { text: "by Resource", realm: "Jobs", group_by: "resource", node_type: "group_by" },
  { text: "by Person", realm: "Jobs", group_by: "person", node_type: "group_by" },
  { text: "by PI", realm: "Jobs", group_by: "pi", node_type: "group_by" },
  { text: "by Institution", realm: "Jobs", group_by: "institution", node_type: "group_by" },
  { text: "by Resource", realm: "SUPREMM", group_by: "resource", node_type: "group_by" },
  { text: "by Person", realm: "SUPREMM", group_by: "person", node_type: "group_by" },
  { text: "by Resource", realm: "Cloud", group_by: "resource", node_type: "group_by" },
];

const SAMPLE_DIMENSION_VALUES = {
  totalCount: 3,
  data: [
    { id: "delta.ncsa.xsede.org", name: "Delta", short_name: "Delta" },
    { id: "bridges2.psc.xsede.org", name: "Bridges-2", short_name: "Bridges-2" },
    { id: "expanse.sdsc.xsede.org", name: "Expanse", short_name: "Expanse" },
  ],
};

const SAMPLE_CHART_DATA = {
  data: [
    {
      chart_title: "Total CPU Hours",
      group_description: "All Jobs",
      description: "CPU usage over time",
    },
  ],
};

// Helper: create a mock Response
function mockResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    statusText: ok ? "OK" : "Error",
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
    arrayBuffer: async () => new ArrayBuffer(0),
    headers: new Headers(),
  } as Response;
}

// Helper to extract text from CallToolResult content
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getText(result: { content: any[] }): string {
  const item = result.content[0];
  return item.text ?? "";
}

// Import the server class (after mocks are in place)
import type { ChartPayload } from "@connectci/xdmod-charts";

const { XDMoDMetricsServer } = await import("../index.js");

describe("XDMoDMetricsServer", () => {
  let server: InstanceType<typeof XDMoDMetricsServer>;

  beforeEach(() => {
    vi.clearAllMocks();
    server = new XDMoDMetricsServer();
    // Clear the menu cache between tests
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (server as any).menuCache = null;
    // The probe for XDMoD's latest day has its own tests.
    server["latestDataDay"] = async () => null;
    server["resourceDataDays"] = async () => null;
  });

  describe("basic configuration", () => {
    test("should be instantiable", () => {
      expect(server).toBeDefined();
      expect(server).toBeInstanceOf(XDMoDMetricsServer);
    });

    test("should have correct server name", () => {
      expect(server["serverName"]).toBe("xdmod");
    });

    test("should have correct version", () => {
      expect(server["version"]).toBe(version);
    });

    test("should have correct base URL", () => {
      expect(server["baseURL"]).toBe("https://xdmod.access-ci.org");
    });
  });

  describe("getTools()", () => {
    test("should return 6 tools", () => {
      const tools = server["getTools"]();
      expect(tools).toHaveLength(6);
    });

    test("filters examples fit the filters schema", () => {
      type Filters = { description: string; additionalProperties: unknown };
      const withFilters = server["getTools"]().filter(
        (t: { inputSchema: { properties?: Record<string, unknown> } }) => t.inputSchema.properties?.filters,
      );
      expect(withFilters.map((t: { name: string }) => t.name)).toEqual(["get_chart_data", "get_chart_image"]);
      for (const tool of withFilters) {
        const filters = tool.inputSchema.properties?.filters as Filters;
        expect(filters.additionalProperties).toEqual({
          anyOf: [{ type: "string" }, { type: "array", items: { type: "string" }, minItems: 1 }],
        });
        const examples = filters.description.match(/\{[^{}]*\}/g) ?? [];
        expect(examples.length, tool.name).toBeGreaterThan(1);
        for (const example of examples) {
          for (const value of Object.values(JSON.parse(example))) {
            const ok = typeof value === "string" || (Array.isArray(value) && value.every((v) => typeof v === "string"));
            expect(ok, `${tool.name}: ${example}`).toBe(true);
          }
        }
      }
    });

    test("should include chart tools", () => {
      const tools = server["getTools"]();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const names = tools.map((t: any) => t.name);
      expect(names).toContain("get_chart_data");
      expect(names).toContain("get_chart_image");
      expect(names).toContain("get_chart_link");
    });

    test("should include discovery tools", () => {
      const tools = server["getTools"]();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const names = tools.map((t: any) => t.name);
      expect(names).toContain("describe_realms");
      expect(names).toContain("describe_fields");
      expect(names).toContain("get_dimension_values");
    });

    test("describe_realms should require no parameters", () => {
      const tools = server["getTools"]();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const tool = tools.find((t: any) => t.name === "describe_realms");
      expect(tool?.inputSchema.required).toEqual([]);
    });

    test("describe_fields should require realm parameter", () => {
      const tools = server["getTools"]();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const tool = tools.find((t: any) => t.name === "describe_fields");
      expect(tool?.inputSchema.required).toEqual(["realm"]);
    });

    test("get_dimension_values should require realm and dimension", () => {
      const tools = server["getTools"]();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const tool = tools.find((t: any) => t.name === "get_dimension_values");
      expect(tool?.inputSchema.required).toEqual(["realm", "dimension"]);
    });
  });

  describe("handleToolCall()", () => {
    test("should throw on unknown tool", async () => {
      await expect(
        server["handleToolCall"]({
          method: "tools/call",
          params: { name: "nonexistent_tool", arguments: {} },
        })
      ).rejects.toThrow("Unknown tool: nonexistent_tool");
    });
  });

  describe("fetchMenus()", () => {
    test("should call XDMoD API with correct parameters", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse({ data: SAMPLE_MENU_DATA }));

      await server["fetchMenus"]();

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [url, options] = mockFetch.mock.calls[0];
      expect(url).toBe("https://xdmod.access-ci.org/controllers/user_interface.php");
      expect(options.method).toBe("POST");

      const body = options.body as URLSearchParams;
      expect(body.get("operation")).toBe("get_menus");
      expect(body.get("public_user")).toBe("true");
      expect(body.get("node")).toBe("category_");
    });

    test("should cache menu results", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse({ data: SAMPLE_MENU_DATA }));

      const first = await server["fetchMenus"]();
      const second = await server["fetchMenus"]();

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(first).toEqual(second);
    });

    test("should refresh cache after TTL expires", async () => {
      mockFetch.mockResolvedValue(mockResponse({ data: SAMPLE_MENU_DATA }));

      await server["fetchMenus"]();

      // Simulate expired cache
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (server as any).menuCache.timestamp = Date.now() - 1000 * 60 * 31;

      await server["fetchMenus"]();

      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    test("should throw on API error", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse(null, false, 500));

      await expect(server["fetchMenus"]()).rejects.toThrow(
        "Failed to fetch XDMoD menus: HTTP 500"
      );
    });

    test("should handle response without data wrapper", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse(SAMPLE_MENU_DATA));

      const result = await server["fetchMenus"]();
      expect(result).toEqual(SAMPLE_MENU_DATA);
    });
  });

  describe("describe_realms tool", () => {
    test("should list realms from API and static reference", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse({ data: SAMPLE_MENU_DATA }));

      const result = await server["handleToolCall"]({
        method: "tools/call",
        params: { name: "describe_realms", arguments: {} },
      });

      const text = getText(result);
      expect(text).toContain("Jobs");
      expect(text).toContain("SUPREMM");
      expect(text).toContain("Cloud");
      expect(text).toContain("Storage");
      expect(text).toContain("reference only");
    });

    test("should include dimension and statistics counts", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse({ data: SAMPLE_MENU_DATA }));

      const result = await server["handleToolCall"]({
        method: "tools/call",
        params: { name: "describe_realms", arguments: {} },
      });

      const text = getText(result);
      expect(text).toContain("Dimensions");
      expect(text).toContain("Statistics");
    });

    test("should propagate API errors", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse(null, false, 500));

      await expect(
        server["handleToolCall"]({
          method: "tools/call",
          params: { name: "describe_realms", arguments: {} },
        })
      ).rejects.toThrow("Failed to describe realms");
    });
  });

  describe("describe_fields tool", () => {
    test("should return dimensions and statistics for Jobs realm", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse({ data: SAMPLE_MENU_DATA }));

      const result = await server["handleToolCall"]({
        method: "tools/call",
        params: { name: "describe_fields", arguments: { realm: "Jobs" } },
      });

      const text = getText(result);
      expect(text).toContain("resource");
      expect(text).toContain("person");
      expect(text).toContain("pi");
      expect(text).toContain("institution");
      expect(text).toContain("total_cpu_hours");
      expect(text).toContain("job_count");
      expect(text).toContain("CPU Hours: Total");
    });

    test("should return SUPREMM statistics", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse({ data: SAMPLE_MENU_DATA }));

      const result = await server["handleToolCall"]({
        method: "tools/call",
        params: { name: "describe_fields", arguments: { realm: "SUPREMM" } },
      });

      const text = getText(result);
      expect(text).toContain("gpu_time");
      expect(text).toContain("GPU Hours: Total");
      expect(text).toContain("avg_su");
    });

    test("should return error for unknown realm", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse({ data: SAMPLE_MENU_DATA }));

      const result = await server["handleToolCall"]({
        method: "tools/call",
        params: { name: "describe_fields", arguments: { realm: "FakeRealm" } },
      });

      const text = getText(result);
      expect(text).toContain("not found");
      expect(text).toContain("Available realms");
    });

    test("should use static data when realm has no API entries", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse({ data: SAMPLE_MENU_DATA }));

      const result = await server["handleToolCall"]({
        method: "tools/call",
        params: { name: "describe_fields", arguments: { realm: "Storage" } },
      });

      const text = getText(result);
      expect(text).toContain("Storage");
      expect(text).toContain("avg_logical_usage");
    });

    test("should deduplicate dimension entries", async () => {
      const dupeMenus = [
        { realm: "Jobs", group_by: "resource", text: "By Resource", id: "resource" },
        { realm: "Jobs", group_by: "resource", text: "By Resource (dup)", id: "resource" },
      ];
      mockFetch.mockResolvedValueOnce(mockResponse({ data: dupeMenus }));

      const result = await server["handleToolCall"]({
        method: "tools/call",
        params: { name: "describe_fields", arguments: { realm: "Jobs" } },
      });

      const text = getText(result);
      const matches = text.match(/`resource`/g);
      expect(matches).toHaveLength(1);
    });
  });

  describe("get_dimension_values tool", () => {
    test("should call metric_explorer API with correct parameters", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse(SAMPLE_DIMENSION_VALUES));

      await server["handleToolCall"]({
        method: "tools/call",
        params: {
          name: "get_dimension_values",
          arguments: { realm: "Jobs", dimension: "resource" },
        },
      });

      const [url, options] = mockFetch.mock.calls[0];
      expect(url).toBe("https://xdmod.access-ci.org/controllers/metric_explorer.php");
      expect(options.method).toBe("POST");

      const body = options.body as URLSearchParams;
      expect(body.get("operation")).toBe("get_dimension");
      expect(body.get("public_user")).toBe("true");
      expect(body.get("realm")).toBe("Jobs");
      expect(body.get("dimension_id")).toBe("resource");
      expect(body.get("limit")).toBe("200");
    });

    test("does not show a non-JSON 200 body's parse error", async () => {
      const res = mockResponse(null);
      res.json = async () => {
        throw new SyntaxError("Unexpected token '<', \"<html>SELECT * FROM x\" is not valid JSON");
      };
      mockFetch.mockResolvedValueOnce(res);
      const msg = await server["handleToolCall"]({
        method: "tools/call",
        params: { name: "get_dimension_values", arguments: { realm: "Jobs", dimension: "resource" } },
      }).then(
        (r) => (r.content[0] as { text: string }).text,
        (e: Error) => e.message
      );
      expect(msg).toContain("XDMoD returned an unreadable response");
      expect(msg).not.toContain("SELECT");
    });

    test("should format dimension values in response", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse(SAMPLE_DIMENSION_VALUES));

      const result = await server["handleToolCall"]({
        method: "tools/call",
        params: {
          name: "get_dimension_values",
          arguments: { realm: "Jobs", dimension: "resource" },
        },
      });

      const text = getText(result);
      expect(text).toContain("Delta");
      expect(text).toContain("Bridges-2");
      expect(text).toContain("Expanse");
      expect(text).toContain("3 total");
    });

    test("should use custom limit parameter", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse(SAMPLE_DIMENSION_VALUES));

      await server["handleToolCall"]({
        method: "tools/call",
        params: {
          name: "get_dimension_values",
          arguments: { realm: "Jobs", dimension: "resource", limit: 50 },
        },
      });

      const body = mockFetch.mock.calls[0][1].body as URLSearchParams;
      expect(body.get("limit")).toBe("50");
    });

    test("should show truncation message when more values exist", async () => {
      const manyValues = {
        totalCount: 500,
        data: [
          { id: "1", name: "Resource A" },
          { id: "2", name: "Resource B" },
        ],
      };
      mockFetch.mockResolvedValueOnce(mockResponse(manyValues));

      const result = await server["handleToolCall"]({
        method: "tools/call",
        params: {
          name: "get_dimension_values",
          arguments: { realm: "Jobs", dimension: "resource" },
        },
      });

      const text = getText(result);
      expect(text).toContain("498 more");
    });

    test("should handle empty dimension values", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse({ totalCount: 0, data: [] }));

      const result = await server["handleToolCall"]({
        method: "tools/call",
        params: {
          name: "get_dimension_values",
          arguments: { realm: "Jobs", dimension: "nonexistent" },
        },
      });

      const text = getText(result);
      expect(text).toContain("No values found");
    });

    test("should throw on API error", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse(null, false, 500));

      await expect(
        server["handleToolCall"]({
          method: "tools/call",
          params: {
            name: "get_dimension_values",
            arguments: { realm: "Jobs", dimension: "resource" },
          },
        })
      ).rejects.toThrow("Failed to get dimension values");
    });
  });

  describe("get_chart_data tool", () => {
    describe("filter matches", () => {
      const dimension = (names: string[]) => ({
        ok: true,
        json: () =>
          Promise.resolve({ data: names.map((name, i) => ({ id: String(i + 1), name })) }),
      });
      const chart = {
        ok: true,
        json: () =>
          Promise.resolve({
            success: true,
            data: [{ hc_jsonstore: { data: [{ name: "ACCESS", x: ["ACCESS"], y: [5] }] } }],
          }),
      };
      const call = (resource: string | string[]) =>
        server["handleToolCall"]({
          method: "tools/call",
          params: {
            name: "get_chart_data",
            arguments: {
              realm: "Jobs",
              group_by: "none",
              statistic: "total_cpu_hours",
              start_date: "2026-01-01",
              end_date: "2026-01-31",
              dataset_type: "aggregate",
              filters: { resource },
            },
          },
        });

      beforeEach(() => {
        mockFetch.mockReset();
      });

      test("should send every id when the filter is a list", async () => {
        mockFetch
          .mockResolvedValueOnce(dimension(["NCSA DELTA CPU", "Anvil CPU", "Expanse"]))
          .mockResolvedValueOnce(dimension(["NCSA DELTA CPU", "Anvil CPU", "Expanse"]))
          .mockResolvedValueOnce(chart);

        await call(["NCSA DELTA CPU", "Expanse"]);
        const body = mockFetch.mock.calls[2][1].body as URLSearchParams;
        expect(body.get("resource_filter")).toBe("1,3");
      });

      test("should send each id once when list entries overlap", async () => {
        const names = ["NCSA DELTA CPU", "NCSA DELTA GPU", "Expanse"];
        mockFetch
          .mockResolvedValueOnce(dimension(names))
          .mockResolvedValueOnce(dimension(names))
          .mockResolvedValueOnce(chart);

        await call(["Delta", "NCSA DELTA CPU"]);
        const body = mockFetch.mock.calls[2][1].body as URLSearchParams;
        expect(body.get("resource_filter")).toBe("1,2");
      });

      test("should say which resources a partial name included", async () => {
        mockFetch
          .mockResolvedValueOnce(dimension(["NCSA DELTA CPU", "NCSA DELTA GPU", "NCSA DeltaAI", "Expanse"]))
          .mockResolvedValueOnce(chart);

        const result = await call("Delta");
        const text = (result.content[0] as { text: string }).text;

        expect(text).toContain('resource "Delta" included NCSA DELTA CPU, NCSA DELTA GPU, NCSA DeltaAI');
        expect(mockFetch.mock.calls[1][1].body.get("resource_filter")).toBe("1,2,3");
      });

      const payload = (result: unknown) =>
        (result as { structuredContent?: { chart: ChartPayload } }).structuredContent?.chart;
      const textOf = (result: unknown) => (result as { content: { text: string }[] }).content[0].text;

      test("an exact match says what the chart was filtered to and names the bar after it", async () => {
        mockFetch.mockResolvedValueOnce(dimension(["Expanse", "Expanse GPU"])).mockResolvedValueOnce(chart);

        const result = await call("Expanse");

        expect(textOf(result)).not.toContain("included");
        expect(textOf(result)).toContain("**Filtered to:** resource Expanse");
        expect(payload(result)!.filters.notes).toEqual(["resource Expanse"]);
        expect(payload(result)!.categories!.map((c) => c.name)).toEqual(["Expanse"]);
        expect(mockFetch.mock.calls[1][1].body.get("resource_filter")).toBe("1");
      });

      test("a numeric id is named from XDMoD's list", async () => {
        mockFetch.mockResolvedValueOnce(dimension(["Expanse", "Expanse GPU"])).mockResolvedValueOnce(chart);

        const result = await call("2");

        expect(payload(result)!.filters.notes).toEqual(["resource Expanse GPU"]);
        expect(payload(result)!.categories![0].name).toBe("Expanse GPU");
        expect(mockFetch.mock.calls[1][1].body.get("resource_filter")).toBe("2");
      });

      test("a numeric id past the first page is sent as given and noted as an id", async () => {
        mockFetch
          .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ totalCount: 900, data: [{ id: "1", name: "Zed" }] }) })
          .mockResolvedValueOnce(chart);

        const result = await call("777");

        expect(payload(result)!.filters.notes).toEqual(["resource id 777"]);
        expect(mockFetch.mock.calls[1][1].body.get("resource_filter")).toBe("777");
      });

      test("a filtered timeseries names its one series after the filter, not ACCESS", async () => {
        mockFetch.mockResolvedValueOnce(dimension(["Expanse"])).mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: [{ hc_jsonstore: { data: [{ name: "ACCESS", x: [Date.parse("2026-01-01T05:00:00Z")], y: [5] }, { name: "gap connector" }] } }],
            }),
        });

        const result = await server["handleToolCall"]({
          method: "tools/call",
          params: {
            name: "get_chart_data",
            arguments: {
              realm: "Jobs",
              group_by: "none",
              statistic: "total_cpu_hours",
              start_date: "2026-01-01",
              end_date: "2026-01-31",
              aggregation_unit: "Month",
              filters: { resource: "Expanse" },
            },
          },
        });

        expect(payload(result)!.series!.map((s) => s.name)).toEqual(["Expanse"]);
        expect(textOf(result)).toContain("- Expanse (1 data points)");
        expect(textOf(result)).not.toContain("- ACCESS");
      });

      test("a value that matches nothing gets a clear answer, not a chart", async () => {
        mockFetch.mockResolvedValueOnce(dimension(["Expanse", "Frontier X", "Bridges 2 RM"]));

        const result = await call("Fronteir X");

        expect(textOf(result)).toContain('No resource matched "Fronteir X" in XDMoD\'s Jobs realm. Closest names: Frontier X.');
        expect(textOf(result)).toContain("get_dimension_values");
        expect(payload(result)).toBeUndefined();
        // No chart request was made.
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      test("one unmatched value in a list stops the chart", async () => {
        mockFetch.mockResolvedValue(dimension(["Expanse"]));

        const result = await call(["Expanse", "Frontera"]);

        expect(textOf(result)).toBe(
          'No resource matched "Frontera" in XDMoD\'s Jobs realm.\n\nNo chart was made. ' +
            "Use get_dimension_values to list the names XDMoD has, then try again."
        );
      });

      test("past the first page, XDMoD is searched before a value is called unmatched", async () => {
        const page = { ok: true, json: () => Promise.resolve({ totalCount: 900, data: [{ id: "1", name: "Zed" }] }) };
        mockFetch
          .mockResolvedValueOnce(page)
          .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ totalCount: 1, data: [{ id: "42", name: "Big State U" }] }) })
          .mockResolvedValueOnce(chart);

        const result = await call("Big State U");

        expect(mockFetch.mock.calls[1][1].body.get("search_text")).toBe("Big State U");
        expect(payload(result)!.filters.notes).toEqual(["resource Big State U"]);
        expect(mockFetch.mock.calls[2][1].body.get("resource_filter")).toBe("42");
      });

      test("past the first page, a partial match waits for XDMoD's search (x1)", async () => {
        mockFetch
          .mockResolvedValueOnce({
            ok: true,
            json: () =>
              Promise.resolve({ totalCount: 900, data: [{ id: "1", name: "Xavier U - Xavier University of Louisiana" }] }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: () => Promise.resolve({ totalCount: 2, data: [{ id: "1", name: "Xavier U - Xavier University of Louisiana" }, { id: "7", name: "Xavier University" }] }),
          })
          .mockResolvedValueOnce(chart);

        const result = await call("Xavier University");

        expect(payload(result)!.filters.notes).toEqual(["resource Xavier University"]);
        expect(mockFetch.mock.calls[2][1].body.get("resource_filter")).toBe("7");
      });

      test("a failed search keeps the first page's partial match", async () => {
        mockFetch
          .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ totalCount: 900, data: [{ id: "3", name: "Big State U Main" }] }) })
          .mockResolvedValueOnce({ ok: false, json: () => Promise.resolve({}) })
          .mockResolvedValueOnce(chart);

        const result = await call("Big State U");

        expect(payload(result)!.filters.notes).toEqual([
          'resource "Big State U" included Big State U Main ' +
            "(XDMoD's search failed, so only its first 1 names were checked)",
        ]);
      });

      test("names a filtered chart briefly, by each filter (n2)", async () => {
        const resources = dimension(["Expanse", "Bridges 2 EM", "Bridges 2 GPU", "Bridges 2 RM"]);
        mockFetch.mockImplementation((_url: string, init: { body: URLSearchParams }) =>
          Promise.resolve(
            init.body.get("operation") === "get_dimension"
              ? init.body.get("dimension_id") === "resource"
                ? resources
                : dimension(["Genetics"])
              : chart
          )
        );

        const result = await server["handleToolCall"]({
          method: "tools/call",
          params: {
            name: "get_chart_data",
            arguments: {
              realm: "Jobs",
              group_by: "none",
              statistic: "job_count",
              start_date: "2026-01-01",
              end_date: "2026-01-31",
              dataset_type: "aggregate",
              filters: { resource: ["Expanse", "Bridges-2"], fieldofscience: "Genetics" },
            },
          },
        });

        expect(payload(result)!.categories![0].name).toBe("Expanse + 3 Bridges-2 resources, Genetics");
        expect(textOf(result)).toContain("- Expanse + 3 Bridges-2 resources, Genetics: 5.0000");
      });

      test("caps a long filtered name by counting each dimension", async () => {
        const names = Array.from({ length: 8 }, (_, i) => `Very Long Resource Name ${i}`);
        mockFetch.mockImplementation((_url: string, init: { body: URLSearchParams }) =>
          Promise.resolve(init.body.get("operation") === "get_dimension" ? dimension(names) : chart)
        );

        const result = await call(names.slice(0, 4));

        expect(payload(result)!.categories![0].name).toBe("4 resources");
      });

      test("a search that finds nothing either is unmatched", async () => {
        mockFetch
          .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ totalCount: 900, data: [{ id: "1", name: "Zed" }] }) })
          .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ totalCount: 0, data: [] }) });

        expect(textOf(await call("Nowhere"))).toContain('No resource matched "Nowhere"');
      });

      test("a failed lookup sends the value as given and says it wasn't checked", async () => {
        mockFetch.mockResolvedValueOnce({ ok: false, json: () => Promise.resolve({}) }).mockResolvedValueOnce(chart);

        const result = await call("Expanse");

        expect(payload(result)!.filters.notes).toEqual([`resource "Expanse" (not checked against XDMoD's names)`]);
        expect(mockFetch.mock.calls[1][1].body.get("resource_filter")).toBe("Expanse");
      });

      test("a failed search past the first page sends the value as given", async () => {
        mockFetch
          .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ totalCount: 900, data: [{ id: "1", name: "Zed" }] }) })
          .mockRejectedValueOnce(new Error("down"))
          .mockResolvedValueOnce(chart);

        const result = await call("Nowhere");

        expect(payload(result)!.filters.notes).toEqual([`resource "Nowhere" (not checked against XDMoD's names)`]);
      });

      test("get_chart_image answers an unmatched filter the same way", async () => {
        mockFetch.mockResolvedValueOnce(dimension(["Expanse"]));

        const result = await server["handleToolCall"]({
          method: "tools/call",
          params: {
            name: "get_chart_image",
            arguments: {
              realm: "Jobs",
              group_by: "none",
              statistic: "total_cpu_hours",
              start_date: "2026-01-01",
              end_date: "2026-01-31",
              filters: { resource: "Frontera" },
            },
          },
        });

        expect(textOf(result)).toContain('No resource matched "Frontera"');
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      describe("against XDMoD's own names (D8-3059)", () => {
        // XDMoD's Jobs realm names, from public xdmod.access-ci.org on 2026-11-09.
        const RESOURCES = [
          "Bridges 2 EM", "Bridges 2 GPU", "Bridges 2 RM", "Bridges2 GPU AI", "Expanse",
          "Expanse GPU", "JHU Rockfish A100", "JHU Rockfish LM", "JHU Rockfish RM", "KyRIC",
          "NCSA DELTA CPU", "NCSA DELTA GPU", "NCSA DeltaAI", "OSG", "PSC BRIDGES",
          "PSC BRIDGES AI", "PSC BRIDGES GPU", "PSC Neocortex", "Purdue Anvil AI",
          "Purdue Anvil CPU", "Purdue Anvil GPU", "SDSC COMET", "SDSC COMET GPU",
          "STAMPEDE2 TACC", "TACC STAMPEDE", "TACC STAMPEDE3", "Texas A&M U ACES",
        ];
        const FIELDS = [
          "Analytical and Materials Chemistry", "Biochemistry and Molecular Biology",
          "Chemical Engineering", "Geophysics and Geochemistry", "Inorganic and Nuclear Chemistry",
          "Organic Chemistry", "Other Chemical Sciences", "Physical Chemistry", "Genetics",
        ];
        const QUEUES = ["ai", "EM", "GPU-AI", "RM", "RM-512", "RM-SHARED", "gpuA100x4", "normal"];

        const resolve = async (names: string[], value: string, dimensionId = "resource") => {
          mockFetch.mockResolvedValueOnce(dimension(names));
          const match = await server["resolveFilterId"]("Jobs", dimensionId, value);
          if ("unmatched" in match) return { names: [] as string[], note: "unmatched" };
          return { names: match.names, note: match.note };
        };

        test("a field of science matches whole words, not words that contain it", async () => {
          const { names, note } = await resolve(FIELDS, "chemistry", "fieldofscience");
          expect(names).toEqual([
            "Analytical and Materials Chemistry",
            "Inorganic and Nuclear Chemistry",
            "Organic Chemistry",
            "Physical Chemistry",
          ]);
          expect(note).toContain('fieldofscience "chemistry" included');
        });

        test("an exact name, ignoring case and punctuation, is that one name", async () => {
          expect((await resolve(RESOURCES, "bridges-2 rm")).names).toEqual(["Bridges 2 RM"]);
          expect((await resolve(FIELDS, "Organic Chemistry", "fieldofscience")).names).toEqual([
            "Organic Chemistry",
          ]);
          expect((await resolve(RESOURCES, "Expanse")).note).toBe("resource Expanse");
        });

        test("a family name matches every resource in the family", async () => {
          const bridges = ["Bridges 2 EM", "Bridges 2 GPU", "Bridges 2 RM", "Bridges2 GPU AI"];
          expect((await resolve(RESOURCES, "bridges2")).names).toEqual(bridges);
          expect((await resolve(RESOURCES, "Bridges-2")).names).toEqual(bridges);
          expect((await resolve(RESOURCES, "Delta")).names).toEqual([
            "NCSA DELTA CPU",
            "NCSA DELTA GPU",
            "NCSA DeltaAI",
          ]);
          expect((await resolve(RESOURCES, "Anvil")).names).toEqual([
            "Purdue Anvil AI",
            "Purdue Anvil CPU",
            "Purdue Anvil GPU",
          ]);
          expect((await resolve(RESOURCES, "Stampede3")).names).toEqual(["TACC STAMPEDE3"]);
        });

        test("a site name XDMoD's names don't carry is set aside", async () => {
          expect((await resolve(RESOURCES, "SDSC Expanse")).names).toEqual(["Expanse", "Expanse GPU"]);
          expect((await resolve(RESOURCES, "PSC Bridges-2")).names).toEqual([
            "Bridges 2 EM",
            "Bridges 2 GPU",
            "Bridges 2 RM",
            "Bridges2 GPU AI",
          ]);
          expect((await resolve(RESOURCES, "Texas A&M ACES")).names).toEqual(["Texas A&M U ACES"]);
          // A site name XDMoD does carry still narrows the match.
          expect((await resolve(RESOURCES, "NCSA Delta")).names).toHaveLength(3);
        });

        test("a short value matches an exact name or a whole word, never part of a word", async () => {
          expect((await resolve(QUEUES, "RM", "queue")).names).toEqual(["RM"]);
          expect((await resolve(QUEUES, "ai", "queue")).names).toEqual(["ai"]);
          expect((await resolve(QUEUES, "EM", "queue")).names).toEqual(["EM"]);
          expect((await resolve(RESOURCES, "RM")).names).toEqual([
            "Bridges 2 RM",
            "JHU Rockfish RM",
          ]);
          // "em" is inside other names but is no word of any resource's name.
          expect((await resolve(RESOURCES.filter((n) => n !== "Bridges 2 EM"), "EM")).note).toBe(
            "unmatched"
          );
        });

        test("a value found only inside other names is noted as needing confirmation", async () => {
          const { names, note } = await resolve(FIELDS, "chem", "fieldofscience");
          expect(names).toContain("Biochemistry and Molecular Biology");
          expect(names).toContain("Chemical Engineering");
          expect(note).toContain('fieldofscience "chem" matched only as part of other names:');
          expect(note).toContain("confirm with the person");
        });

        test("the confirmation note reaches the chart's Filtered to line", async () => {
          mockFetch
            .mockResolvedValueOnce(dimension(["Biochemistry and Molecular Biology", "Genetics"]))
            .mockResolvedValueOnce(chart);

          const result = await server["handleToolCall"]({
            method: "tools/call",
            params: {
              name: "get_chart_data",
              arguments: {
                realm: "Jobs",
                group_by: "none",
                statistic: "total_cpu_hours",
                start_date: "2026-01-01",
                end_date: "2026-01-31",
                dataset_type: "aggregate",
                filters: { fieldofscience: "biochem" },
              },
            },
          });

          expect(textOf(result)).toContain(
            '**Filtered to:** fieldofscience "biochem" matched only as part of other names: ' +
              "Biochemistry and Molecular Biology."
          );
          expect(payload(result)!.filters.notes[0]).toContain("confirm with the person");
        });
      });
    });

    describe("caching", () => {
      const chartResponse = {
        ok: true,
        json: () =>
          Promise.resolve({
            success: true,
            data: [
              {
                hc_jsonstore: { data: [{ name: "Delta", x: ["Delta"], y: [5] }] },
              },
            ],
          }),
      };
      const emptyResponse = {
        ok: true,
        json: () => Promise.resolve({ success: true, data: [] }),
      };
      const chart = (args: Record<string, unknown> = {}) =>
        server["handleToolCall"]({
          method: "tools/call",
          params: {
            name: "get_chart_data",
            arguments: {
              realm: "Jobs",
              group_by: "resource",
              statistic: "job_count",
              start_date: "2026-01-01",
              end_date: "2026-01-31",
              dataset_type: "aggregate",
              ...args,
            },
          },
        });

      beforeEach(() => {
        vi.useFakeTimers({ now: new Date("2026-03-15T12:00:00Z"), toFake: ["Date"] });
        mockFetch.mockReset();
        mockFetch.mockResolvedValue(chartResponse);
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      test("should reuse a finished date range", async () => {
        const first = await chart();
        const second = await chart();

        expect(second).toEqual(first);
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      test("should query again for different arguments", async () => {
        await chart();
        await chart({ statistic: "total_cpu_hours" });

        expect(mockFetch).toHaveBeenCalledTimes(2);
      });

      test("should query again after an hour", async () => {
        await chart();
        vi.setSystemTime(new Date("2026-03-15T13:00:01Z"));
        await chart();

        expect(mockFetch).toHaveBeenCalledTimes(2);
      });

      test.each(["2026-03-15", "2026-03-16"])(
        "should not reuse a range ending %s, which is still changing",
        async (end_date) => {
          await chart({ end_date });
          await chart({ end_date });

          expect(mockFetch).toHaveBeenCalledTimes(2);
        }
      );

      test("should not keep an empty result", async () => {
        mockFetch.mockResolvedValue(emptyResponse);

        await chart();
        await chart();

        expect(mockFetch).toHaveBeenCalledTimes(2);
      });

      test("should not keep a failed result", async () => {
        mockFetch.mockRejectedValueOnce(new Error("XDMoD down"));

        await expect(chart()).rejects.toThrow();
        await chart();

        expect(mockFetch).toHaveBeenCalledTimes(2);
      });

      test("keeps a chart built while a probe failed for five minutes, not an hour", async () => {
        // The suite's probes return null, as a failed probe does.
        await chart();
        vi.setSystemTime(new Date("2026-03-15T12:04:00Z"));
        await chart();
        expect(mockFetch).toHaveBeenCalledTimes(1);
        vi.setSystemTime(new Date("2026-03-15T12:05:01Z"));
        await chart();
        expect(mockFetch).toHaveBeenCalledTimes(2);
      });

      test("keeps a chart for an hour when the probes answered", async () => {
        server["latestDataDay"] = async () => "2026-03-01";
        server["resourceDataDays"] = async () => ({ since: "2025-11-16", days: { Delta: "2026-03-01" } });
        await chart();
        vi.setSystemTime(new Date("2026-03-15T12:59:00Z"));
        await chart();
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      test("should drop the oldest result when full", async () => {
        for (let i = 1; i <= 101; i++) await chart({ limit: i });
        mockFetch.mockClear();

        await chart({ limit: 101 });
        expect(mockFetch).not.toHaveBeenCalled();

        await chart({ limit: 1 });
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });
    });

    test("should call user_interface API with correct chart parameters", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse(SAMPLE_CHART_DATA));

      await server["handleToolCall"]({
        method: "tools/call",
        params: {
          name: "get_chart_data",
          arguments: {
            realm: "Jobs",
            group_by: "none",
            statistic: "total_cpu_hours",
            start_date: "2024-01-01",
            end_date: "2024-12-31",
          },
        },
      });

      const [url, options] = mockFetch.mock.calls[0];
      expect(url).toBe("https://xdmod.access-ci.org/controllers/user_interface.php");

      const body = options.body as URLSearchParams;
      expect(body.get("operation")).toBe("get_charts");
      expect(body.get("public_user")).toBe("true");
      expect(body.get("realm")).toBe("Jobs");
      expect(body.get("group_by")).toBe("none");
      expect(body.get("statistic")).toBe("total_cpu_hours");
      expect(body.get("start_date")).toBe("2024-01-01");
      expect(body.get("end_date")).toBe("2024-12-31");
    });

    test("should format chart data response", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse(SAMPLE_CHART_DATA));

      const result = await server["handleToolCall"]({
        method: "tools/call",
        params: {
          name: "get_chart_data",
          arguments: {
            realm: "Jobs",
            group_by: "none",
            statistic: "total_cpu_hours",
            start_date: "2024-01-01",
            end_date: "2024-12-31",
          },
        },
      });

      const text = getText(result);
      expect(text).toContain("total_cpu_hours");
      expect(text).toContain("Jobs");
      expect(text).toContain("Total CPU Hours");
    });

    test("should include parsed summary for aggregate grouped data", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse({
        data: [{
          chart_title: "Wait Hours: Per Job",
          group_description: "Queue",
          description: "Average wait time",
          hc_jsonstore: {
            layout: {
              annotations: [{ name: "title", text: "Wait Hours: Per Job" }],
            },
            data: [{
              name: "Wait Hours: Per Job",
              x: ["gpuA100x4", "cpu", "gpuA40x4"],
              y: [21.93, 9.36, 7.90],
            }],
          },
        }],
      }));

      const result = await server["handleToolCall"]({
        method: "tools/call",
        params: {
          name: "get_chart_data",
          arguments: {
            realm: "Jobs",
            group_by: "queue",
            statistic: "avg_waitduration_hours",
            start_date: "2026-03-17",
            end_date: "2026-03-23",
            dataset_type: "aggregate",
          },
        },
      });

      const text = getText(result);
      expect(text).toContain("Wait Hours: Per Job by queue:");
      expect(text).toContain("gpuA100x4: 21.9300");
      expect(text).toContain("cpu: 9.3600");
      expect(text).toContain("gpuA40x4: 7.9000");
      expect(text).not.toContain("```json");
    });

    test("should include parsed summary for timeseries grouped data", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse({
        data: [{
          chart_title: "Wait Hours: Per Job",
          group_description: "Queue",
          description: "Average wait time",
          hc_jsonstore: {
            layout: {
              annotations: [{ name: "title", text: "Wait Hours: Per Job" }],
            },
            data: [
              { name: "1. gpuA100x4", y: [20.0, 22.0, null, 21.0] },
              { name: "gap connector", y: [] },
              { name: "2. cpu", y: [9.0, 10.0, 9.5] },
            ],
          },
        }],
      }));

      const result = await server["handleToolCall"]({
        method: "tools/call",
        params: {
          name: "get_chart_data",
          arguments: {
            realm: "Jobs",
            group_by: "queue",
            statistic: "avg_waitduration_hours",
            start_date: "2026-03-17",
            end_date: "2026-03-23",
            dataset_type: "timeseries",
          },
        },
      });

      const text = getText(result);
      expect(text).toContain("Wait Hours: Per Job by queue");
      expect(text).toContain("1. gpuA100x4 (3 data points)");
      expect(text).toContain("2. cpu (3 data points)");
      expect(text).not.toContain("gap connector");
    });

    describe("chart payload", () => {
      const monthStarts = [1785556800000, 1788235200000, 1790827200000];
      const trace = (name: string) => ({ name, x: monthStarts, y: [1, 2, 3] });
      const respond = (traces: unknown[]) =>
        mockResponse({ success: true, data: [{ description: "Core hours used", hc_jsonstore: { data: traces } }] });
      const run = (extra: Record<string, unknown> = {}) =>
        server["handleToolCall"]({
          method: "tools/call",
          params: {
            name: "get_chart_data",
            arguments: {
              realm: "Jobs",
              group_by: "resource",
              statistic: "total_cpu_hours",
              start_date: "2026-08-01",
              end_date: "2026-10-31",
              dataset_type: "timeseries",
              aggregation_unit: "Month",
              ...extra,
            },
          },
        }) as Promise<{ content: { text: string }[]; structuredContent?: { chart: ChartPayload } }>;
      const sentBody = (n = 0) => mockFetch.mock.calls[n][1].body as URLSearchParams;
      const baseArgs = {
        realm: "Jobs",
        group_by: "resource",
        statistic: "total_cpu_hours",
        start_date: "2026-08-01",
        end_date: "2026-10-31",
        dataset_type: "timeseries",
      };

      beforeEach(() => {
        mockFetch.mockReset();
      });

      test("returns the chart payload beside the text", async () => {
        mockFetch.mockResolvedValueOnce(respond([trace("A")]));
        const result = await run();
        const chart = result.structuredContent!.chart;

        expect(chart.version).toBe(1);
        expect(chart.series).toHaveLength(1);
        expect(chart.series![0].points.map((p: { start: string }) => p.start)).toEqual([
          "2026-08-01",
          "2026-09-01",
          "2026-10-01",
        ]);
        expect(chart.measure.label).toBe("CPU Hours: Total");
        expect(chart.measure.description).toBe("Core hours used");
        expect(chart.link).toContain("https://xdmod.access-ci.org/index.php#tg_usage?");
        expect(chart.link).toContain("statistic=total_cpu_hours");
        expect(result.content[0].text).toMatch(/^Chart Data for/);
      });

      test("a filtered chart has no link and no portal line", async () => {
        mockFetch
          .mockResolvedValueOnce(mockResponse({ data: [{ id: "5", name: "Expanse" }] }))
          .mockResolvedValueOnce(respond([trace("A")]));
        const result = await run({ filters: { resource: "5" } });

        expect(result.structuredContent!.chart.link).toBeNull();
        expect(result.content[0].text).toContain(
          "XDMoD's public portal can't link to this filtered chart."
        );
        expect(result.content[0].text).not.toContain("Explore this measure in XDMoD");
      });

      test("an unfiltered chart keeps the link and its line", async () => {
        mockFetch.mockResolvedValueOnce(respond([trace("A")]));
        const result = await run({ filters: {} });

        expect(result.structuredContent!.chart.link).toContain("#tg_usage?");
        expect(result.content[0].text).toContain("Explore this measure in XDMoD");
        expect(result.content[0].text).not.toContain("can't link");
      });

      test("the text no longer prints a per-series avg", async () => {
        mockFetch.mockResolvedValueOnce(respond([trace("A")]));
        const text = (await run()).content[0].text;

        expect(text).not.toMatch(/avg /);
        expect(text).toContain("  - 2026-08-01: 1.0000");
        expect(text).toContain("  - 2026-10-01: 3.0000");
      });

      test("asks XDMoD for one more series than the limit", async () => {
        mockFetch.mockResolvedValueOnce(respond([trace("A"), trace("B"), trace("C"), trace("D")]));
        const result = await run({ limit: 3 });

        expect(sentBody().get("limit")).toBe("4");
        expect(result.structuredContent!.chart.series!.map((s: { name: string }) => s.name)).toEqual(["A", "B", "C"]);
        expect(result.structuredContent!.chart.has_more).toBe(true);
        expect(result.content[0].text).toContain("- C (3 data points)");
        expect(result.content[0].text).not.toContain("- D ");
      });

      test("a timeseries asked for 10 series gets MAX_SERIES, and others_count counts the rest", async () => {
        // XDMoD sends the one series past the limit and folds the other 37 into Others.
        const names = Array.from({ length: MAX_SERIES + 1 }, (_, i) => `S${i}`);
        mockFetch.mockResolvedValueOnce(respond([...names.map((n) => trace(n)), trace("All 37 Others")]));
        const result = await run({ limit: 10 });

        expect(sentBody().get("limit")).toBe(String(MAX_SERIES + 1));
        const chart = result.structuredContent!.chart;
        expect(chart.series).toHaveLength(MAX_SERIES);
        expect(chart.has_more).toBe(true);
        expect(chart.others_count).toBe(38);
      });

      test("has_more is false when no extra series came back", async () => {
        mockFetch.mockResolvedValueOnce(respond([trace("A"), trace("B"), trace("C")]));
        const result = await run({ limit: 3 });

        expect(result.structuredContent!.chart.series).toHaveLength(3);
        expect(result.structuredContent!.chart.has_more).toBe(false);
      });

      test("trims an aggregate list to the limit", async () => {
        mockFetch.mockResolvedValueOnce(
          respond([{ name: "m", x: ["a", "b", "c"], y: [3, 2, 1] }])
        );
        const result = await run({ dataset_type: "aggregate", group_by: "queue", limit: 2 });

        expect(result.structuredContent!.chart.categories!.map((c: { name: string }) => c.name)).toEqual(["a", "b"]);
        expect(result.structuredContent!.chart.has_more).toBe(true);
        expect(result.content[0].text).not.toContain("- c:");
      });

      test("ordered dimensions keep XDMoD's bucket order, cached", async () => {
        const lookup = () =>
          mockResponse({
            data: [
              { id: "1", name: "1 Core" },
              { id: "2", name: "2 - 4 Cores" },
              { id: "3", name: "5 - 8 Cores" },
            ],
          });
        const aggregate = () =>
          respond([{ name: "m", x: ["5 - 8 Cores", "1 Core", "2 - 4 Cores"], y: [9, 5, 1] }]);
        mockFetch
          .mockResolvedValueOnce(aggregate())
          .mockResolvedValueOnce(lookup())
          .mockResolvedValueOnce(aggregate());
        const args = { dataset_type: "aggregate", group_by: "jobsize" };

        const first = await run(args);
        expect(first.structuredContent!.chart.categories!.map((c: { name: string }) => c.name)).toEqual([
          "1 Core",
          "2 - 4 Cores",
          "5 - 8 Cores",
        ]);
        expect(sentBody(1).get("dimension_id")).toBe("jobsize");

        await run({ ...args, limit: 11 });
        // Lookup once, then two chart requests.
        expect(mockFetch).toHaveBeenCalledTimes(3);
      });

      test("the text warns when the last period holds only part of the data", async () => {
        mockFetch.mockResolvedValueOnce(
          respond([{ name: "A", x: monthStarts.slice(0, 2), y: [12, 0.05] }])
        );
        const result = await run();

        expect(result.structuredContent!.chart.last_data_period_partial).toBe(true);
        expect(result.content[0].text).toContain(
          "XDMoD has no data after Sep 2026, so the Sep 2026 value may cover only part of that period"
        );
        expect(result.content[0].text).not.toContain("only through Sep 1");
      });

      test("the text gives the real XDMoD link instead of pointing at other tools", async () => {
        mockFetch.mockResolvedValueOnce(respond([trace("A")]));
        const result = await run();
        const text = result.content[0].text;

        expect(text).not.toContain("get_chart_link");
        expect(text).toContain(`Explore this measure in XDMoD (opens with XDMoD's default dates, not this chart's range or filters): ${result.structuredContent!.chart.link}`);
      });

      test("drops XDMoD's Others series and counts what it left out", async () => {
        mockFetch.mockResolvedValueOnce(
          respond([trace("A"), trace("B"), trace("C"), trace("D"), trace("All 37 Others")])
        );
        const result = await run({ limit: 3 });
        const chart = result.structuredContent!.chart;

        expect(chart.series!.map((s) => s.name)).toEqual(["A", "B", "C"]);
        expect(chart.has_more).toBe(true);
        // D, cut by the limit, plus the 37 XDMoD folded into Others.
        expect(chart.others_count).toBe(38);
        expect(result.content[0].text).not.toContain("Others");
        expect(result.content[0].text).toContain("XDMoD has 38 more not listed.");
      });

      test("doesn't let an all-empty series take a place in the top N", async () => {
        mockFetch.mockResolvedValueOnce(
          respond([trace("A"), { name: "Empty", x: monthStarts, y: [null, null, null] }, trace("B")])
        );
        const result = await run({ limit: 2 });
        const chart = result.structuredContent!.chart;

        expect(chart.series!.map((s) => s.name)).toEqual(["A", "B"]);
        expect(chart.has_more).toBe(false);
        expect(chart.others_count).toBe(0);
      });

      test("an extra series with no Others count says there is more without a number", async () => {
        mockFetch.mockResolvedValueOnce(respond([trace("A"), trace("B"), trace("C")]));
        const result = await run({ limit: 2 });

        expect(result.structuredContent!.chart.others_count).toBeNull();
        expect(result.content[0].text).toContain("XDMoD has more not listed.");
      });

      test("recognizes XDMoD's Avg of N Others and keeps the count", async () => {
        mockFetch.mockResolvedValueOnce(
          respond([trace("A"), trace("B"), trace("C"), trace("D"), trace("12. Avg of 7 Others")])
        );
        const result = await run({ limit: 3, statistic: "avg_waitduration_hours" });
        const chart = result.structuredContent!.chart;

        expect(chart.series!.map((s) => s.name)).toEqual(["A", "B", "C"]);
        expect(chart.others_count).toBe(8);
        expect(result.content[0].text).toContain("XDMoD has 8 more not listed.");
      });

      test("never draws the Others series as a resource, even when a real series is empty", async () => {
        // XDMoD sent limit + 1 series, one of them empty, so Others sits
        // inside the limit once the empty one is dropped.
        mockFetch.mockResolvedValueOnce(
          respond([
            trace("A"),
            { name: "Empty", x: monthStarts, y: [null, null, null] },
            trace("B"),
            { name: "4. Avg of 7 Others", x: monthStarts, y: [40, 41, 42] },
          ])
        );
        const result = await run({ limit: 3, statistic: "avg_waitduration_hours" });
        const chart = result.structuredContent!.chart;

        expect(chart.series!.map((s) => s.name)).toEqual(["A", "B"]);
        expect(chart.series!.flatMap((s) => s.points.map((p) => p.value))).not.toContain(40);
        expect(chart.has_more).toBe(true);
        expect(chart.others_count).toBe(7);
        expect(result.content[0].text).not.toContain("Others");
      });

      test("drops an aggregate's Avg of N others bar wherever it sits", async () => {
        mockFetch.mockResolvedValueOnce(
          respond([{ name: "m", x: ["a", "Avg of 68 others", "b"], y: [3, 9, 2] }])
        );
        const result = await run({ dataset_type: "aggregate", group_by: "queue", limit: 5 });
        const chart = result.structuredContent!.chart;

        expect(chart.categories!.map((c) => c.name)).toEqual(["a", "b"]);
        expect(chart.others_count).toBe(68);
      });

      test("carries the offset and says which ranks these are", async () => {
        mockFetch.mockResolvedValueOnce(
          respond([{ name: "m", x: ["d", "e", "f"], y: [3, 2, 1] }])
        );
        const result = await run({ dataset_type: "aggregate", group_by: "queue", limit: 2, offset: 3 });
        const chart = result.structuredContent!.chart;

        expect(sentBody().get("offset")).toBe("3");
        expect(chart.offset).toBe(3);
        expect(result.content[0].text).toContain(
          "These are ranks 4 to 5 by value: XDMoD's top 3 are left out (offset 3)."
        );
      });

      test("a timeseries with an offset says which ranks it shows", async () => {
        mockFetch.mockResolvedValueOnce(respond([trace("A")]));
        const result = await run({ offset: 1 });

        expect(result.structuredContent!.chart.offset).toBe(1);
        expect(result.content[0].text).toContain("These are ranks 2 to 2 by value: XDMoD's top 1 is left out (offset 1).");
      });

      test("no offset is 0 and adds no line", async () => {
        mockFetch.mockResolvedValueOnce(respond([trace("A")]));
        const result = await run();

        expect(result.structuredContent!.chart.offset).toBe(0);
        expect(result.content[0].text).not.toContain("ranks");
      });

      test("says which series stop before the rest", async () => {
        server["resourceDataDays"] = async () => ({
          since: "2026-07-13",
          days: { A: "2026-10-31", B: "2026-09-19" },
        });
        mockFetch.mockResolvedValueOnce(
          respond([trace("A"), { name: "B", x: monthStarts.slice(0, 2), y: [5, 6] }])
        );
        const result = await run();
        const chart = result.structuredContent!.chart;

        expect(chart.series![1]).toMatchObject({
          data_through: "2026-09-19",
          data_through_precision: "day",
          data_through_source: "resource",
        });
        expect(chart.series![0].data_through).toBeUndefined();
        expect(result.content[0].text).toContain("XDMoD has no data from B after Sep 19, 2026.");
        expect(result.content[0].text).not.toContain("not zero");
      });

      test("an aggregate by resource says which resources' data stops early", async () => {
        server["latestDataDay"] = async () => "2026-11-08";
        server["resourceDataDays"] = async () => ({
          since: "2026-07-13",
          days: { a: "2026-11-08", b: "2026-10-19" },
        });
        mockFetch.mockResolvedValueOnce(respond([{ name: "m", x: ["a", "b"], y: [3, 2] }]));
        const result = await run({ dataset_type: "aggregate", start_date: "2026-10-01", end_date: "2026-11-09" });
        const chart = result.structuredContent!.chart;

        expect(chart.categories).toEqual([
          { name: "a", value: 3 },
          { name: "b", value: 2, data_through: "2026-10-19", data_through_source: "resource" },
        ]);
        expect(result.content[0].text).toContain("XDMoD has no data from b after Oct 19, 2026.");
      });

      test("a filtered count by resource reads empty months as 0 where the resource has data (f1)", async () => {
        server["resourceDataDays"] = async () => ({
          since: "2026-07-13",
          days: { A: "2026-10-31", ACES: "2026-10-31" },
        });
        mockFetch
          .mockResolvedValueOnce(mockResponse({ data: [{ id: "9", name: "Other humanities" }] }))
          .mockResolvedValueOnce(respond([trace("A"), { name: "ACES", x: monthStarts.slice(0, 1), y: [5] }]));
        const result = await run({ statistic: "job_count", filters: { fieldofscience: "Other humanities" } });
        const aces = result.structuredContent!.chart.series![1];

        expect(aces.points.map((p) => p.value)).toEqual([5, 0, 0]);
        expect(aces.data_through).toBeUndefined();
        expect(result.content[0].text).not.toMatch(/no data from|nothing is recorded/i);
      });

      test("an ordered dimension's offset skips its first buckets", async () => {
        mockFetch
          .mockResolvedValueOnce(respond([{ name: "m", x: ["5 - 8", "9 - 64"], y: [3, 7] }]))
          .mockResolvedValueOnce(mockResponse({ data: [] }));
        const result = await run({ dataset_type: "aggregate", group_by: "jobsize", statistic: "job_count", limit: 2, offset: 2 });

        expect(result.content[0].text).toContain(
          "These are buckets 3 to 4 in XDMoD's order: the first 2 are left out (offset 2)."
        );
        expect(result.content[0].text).not.toContain("by value");
      });

      test("asks for each resource's last day only when the chart is by resource", async () => {
        const days = vi.fn(async () => null);
        server["resourceDataDays"] = days;
        mockFetch.mockResolvedValue(respond([trace("A")]));

        await run({ group_by: "queue" });
        expect(days).not.toHaveBeenCalled();
        await run();
        expect(days).toHaveBeenCalledWith("Jobs");
      });

      test("shows an empty job-size bucket as 0 when XDMoD lists every bucket", async () => {
        mockFetch
          .mockResolvedValueOnce(respond([{ name: "m", x: ["1", "5 - 8"], y: [9, 4] }]))
          .mockResolvedValueOnce(
            mockResponse({ totalCount: 3, data: [{ id: "1", name: "1" }, { id: "2", name: "2 - 4" }, { id: "3", name: "5 - 8" }] })
          );
        const result = await run({ dataset_type: "aggregate", group_by: "jobsize", statistic: "job_count" });

        expect(result.structuredContent!.chart.categories).toEqual([
          { name: "1", value: 9 },
          { name: "2 - 4", value: 0 },
          { name: "5 - 8", value: 4 },
        ]);
      });

      test("leaves a missing bucket out when XDMoD's bucket list is cut short", async () => {
        mockFetch
          .mockResolvedValueOnce(respond([{ name: "m", x: ["1", "3"], y: [9, 4] }]))
          .mockResolvedValueOnce(
            mockResponse({ totalCount: 1311, data: [{ id: "1", name: "1" }, { id: "2", name: "2" }, { id: "3", name: "3" }] })
          );
        const result = await run({ dataset_type: "aggregate", group_by: "nodecount", statistic: "job_count" });

        expect(result.structuredContent!.chart.categories!.map((c) => c.name)).toEqual(["1", "3"]);
      });

      test("drops an aggregate's Others bar and counts it", async () => {
        mockFetch.mockResolvedValueOnce(
          respond([{ name: "m", x: ["a", "b", "All 1,204 Others"], y: [3, 2, 9] }])
        );
        const result = await run({ dataset_type: "aggregate", group_by: "queue", limit: 2 });
        const chart = result.structuredContent!.chart;

        expect(chart.categories!.map((c) => c.name)).toEqual(["a", "b"]);
        expect(chart.has_more).toBe(true);
        expect(chart.others_count).toBe(1204);
      });

      test("keeps everything when there is no limit", async () => {
        const info = { name: "m", x: ["a", "b"], y: [3, 2] };
        const trimmed = server["trimToLimit"](
          { hc_jsonstore: { data: [info] } },
          { ...baseArgs, dataset_type: "aggregate" }
        );
        expect(trimmed.hasMore).toBe(false);
        expect(trimmed.chartInfo.hc_jsonstore!.data![0].x).toEqual(["a", "b"]);
        expect(server["trimToLimit"]({}, baseArgs).othersCount).toBe(0);
        expect(server["trimToLimit"]({ hc_jsonstore: { data: [{ name: "m" }] } }, { ...baseArgs, dataset_type: "aggregate" }).hasMore).toBe(false);
        const series = server["trimToLimit"](
          { hc_jsonstore: { data: [{ name: "A", x: monthStarts, y: [1, 2, 3] }, { x: [] }, { name: "gap connector" }] } },
          baseArgs
        );
        expect(series.chartInfo.hc_jsonstore!.data!.map((t) => t.name)).toEqual(["A"]);
      });

      test("aggregates carry the recent-data flag and the latest data day", async () => {
        vi.useFakeTimers({ now: new Date("2026-11-09T12:00:00Z"), toFake: ["Date"] });
        try {
          server["latestDataDay"] = async () => "2026-10-01";
          mockFetch.mockResolvedValueOnce(
            respond([{ name: "m", x: ["Chemistry", "Physics"], y: [9, 4] }])
          );
          const result = await run({
            dataset_type: "aggregate",
            group_by: "fieldofscience",
            start_date: "2026-01-01",
            end_date: "2026-11-09",
          });
          const chart = result.structuredContent!.chart;

          expect(chart.last_period_incomplete).toBe(true);
          expect(chart.data_through).toBe("2026-10-01");
          expect(chart.data_through_precision).toBe("day");
          expect(result.content[0].text).toContain("XDMoD has data only through Oct 1, 2026");
        } finally {
          vi.useRealTimers();
        }
      });

      test("leaves structuredContent out unless the caller asks for it", async () => {
        mockFetch.mockResolvedValue(respond([trace("A")]));
        mockGetRequestContext.mockReturnValueOnce(undefined);
        const other = await run();
        expect(other.structuredContent).toBeUndefined();
        expect(other.content[0].text).toMatch(/^Chart Data for/);

        // The cache keeps the payload for a caller that does ask.
        const agent = await run();
        expect(agent.structuredContent).toBeDefined();
        mockGetRequestContext.mockReturnValueOnce({ includeStructuredContent: false });
        expect((await run()).structuredContent).toBeUndefined();
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      test("no data gives no structuredContent", async () => {
        mockFetch.mockResolvedValueOnce(mockResponse({ success: true, data: [] }));
        const result = await run();

        expect(result.structuredContent).toBeUndefined();
        expect(result.content[0].text).toContain("No data available");
      });

      test("a failed call gives no structuredContent", async () => {
        mockFetch.mockResolvedValueOnce(mockResponse(null, false, 500));

        await expect(run()).rejects.toThrow();
      });

      test("keeps the text and warns when XDMoD's periods don't fit the grid", async () => {
        const warn = vi.spyOn(server["logger"], "warn").mockImplementation(() => {});
        mockFetch.mockResolvedValueOnce(
          respond([{ name: "A", x: [1785556800000 + 86_400_000], y: [1] }])
        );
        const result = await run();

        expect(result.structuredContent).toBeUndefined();
        expect(result.content[0].text).toMatch(/^Chart Data for/);
        expect(warn).toHaveBeenCalled();
      });

      test("the cached result keeps its structuredContent", async () => {
        mockFetch.mockResolvedValue(respond([trace("A")]));
        const first = await run();
        const second = await run();

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(second.structuredContent).toEqual(first.structuredContent);
        expect(second.structuredContent).toBeDefined();
      });
    });

    describe("aggregation_unit and per-period values", () => {
      // Midnight Eastern on Aug 1, Sep 1 and Oct 1 2026, as XDMoD sends them.
      const monthStarts = [1785556800000, 1788235200000, 1790827200000];
      const timeseries = (y: (number | null)[], x: unknown[] = monthStarts) =>
        mockResponse({ data: [{ hc_jsonstore: { data: [{ name: "NCSA DELTA GPU", x, y }] } }] });
      const chartData = (extra: Record<string, unknown> = {}) =>
        server["handleToolCall"]({
          method: "tools/call",
          params: {
            name: "get_chart_data",
            arguments: {
              realm: "Jobs",
              group_by: "resource",
              statistic: "total_cpu_hours",
              start_date: "2026-08-01",
              end_date: "2026-10-31",
              dataset_type: "timeseries",
              ...extra,
            },
          },
        });
      const sentBody = () => mockFetch.mock.calls.at(-1)![1].body as URLSearchParams;

      test("sends the unit and lists each period's start and value", async () => {
        mockFetch.mockResolvedValueOnce(timeseries([5966498.92, null, 6625166.73]));
        const text = getText(await chartData({ aggregation_unit: "Month" }));

        expect(sentBody().get("aggregation_unit")).toBe("Month");
        expect(text).toContain("(2026-08-01 to 2026-10-31, by month):");
        expect(text).toContain("- NCSA DELTA GPU (2 data points)");
        expect(text).toContain("  - 2026-08-01: 5966498.9200\n  - 2026-10-01: 6625166.7300\n");
        expect(text).not.toContain("2026-09-01");
      });

      test("sends the resolved unit when it is omitted or Auto", async () => {
        for (const extra of [{}, { aggregation_unit: "Auto" }]) {
          mockFetch.mockResolvedValueOnce(timeseries([1, 2, 3]));
          const text = getText(await chartData(extra));

          expect(sentBody().get("aggregation_unit")).toBe("Day");
          expect(text).toContain("(2026-08-01 to 2026-10-31, by day):");
        }
      });

      test("resolves a year-long range to Month", async () => {
        mockFetch.mockResolvedValueOnce(timeseries([1, 2, 3]));
        await chartData({ start_date: "2026-01-01", end_date: "2026-12-31" });

        expect(sentBody().get("aggregation_unit")).toBe("Month");
      });

      test("summarizes a series too long to list", async () => {
        const days = Array.from({ length: 61 }, (_, i) => monthStarts[0] + i * 86_400_000);
        mockFetch.mockResolvedValueOnce(timeseries(days.map(() => 1), days));
        const text = getText(await chartData({ aggregation_unit: "Day" }));

        expect(text).toContain("- NCSA DELTA GPU (61 data points)");
        expect(text).not.toContain("  - 2026-08-01");
        expect(text).toContain("set aggregation_unit to Month");
      });

      test("says periods are whole even when the range is not", async () => {
        mockFetch.mockResolvedValueOnce(timeseries([1, 2, 3]));
        const text = getText(await chartData({ start_date: "2026-08-15", aggregation_unit: "Month" }));
        expect(text).toContain("XDMoD counts the whole first and last period");
      });

      test("stops listing once the total budget is spent", async () => {
        const series = Array.from({ length: 6 }, (_, n) => ({
          name: `R${n}`,
          x: Array.from({ length: 60 }, (_, i) => monthStarts[0] + i * 86_400_000),
          y: Array.from({ length: 60 }, () => 1),
        }));
        mockFetch.mockResolvedValueOnce(mockResponse({ data: [{ hc_jsonstore: { data: series } }] }));
        const text = getText(await chartData({ aggregation_unit: "Day", limit: 6 }));

        expect(text.match(/^ {2}- /gm)).toHaveLength(300);
        expect(text).toContain("- R5 (60 data points)");
        expect(text).toContain("300 in all, are listed");
      });

      test("get_chart_image sends the unit too", async () => {
        mockFetch.mockResolvedValueOnce({
          ok: true,
          status: 200,
          arrayBuffer: async () => new ArrayBuffer(8),
          headers: new Headers(),
        } as Response);
        await server["handleToolCall"]({
          method: "tools/call",
          params: {
            name: "get_chart_image",
            arguments: {
              realm: "Jobs",
              group_by: "none",
              statistic: "total_cpu_hours",
              start_date: "2024-01-01",
              end_date: "2024-12-31",
              format: "png",
              aggregation_unit: "Quarter",
            },
          },
        });
        expect(sentBody().get("aggregation_unit")).toBe("Quarter");
      });
    });

    describe("an average with nothing counted (D8-3155 M9)", () => {
      // Midnight Eastern on Aug 1, Sep 1 and Oct 1 2026, as XDMoD sends them.
      const monthStarts = [1785556800000, 1788235200000, 1790827200000];
      const charts = (traces: unknown[]) => mockResponse({ success: true, data: [{ description: "Wait", hc_jsonstore: { data: traces } }] });
      /** Answers each get_charts request by its statistic, as XDMoD would. */
      const route = (byStatistic: Record<string, unknown[] | Error>) =>
        mockFetch.mockImplementation(async (_url: string, init: { body: URLSearchParams }) => {
          const body = init.body;
          if (body.get("operation") !== "get_charts") return mockResponse({ success: true, totalCount: 0, data: [] });
          const answer = byStatistic[body.get("statistic") ?? ""];
          if (answer instanceof Error) throw answer;
          return charts(answer ?? []);
        });
      const ask = (extra: Record<string, unknown> = {}) =>
        server["handleToolCall"]({
          method: "tools/call",
          params: {
            name: "get_chart_data",
            arguments: {
              realm: "Jobs",
              group_by: "resource",
              statistic: "avg_waitduration_hours",
              start_date: "2026-08-01",
              end_date: "2026-10-31",
              dataset_type: "timeseries",
              aggregation_unit: "Month",
              ...extra,
            },
          },
        }) as Promise<{ content: { text: string }[]; structuredContent?: { chart: ChartPayload } }>;
      const chartBodies = () =>
        mockFetch.mock.calls.map((c) => c[1].body as URLSearchParams).filter((b) => b.get("operation") === "get_charts");

      beforeEach(() => {
        mockFetch.mockReset();
      });

      test("a period whose denominator is 0 is a gap in the chart and the text, and a real 0 stays", async () => {
        route({
          avg_waitduration_hours: [
            { name: "Delta", x: monthStarts, y: [2.5, 0, 1] },
            { name: "Expanse", x: monthStarts, y: [0, 3, 0] },
          ],
          started_job_count: [
            { name: "Delta", x: monthStarts, y: [10, 0, 4] },
            { name: "Expanse", x: monthStarts, y: [6, 2, 0] },
          ],
        });
        const result = await ask();
        const values = Object.fromEntries(result.structuredContent!.chart.series!.map((s) => [s.name, s.points.map((p) => p.value)]));
        expect(values).toEqual({ Delta: [2.5, null, 1], Expanse: [0, 3, null] });
        const text = result.content[0].text;
        expect(text).toContain("- Delta (2 data points)");
        expect(text).not.toMatch(/Delta[\s\S]*2026-09-01: 0\.0000[\s\S]*Expanse/);
        expect(text).toContain("  - 2026-08-01: 0.0000\n");
      });

      test("the denominator is asked for with the same filters, range, unit, limit and offset", async () => {
        route({
          avg_waitduration_hours: [{ name: "Delta", x: monthStarts, y: [2.5, 0, 1] }],
          started_job_count: [{ name: "Delta", x: monthStarts, y: [10, 0, 4] }],
        });
        server["resolveFilters"] = async () => ({ resolved: { resource: "5" }, notes: ["Resource: Delta"], unmatched: [], label: "Delta" });
        await ask({ filters: { resource: "Delta" }, limit: 3, offset: 1 });
        const [main, counted, ...more] = chartBodies();
        expect(more).toHaveLength(0);
        expect(counted.get("statistic")).toBe("started_job_count");
        const same = (b: URLSearchParams) => {
          const copy = new URLSearchParams(b);
          copy.delete("statistic");
          return [...copy.entries()].sort();
        };
        expect(same(counted)).toEqual(same(main));
        expect(counted.get("resource_filter")).toBe("5");
        expect(counted.get("public_user")).toBe("true");
      });

      test("an aggregate whose denominator is 0 has no value, and the text says so", async () => {
        route({
          avg_waitduration_hours: [{ name: "x", x: ["1. Delta", "2. Expanse", "3. Anvil"], y: [1.5, 0, 0] }],
          started_job_count: [{ name: "x", x: ["1. Anvil", "2. Delta", "3. Expanse"], y: [7, 5, 0] }],
        });
        const result = await ask({ dataset_type: "aggregate", aggregation_unit: undefined });
        const bars = result.structuredContent!.chart.categories!.map((c) => [c.name, c.value]);
        expect(bars).toEqual([["Delta", 1.5], ["Expanse", null], ["Anvil", 0]]);
        expect(result.content[0].text).toContain("- 2. Expanse: no value (nothing was counted)\n");
        expect(result.content[0].text).toContain("- 3. Anvil: 0.0000\n");
      });

      test("a group the denominator answer doesn't name keeps XDMoD's value", async () => {
        route({
          avg_waitduration_hours: [{ name: "x", x: ["Delta", "Expanse"], y: [1.5, 0] }],
          started_job_count: [{ name: "x", x: ["Delta"], y: [5] }],
        });
        const result = await ask({ dataset_type: "aggregate", aggregation_unit: undefined });
        expect(result.structuredContent!.chart.categories!.map((c) => c.value)).toEqual([1.5, 0]);
      });

      test("a failed denominator request keeps today's values and the answer", async () => {
        route({
          avg_waitduration_hours: [{ name: "Delta", x: monthStarts, y: [2.5, 0, 1] }],
          started_job_count: new Error("socket hang up"),
        });
        const warn = vi.spyOn(server["logger"], "warn").mockImplementation(() => {});
        const result = await ask();
        expect(result.structuredContent!.chart.series![0].points.map((p) => p.value)).toEqual([2.5, 0, 1]);
        expect(warn).toHaveBeenCalledTimes(1);
      });

      test("a total, or an average with no known denominator, makes no second request", async () => {
        route({
          total_cpu_hours: [{ name: "Delta", x: monthStarts, y: [2.5, 0, 1] }],
          avg_su: [{ name: "Delta", x: monthStarts, y: [2.5, 0, 1] }],
        });
        await ask({ statistic: "total_cpu_hours" });
        expect(chartBodies()).toHaveLength(1);
        mockFetch.mockClear();
        const result = await ask({ statistic: "avg_su" });
        expect(chartBodies()).toHaveLength(1);
        expect(result.structuredContent?.chart.series![0].points.map((p) => p.value)).toEqual([2.5, 0, 1]);
      });
    });

    test("should handle empty chart data", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse({ data: [] }));

      const result = await server["handleToolCall"]({
        method: "tools/call",
        params: {
          name: "get_chart_data",
          arguments: {
            realm: "Jobs",
            group_by: "none",
            statistic: "total_cpu_hours",
            start_date: "2024-01-01",
            end_date: "2024-12-31",
          },
        },
      });

      const text = getText(result);
      expect(text).toContain("No data available");
    });
  });

  describe("upstream error text", () => {
    const chartArgs = {
      realm: "Jobs",
      group_by: "none",
      statistic: "total_cpu_hours",
      start_date: "2024-01-01",
      end_date: "2024-12-31",
    };
    const run = (name: string, extra: Record<string, unknown> = {}) =>
      server["handleToolCall"]({
        method: "tools/call",
        params: { name, arguments: { ...chartArgs, ...extra } },
      }).then(
        () => "",
        (e: Error) => e.message
      );
    const sql = "SQLSTATE[42S02]: Base table or view not found: 1146 Table 'moddb.x'";

    test.each(["get_chart_data", "get_chart_image"])(
      "%s does not show a 500 body's message",
      async (name) => {
        mockFetch.mockResolvedValueOnce(mockResponse({ success: false, message: sql }, false, 500));
        const msg = await run(name);
        expect(msg).toContain("HTTP 500");
        expect(msg).not.toContain("SQLSTATE");
      }
    );

    test("logs a 500 as status and upstream without the body text", async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      mockFetch.mockResolvedValueOnce(mockResponse({ success: false, message: sql }, false, 500));
      await run("get_chart_data");
      const lines = spy.mock.calls.map((c) => c.join(" ")).join("\n");
      spy.mockRestore();
      expect(lines).toContain('"upstream":"xdmod"');
      expect(lines).toContain('"status":500');
      expect(lines).not.toContain("SQLSTATE");
      expect(lines).not.toContain("moddb");
    });

    test.each(["get_chart_data", "get_chart_image"])(
      "%s shows a 4xx body's message",
      async (name) => {
        mockFetch.mockResolvedValueOnce(
          mockResponse({ success: false, message: "Invalid date range" }, false, 400)
        );
        expect(await run(name)).toContain("XDMoD error: Invalid date range");
      }
    );

    test.each(["get_chart_data", "get_chart_image"])(
      "%s does not show a non-JSON 500 body's parse error",
      async (name) => {
        const res = mockResponse(null, false, 500);
        res.json = async () => {
          throw new SyntaxError("Unexpected token '<', \"<html>SELECT * FROM x\" is not valid JSON");
        };
        mockFetch.mockResolvedValueOnce(res);
        const msg = await run(name);
        expect(msg).toContain("HTTP 500");
        expect(msg).not.toContain("SELECT");
      }
    );

    test("get_chart_data does not show a non-JSON 200 body's parse error", async () => {
      const res = mockResponse(null);
      res.json = async () => {
        throw new SyntaxError("Unexpected token '<', \"<html>SELECT * FROM x\" is not valid JSON");
      };
      mockFetch.mockResolvedValueOnce(res);
      const msg = await run("get_chart_data");
      expect(msg).toContain("XDMoD returned an unreadable response");
      expect(msg).not.toContain("SELECT");
    });

    test("get_chart_data does not show a 200 success:false message", async () => {
      mockFetch.mockResolvedValueOnce(mockResponse({ success: false, message: sql }));
      const msg = await run("get_chart_data");
      expect(msg).not.toContain("SQLSTATE");
      expect(msg).toContain("XDMoD could not run this query");
    });

    test("get_chart_data keeps the valid-statistics hint for a 200 No Statistic found", async () => {
      mockFetch.mockResolvedValueOnce(
        mockResponse({ success: false, message: "No Statistic found for foo in Jobs: SQL here" })
      );
      const msg = await run("get_chart_data", { statistic: "foo" });
      expect(msg).toContain("No Statistic found");
      expect(msg).toContain("Valid statistics for Jobs");
      expect(msg).not.toContain("SQL here");
    });
  });

  describe("get_chart_link tool", () => {
    test("should generate correct portal URL", async () => {
      const result = await server["handleToolCall"]({
        method: "tools/call",
        params: {
          name: "get_chart_link",
          arguments: {
            realm: "Jobs",
            group_by: "resource",
            statistic: "total_cpu_hours",
          },
        },
      });

      const text = getText(result);
      expect(text).toContain("https://xdmod.access-ci.org/index.php#tg_usage");
      expect(text).toContain("realm=Jobs");
      expect(text).toContain("group_by=resource");
      expect(text).toContain("statistic=total_cpu_hours");
      expect(text).toContain("opens with XDMoD's default dates");
      expect(text).not.toContain("interactive chart directly");
    });
  });

  describe("get_chart_image tool", () => {
    test("should request PNG and return image content", async () => {
      const fakeBuffer = new ArrayBuffer(8);
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        arrayBuffer: async () => fakeBuffer,
        headers: new Headers(),
      } as Response);

      const result = await server["handleToolCall"]({
        method: "tools/call",
        params: {
          name: "get_chart_image",
          arguments: {
            realm: "Jobs",
            group_by: "none",
            statistic: "total_cpu_hours",
            start_date: "2024-01-01",
            end_date: "2024-12-31",
            format: "png",
          },
        },
      });

      expect(result.content[0].type).toBe("image");
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((result.content[0] as any).mimeType).toBe("image/png");
    });

    test("should request SVG and return text content", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "<svg>chart</svg>",
        headers: new Headers(),
      } as Response);

      const result = await server["handleToolCall"]({
        method: "tools/call",
        params: {
          name: "get_chart_image",
          arguments: {
            realm: "Jobs",
            group_by: "none",
            statistic: "total_cpu_hours",
            start_date: "2024-01-01",
            end_date: "2024-12-31",
            format: "svg",
          },
        },
      });

      expect(result.content[0].type).toBe("text");
      const text = getText(result);
      expect(text).toContain("SVG");
      expect(text).toContain("<svg>chart</svg>");
    });
  });
});

describe("latest data day probe", () => {
  let probeServer: InstanceType<typeof XDMoDMetricsServer>;
  const day = (d: string) => Date.parse(`${d}T05:00:00Z`);
  const probeResponse = (y: (number | null)[]) =>
    mockResponse({
      success: true,
      data: [
        {
          hc_jsonstore: {
            data: [
              {
                name: "Number of Jobs Ended",
                x: [day("2026-09-28"), day("2026-09-29"), day("2026-09-30"), day("2026-10-01")],
                y,
              },
            ],
          },
        },
      ],
    });

  beforeEach(() => {
    mockFetch.mockReset();
    vi.useFakeTimers({ now: new Date("2026-11-09T12:00:00Z"), toFake: ["Date"] });
    probeServer = new XDMoDMetricsServer();
    // The per-resource probe has its own tests.
    probeServer["resourceDataDays"] = async () => null;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("asks for 120 days of daily job counts and returns the last non-zero day", async () => {
    mockFetch.mockResolvedValueOnce(probeResponse([5, 6, 7, 0]));

    expect(await probeServer["latestDataDay"]("Jobs")).toBe("2026-09-30");

    const body = mockFetch.mock.calls[0][1].body as URLSearchParams;
    expect(body.get("realm")).toBe("Jobs");
    expect(body.get("group_by")).toBe("none");
    expect(body.get("statistic")).toBe("job_count");
    expect(body.get("dataset_type")).toBe("timeseries");
    expect(body.get("aggregation_unit")).toBe("Day");
    expect(body.get("end_date")).toBe("2026-11-09");
    expect(body.get("start_date")).toBe("2026-07-13");
  });

  test("ignores null days and caches per realm", async () => {
    mockFetch.mockResolvedValueOnce(probeResponse([5, 6, null, null]));

    expect(await probeServer["latestDataDay"]("Jobs")).toBe("2026-09-29");
    expect(await probeServer["latestDataDay"]("Jobs")).toBe("2026-09-29");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  test("remembers a failure for five minutes, then probes again", async () => {
    mockFetch.mockResolvedValueOnce(mockResponse(null, false, 500));
    expect(await probeServer["latestDataDay"]("Jobs")).toBeNull();
    expect(await probeServer["latestDataDay"]("Jobs")).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date("2026-11-09T12:05:01Z"));
    mockFetch.mockRejectedValueOnce(new Error("down"));
    expect(await probeServer["latestDataDay"]("Jobs")).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(2);

    vi.setSystemTime(new Date("2026-11-09T12:10:02Z"));
    mockFetch.mockResolvedValueOnce(probeResponse([1, 0, 0, 0]));
    expect(await probeServer["latestDataDay"]("Jobs")).toBe("2026-09-28");
  });

  test("gives up after the timeout and the tool still answers", async () => {
    probeServer["probeTimeoutMs"] = 10;
    const x = [1785556800000, 1788235200000, 1790827200000];
    mockFetch
      .mockResolvedValueOnce(
        mockResponse({ success: true, data: [{ hc_jsonstore: { data: [{ name: "A", x, y: [1, 2, 3] }] } }] })
      )
      .mockImplementationOnce(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) =>
            init.signal!.addEventListener("abort", () => reject(init.signal!.reason))
          )
      );
    const result = (await probeServer["handleToolCall"]({
      method: "tools/call",
      params: {
        name: "get_chart_data",
        arguments: {
          realm: "Jobs",
          group_by: "resource",
          statistic: "job_count",
          start_date: "2026-08-01",
          end_date: "2026-10-31",
          dataset_type: "timeseries",
          aggregation_unit: "Month",
        },
      },
    })) as { content: { text: string }[]; structuredContent?: { chart: ChartPayload } };

    expect(result.content[0].text).toMatch(/^Chart Data for/);
    expect(result.structuredContent!.chart.data_through).toBe("2026-10-01");
    expect(result.structuredContent!.chart.data_through_precision).toBe("period");
  });

  test("starts beside the chart request", async () => {
    let releaseChart!: (r: Response) => void;
    const x = [1785556800000, 1788235200000, 1790827200000];
    mockFetch
      .mockImplementationOnce(() => new Promise<Response>((resolve) => (releaseChart = resolve)))
      .mockResolvedValueOnce(probeResponse([5, 6, 7, 8]));
    const pending = probeServer["handleToolCall"]({
      method: "tools/call",
      params: {
        name: "get_chart_data",
        arguments: {
          realm: "Jobs",
          group_by: "resource",
          statistic: "job_count",
          start_date: "2026-08-01",
          end_date: "2026-10-31",
          dataset_type: "timeseries",
          aggregation_unit: "Month",
        },
      },
    });
    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
    expect((mockFetch.mock.calls[1][1].body as URLSearchParams).get("aggregation_unit")).toBe("Day");
    releaseChart(
      mockResponse({ success: true, data: [{ hc_jsonstore: { data: [{ name: "A", x, y: [1, 2, 3] }] } }] })
    );
    await pending;
  });

  test("concurrent cold calls share one probe request", async () => {
    let release!: (r: Response) => void;
    mockFetch.mockImplementationOnce(() => new Promise<Response>((resolve) => (release = resolve)));
    const first = probeServer["latestDataDay"]("Jobs");
    const second = probeServer["latestDataDay"]("Jobs");
    release(probeResponse([5, 6, 7, 0]));

    expect(await first).toBe("2026-09-30");
    expect(await second).toBe("2026-09-30");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  test("skips realms it has no count statistic for", async () => {
    expect(await probeServer["latestDataDay"]("Storage")).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  test("get_chart_data still answers when the probe fails", async () => {
    const x = [1785556800000, 1788235200000, 1790827200000];
    mockFetch
      .mockResolvedValueOnce(
        mockResponse({ success: true, data: [{ hc_jsonstore: { data: [{ name: "A", x, y: [1, 2, 3] }] } }] })
      )
      .mockRejectedValueOnce(new Error("probe down"));
    const result = (await probeServer["handleToolCall"]({
      method: "tools/call",
      params: {
        name: "get_chart_data",
        arguments: {
          realm: "Jobs",
          group_by: "resource",
          statistic: "job_count",
          start_date: "2026-08-01",
          end_date: "2026-10-31",
          dataset_type: "timeseries",
          aggregation_unit: "Month",
        },
      },
    })) as { content: { text: string }[]; structuredContent?: { chart: ChartPayload } };

    expect(result.content[0].text).toMatch(/^Chart Data for/);
    expect(result.structuredContent!.chart.data_through).toBe("2026-10-01");
  });

  test("the per-resource probe asks by resource and returns each one's last day", async () => {
    const fresh = new XDMoDMetricsServer();
    mockFetch.mockResolvedValueOnce(
      mockResponse({
        success: true,
        data: [
          {
            hc_jsonstore: {
              data: [
                { name: "1. Expanse", x: [day("2026-09-28"), day("2026-09-29")], y: [5, 6] },
                { name: "gap connector" },
                { name: "2. Purdue Anvil CPU", x: [day("2026-09-28"), day("2026-09-29")], y: [5, 0] },
                { name: "3. Avg of 4 Others", x: [day("2026-09-29")], y: [1] },
              ],
            },
          },
        ],
      })
    );

    expect(await fresh["resourceDataDays"]("Jobs")).toEqual({
      since: "2026-07-13",
      days: { Expanse: "2026-09-29", "Purdue Anvil CPU": "2026-09-28" },
    });
    const body = mockFetch.mock.calls[0][1].body as URLSearchParams;
    expect(body.get("group_by")).toBe("resource");
    expect(body.get("limit")).toBe("200");
    expect(body.get("aggregation_unit")).toBe("Day");

    // Cached.
    expect((await fresh["resourceDataDays"]("Jobs"))!.days.Expanse).toBe("2026-09-29");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  test("the per-resource probe gives null on failure, remembers it briefly, and skips unknown realms", async () => {
    const fresh = new XDMoDMetricsServer();
    mockFetch.mockRejectedValueOnce(new Error("down"));
    expect(await fresh["resourceDataDays"]("Jobs")).toBeNull();
    expect(await fresh["resourceDataDays"]("Jobs")).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date("2026-11-09T12:05:01Z"));
    mockFetch.mockResolvedValueOnce(mockResponse({ success: true, data: [] }));
    expect(await fresh["resourceDataDays"]("Jobs")).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(await fresh["resourceDataDays"]("Storage")).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  test("concurrent per-resource probes share one request", async () => {
    const fresh = new XDMoDMetricsServer();
    let release!: (r: Response) => void;
    mockFetch.mockImplementationOnce(() => new Promise<Response>((resolve) => (release = resolve)));
    const first = fresh["resourceDataDays"]("Jobs");
    const second = fresh["resourceDataDays"]("Jobs");
    release(probeResponse([5, 6, 7, 0]));

    expect((await first)!.days).toEqual({ "Number of Jobs Ended": "2026-09-30" });
    expect(await second).toBe(await first);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  test("a probe day inside the last period puts the note in the text", async () => {
    const x = [1785556800000, 1788235200000, 1790827200000];
    mockFetch
      .mockResolvedValueOnce(
        mockResponse({ success: true, data: [{ hc_jsonstore: { data: [{ name: "A", x, y: [12, 11, 0.05] }] } }] })
      )
      .mockResolvedValueOnce(probeResponse([5, 6, 7, 8]));
    const result = (await probeServer["handleToolCall"]({
      method: "tools/call",
      params: {
        name: "get_chart_data",
        arguments: {
          realm: "Jobs",
          group_by: "resource",
          statistic: "job_count",
          start_date: "2026-08-01",
          end_date: "2026-10-31",
          dataset_type: "timeseries",
          aggregation_unit: "Month",
        },
      },
    })) as { content: { text: string }[]; structuredContent?: { chart: ChartPayload } };

    expect(result.structuredContent!.chart.last_data_period_partial).toBe(true);
    expect(result.content[0].text).toContain(
      "XDMoD has data only through Oct 1, 2026, so the Oct 2026 value may cover only part of that period. Don't read it as a change."
    );
  });
});
