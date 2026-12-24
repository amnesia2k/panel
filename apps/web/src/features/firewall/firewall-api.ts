import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import { firewallChangeSchema, firewallSchema, type FirewallRule, type FirewallState, type NewRule } from "./firewall-contracts";

export function getFirewall(signal?: AbortSignal): Promise<FirewallState> {
  return requestData(api.get<unknown>("/firewall/rules", { signal }), firewallSchema);
}

export async function addRule(rule: NewRule): Promise<FirewallRule[]> {
  return (await requestData(api.post<unknown>("/firewall/rules", rule), firewallChangeSchema)).rules;
}

export async function deleteRule(number: number): Promise<FirewallRule[]> {
  return (await requestData(api.delete<unknown>(`/firewall/rules/${number}`), firewallChangeSchema)).rules;
}
