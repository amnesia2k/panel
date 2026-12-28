import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/features/files/format";
import { explorerApi } from "../explorer-api";
import { useJob } from "../explorer-hooks";

const LABELS: Record<string, string> = {
  sizes: "Counting folder sizes",
  copy: "Copying",
  move: "Moving",
  remove: "Deleting",
  chmod: "Changing permissions",
  chown: "Changing owner",
  upload: "Putting the upload in place",
  compress: "Compressing",
  extract: "Unpacking",
  download: "Packing the download",
};

/** One running or finished file job, with its progress and a Stop button. */
export function JobRow({ id, onDismiss }: { id: string; onDismiss: () => void }) {
  const job = useJob(id).data;
  if (!job) return null;
  const running = job.state === "running";
  const progress = job.total > 0 ? ` ${job.done} of ${job.total}` : job.done > 0 ? ` ${job.done}` : "";
  return (
    <li className="flex flex-wrap items-center gap-2 text-sm">
      {running ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null}
      {job.state === "succeeded" ? <CheckCircle2 aria-hidden className="h-4 w-4 text-signal-strong" /> : null}
      {job.state === "failed" || job.state === "cancelled" ? <XCircle aria-hidden className="h-4 w-4 text-danger" /> : null}
      <span className="min-w-0 flex-1 break-all">
        {LABELS[job.kind] ?? job.kind}
        {job.path ? ` ${job.path}` : ""}
        {running ? `…${progress}${job.bytes > 0 ? ` · ${formatBytes(job.bytes)}` : ""}` : ""}
        {!running ? `: ${job.error || job.message}` : ""}
      </span>
      {running ? (
        <Button size="sm" variant="ghost" onClick={() => void explorerApi.cancelJob(id)}>
          Stop
        </Button>
      ) : (
        <Button size="sm" variant="ghost" onClick={onDismiss}>
          Dismiss
        </Button>
      )}
    </li>
  );
}
