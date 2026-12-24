import { createFileRoute } from "@tanstack/react-router";
import { NewAppPage } from "@/features/apps/components/new-app-page";
import { APP_RECIPE } from "@/features/apps/app-form";
import { accountsQueryOptions } from "@/features/apps/apps-hooks";
import { recipeQueryOptions } from "@/features/setup/setup-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/apps/new")({
  loader: ({ context: { queryClient } }) =>
    inBackground(queryClient.prefetchQuery(recipeQueryOptions(APP_RECIPE)), queryClient.prefetchQuery(accountsQueryOptions())),
  head: () => ({ meta: [{ title: "Add an app | Panel" }] }),
  component: NewAppPage,
});
