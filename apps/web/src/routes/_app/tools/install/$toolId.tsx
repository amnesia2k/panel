import { createFileRoute } from "@tanstack/react-router";
import { recipeQueryOptions } from "@/features/setup/setup-hooks";
import { ToolRecipePage } from "@/features/tools/components/tool-recipe-page";
import { TOOL_RECIPE } from "@/features/tools/tools-format";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/tools/install/$toolId")({
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(recipeQueryOptions(TOOL_RECIPE))),
  head: () => ({ meta: [{ title: "Install a tool | Panel" }] }),
  component: ToolRecipeRoute,
});

function ToolRecipeRoute() {
  const { toolId } = Route.useParams();
  return <ToolRecipePage toolId={toolId} remove={false} />;
}
