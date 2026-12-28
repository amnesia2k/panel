import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { LoadingState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import type { DriverPackName } from "../databases-contracts";
import { installLabel } from "../driver-packs-format";
import { useDriverPacks, useInstallDriverPack } from "../databases-hooks";
import { DriverPackGuide } from "./databases-guides";

/**
 * Shown where an engine's driver isn't installed yet: admins install it
 * (downloaded once from the panel's own release and checked against its
 * signature); everyone else is told to ask one.
 */
export function DriverPackPrompt({ pack, compact = false }: { pack: DriverPackName; compact?: boolean }) {
  const session = useSession();
  const packs = useDriverPacks();
  const install = useInstallDriverPack();
  const isAdmin = session.data?.role === "admin";
  const info = packs.data?.packs.find((p) => p.name === pack);

  if (packs.isPending) return <LoadingState label="Checking the drivers…" />;
  if (!info || info.installed) return null;
  const label = installLabel(info);

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex max-w-prose flex-col gap-1">
          <p className="font-medium">The {info.label} driver isn&apos;t installed yet</p>
          <p className="text-muted-foreground">
            It isn&apos;t part of the panel itself, to keep the install small. It is downloaded once from this panel&apos;s own
            release ({packs.data?.version}) and checked against the release signature before it is used.
          </p>
        </div>
        {!compact ? <DriverPackGuide /> : null}
      </div>
      {!packs.data?.available ? (
        <p className="text-muted-foreground">This is a development build, which has no release to download drivers from.</p>
      ) : isAdmin ? (
        <div>
          <Button size="sm" isPending={install.isPending} pendingLabel="Downloading and checking…" onClick={() => install.mutate(pack)}>
            <Download aria-hidden className="h-3.5 w-3.5" />
            {label}
          </Button>
        </div>
      ) : (
        <p className="text-muted-foreground">Ask an admin to install it: they&apos;ll see an install button here.</p>
      )}
      {install.isError ? <InlineError>{install.error.message}</InlineError> : null}
    </div>
  );
}
