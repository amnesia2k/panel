import { createFileRoute } from "@tanstack/react-router";
import { DashboardOverview } from "@/features/dashboard/components/dashboard-overview";
import { healthQueryOptions } from "@/features/health/health-hooks";
import {
  currentMetricsQueryOptions,
  metricHistoryQueryOptions,
  systemInfoQueryOptions,
} from "@/features/monitoring/monitoring-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/")({
  // Start every read at once; each tile shows its own loading state until its answer arrives.
  loader: ({ context: { queryClient } }) =>
    inBackground(
      queryClient.prefetchQuery(healthQueryOptions()),
      queryClient.prefetchQuery(currentMetricsQueryOptions()),
      queryClient.prefetchQuery(metricHistoryQueryOptions("1h")),
      queryClient.prefetchQuery(systemInfoQueryOptions()),
    ),
  head: () => ({ meta: [{ title: "Dashboard | Panel" }] }),
  component: DashboardOverview,
});
