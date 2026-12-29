import { infiniteQueryOptions, queryOptions, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { explorerApi, type Mode } from "./explorer-api";
import type { Job } from "./explorer-contracts";

/** Query keys for the file explorer. Mode is part of each: root sees more. */
export const explorerKeys = {
  all: ["explorer"] as const,
  list: (path: string, mode: Mode) => [...explorerKeys.all, "list", mode, path] as const,
  info: (path: string, mode: Mode) => [...explorerKeys.all, "info", mode, path] as const,
  content: (path: string, mode: Mode) => [...explorerKeys.all, "content", mode, path] as const,
  accounts: () => [...explorerKeys.all, "accounts"] as const,
  root: () => [...explorerKeys.all, "root"] as const,
  pins: () => [...explorerKeys.all, "pins"] as const,
  job: (id: string) => [...explorerKeys.all, "job", id] as const,
};

/** How often a running job is asked for its progress. */
const JOB_POLL_MS = 700;

/** A folder, page by page (5,000 names each). */
export const listingQueryOptions = (path: string, mode: Mode) =>
  infiniteQueryOptions({
    queryKey: explorerKeys.list(path, mode),
    queryFn: ({ pageParam, signal }) => explorerApi.list(path, mode, pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: (last) => {
      const next = last.offset + last.entries.length;
      return last.entries.length > 0 && next < last.total ? next : undefined;
    },
    retry: false,
  });

export function useListing(path: string, mode: Mode) {
  return useInfiniteQuery(listingQueryOptions(path, mode));
}

export function useInfo(path: string | undefined, mode: Mode) {
  return useQuery({
    queryKey: explorerKeys.info(path ?? "", mode),
    queryFn: ({ signal }) => explorerApi.info(path ?? "/", mode, signal),
    enabled: path !== undefined,
    retry: false,
  });
}

/**
 * A file to view. Not retried (a 1006 asks for the password instead) and
 * dropped from the cache once closed, since it may be a secret.
 */
export function useContent(path: string | undefined, mode: Mode) {
  return useQuery({
    queryKey: explorerKeys.content(path ?? "", mode),
    queryFn: ({ signal }) => explorerApi.content(path ?? "/", mode, signal),
    enabled: path !== undefined,
    retry: false,
    gcTime: 0,
  });
}

export const accountsQueryOptions = () =>
  queryOptions({
    queryKey: explorerKeys.accounts(),
    queryFn: ({ signal }) => explorerApi.accounts(signal),
    staleTime: 5 * 60_000,
  });

export function useAccounts() {
  return useQuery(accountsQueryOptions());
}

export function useRootStatus() {
  return useQuery({ queryKey: explorerKeys.root(), queryFn: ({ signal }) => explorerApi.rootStatus(signal) });
}

export function usePins() {
  return useQuery({ queryKey: explorerKeys.pins(), queryFn: ({ signal }) => explorerApi.pins(signal) });
}

/** Follows a job until it ends, then refreshes the folders it touched. */
export function useJob(id: string | undefined) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: explorerKeys.job(id ?? ""),
    queryFn: ({ signal }) => explorerApi.job(id ?? "", signal),
    enabled: id !== undefined,
    refetchInterval: (q) => (q.state.data?.state === "running" || q.state.data === undefined ? JOB_POLL_MS : false),
  });
  const state = query.data?.state;
  useEffect(() => {
    if (state && state !== "running" && query.data?.kind !== "sizes") {
      void queryClient.invalidateQueries({ queryKey: [...explorerKeys.all, "list"] });
    }
  }, [state, query.data?.kind, queryClient]);
  return query;
}

export function isFinished(job: Job | undefined): boolean {
  return job !== undefined && job.state !== "running";
}

/** Seconds left on View as root, counting down between polls. */
export function useCountdown(seconds: number | undefined): number {
  const [from, setFrom] = useState(seconds);
  const [ticks, setTicks] = useState(0);
  // A new answer from the server restarts the count from it.
  if (from !== seconds) {
    setFrom(seconds);
    setTicks(0);
  }
  useEffect(() => {
    if (!seconds) return;
    const timer = window.setInterval(() => setTicks((t) => t + 1), 1000);
    return () => window.clearInterval(timer);
  }, [seconds]);
  return Math.max(0, (seconds ?? 0) - ticks);
}
