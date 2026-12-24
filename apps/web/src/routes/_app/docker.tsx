import { createFileRoute } from "@tanstack/react-router";
import { DockerPage } from "@/features/docker/components/docker-page";
import { dockerQueryOptions } from "@/features/docker/docker-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/docker")({
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(dockerQueryOptions())),
  head: () => ({ meta: [{ title: "Docker | Panel" }] }),
  component: DockerPage,
});
