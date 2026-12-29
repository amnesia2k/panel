import { describe, expect, it } from "vitest";
import { holdNavigation, navigationHolds } from "./navigation-lock";

describe("navigation holds", () => {
  it("keeps each hold until its own release", () => {
    const releaseA = holdNavigation("A is running");
    const releaseB = holdNavigation("B is running");
    expect(navigationHolds()).toEqual(["A is running", "B is running"]);

    releaseA();
    expect(navigationHolds()).toEqual(["B is running"]);

    // Releasing twice must not drop someone else's hold.
    releaseA();
    expect(navigationHolds()).toEqual(["B is running"]);

    releaseB();
    expect(navigationHolds()).toEqual([]);
  });

  it("keeps two holds with the same reason apart", () => {
    const first = holdNavigation("same");
    const second = holdNavigation("same");
    first();
    expect(navigationHolds()).toEqual(["same"]);
    second();
    expect(navigationHolds()).toEqual([]);
  });
});
