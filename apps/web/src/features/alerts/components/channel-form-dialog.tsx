import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { InlineError } from "@/components/ui/inline-error";
import { SelectField } from "@/components/ui/select";
import { TextField } from "@/components/ui/text-field";
import { CHANNEL_KINDS, type AlertChannel, type ChannelInput, type ChannelKind, type EmailSettings, type SmtpSecurity } from "../alerts-contracts";
import { CHANNEL_LABELS, looksLikeEmail, numberError, splitRecipients } from "../alerts-format";
import { useSaveChannel } from "../alerts-hooks";

const KIND_OPTIONS = CHANNEL_KINDS.map((kind) => ({ value: kind, label: CHANNEL_LABELS[kind] }));
const SECURITY_OPTIONS = [
  { value: "starttls", label: "STARTTLS (usually port 587)" },
  { value: "tls", label: "TLS (usually port 465)" },
  { value: "none", label: "None (a relay on your own network)" },
];
const DEFAULT_PORT: Record<SmtpSecurity, string> = { starttls: "587", tls: "465", none: "25" };
const MAX_RECIPIENTS = 5;
const MAX_PORT = 65535;
const CHAT_ID_PATTERN = /^(?:-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/;
const BOT_TOKEN_PATTERN = /^\d{5,15}:[A-Za-z0-9_-]{30,}$/;

interface ChannelFormDialogProps {
  channel?: AlertChannel;
  onClose: () => void;
}

/**
 * Add or change where alerts go. A stored password, token or URL is never
 * shown again; leaving the field empty keeps it.
 */
export function ChannelFormDialog({ channel, onClose }: ChannelFormDialogProps) {
  const save = useSaveChannel();
  const email = channel?.kind === "email" ? (channel.settings as EmailSettings) : undefined;
  const [kind, setKind] = useState<ChannelKind>(channel?.kind ?? "email");
  const [name, setName] = useState(channel?.name ?? "");
  const [enabled, setEnabled] = useState(channel?.enabled ?? true);
  const [host, setHost] = useState(email?.host ?? "");
  const [security, setSecurity] = useState<SmtpSecurity>(email?.security ?? "starttls");
  const [port, setPort] = useState(email?.port.toString() ?? DEFAULT_PORT.starttls);
  const [username, setUsername] = useState(email?.username ?? "");
  const [from, setFrom] = useState(email?.from ?? "");
  const [to, setTo] = useState(email?.to.join(", ") ?? "");
  const [chatId, setChatId] = useState(channel?.kind === "telegram" ? (channel.settings as { chatId: string }).chatId : "");
  const [secret, setSecret] = useState("");
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string>();

  const keepsSecret = channel?.secretSet === true;
  const recipients = splitRecipients(to);
  const errors: Record<string, string | undefined> = {
    name: name.trim() === "" ? "Give it a name." : undefined,
  };
  if (kind === "email") {
    errors.host = host.trim() === "" ? "The SMTP server, like smtp.example.com." : undefined;
    errors.port = numberError(port, 1, MAX_PORT);
    errors.from = looksLikeEmail(from.trim()) ? undefined : "An address, like panel@example.com.";
    errors.to =
      recipients.length === 0 || !recipients.every(looksLikeEmail)
        ? "One or more addresses, separated by commas."
        : recipients.length > MAX_RECIPIENTS
          ? `Up to ${MAX_RECIPIENTS} addresses.`
          : undefined;
    errors.secret = username.trim() !== "" && secret === "" && !keepsSecret ? "The password for that username." : undefined;
  }
  if (kind === "telegram") {
    errors.chatId = CHAT_ID_PATTERN.test(chatId.trim()) ? undefined : "A number (groups start with -) or @channelname.";
    errors.secret = secret === "" ? (keepsSecret ? undefined : "The bot's token, from @BotFather.") : BOT_TOKEN_PATTERN.test(secret.trim()) ? undefined : "It looks like 123456789:AAH…";
  }
  if (kind === "webhook") {
    errors.secret = secret === "" ? (keepsSecret ? undefined : "The webhook's full address.") : /^https?:\/\/\S+$/.test(secret.trim()) ? undefined : "Starts with https://";
  }
  const invalid = Object.values(errors).some(Boolean);
  const shown = (field: string) => (touched ? errors[field] : undefined);

  const pickSecurity = (value: string) => {
    const next = value as SmtpSecurity;
    // Move the port along with the choice unless it was typed by hand.
    if (port === DEFAULT_PORT[security]) setPort(DEFAULT_PORT[next]);
    setSecurity(next);
  };

  const input = (): ChannelInput => {
    const base = { kind, name: name.trim(), enabled, ...(secret.trim() ? { secret: secret.trim() } : {}) };
    if (kind === "email")
      return { ...base, host: host.trim(), port: Number(port), security, username: username.trim(), from: from.trim(), to: recipients };
    if (kind === "telegram") return { ...base, chatId: chatId.trim() };
    return base;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (invalid) return;
    setError(undefined);
    try {
      await save.mutateAsync({ channel: input(), id: channel?.id });
      onClose();
    } catch (failure: unknown) {
      setError(failure instanceof Error ? failure.message : "Saving failed.");
    }
  };

  const secretHint = keepsSecret ? "Stored. Leave empty to keep it." : undefined;

  return (
    <Dialog
      open
      onClose={onClose}
      title={channel ? "Change channel" : "Add a channel"}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="alert-channel-form" isPending={save.isPending} pendingLabel="Saving…">
            Save channel
          </Button>
        </>
      }
    >
      <form id="alert-channel-form" onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        <SelectField label="Send by" value={kind} options={KIND_OPTIONS} onChange={(v) => setKind(v as ChannelKind)} disabled={channel !== undefined} />
        <TextField label="Name" value={name} maxLength={80} placeholder={kind === "email" ? "My inbox" : kind === "telegram" ? "My phone" : "Team chat"} onChange={(event) => setName(event.target.value)} error={shown("name")} />
        {kind === "email" ? (
          <>
            <TextField label="SMTP server" className="font-mono" value={host} placeholder="smtp.example.com" onChange={(event) => setHost(event.target.value.trim())} error={shown("host")} />
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField label="Security" value={security} options={SECURITY_OPTIONS} onChange={pickSecurity} />
              <TextField label="Port" inputMode="numeric" value={port} onChange={(event) => setPort(event.target.value.trim())} error={shown("port")} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField label="Username (optional)" autoComplete="off" value={username} onChange={(event) => setUsername(event.target.value)} />
              <TextField label="Password" type="password" autoComplete="new-password" value={secret} onChange={(event) => setSecret(event.target.value)} hint={secretHint} error={shown("secret")} />
            </div>
            <TextField label="From" value={from} placeholder="panel@example.com" onChange={(event) => setFrom(event.target.value)} error={shown("from")} />
            <TextField label="To" value={to} placeholder="you@example.com, team@example.com" onChange={(event) => setTo(event.target.value)} error={shown("to")} hint="Up to 5 addresses." />
          </>
        ) : null}
        {kind === "telegram" ? (
          <>
            <TextField label="Bot token" type="password" autoComplete="off" className="font-mono" value={secret} onChange={(event) => setSecret(event.target.value)} hint={secretHint ?? "From @BotFather in Telegram."} error={shown("secret")} />
            <TextField label="Chat id" className="font-mono" value={chatId} placeholder="123456789" onChange={(event) => setChatId(event.target.value)} error={shown("chatId")} hint="Your own id, a group's (starts with -) or @channelname. The guide shows how to find it." />
          </>
        ) : null}
        {kind === "webhook" ? (
          <TextField
            label="Webhook URL"
            type="password"
            autoComplete="off"
            className="font-mono"
            value={secret}
            placeholder="https://hooks.slack.com/services/…"
            onChange={(event) => setSecret(event.target.value)}
            hint={secretHint ?? "Kept like a password: a webhook's address is all it takes to post to it."}
            error={shown("secret")}
          />
        ) : null}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="h-4 w-4 accent-signal-strong" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
          On
        </label>
        {error ? <InlineError>{error}</InlineError> : null}
      </form>
    </Dialog>
  );
}
