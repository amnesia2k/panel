import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import { basePath } from "@/lib/base-path";
import {
  accountsSchema,
  cancelSchema,
  changeSchema,
  chunkSchema,
  completionSchema,
  contentSchema,
  downloadStartedSchema,
  infoSchema,
  jobSchema,
  jobStartedSchema,
  listingSchema,
  pinsSchema,
  previewSchema,
  rootStatusSchema,
  saveResultSchema,
  searchSchema,
  uploadStartedSchema,
} from "./explorer-contracts";

/** "self" acts as the logged-in account; "root" needs View as root on. */
export type Mode = "self" | "root";

const BASE = "/files/explorer";
/** One listing page: the helper's own cap. */
export const PAGE_SIZE = 5000;
/** Search walks for up to 10 s in the helper; the default 15 s client timeout is too close. */
const SEARCH_TIMEOUT_MS = 30_000;
/** A 1 MiB chunk on a slow uplink. */
const CHUNK_TIMEOUT_MS = 120_000;

export const explorerApi = {
  list: (path: string, mode: Mode, offset: number, signal?: AbortSignal) =>
    requestData(api.get<unknown>(`${BASE}/ls`, { params: { path, mode, offset, limit: PAGE_SIZE }, signal }), listingSchema),
  info: (path: string, mode: Mode, signal?: AbortSignal) =>
    requestData(api.get<unknown>(`${BASE}/info`, { params: { path, mode }, signal }), infoSchema),
  content: (path: string, mode: Mode, signal?: AbortSignal) =>
    requestData(api.get<unknown>(`${BASE}/content`, { params: { path, mode }, signal }), contentSchema),
  save: (body: { path: string; mode: Mode; fileContent: string; baseSha256: string; confirm?: string }) =>
    requestData(api.put<unknown>(`${BASE}/content`, body), saveResultSchema),
  complete: (path: string, mode: Mode, signal?: AbortSignal) =>
    requestData(api.get<unknown>(`${BASE}/complete`, { params: { path, mode }, signal }), completionSchema),
  search: (path: string, mode: Mode, query: string, signal?: AbortSignal) =>
    requestData(api.get<unknown>(`${BASE}/search`, { params: { path, mode, query }, signal, timeout: SEARCH_TIMEOUT_MS }), searchSchema),
  sizes: (path: string, mode: Mode) => requestData(api.post<unknown>(`${BASE}/sizes`, { path, mode }), jobStartedSchema),
  job: (id: string, signal?: AbortSignal) => requestData(api.get<unknown>(`${BASE}/jobs/${id}`, { signal }), jobSchema),
  cancelJob: (id: string) => requestData(api.delete<unknown>(`${BASE}/jobs/${id}`), cancelSchema),
  preview: (path: string, mode: Mode, signal?: AbortSignal) =>
    requestData(api.get<unknown>(`${BASE}/preview`, { params: { path, mode }, signal }), previewSchema),
  make: (path: string, mode: Mode, kind: "file" | "dir", confirm = "") =>
    requestData(api.post<unknown>(`${BASE}/make`, { path, mode, kind, confirm }), changeSchema),
  move: (from: string, to: string, mode: Mode, confirm = "") =>
    requestData(api.post<unknown>(`${BASE}/move`, { from, to, mode, confirm }), changeSchema),
  copy: (from: string, to: string, mode: Mode, confirm = "") =>
    requestData(api.post<unknown>(`${BASE}/copy`, { from, to, mode, confirm }), changeSchema),
  remove: (path: string, mode: Mode, confirm = "") => requestData(api.post<unknown>(`${BASE}/remove`, { path, mode, confirm }), changeSchema),
  chmod: (path: string, mode: Mode, perm: number, recursive: boolean, confirm = "") =>
    requestData(api.post<unknown>(`${BASE}/chmod`, { path, mode, perm, recursive, confirm }), changeSchema),
  chown: (path: string, mode: Mode, owner: string, group: string, recursive: boolean, confirm = "") =>
    requestData(api.post<unknown>(`${BASE}/chown`, { path, mode, owner, group, recursive, confirm }), changeSchema),
  uploadStart: (body: { dir: string; name: string; size: number; mode: Mode; replace: boolean }) =>
    requestData(api.post<unknown>(`${BASE}/uploads`, body), uploadStartedSchema),
  uploadChunk: (id: string, index: number, data: string, signal?: AbortSignal) =>
    requestData(api.put<unknown>(`${BASE}/uploads/${id}/chunks/${index}`, { data }, { signal, timeout: CHUNK_TIMEOUT_MS }), chunkSchema),
  uploadFinish: (id: string) => requestData(api.post<unknown>(`${BASE}/uploads/${id}/finish`), jobStartedSchema),
  uploadCancel: (id: string) => requestData(api.delete<unknown>(`${BASE}/uploads/${id}`), cancelSchema),
  downloadStart: (path: string, mode: Mode, format: "file" | "tar.gz" | "zip", names?: string[]) =>
    requestData(api.post<unknown>(`${BASE}/downloads`, { path, mode, format, ...(names ? { names } : {}) }), downloadStartedSchema),
  compress: (body: { dir: string; names: string[]; name: string; format: "tar.gz" | "zip"; mode: Mode }) =>
    requestData(api.post<unknown>(`${BASE}/compress`, body), jobStartedSchema),
  extract: (path: string, dest: string, mode: Mode) => requestData(api.post<unknown>(`${BASE}/extract`, { path, dest, mode }), jobStartedSchema),
  accounts: (signal?: AbortSignal) => requestData(api.get<unknown>(`${BASE}/accounts`, { signal }), accountsSchema),
  rootStatus: (signal?: AbortSignal) => requestData(api.get<unknown>(`${BASE}/root`, { signal }), rootStatusSchema),
  rootOn: () => requestData(api.post<unknown>(`${BASE}/root`), rootStatusSchema),
  rootOff: () => requestData(api.delete<unknown>(`${BASE}/root`), rootStatusSchema),
  pins: (signal?: AbortSignal) => requestData(api.get<unknown>("/files/pins", { signal }), pinsSchema),
  pin: (path: string) => requestData(api.post<unknown>("/files/pins", { path }), pinsSchema),
  unpin: (path: string) => requestData(api.delete<unknown>("/files/pins", { params: { path } }), pinsSchema),
};

/** The GET a started download streams from; the browser saves it to disk. */
export function downloadUrl(downloadId: string): string {
  return `${basePath()}/api/v1${BASE}/downloads/${downloadId}`;
}

/**
 * Switches View as root off as the tab closes, so it never outlives the
 * page. sendBeacon can't send DELETE or the CSRF header, so this is a
 * best effort with fetch keepalive; the helper's 15 minutes is the backstop.
 */
export function rootOffOnLeave(csrfToken: string | undefined): void {
  void fetch(`${basePath()}/api/v1${BASE}/root`, {
    method: "DELETE",
    keepalive: true,
    credentials: "same-origin",
    headers: csrfToken ? { "X-CSRF-Token": csrfToken } : {},
  }).catch(() => undefined);
}
