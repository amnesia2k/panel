import { createFileRoute } from "@tanstack/react-router";
import { RecipePage } from "@/features/setup/components/recipe-page";
import { recipeQueryOptions } from "@/features/setup/setup-hooks";
import { inBackground } from "@/lib/prefetch";

const RECIPE = "panel-domain";

// settings_: a page of its own, not drawn inside the Settings page.
export const Route = createFileRoute("/_app/settings_/panel-address")({
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(recipeQueryOptions(RECIPE))),
  head: () => ({ meta: [{ title: "Panel address | Panel" }] }),
  component: PanelAddressRoute,
});

function PanelAddressRoute() {
  return <RecipePage recipeId={RECIPE} options={{ back: { to: "/settings", label: "Settings", settingsTab: "access" } }} />;
}
