import { z } from "zod";
import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";

export type LspServer = "typescript" | "eslint";

const startSchema = z.object({
  running: z.boolean(),
  id: z.string().optional(),
  reason: z.string().optional(),
});
export type LspStart = z.infer<typeof startSchema>;

const sendSchema = z.object({ accepted: z.number() });
const stopSchema = z.object({ stopped: z.boolean() });

/** Asks the helper to start the folder's own server; not running comes with the reason. */
export function startLsp(dir: string, server: LspServer): Promise<LspStart> {
  return requestData(api.post<unknown>("/editor/lsp", { dir, server }), startSchema);
}

/** Editor-to-server messages, in order. The stream socket carries the answers. */
export function sendLsp(id: string, lspMessages: string[]): Promise<unknown> {
  return requestData(api.post<unknown>(`/editor/lsp/${id}/messages`, { lspMessages }), sendSchema);
}

export function stopLsp(id: string): Promise<unknown> {
  return requestData(api.delete<unknown>(`/editor/lsp/${id}`), stopSchema);
}

/** wss://host/<base>/api/v1/editor/lsp/<id>/stream, same origin so the session cookie goes along. */
export function lspStreamUrl(location: Pick<Location, "protocol" | "host">, base: string, id: string): string {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${location.host}${base}/api/v1/editor/lsp/${id}/stream`;
}

/** What the stream sends (ENDPOINTS.md › Code editor language servers). */
export const streamFrameSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("lsp"), messages: z.array(z.string()) }),
  z.object({ t: z.literal("state"), running: z.boolean(), reason: z.string().optional() }),
]);
export type StreamFrame = z.infer<typeof streamFrameSchema>;
