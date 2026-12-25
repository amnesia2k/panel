import { useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { useSession } from "@/features/auth/auth-hooks";
import { revokeOtherSessions, revokeSession } from "../security-api";
import type { SessionItem } from "../security-contracts";
import { describeAgent, formatWhen } from "../security-format";
import { useRefreshSecurity, useSessions } from "../security-hooks";
import { SessionsGuide } from "./security-guides";

/** Settings › Sessions: who is logged in, and ending a session. */
export function SessionsPanel() {
  const me = useSession().data;
  const isAdmin = me?.role === "admin";
  const [everyone, setEveryone] = useState(false);
  const sessions = useSessions(everyone && isAdmin);
  const refresh = useRefreshSecurity();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();

  const act = async (key: string, action: () => Promise<unknown>) => {
    setError(undefined);
    setBusy(key);
    try {
      await action();
      await refresh();
    } catch (failure: unknown) {
      setError(failure instanceof Error ? failure.message : "Something went wrong. Try again.");
    } finally {
      setBusy(undefined);
    }
  };

  const others = sessions.data?.filter((s) => !s.current && s.user === me?.user) ?? [];

  return (
    <Panel>
      <PanelHeader title="Sessions" />
      <PanelBody className="flex flex-col gap-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          {isAdmin ? (
            <Button variant="outline" size="sm" onClick={() => setEveryone(!everyone)}>
              {everyone ? "Show only mine" : "Show every account's"}
            </Button>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            disabled={others.length === 0}
            isPending={busy === "others"}
            pendingLabel="Logging out…"
            onClick={() => void act("others", revokeOtherSessions)}
          >
            Log out my other sessions
          </Button>
        </div>
        {sessions.isPending ? <LoadingState /> : null}
        {sessions.isError ? <InlineError>{sessions.error.message}</InlineError> : null}
        {sessions.data ? (
          <ul className="divide-y divide-border rounded-md border border-border">
            {sessions.data.map((s) => (
              <SessionRow key={s.id} session={s} showUser={everyone} busy={busy === s.id} onEnd={() => void act(s.id, () => revokeSession(s.id))} />
            ))}
          </ul>
        ) : null}
        {error ? <InlineError>{error}</InlineError> : null}
        <SessionsGuide />
      </PanelBody>
    </Panel>
  );
}

function SessionRow({ session, showUser, busy, onEnd }: { session: SessionItem; showUser: boolean; busy: boolean; onEnd: () => void }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-2">
          {showUser ? <span className="font-mono">{session.user}</span> : null}
          <span>{describeAgent(session.userAgent)}</span>
          {session.current ? <StatusBadge tone="healthy">This browser</StatusBadge> : null}
        </span>
        <span className="text-xs text-muted-foreground">
          <span className="font-mono">{session.remoteIp}</span> · logged in {formatWhen(session.createdAt)} · last active{" "}
          {formatWhen(session.lastSeenAt)}
        </span>
      </div>
      {session.current ? null : (
        <Button variant="outline" size="sm" isPending={busy} pendingLabel="Ending…" onClick={onEnd}>
          End session
        </Button>
      )}
    </li>
  );
}
