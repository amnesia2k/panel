import { cn } from "@/lib/cn";
import { useSystemInfo } from "@/features/monitoring/monitoring-hooks";
import type { FormValues } from "@/features/setup/recipe-form";
import { promptSegments, shortHost, type PromptTone } from "../terminal-prompt";

const TONES: Record<PromptTone, string> = {
  user: "text-signal-strong",
  path: "text-foreground font-semibold",
  branch: "text-amber-strong",
  plain: "text-foreground",
};

/** A live preview of the prompt the form would write, in a terminal-like box. */
export function PromptPreview({ values }: { values: FormValues }) {
  const host = shortHost(useSystemInfo().data?.hostname);
  const style = typeof values.prompt === "string" ? values.prompt : "keep";
  const user = typeof values.user === "string" && values.user !== "" ? values.user : "you";
  const lines = [
    promptSegments(style, { user, host, dir: "~" }),
    promptSegments(style, { user, host, dir: "~/app", branch: "main" }),
  ];
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium">Prompt preview</p>
      {lines[0] ? (
        <pre aria-label="How the prompt will look" className="overflow-x-auto rounded-md border border-border bg-background px-3 py-2 font-mono text-xs">
          {lines.map((segments, i) => (
            <div key={i}>
              {segments?.map((segment, j) => (
                <span key={j} className={cn(TONES[segment.tone])}>
                  {segment.text}
                </span>
              ))}
              <span className="text-muted-foreground">{i === 0 ? "ls" : "git status"}</span>
            </div>
          ))}
        </pre>
      ) : (
        <p className="text-sm text-muted-foreground">keep: the prompt stays as it is now.</p>
      )}
      <p className="text-xs text-muted-foreground">Colours follow your terminal&apos;s theme, so yours may differ.</p>
    </div>
  );
}
