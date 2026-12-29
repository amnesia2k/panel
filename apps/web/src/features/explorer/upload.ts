import { explorerApi, type Mode } from "./explorer-api";

/** One file to upload, with its path inside the folder (a/b.txt for a dropped folder). */
export interface UploadItem {
  file: File;
  name: string;
}

export interface UploadProgress {
  name: string;
  sent: number;
  size: number;
}

/** Reads one slice as base64 without building a giant string by hand. */
function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("Couldn't read the file."));
    reader.readAsDataURL(blob);
  });
}

/**
 * Sends one file in the helper's chunk size, in order, then asks the
 * helper to move it into place. Returns the job that does that.
 */
export async function uploadOne(
  item: UploadItem,
  dir: string,
  mode: Mode,
  replace: boolean,
  onProgress: (p: UploadProgress) => void,
  signal: AbortSignal,
): Promise<string> {
  const started = await explorerApi.uploadStart({ dir, name: item.name, size: item.file.size, mode, replace });
  try {
    let sent = 0;
    for (let index = 0; sent < item.file.size; index++) {
      if (signal.aborted) throw new DOMException("Upload cancelled", "AbortError");
      const part = item.file.slice(sent, sent + started.chunkSize);
      await explorerApi.uploadChunk(started.uploadId, index, await toBase64(part), signal);
      sent += part.size;
      onProgress({ name: item.name, sent, size: item.file.size });
    }
    const job = await explorerApi.uploadFinish(started.uploadId);
    return job.jobId;
  } catch (error: unknown) {
    await explorerApi.uploadCancel(started.uploadId).catch(() => undefined);
    throw error;
  }
}

/** The files a folder picker chose, with their folder paths (webkitRelativePath). */
export function itemsFromInput(files: FileList): UploadItem[] {
  return Array.from(files, (file) => ({ file, name: file.webkitRelativePath || file.name }));
}

/** Reads one dropped entry and every file under it, keeping the folder path. */
async function walkEntry(entry: FileSystemEntry, prefix: string, out: UploadItem[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    out.push({ file, name: prefix + entry.name });
    return;
  }
  if (!entry.isDirectory) return;
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  // readEntries answers in batches (100 in Chrome) until it returns none.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) break;
    for (const child of batch) await walkEntry(child, `${prefix}${entry.name}/`, out);
  }
}

/** Everything dropped on the page: files, and folders with what's inside. */
export async function itemsFromDrop(data: DataTransfer): Promise<UploadItem[]> {
  const entries = Array.from(data.items)
    .map((item) => item.webkitGetAsEntry())
    .filter((e): e is FileSystemEntry => e !== null);
  if (entries.length === 0) return Array.from(data.files, (file) => ({ file, name: file.name }));
  const out: UploadItem[] = [];
  for (const entry of entries) await walkEntry(entry, "", out);
  return out;
}
