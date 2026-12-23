import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import { sitesListSchema, type SitesList } from "./sites-contracts";

export function listSites(signal?: AbortSignal): Promise<SitesList> {
  return requestData(api.get<unknown>("/sites", { signal }), sitesListSchema);
}
