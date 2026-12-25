import type { StatusTone } from "@/components/ui/status-tones";
import type { Tool } from "./tools-contracts";

/** The recipes that install and remove one tool (catalog/tool.yaml, tool-remove.yaml). */
export const TOOL_RECIPE = "tool";
export const TOOL_REMOVE_RECIPE = "tool-remove";

/** Where a tool came from, in words. */
export function sourceLabel(tool: Tool): string {
  switch (tool.source) {
    case "apt":
      return "From your distribution's packages";
    case "release":
      return "Official release, installed by Panel";
    case "snap":
      return "Installed as a snap";
    case "manual":
      return "Installed by hand";
    default:
      return "Not installed";
  }
}

export function toolTone(tool: Tool): StatusTone {
  if (!tool.installed) return "neutral";
  return hasUpdate(tool) ? "attention" : "healthy";
}

export function toolStateLabel(tool: Tool): string {
  if (!tool.installed) return "Not installed";
  return hasUpdate(tool) ? "Update available" : "Installed";
}

/** A newer version is in the package lists. apt picks the candidate, so any difference is an upgrade. */
export function hasUpdate(tool: Tool): boolean {
  return tool.source === "apt" && tool.candidate !== "" && tool.candidate !== tool.version;
}

/**
 * Debian versions carry an epoch ("1:") and a packaging revision
 * ("-1ubuntu7"); people know a tool by the part in between.
 */
export function shortVersion(version: string): string {
  const withoutEpoch = version.replace(/^\d+:/, "");
  const dash = withoutEpoch.lastIndexOf("-");
  return dash > 0 ? withoutEpoch.slice(0, dash) : withoutEpoch;
}

/** Panel installs and removes only what apt owns; a tool put there another way is left alone. */
export function canInstall(tool: Tool): boolean {
  return !tool.installed;
}

export function canRemove(tool: Tool): boolean {
  return tool.source === "apt";
}

/** A newer official release can be installed next to the distribution's copy. */
export function canInstallRelease(tool: Tool): boolean {
  return tool.release !== "" && tool.source !== "release" && tool.source !== "manual" && tool.source !== "snap";
}

export function countInstalled(tools: readonly Tool[]): number {
  return tools.filter((tool) => tool.installed).length;
}
