import { Link } from "@tanstack/react-router";
import { KeyRound, ShieldAlert } from "lucide-react";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { useSession } from "@/features/auth/auth-hooks";
import { useSshActivity } from "../monitoring-hooks";

const FAIL2BAN_TEXT = {
  running: "fail2ban is running",
  stopped: "fail2ban is installed but not running",
  missing: "fail2ban isn't installed",
} as const;

/** Recipes the widget points at (catalog ids). */
const SSH_HARDENING_RECIPE = "ssh-hardening";
const FAIL2BAN_RECIPE = "fail2ban";

/**
 * Who is knocking on SSH: failed logins over the last day, the addresses
 * trying most, and what fail2ban has banned. While passwords still work,
 * it points at switching to keys, the one change that makes guessing useless.
 */
export function SshActivity() {
  const session = useSession();
  const enabled = session.data !== undefined && !session.data.setupOnly;
  const activity = useSshActivity(enabled);
  if (!enabled) return null;

  const data = activity.data;
  return (
    <Panel aria-label="SSH logins">
      <PanelHeader title="SSH logins" icon={<ShieldAlert className="h-4 w-4" aria-hidden />} />
      <PanelBody className="flex flex-col gap-4 text-sm">
        {activity.isError ? <p className="text-muted-foreground">Couldn't read SSH activity: the helper didn't answer.</p> : null}
        {data ? (
          <>
            <div className="flex flex-wrap gap-x-8 gap-y-2">
              <p>
                <span className="block text-2xl font-semibold tabular-nums">{data.failedLogins.toLocaleString()}</span>
                <span className="text-muted-foreground">failed logins, last {data.windowHours} h</span>
              </p>
              <p>
                <span className="block text-2xl font-semibold tabular-nums">{data.bannedTotal.toLocaleString()}</span>
                <span className="text-muted-foreground">addresses banned now</span>
              </p>
            </div>

            {data.topSources.length > 0 ? (
              <div>
                <h3 className="mb-1 text-xs font-medium text-muted-foreground">Trying most</h3>
                <ul className="flex flex-col gap-0.5 font-mono text-xs">
                  {data.topSources.map((source) => (
                    <li key={source.address} className="flex justify-between gap-4">
                      <span className="truncate">{source.address}</span>
                      <span className="tabular-nums">
                        {source.count} {data.banned.includes(source.address) ? "· banned" : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <p className="text-muted-foreground">
              {FAIL2BAN_TEXT[data.fail2ban]}.{" "}
              {data.fail2ban !== "running" ? (
                <Link to="/setup/recipes/$recipeId" params={{ recipeId: FAIL2BAN_RECIPE }} className="underline">
                  Set it up
                </Link>
              ) : null}
            </p>

            {data.passwordLogin ? (
              <div className="flex flex-wrap items-center gap-3 rounded-md bg-amber-soft px-3 py-2">
                <KeyRound aria-hidden className="h-4 w-4 shrink-0" />
                <p className="min-w-0 flex-1">SSH still accepts passwords, which bots can guess. Keys can't be guessed.</p>
                <Link
                  to="/setup/recipes/$recipeId"
                  params={{ recipeId: SSH_HARDENING_RECIPE }}
                  className="inline-flex h-8 items-center rounded-md bg-signal-strong px-3 font-medium text-on-signal hover:opacity-90"
                >
                  Switch to SSH keys
                </Link>
              </div>
            ) : (
              <p className="text-muted-foreground">SSH only accepts keys.</p>
            )}
          </>
        ) : null}
        {activity.isPending && !activity.isError ? <p className="text-muted-foreground">Reading SSH activity…</p> : null}
      </PanelBody>
    </Panel>
  );
}
