import { describe, expect, it } from "vitest";
import { chartSeries } from "./ts-chart-series";

const T1 = "2026-01-31T10:00:00Z";
const T2 = "2026-01-31T10:01:00Z";

describe("chartSeries", () => {
  it("draws Flux's long form as one line per field and tag set", () => {
    const columns = ["result", "table", "_time", "_value", "_field", "_measurement", "host"];
    const rows = [
      ["_result", 0, T1, 1.5, "usage", "cpu", "web1"],
      ["_result", 0, T2, 2.5, "usage", "cpu", "web1"],
      ["_result", 1, T2, 9, "usage", "cpu", "web2"],
    ];
    const data = chartSeries(columns, rows);
    expect(data?.times).toEqual([Date.parse(T1), Date.parse(T2)]);
    expect(data?.lines).toEqual([
      { label: "cpu usage (host=web1)", values: [1.5, 2.5] },
      { label: "cpu usage (host=web2)", values: [null, 9] },
    ]);
    expect(data?.omitted).toBe(0);
  });

  it("draws InfluxQL's wide form as one line per numeric column", () => {
    const data = chartSeries(
      ["time", "usage", "host", "load"],
      [
        [T2, "3", "web1", 0.2],
        [T1, 1, "web1", null],
      ],
    );
    expect(data?.times).toEqual([Date.parse(T1), Date.parse(T2)]);
    expect(data?.lines.map((l) => l.label)).toEqual(["usage", "load"]);
    expect(data?.lines[0]?.values).toEqual([1, 3]);
    expect(data?.lines[1]?.values).toEqual([null, 0.2]);
  });

  it("keeps two lines and counts the rest", () => {
    const rows = ["a", "b", "c"].map((host) => [T1, 1, "usage", host]);
    const data = chartSeries(["_time", "_value", "_field", "host"], rows);
    expect(data?.lines).toHaveLength(2);
    expect(data?.omitted).toBe(1);
  });

  it("has nothing to draw without a time column or numbers", () => {
    expect(chartSeries(["name", "value"], [["x", 1]])).toBeUndefined();
    expect(chartSeries(["_time", "_value"], [[T1, "not a number"]])).toBeUndefined();
    expect(chartSeries(["time", "host"], [])).toBeUndefined();
  });
});
