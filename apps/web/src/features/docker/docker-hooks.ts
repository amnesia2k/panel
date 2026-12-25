import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLiveStream } from "@/lib/live/use-live-stream";
import { controlContainer, getContainerLogs, getDockerOverview, getDockerStats, removeImage } from "./docker-api";
import { dockerLogsSchema, dockerStatsSchema, type ContainerAction } from "./docker-contracts";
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

/** How often a followed container's logs are re-read when the live socket is down. */
const LOGS_FOLLOW_MS = 3_000;

/** Pushed over the live socket every 5 s; polled at the same rate while it is down. */
export function useDockerStats(enabled: boolean) {
  const queryClient = useQueryClient();
  const stream = useLiveStream({
    kind: "containerStats",
    enabled,
    resetKey: "",
    params: () => ({}),
    schema: dockerStatsSchema,
    onData: ({ stats }) => queryClient.setQueryData(dockerKeys.stats(), stats),
  });
  return useQuery({
    queryKey: dockerKeys.stats(),
    queryFn: ({ signal }) => getDockerStats(signal),
    refetchInterval: stream.live ? false : STATS_REFRESH_MS,
    enabled,
  });
}

/** A container's newest output; while followed, pushed whenever it changes (or re-read every 3 s without the socket). */
export function useContainerLogs(id: string, lines: number, follow = false) {
  const queryClient = useQueryClient();
  const stream = useLiveStream({
    kind: "containerLogs",
    enabled: follow,
    resetKey: `${id}\n${lines}`,
    params: () => ({ id, lines }),
    schema: dockerLogsSchema,
    onData: ({ text }) => queryClient.setQueryData(dockerKeys.logs(id, lines), text),
  });
  const query = useQuery({
    queryKey: dockerKeys.logs(id, lines),
    queryFn: ({ signal }) => getContainerLogs(id, lines, signal),
    refetchInterval: follow && !stream.live ? LOGS_FOLLOW_MS : false,
    // Logs can hold secrets: never kept once the drawer closes.
    gcTime: 0,
  });
  return Object.assign(query, { streaming: stream.live });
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
