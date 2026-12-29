import { useEffect, useSyncExternalStore } from "react";

/**
 * Work that must keep the page where it is until it ends: a job that is
 * running, whose progress lives only on this page. Someone installed
 * updates, clicked Dashboard, came back and found the "Install updates"
 * button again with no sign the install was still going, and nothing told
 * them whether to wait, reload or start it again. The guard in the app
 * shell reads these (plus any request still in flight) and refuses to
 * leave until they are gone.
 */
const holds = new Map<symbol, string>();
const listeners = new Set<() => void>();
let snapshot: readonly string[] = [];

function publish(): void {
  snapshot = [...holds.values()];
  for (const listener of listeners) listener();
}

/** Keeps navigation locked until the returned function is called. */
export function holdNavigation(reason: string): () => void {
  const key = Symbol(reason);
  holds.set(key, reason);
  publish();
  return () => {
    if (holds.delete(key)) publish();
  };
}

/** What is holding the page right now, in the order it started. */
export function navigationHolds(): readonly string[] {
  return snapshot;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useNavigationHolds(): readonly string[] {
  return useSyncExternalStore(subscribe, navigationHolds);
}

/** Locks navigation while `active` is true, with a reason to show if someone tries to leave. */
export function useNavigationLock(active: boolean, reason: string): void {
  useEffect(() => {
    if (!active) return;
    return holdNavigation(reason);
  }, [active, reason]);
}
