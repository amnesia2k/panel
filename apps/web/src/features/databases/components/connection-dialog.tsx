import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { InlineError } from "@/components/ui/inline-error";
import { SelectField } from "@/components/ui/select";
import { TextField } from "@/components/ui/text-field";
import { API_ERROR_CODES } from "@/lib/api/error-codes";
import { cn } from "@/lib/cn";
import { testConnection } from "../databases-api";
import { TLS_MODES, type Connection, type ConnectionInput, type DatabasesOverview, type Engine, type TestResult, type TlsMode } from "../databases-contracts";
import { DEFAULT_PORT, engineFromConnectionString, HTTP_ENGINES, maskConnectionString } from "../databases-format";
import { useSaveConnection } from "../databases-hooks";
import { packForEngine } from "../driver-packs-format";
import { ConnectionGuide, TunnelGuide } from "./databases-guides";
import { DriverPackPrompt } from "./driver-pack-prompt";

type Way = "fields" | "string";

const TLS_LABEL: Record<TlsMode, string> = { disable: "Off", require: "Require (no check)", verify: "Verify certificate" };
const SECONDS = 1000;
const DEFAULT_SSH_PORT = 22;

/** Where each engine usually keeps its socket on a Linux server. */
const SOCKET_PLACEHOLDER: Partial<Record<Engine, string>> = {
  postgresql: "/var/run/postgresql",
  redis: "/run/redis/redis-server.sock",
  valkey: "/run/valkey/valkey.sock",
  mongodb: "/tmp/mongodb-27017.sock",
  memcached: "/run/memcached/memcached.sock",
};

/** A pasted connection string for each HTTP engine, as the placeholder. */
const HTTP_PLACEHOLDER: Partial<Record<Engine, string>> = {
  clickhouse: "http://default:password@127.0.0.1:8123/default",
  elasticsearch: "https://elastic:password@search.example.com:9200",
  opensearch: "https://admin:password@search.example.com:9200",
  couchdb: "http://admin:password@127.0.0.1:5984/shop",
  influxdb: "http://admin:password@127.0.0.1:8086/my-org",
};

/** What the Database field means for engines where it isn't a database. */
const DATABASE_LABEL: Partial<Record<Engine, string>> = {
  influxdb: "Organisation",
  couchdb: "Database (optional)",
};

/** Engines that take a token or API key as the password, with no user. */
const TOKEN_HINT: Partial<Record<Engine, string>> = {
  elasticsearch: "Leave empty to log in with an API key typed as the password.",
  opensearch: "Leave empty to log in with an API key typed as the password.",
  influxdb: "Leave empty to log in with an API token typed as the password.",
};

/** A database found on this server, to start the form from. */
export interface ConnectionPrefill {
  engine: Engine;
  host: string;
  port: number;
  username?: string;
  database?: string;
}

/** A connection string for each driver-pack engine, as its own tools write it. */
const STRING_PLACEHOLDER: Partial<Record<Engine, string>> = {
  mssql: "sqlserver://app:password@db.example.com:1433/shop?encrypt=true",
  oracle: "oracle://app:password@db.example.com:1521/FREEPDB1",
  cassandra: "cassandra://app:password@10.0.0.5:9042/shop",
  neo4j: "neo4j://neo4j:password@db.example.com:7687/neo4j",
};

interface ConnectionDialogProps {
  engines: DatabasesOverview["engines"];
  /** Given when editing; the password is never sent back, so it stays unless replaced. */
  connection?: Connection;
  prefill?: ConnectionPrefill;
  onClose: () => void;
}

/** Add or edit a saved connection: fields or a pasted connection string, with a Test button. */
export function ConnectionDialog({ engines, connection, prefill, onClose }: ConnectionDialogProps) {
  const choices = engines.filter((e) => e.id !== "sqlite");
  const [way, setWay] = useState<Way>("fields");
  const [name, setName] = useState(connection?.name ?? "");
  const [engine, setEngine] = useState<Engine>(connection?.engine ?? prefill?.engine ?? choices[0]?.id ?? "postgresql");
  const [connectionString, setConnectionString] = useState("");
  const [host, setHost] = useState(connection?.host ?? prefill?.host ?? "127.0.0.1");
  const [port, setPort] = useState(String(connection?.port || prefill?.port || DEFAULT_PORT[engine] || ""));
  const [socket, setSocket] = useState(connection?.socket ?? "");
  const [database, setDatabase] = useState(connection?.database ?? prefill?.database ?? "");
  const [username, setUsername] = useState(connection?.username ?? prefill?.username ?? "");
  const [password, setPassword] = useState("");
  // A database found on this server is reached over loopback: no TLS to check.
  const [tlsMode, setTlsMode] = useState<TlsMode>(connection?.tlsMode ?? (prefill ? "disable" : "verify"));
  const [caCert, setCaCert] = useState("");
  const [readOnly, setReadOnly] = useState(connection?.readOnly ?? true);
  const [allowPrivate, setAllowPrivate] = useState(connection?.allowPrivate ?? false);
  const [authSource, setAuthSource] = useState(connection?.authSource ?? "");
  const [timeoutSeconds, setTimeoutSeconds] = useState(String((connection?.statementTimeoutMs ?? 30 * SECONDS) / SECONDS));
  const [useTunnel, setUseTunnel] = useState(connection?.ssh != null);
  const [sshHost, setSshHost] = useState(connection?.ssh?.host ?? "");
  const [sshPort, setSshPort] = useState(String(connection?.ssh?.port ?? DEFAULT_SSH_PORT));
  const [sshUser, setSshUser] = useState(connection?.ssh?.user ?? "");
  const [sshKey, setSshKey] = useState("");
  const [sshPassphrase, setSshPassphrase] = useState("");
  // The fingerprint the admin confirmed; the saved one stays while the jump host does.
  const [sshHostKey, setSshHostKey] = useState(connection?.ssh?.hostKey ?? "");
  const [formError, setFormError] = useState<string>();
  const save = useSaveConnection(connection?.id);
  const test = useMutation({ mutationFn: (input: ConnectionInput) => testConnection(input) });
  const isSqlite = connection?.engine === "sqlite";
  // Memcached's text protocol has no login and no connection string.
  const isMemcached = engine === "memcached";
  const keyValue = engines.find((e) => e.id === engine)?.model === "key-value";
  // HTTP engines have no socket; Elasticsearch has no database to pick.
  const http = HTTP_ENGINES.includes(engine);
  const noDatabase = engine === "elasticsearch" || engine === "opensearch";

  // A different jump host is a different key: confirm it again.
  const changeJump = (nextHost: string, nextPort: string) => {
    setSshHost(nextHost);
    setSshPort(nextPort);
    const saved = connection?.ssh;
    const same = saved != null && saved.host === nextHost.trim() && String(saved.port) === nextPort.trim();
    setSshHostKey(same ? saved.hostKey : "");
  };

  const tunnel = (): Partial<ConnectionInput> => {
    if (isSqlite) return {};
    if (!useTunnel) return connection?.ssh ? { clearSsh: true } : {};
    return {
      sshHost: sshHost.trim(),
      sshPort: Number(sshPort) || DEFAULT_SSH_PORT,
      sshUser: sshUser.trim(),
      ...(sshKey.trim() ? { sshPrivateKey: sshKey } : {}),
      ...(sshPassphrase ? { sshPassphrase } : {}),
      ...(sshHostKey ? { sshHostKey } : {}),
    };
  };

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
    if (way === "string" && !isMemcached) {
      const fromString = engineFromConnectionString(connectionString, engine);
      if (!fromString) {
        setFormError(
          http
            ? "Paste the http:// or https:// address, with the login in it if there is one."
            : "Paste a postgres://, mysql://, mariadb://, redis://, mongodb://, sqlserver://, oracle://, cassandra:// or neo4j:// connection string (or pick an HTTP engine for an http:// one).",
        );
        return undefined;
      }
      // mysql:// fits MariaDB and redis:// fits Valkey: keep the one picked.
      const picked =
        (fromString === "mysql" && engine === "mariadb") || (fromString === "redis" && engine === "valkey") ? engine : fromString;
      return { ...common, ...tunnel(), engine: picked, connectionString: connectionString.trim() };
    }
    return {
      ...common,
      ...tunnel(),
      engine,
      host: socket && !http ? "" : host.trim(),
      port: socket && !http ? 0 : Number(port) || DEFAULT_PORT[engine],
      socket: http ? "" : socket.trim(),
      database: isMemcached || noDatabase ? "" : database.trim(),
      username: isMemcached ? "" : username.trim(),
      ...(password && !isMemcached ? { password } : {}),
      ...(engine === "mongodb" ? { authSource: authSource.trim() } : {}),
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
            <div role="tablist" aria-label="How to connect" className={cn("flex gap-1 border-b border-border", isMemcached && "hidden")}>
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
            {way === "string" && !isMemcached ? (
              <TextField
                label="Connection string"
                value={connectionString}
                onChange={(e) => setConnectionString(e.target.value)}
                placeholder={
                  HTTP_PLACEHOLDER[engine] ??
                  (engine === "mongodb"
                    ? "mongodb://app:password@127.0.0.1:27017/shop?authSource=admin"
                    : (STRING_PLACEHOLDER[engine] ?? (keyValue
                      ? "redis://default:password@127.0.0.1:6379/0"
                      : "postgres://app:password@db.example.com:5432/shop")))
                }
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                hint={connectionString ? `Read as ${maskConnectionString(connectionString.trim())}` : "The password in it is stored encrypted; the string itself is not kept."}
              />
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField label="Host" value={host} onChange={(e) => setHost(e.target.value)} disabled={socket !== "" && !http} autoComplete="off" />
                <TextField label="Port" value={port} onChange={(e) => setPort(e.target.value)} inputMode="numeric" disabled={socket !== "" && !http} />
                {!http ? (
                  <TextField
                    label="Socket (optional)"
                    value={socket}
                    onChange={(e) => setSocket(e.target.value)}
                    placeholder={SOCKET_PLACEHOLDER[engine] ?? "/run/mysqld/mysqld.sock"}
                    hint="Used instead of host and port when set."
                  />
                ) : null}
                {!isMemcached ? (
                  <>
                    {!noDatabase ? (
                      <TextField
                        label={keyValue ? "Database number" : (DATABASE_LABEL[engine] ?? "Database")}
                        value={database}
                        onChange={(e) => setDatabase(e.target.value)}
                        autoComplete="off"
                        placeholder={keyValue ? "0" : undefined}
                        inputMode={keyValue ? "numeric" : undefined}
                        hint={engine === "influxdb" ? "Empty means the login's first organisation." : undefined}
                      />
                    ) : null}
                    <TextField
                      label="User"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      autoComplete="off"
                      hint={keyValue ? "Leave empty for a password-only server (requirepass)." : TOKEN_HINT[engine]}
                    />
                    <TextField
                      label="Password"
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="new-password"
                      hint={connection?.hasPassword ? "Leave empty to keep the saved one." : undefined}
                    />
                    {engine === "mongodb" ? (
                      <TextField
                        label="Auth database (optional)"
                        value={authSource}
                        onChange={(e) => setAuthSource(e.target.value)}
                        autoComplete="off"
                        placeholder="admin"
                        hint="Where the user was created. Empty means the database above, or admin."
                      />
                    ) : null}
                  </>
                ) : null}
              </div>
            )}
            <TunnelFields
              enabled={useTunnel}
              onEnabled={setUseTunnel}
              host={sshHost}
              port={sshPort}
              onJump={changeJump}
              user={sshUser}
              onUser={setSshUser}
              privateKey={sshKey}
              onPrivateKey={setSshKey}
              passphrase={sshPassphrase}
              onPassphrase={setSshPassphrase}
              saved={connection?.ssh ?? null}
              confirmed={sshHostKey}
              seen={test.data?.sshHostKey ?? ""}
              onConfirm={setSshHostKey}
              socketSet={socket !== "" && way === "fields"}
            />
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
        {test.data?.code === API_ERROR_CODES.driverPackRequired && packForEngine(engine) ? (
          <DriverPackPrompt pack={packForEngine(engine) ?? "sqlserver"} compact />
        ) : null}
        {formError ? <InlineError>{formError}</InlineError> : null}
        {save.isError ? <InlineError>{save.error.message}</InlineError> : null}
      </form>
    </Dialog>
  );
}

interface TunnelFieldsProps {
  enabled: boolean;
  onEnabled: (on: boolean) => void;
  host: string;
  port: string;
  onJump: (host: string, port: string) => void;
  user: string;
  onUser: (user: string) => void;
  privateKey: string;
  onPrivateKey: (key: string) => void;
  passphrase: string;
  onPassphrase: (passphrase: string) => void;
  saved: Connection["ssh"];
  /** The fingerprint that will be pinned ('' until confirmed). */
  confirmed: string;
  /** The fingerprint the last Test saw. */
  seen: string;
  onConfirm: (fingerprint: string) => void;
  socketSet: boolean;
}

/** Through a jump host: SSH with a key, its host key pinned after the admin checks it. */
function TunnelFields(props: TunnelFieldsProps) {
  const { enabled, saved, confirmed, seen } = props;
  return (
    <div className="flex flex-col gap-3 rounded-md border border-border p-3">
      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={enabled} onChange={(e) => props.onEnabled(e.target.checked)} />
        Connect through a jump host (SSH tunnel)
      </label>
      {!enabled && saved ? <p className="text-xs text-muted-foreground">Saving turns the tunnel off and forgets its key.</p> : null}
      {enabled ? (
        <>
          <TunnelGuide />
          {props.socketSet ? (
            <InlineError>A socket is on this server. Through a jump host, give the database host and port as the jump host reaches them.</InlineError>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-3">
            <TextField
              label="Jump host"
              value={props.host}
              onChange={(e) => props.onJump(e.target.value, props.port)}
              placeholder="bastion.example.com"
              autoComplete="off"
              spellCheck={false}
            />
            <TextField label="SSH port" value={props.port} onChange={(e) => props.onJump(props.host, e.target.value)} inputMode="numeric" />
            <TextField label="SSH user" value={props.user} onChange={(e) => props.onUser(e.target.value)} placeholder="panel-tunnel" autoComplete="off" />
          </div>
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="font-medium">Private key</span>
            <textarea
              value={props.privateKey}
              onChange={(e) => props.onPrivateKey(e.target.value)}
              rows={4}
              spellCheck={false}
              autoComplete="off"
              placeholder={saved?.hasKey ? "A key is saved. Paste a new one to replace it." : "-----BEGIN OPENSSH PRIVATE KEY-----"}
              className="rounded-md border border-input bg-surface px-3 py-2 font-mono text-xs"
            />
            <span className="text-xs text-muted-foreground">
              Stored encrypted and never shown again. Test needs it pasted, even when editing.
            </span>
          </label>
          <TextField
            label="Key passphrase (optional)"
            type="password"
            value={props.passphrase}
            onChange={(e) => props.onPassphrase(e.target.value)}
            autoComplete="new-password"
            hint={saved?.hasPassphrase ? "Leave empty to keep the saved one." : "Only if the key has one."}
          />
          <Fingerprint confirmed={confirmed} seen={seen} onConfirm={props.onConfirm} />
        </>
      ) : null}
    </div>
  );
}

function Fingerprint({ confirmed, seen, onConfirm }: { confirmed: string; seen: string; onConfirm: (fingerprint: string) => void }) {
  if (seen && seen !== confirmed) {
    return (
      <div className="flex flex-col gap-2 rounded-md bg-amber-soft px-3 py-2 text-sm">
        <span>
          {confirmed ? "The jump host now shows a different key:" : "The jump host's key fingerprint:"}{" "}
          <code className="font-mono text-xs break-all">{seen}</code>
        </span>
        <span className="text-xs">Compare it on the jump host with ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub before you accept it.</span>
        <label className="flex items-center gap-2 text-xs font-medium">
          <input type="checkbox" checked={false} onChange={(e) => e.target.checked && onConfirm(seen)} />
          It matches: pin this key
        </label>
      </div>
    );
  }
  if (confirmed) {
    return (
      <p className="text-xs text-muted-foreground">
        Pinned key: <code className="font-mono break-all">{confirmed}</code>
      </p>
    );
  }
  return <p className="text-xs text-muted-foreground">Press Test to see the jump host&apos;s key fingerprint, then confirm it before saving.</p>;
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
