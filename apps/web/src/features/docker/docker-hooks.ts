import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { controlContainer, getContainerLogs, getDockerOverview, getDockerStats, removeImage } from "./docker-api";
import type { ContainerAction } from "./docker-contracts";
import { dockerKeys } from "./docker-keys";

/** Containers start and stop without the panel (restart policies, compose). */
const OVERVIEW_REFRESH_MS = 15_000;
/** CPU use is worked out between two samples, so this is also its window. */
export const STATS_REFRESH_MS = 5_000;

export const dockerQueryOptions = () =>
  queryOptions({
    queryKey: dockerKeys.overview(),
    queryFn: ({ signal }) => getDockerOverview(signal),
    refetchInterval: OVERVIEW_REFRESH_MS,
  });

export function useDocker() {
  return useQuery(dockerQueryOptions());
}

export function useDockerStats(enabled: boolean) {
  return useQuery({
    queryKey: dockerKeys.stats(),
    queryFn: ({ signal }) => getDockerStats(signal),
    refetchInterval: STATS_REFRESH_MS,
    enabled,
  });
}

export function useContainerLogs(id: string, lines: number) {
  return useQuery({
    queryKey: dockerKeys.logs(id, lines),
    queryFn: ({ signal }) => getContainerLogs(id, lines, signal),
    // Logs can hold secrets: never kept once the drawer closes.
    gcTime: 0,
  });
}

export function useControlContainer(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (action: ContainerAction) => controlContainer(id, action),
    onSettled: () => queryClient.invalidateQueries({ queryKey: dockerKeys.all }),
  });
}

export function useRemoveImage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => removeImage(id),
    onSettled: () => queryClient.invalidateQueries({ queryKey: dockerKeys.overview() }),
  });
}
