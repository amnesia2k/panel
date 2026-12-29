import { createFileRoute, Navigate } from "@tanstack/react-router";
import { z } from "zod";
import { LoadingState } from "@/components/ui/state-panels";
import { ExplorerPage } from "@/features/explorer/components/explorer-page";
import { accountsQueryOptions, listingQueryOptions, useAccounts } from "@/features/explorer/explorer-hooks";
import { FileBrowserPage } from "@/features/files/components/file-browser-page";
import { folderQueryOptions } from "@/features/files/files-hooks";
import { inBackground } from "@/lib/prefetch";

/**
 * ?path=/etc/nginx opens the file explorer on a folder (no path: your
 * home). The older ?dir=/var/www/api&path=src&file=… links still open the
 * app folder browser. The helper checks every value again.
 */
const searchSchema = z.object({
  path: z.string().max(4096).optional().catch(undefined),
  dir: z.string().max(4096).optional().catch(undefined),
  file: z.string().max(4096).optional().catch(undefined),
  // sizes=1 starts Folder sizes on open: the dashboard's disk card asks "what fills this disk?".
  sizes: z.literal(1).optional().catch(undefined),
});

export const Route = createFileRoute("/_app/files")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ dir: search.dir, path: search.path }),
  loader: ({ context: { queryClient }, deps }) => {
    if (deps.dir) {
      inBackground(queryClient.prefetchQuery(folderQueryOptions(deps.dir, deps.path ?? "")));
      return;
    }
    inBackground(queryClient.prefetchQuery(accountsQueryOptions()));
    if (deps.path?.startsWith("/")) inBackground(queryClient.prefetchInfiniteQuery(listingQueryOptions(deps.path, "self")));
  },
  head: () => ({ meta: [{ title: "Files | Panel" }] }),
  component: FilesRoute,
});

function FilesRoute() {
  const { dir, path, file, sizes } = Route.useSearch();
  if (dir) return <FileBrowserPage dir={dir} path={path ?? ""} file={file} />;
  if (path?.startsWith("/")) return <ExplorerPage path={path} countSizes={sizes === 1} />;
  return <ToHome />;
}

/** No path: start where `cd` alone goes, the account's home. */
function ToHome() {
  const accounts = useAccounts();
  if (accounts.isError) return <Navigate to="/files" search={{ path: "/" }} replace />;
  if (!accounts.data) return <LoadingState label="Opening your home folder…" />;
  return <Navigate to="/files" search={{ path: accounts.data.me.home || "/" }} replace />;
}
