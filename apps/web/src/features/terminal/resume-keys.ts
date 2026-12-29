/**
 * The resume key of each terminal this browser opened. Kept in
 * localStorage, so a reload, an accidental tab close or another tab of the
 * same browser can reattach without the password, while a copied session
 * cookie on another computer can't (the helper checks the key).
 */
const STORAGE_KEY = "panel.terminal.resume";

/** At most this many kept: the server allows 4 per person, so more are stale. */
const MAX_KEPT = 16;

type ResumeMap = Record<string, string>;

function isResumeMap(value: unknown): value is ResumeMap {
  return typeof value === "object" && value !== null && Object.values(value).every((v) => typeof v === "string");
}

function readAll(storage: Pick<Storage, "getItem">): ResumeMap {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return isResumeMap(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeAll(map: ResumeMap, storage: Pick<Storage, "setItem">): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Blocked storage: reattaching after a reload won't work, the rest does.
  }
}

export function resumeKeyFor(id: string, storage: Pick<Storage, "getItem"> = localStorage): string | undefined {
  return readAll(storage)[id];
}

export function rememberResumeKey(id: string, key: string, storage: Pick<Storage, "getItem" | "setItem"> = localStorage): void {
  const entries = Object.entries(readAll(storage)).filter(([other]) => other !== id);
  entries.push([id, key]);
  writeAll(Object.fromEntries(entries.slice(-MAX_KEPT)), storage);
}

export function forgetResumeKey(id: string, storage: Pick<Storage, "getItem" | "setItem"> = localStorage): void {
  const map = readAll(storage);
  if (!(id in map)) return;
  delete map[id];
  writeAll(map, storage);
}

/** Drops keys of terminals the server no longer has. */
export function pruneResumeKeys(liveIds: readonly string[], storage: Pick<Storage, "getItem" | "setItem"> = localStorage): void {
  const live = new Set(liveIds);
  const map = readAll(storage);
  const kept = Object.fromEntries(Object.entries(map).filter(([id]) => live.has(id)));
  if (Object.keys(kept).length !== Object.keys(map).length) writeAll(kept, storage);
}
