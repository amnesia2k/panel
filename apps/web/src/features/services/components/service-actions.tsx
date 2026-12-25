import { InlineError } from "@/components/ui/inline-error";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { TextField } from "@/components/ui/text-field";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import type { ServiceAction, ServiceUnit } from "../services-contracts";
import { ACTION_LABEL, asksFirst, availableActions, needsTypedConfirm, shortName } from "../services-format";
import { useControlService } from "../services-hooks";

/** What each risky action does, said before it runs. */
const CONSEQUENCE: Partial<Record<ServiceAction, string>> = {
  stop: "It stays stopped until it's started again or the server reboots.",
  disable: "It keeps running now, but won't start after the next reboot.",
  restart: "It is stopped and started again; anything connected through it drops for a moment.",
  reload: "It re-reads its configuration.",
};

/**
 * The unit's buttons. Stop and disable are asked about first; SSH, D-Bus
 * and systemd's own also want the name typed and, through the helper, the
 * password within the last 5 minutes.
 */
export function ServiceActions({ unit }: { unit: ServiceUnit }) {
  const control = useControlService(unit.name);
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState<ServiceAction>();
  const [running, setRunning] = useState<ServiceAction>();
  const password = useWithPassword(setError);
  const actions = availableActions(unit);

  const run = async (action: ServiceAction, confirm?: string) => {
    setError(undefined);
    setAsking(undefined);
    setRunning(action);
    await password.run(async () => {
      await control.mutateAsync({ action, confirm });
    });
    setRunning(undefined);
  };

  if (unit.guard === "locked") {
    return (
      <p className="text-sm text-muted-foreground">
        This service runs the panel itself, so it isn&apos;t controlled here. Restart the panel from Settings, or use{" "}
        <code>sudo panelctl</code> over SSH.
      </p>
    );
  }
  if (actions.length === 0) {
    return <p className="text-sm text-muted-foreground">It is masked, so it can&apos;t be started until it&apos;s unmasked over SSH.</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {actions.map((action) => (
          <Button
            key={action}
            variant={action === "start" ? "primary" : "outline"}
            size="sm"
            disabled={running !== undefined}
            isPending={running === action}
            pendingLabel={`${ACTION_LABEL[action]}…`}
            onClick={() => (asksFirst(unit, action) ? setAsking(action) : void run(action))}
          >
            {ACTION_LABEL[action]}
          </Button>
        ))}
      </div>
      {error ? (
        <InlineError>
          {error}
        </InlineError>
      ) : null}
      {asking ? (
        <ConfirmDialog unit={unit} action={asking} onCancel={() => setAsking(undefined)} onConfirm={(typed) => void run(asking, typed)} />
      ) : null}
      <ReauthDialog
        open={password.asking}
        action={`control ${shortName(unit.name)}`}
        onCancel={() => {
          password.cancel();
          setRunning(undefined);
        }}
        onConfirmed={() => void password.retry()}
      />
    </div>
  );
}

interface ConfirmDialogProps {
  unit: ServiceUnit;
  action: ServiceAction;
  onCancel: () => void;
  /** The typed name, for a protected unit. */
  onConfirm: (typed?: string) => void;
}

function ConfirmDialog({ unit, action, onCancel, onConfirm }: ConfirmDialogProps) {
  const name = shortName(unit.name);
  const typed = needsTypedConfirm(unit, action);
  const [value, setValue] = useState("");
  const ready = !typed || value.trim() === name;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) onConfirm(typed ? value.trim() : undefined);
  };

  return (
    <Dialog
      open
      size="sm"
      onClose={onCancel}
      title={`${ACTION_LABEL[action]}: ${name}?`}
      description={CONSEQUENCE[action]}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="danger" type="submit" form="service-confirm" disabled={!ready}>
            {ACTION_LABEL[action]}
          </Button>
        </>
      }
    >
      <form id="service-confirm" onSubmit={submit} className="flex flex-col gap-3 text-sm">
        {typed ? (
          <>
            <p className="rounded-md bg-amber-soft px-3 py-2">
              {name} keeps the server reachable. If it doesn&apos;t come back, you may lose SSH access and need your provider&apos;s
              console to get in.
            </p>
            <TextField
              label={`Type ${name} to confirm`}
              className="font-mono"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          </>
        ) : (
          <p className="text-muted-foreground">Anything that depends on it, like a site or an app, stops working while it&apos;s down.</p>
        )}
      </form>
    </Dialog>
  );
}
