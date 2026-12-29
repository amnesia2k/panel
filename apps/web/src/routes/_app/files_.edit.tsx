import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { EditorPage } from "@/features/editor/components/editor-page";
import { ExplorerEditorPage } from "@/features/explorer/components/explorer-editor-page";
import { folderQueryOptions } from "@/features/files/files-hooks";
import { inBackground } from "@/lib/prefetch";

/**
 * ?dir=/var/www/api&file=src/main.ts opens the code editor on an app's
 * folder; ?path=/etc/nginx/nginx.conf opens one file from the file
 * explorer. Monaco itself loads only once this page shows (never on phones).
 */
const searchSchema = z.object({
  dir: z.string().max(4096).optional().catch(undefined),
  file: z.string().max(4096).optional().catch(undefined),
  path: z.string().max(4096).optional().catch(undefined),
});

export const Route = createFileRoute("/_app/files_/edit")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ dir: search.dir }),
  loader: ({ context: { queryClient }, deps }) => {
    if (deps.dir) inBackground(queryClient.prefetchQuery(folderQueryOptions(deps.dir, "")));
  },
  head: () => ({ meta: [{ title: "Editor | Panel" }] }),
  component: EditRoute,
});

function EditRoute() {
  const { dir, file, path } = Route.useSearch();
  if (!dir && path?.startsWith("/")) return <ExplorerEditorPage path={path} />;
  return <EditorPage dir={dir ?? ""} file={file} />;
}
