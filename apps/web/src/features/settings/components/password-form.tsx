import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { TextField } from "@/components/ui/text-field";
import { changePassword } from "../security-api";
import { useRefreshSecurity } from "../security-hooks";
import { newPasswordProblem } from "../security-format";
import { PasswordGuide } from "./security-guides";

/** Change your own password: the current one first, then the new one twice. */
export function PasswordForm() {
  const refresh = useRefreshSecurity();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [saving, setSaving] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setDone(undefined);
    const problem = current ? newPasswordProblem(next, confirm) : "Enter your current password.";
    setError(problem);
    if (problem) return;
    setSaving(true);
    try {
      const result = await changePassword(current, next);
      setCurrent("");
      setNext("");
      setConfirm("");
      setDone(
        result.loggedOut > 0
          ? `Password changed. ${result.loggedOut} other session${result.loggedOut === 1 ? " was" : "s were"} logged out.`
          : "Password changed.",
      );
      void refresh();
    } catch (failure: unknown) {
      setError(failure instanceof Error ? failure.message : "Something went wrong. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
      <h3 className="text-sm font-medium">Change your password</h3>
      <TextField label="Current password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          label="New password"
          type="password"
          autoComplete="new-password"
          hint="At least 10 characters. A few random words work well."
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
        <TextField label="New password again" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </div>
      {error ? <InlineError>{error}</InlineError> : null}
      {done ? (
        <p role="status" className="text-signal-strong">
          {done}
        </p>
      ) : null}
      <div>
        <Button type="submit" isPending={saving} pendingLabel="Changing…">
          Change password
        </Button>
      </div>
      <PasswordGuide />
    </form>
  );
}
