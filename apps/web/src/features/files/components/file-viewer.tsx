import { Navigate } from "@tanstack/react-router";
import { Lock, WrapText } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { API_ERROR_CODES } from "@/lib/api/error-codes";
import { ApiRequestError } from "@/lib/api/request";
import { useFileContent } from "../files-hooks";
import { formatBytes } from "../format";
import { readWrap, saveWrap } from "../wrap-preference";

/** One file's text, read-only here; "Edit this file" above opens the editor. */
export function FileViewer({ dir, file }: { dir: string; file: string }) {
  const content = useFileContent(dir, file);
  const [asking, setAsking] = useState(false);
  const [wrap, setWrap] = useState(readWrap);
  const toggleWrap = () => {
    setWrap(!wrap);
    saveWrap(!wrap);
  };

  if (content.isPending) return <LoadingState label="Opening…" />;
  if (content.isError) {
    const needsPassword = content.error instanceof ApiRequestError && content.error.code === API_ERROR_CODES.reauthRequired;
    if (!needsPassword) return <ErrorState message={content.error.message} />;
    return (
      <Panel>
        <PanelBody className="flex flex-wrap items-center gap-3 text-sm">
          <Lock aria-hidden className="h-4 w-4 text-amber-strong" />
          <p className="text-muted-foreground">This file may hold passwords or keys. Confirm your password to read it.</p>
          <Button size="sm" variant="outline" onClick={() => setAsking(true)}>
            Confirm password
          </Button>
          <ReauthDialog
            open={asking}
            action="read a file that may hold secrets"
            onCancel={() => setAsking(false)}
            onConfirmed={() => {
              setAsking(false);
              void content.refetch();
            }}
          />
        </PanelBody>
      </Panel>
    );
  }

  const data = content.data;
  // A link to a folder: list it instead.
  if (data.folder) return <Navigate to="/files" search={{ dir, path: file }} replace />;
  return (
    <Panel>
      <PanelBody className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            {formatBytes(data.size)}
            {data.truncated ? " · only the first 1 MB is shown" : ""} · read-only
          </p>
          {data.binary ? null : (
            <Button
              size="sm"
              variant={wrap ? "primary" : "outline"}
              onClick={toggleWrap}
              aria-pressed={wrap}
              title={wrap ? "Show long lines on one line" : "Wrap long lines"}
            >
              <WrapText aria-hidden className="h-4 w-4" />
              Wrap
            </Button>
          )}
        </div>
        {data.binary ? (
          <p className="text-sm text-muted-foreground">This is a binary file (an image, archive or program), so it isn't shown as text.</p>
        ) : (
          <pre
            className={`max-h-[70vh] overflow-auto rounded-md border border-border bg-surface p-3 font-mono text-xs leading-relaxed ${wrap ? "wrap-anywhere whitespace-pre-wrap" : ""}`}
          >
            {data.content === "" ? <span className="text-muted-foreground">(empty file)</span> : data.content}
          </pre>
        )}
      </PanelBody>
    </Panel>
  );
}
