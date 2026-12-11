import { api } from "@/lib/api/clients";
import { requestRaw } from "@/lib/api/request";
import { panelHealthSchema, type PanelHealth } from "./health-contracts";

/** The API's health, including whether it can reach the root helper. */
export function getHealth(signal?: AbortSignal): Promise<PanelHealth> {
  return requestRaw(api.get<unknown>("/health", { signal }), panelHealthSchema);
}
