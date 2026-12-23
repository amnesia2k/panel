import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { NewSitePage } from "@/features/sites/components/site-pages";
import { recipeQueryOptions } from "@/features/setup/setup-hooks";
import { SITE_RECIPE } from "@/features/sites/site-form";

/** ?port=3000 when an app's "Create a site for it" opened the page. */
const searchSchema = z.object({ port: z.coerce.number().int().min(1).max(65535).optional().catch(undefined) });

export const Route = createFileRoute("/_app/sites/new")({
  validateSearch: searchSchema,
  loader: ({ context: { queryClient } }) => queryClient.prefetchQuery(recipeQueryOptions(SITE_RECIPE)),
  head: () => ({ meta: [{ title: "Add a site | Panel" }] }),
  component: NewSiteRoute,
});

function NewSiteRoute() {
  const { port } = Route.useSearch();
  return <NewSitePage port={port} />;
}
