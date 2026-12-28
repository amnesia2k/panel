import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { TextField } from "@/components/ui/text-field";

interface TotpDialogProps {
  /** Open with the API's message (a missing or a wrong code). */
  message?: string;
  onSubmit: (code: string) => void;
  onCancel: () => void;
}

/** The two-step code before a terminal opens, when the account has one. */
export function TotpDialog({ message, onSubmit, onCancel }: TotpDialogProps) {
  const [code, setCode] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = code.replace(/\s/g, "");
    if (trimmed === "") return;
    setCode("");
    onSubmit(trimmed);
  };
  return (
    <Dialog open={message !== undefined} onClose={onCancel} title="Two-step code" size="sm">
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          A shell is full access to your account, so opening one needs the code from your authenticator app too. It isn't asked again for 5 minutes.
        </p>
        <TextField
          label="6-digit code (or a recovery code)"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          value={code}
          error={message && message !== "" ? message : undefined}
          onChange={(event) => setCode(event.target.value)}
        />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit">Open the terminal</Button>
        </div>
      </form>
    </Dialog>
  );
}
