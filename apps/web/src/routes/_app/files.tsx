import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { FileBrowserPage } from "@/features/files/components/file-browser-page";
import { folderQueryOptions } from "@/features/files/files-hooks";
import { inBackground } from "@/lib/prefetch";

/**
 * ?dir=/var/www/api&path=src to list a folder, &file=src/main.ts to read a
 * file. The helper checks every value again: which folders may be opened,
 * and that nothing leads outside them.
 */
const searchSchema = z.object({
  dir: z.string().max(4096).catch(""),
  path: z.string().max(4096).catch(""),
  file: z.string().max(4096).optional().catch(undefined),
});

export const Route = createFileRoute("/_app/files")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ dir: search.dir, path: search.path }),
  loader: ({ context: { queryClient }, deps }) =>
    inBackground(queryClient.prefetchQuery(folderQueryOptions(deps.dir, deps.path))),
  head: () => ({ meta: [{ title: "Files | Panel" }] }),
  component: FilesRoute,
});

function FilesRoute() {
  const { dir, path, file } = Route.useSearch();
  return <FileBrowserPage dir={dir} path={path} file={file} />;
}
