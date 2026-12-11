import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { ROLE_LABEL, ROLE_TONE } from "../auth-labels";
import { useLogout, useSession } from "../auth-hooks";

interface UserMenuProps {
  onLoggedOut: () => void;
}

/** Who is signed in, their role, and the logout button. */
export function UserMenu({ onLoggedOut }: UserMenuProps) {
  const session = useSession();
  const logoutMutation = useLogout();
  if (!session.data) return null;
  const { user, role } = session.data;
  return (
    <div className="flex items-center gap-3">
      <span className="hidden text-sm sm:inline">
        <span className="sr-only">Signed in as </span>
        <span className="font-mono">{user}</span>
      </span>
      <StatusBadge tone={ROLE_TONE[role]}>{ROLE_LABEL[role]}</StatusBadge>
      <Button
        variant="ghost"
        size="sm"
        isPending={logoutMutation.isPending}
        pendingLabel="Logging out…"
        onClick={() => logoutMutation.mutate(undefined, { onSettled: onLoggedOut })}
      >
        <LogOut aria-hidden className="h-4 w-4" />
        Log out
      </Button>
    </div>
  );
}
