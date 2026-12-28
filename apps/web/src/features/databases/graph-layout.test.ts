import { describe, expect, it } from "vitest";
import { nodeCaption, propertyColumns, radialLayout } from "./graph-layout";

describe("graph layout", () => {
  it("puts the center in the middle and the rest on a ring", () => {
    const placed = radialLayout("a", ["a", "b", "c", "d", "e"], 400);
    expect(placed.get("a")).toEqual({ x: 200, y: 200 });
    for (const id of ["b", "c", "d", "e"]) {
      const p = placed.get(id);
      expect(p).toBeDefined();
      expect(Math.hypot((p?.x ?? 0) - 200, (p?.y ?? 0) - 200)).toBeCloseTo(152);
    }
    // The first neighbour sits at the top.
    expect(placed.get("b")?.y).toBeCloseTo(48);
  });

  it("places every node once, even on two rings", () => {
    const ids = Array.from({ length: 41 }, (_, i) => `n${String(i)}`);
    const placed = radialLayout(undefined, ids, 600);
    expect(placed.size).toBe(41);
    const spots = new Set([...placed.values()].map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`));
    expect(spots.size).toBe(41);
  });

  it("puts a single node in the middle", () => {
    expect(radialLayout(undefined, ["x"], 100).get("x")).toEqual({ x: 50, y: 50 });
  });

  it("captions a node by its name, else its label", () => {
    expect(nodeCaption({ id: "1", labels: ["Person"], properties: { name: "Ada" } })).toBe("Ada");
    expect(nodeCaption({ id: "1", labels: ["Person"], properties: {} })).toBe("Person");
    expect(nodeCaption({ id: "1", labels: [], properties: { title: "A very long title indeed here" } })).toHaveLength(18);
  });

  it("lists property columns across nodes", () => {
    expect(propertyColumns([{ properties: { b: 1 } }, { properties: { a: 2, b: 3 } }])).toEqual(["a", "b"]);
  });
});
