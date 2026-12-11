import { createFileRoute, notFound } from "@tanstack/react-router";
import { DesignSystemGallery } from "@/features/design-system/components/design-system-gallery";
import { showDevRoutes } from "@/lib/site";

export const Route = createFileRoute("/dev/components")({
  beforeLoad: () => {
    if (!showDevRoutes) throw notFound();
  },
  head: () => ({ meta: [{ title: "Components | Panel" }, { name: "robots", content: "noindex, nofollow" }] }),
  component: DesignSystemGallery,
});
