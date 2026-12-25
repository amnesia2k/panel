import { createFileRoute } from "@tanstack/react-router";
import { ToolConfigPage } from "@/features/tools/components/tool-config-page";
import { toolsQueryOptions } from "@/features/tools/tools-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/tools/config/$toolId")({
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(toolsQueryOptions())),
  head: () => ({ meta: [{ title: "Config files | Panel" }] }),
  component: ToolConfigRoute,
});

function ToolConfigRoute() {
  const { toolId } = Route.useParams();
  return <ToolConfigPage toolId={toolId} />;
}
