import { createFileRoute } from "@tanstack/react-router";
import { AlertsPage } from "@/features/alerts/components/alerts-page";
import { alertsQueryOptions } from "@/features/alerts/alerts-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/alerts")({
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(alertsQueryOptions())),
  head: () => ({ meta: [{ title: "Alerts | Panel" }] }),
  component: AlertsPage,
});
