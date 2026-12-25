import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { LogsPage } from "@/features/logs/components/logs-page";
import { LOG_TABS } from "@/features/logs/logs-tabs";
import { logFilesQueryOptions, schedulesQueryOptions } from "@/features/logs/logs-hooks";
import { inBackground } from "@/lib/prefetch";

/** ?tab=journal|files|scheduled, &file= for an open log file, &unit= to start the journal on one service. */
const searchSchema = z.object({
  tab: z.enum(LOG_TABS).catch("journal"),
  file: z.string().max(4096).optional().catch(undefined),
  unit: z.string().max(256).optional().catch(undefined),
});

export const Route = createFileRoute("/_app/logs")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ tab: search.tab }),
  loader: ({ context: { queryClient }, deps }) => {
    if (deps.tab === "files") inBackground(queryClient.prefetchQuery(logFilesQueryOptions()));
    if (deps.tab === "scheduled") inBackground(queryClient.prefetchQuery(schedulesQueryOptions()));
  },
  head: () => ({ meta: [{ title: "Logs | Panel" }] }),
  component: LogsRoute,
});

function LogsRoute() {
  const { tab, file, unit } = Route.useSearch();
  return <LogsPage tab={tab} file={file} unit={unit} />;
}
