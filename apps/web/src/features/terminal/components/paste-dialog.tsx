import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import type { PasteReview } from "../terminal-paste";

/** The most of a paste the dialog shows; the rest is summarised. */
const PREVIEW_CHARS = 4_000;

interface PasteDialogProps {
  paste?: { text: string; review: PasteReview };
  onConfirm: () => void;
  onCancel: () => void;
}

/** "Paste these lines?": read a pasted command before it runs. */
export function PasteDialog({ paste, onConfirm, onCancel }: PasteDialogProps) {
  const review = paste?.review;
  const text = paste?.text ?? "";
  const shown = text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}\n…` : text;
  const isRisky = (review?.risks.length ?? 0) > 0;
  return (
    <Dialog
      open={paste !== undefined}
      onClose={onCancel}
      title={review && review.lines > 1 ? `Paste ${review.lines} lines?` : "Paste this?"}
      description={review?.runsCommands ? "Each line runs as soon as it arrives, like pressing Enter. Read it first." : "Read it first."}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant={isRisky ? "danger" : "primary"} onClick={onConfirm}>
            Paste
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {review?.risks.map((risk) => (
          <p key={risk} className="flex items-start gap-2 rounded-md bg-amber-soft px-3 py-2 text-sm">
            <TriangleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-amber-strong" />
            {risk}
          </p>
        ))}
        <pre className="max-h-72 overflow-auto rounded-md border border-border bg-background px-3 py-2 font-mono text-xs whitespace-pre-wrap break-all">{shown}</pre>
      </div>
    </Dialog>
  );
}
