import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import {
  serviceControlSchema,
  serviceDetailSchema,
  servicesListSchema,
  type ServiceAction,
  type ServiceDetail,
  type ServiceUnit,
} from "./services-contracts";

const servicePath = (name: string) => `/services/${encodeURIComponent(name)}`;

export async function listServices(signal?: AbortSignal): Promise<ServiceUnit[]> {
  return (await requestData(api.get<unknown>("/services", { signal }), servicesListSchema)).units;
}

export function getService(name: string, lines: number, signal?: AbortSignal): Promise<ServiceDetail> {
  return requestData(api.get<unknown>(servicePath(name), { params: { lines }, signal }), serviceDetailSchema);
}

/** `confirm` is the name typed, for SSH, D-Bus and systemd's own units. */
export async function controlService(name: string, action: ServiceAction, confirm?: string): Promise<ServiceUnit> {
  const body = confirm === undefined ? { action } : { action, confirm };
  return (await requestData(api.post<unknown>(`${servicePath(name)}/control`, body), serviceControlSchema)).unit;
}
