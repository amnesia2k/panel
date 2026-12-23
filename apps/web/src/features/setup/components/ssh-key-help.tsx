import { Check, ChevronDown, Copy } from "lucide-react";
import { useState } from "react";

type Platform = "windows" | "unix";

interface SshKeyHelpProps {
  /** The username typed above, for the test command. */
  username?: string;
}

/** How long the copy button shows its tick. */
const COPIED_MS = 1500;

const STEPS: Record<Platform, { check: string; create: string; copy: string; copyNote: string }> = {
  windows: {
    check: "Get-Content $env:USERPROFILE\\.ssh\\id_ed25519.pub",
    create: 'ssh-keygen -t ed25519 -C "my-laptop"',
    copy: "Get-Content $env:USERPROFILE\\.ssh\\id_ed25519.pub | Set-Clipboard",
    copyNote: "The key is now on your clipboard.",
  },
  unix: {
    check: "cat ~/.ssh/id_ed25519.pub",
    create: 'ssh-keygen -t ed25519 -C "my-laptop"',
    copy: "pbcopy < ~/.ssh/id_ed25519.pub",
    copyNote: "That is for macOS. On Linux, run the command from step 1 and select the line it prints.",
  },
};

/**
 * A step-by-step guide for people who have never made an SSH key. Folded
 * by default: people who have a key only need the field.
 */
export function SshKeyHelp({ username }: SshKeyHelpProps) {
  const [platform, setPlatform] = useState<Platform>("windows");
  const steps = STEPS[platform];
  const host = window.location.hostname;
  const login = `ssh ${username?.trim() || "your-username"}@${host}`;

  return (
    <details className="group rounded-md border border-border bg-surface/50 text-sm">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 font-medium [&::-webkit-details-marker]:hidden">
        Need help? How to get an SSH key
        <ChevronDown aria-hidden className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="flex flex-col gap-4 border-t border-border px-3 py-3">
        <p className="text-muted-foreground">
          An SSH key lets your computer log in to this server from a terminal without typing a password. It comes in
          two files: a private one that never leaves your computer, and a public one (ending in <code>.pub</code>) that
          you paste here. Each computer you log in from needs its own key.
        </p>

        <div role="tablist" aria-label="Your computer" className="flex gap-1">
          {(
            [
              ["windows", "Windows"],
              ["unix", "macOS / Linux"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={platform === key}
              onClick={() => setPlatform(key)}
              className="rounded-md border border-border px-3 py-1 text-xs aria-selected:border-signal-strong aria-selected:text-signal-strong"
            >
              {label}
            </button>
          ))}
        </div>

        <ol className="flex list-decimal flex-col gap-4 pl-5">
          <li className="flex flex-col gap-1.5">
            <span>
              Open {platform === "windows" ? "PowerShell (Start menu → type “PowerShell”)" : "Terminal"} and check
              whether you already have a key:
            </span>
            <Command text={steps.check} />
            <span className="text-xs text-muted-foreground">
              If it prints one line starting with <code>ssh-ed25519</code>, you have one: skip to step 3.
            </span>
          </li>
          <li className="flex flex-col gap-1.5">
            <span>If it says the file doesn't exist, make a key:</span>
            <Command text={steps.create} />
            <span className="text-xs text-muted-foreground">
              Press Enter to keep the suggested file. A passphrase is recommended: it protects the key if your computer
              is stolen, and you type it instead of the server's password.
              {platform === "windows" ? " The ssh tools come with Windows 10 and 11." : null}
            </span>
          </li>
          <li className="flex flex-col gap-1.5">
            <span>Copy the public key:</span>
            <Command text={steps.copy} />
            <span className="text-xs text-muted-foreground">{steps.copyNote}</span>
          </li>
          <li className="flex flex-col gap-1.5">
            <span>
              Paste it into the box above. It is one line, like <code>ssh-ed25519 AAAA… my-laptop</code>.
            </span>
            <span className="text-xs text-danger">
              Never paste or share the file without <code>.pub</code> (id_ed25519): that is your private key.
            </span>
          </li>
          <li className="flex flex-col gap-1.5">
            <span>Preview and apply. Then, from the same computer, log in to check it works:</span>
            <Command text={login} />
            <span className="text-xs text-muted-foreground">
              The first time, ssh asks you to confirm the server's fingerprint: type <code>yes</code>. It should log you
              in without asking for the account's password (only your key's passphrase, if you set one).
            </span>
          </li>
        </ol>

        <p className="text-xs text-muted-foreground">
          Once that login works, the SSH hardening recipe can turn password logins off, which stops password-guessing
          attacks. The panel won't let you do that until it has seen a key login, so you can't lock yourself out.
        </p>
      </div>
    </details>
  );
}

function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), COPIED_MS);
    } catch {
      // Clipboard blocked (plain http or a browser setting): the text is still selectable.
    }
  };
  return (
    <div className="flex items-start gap-2 rounded-md border border-border bg-background px-3 py-2">
      <code className="flex-1 font-mono text-xs break-all select-all">{text}</code>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={copied ? "Copied" : "Copy command"}
        className="text-muted-foreground hover:text-foreground"
      >
        {copied ? <Check aria-hidden className="h-4 w-4" /> : <Copy aria-hidden className="h-4 w-4" />}
      </button>
    </div>
  );
}
