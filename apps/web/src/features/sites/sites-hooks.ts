import { queryOptions, useQuery } from "@tanstack/react-query";
import { listSites } from "./sites-api";
import { sitesKeys } from "./sites-keys";

export const sitesQueryOptions = () =>
  queryOptions({
    queryKey: sitesKeys.list(),
    queryFn: ({ signal }) => listSites(signal),
  });

export function useSites() {
  return useQuery(sitesQueryOptions());
}
