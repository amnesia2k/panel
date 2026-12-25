import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { addRule, deleteRule, getFirewall } from "./firewall-api";
import type { NewRule } from "./firewall-contracts";

const firewallKey = ["firewall"] as const;

export const firewallQueryOptions = () => queryOptions({ queryKey: firewallKey, queryFn: ({ signal }) => getFirewall(signal) });

export function useFirewall() {
  return useQuery(firewallQueryOptions());
}

export function useAddRule() {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: (rule: NewRule) => addRule(rule), onSettled: () => queryClient.invalidateQueries({ queryKey: firewallKey }) });
}

export function useDeleteRule() {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: (number: number) => deleteRule(number), onSettled: () => queryClient.invalidateQueries({ queryKey: firewallKey }) });
}
