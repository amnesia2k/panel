import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { EditorPage } from "@/features/editor/components/editor-page";
import { folderQueryOptions } from "@/features/files/files-hooks";
import { inBackground } from "@/lib/prefetch";

/**
 * ?dir=/var/www/api&file=src/main.ts opens the editor on a file. Monaco
 * itself loads only once this page shows (and never on phones).
 */
const searchSchema = z.object({
  dir: z.string().max(4096).catch(""),
  file: z.string().max(4096).optional().catch(undefined),
});

export const Route = createFileRoute("/_app/files_/edit")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ dir: search.dir }),
  loader: ({ context: { queryClient }, deps }) => inBackground(queryClient.prefetchQuery(folderQueryOptions(deps.dir, ""))),
  head: () => ({ meta: [{ title: "Editor | Panel" }] }),
  component: EditRoute,
});

function EditRoute() {
  const { dir, file } = Route.useSearch();
  return <EditorPage dir={dir} file={file} />;
}
