import { createFileRoute } from "@tanstack/react-router";
import { DatabasesPage } from "@/features/databases/components/databases-page";
import { databasesQueryOptions } from "@/features/databases/databases-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/databases")({
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(databasesQueryOptions())),
  head: () => ({ meta: [{ title: "Databases | Panel" }] }),
  component: DatabasesPage,
});
