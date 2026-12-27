import { queryOptions, useQuery } from "@tanstack/react-query";
import { getEngineActivity, getEngineOverview, getEngineUsers, getHealthTabs } from "./database-health-api";
import { databasesKeys } from "./databases-keys";

/** Running queries change by the second; the tab refreshes on its own while open. */
export const ACTIVITY_REFRESH_MS = 5_000;
/** Sizes and hit rates drift slowly. */
const OVERVIEW_REFRESH_MS = 30_000;

const healthKey = (id: string, part: string) => [...databasesKeys.connection(id), "health", part] as const;

export const healthTabsQueryOptions = (id: string) =>
  queryOptions({
    queryKey: healthKey(id, "tabs"),
    queryFn: ({ signal }) => getHealthTabs(id, signal),
    staleTime: Infinity,
  });

export function useHealthTabs(id: string) {
  return useQuery(healthTabsQueryOptions(id));
}

export function useEngineOverview(id: string) {
  return useQuery({
    queryKey: healthKey(id, "overview"),
    queryFn: ({ signal }) => getEngineOverview(id, signal),
    refetchInterval: OVERVIEW_REFRESH_MS,
    gcTime: 0,
  });
}

export function useEngineActivity(id: string, paused: boolean) {
  return useQuery({
    queryKey: healthKey(id, "activity"),
    queryFn: ({ signal }) => getEngineActivity(id, signal),
    // Only while the page is visible (TanStack pauses intervals in a hidden tab).
    refetchInterval: paused ? false : ACTIVITY_REFRESH_MS,
    gcTime: 0,
  });
}

export function useEngineUsers(id: string) {
  return useQuery({
    queryKey: healthKey(id, "users"),
    queryFn: ({ signal }) => getEngineUsers(id, signal),
    gcTime: 0,
  });
}
