import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { NewSitePage } from "@/features/sites/components/site-pages";
import { recipeQueryOptions } from "@/features/setup/setup-hooks";
import { SITE_RECIPE } from "@/features/sites/site-form";
import { inBackground } from "@/lib/prefetch";

/**
 * ?port=3000 when an app's "Create a site for it" opened the page;
 * ?adopt=<domain>&www&aliases&port from Adopt on a site set up outside the
 * panel. The helper checks every value again.
 */
const searchSchema = z.object({
  port: z.coerce.number().int().min(1).max(65535).optional().catch(undefined),
  adopt: z.string().max(253).optional().catch(undefined),
  www: z.coerce.boolean().optional().catch(undefined),
  aliases: z.string().max(2600).optional().catch(undefined),
});

export const Route = createFileRoute("/_app/sites/new")({
  validateSearch: searchSchema,
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(recipeQueryOptions(SITE_RECIPE))),
  head: () => ({ meta: [{ title: "Add a site | Panel" }] }),
  component: NewSiteRoute,
});

function NewSiteRoute() {
  const { port, adopt, www, aliases } = Route.useSearch();
  const start = adopt ? { domain: adopt, www: www === true, aliases: aliases ?? "", port } : undefined;
  return <NewSitePage port={port} adopt={start} />;
}
