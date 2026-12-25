import { createFileRoute } from "@tanstack/react-router";
import { ContainerPage } from "@/features/docker/components/container-page";
import { dockerQueryOptions } from "@/features/docker/docker-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/docker_/containers/$id")({
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(dockerQueryOptions())),
  head: () => ({ meta: [{ title: "Container | Panel" }] }),
  component: ContainerRoute,
});

function ContainerRoute() {
  const { id } = Route.useParams();
  return <ContainerPage id={id} />;
}
