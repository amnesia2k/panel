import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { DatabasePage } from "@/features/databases/components/database-page";
import { DATABASE_TABS, TABLE_VIEWS } from "@/features/databases/database-tabs";
import { healthTabsQueryOptions } from "@/features/databases/database-health-hooks";
import { connectionQueryOptions, docTreeQueryOptions, treeQueryOptions } from "@/features/databases/databases-hooks";
import { searchIndicesQueryOptions, tsBucketsQueryOptions } from "@/features/databases/models-hooks";
import { inBackground } from "@/lib/prefetch";

/**
 * ?tab=browse|query|overview|activity|users, and in Browse the table, key
 * or collection being looked at. Search engines keep the index in
 * collection; time-series ones the bucket in database and the measurement
 * in collection.
 */
const searchSchema = z.object({
  tab: z.enum(DATABASE_TABS).catch("browse"),
  database: z.string().max(128).optional().catch(undefined),
  schema: z.string().max(128).optional().catch(undefined),
  table: z.string().max(128).optional().catch(undefined),
  view: z.enum(TABLE_VIEWS).catch("rows"),
  // A Redis key's bytes in base64; long keys are rare, and a URL has limits.
  key: z.string().max(8192).optional().catch(undefined),
  // Elasticsearch allows index names up to 255 bytes.
  collection: z.string().max(255).optional().catch(undefined),
});

export const Route = createFileRoute("/_app/databases_/$id")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ database: search.database ?? "" }),
  loader: ({ context: { queryClient }, params, deps }) => {
    // The catalog to start reading depends on the connection's data model,
    // so it follows the connection (still in the background).
    const catalog = queryClient
      .ensureQueryData(connectionQueryOptions(params.id))
      .then((c) => {
        if (c.model === "relational") return queryClient.prefetchQuery(treeQueryOptions(params.id, deps.database));
        if (c.model === "document") return queryClient.prefetchQuery(docTreeQueryOptions(params.id, deps.database));
        if (c.model === "search") return queryClient.prefetchQuery(searchIndicesQueryOptions(params.id));
        if (c.model === "time-series") return queryClient.prefetchQuery(tsBucketsQueryOptions(params.id));
        return undefined;
      })
      .catch(() => undefined);
    inBackground(catalog, queryClient.prefetchQuery(healthTabsQueryOptions(params.id)));
  },
  head: () => ({ meta: [{ title: "Database | Panel" }] }),
  component: DatabaseRoute,
});

function DatabaseRoute() {
  const { id } = Route.useParams();
  const search = Route.useSearch();
  return <DatabasePage id={id} search={search} />;
}
