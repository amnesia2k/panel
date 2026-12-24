import { createFileRoute } from "@tanstack/react-router";
import { ToolDetailPage } from "@/features/tools/components/tool-detail-page";
import { toolsQueryOptions } from "@/features/tools/tools-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/tools/$toolId")({
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(toolsQueryOptions())),
  head: () => ({ meta: [{ title: "Tool | Panel" }] }),
  component: ToolRoute,
});

function ToolRoute() {
  const { toolId } = Route.useParams();
  return <ToolDetailPage toolId={toolId} />;
}
