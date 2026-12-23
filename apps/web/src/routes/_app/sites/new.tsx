import { createFileRoute } from "@tanstack/react-router";
import { NewSitePage } from "@/features/sites/components/site-pages";
import { recipeQueryOptions } from "@/features/setup/setup-hooks";
import { SITE_RECIPE } from "@/features/sites/site-form";

export const Route = createFileRoute("/_app/sites/new")({
  loader: ({ context: { queryClient } }) => queryClient.prefetchQuery(recipeQueryOptions(SITE_RECIPE)),
  head: () => ({ meta: [{ title: "Add a site | Panel" }] }),
  component: NewSitePage,
});
