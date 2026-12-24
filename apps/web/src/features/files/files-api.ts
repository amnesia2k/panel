import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import { fileContentSchema, folderSchema, type FileContent, type Folder } from "./files-contracts";

/** Read-only: what a folder inside an app's folder holds. */
export function listFolder(dir: string, path: string, signal?: AbortSignal): Promise<Folder> {
  return requestData(api.get<unknown>("/files", { params: { dir, path }, signal }), folderSchema);
}

/** Read-only: a file's text (its start, when big). Secrets need the password again (1006). */
export function readFile(dir: string, path: string, signal?: AbortSignal): Promise<FileContent> {
  return requestData(api.get<unknown>("/files/content", { params: { dir, path }, signal }), fileContentSchema);
}
