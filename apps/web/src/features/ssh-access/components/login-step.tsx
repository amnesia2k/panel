import { useState } from "react";
import { Command, Note } from "@/components/help/help-guide";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { TextField } from "@/components/ui/text-field";
import { hostBlock, openConfigCommand, sshCommand, type Computer, type Login } from "../ssh-commands";
import type { SshAccess } from "../ssh-access-contracts";
import { useKeyLoginCheck } from "../ssh-access-hooks";
import { TroubleshootingGuide } from "./ssh-access-guides";

interface LoginStepProps {
  computer: Computer;
  login: Login;
  access: SshAccess | undefined;
  /** The key to look for; without one the check can't run. */
  fingerprint: string | undefined;
}

/** Screen 8: the ssh command, the host keys to compare, and "Check my login". */
export function LoginStep({ computer, login, access, fingerprint }: LoginStepProps) {
  const check = useKeyLoginCheck();
  const command = sshCommand(computer, login);
  return (
    <div className="flex flex-col gap-3 text-sm">
      <Command text={command} />
      {access && access.hostKeys.length > 0 ? (
        <div className="flex flex-col gap-1">
          <p>
            The first time, ssh asks "Are you sure you want to continue connecting?" and shows this server's fingerprint.
            Type <code>yes</code> only if it matches one of these:
          </p>
          <ul className="flex flex-col gap-0.5 font-mono text-xs">
            {access.hostKeys.map((key) => (
              <li key={key.fingerprint}>
                {key.type} {key.fingerprint}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="outline"
          size="sm"
          disabled={!fingerprint}
          isPending={check.isPending}
          pendingLabel="Reading the SSH log…"
          onClick={() => fingerprint && check.mutate({ user: login.user, fingerprint })}
        >
          Check my login
        </Button>
        {!fingerprint ? <Note>Pick your key above (or in the keys list) first.</Note> : null}
      </div>
      {check.isError ? <InlineError>{check.error.message}</InlineError> : null}
      {check.data?.found ? (
        <p role="status" className="rounded-md bg-signal-soft px-3 py-2">
          Logged in with this key{check.data.at ? ` at ${new Date(check.data.at).toLocaleString()}` : ""}
          {check.data.from ? ` from ${check.data.from}` : ""}. Keys work for {login.user}.
        </p>
      ) : null}
      {check.data && !check.data.found ? (
        <p role="status" className="rounded-md bg-amber-soft px-3 py-2">
          No login with this key in the last 7 days yet. Run the command above, then check again.
        </p>
      ) : null}
      <TroubleshootingGuide computer={computer} login={command} />
    </div>
  );
}

/** Screen 9: a ~/.ssh/config block, so `ssh <name>` is enough. */
export function ConfigBuilder({ computer, login, serverName }: { computer: Computer; login: Login; serverName: string }) {
  const [name, setName] = useState(serverName);
  const block = hostBlock(name, login);
  return (
    <div className="flex flex-col gap-3 text-sm">
      <TextField label="Name to type after ssh" value={name} onChange={(event) => setName(event.target.value)} className="max-w-sm" />
      <Command label="Open the file:" text={openConfigCommand(computer)} />
      {computer === "windows" ? <Note>The file is called just config, with no .txt: in Notepad's Save dialog pick "All files".</Note> : null}
      <Command label="Add this at the end and save:" text={block} />
      <Command label="Then log in with:" text={`ssh ${block.split("\n")[0]?.replace(/^Host /, "") ?? name}`} />
    </div>
  );
}
