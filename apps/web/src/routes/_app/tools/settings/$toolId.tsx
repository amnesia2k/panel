import { createFileRoute } from "@tanstack/react-router";
import { ToolSettingsPage } from "@/features/tools/components/tool-settings-page";
import { toolsQueryOptions } from "@/features/tools/tools-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/tools/settings/$toolId")({
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(toolsQueryOptions())),
  head: () => ({ meta: [{ title: "Tool settings | Panel" }] }),
  component: ToolSettingsRoute,
});

function ToolSettingsRoute() {
  const { toolId } = Route.useParams();
  return <ToolSettingsPage toolId={toolId} />;
}
