import { Eraser, Play } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { useSession } from "@/features/auth/auth-hooks";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import { cn } from "@/lib/cn";
import { runKvCommand } from "../databases-api";
import type { Connection, KvReply } from "../databases-contracts";
import { confirmFromError } from "../databases-format";
import { consoleLines, isReplyError, kvDatabaseNumber, replyText } from "../nosql-format";
import { TypeToConfirmDialog } from "./change-dialogs";

/** Lines kept in the output; older ones scroll away. */
const MAX_OUTPUT = 200;

interface OutputLine {
  id: number;
  command: string;
  reply: KvReply;
  durationMs: number;
}

/**
 * Console for key-value stores: commands one per line, run in order, with
 * replies printed the way redis-cli prints them. The server's command table
 * decides what reads; KEYS, MONITOR, SUBSCRIBE and the like are refused.
 */
export function KeyValueConsole({ connection, database: databaseParam }: { connection: Connection; database?: string }) {
  const session = useSession();
  const database = kvDatabaseNumber(databaseParam);
  const [text, setText] = useState("");
  const [output, setOutput] = useState<OutputLine[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string>();
  const [allowWrites, setAllowWrites] = useState(false);
  const password = useWithPassword(setError);
  const nextId = useRef(0);
  const canWrite = !connection.readOnly && session.data?.role === "admin";
  // FLUSHDB/FLUSHALL: the API asks for the connection's name; the batch
  // waits on that command and carries on from it once it is typed.
  const [confirm, setConfirm] = useState<{ reason: string; confirmName: string; resume: (typed: string) => void }>();

  const run = () => {
    const lines = consoleLines(text);
    if (lines.length === 0 || running) return;
    setError(undefined);
    runFrom(lines, 0, undefined);
  };

  const runFrom = (lines: string[], start: number, typed: string | undefined) => {
    // Where the batch is: after the password prompt it carries on from the
    // command that asked for it, so nothing before it runs twice.
    const progress = { next: start, typed };
    void password.run(async () => {
      setRunning(true);
      try {
        while (progress.next < lines.length) {
          const command = lines[progress.next] ?? "";
          let result;
          try {
            result = await runKvCommand(
              connection.id,
              {
                database,
                command,
                ...(canWrite && allowWrites ? { allowWrites: true } : {}),
                ...(progress.typed !== undefined ? { confirm: progress.typed } : {}),
              },
              connection.statementTimeoutMs,
            );
          } catch (e: unknown) {
            const needed = confirmFromError(e);
            if (!needed) throw e;
            const at = progress.next;
            setConfirm({ ...needed, resume: (name) => runFrom(lines, at, name) });
            return;
          }
          progress.typed = undefined;
          setOutput((previous) => [...previous, { id: nextId.current++, command, reply: result.reply, durationMs: result.durationMs }].slice(-MAX_OUTPUT));
          progress.next += 1;
          // Stop at the first error, as a script would.
          if (isReplyError(result.reply)) break;
        }
      } finally {
        setRunning(false);
      }
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <textarea
        aria-label="Commands, one per line"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            run();
          }
        }}
        rows={6}
        spellCheck={false}
        placeholder={connection.engine === "memcached" ? "get session:42\nstats" : "GET user:42\nHGETALL session:abc\nTTL cache:home"}
        className="w-full rounded-md border border-input bg-surface p-3 font-mono text-sm"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={run} isPending={running} pendingLabel="Running…">
          <Play aria-hidden className="h-3.5 w-3.5" />
          Run <kbd className="ml-1 text-xs opacity-70">Ctrl+Enter</kbd>
        </Button>
        <Button size="sm" variant="ghost" disabled={output.length === 0} onClick={() => setOutput([])}>
          <Eraser aria-hidden className="h-3.5 w-3.5" />
          Clear output
        </Button>
        <span className="text-xs text-muted-foreground">Database {database}</span>
        {canWrite ? (
          <label className="ml-auto flex items-center gap-2 text-sm">
            <input type="checkbox" checked={allowWrites} onChange={(e) => setAllowWrites(e.target.checked)} />
            Allow changes
          </label>
        ) : (
          <span className="ml-auto text-xs text-muted-foreground">Read-only: commands that change data are refused.</span>
        )}
      </div>
      {canWrite && allowWrites ? (
        <p className="rounded-md bg-amber-soft px-3 py-2 text-sm text-amber-strong">
          Changes are on: SET, DEL, EXPIRE and the like really run, after your password. There is no undo.
        </p>
      ) : null}
      {error ? <InlineError>{error}</InlineError> : null}
      {output.length > 0 ? (
        <ol aria-label="Output" className="flex max-h-[60vh] flex-col gap-2 overflow-auto rounded-md border border-border bg-muted/40 p-3 font-mono text-xs">
          {output.map((line) => (
            <li key={line.id}>
              <p className="text-muted-foreground">
                &gt; {line.command} <span className="opacity-70">({line.durationMs} ms)</span>
              </p>
              <pre className={cn("whitespace-pre-wrap break-all", isReplyError(line.reply) && "text-danger")}>{replyText(line.reply)}</pre>
            </li>
          ))}
        </ol>
      ) : null}
      <ReauthDialog open={password.asking} action="change data in this database" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
      {confirm ? (
        <TypeToConfirmDialog
          reason={confirm.reason}
          confirmName={confirm.confirmName}
          onCancel={() => setConfirm(undefined)}
          onConfirm={(name) => {
            const { resume } = confirm;
            setConfirm(undefined);
            resume(name);
          }}
        />
      ) : null}
    </div>
  );
}
