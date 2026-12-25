import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLiveStream } from "@/lib/live/use-live-stream";
import { getLogFile, getSchedules, listLogFiles } from "./logs-api";
import { logFileContentSchema } from "./logs-contracts";
import { logsKeys } from "./logs-keys";

/** How often a followed log file is read again. */
export const FILE_FOLLOW_MS = 3_000;

export const logFilesQueryOptions = () =>
  queryOptions({ queryKey: logsKeys.files(), queryFn: ({ signal }) => listLogFiles(signal) });

export const schedulesQueryOptions = () =>
  queryOptions({ queryKey: logsKeys.schedules(), queryFn: ({ signal }) => getSchedules(signal) });

export function useLogFiles() {
  return useQuery(logFilesQueryOptions());
}

export function useSchedules() {
  return useQuery(schedulesQueryOptions());
}

/**
 * A log file's newest lines. While followed, the live socket pushes the
 * file whenever it changes; if the socket is down it is re-read every few
 * seconds instead.
 */
export function useLogFile(path: string, lines: number, follow: boolean) {
  const queryClient = useQueryClient();
  const stream = useLiveStream({
    kind: "logFile",
    enabled: follow,
    resetKey: `${path}\n${lines}`,
    params: () => ({ path, lines }),
    schema: logFileContentSchema,
    onData: (content) => queryClient.setQueryData(logsKeys.file(path, lines), content),
  });
  const query = useQuery({
    queryKey: logsKeys.file(path, lines),
    queryFn: ({ signal }) => getLogFile(path, lines, signal),
    refetchInterval: follow && !stream.live ? FILE_FOLLOW_MS : false,
    // Logs can hold secrets: not kept after the viewer closes.
    gcTime: 0,
  });
  return Object.assign(query, { streaming: stream.live });
}
