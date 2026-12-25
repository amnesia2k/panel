import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import {
  createResultSchema,
  deleteResultSchema,
  gitHeadSchema,
  gitStatusSchema,
  renameResultSchema,
  saveResultSchema,
  type DeleteResult,
  type GitHead,
  type GitStatus,
  type SaveResult,
} from "./editor-contracts";

/**
 * Saves a whole file over the version it was opened at (baseSha256, or
 * "missing" for a new one). A 409 means it changed on the server since.
 */
export function saveFile(input: { dir: string; path: string; fileContent: string; baseSha256: string }): Promise<SaveResult> {
  return requestData(api.put<unknown>("/files/content", input), saveResultSchema);
}

export function createEntry(input: { dir: string; path: string; kind: "file" | "dir" }) {
  return requestData(api.post<unknown>("/files", input), createResultSchema);
}

export function renameEntry(input: { dir: string; from: string; to: string }) {
  return requestData(api.post<unknown>("/files/rename", input), renameResultSchema);
}

/** A file is backed up first; a folder must be empty. Asks for the password again (1006). */
export function deleteEntry(input: { dir: string; path: string }): Promise<DeleteResult> {
  return requestData(api.delete<unknown>("/files", { params: input }), deleteResultSchema);
}

export function gitStatus(dir: string, signal?: AbortSignal): Promise<GitStatus> {
  return requestData(api.get<unknown>("/files/git", { params: { dir }, signal }), gitStatusSchema);
}

export function gitHead(dir: string, path: string): Promise<GitHead> {
  return requestData(api.get<unknown>("/files/git/head", { params: { dir, path } }), gitHeadSchema);
}
