import { useState, type FormEvent } from "react";
import { Command } from "@/components/help/help-guide";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { TextField } from "@/components/ui/text-field";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import { confirmTotp, disableTotp, startTotp } from "../security-api";
import type { TotpStart } from "../security-contracts";
import { formatWhen } from "../security-format";
import { useRefreshSecurity, useTotpStatus } from "../security-hooks";
import { QrCode } from "./qr-code";
import { TwoFactorGuide } from "./security-guides";

const errorText = (failure: unknown) => (failure instanceof Error ? failure.message : "Something went wrong. Try again.");

/** Two-step login: off, being set up (QR code, first code, recovery codes), or on. */
export function TwoFactorSection() {
  const status = useTotpStatus();
  const refresh = useRefreshSecurity();
  const [error, setError] = useState<string>();
  const [setup, setSetup] = useState<TotpStart>();
  const [recovery, setRecovery] = useState<string[]>();
  const [starting, setStarting] = useState(false);
  const password = useWithPassword(setError);

  const start = async () => {
    setError(undefined);
    setStarting(true);
    // Setting it up needs the password within the last 5 minutes.
    await password.run(async () => setSetup(await startTotp()));
    setStarting(false);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">Two-step login</h3>
        {status.data ? (
          <StatusBadge tone={status.data.enabled ? "healthy" : "neutral"}>{status.data.enabled ? "On" : "Off"}</StatusBadge>
        ) : null}
      </div>
      {status.isPending ? <LoadingState /> : null}
      {status.isError ? <InlineError>{status.error.message}</InlineError> : null}

      {recovery ? (
        <RecoveryCodes codes={recovery} onDone={() => setRecovery(undefined)} />
      ) : setup ? (
        <EnrolStep
          setup={setup}
          onCancel={() => setSetup(undefined)}
          onEnabled={(codes) => {
            setSetup(undefined);
            setRecovery(codes);
            void refresh();
          }}
        />
      ) : status.data?.enabled ? (
        <>
          <p className="text-muted-foreground">
            On since {status.data.enabledAt ? formatWhen(status.data.enabledAt) : "setup"}. {status.data.recoveryCodesLeft} of 10
            recovery codes left.
          </p>
          {status.data.recoveryCodesLeft <= 3 ? (
            <p className="text-amber-strong">
              Few recovery codes left. Turn two-step login off and on again to get ten new ones.
            </p>
          ) : null}
          <DisableForm onDisabled={() => void refresh()} />
        </>
      ) : status.data ? (
        <>
          <p className="text-muted-foreground">
            Ask for a code from your phone as well as the password when logging in to the panel.
          </p>
          <div>
            <Button onClick={() => void start()} isPending={starting} pendingLabel="Starting…">
              Set up two-step login
            </Button>
          </div>
        </>
      ) : null}
      {error ? <InlineError>{error}</InlineError> : null}
      <TwoFactorGuide />
      <ReauthDialog open={password.asking} action="set up two-step login" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
    </div>
  );
}

function EnrolStep({ setup, onCancel, onEnabled }: { setup: TotpStart; onCancel: () => void; onEnabled: (codes: string[]) => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(code.trim())) {
      setError("Type the 6 digits your app shows.");
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      onEnabled(await confirmTotp(code.trim()));
    } catch (failure: unknown) {
      setError(errorText(failure));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
      <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
        <li>Open your authenticator app and add an account.</li>
        <li>Scan this code, or type the key under it.</li>
        <li>Type the 6-digit code the app shows.</li>
      </ol>
      <QrCode value={setup.uri} label="QR code for your authenticator app" />
      <Command text={setup.secret} label="Key, to type by hand" />
      <TextField
        label="Code from the app"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        className="w-40 font-mono"
        value={code}
        onChange={(e) => setCode(e.target.value)}
      />
      {error ? <InlineError>{error}</InlineError> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" isPending={saving} pendingLabel="Checking…">
          Turn on
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  return (
    <div className="flex flex-col gap-3">
      <p role="status" className="text-signal-strong">
        Two-step login is on.
      </p>
      <p>
        Save these recovery codes now; they won't be shown again. Each one logs you in once without the phone.
      </p>
      <Command text={codes.join("\n")} label="Recovery codes" />
      <div>
        <Button onClick={onDone}>I've saved them</Button>
      </div>
    </div>
  );
}

function DisableForm({ onDisabled }: { onDisabled: () => void }) {
  const [open, setOpen] = useState(false);
  const [pass, setPass] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  if (!open) {
    return (
      <div>
        <Button variant="outline" onClick={() => setOpen(true)}>
          Turn off two-step login
        </Button>
      </div>
    );
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(undefined);
    try {
      await disableTotp(pass, code.trim());
      setOpen(false);
      onDisabled();
    } catch (failure: unknown) {
      setError(errorText(failure));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
      <p className="text-muted-foreground">Turning it off needs your password and a code (or a recovery code).</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Password" type="password" autoComplete="current-password" value={pass} onChange={(e) => setPass(e.target.value)} />
        <TextField label="Code" autoComplete="one-time-code" className="font-mono" value={code} onChange={(e) => setCode(e.target.value)} />
      </div>
      {error ? <InlineError>{error}</InlineError> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="danger" isPending={saving} pendingLabel="Turning off…">
          Turn off
        </Button>
        <Button type="button" variant="outline" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
