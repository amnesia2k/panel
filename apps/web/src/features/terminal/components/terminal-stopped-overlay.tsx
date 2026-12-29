import { Button } from "@/components/ui/button";

/** Why a terminal tab stopped showing its shell. */
export type StopReason = "ended" | "gone" | "refused" | "taken-over" | "gave-up" | "load-failed";

const MESSAGE: Record<StopReason, { title: string; body: string }> = {
  ended: { title: "This terminal has ended", body: "The shell exited or was closed. The reason is the last line above." },
  gone: { title: "This terminal is gone", body: "It ended while this tab wasn't connected (15 minutes detached, idle, or a logout)." },
  refused: { title: "Couldn't connect", body: "The panel refused the connection. Try again; if it keeps happening, open a new terminal." },
  "taken-over": { title: "Opened in another tab", body: "A terminal shows in one tab at a time. The shell is still running there." },
  "gave-up": { title: "The connection is lost", body: "The panel couldn't be reached for a long time, so the shell was ended after 15 minutes." },
  "load-failed": { title: "The terminal couldn't load", body: "Reload the page. If it keeps failing, the panel's files may be damaged." },
};

interface TerminalStoppedOverlayProps {
  reason: StopReason;
  detail?: string;
  /** Reattach (taken over, refused). */
  onResume?: () => void;
}

/** Over a terminal that stopped: what happened and what to do. */
export function TerminalStoppedOverlay({ reason, detail, onResume }: TerminalStoppedOverlayProps) {
  const { title, body } = MESSAGE[reason];
  return (
    <div role="status" className="absolute inset-x-3 bottom-3 flex flex-col gap-2 rounded-lg border border-border bg-surface/95 p-4 text-sm shadow-lg sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        <p className="text-muted-foreground">{detail ?? body}</p>
      </div>
      {onResume ? (
        <Button size="sm" onClick={onResume}>
          {reason === "taken-over" ? "Show it here" : "Try again"}
        </Button>
      ) : null}
    </div>
  );
}
