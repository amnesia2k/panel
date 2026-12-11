import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import type { StatusTone } from "./status-tones";

const TONE_CLASS: Record<StatusTone, string> = {
  neutral: "bg-muted text-muted-foreground",
  healthy: "bg-signal-soft text-signal-strong",
  attention: "bg-amber-soft text-amber-strong",
  danger: "bg-danger-soft text-danger",
};

const DOT_CLASS: Record<StatusTone, string> = {
  neutral: "bg-muted-foreground",
  healthy: "bg-signal",
  attention: "bg-amber",
  danger: "bg-danger",
};

interface StatusBadgeProps {
  tone: StatusTone;
  children: ReactNode;
  className?: string;
}

/** A status pill. The label always carries the meaning; colour only backs it up. */
export function StatusBadge({ tone, children, className }: StatusBadgeProps) {
  return (
    <span
      className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium", TONE_CLASS[tone], className)}
    >
      <span aria-hidden className={cn("h-1.5 w-1.5 rounded-full", DOT_CLASS[tone])} />
      {children}
    </span>
  );
}
