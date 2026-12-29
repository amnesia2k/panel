import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { InlineError } from "@/components/ui/inline-error";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import { endQuery } from "../database-health-api";
import type { EndQueryMode, RunningQuery } from "../database-health-contracts";
import { formatAge, formatMs } from "../database-health-format";
import { useEngineActivity } from "../database-health-hooks";
import type { Connection } from "../databases-contracts";
import { databasesKeys } from "../databases-keys";
import { ActivityGuide } from "./health-guides";

interface Ending {
  query: RunningQuery;
  mode: EndQueryMode;
}

/** What stopping does, per data model: Redis closes a client, MongoDB stops an operation. */
const END_EFFECT: Record<Connection["model"], Record<EndQueryMode, string>> = {
  relational: {
    cancel:
      "The statement stops with an error; the app keeps its connection. Anything the statement had done in its transaction is rolled back.",
    terminate: "The connection closes and its open transaction is rolled back. The app has to reconnect.",
  },
  "key-value": {
    cancel: "",
    terminate:
      "The client's connection closes (CLIENT KILL). A command it was running finishes first: Redis runs one at a time. The app has to reconnect.",
  },
  document: {
    cancel:
      "The operation stops with an error at its next safe point (killOp); the app keeps its connection. A multi-document write may be left half done unless it ran in a transaction.",
    terminate: "",
  },
  // Search and time-series engines have no Activity tab yet.
  search: { cancel: "", terminate: "" },
  "time-series": { cancel: "", terminate: "" },
  // Neo4j has no Activity tab (no endQuery); listed so every model has its words.
  graph: {
    cancel: "The transaction stops with an error and is rolled back; the app keeps its connection.",
    terminate: "",
  },
};

/** Statements running now (refreshed every 5 s), stop one, and the slowest overall. */
export function ActivityTab({ connection, endModes }: { connection: Connection; endModes: EndQueryMode[] }) {
  const canEnd = endModes.length > 0;
  const isKeyValue = connection.model === "key-value";
  // Paused while a confirm or password dialog is open, so the row doesn't vanish under it.
  const [ending, setEnding] = useState<Ending>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const password = useWithPassword(setError);
  const activity = useEngineActivity(connection.id, ending !== undefined || password.asking);
  const queryClient = useQueryClient();

  const confirm = () => {
    if (!ending) return;
    const { query, mode } = ending;
    setError(undefined);
    setNotice(undefined);
    void password
      .run(async () => {
        const ended = await endQuery(connection.id, query.id, mode);
        setNotice(
          ended
            ? mode === "terminate"
              ? `Session ${query.id} ended.`
              : `Query in session ${query.id} cancelled.`
            : `Session ${query.id} had already finished.`,
        );
        void queryClient.invalidateQueries({ queryKey: [...databasesKeys.connection(connection.id), "health", "activity"] });
      })
      .finally(() => setEnding(undefined));
  };

  return (
    <div className="flex flex-col gap-4">
      <ActivityGuide model={connection.model} />
      {activity.isPending ? <LoadingState label="Asking the database…" /> : null}
      {activity.isError ? <ErrorState message={activity.error.message} /> : null}
      {notice ? <p className="text-sm text-signal-strong">{notice}</p> : null}
      {error ? <InlineError>{error}</InlineError> : null}
      {activity.data ? (
        <>
          <Panel>
            <PanelHeader
              title={`${isKeyValue ? "Connected clients" : "Running now"} (${activity.data.running.length})`}
            />
            <PanelBody className="overflow-x-auto">
              {activity.data.running.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {isKeyValue
                    ? "No clients are connected besides the panel."
                    : "Nothing is running besides the panel's own query."}
                </p>
              ) : (
                <table className="w-full min-w-[48rem] text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="py-1 pr-3 font-normal">Session</th>
                      <th className="py-1 pr-3 font-normal">Account · database</th>
                      <th className="py-1 pr-3 font-normal">State</th>
                      <th className="py-1 pr-3 font-normal">{isKeyValue ? "Connected for" : "Running for"}</th>
                      <th className="py-1 pr-3 font-normal">{isKeyValue ? "Last command" : "Statement"}</th>
                      {canEnd ? <th className="py-1 font-normal" /> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {activity.data.running.map((q) => (
                      <tr key={q.id} className="border-t border-border align-top">
                        <td className="py-2 pr-3 font-mono text-xs">
                          {q.id}
                          <div className="text-muted-foreground">{q.client}</div>
                        </td>
                        <td className="py-2 pr-3 text-xs">
                          {q.user || "—"}
                          <div className="text-muted-foreground">{q.database || "—"}</div>
                        </td>
                        <td className="py-2 pr-3 text-xs">
                          {q.state || "—"}
                          {q.waiting ? <div className="text-amber-strong">waiting: {q.waiting}</div> : null}
                        </td>
                        <td className="py-2 pr-3 font-mono text-xs">{formatAge(q.ageSeconds)}</td>
                        <td className="max-w-md py-2 pr-3">
                          <code className="line-clamp-3 font-mono text-xs break-all whitespace-pre-wrap">
                            {q.query || <span className="text-muted-foreground">(hidden from this login)</span>}
                          </code>
                        </td>
                        {canEnd ? (
                          <td className="py-2 whitespace-nowrap">
                            {endModes.includes("cancel") ? (
                              <Button size="sm" variant="ghost" onClick={() => setEnding({ query: q, mode: "cancel" })}>
                                Cancel
                              </Button>
                            ) : null}
                            {endModes.includes("terminate") ? (
                              <Button size="sm" variant="ghost" onClick={() => setEnding({ query: q, mode: "terminate" })}>
                                {isKeyValue ? "End client" : "End session"}
                              </Button>
                            ) : null}
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </PanelBody>
          </Panel>
          <Panel>
            <PanelHeader title={`Slowest statements${activity.data.slow.source ? ` (${activity.data.slow.source})` : ""}`} />
            <PanelBody className="overflow-x-auto">
              {!activity.data.slow.available ? (
                <p className="text-sm text-muted-foreground">{activity.data.slow.howToEnable}</p>
              ) : activity.data.slow.queries.length === 0 ? (
                <p className="text-sm text-muted-foreground">No statements recorded yet.</p>
              ) : (
                <table className="w-full min-w-[40rem] text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="py-1 pr-3 font-normal">Statement</th>
                      <th className="py-1 pr-3 text-right font-normal">Calls</th>
                      <th className="py-1 pr-3 text-right font-normal">Total</th>
                      <th className="py-1 text-right font-normal">Average</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activity.data.slow.queries.map((q, i) => (
                      <tr key={`${i}-${q.query}`} className="border-t border-border align-top">
                        <td className="max-w-xl py-2 pr-3">
                          <code className="line-clamp-3 font-mono text-xs break-all whitespace-pre-wrap">{q.query}</code>
                        </td>
                        <td className="py-2 pr-3 text-right font-mono text-xs">{q.calls.toLocaleString("en-US")}</td>
                        <td className="py-2 pr-3 text-right font-mono text-xs">{formatMs(q.totalMs)}</td>
                        <td className="py-2 text-right font-mono text-xs">{formatMs(q.meanMs)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </PanelBody>
          </Panel>
          {activity.data.notes.length > 0 ? (
            <ul className="flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
              {activity.data.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
      {ending && !password.asking ? (
        <ConfirmDialog
          title={
            ending.mode === "terminate"
              ? `End ${isKeyValue ? "client" : "session"} ${ending.query.id}?`
              : `Cancel ${connection.model === "document" ? "operation" : "the query in session"} ${ending.query.id}?`
          }
          confirmLabel={ending.mode === "terminate" ? (isKeyValue ? "End client" : "End session") : "Cancel query"}
          destructive
          onConfirm={confirm}
          onCancel={() => setEnding(undefined)}
        >
          {END_EFFECT[connection.model][ending.mode]}
        </ConfirmDialog>
      ) : null}
      <ReauthDialog
        open={password.asking}
        action="stop another session's query"
        onCancel={() => {
          password.cancel();
          setEnding(undefined);
        }}
        onConfirmed={() => void password.retry()}
      />
    </div>
  );
}
