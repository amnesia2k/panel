import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { checkForUpdates, getUpdateOverview, getUpdateStatus } from "./updates-api";
import { updatesKeys } from "./updates-keys";

/** The API checks GitHub once a day; the page asks it every half hour. */
const OVERVIEW_REFRESH_MS = 30 * 60 * 1000;
/** While an update runs, its progress is read every two seconds. */
const STATUS_POLL_MS = 2_000;

export const updateOverviewQueryOptions = () =>
  queryOptions({
    queryKey: updatesKeys.overview(),
    queryFn: ({ signal }) => getUpdateOverview(signal),
    refetchInterval: OVERVIEW_REFRESH_MS,
  });

export function useUpdateOverview() {
  return useQuery(updateOverviewQueryOptions());
}

export function useCheckForUpdates() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: checkForUpdates,
    onSuccess: (overview) => queryClient.setQueryData(updatesKeys.overview(), overview),
  });
}

/**
 * The last update's progress. Polled while one runs (or was just started):
 * the API and helper restart mid-way, so failed polls are expected and the
 * next one reconnects.
 */
export function useUpdateStatus(enabled: boolean, following: boolean) {
  return useQuery({
    queryKey: updatesKeys.status(),
    queryFn: ({ signal }) => getUpdateStatus(signal),
    enabled,
    retry: false,
    refetchInterval: (query) => (following || query.state.data?.last?.running ? STATUS_POLL_MS : false),
  });
}
