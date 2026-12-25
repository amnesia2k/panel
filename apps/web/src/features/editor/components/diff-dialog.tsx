import type * as Monaco from "monaco-editor";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { LoadingState } from "@/components/ui/state-panels";
import { languageFor } from "../languages";

interface DiffDialogProps {
  path: string;
  /** What it is compared with: the last commit, or the version on the server. */
  against: "head" | "server";
  original: string;
  modified: string;
  onClose: () => void;
  onSave?: () => void;
}

/** What saving would change, as one column with removed and added lines. */
export function DiffDialog({ path, against, original, modified, onClose, onSave }: DiffDialogProps) {
  const host = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};
    void import("../monaco-setup").then(({ monaco, themeName }) => {
      if (disposed || !host.current) return;
      const language = languageFor(path);
      const left = monaco.editor.createModel(original, language);
      const right = monaco.editor.createModel(modified, language);
      const diff: Monaco.editor.IStandaloneDiffEditor = monaco.editor.createDiffEditor(host.current, {
        theme: themeName(),
        readOnly: true,
        renderSideBySide: false,
        automaticLayout: true,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
      });
      diff.setModel({ original: left, modified: right });
      setReady(true);
      cleanup = () => {
        diff.dispose();
        left.dispose();
        right.dispose();
      };
    });
    return () => {
      disposed = true;
      cleanup();
    };
  }, [path, original, modified]);

  const same = original === modified;
  return (
    <Dialog
      open
      size="lg"
      onClose={onClose}
      title={`Changes in ${path}`}
      description={against === "head" ? "Compared with the last commit (git HEAD)." : "Compared with the version on the server, which saving replaces."}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          {onSave ? (
            <Button onClick={onSave} disabled={against === "server" && same}>
              Save
            </Button>
          ) : null}
        </>
      }
    >
      {same ? <p className="mb-2 text-sm text-muted-foreground">No differences.</p> : null}
      {ready ? null : <LoadingState label="Comparing…" />}
      <div ref={host} className="h-[60vh] w-full overflow-hidden rounded-md border border-border" />
    </Dialog>
  );
}
