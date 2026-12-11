import { createFileRoute } from "@tanstack/react-router";
import { DashboardOverview } from "@/features/dashboard/components/dashboard-overview";
import { healthQueryOptions } from "@/features/health/health-hooks";

export const Route = createFileRoute("/_app/")({
  loader: ({ context }) => context.queryClient.prefetchQuery(healthQueryOptions()),
  head: () => ({ meta: [{ title: "Dashboard | Panel" }] }),
  component: DashboardOverview,
});
