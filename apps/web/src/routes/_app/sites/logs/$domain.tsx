import { createFileRoute } from "@tanstack/react-router";
import { SiteLogsPage } from "@/features/sites/components/site-logs-page";

export const Route = createFileRoute("/_app/sites/logs/$domain")({
  head: ({ params }) => ({ meta: [{ title: `Logs: ${params.domain} | Panel` }] }),
  component: SiteLogsRoute,
});

function SiteLogsRoute() {
  const { domain } = Route.useParams();
  return <SiteLogsPage domain={domain} />;
}
