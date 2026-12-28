import { createFileRoute } from "@tanstack/react-router";
import { SshAccessPage } from "@/features/ssh-access/components/ssh-access-page";
import { sshAccessQueryOptions } from "@/features/ssh-access/ssh-access-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/setup/ssh-access/")({
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(sshAccessQueryOptions())),
  head: () => ({ meta: [{ title: "SSH access | Panel" }] }),
  component: SshAccessPage,
});
