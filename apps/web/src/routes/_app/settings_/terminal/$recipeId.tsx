import { createFileRoute } from "@tanstack/react-router";
import { TerminalRecipePage } from "@/features/settings/components/terminal-recipe-page";
import { recipeQueryOptions } from "@/features/setup/setup-hooks";
import { inBackground } from "@/lib/prefetch";

// settings_: a page of its own, not drawn inside the Settings page.
export const Route = createFileRoute("/_app/settings_/terminal/$recipeId")({
  loader: ({ context: { queryClient }, params }) => inBackground(queryClient.prefetchQuery(recipeQueryOptions(params.recipeId))),
  head: () => ({ meta: [{ title: "Settings | Panel" }] }),
  component: TerminalRecipeRoute,
});

function TerminalRecipeRoute() {
  const { recipeId } = Route.useParams();
  return <TerminalRecipePage recipeId={recipeId} />;
}
