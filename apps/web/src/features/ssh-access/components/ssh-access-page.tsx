import { Link } from "@tanstack/react-router";
import { useCallback, useMemo, useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { primaryLink } from "@/components/ui/link-styles";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import { BackLinkView } from "@/features/setup/components/back-link";
import { serverHost } from "@/features/setup/guides/guide-context";
import { COMPUTERS, detectComputer, keyFileName, safeName, type Computer } from "../ssh-commands";
import { useSshAccess } from "../ssh-access-hooks";
import { KeyUpload, type PickedKey } from "./key-upload";
import { KeysPanel } from "./keys-panel";
import { ConfigBuilder, LoginStep } from "./login-step";
import { PasswordLoginPanel } from "./password-login-panel";
import { SshAccessGuide } from "./ssh-access-guides";
import { Walkthrough } from "./walkthrough";

/** The default SSH port, until sshd -T has answered. */
const DEFAULT_SSH_PORT = 22;

/**
 * Server setup › Access › SSH access: the terminal session for an SSH key,
 * as screens (PLAN.md 5.10), then the keys on the server and password
 * login per account.
 */
export function SshAccessPage() {
  const session = useSession();
  const access = useSshAccess();
  const isAdmin = session.data?.role === "admin";
  const me = session.data?.user ?? "";
  const accounts = access.data?.accounts ?? [];
  // Root has no account of its own here: start with the first admin.
  const ownAccount = accounts.some((a) => a.user === me) ? me : (accounts.find((a) => a.admin)?.user ?? accounts[0]?.user ?? "");
  const [chosen, setChosen] = useState<string>();
  const user = chosen ?? ownAccount;

  const host = serverHost();
  const [computer, setComputer] = useState<Computer>(() => detectComputer(typeof navigator === "undefined" ? "" : navigator.userAgent));
  const [label, setLabel] = useState<string>();
  const [perServer, setPerServer] = useState(false);
  const [picked, setPicked] = useState<PickedKey>();
  const [checkFingerprint, setCheckFingerprint] = useState<string>();
  const onPicked = useCallback((key: PickedKey | undefined) => setPicked(key), []);

  const fileName = keyFileName(perServer, host);
  const port = access.data?.ports[0] ?? DEFAULT_SSH_PORT;
  const login = useMemo(() => ({ user: user || "you", host, port, fileName }), [user, host, port, fileName]);
  const fingerprint = checkFingerprint ?? picked?.fingerprint;

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <BackLinkView back={{ to: "/setup", label: "Server setup" }} />
      <PageHeader
        title="SSH access"
        description="Set up an SSH key on your computer, add it to your account, check that it logs in, then choose whether this account may still log in with a password."
        help={<SshAccessGuide />}
      />

      {access.isPending ? <LoadingState label="Asking sshd…" /> : null}
      {access.isError ? <ErrorState message={access.error.message} /> : null}
      {access.data && !access.data.installed ? (
        <p className="rounded-md bg-amber-soft px-3 py-2 text-sm">The OpenSSH server isn't installed on this server, so nothing here applies yet.</p>
      ) : null}

      {isAdmin && accounts.length > 1 ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">Account</span>
          <Select
            aria-label="Account"
            mono
            className="max-w-xs"
            value={user}
            onChange={setChosen}
            options={accounts.map((a) => ({ value: a.user, label: a.user, detail: a.user === me ? "you" : a.admin ? "admin" : undefined }))}
          />
        </div>
      ) : null}

      <Panel>
        <PanelHeader title="1–4. Make a key on your computer" />
        <PanelBody className="flex flex-col gap-4">
          <div role="tablist" aria-label="Your computer" className="flex gap-1">
            {COMPUTERS.map((c) => (
              <button
                key={c.id}
                type="button"
                role="tab"
                aria-selected={computer === c.id}
                onClick={() => setComputer(c.id)}
                className="rounded-md border border-border px-3 py-1 text-xs aria-selected:border-signal-strong aria-selected:text-signal-strong"
              >
                {c.label}
              </button>
            ))}
          </div>
          <Walkthrough
            computer={computer}
            label={label ?? `${user || "you"}@${safeName(host)}`}
            onLabel={setLabel}
            perServer={perServer}
            onPerServer={setPerServer}
            fileName={fileName}
          />
        </PanelBody>
      </Panel>

      <Panel>
        <PanelHeader title="5–7. Upload the public key and install it" />
        <PanelBody className="flex flex-col gap-4">
          <KeyUpload computer={computer} fileName={fileName} onPicked={onPicked} />
          {picked && isAdmin && user ? (
            <div>
              <Link to="/setup/ssh-access/$recipeId" params={{ recipeId: "ssh-key-add" }} search={{ user, key: picked.key.line }} className={primaryLink}>
                Install it for {user}
              </Link>
            </div>
          ) : null}
          {picked && !isAdmin ? <p className="text-sm text-muted-foreground">Ask an admin to install it: adding keys is an admin change.</p> : null}
        </PanelBody>
      </Panel>

      <Panel>
        <PanelHeader title="8. Log in from your computer" />
        <PanelBody>
          <LoginStep computer={computer} login={login} access={access.data} fingerprint={fingerprint} />
        </PanelBody>
      </Panel>

      <Panel>
        <PanelHeader title="9. Make ssh <name> work (optional)" />
        <PanelBody>
          <ConfigBuilder key={host} computer={computer} login={login} serverName={safeName(host)} />
        </PanelBody>
      </Panel>

      {user ? (
        <Panel>
          <PanelHeader title={`Keys that log in as ${user}`} />
          <PanelBody>
            <KeysPanel user={user} isAdmin={isAdmin} onPick={setCheckFingerprint} />
          </PanelBody>
        </Panel>
      ) : null}

      {access.data?.installed ? (
        <Panel>
          <PanelHeader title="10. Password login per account" />
          <PanelBody>
            <PasswordLoginPanel access={access.data} isAdmin={isAdmin} />
          </PanelBody>
        </Panel>
      ) : null}
    </div>
  );
}
