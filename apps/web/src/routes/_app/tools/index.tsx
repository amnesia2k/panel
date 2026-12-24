import { createFileRoute } from "@tanstack/react-router";
import { ToolsPage } from "@/features/tools/components/tools-page";
import { toolsQueryOptions } from "@/features/tools/tools-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/tools/")({
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(toolsQueryOptions())),
  head: () => ({ meta: [{ title: "Tools | Panel" }] }),
  component: ToolsPage,
});
