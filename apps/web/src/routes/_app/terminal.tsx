import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { TerminalPage } from "@/features/terminal/components/terminal-page";
import { terminalsQueryOptions } from "@/features/terminal/terminal-hooks";
import { inBackground } from "@/lib/prefetch";

/**
 * ?dir=/var/www/api opens a terminal in that folder ("Open terminal here");
 * ?mode=root opens a root shell. The folder goes to the helper as the
 * shell's start folder, never typed into it. xterm.js loads only once this
 * page shows.
 */
const searchSchema = z.object({
  dir: z.string().startsWith("/").max(4096).optional().catch(undefined),
  mode: z.enum(["self", "root"]).optional().catch(undefined),
});

export const Route = createFileRoute("/_app/terminal")({
  validateSearch: searchSchema,
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(terminalsQueryOptions())),
  head: () => ({ meta: [{ title: "Terminal | Panel" }] }),
  component: TerminalRoute,
});

function TerminalRoute() {
  const { dir, mode } = Route.useSearch();
  return <TerminalPage dir={dir} mode={mode} />;
}
