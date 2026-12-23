import { keepPreviousData, queryOptions, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { connectLiveMetrics, type LiveStatus } from "./live-socket";
import { getCurrentMetrics, getMetricHistory, getProcesses, getSshActivity, getSystemInfo, rebootServer } from "./monitoring-api";
import type { HistoryRange, MetricSnapshot, ProcessSort } from "./monitoring-contracts";
import { monitoringKeys } from "./monitoring-keys";
import { appendLive, snapshotToPoint, type MetricPoint } from "./monitoring-series";

/** History gains a point a minute; re-reading it more often finds nothing new. */
const HISTORY_REFRESH_MS = 60_000;
/** Process CPU is measured between requests, so every 5 s reads like top. */
const PROCESSES_REFRESH_MS = 5_000;
/** While the live socket is down, fall back to asking for the latest snapshot. */
const FALLBACK_POLL_MS = 10_000;
/** Rows in the process table. */
export const PROCESS_LIMIT = 15;

export const systemInfoQueryOptions = () =>
  queryOptions({
    queryKey: monitoringKeys.systemInfo(),
    queryFn: ({ signal }) => getSystemInfo(signal),
    // Hostname and OS barely change; addresses and uptime are fine a few minutes old.
    staleTime: 5 * 60_000,
  });

export const currentMetricsQueryOptions = () =>
  queryOptions({
    queryKey: monitoringKeys.current(),
    queryFn: ({ signal }) => getCurrentMetrics(signal),
  });

export const metricHistoryQueryOptions = (range: HistoryRange) =>
  queryOptions({
    queryKey: monitoringKeys.history(range),
    queryFn: ({ signal }) => getMetricHistory(range, signal),
    refetchInterval: HISTORY_REFRESH_MS,
    staleTime: HISTORY_REFRESH_MS,
  });

/** The API reuses the answer for a minute; asking more often finds nothing new. */
const SSH_ACTIVITY_REFRESH_MS = 60_000;

/** Failed SSH logins and bans. Off for a setup-only session, which the helper refuses. */
export function useSshActivity(enabled: boolean) {
  return useQuery({
    queryKey: monitoringKeys.sshActivity(),
    queryFn: ({ signal }) => getSshActivity(signal),
    refetchInterval: SSH_ACTIVITY_REFRESH_MS,
    staleTime: SSH_ACTIVITY_REFRESH_MS,
    enabled,
  });
}

/** Restart the server. */
export function useRebootServer() {
  return useMutation({ mutationFn: rebootServer });
}

/** Facts about the server (hostname for the top bar, OS, addresses). */
export function useSystemInfo() {
  return useQuery(systemInfoQueryOptions());
}

export function useMetricHistory(range: HistoryRange) {
  return useQuery({ ...metricHistoryQueryOptions(range), placeholderData: keepPreviousData });
}

/** The busiest processes, refreshed every few seconds while shown. */
export function useProcesses(sort: ProcessSort) {
  return useQuery({
    queryKey: monitoringKeys.processes(sort, PROCESS_LIMIT),
    queryFn: ({ signal }) => getProcesses(sort, PROCESS_LIMIT, signal),
    refetchInterval: PROCESSES_REFRESH_MS,
    placeholderData: keepPreviousData,
  });
}

export interface LiveMetrics {
  /** False when the server can't be monitored (the API isn't on Linux). */
  available: boolean | undefined;
  latest: MetricSnapshot | undefined;
  /** 2-second points from this page visit, for the live charts. */
  points: MetricPoint[];
  status: LiveStatus;
}

/**
 * Live metrics: the socket pushes a snapshot every 2 s. While the socket is
 * down (a proxy that blocks WebSockets, a restart), the latest snapshot is
 * polled into the same buffer instead, so the numbers never freeze silently.
 */
export function useLiveMetrics(): LiveMetrics {
  const [status, setStatus] = useState<LiveStatus>("connecting");
  const [live, setLive] = useState<{ latest?: MetricSnapshot; points: MetricPoint[] }>({ points: [] });
  // Read once (the route loader prefetches it): says whether monitoring works and fills the tiles at once.
  const current = useQuery(currentMetricsQueryOptions());

  useEffect(() => {
    let pollTimer: number | undefined;
    const record = (snapshot: MetricSnapshot) =>
      setLive((prev) => ({
        latest: prev.latest && prev.latest.at >= snapshot.at ? prev.latest : snapshot,
        points: appendLive(prev.points, snapshotToPoint(snapshot), snapshot.at),
      }));
    const poll = () =>
      getCurrentMetrics()
        .then(({ snapshot }) => snapshot && record(snapshot))
        // A failed poll is retried on the next tick; an ended session is handled by the API client.
        .catch(() => undefined);
    const onStatus = (next: LiveStatus) => {
      setStatus(next);
      if (next === "live") {
        window.clearInterval(pollTimer);
        pollTimer = undefined;
      } else if (pollTimer === undefined) {
        pollTimer = window.setInterval(poll, FALLBACK_POLL_MS);
      }
    };
    const disconnect = connectLiveMetrics({ onSnapshot: record, onStatus });
    return () => {
      disconnect();
      window.clearInterval(pollTimer);
    };
  }, []);

  const latest = live.latest ?? current.data?.snapshot ?? undefined;
  return { available: current.data?.available, latest, points: live.points, status };
}
