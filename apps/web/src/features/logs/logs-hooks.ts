import { queryOptions, useQuery } from "@tanstack/react-query";
import { getLogFile, getSchedules, listLogFiles } from "./logs-api";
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

/** A log file's newest lines; re-read every few seconds while followed. */
export function useLogFile(path: string, lines: number, follow: boolean) {
  return useQuery({
    queryKey: logsKeys.file(path, lines),
    queryFn: ({ signal }) => getLogFile(path, lines, signal),
    refetchInterval: follow ? FILE_FOLLOW_MS : false,
    // Logs can hold secrets: not kept after the viewer closes.
    gcTime: 0,
  });
}
