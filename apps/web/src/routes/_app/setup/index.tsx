import { createFileRoute } from "@tanstack/react-router";
import { SetupOverview } from "@/features/setup/components/setup-overview";
import { recipesQueryOptions } from "@/features/setup/setup-hooks";

export const Route = createFileRoute("/_app/setup/")({
  loader: ({ context: { queryClient } }) => queryClient.prefetchQuery(recipesQueryOptions()),
  head: () => ({ meta: [{ title: "Server setup | Panel" }] }),
  component: SetupOverview,
});
