import { Check, ChevronDown, CircleHelp, Copy } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { Platform } from "./platform";

/** How long a copy button shows its tick. */
const COPIED_MS = 1500;

interface HelpGuideProps {
  title: string;
  children: ReactNode;
}

/**
 * A folded "Need help?" section. Closed by default: people who know the
 * task only need the form, and the guide is there for everyone else.
 */
export function HelpGuide({ title, children }: HelpGuideProps) {
  return (
    <details className="group rounded-md border border-border bg-surface/50 text-sm">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 font-medium [&::-webkit-details-marker]:hidden">
        <CircleHelp aria-hidden className="h-4 w-4 shrink-0 text-signal-strong" />
        <span className="flex-1">{title}</span>
        <ChevronDown aria-hidden className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="flex flex-col gap-4 border-t border-border px-3 py-3 leading-relaxed">{children}</div>
    </details>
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
