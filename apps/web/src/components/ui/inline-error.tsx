import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/** What went wrong, next to the action that failed, announced to screen readers. */
export function InlineError({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p role="alert" className={cn("rounded-md bg-danger-soft px-3 py-2 text-sm text-danger", className)}>
      {children}
    </p>
  );
}
