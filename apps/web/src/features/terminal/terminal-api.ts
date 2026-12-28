import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import {
  attachTicketSchema,
  closedTerminalSchema,
  openedTerminalSchema,
  terminalSettingsSchema,
  terminalsOverviewSchema,
  type OpenTerminalRequest,
  type OpenedTerminal,
  type TerminalSettings,
  type TerminalsOverview,
} from "./terminal-contracts";

/** Whether this person may open a terminal, and the ones this login has running. */
export function getTerminals(signal?: AbortSignal): Promise<TerminalsOverview> {
  return requestData(api.get<unknown>("/terminals", { signal }), terminalsOverviewSchema);
}

/**
 * Starts a shell. Needs the password within 5 minutes (1006) and the
 * two-step code when the account has one (1010).
 */
export function openTerminal(request: OpenTerminalRequest): Promise<OpenedTerminal> {
  return requestData(api.post<unknown>("/terminals", request), openedTerminalSchema);
}

/** A one-time ticket for the stream of a terminal this browser opened. */
export async function attachTerminal(id: string, resumeKey: string): Promise<string> {
  const { ticket } = await requestData(api.post<unknown>(`/terminals/${id}/attach`, { resumeKey }), attachTicketSchema);
  return ticket;
}

export async function closeTerminal(id: string): Promise<boolean> {
  const { closed } = await requestData(api.delete<unknown>(`/terminals/${id}`), closedTerminalSchema);
  return closed;
}

export function getTerminalSettings(signal?: AbortSignal): Promise<TerminalSettings> {
  return requestData(api.get<unknown>("/terminals/settings", { signal }), terminalSettingsSchema);
}

/** Admins; needs the password again (1006). */
export function saveTerminalSettings(settings: TerminalSettings): Promise<TerminalSettings> {
  return requestData(api.put<unknown>("/terminals/settings", settings), terminalSettingsSchema);
}

/** wss://host/<base>/api/v1/terminals/<id>/stream?ticket=…, same origin so the session cookie goes along. */
export function terminalStreamUrl(location: Pick<Location, "protocol" | "host">, base: string, id: string, ticket: string): string {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${location.host}${base}/api/v1/terminals/${encodeURIComponent(id)}/stream?ticket=${encodeURIComponent(ticket)}`;
}
