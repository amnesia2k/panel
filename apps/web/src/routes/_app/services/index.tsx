import { createFileRoute } from "@tanstack/react-router";
import { ServicesPage } from "@/features/services/components/services-page";
import { servicesQueryOptions } from "@/features/services/services-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/services/")({
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(servicesQueryOptions())),
  head: () => ({ meta: [{ title: "Services | Panel" }] }),
  component: ServicesPage,
});
