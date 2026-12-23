import { createFileRoute } from "@tanstack/react-router";
import { AppDetailPage } from "@/features/apps/components/app-detail-page";
import { appsQueryOptions } from "@/features/apps/apps-hooks";

export const Route = createFileRoute("/_app/apps/$name/")({
  loader: ({ context: { queryClient } }) => queryClient.prefetchQuery(appsQueryOptions()),
  head: ({ params }) => ({ meta: [{ title: `${params.name} | Apps | Panel` }] }),
  component: AppRoute,
});

function AppRoute() {
  const { name } = Route.useParams();
  return <AppDetailPage name={name} />;
}
