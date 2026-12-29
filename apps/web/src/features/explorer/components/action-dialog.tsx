import { UserRound } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { TextField } from "@/components/ui/text-field";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import { TerminalHint } from "./terminal-hint";

interface ActionDialogProps {
  title: ReactNode;
  /** Who the change runs as: shown before every write. */
  account: string;
  /** The same change in a terminal. */
  command: string;
  confirmLabel: string;
  destructive?: boolean;
  /** What the password dialog says it is for, if the helper asks. */
  reauthAction: string;
  /** Why the path is protected; asks for its name to be typed. */
  protectedReason?: string;
  /** The name to type for a protected path (its last part). */
  confirmName?: string;
  /** Runs the change with the typed confirmation; throws to show an error. */
  onConfirm: (confirm: string) => Promise<void>;
  onClose: () => void;
  disabled?: boolean;
  children?: ReactNode;
}

/**
 * Every change in the explorer goes through this: it says which account it
 * runs as, shows the terminal command, asks for a protected path's name,
 * and for the password again when the helper wants it (1006).
 */
export function ActionDialog(props: ActionDialogProps) {
  const { title, account, command, confirmLabel, destructive, reauthAction, protectedReason, confirmName, onConfirm, onClose, disabled, children } = props;
  const [error, setErrorText] = useState<string>();
  const [pending, setPending] = useState(false);
  const [typed, setTyped] = useState("");
  // The helper is the judge of what is protected: when it asks for the
  // name (a path the info didn't flag, like a new file in /etc/ssh), ask.
  const [helperAsked, setHelperAsked] = useState(false);
  const setError = (message: string | undefined) => {
    setErrorText(message);
    if (message && /Type its name/.test(message)) setHelperAsked(true);
  };
  const password = useWithPassword(setError);
  const needsName = Boolean(protectedReason) || helperAsked;
  const nameOk = !needsName || typed === confirmName;

  const submit = () =>
    password.run(async () => {
      setError(undefined);
      setPending(true);
      try {
        await onConfirm(typed);
        onClose();
      } finally {
        setPending(false);
      }
    });

  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={destructive ? "danger" : "primary"}
            onClick={() => void submit()}
            disabled={disabled || !nameOk}
            isPending={pending}
            pendingLabel="Working…"
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="flex items-center gap-2 text-sm">
          <UserRound aria-hidden className="h-4 w-4 text-muted-foreground" />
          <span>
            Runs as <strong className="font-mono">{account}</strong>
            {account === "root" ? ", so nothing stops it: check the path twice." : ", with that account's permissions."}
          </span>
        </p>
        {children}
        {needsName ? (
          <div className="flex flex-col gap-2 rounded-md border border-amber bg-amber-soft p-3 text-sm">
            <p>
              <strong>Protected:</strong> {protectedReason || "the panel says this path needs care"}. The recipes in Server setup are the safe way to change it.
            </p>
            <TextField label={`Type ${confirmName ?? ""} to go ahead`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm whitespace-pre-wrap text-danger">
            {error}
          </p>
        ) : null}
        <TerminalHint command={command} />
      </div>
      <ReauthDialog open={password.asking} action={reauthAction} onCancel={password.cancel} onConfirmed={() => void password.retry()} />
    </Dialog>
  );
}
