import { Link } from "@tanstack/react-router";
import { SquareTerminal } from "lucide-react";
import { linkButton } from "@/components/ui/link-styles";

/**
 * "Open terminal here" for Files, an app's page and a site's folder. The
 * folder goes to the helper as the shell's start folder, never typed into
 * the shell. The terminal page explains when it is off or not allowed.
 */
export function OpenTerminalHere({ dir, label = "Open terminal here" }: { dir: string; label?: string }) {
  return (
    <Link to="/terminal" search={{ dir }} className={linkButton}>
      <SquareTerminal aria-hidden className="h-4 w-4" />
      {label}
    </Link>
  );
}
