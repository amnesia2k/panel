import { createFileRoute } from "@tanstack/react-router";
import { FirewallPage } from "@/features/firewall/components/firewall-page";
import { firewallQueryOptions } from "@/features/firewall/firewall-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/firewall")({
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(firewallQueryOptions())),
  head: () => ({ meta: [{ title: "Firewall | Panel" }] }),
  component: FirewallPage,
});
