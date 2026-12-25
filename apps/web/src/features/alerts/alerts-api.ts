import { z } from "zod";
import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import {
  alertChannelSchema,
  alertRuleSchema,
  alertsOverviewSchema,
  testSentSchema,
  type AlertsOverview,
  type ChannelInput,
  type RuleInput,
} from "./alerts-contracts";

const nothing = z.null();

export function getAlerts(signal?: AbortSignal): Promise<AlertsOverview> {
  return requestData(api.get<unknown>("/alerts", { signal }), alertsOverviewSchema);
}

export function saveRule(rule: RuleInput, id?: string) {
  const request = id ? api.put<unknown>(`/alerts/rules/${id}`, rule) : api.post<unknown>("/alerts/rules", rule);
  return requestData(request, alertRuleSchema);
}

export function deleteRule(id: string) {
  return requestData(api.delete<unknown>(`/alerts/rules/${id}`), nothing);
}

export function saveChannel(channel: ChannelInput, id?: string) {
  const request = id ? api.put<unknown>(`/alerts/channels/${id}`, channel) : api.post<unknown>("/alerts/channels", channel);
  return requestData(request, alertChannelSchema);
}

export function deleteChannel(id: string) {
  return requestData(api.delete<unknown>(`/alerts/channels/${id}`), nothing);
}

export function testChannel(id: string) {
  return requestData(api.post<unknown>(`/alerts/channels/${id}/test`, {}), testSentSchema);
}
