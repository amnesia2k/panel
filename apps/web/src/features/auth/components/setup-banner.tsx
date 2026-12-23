import { Link } from "@tanstack/react-router";
import { UserPlus } from "lucide-react";
import { ADMIN_USER_RECIPE } from "@/features/setup/setup-labels";
import { useSession } from "../auth-hooks";

/**
 * Shown to root during setup mode: the session can only create the admin
 * account, so say so and point at the one thing it can do.
 */
export function SetupBanner() {
  const session = useSession();
  if (!session.data?.setupOnly) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 border-b border-border bg-amber-soft px-4 py-2.5 text-sm md:px-6">
      <UserPlus aria-hidden className="h-4 w-4 shrink-0" />
      <p className="min-w-0 flex-1">
        You're logged in as root to set this server up. Create your own admin account first; once it exists, root is logged
        out and you log in as that account.
      </p>
      <Link
        to="/setup/recipes/$recipeId"
        params={{ recipeId: ADMIN_USER_RECIPE }}
        className="inline-flex h-8 items-center rounded-md bg-signal-strong px-3 font-medium text-on-signal hover:opacity-90"
      >
        Create admin account
      </Link>
    </div>
  );
}
