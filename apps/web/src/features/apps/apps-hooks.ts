import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { changeHook, controlApp, getLogs, listAccounts, listApps, listOtherApps, listPorts, saveEnv } from "./apps-api";
import type { AppAction, HookAction } from "./apps-contracts";
import { appsKeys } from "./apps-keys";

/** Status is live: PM2 and Docker change it without the panel. */
const APPS_REFRESH_MS = 15_000;

export const appsQueryOptions = () =>
  queryOptions({
    queryKey: appsKeys.list(),
    queryFn: ({ signal }) => listApps(signal),
    refetchInterval: APPS_REFRESH_MS,
  });

/** Slower than the list: the helper reads every process and folder. Refreshed less often. */
const OTHER_APPS_REFRESH_MS = 60_000;

export const otherAppsQueryOptions = () =>
  queryOptions({
    queryKey: appsKeys.others(),
    queryFn: ({ signal }) => listOtherApps(signal),
    refetchInterval: OTHER_APPS_REFRESH_MS,
  });

export const accountsQueryOptions = () =>
  queryOptions({
    queryKey: appsKeys.accounts(),
    queryFn: ({ signal }) => listAccounts(signal),
  });

export const portsQueryOptions = () =>
  queryOptions({
    queryKey: appsKeys.ports(),
    queryFn: ({ signal }) => listPorts(signal),
  });

export function useApps() {
  return useQuery(appsQueryOptions());
}

export function useOtherApps() {
  return useQuery(otherAppsQueryOptions());
}

export function usePorts() {
  return useQuery(portsQueryOptions());
}

/** Admin only; refreshed by hand, so the page doesn't jump while it is read. */
export function useAppLogs(name: string, lines: number) {
  return useQuery({ queryKey: appsKeys.logs(name, lines), queryFn: ({ signal }) => getLogs(name, lines, signal) });
}

export function useControlApp(name: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (action: AppAction) => controlApp(name, action),
    onSettled: () => queryClient.invalidateQueries({ queryKey: appsKeys.all }),
  });
}

export function useSaveEnv(name: string) {
  return useMutation({ mutationFn: (envFile: string) => saveEnv(name, envFile) });
}

export function useChangeHook(name: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (action: HookAction) => changeHook(name, action),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: appsKeys.list() }),
  });
}
