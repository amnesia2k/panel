import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { getTerminalSettings, getTerminals } from "./terminal-api";

/** Query keys for the browser terminal. */
export const terminalKeys = {
  all: ["terminals"] as const,
  overview: () => [...terminalKeys.all, "overview"] as const,
  settings: () => [...terminalKeys.all, "settings"] as const,
};

export const terminalsQueryOptions = () =>
  queryOptions({
    queryKey: terminalKeys.overview(),
    queryFn: ({ signal }) => getTerminals(signal),
  });

export function useTerminals() {
  return useQuery(terminalsQueryOptions());
}

export const terminalSettingsQueryOptions = () =>
  queryOptions({
    queryKey: terminalKeys.settings(),
    queryFn: ({ signal }) => getTerminalSettings(signal),
  });

export function useTerminalSettings(enabled: boolean) {
  return useQuery({ ...terminalSettingsQueryOptions(), enabled });
}

/** After a change: the list, the status and the settings are read again. */
export function useRefreshTerminals() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: terminalKeys.all });
}
