import { Link } from "@tanstack/react-router";
import { Note } from "@/components/help/help-guide";
import { linkButton } from "@/components/ui/link-styles";
import { StatusBadge } from "@/components/ui/status-badge";
import type { SshAccess, SshPasswordChoice } from "../ssh-access-contracts";
import { PasswordLoginGuide } from "./ssh-access-guides";

const CHOICE_LABELS: Record<SshPasswordChoice, string> = {
  default: "Server default",
  allowed: "Allowed",
  "not-allowed": "Not allowed",
};

/** Password login per account, as sshd decides it, next to the server's own setting. */
export function PasswordLoginPanel({ access, isAdmin }: { access: SshAccess; isAdmin: boolean }) {
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>
        Server default: password login is <strong>{access.serverDefault ? "on" : "off"}</strong>
        {" "}(Secure SSH turns it off for the whole server). An account set to Allowed or Not allowed keeps that whatever the server
        default is.
      </p>
      {access.dependsOnAddress ? (
        <Note>Some SSH settings here depend on where you connect from (Match Address or Match Host), so the answer can differ by address.</Note>
      ) : null}
      <ul className="flex flex-col divide-y divide-border">
        {access.accounts.map((account) => (
          <li key={account.user} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium">
                {account.user} {account.admin ? <span className="text-xs text-muted-foreground">admin</span> : null}
              </span>
              <span className="text-xs text-muted-foreground">
                {CHOICE_LABELS[account.choice]} · {account.keys} key{account.keys === 1 ? "" : "s"}
                {account.passwordUsable ? "" : " · no usable password"}
              </span>
              {account.otherRule ? (
                <span className="text-xs">Another setting wins: {account.otherRule}. Change it in that file; the panel leaves it alone.</span>
              ) : null}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <StatusBadge tone={account.passwordLogin ? "attention" : "healthy"}>
                {account.passwordLogin ? "Password login on" : "Keys only"}
              </StatusBadge>
              {isAdmin && !account.otherRule ? (
                <Link to="/setup/ssh-access/$recipeId" params={{ recipeId: "ssh-password-login" }} search={{ user: account.user }} className={linkButton}>
                  Change
                </Link>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      <PasswordLoginGuide />
    </div>
  );
}
