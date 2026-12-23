import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/text-field";
import { ApiRequestError } from "@/lib/api/request";
import { useReauth } from "../auth-hooks";

interface ReauthDialogProps {
  open: boolean;
  /** What the password unlocks, e.g. "apply these changes". */
  action: string;
  onConfirmed: () => void;
  onCancel: () => void;
}

/**
 * Asks for the account password again before a destructive action. The
 * helper accepts it for 5 minutes, then asks again.
 */
export function ReauthDialog({ open, action, onConfirmed, onCancel }: ReauthDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const reauth = useReauth();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  const reset = () => {
    setPassword("");
    setError(undefined);
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (password === "") {
      setError("Enter your password.");
      return;
    }
    try {
      await reauth.mutateAsync(password);
      reset();
      onConfirmed();
    } catch (cause: unknown) {
      setError(cause instanceof ApiRequestError ? cause.message : "Something went wrong. Try again.");
    }
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby="reauth-title"
      onCancel={() => {
        reset();
        onCancel();
      }}
      className="m-auto w-full max-w-sm rounded-lg border border-border bg-surface p-0 text-foreground backdrop:bg-black/50"
    >
      <form noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4 p-5">
        <div>
          <h2 id="reauth-title" className="text-base font-semibold">
            Confirm your password
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">To {action}, enter your server password again.</p>
        </div>
        <TextField
          label="Password"
          type="password"
          autoComplete="current-password"
          autoFocus
          value={password}
          error={error}
          onChange={(event) => setPassword(event.target.value)}
        />
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              reset();
              onCancel();
            }}
          >
            Cancel
          </Button>
          <Button type="submit" isPending={reauth.isPending} pendingLabel="Checking…">
            Confirm
          </Button>
        </div>
      </form>
    </dialog>
  );
}
