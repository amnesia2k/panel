import { Link } from "@tanstack/react-router";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { linkButton } from "@/components/ui/link-styles";
import { Note } from "@/components/help/help-guide";
import { keyTypeLabel } from "../ssh-key";
import { useSshKeys } from "../ssh-access-hooks";
import { LostKeyGuide } from "./ssh-access-guides";

interface KeysPanelProps {
  user: string;
  /** Removing needs an admin: recipes are applied by admins. */
  isAdmin: boolean;
  onPick: (fingerprint: string) => void;
}

/** The keys that can log in as one account. */
export function KeysPanel({ user, isAdmin, onPick }: KeysPanelProps) {
  const keys = useSshKeys(user);
  if (keys.isPending) return <LoadingState label="Reading authorized_keys…" />;
  if (keys.isError) return <ErrorState message={keys.error.message} />;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <Note>From {keys.data.path}. Options like command= or from= are shown as they are; the panel never edits them.</Note>
      {keys.data.keys.length === 0 ? <p>No key can log in as {user} yet.</p> : null}
      <ul className="flex flex-col divide-y divide-border">
        {keys.data.keys.map((key) => (
          <li key={key.fingerprint} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium">
                {key.comment || "(no label)"} <span className="text-muted-foreground">({keyTypeLabel(key.type)})</span>
              </span>
              <span className="font-mono text-xs break-all">{key.fingerprint}</span>
              {key.options ? <span className="font-mono text-xs break-all text-muted-foreground">{key.options}</span> : null}
              <span className="text-xs text-muted-foreground">
                {key.lastUsedAt
                  ? `Last login with it ${new Date(key.lastUsedAt).toLocaleString()}${key.lastUsedFrom ? ` from ${key.lastUsedFrom}` : ""}`
                  : "No login with it in the journal"}
              </span>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <StatusBadge tone={key.addedByPanel ? "healthy" : "neutral"}>{key.addedByPanel ? "Added by Panel" : "Added outside Panel"}</StatusBadge>
              <button type="button" className={linkButton} onClick={() => onPick(key.fingerprint)}>
                Check logins
              </button>
              {isAdmin ? (
                <Link to="/setup/ssh-access/$recipeId" params={{ recipeId: "ssh-key-remove" }} search={{ user, fingerprint: key.fingerprint }} className={linkButton}>
                  Remove
                </Link>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      <LostKeyGuide />
    </div>
  );
}
