import { Link } from "@tanstack/react-router";
import { ChevronRight, SquarePen } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { OpenTerminalHere } from "@/features/terminal/components/open-terminal-here";
import { linkButton } from "@/components/ui/link-styles";
import { ErrorState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import { useFolder } from "../files-hooks";
import { FileViewer } from "./file-viewer";
import { FilesGuide } from "./files-guide";
import { FolderListing } from "./folder-listing";

interface FileBrowserPageProps {
  /** The app's folder, as the Apps page lists it. */
  dir: string;
  /** The folder inside it being listed; "" for the app's folder itself. */
  path: string;
  /** A file inside it being read, if any. */
  file?: string;
}

/** Browse an app's folder and read its files. Editing opens the code editor. Admins only. */
export function FileBrowserPage({ dir, path, file }: FileBrowserPageProps) {
  const session = useSession();
  const owner = useFolder(dir, "").data?.owner;
  const isAdmin = session.data?.role === "admin";
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      <PageHeader
        eyebrow={
          <Link to="/apps" className="text-muted-foreground hover:underline">
            ← Apps
          </Link>
        }
        title={<span className="break-all font-mono text-xl md:text-2xl">{dir || "Files"}</span>}
        description={owner ? `Owned by ${owner}. Browsing changes nothing; Edit opens the code editor.` : "Browsing changes nothing; Edit opens the code editor."}
        help={<FilesGuide />}
        actions={
          dir && isAdmin ? (
            <>
            <OpenTerminalHere dir={file !== undefined || path === "" ? dir : `${dir}/${path}`} />
            <Link to="/files/edit" search={{ dir, file }} className={linkButton}>
              <SquarePen aria-hidden className="h-4 w-4" />
              {file !== undefined ? "Edit this file" : "Open the editor"}
            </Link>
            </>
          ) : undefined
        }
      />
      {!dir ? <ErrorState message="No folder was chosen. Open one from the Apps page." /> : null}
      {dir && session.data && !isAdmin ? <ErrorState message="Only admins can browse files: code can hold secrets." /> : null}
      {dir && isAdmin ? (
        <>
          <Breadcrumbs dir={dir} path={file ?? path} isFile={file !== undefined} />
          {file !== undefined ? <FileViewer dir={dir} file={file} /> : <FolderListing dir={dir} path={path} />}
        </>
      ) : null}
    </div>
  );
}

/** The app's folder, then each folder down to the open one. */
function Breadcrumbs({ dir, path, isFile }: { dir: string; path: string; isFile: boolean }) {
  const parts = path === "" ? [] : path.split("/");
  const base = dir.split("/").pop() || dir;
  return (
    <nav aria-label="Folder" className="flex flex-wrap items-center gap-1 font-mono text-sm">
      <Link to="/files" search={{ dir, path: "" }} className="hover:underline">
        {base}
      </Link>
      {parts.map((part, i) => {
        const to = parts.slice(0, i + 1).join("/");
        const last = i === parts.length - 1;
        return (
          <span key={to} className="flex items-center gap-1">
            <ChevronRight aria-hidden className="h-3.5 w-3.5 text-muted-foreground" />
            {last && isFile ? (
              <span aria-current="page">{part}</span>
            ) : (
              <Link to="/files" search={{ dir, path: to }} className="hover:underline" aria-current={last ? "page" : undefined}>
                {part}
              </Link>
            )}
          </span>
        );
      })}
    </nav>
  );
}
