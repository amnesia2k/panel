import { useRef, useState } from "react";
import { API_ERROR_CODES } from "@/lib/api/error-codes";
import { ApiRequestError } from "@/lib/api/request";
import type { Mode } from "./explorer-api";
import { uploadOne, type UploadItem } from "./upload";

export interface UploadRow {
  name: string;
  sent: number;
  size: number;
  state: "waiting" | "sending" | "done" | "failed" | "exists";
  error?: string;
}

/**
 * Uploads in order, one file at a time, with progress. A name already
 * there isn't replaced unless asked ("Replace" on that row).
 */
export function useUploads(dir: string, mode: Mode, onJob: (id: string) => void) {
  const [rows, setRows] = useState<UploadRow[]>([]);
  const abort = useRef<AbortController | undefined>(undefined);
  const items = useRef(new Map<string, UploadItem>());

  const update = (name: string, patch: Partial<UploadRow>) => setRows((all) => all.map((r) => (r.name === name ? { ...r, ...patch } : r)));

  const sendOne = async (item: UploadItem, replace: boolean, signal: AbortSignal) => {
    update(item.name, { state: "sending", error: undefined });
    try {
      const job = await uploadOne(item, dir, mode, replace, (p) => update(p.name, { sent: p.sent }), signal);
      onJob(job);
      update(item.name, { state: "done", sent: item.file.size });
    } catch (error: unknown) {
      const exists = error instanceof ApiRequestError && error.code === API_ERROR_CODES.conflict && /already there/.test(error.message);
      update(item.name, { state: exists ? "exists" : "failed", error: error instanceof Error ? error.message : "Upload failed." });
    }
  };

  const start = async (list: UploadItem[]) => {
    if (list.length === 0) return;
    const controller = new AbortController();
    abort.current = controller;
    for (const item of list) items.current.set(item.name, item);
    setRows((all) => [
      ...all.filter((r) => !list.some((i) => i.name === r.name)),
      ...list.map((i) => ({ name: i.name, sent: 0, size: i.file.size, state: "waiting" as const })),
    ]);
    for (const item of list) {
      if (controller.signal.aborted) break;
      await sendOne(item, false, controller.signal);
    }
  };

  const replace = async (name: string) => {
    const item = items.current.get(name);
    if (!item) return;
    const controller = new AbortController();
    abort.current = controller;
    await sendOne(item, true, controller.signal);
  };

  return { rows, start, replace, cancel: () => abort.current?.abort(), clear: () => setRows((all) => all.filter((r) => r.state === "sending" || r.state === "waiting")) };
}
