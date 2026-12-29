import { ShieldX } from "lucide-react";
import type { Denied } from "../explorer-contracts";
import { formatPerm, toOctal } from "../perms";

/**
 * "Permission denied", with what the shell won't say: which folder stops
 * the account, who owns it and its mode, so the fix is clear.
 */
export function DeniedNote({ denied, canRoot }: { denied: Denied; canRoot: boolean }) {
  return (
    <div role="alert" className="flex flex-col gap-1 rounded-md border border-amber bg-amber-soft px-4 py-3 text-sm">
      <p className="flex items-center gap-2 font-medium">
        <ShieldX aria-hidden className="h-4 w-4 text-amber-strong" />
        Permission denied for {denied.as}
      </p>
      <p className="text-muted-foreground">
        <code className="font-mono">{denied.path}</code> belongs to <code className="font-mono">{denied.owner}</code>, group{" "}
        <code className="font-mono">{denied.group}</code>, mode <code className="font-mono">{formatPerm(denied.perm)}</code> ({toOctal(denied.perm)}
        ), so {denied.as} can&apos;t open it, just as over SSH.{" "}
        {canRoot ? "Switch on View as root to look inside, or ask its owner to share it." : "An admin can look inside with View as root."}
      </p>
    </div>
  );
}
