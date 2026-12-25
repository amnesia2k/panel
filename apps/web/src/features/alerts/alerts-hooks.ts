import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { deleteChannel, deleteRule, getAlerts, saveChannel, saveRule, testChannel } from "./alerts-api";
import type { ChannelInput, RuleInput } from "./alerts-contracts";

const alertsKey = ["alerts"] as const;
/** What is alerting changes on the server's minute; check about as often. */
const ALERTS_REFRESH_MS = 30_000;

export const alertsQueryOptions = () =>
  queryOptions({ queryKey: alertsKey, queryFn: ({ signal }) => getAlerts(signal), refetchInterval: ALERTS_REFRESH_MS });

export function useAlerts() {
  return useQuery(alertsQueryOptions());
}

function useAlertsMutation<T>(run: (input: T) => Promise<unknown>) {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: run, onSettled: () => queryClient.invalidateQueries({ queryKey: alertsKey }) });
}

export const useSaveRule = () => useAlertsMutation(({ rule, id }: { rule: RuleInput; id?: string }) => saveRule(rule, id));
export const useDeleteRule = () => useAlertsMutation((id: string) => deleteRule(id));
export const useSaveChannel = () => useAlertsMutation(({ channel, id }: { channel: ChannelInput; id?: string }) => saveChannel(channel, id));
export const useDeleteChannel = () => useAlertsMutation((id: string) => deleteChannel(id));
export const useTestChannel = () => useAlertsMutation((id: string) => testChannel(id));
