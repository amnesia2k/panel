import { BellRing } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { InlineError } from "@/components/ui/inline-error";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { useSession } from "@/features/auth/auth-hooks";
import type { AlertChannel, AlertEvent, AlertRule, AlertsOverview } from "../alerts-contracts";
import { CHANNEL_LABELS, describeChannel, describeRule } from "../alerts-format";
import { useDeleteChannel, useDeleteRule, useAlerts, useTestChannel } from "../alerts-hooks";
import { AlertsGuide } from "./alerts-guide";
import { ChannelFormDialog } from "./channel-form-dialog";
import { RuleFormDialog } from "./rule-form-dialog";

function formatWhen(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Alerts: what is wrong now, the rules that watch for it, and where alerts go. */
export function AlertsPage() {
  const alerts = useAlerts();
  const session = useSession();
  const isAdmin = session.data?.role === "admin";
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <PageHeader title="Alerts" description="A message when something goes wrong on this server, and again when it's fixed." help={<AlertsGuide />} />
      {alerts.isPending ? <LoadingState /> : null}
      {alerts.isError ? <ErrorState message={alerts.error.message} /> : null}
      {alerts.data ? <Overview data={alerts.data} isAdmin={isAdmin} /> : null}
    </div>
  );
}

function Overview({ data, isAdmin }: { data: AlertsOverview; isAdmin: boolean }) {
  const ruleNames = new Map(data.rules.map((r) => [r.id, r.name]));
  const noChannels = data.channels.filter((c) => c.enabled).length === 0;
  return (
    <>
      <Panel>
        <PanelHeader title={`Alerting now · ${data.firing.length}`} icon={<BellRing className="h-4 w-4" />} />
        <PanelBody className="text-sm">
          {data.firing.length === 0 ? (
            <p className="text-muted-foreground">{data.rules.some((r) => r.enabled) ? "Nothing. Every rule is checked once a minute." : "No rules are on yet."}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {data.firing.map((state) => (
                <li key={`${state.ruleId}-${state.subject}`} className="flex flex-wrap items-baseline gap-x-3">
                  <StatusBadge tone="danger">{ruleNames.get(state.ruleId) ?? "Rule"}</StatusBadge>
                  <span>{state.message}</span>
                  <span className="text-xs text-muted-foreground">since {formatWhen(state.since)}</span>
                </li>
              ))}
            </ul>
          )}
        </PanelBody>
      </Panel>
      {noChannels && data.rules.length > 0 ? (
        <InlineError>No channel is on, so alerts are only shown here. Add one below to get them by email, Telegram or webhook.</InlineError>
      ) : null}
      <Rules rules={data.rules} isAdmin={isAdmin} />
      <Channels channels={data.channels} isAdmin={isAdmin} />
      <Events events={data.events} />
    </>
  );
}

function Rules({ rules, isAdmin }: { rules: AlertRule[]; isAdmin: boolean }) {
  const remove = useDeleteRule();
  const [editing, setEditing] = useState<AlertRule | "new">();
  const [deleting, setDeleting] = useState<AlertRule>();
  return (
    <Panel className="overflow-hidden">
      <PanelHeader title={`Rules · ${rules.length}`} />
      {rules.length === 0 ? <p className="px-5 pb-2 text-sm text-muted-foreground">No rules. A good start: disk above 90%, any service failed, and any certificate expiring.</p> : null}
      <ul className="mt-2 divide-y divide-border border-t border-border">
        {rules.map((rule) => (
          <li key={rule.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5 text-sm">
            <StatusBadge tone={rule.enabled ? "healthy" : "neutral"}>{rule.enabled ? "On" : "Off"}</StatusBadge>
            <span className="font-medium">{rule.name}</span>
            <span className="flex-1 text-muted-foreground">{describeRule(rule)}</span>
            {isAdmin ? (
              <span className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => setEditing(rule)}>
                  Change
                </Button>
                <Button variant="outline" size="sm" disabled={remove.isPending} onClick={() => setDeleting(rule)}>
                  Delete
                </Button>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {isAdmin ? (
        <PanelBody className="pt-3">
          <Button size="sm" onClick={() => setEditing("new")}>
            Add a rule
          </Button>
        </PanelBody>
      ) : null}
      {editing ? <RuleFormDialog rule={editing === "new" ? undefined : editing} onClose={() => setEditing(undefined)} /> : null}
      {deleting ? (
        <ConfirmDialog
          title={`Delete "${deleting.name}"?`}
          destructive
          confirmLabel="Delete"
          onCancel={() => setDeleting(undefined)}
          onConfirm={() => {
            remove.mutate(deleting.id);
            setDeleting(undefined);
          }}
        >
          It stops being checked. Anything it is alerting about is dropped without a &quot;resolved&quot; message.
        </ConfirmDialog>
      ) : null}
    </Panel>
  );
}

function Channels({ channels, isAdmin }: { channels: AlertChannel[]; isAdmin: boolean }) {
  const remove = useDeleteChannel();
  const test = useTestChannel();
  const [editing, setEditing] = useState<AlertChannel | "new">();
  const [deleting, setDeleting] = useState<AlertChannel>();
  const [result, setResult] = useState<{ id: string; ok: boolean; text: string }>();

  const sendTest = async (channel: AlertChannel) => {
    setResult(undefined);
    try {
      await test.mutateAsync(channel.id);
      setResult({ id: channel.id, ok: true, text: "Sent. Check that it arrived." });
    } catch (failure: unknown) {
      setResult({ id: channel.id, ok: false, text: failure instanceof Error ? failure.message : "Sending failed." });
    }
  };

  return (
    <Panel className="overflow-hidden">
      <PanelHeader title={`Channels · ${channels.length}`} />
      {channels.length === 0 ? <p className="px-5 pb-2 text-sm text-muted-foreground">No channels: alerts only show on this page.</p> : null}
      <ul className="mt-2 divide-y divide-border border-t border-border">
        {channels.map((channel) => (
          <li key={channel.id} className="flex flex-col gap-1 px-5 py-2.5 text-sm">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <StatusBadge tone={channel.enabled ? "healthy" : "neutral"}>{channel.enabled ? "On" : "Off"}</StatusBadge>
              <span className="font-medium">{channel.name}</span>
              <span className="text-xs text-muted-foreground">{CHANNEL_LABELS[channel.kind]}</span>
              <span className="flex-1 truncate text-muted-foreground">{describeChannel(channel)}</span>
              {isAdmin ? (
                <span className="flex gap-2">
                  <Button variant="outline" size="sm" isPending={test.isPending && test.variables === channel.id} pendingLabel="Sending…" onClick={() => void sendTest(channel)}>
                    Send test
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setEditing(channel)}>
                    Change
                  </Button>
                  <Button variant="outline" size="sm" disabled={remove.isPending} onClick={() => setDeleting(channel)}>
                    Delete
                  </Button>
                </span>
              ) : null}
            </div>
            {result?.id === channel.id ? (
              result.ok ? <p className="text-xs text-signal-strong">{result.text}</p> : <InlineError>{result.text}</InlineError>
            ) : null}
          </li>
        ))}
      </ul>
      {isAdmin ? (
        <PanelBody className="pt-3">
          <Button size="sm" onClick={() => setEditing("new")}>
            Add a channel
          </Button>
        </PanelBody>
      ) : null}
      {editing ? <ChannelFormDialog channel={editing === "new" ? undefined : editing} onClose={() => setEditing(undefined)} /> : null}
      {deleting ? (
        <ConfirmDialog
          title={`Delete "${deleting.name}"?`}
          destructive
          confirmLabel="Delete"
          onCancel={() => setDeleting(undefined)}
          onConfirm={() => {
            remove.mutate(deleting.id);
            setDeleting(undefined);
          }}
        >
          Alerts stop going there. Its stored password, token or URL is deleted with it.
        </ConfirmDialog>
      ) : null}
    </Panel>
  );
}

const EVENT_TONE = { firing: "danger", resolved: "healthy", test: "neutral" } as const;
const EVENT_LABEL = { firing: "Alert", resolved: "Resolved", test: "Test" } as const;

function Events({ events }: { events: AlertEvent[] }) {
  return (
    <Panel className="overflow-hidden">
      <PanelHeader title="Recent alerts" />
      {events.length === 0 ? <p className="px-5 pb-4 text-sm text-muted-foreground">None sent yet.</p> : null}
      <ul className="mt-2 divide-y divide-border border-t border-border">
        {events.map((event) => (
          <li key={event.id} className="flex flex-col gap-1 px-5 py-2.5 text-sm">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <StatusBadge tone={EVENT_TONE[event.state]}>{EVENT_LABEL[event.state]}</StatusBadge>
              <span className="font-medium">{event.ruleName}</span>
              <span className="flex-1">{event.message}</span>
              <span className="text-xs text-muted-foreground">{formatWhen(event.at)}</span>
            </div>
            {event.errors ? <p className="whitespace-pre-wrap text-xs text-danger">Not delivered: {event.errors}</p> : null}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
