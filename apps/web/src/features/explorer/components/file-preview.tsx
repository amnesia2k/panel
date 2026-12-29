import { Link } from "@tanstack/react-router";
import { FileText, Lock, SquarePen, WrapText } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { linkButton } from "@/components/ui/link-styles";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { formatBytes } from "@/features/files/format";
import { readWrap, saveWrap } from "@/features/files/wrap-preference";
import { API_ERROR_CODES } from "@/lib/api/error-codes";
import { ApiRequestError } from "@/lib/api/request";
import type { Mode } from "../explorer-api";
import { isLogFile } from "../explorer-format";
import { useContent } from "../explorer-hooks";
import { baseName } from "../paths";
import { terminal } from "../terminal";
import { DeniedNote } from "./denied-note";
import { TerminalHint } from "./terminal-hint";

interface FilePreviewProps {
  path: string;
  mode: Mode;
  isAdmin: boolean;
  onClose: () => void;
}

/**
 * One file, read-only: text (its first 1 MB), an image (SVG drawn as an
 * image, never run as a page), or a note that it is binary.
 */
export function FilePreview({ path, mode, isAdmin, onClose }: FilePreviewProps) {
  const content = useContent(path, mode);
  const [asking, setAsking] = useState(false);
  const [wrap, setWrap] = useState(readWrap);

  let body;
  if (content.isPending) body = <LoadingState label="Opening…" />;
  else if (content.isError) {
    const needsPassword = content.error instanceof ApiRequestError && content.error.code === API_ERROR_CODES.reauthRequired;
    body = needsPassword ? (
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Lock aria-hidden className="h-4 w-4 text-amber-strong" />
        <p className="text-muted-foreground">This file may hold passwords or keys. Confirm your password to read it; the read is logged.</p>
        <Button size="sm" variant="outline" onClick={() => setAsking(true)}>
          Confirm password
        </Button>
      </div>
    ) : (
      <ErrorState message={content.error.message} />
    );
  } else if (content.data.denied) {
    body = <DeniedNote denied={content.data.denied} canRoot={isAdmin} />;
  } else {
    const d = content.data;
    body = (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>
            {formatBytes(d.size)}
            {d.truncated ? " · only the first 1 MB is shown" : ""} · read-only
          </span>
          {!d.binary && d.content !== "" ? (
            <Button
              size="sm"
              variant={wrap ? "primary" : "outline"}
              aria-pressed={wrap}
              onClick={() => {
                setWrap(!wrap);
                saveWrap(!wrap);
              }}
            >
              <WrapText aria-hidden className="h-4 w-4" />
              Wrap
            </Button>
          ) : null}
        </div>
        {d.image ? (
          // A data: URL in an <img>: an SVG's scripts never run there.
          <img src={`data:${d.mime};base64,${d.image}`} alt={baseName(path)} className="max-h-[60vh] max-w-full self-start rounded border border-border bg-[repeating-conic-gradient(#8882_0%_25%,transparent_0%_50%)] bg-[length:16px_16px]" />
        ) : null}
        {d.binary && !d.image ? <p className="text-sm text-muted-foreground">This is a binary file (a program, archive or database), so it isn&apos;t shown as text. Download it to open it on your computer.</p> : null}
        {!d.binary && !d.image ? (
          <pre className={`max-h-[60vh] overflow-auto rounded-md border border-border bg-surface p-3 font-mono text-xs leading-relaxed ${wrap ? "wrap-anywhere whitespace-pre-wrap" : ""}`}>
            {d.content === "" ? <span className="text-muted-foreground">(empty file)</span> : d.content}
          </pre>
        ) : null}
      </div>
    );
  }

  return (
    <Dialog
      open
      size="lg"
      onClose={onClose}
      title={<span className="font-mono break-all">{path}</span>}
      footer={
        <div className="flex w-full flex-wrap items-center gap-2">
          {isLogFile(path) ? (
            <Link to="/logs" search={{ tab: "files", file: path }} className={linkButton}>
              <FileText aria-hidden className="h-4 w-4" />
              Open in Logs
            </Link>
          ) : null}
          {isAdmin && content.data && !content.data.binary ? (
            <Link to="/files/edit" search={{ path }} className={linkButton}>
              <SquarePen aria-hidden className="h-4 w-4" />
              Edit
            </Link>
          ) : null}
          <Button variant="ghost" className="ml-auto" onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        {body}
        <TerminalHint command={terminal.view(path, mode === "root")} />
      </div>
      <ReauthDialog
        open={asking}
        action="read a file that may hold secrets"
        onCancel={() => setAsking(false)}
        onConfirmed={() => {
          setAsking(false);
          void content.refetch();
        }}
      />
    </Dialog>
  );
}
