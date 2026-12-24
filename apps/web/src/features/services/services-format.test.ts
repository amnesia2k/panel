import { describe, expect, it } from "vitest";
import type { ServiceUnit } from "./services-contracts";
import {
  asksFirst,
  availableActions,
  countServices,
  enabledLabel,
  filterServices,
  needsTypedConfirm,
  serviceStateLabel,
  serviceTone,
  shortName,
} from "./services-format";

const unit = (over: Partial<ServiceUnit>): ServiceUnit => ({
  name: "nginx.service",
  description: "A high performance web server",
  load: "loaded",
  active: "active",
  sub: "running",
  enabled: "enabled",
  guard: "none",
  ...over,
});

describe("labels", () => {
  it("names the state in words", () => {
    expect(serviceStateLabel(unit({}))).toBe("Running");
    expect(serviceStateLabel(unit({ sub: "exited" }))).toBe("Ran and finished");
    expect(serviceStateLabel(unit({ active: "failed", sub: "failed" }))).toBe("Failed");
    expect(serviceStateLabel(unit({ active: "inactive", sub: "dead" }))).toBe("Stopped");
    expect(serviceTone(unit({ active: "failed" }))).toBe("danger");
    expect(serviceTone(unit({ active: "inactive" }))).toBe("neutral");
  });

  it("says whether it starts at boot", () => {
    expect(enabledLabel("enabled")).toBe("Starts at boot");
    expect(enabledLabel("disabled")).toBe("Doesn't start at boot");
    expect(enabledLabel("static")).toBe("Started by other units");
  });

  it("drops .service", () => {
    expect(shortName("nginx.service")).toBe("nginx");
  });
});

describe("filterServices", () => {
  const units = [
    unit({}),
    unit({ name: "redis-server.service", description: "Advanced key-value store", active: "failed", sub: "failed" }),
    unit({ name: "cron.service", description: "Regular background program processing daemon", active: "inactive", sub: "dead" }),
  ];

  it("searches names and descriptions", () => {
    expect(filterServices(units, "KEY-value", "all").map((u) => u.name)).toEqual(["redis-server.service"]);
    expect(filterServices(units, "nginx", "all")).toHaveLength(1);
  });

  it("filters by state and counts", () => {
    expect(filterServices(units, "", "failed").map((u) => u.name)).toEqual(["redis-server.service"]);
    expect(countServices(units)).toEqual({ all: 3, running: 1, failed: 1, stopped: 1 });
  });
});

describe("actions", () => {
  it("offers what fits the state", () => {
    expect(availableActions(unit({}))).toEqual(["restart", "reload", "stop", "disable"]);
    expect(availableActions(unit({ active: "inactive", enabled: "disabled" }))).toEqual(["start", "enable"]);
    expect(availableActions(unit({ active: "inactive", enabled: "masked" }))).toEqual([]);
    expect(availableActions(unit({ name: "panel-api.service", guard: "locked" }))).toEqual([]);
  });

  it("asks before stopping, and wants the name typed for SSH", () => {
    const ssh = unit({ name: "ssh.service", guard: "confirm" });
    expect(needsTypedConfirm(ssh, "restart")).toBe(true);
    expect(needsTypedConfirm(ssh, "start")).toBe(false);
    expect(asksFirst(unit({}), "stop")).toBe(true);
    expect(asksFirst(unit({}), "restart")).toBe(false);
  });
});
