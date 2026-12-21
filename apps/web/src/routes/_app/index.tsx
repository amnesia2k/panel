import { createFileRoute } from "@tanstack/react-router";
import { DashboardOverview } from "@/features/dashboard/components/dashboard-overview";
import { healthQueryOptions } from "@/features/health/health-hooks";
import {
  currentMetricsQueryOptions,
  metricHistoryQueryOptions,
  systemInfoQueryOptions,
} from "@/features/monitoring/monitoring-hooks";

export const Route = createFileRoute("/_app/")({
  // Start every read at once, so the tiles and charts paint together instead of one by one.
  loader: ({ context: { queryClient } }) =>
    Promise.all([
      queryClient.prefetchQuery(healthQueryOptions()),
      queryClient.prefetchQuery(currentMetricsQueryOptions()),
      queryClient.prefetchQuery(metricHistoryQueryOptions("1h")),
      queryClient.prefetchQuery(systemInfoQueryOptions()),
    ]),
  head: () => ({ meta: [{ title: "Dashboard | Panel" }] }),
  component: DashboardOverview,
});
