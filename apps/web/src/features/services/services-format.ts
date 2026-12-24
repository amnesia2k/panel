import type { StatusTone } from "@/components/ui/status-tones";
import type { ServiceAction, ServiceUnit } from "./services-contracts";

export const SERVICE_FILTERS = ["all", "running", "failed", "stopped"] as const;
export type ServiceFilter = (typeof SERVICE_FILTERS)[number];

/** "nginx" for nginx.service: the suffix is the same on every row. */
export function shortName(name: string): string {
  return name.endsWith(".service") ? name.slice(0, -".service".length) : name;
}

export function serviceTone(unit: ServiceUnit): StatusTone {
  if (unit.active === "failed") return "danger";
  if (unit.active === "active") return "healthy";
  if (unit.active === "activating" || unit.active === "deactivating" || unit.active === "reloading") return "attention";
  return "neutral";
}

/** What the service is doing, in words. */
export function serviceStateLabel(unit: ServiceUnit): string {
  switch (unit.active) {
    case "active":
      if (unit.sub === "running") return "Running";
      // A one-shot service (a setup script) that ran and finished.
      if (unit.sub === "exited") return "Ran and finished";
      return capitalize(unit.sub || "active");
    case "failed":
      return "Failed";
    case "activating":
      return "Starting";
    case "deactivating":
      return "Stopping";
    case "reloading":
      return "Reloading";
    default:
      return "Stopped";
  }
}

/** Whether it starts at boot, in words. */
export function enabledLabel(enabled: string): string {
  switch (enabled) {
    case "enabled":
    case "enabled-runtime":
      return "Starts at boot";
    case "disabled":
      return "Doesn't start at boot";
    case "static":
      return "Started by other units";
    case "masked":
    case "masked-runtime":
      return "Masked: can't be started";
    case "":
      return "No unit file";
    default:
      return capitalize(enabled);
  }
}

export function matchesFilter(unit: ServiceUnit, filter: ServiceFilter): boolean {
  switch (filter) {
    case "running":
      return unit.active === "active" || unit.active === "reloading";
    case "failed":
      return unit.active === "failed";
    case "stopped":
      return unit.active === "inactive";
    default:
      return true;
  }
}

/** Search by name and description, ignoring case. */
export function filterServices(units: readonly ServiceUnit[], query: string, filter: ServiceFilter): ServiceUnit[] {
  const needle = query.trim().toLowerCase();
  return units.filter(
    (unit) =>
      matchesFilter(unit, filter) &&
      (!needle || unit.name.toLowerCase().includes(needle) || unit.description.toLowerCase().includes(needle)),
  );
}

export function countServices(units: readonly ServiceUnit[]): Record<ServiceFilter, number> {
  return {
    all: units.length,
    running: units.filter((u) => matchesFilter(u, "running")).length,
    failed: units.filter((u) => matchesFilter(u, "failed")).length,
    stopped: units.filter((u) => matchesFilter(u, "stopped")).length,
  };
}

/**
 * The buttons a unit gets, in order. The panel's own units get none (the
 * helper refuses them), and a masked unit can't be started until unmasked.
 */
export function availableActions(unit: ServiceUnit): ServiceAction[] {
  if (unit.guard === "locked") return [];
  const actions: ServiceAction[] = [];
  if (unit.active === "active" || unit.active === "reloading") actions.push("restart", "reload", "stop");
  else if (unit.active === "activating") actions.push("stop");
  else if (!unit.enabled.startsWith("masked")) actions.push("start");
  if (unit.enabled === "enabled") actions.push("disable");
  if (unit.enabled === "disabled") actions.push("enable");
  return actions;
}

/** Actions that can take a service away; the others never cut anyone off. */
export function isRisky(action: ServiceAction): boolean {
  return action === "stop" || action === "restart" || action === "reload" || action === "disable";
}

/** SSH, D-Bus and systemd's own units: the name is typed and the password asked again. */
export function needsTypedConfirm(unit: ServiceUnit, action: ServiceAction): boolean {
  return unit.guard === "confirm" && isRisky(action);
}

/** Stopping or disabling any service is asked about first; the rest just run. */
export function asksFirst(unit: ServiceUnit, action: ServiceAction): boolean {
  return needsTypedConfirm(unit, action) || action === "stop" || action === "disable";
}

export const ACTION_LABEL: Record<ServiceAction, string> = {
  start: "Start",
  stop: "Stop",
  restart: "Restart",
  reload: "Reload",
  enable: "Start at boot",
  disable: "Don't start at boot",
};

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
