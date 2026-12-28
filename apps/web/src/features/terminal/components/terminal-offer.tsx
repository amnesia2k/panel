import { Link } from "@tanstack/react-router";
import { SquareTerminal } from "lucide-react";
import { linkButton } from "@/components/ui/link-styles";
import { useTerminals } from "../terminal-hooks";

/**
 * The end of server setup: offers the browser terminal, which is off on
 * install. Hidden once it's on.
 */
export function TerminalOffer() {
  const overview = useTerminals();
  if (!overview.data || overview.data.status.enabled) return null;
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5 text-sm sm:flex-row sm:items-center">
      <SquareTerminal aria-hidden className="h-6 w-6 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="font-medium">A terminal in the browser</p>
        <p className="text-muted-foreground">
          Your own shell on this server from any browser, the same as SSH, for when the SSH port is closed or a key is lost. It's off until you
          turn it on, and opening one always asks for your password.
        </p>
      </div>
      <Link to="/settings" search={{ tab: "access" }} className={`${linkButton} shrink-0`}>
        Turn it on in Settings › Access
      </Link>
    </div>
  );
}
