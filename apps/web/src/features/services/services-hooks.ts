import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { controlService, getService, listServices } from "./services-api";
import type { ServiceAction } from "./services-contracts";
import { servicesKeys } from "./services-keys";

/** Services change without the panel (crashes, timers), so the list stays fresh. */
const LIST_REFRESH_MS = 15_000;
/** A unit's page also follows its journal. */
const DETAIL_REFRESH_MS = 5_000;

export const servicesQueryOptions = () =>
  queryOptions({
    queryKey: servicesKeys.list(),
    queryFn: ({ signal }) => listServices(signal),
    refetchInterval: LIST_REFRESH_MS,
  });

export const serviceQueryOptions = (name: string, lines: number) =>
  queryOptions({
    queryKey: servicesKeys.detail(name, lines),
    queryFn: ({ signal }) => getService(name, lines, signal),
    refetchInterval: DETAIL_REFRESH_MS,
  });

export function useServices() {
  return useQuery(servicesQueryOptions());
}

export function useService(name: string, lines: number) {
  return useQuery(serviceQueryOptions(name, lines));
}

export function useControlService(name: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ action, confirm }: { action: ServiceAction; confirm?: string }) => controlService(name, action, confirm),
    onSettled: () => queryClient.invalidateQueries({ queryKey: servicesKeys.all }),
  });
}
