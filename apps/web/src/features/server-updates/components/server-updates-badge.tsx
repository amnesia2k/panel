import { Link } from "@tanstack/react-router";
import { PackageOpen } from "lucide-react";
import { useSession } from "@/features/auth/auth-hooks";
import { useServerUpdates } from "../server-updates-hooks";

/** In the top bar while package updates wait, linking to Settings › Server updates. */
export function ServerUpdatesBadge() {
  const session = useSession();
  // Root's setup session can only create the admin account; the helper refuses it this read.
  const signedIn = session.data !== undefined && !session.data.setupOnly;
  const updates = useServerUpdates(signedIn);
  const count = updates.data?.packages.length ?? 0;
  if (!signedIn || count === 0) return null;
  const security = updates.data?.security.length ?? 0;
  return (
    <Link
      to="/settings"
      search={{ tab: "server-updates" }}
      className="inline-flex items-center gap-1.5 rounded-full bg-amber-soft px-2.5 py-1 text-xs font-medium text-amber-strong hover:opacity-90"
      title={security > 0 ? `${count} package updates waiting, ${security} with security fixes` : `${count} package updates waiting`}
    >
      <PackageOpen aria-hidden className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">Server updates available ({count})</span>
      <span className="sm:hidden" aria-label={`Server updates available (${count})`}>
        {count}
      </span>
    </Link>
  );
}
