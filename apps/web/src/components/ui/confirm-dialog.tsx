import type { ReactNode } from "react";
import { Button } from "./button";
import { Dialog } from "./dialog";

interface ConfirmDialogProps {
  title: ReactNode;
  /** What happens, and what doesn't, in a sentence or two. */
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  /** Draws the confirm button in red, for actions that delete or stop something. */
  destructive?: boolean;
}

/** "Are you sure?" before an action that is hard to take back. */
export function ConfirmDialog({ title, children, confirmLabel, onConfirm, onCancel, destructive = false }: ConfirmDialogProps) {
  return (
    <Dialog
      open
      size="sm"
      onClose={onCancel}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant={destructive ? "danger" : "primary"} onClick={onConfirm} autoFocus>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="text-sm text-muted-foreground">{children}</div>
    </Dialog>
  );
}
