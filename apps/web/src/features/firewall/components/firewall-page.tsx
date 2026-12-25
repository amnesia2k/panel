import { InlineError } from "@/components/ui/inline-error";
import { Link } from "@tanstack/react-router";
import { ShieldAlert } from "lucide-react";
import { useState, type FormEvent } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { SelectField } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { TextField } from "@/components/ui/text-field";
import { useSession } from "@/features/auth/auth-hooks";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import type { FirewallRule, FirewallState, NewRule } from "../firewall-contracts";
import { isLastSSHRule, looksLikeSource, ruleSource, ruleTarget } from "../firewall-format";
import { useAddRule, useDeleteRule, useFirewall } from "../firewall-hooks";
import { FirewallGuide } from "./firewall-guide";

/** The Firewall recipe in Server setup. */
const FIREWALL_RECIPE = "firewall";

/** UFW: its state, its rules, and adding or deleting one. */
export function FirewallPage() {
  const firewall = useFirewall();
  const session = useSession();
  const isAdmin = session.data?.role === "admin";
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      <PageHeader title="Firewall" description="Which ports the internet can reach on this server (UFW)." help={<FirewallGuide />} />
      {firewall.isPending ? <LoadingState /> : null}
      {firewall.isError ? <ErrorState message={firewall.error.message} /> : null}
      {firewall.data && !firewall.data.installed ? (
        <Panel>
          <PanelBody className="flex flex-col items-start gap-3 pt-5 text-sm">
            <p>UFW isn&apos;t installed, so nothing filters incoming connections.</p>
            <Link
              to="/setup/recipes/$recipeId"
              params={{ recipeId: FIREWALL_RECIPE }}
              className="inline-flex h-8 items-center rounded-md bg-signal-strong px-3 font-medium text-on-signal hover:opacity-90"
            >
              Set up the firewall
            </Link>
          </PanelBody>
        </Panel>
      ) : null}
      {firewall.data?.installed ? <Rules state={firewall.data} isAdmin={isAdmin} /> : null}
    </div>
  );
}

function Rules({ state, isAdmin }: { state: FirewallState; isAdmin: boolean }) {
  const remove = useDeleteRule();
  const [asking, setAsking] = useState<FirewallRule>();
  const [error, setError] = useState<string>();
  const password = useWithPassword(setError);

  const run = async (rule: FirewallRule) => {
    setAsking(undefined);
    setError(undefined);
    await password.run(async () => {
      await remove.mutateAsync(rule.number);
    });
  };

  return (
    <>
      <Panel>
        <PanelHeader title="Status" />
        <PanelBody className="flex flex-wrap items-center gap-3 text-sm">
          <StatusBadge tone={state.active ? "healthy" : "attention"}>{state.active ? "On" : "Off"}</StatusBadge>
          <span className="text-muted-foreground">
            {state.active ? "Only the ports below are reachable." : "Rules are kept but nothing is filtered until it's turned on in Server setup › Firewall."}
          </span>
          <span className="text-muted-foreground">SSH: port {state.sshPorts.join(", ")}</span>
        </PanelBody>
      </Panel>
      <Panel className="overflow-hidden">
        <PanelHeader title={`Rules · ${state.rules.length}`} />
        {error ? (
          <InlineError className="mx-5 mt-2">
            {error}
          </InlineError>
        ) : null}
        {state.rules.length === 0 ? <p className="px-5 py-4 text-sm text-muted-foreground">No rules.</p> : null}
        <ul className="mt-2 divide-y divide-border border-t border-border">
          {state.rules.map((rule) => {
            const last = isLastSSHRule(state.rules, rule);
            return (
              <li key={rule.number} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5 text-sm">
                <span className="w-8 font-mono text-xs text-muted-foreground">{rule.number}</span>
                <span className="min-w-28 font-mono">{ruleTarget(rule)}</span>
                <StatusBadge tone={rule.action.startsWith("DENY") || rule.action.startsWith("REJECT") ? "danger" : "healthy"}>{rule.action}</StatusBadge>
                <span className="flex-1 text-muted-foreground">from {ruleSource(rule)}</span>
                {rule.v6 ? <span className="rounded border border-border px-1.5 text-xs text-muted-foreground">IPv6</span> : null}
                {rule.ssh ? (
                  <span title="Lets SSH in" className="text-amber-strong">
                    <ShieldAlert aria-label="SSH" className="h-4 w-4" />
                  </span>
                ) : null}
                {isAdmin ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={last || remove.isPending}
                    title={last ? "The last rule letting SSH in: add another first" : undefined}
                    onClick={() => setAsking(rule)}
                  >
                    Delete
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      </Panel>
      {isAdmin ? <AddRule sshPorts={state.sshPorts} /> : null}
      {asking ? (
        <ConfirmDialog
          title={`Delete rule ${asking.number}?`}
          destructive
          confirmLabel="Delete"
          onCancel={() => setAsking(undefined)}
          onConfirm={() => void run(asking)}
        >
          {ruleTarget(asking)} {asking.action.toLowerCase()} from {ruleSource(asking)}
          {asking.v6 ? " (IPv6)" : ""}. Rules after it move up one number.
        </ConfirmDialog>
      ) : null}
      <ReauthDialog open={password.asking} action="change the firewall" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
    </>
  );
}

const ACTION_OPTIONS = [
  { value: "allow", label: "Allow" },
  { value: "limit", label: "Limit (slow down repeated tries)" },
  { value: "deny", label: "Deny" },
];
const PROTO_OPTIONS = [
  { value: "tcp", label: "TCP" },
  { value: "udp", label: "UDP" },
  { value: "any", label: "Both" },
];

function AddRule({ sshPorts }: { sshPorts: number[] }) {
  const add = useAddRule();
  const [action, setAction] = useState<NewRule["action"]>("allow");
  const [port, setPort] = useState("");
  const [proto, setProto] = useState<NewRule["proto"]>("tcp");
  const [from, setFrom] = useState("");
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const password = useWithPassword(setError);

  const portNumber = Number(port);
  const portError = port && !(Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535) ? "A port is a number from 1 to 65535." : undefined;
  const fromError = from && !looksLikeSource(from) ? "An address like 203.0.113.7, or a range like 203.0.113.0/24." : undefined;
  const denySSH = action === "deny" && sshPorts.includes(portNumber) && proto !== "udp";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!port || portError || fromError || denySSH) return;
    setError(undefined);
    setDone(undefined);
    await password.run(async () => {
      await add.mutateAsync({ action, port: portNumber, proto, ...(from.trim() ? { from: from.trim() } : {}) });
      setDone(`Added: ${action} ${port}${proto === "any" ? "" : `/${proto}`}${from.trim() ? ` from ${from.trim()}` : ""}.`);
      setPort("");
      setFrom("");
    });
  };

  return (
    <Panel>
      <PanelHeader title="Add a rule" />
      <PanelBody>
        <form onSubmit={(event) => void submit(event)} className="grid gap-4 sm:grid-cols-2">
          <SelectField label="Action" value={action} options={ACTION_OPTIONS} onChange={(v) => setAction(v as NewRule["action"])} />
          <TextField
            label="Port"
            inputMode="numeric"
            className="font-mono"
            value={port}
            onChange={(event) => setPort(event.target.value.trim())}
            error={portError ?? (denySSH ? "That's your SSH port: denying it would lock you out." : undefined)}
            placeholder="8080"
          />
          <SelectField label="Protocol" value={proto} options={PROTO_OPTIONS} onChange={(v) => setProto(v as NewRule["proto"])} />
          <TextField
            label="From (optional)"
            className="font-mono"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
            error={fromError}
            hint="Leave empty for anywhere."
            placeholder="203.0.113.0/24"
          />
          <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
            <Button type="submit" isPending={add.isPending} pendingLabel="Adding…" disabled={!port || Boolean(portError || fromError) || denySSH}>
              Add rule
            </Button>
            {done ? <p className="text-sm text-signal-strong">{done}</p> : null}
            {error ? (
              <p role="alert" className="text-sm text-danger">
                {error}
              </p>
            ) : null}
          </div>
        </form>
      </PanelBody>
      <ReauthDialog open={password.asking} action="change the firewall" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
    </Panel>
  );
}
