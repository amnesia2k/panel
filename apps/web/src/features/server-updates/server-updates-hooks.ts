import { queryOptions, useQuery } from "@tanstack/react-query";
import { getServerUpdates } from "./server-updates-api";
import { serverUpdatesKeys } from "./server-updates-keys";

/**
 * The count only moves when apt's lists or the installed packages change,
 * a few times a day: every 15 minutes is plenty for the top bar.
 */
const SERVER_UPDATES_REFRESH_MS = 15 * 60 * 1000;

export const serverUpdatesQueryOptions = () =>
  queryOptions({
    queryKey: serverUpdatesKeys.all,
    queryFn: ({ signal }) => getServerUpdates(signal),
    refetchInterval: SERVER_UPDATES_REFRESH_MS,
    staleTime: 60_000,
  });

export function useServerUpdates(enabled = true) {
  return useQuery({ ...serverUpdatesQueryOptions(), enabled });
}
