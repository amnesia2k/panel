import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import { z } from "zod";
import {
  dockerLogsSchema,
  dockerOverviewSchema,
  dockerStatsSchema,
  type ContainerAction,
  type DockerOverview,
  type DockerStat,
} from "./docker-contracts";

const containerPath = (id: string) => `/docker/containers/${encodeURIComponent(id)}`;

export function getDockerOverview(signal?: AbortSignal): Promise<DockerOverview> {
  return requestData(api.get<unknown>("/docker", { signal }), dockerOverviewSchema);
}

export async function getDockerStats(signal?: AbortSignal): Promise<DockerStat[]> {
  return (await requestData(api.get<unknown>("/docker/stats", { signal }), dockerStatsSchema)).stats;
}

export async function getContainerLogs(id: string, lines: number, signal?: AbortSignal): Promise<string> {
  return (await requestData(api.get<unknown>(`${containerPath(id)}/logs`, { params: { lines }, signal }), dockerLogsSchema)).text;
}

export async function controlContainer(id: string, action: ContainerAction): Promise<void> {
  await requestData(api.post<unknown>(`${containerPath(id)}/control`, { action }), z.unknown());
}

export async function removeImage(id: string): Promise<void> {
  await requestData(api.delete<unknown>(`/docker/images/${encodeURIComponent(id)}`), z.unknown());
}
