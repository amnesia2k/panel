import { describe, expect, it } from "vitest";
import { panelHealthSchema } from "./health-contracts";

describe("panelHealthSchema", () => {
  it("accepts a healthy panel with the helper connected", () => {
    const health = { status: "ok", version: "dev", helper: { reachable: true, version: "dev", uptimeSeconds: 3 } };
    expect(panelHealthSchema.parse(health)).toEqual(health);
  });

  it("accepts a degraded panel that explains why the helper is down", () => {
    const health = { status: "degraded", version: "dev", helper: { reachable: false, error: "connect ENOENT" } };
    expect(panelHealthSchema.parse(health).helper).toEqual({ reachable: false, error: "connect ENOENT" });
  });

  it("rejects a connected helper that reports no version", () => {
    const health = { status: "ok", version: "dev", helper: { reachable: true, uptimeSeconds: 3 } };
    expect(panelHealthSchema.safeParse(health).success).toBe(false);
  });
});
