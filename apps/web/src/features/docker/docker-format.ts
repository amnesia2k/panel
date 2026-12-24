import type { StatusTone } from "@/components/ui/status-tones";
import type { DockerContainer, DockerImage, DockerStat } from "./docker-contracts";

/** A group of containers: one Compose project, or the ones started by hand. */
export interface ContainerGroup {
  /** The Compose project, or undefined for containers started on their own. */
  project?: string;
  workingDir?: string;
  containers: DockerContainer[];
}

/** Compose projects by name, then containers started on their own. */
export function groupContainers(containers: readonly DockerContainer[]): ContainerGroup[] {
  const byProject = new Map<string, ContainerGroup>();
  const loose: DockerContainer[] = [];
  for (const c of containers) {
    if (!c.project) {
      loose.push(c);
      continue;
    }
    const group = byProject.get(c.project) ?? { project: c.project, workingDir: c.workingDir, containers: [] };
    group.containers.push(c);
    byProject.set(c.project, group);
  }
  const groups = [...byProject.values()].sort((a, b) => (a.project ?? "").localeCompare(b.project ?? ""));
  return loose.length > 0 ? [...groups, { containers: loose }] : groups;
}

export function containerTone(c: DockerContainer): StatusTone {
  if (c.state === "running") return "healthy";
  if (c.state === "restarting" || c.state === "paused" || c.state === "created") return "attention";
  if (c.state === "dead" || /^Exited \((?!0\))/.test(c.status)) return "danger";
  return "neutral";
}

export function containerStateLabel(c: DockerContainer): string {
  switch (c.state) {
    case "running":
      return "Running";
    case "exited":
      return /^Exited \(0\)/.test(c.status) ? "Stopped" : "Crashed";
    case "restarting":
      return "Restarting";
    case "paused":
      return "Paused";
    case "created":
      return "Never started";
    case "dead":
      return "Dead";
    default:
      return c.state;
  }
}

/** "8080 → 3000", or "3000" when the port isn't published on the host. */
export function formatPort(p: DockerContainer["ports"][number]): string {
  const proto = p.type === "tcp" ? "" : `/${p.type}`;
  return p.public ? `${p.public} → ${p.private}${proto}` : `${p.private}${proto}`;
}

/** The first port published on the host, for "Create a site for it". */
export function firstPublicPort(c: DockerContainer): number | undefined {
  return c.ports.find((p) => p.public !== undefined)?.public;
}

/**
 * CPU use between two samples, as a percentage of the whole machine
 * (100% means every core is busy), like the dashboard's CPU figure.
 * Undefined until there are two samples to compare.
 */
export function cpuPercent(previous: DockerStat | undefined, current: DockerStat): number | undefined {
  if (!previous) return undefined;
  const cpu = current.cpuTotal - previous.cpuTotal;
  const system = current.systemTotal - previous.systemTotal;
  if (cpu < 0 || system <= 0) return undefined;
  return Math.min(100, (cpu / system) * 100);
}

/** "a1b2c3d4e5f6": the 12 characters Docker itself shows. */
export function shortId(id: string): string {
  return id.replace(/^sha256:/, "").slice(0, 12);
}

/** The image's first tag, or its short ID when untagged. */
export function imageName(image: DockerImage): string {
  return image.tags[0] ?? `<untagged> ${shortId(image.id)}`;
}

/** An image can be removed when nothing uses it; -1 means Docker didn't count, so Docker decides. */
export function imageInUse(image: DockerImage): boolean {
  return image.containers > 0;
}
