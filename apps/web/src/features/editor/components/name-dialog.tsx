import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { TextField } from "@/components/ui/text-field";
import { nameProblem } from "../git-marks";

/** Asks for one file or folder name (new, or a rename). */
export function NameDialog({
  title,
  where,
  initial = "",
  confirmLabel,
  busy,
  onConfirm,
  onCancel,
}: {
  title: string;
  where: string;
  initial?: string;
  confirmLabel: string;
  busy: boolean;
  onConfirm: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial);
  const [touched, setTouched] = useState(false);
  const problem = nameProblem(name);
  const submit = () => {
    setTouched(true);
    if (!problem && name !== initial) onConfirm(name);
  };
  return (
    <Dialog
      open
      size="sm"
      onClose={onCancel}
      title={title}
      description={`Made ${where}, as the folder's owner.`}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={busy || name === initial}>
            {busy ? "Working…" : confirmLabel}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <TextField
          label="Name"
          value={name}
          autoFocus
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          onChange={(event) => setName(event.target.value)}
          error={touched ? problem : undefined}
        />
      </form>
    </Dialog>
  );
}
