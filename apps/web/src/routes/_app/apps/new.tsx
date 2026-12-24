import { createFileRoute } from "@tanstack/react-router";
import { NewAppPage } from "@/features/apps/components/new-app-page";
import { APP_RECIPE } from "@/features/apps/app-form";
import { recipeQueryOptions } from "@/features/setup/setup-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/apps/new")({
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(recipeQueryOptions(APP_RECIPE))),
  head: () => ({ meta: [{ title: "Add an app | Panel" }] }),
  component: NewAppPage,
});
