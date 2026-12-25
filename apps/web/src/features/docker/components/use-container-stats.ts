import { useState } from "react";
import type { DockerStat } from "../docker-contracts";
import { cpuPercent } from "../docker-format";
import { useDockerStats } from "../docker-hooks";

export interface ContainerUsage {
  /** Undefined until two samples have arrived. */
  cpu?: number;
  memoryUsed: number;
  memoryLimit: number;
}

interface Sampled {
  /** dataUpdatedAt of the sample these figures come from. */
  at: number;
  byId: Map<string, DockerStat>;
  usage: Map<string, ContainerUsage>;
}

const EMPTY: Sampled = { at: 0, byId: new Map(), usage: new Map() };

/**
 * Live CPU and memory per container. The helper returns raw counters; CPU
 * use is the change between this sample and the one before, kept in state
 * (updated during render when a new sample arrives, as React recommends
 * for values derived from the previous render).
 */
export function useContainerStats(enabled: boolean): Map<string, ContainerUsage> {
  const stats = useDockerStats(enabled);
  const [sampled, setSampled] = useState<Sampled>(EMPTY);

  if (stats.data && stats.dataUpdatedAt !== sampled.at) {
    const byId = new Map<string, DockerStat>();
    const usage = new Map<string, ContainerUsage>();
    for (const stat of stats.data) {
      usage.set(stat.id, { cpu: cpuPercent(sampled.byId.get(stat.id), stat), memoryUsed: stat.memoryUsed, memoryLimit: stat.memoryLimit });
      byId.set(stat.id, stat);
    }
    const next = { at: stats.dataUpdatedAt, byId, usage };
    setSampled(next);
    return next.usage;
  }
  return sampled.usage;
}
