import { createFileRoute } from "@tanstack/react-router";
import { ServiceDetailPage } from "@/features/services/components/service-detail-page";
import { serviceQueryOptions } from "@/features/services/services-hooks";
import { inBackground } from "@/lib/prefetch";

/** The log size the page opens with (ServiceDetailPage's default). */
const FIRST_LINES = 100;

export const Route = createFileRoute("/_app/services/$name")({
  loader: ({ context: { queryClient }, params }) => inBackground(queryClient.prefetchQuery(serviceQueryOptions(params.name, FIRST_LINES))),
  head: ({ params }) => ({ meta: [{ title: `${params.name} | Panel` }] }),
  component: ServiceRoute,
});

function ServiceRoute() {
  const { name } = Route.useParams();
  return <ServiceDetailPage name={name} />;
}
