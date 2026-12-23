import { ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { Command } from "@/components/help/help-guide";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { TextField } from "@/components/ui/text-field";
import { isSshRepo } from "../app-form";
import { checkAccess, getHostKey, makeDeployKey } from "../apps-api";
import type { AppSource, DeployKey, GitAccess, HostKey } from "../apps-contracts";
import { DeployKeyGuide, HostKeyGuide, TokenGuide } from "./app-guides";

interface GitAccessStepProps {
  source: AppSource;
  token: string;
  onToken: (token: string) => void;
  onAccess: (access: GitAccess) => void;
}

/**
 * Lets the app's account read the repository: a deploy key for SSH (after
 * the host's key is confirmed), or nothing / a token for HTTPS. Then tests it.
 */
export function GitAccessStep({ source, token, onToken, onAccess }: GitAccessStepProps) {
  const ssh = isSshRepo(source.repo);
  const [key, setKey] = useState<DeployKey>();
  const [testing, setTesting] = useState(false);
  const [failure, setFailure] = useState<string>();

  const test = async () => {
    setTesting(true);
    setFailure(undefined);
    try {
      const access = await checkAccess({ ...source, token: ssh ? undefined : token || undefined });
      if (access.ok) onAccess(access);
      else setFailure(access.message ?? "The repository couldn't be read.");
    } catch (error: unknown) {
      setFailure(messageOf(error));
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {ssh ? <SshKeySetup source={source} deployKey={key} onKey={setKey} /> : <TokenField token={token} onToken={onToken} />}
      {!ssh || key ? (
        <div className="flex flex-col gap-3">
          <div>
            <Button onClick={() => void test()} isPending={testing} pendingLabel="Connecting to the repository…">
              Test access
            </Button>
          </div>
          {failure ? (
            <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
              {failure}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function TokenField({ token, onToken }: { token: string; onToken: (token: string) => void }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">
        A public repository needs nothing: press Test access. For a private one, paste an access token that can read it. It is
        stored where only the app's account can read it.
      </p>
      <TextField
        label="Access token (private repositories only)"
        type="password"
        autoComplete="off"
        spellCheck={false}
        className="max-w-xl font-mono"
        value={token}
        onChange={(event) => onToken(event.target.value.trim())}
      />
      <TokenGuide />
    </div>
  );
}

interface SshKeySetupProps {
  source: AppSource;
  deployKey: DeployKey | undefined;
  onKey: (key: DeployKey) => void;
}

/** Host key first (pinned ones need nothing), then the deploy key to add to the repository. */
function SshKeySetup({ source, deployKey, onKey }: SshKeySetupProps) {
  const [host, setHost] = useState<HostKey>();
  const [error, setError] = useState<string>();
  const [confirmed, setConfirmed] = useState(false);
  const [making, setMaking] = useState(false);

  useEffect(() => {
    let live = true;
    getHostKey(source.repo, source.user).then(
      (result) => live && setHost(result),
      (failure: unknown) => live && setError(messageOf(failure)),
    );
    return () => {
      live = false;
    };
  }, [source.repo, source.user]);

  const known = host !== undefined && (host.pinned || host.trusted);

  const make = async () => {
    if (!host) return;
    setMaking(true);
    setError(undefined);
    try {
      onKey(await makeDeployKey(source, known ? [] : host.keys.map((k) => k.fingerprint)));
    } catch (failure: unknown) {
      setError(messageOf(failure));
    } finally {
      setMaking(false);
    }
  };

  if (error && !host) return <ErrorState message={error} />;
  if (!host) return <LoadingState label="Asking the Git server for its key…" />;

  if (deployKey) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm">
          {deployKey.created ? "The app's deploy key is ready." : "The app already has a deploy key; it was kept."} Add it to the
          repository as a <strong>read-only deploy key</strong>, then press Test access.
        </p>
        <Command text={deployKey.publicKey} label={`Public key (${deployKey.fingerprint})`} />
        {deployKey.deployKeysUrl ? (
          <a href={deployKey.deployKeysUrl} target="_blank" rel="noreferrer" className="flex w-fit items-center gap-1 text-sm font-medium hover:underline">
            Open the repository's deploy keys page
            <ExternalLink aria-hidden className="h-3.5 w-3.5" />
          </a>
        ) : null}
        <DeployKeyGuide provider={deployKey.provider} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {known ? (
        <p className="text-sm">
          {host.pinned
            ? `The panel already knows ${host.host}'s key, so the connection can't be intercepted.`
            : `This account already trusts ${host.host}.`}
        </p>
      ) : (
        <>
          <p className="text-sm">
            The panel doesn't know <strong>{host.host}</strong>. Check that these fingerprints match the ones its owner publishes
            before trusting it; a different one means someone may be in the middle.
          </p>
          <ul className="flex flex-col gap-1">
            {host.keys.map((k) => (
              <li key={k.fingerprint} className="font-mono text-xs break-all">
                {k.type} {k.fingerprint}
              </li>
            ))}
          </ul>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-signal-strong" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            <span>I checked: these match what {host.host} publishes.</span>
          </label>
          <HostKeyGuide host={host.host} />
        </>
      )}
      <div>
        <Button onClick={() => void make()} disabled={!known && !confirmed} isPending={making} pendingLabel="Making the key…">
          Make the deploy key
        </Button>
      </div>
      {error ? (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}
