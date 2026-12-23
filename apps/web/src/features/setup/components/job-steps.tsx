import { Check, CircleDashed, Loader2, RotateCcw, X } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import type { JobStep, JobStepState } from "../setup-contracts";
import { STEP_STATE_LABELS } from "../setup-labels";

const STEP_ICON: Record<JobStepState, ReactNode> = {
  pending: <CircleDashed aria-hidden className="h-4 w-4 text-muted-foreground" />,
  running: <Loader2 aria-hidden className="h-4 w-4 animate-spin text-amber-strong motion-reduce:animate-none" />,
  done: <Check aria-hidden className="h-4 w-4 text-signal-strong" />,
  failed: <X aria-hidden className="h-4 w-4 text-danger" />,
  undone: <RotateCcw aria-hidden className="h-4 w-4 text-muted-foreground" />,
  "undo-failed": <X aria-hidden className="h-4 w-4 text-danger" />,
};

/** The job's steps as a checklist; the state is written out, the icon only backs it up. */
export function JobSteps({ steps }: { steps: JobStep[] }) {
  return (
    <ol className="flex flex-col gap-3">
      {steps.map((step, index) => (
        <li key={index} className="flex gap-3">
          <span className="mt-0.5">{STEP_ICON[step.state]}</span>
          <div className="min-w-0 flex-1">
            <p className={cn("text-sm", step.state === "pending" && "text-muted-foreground")}>
              {step.summary}
              <span className="ml-2 text-xs text-muted-foreground">{STEP_STATE_LABELS[step.state]}</span>
            </p>
            {step.error ? <p className="mt-1 break-words font-mono text-xs text-danger">{step.error}</p> : null}
            {step.hint ? <p className="mt-1 text-sm">{step.hint}</p> : null}
            {step.undo && (step.state === "undone" || step.state === "undo-failed") ? (
              <p className="mt-1 text-xs text-muted-foreground">Undo: {step.undo}</p>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
