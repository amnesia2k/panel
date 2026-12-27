import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { DatabasePage } from "@/features/databases/components/database-page";
import { DATABASE_TABS, TABLE_VIEWS } from "@/features/databases/database-tabs";
import { healthTabsQueryOptions } from "@/features/databases/database-health-hooks";
import { connectionQueryOptions, treeQueryOptions } from "@/features/databases/databases-hooks";
import { inBackground } from "@/lib/prefetch";

/** ?tab=browse|query|overview|activity|users, and in Browse the table being looked at. */
const searchSchema = z.object({
  tab: z.enum(DATABASE_TABS).catch("browse"),
  database: z.string().max(128).optional().catch(undefined),
  schema: z.string().max(128).optional().catch(undefined),
  table: z.string().max(128).optional().catch(undefined),
  view: z.enum(TABLE_VIEWS).catch("rows"),
});

export const Route = createFileRoute("/_app/databases_/$id")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ database: search.database ?? "" }),
  loader: ({ context: { queryClient }, params, deps }) => {
    inBackground(
      queryClient.prefetchQuery(connectionQueryOptions(params.id)),
      queryClient.prefetchQuery(treeQueryOptions(params.id, deps.database)),
      queryClient.prefetchQuery(healthTabsQueryOptions(params.id)),
    );
  },
  head: () => ({ meta: [{ title: "Database | Panel" }] }),
  component: DatabaseRoute,
});

function DatabaseRoute() {
  const { id } = Route.useParams();
  const search = Route.useSearch();
  return <DatabasePage id={id} search={search} />;
}
