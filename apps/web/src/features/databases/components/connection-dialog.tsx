import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { InlineError } from "@/components/ui/inline-error";
import { SelectField } from "@/components/ui/select";
import { TextField } from "@/components/ui/text-field";
import { cn } from "@/lib/cn";
import { testConnection } from "../databases-api";
import { TLS_MODES, type Connection, type ConnectionInput, type DatabasesOverview, type Engine, type TestResult, type TlsMode } from "../databases-contracts";
import { DEFAULT_PORT, engineFromConnectionString, maskConnectionString } from "../databases-format";
import { useSaveConnection } from "../databases-hooks";
import { ConnectionGuide } from "./databases-guides";

type Way = "fields" | "string";

const TLS_LABEL: Record<TlsMode, string> = { disable: "Off", require: "Require (no check)", verify: "Verify certificate" };
const SECONDS = 1000;

interface ConnectionDialogProps {
  engines: DatabasesOverview["engines"];
  /** Given when editing; the password is never sent back, so it stays unless replaced. */
  connection?: Connection;
  onClose: () => void;
}

/** Add or edit a saved connection: fields or a pasted connection string, with a Test button. */
export function ConnectionDialog({ engines, connection, onClose }: ConnectionDialogProps) {
  const choices = engines.filter((e) => e.id !== "sqlite");
  const [way, setWay] = useState<Way>("fields");
  const [name, setName] = useState(connection?.name ?? "");
  const [engine, setEngine] = useState<Engine>(connection?.engine ?? choices[0]?.id ?? "postgresql");
  const [connectionString, setConnectionString] = useState("");
  const [host, setHost] = useState(connection?.host ?? "127.0.0.1");
  const [port, setPort] = useState(String(connection?.port || DEFAULT_PORT[engine] || ""));
  const [socket, setSocket] = useState(connection?.socket ?? "");
  const [database, setDatabase] = useState(connection?.database ?? "");
  const [username, setUsername] = useState(connection?.username ?? "");
  const [password, setPassword] = useState("");
  const [tlsMode, setTlsMode] = useState<TlsMode>(connection?.tlsMode ?? "verify");
  const [caCert, setCaCert] = useState("");
  const [readOnly, setReadOnly] = useState(connection?.readOnly ?? true);
  const [allowPrivate, setAllowPrivate] = useState(connection?.allowPrivate ?? false);
  const [timeoutSeconds, setTimeoutSeconds] = useState(String((connection?.statementTimeoutMs ?? 30 * SECONDS) / SECONDS));
  const [formError, setFormError] = useState<string>();
  const save = useSaveConnection(connection?.id);
  const test = useMutation({ mutationFn: (input: ConnectionInput) => testConnection(input) });
  const isSqlite = connection?.engine === "sqlite";

  const pickEngine = (next: string) => {
    const id = next as Engine;
    // Follow the default port unless someone typed their own.
    if (port === "" || Number(port) === DEFAULT_PORT[engine]) setPort(String(DEFAULT_PORT[id] || ""));
    setEngine(id);
  };

  const input = (): ConnectionInput | undefined => {
    const seconds = Number(timeoutSeconds);
    if (!Number.isFinite(seconds) || seconds < 1 || seconds > 300) {
      setFormError("The time limit is 1 to 300 seconds.");
      return undefined;
    }
    const common = {
      name: name.trim(),
      readOnly,
      allowPrivate,
      tlsMode,
      statementTimeoutMs: Math.round(seconds * SECONDS),
      ...(caCert.trim() ? { caCert: caCert.trim() } : {}),
    };
    if (isSqlite) return { ...common, engine: "sqlite" };
    if (way === "string") {
      const fromString = engineFromConnectionString(connectionString);
      if (!fromString) {
        setFormError("Paste a postgres://, mysql:// or mariadb:// connection string.");
        return undefined;
      }
      // mysql:// fits MariaDB too: keep MariaDB when it is the one picked.
      const picked = fromString === "mysql" && engine === "mariadb" ? "mariadb" : fromString;
      return { ...common, engine: picked, connectionString: connectionString.trim() };
    }
    return {
      ...common,
      engine,
      host: socket ? "" : host.trim(),
      port: socket ? 0 : Number(port) || DEFAULT_PORT[engine],
      socket: socket.trim(),
      database: database.trim(),
      username: username.trim(),
      ...(password ? { password } : {}),
    };
  };

  const onTest = () => {
    setFormError(undefined);
    const body = input();
    if (body) test.mutate({ ...body, name: body.name || "test" });
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setFormError(undefined);
    if (name.trim() === "") {
      setFormError("Give the connection a name.");
      return;
    }
    const body = input();
    if (body) save.mutate(body, { onSuccess: onClose });
  };

  return (
    <Dialog
      open
      size="lg"
      onClose={onClose}
      title={connection ? `Edit ${connection.name}` : "Add a connection"}
      footer={
        <>
          {!isSqlite ? (
            <Button variant="outline" className="mr-auto" isPending={test.isPending} pendingLabel="Testing…" onClick={onTest}>
              Test
            </Button>
          ) : null}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="database-connection" isPending={save.isPending} pendingLabel="Saving…">
            Save
          </Button>
        </>
      }
    >
      <form id="database-connection" onSubmit={onSubmit} className="flex flex-col gap-4">
        <ConnectionGuide />
        <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Shop (production)" maxLength={100} />
        {!isSqlite ? (
          <>
            <SelectField
              label="Engine"
              value={engine}
              onChange={pickEngine}
              options={choices.map((e) => ({ value: e.id, label: e.label }))}
            />
            <div role="tablist" aria-label="How to connect" className="flex gap-1 border-b border-border">
              {(["fields", "string"] as const).map((w) => (
                <button
                  key={w}
                  type="button"
                  role="tab"
                  aria-selected={way === w}
                  onClick={() => setWay(w)}
                  className={cn(
                    "-mb-px border-b-2 px-3 py-2 text-sm",
                    way === w ? "border-signal-strong font-medium" : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  {w === "fields" ? "Host and login" : "Connection string"}
                </button>
              ))}
            </div>
            {way === "string" ? (
              <TextField
                label="Connection string"
                value={connectionString}
                onChange={(e) => setConnectionString(e.target.value)}
                placeholder="postgres://app:password@db.example.com:5432/shop"
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                hint={connectionString ? `Read as ${maskConnectionString(connectionString.trim())}` : "The password in it is stored encrypted; the string itself is not kept."}
              />
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField label="Host" value={host} onChange={(e) => setHost(e.target.value)} disabled={socket !== ""} autoComplete="off" />
                <TextField label="Port" value={port} onChange={(e) => setPort(e.target.value)} inputMode="numeric" disabled={socket !== ""} />
                <TextField
                  label="Socket (optional)"
                  value={socket}
                  onChange={(e) => setSocket(e.target.value)}
                  placeholder={engine === "postgresql" ? "/var/run/postgresql" : "/run/mysqld/mysqld.sock"}
                  hint="Used instead of host and port when set."
                />
                <TextField label="Database" value={database} onChange={(e) => setDatabase(e.target.value)} autoComplete="off" />
                <TextField label="User" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
                <TextField
                  label="Password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                  hint={connection?.hasPassword ? "Leave empty to keep the saved one." : undefined}
                />
              </div>
            )}
            <SelectField
              label="Encryption (TLS)"
              value={tlsMode}
              onChange={(v) => setTlsMode(v as TlsMode)}
              options={TLS_MODES.map((m) => ({ value: m, label: TLS_LABEL[m] }))}
              hint="This server's own databases skip TLS; it only matters across a network."
            />
            {tlsMode === "verify" ? (
              <label className="flex flex-col gap-1.5 text-sm">
                <span className="font-medium">CA certificate (optional)</span>
                <textarea
                  value={caCert}
                  onChange={(e) => setCaCert(e.target.value)}
                  rows={3}
                  spellCheck={false}
                  placeholder={connection?.hasCaCert ? "A certificate is saved. Paste a new one to replace it." : "-----BEGIN CERTIFICATE-----"}
                  className="rounded-md border border-input bg-surface px-3 py-2 font-mono text-xs"
                />
              </label>
            ) : null}
          </>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="Time limit per statement (seconds)"
            value={timeoutSeconds}
            onChange={(e) => setTimeoutSeconds(e.target.value)}
            inputMode="numeric"
            hint="1 to 300. A query running longer is stopped."
          />
          <div className="flex flex-col gap-2 pt-6 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />
              Read-only (recommended)
            </label>
            {!isSqlite ? (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={allowPrivate} onChange={(e) => setAllowPrivate(e.target.checked)} />
                Allow a private network address
              </label>
            ) : null}
          </div>
        </div>
        {!readOnly ? (
          <p className="rounded-md bg-amber-soft px-3 py-2 text-sm text-amber-strong">
            Read-write lets admins change data from the Query tab, after typing their password again. Viewers stay read-only.
          </p>
        ) : null}
        <TestOutcome result={test.data} error={test.error?.message} />
        {formError ? <InlineError>{formError}</InlineError> : null}
        {save.isError ? <InlineError>{save.error.message}</InlineError> : null}
      </form>
    </Dialog>
  );
}

function TestOutcome({ result, error }: { result?: TestResult; error?: string }) {
  if (error) return <InlineError>{error}</InlineError>;
  if (!result) return null;
  if (result.ok) {
    return (
      <p role="status" className="rounded-md bg-signal-soft px-3 py-2 text-sm text-signal-strong">
        Connected in {result.durationMs} ms{result.version ? `: ${result.version}` : ""}.
      </p>
    );
  }
  return <InlineError>{result.message}</InlineError>;
}
