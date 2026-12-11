import { queryOptions, useQuery } from "@tanstack/react-query";
import { getHealth } from "./health-api";
import { healthKeys } from "./health-keys";

/** How often the dashboard re-checks the API and helper. */
const HEALTH_POLL_MS = 5_000;

export const healthQueryOptions = () =>
  queryOptions({
    queryKey: healthKeys.status(),
    queryFn: ({ signal }) => getHealth(signal),
    refetchInterval: HEALTH_POLL_MS,
  });

/** Live health of the panel, polled while the page is open. */
export function useHealth() {
  return useQuery(healthQueryOptions());
}
