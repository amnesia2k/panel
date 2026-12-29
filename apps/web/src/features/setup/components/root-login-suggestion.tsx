import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { dismissSuggestion, readSuggestionDismissed, shouldSuggestRootOff } from "@/features/settings/root-login";
import { useRootLogin } from "@/features/settings/security-hooks";

interface RootLoginSuggestionProps {
  isAdmin: boolean;
  /** The admin-user step is done. */
  adminUserDone: boolean;
}

/**
 * After the wizard makes an admin account, suggest logging in as it and
 * turning root login to the panel off. Only a suggestion: the panel never
 * turns it off by itself.
 */
export function RootLoginSuggestion({ isAdmin, adminUserDone }: RootLoginSuggestionProps) {
  const [dismissed, setDismissed] = useState(readSuggestionDismissed);
  const rootLogin = useRootLogin(isAdmin && adminUserDone && !dismissed);
  if (!shouldSuggestRootOff({ isAdmin, allowRoot: rootLogin.data?.allowRoot, adminUserDone, dismissed })) return null;
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-amber-soft p-5 text-sm sm:flex-row sm:items-center">
      <p className="min-w-0 flex-1">
        Your admin account is set up. Consider logging in to the panel as it, and turning root login to the panel off: then a guessed
        root password can't open it. SSH isn't affected.
      </p>
      <div className="flex shrink-0 gap-2">
        <Link
          to="/settings"
          search={{ tab: "access" }}
          className="inline-flex h-9 items-center rounded-md bg-signal-strong px-3 font-medium text-on-signal hover:opacity-90"
        >
          Review in Settings › Access
        </Link>
        <Button
          variant="ghost"
          onClick={() => {
            dismissSuggestion();
            setDismissed(true);
          }}
        >
          Not now
        </Button>
      </div>
    </div>
  );
}
