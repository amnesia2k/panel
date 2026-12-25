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

/** The helper's limit for one config file (MaxConfigBytes). */
export const MAX_CONFIG_BYTES = 256 * 1024;

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** ~/.vimrc: a config path as the account would write it. */
export function homePath(path: string): string {
  return `~/${path}`;
}

/** One folder or file name the helper accepts (segmentPattern in config.go). */
const SEGMENT = /^[A-Za-z0-9_.][A-Za-z0-9_.+-]{0,99}$/;

/**
 * A new file typed as a path inside the tool's config folder ("lua/plugins/telescope.lua"),
 * as a path from home, or why it can't be. Only the extensions the tool reads.
 */
export function newConfigPath(folder: string, typed: string, extensions: readonly string[]): { path?: string; error?: string } {
  const name = typed.trim().replace(/^\/+/, "");
  if (!name) return { error: "Type a file name." };
  const parts = name.split("/");
  if (parts.some((part) => part === ".." || part === "." || !SEGMENT.test(part))) {
    return { error: "Use letters, digits, dots, dashes and underscores, with / between folders." };
  }
  if (!extensions.some((ext) => name.endsWith(ext))) return { error: `The name must end in ${extensions.join(" or ")}.` };
  return { path: `${folder}/${name}` };
}
