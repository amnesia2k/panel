import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import {
  journalSchema,
  logFileContentSchema,
  logFilesSchema,
  schedulesSchema,
  type JournalFilters,
  type JournalPage,
  type LogFile,
  type LogFileContent,
  type Schedules,
} from "./logs-contracts";

/** `after` is a cursor from an earlier page: only newer lines. */
export function getJournal(filters: JournalFilters, after?: string, signal?: AbortSignal): Promise<JournalPage> {
  const params: Record<string, string | number> = { lines: filters.lines };
  if (filters.unit) params.unit = filters.unit;
  if (filters.priority !== undefined) params.priority = filters.priority;
  if (filters.since) params.since = filters.since;
  if (after) params.after = after;
  return requestData(api.get<unknown>("/logs/journal", { params, signal }), journalSchema);
}

export async function listLogFiles(signal?: AbortSignal): Promise<LogFile[]> {
  return (await requestData(api.get<unknown>("/logs/files", { signal }), logFilesSchema)).files;
}

export function getLogFile(path: string, lines: number, signal?: AbortSignal): Promise<LogFileContent> {
  return requestData(api.get<unknown>("/logs/file", { params: { path, lines }, signal }), logFileContentSchema);
}

export function getSchedules(signal?: AbortSignal): Promise<Schedules> {
  return requestData(api.get<unknown>("/logs/schedules", { signal }), schedulesSchema);
}
