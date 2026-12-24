import { Check, CircleHelp, Copy } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import type { Platform } from "./platform";

/** How long a copy button shows its tick. */
const COPIED_MS = 1500;

interface HelpGuideProps {
  /** The topic, as the button and the dialog's heading show it. */
  title: string;
  children: ReactNode;
}

/** "Need help? Using docker" reads as a topic once it sits on a help button. */
const HELP_PREFIX = /^(need help\?|can't log in\?)\s*/i;

function topic(title: string): string {
  const rest = title.replace(HELP_PREFIX, "");
  if (rest === "") return title;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/**
 * A guide behind a small help button. It opens in a dialog, so reading it
 * doesn't push the form down the page, and people who know the task only
 * see one line.
 */
export function HelpGuide({ title, children }: HelpGuideProps) {
  const [open, setOpen] = useState(false);
  const heading = topic(title);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-sm text-signal-strong hover:bg-signal-soft"
      >
        <CircleHelp aria-hidden className="h-4 w-4 shrink-0" />
        <span className="truncate">{heading}</span>
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={heading} size="lg">
        <div className="flex flex-col gap-4 text-sm leading-relaxed">{children}</div>
      </Dialog>
    </>
  );
}

/** A heading inside a guide. */
export function GuideHeading({ children }: { children: ReactNode }) {
  return <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{children}</h3>;
}

/** Numbered steps. */
export function Steps({ children }: { children: ReactNode }) {
  return <ol className="flex list-decimal flex-col gap-4 pl-5 marker:text-muted-foreground">{children}</ol>;
}

/** One step: what to do, then any commands and notes. */
export function Step({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex flex-col gap-1.5">
      <span>{title}</span>
      {children}
    </li>
  );
}

/** Quieter text: what you'll see, side notes. */
export function Note({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

/** Something that can break the server or leak a secret. */
export function Warning({ children }: { children: ReactNode }) {
  return <p className="rounded-md bg-amber-soft px-3 py-2 text-xs">{children}</p>;
}

/** What a command prints, so people can tell success from failure. */
export function Output({ children }: { children: string }) {
  return <pre className="overflow-x-auto rounded-md bg-background px-3 py-2 font-mono text-xs whitespace-pre-wrap text-muted-foreground">{children}</pre>;
}

/** A command to type, with a copy button. */
export function Command({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), COPIED_MS);
    } catch {
      // Clipboard blocked by the browser: the text is still selectable.
    }
  };
  return (
    <div className="flex flex-col gap-1">
      {label ? <span className="text-xs text-muted-foreground">{label}</span> : null}
      <div className="flex items-start gap-2 rounded-md border border-border bg-background px-3 py-2">
        <code className="flex-1 font-mono text-xs break-all whitespace-pre-wrap select-all">{text}</code>
        <button
          type="button"
          onClick={() => void copy()}
          aria-label={copied ? "Copied" : "Copy command"}
          className="text-muted-foreground hover:text-foreground"
        >
          {copied ? <Check aria-hidden className="h-4 w-4" /> : <Copy aria-hidden className="h-4 w-4" />}
        </button>
      </div>
    </div>
  );
}

/** Windows vs macOS/Linux, for guides that run commands on your own computer. */
export function PlatformTabs({ children }: { children: (platform: Platform) => ReactNode }) {
  const [platform, setPlatform] = useState<Platform>("windows");
  const tabs: readonly (readonly [Platform, string])[] = [
    ["windows", "Windows"],
    ["unix", "macOS / Linux"],
  ];
  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" aria-label="Your computer" className="flex gap-1">
        {tabs.map(([key, label]) => (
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
      {children(platform)}
    </div>
  );
}
