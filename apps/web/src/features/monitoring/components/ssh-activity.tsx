import { Link } from "@tanstack/react-router";
import { KeyRound, ShieldAlert } from "lucide-react";
import { Command, HelpGuide, Note } from "@/components/help/help-guide";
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
        {data ? <SshActivityGuide /> : null}
      </PanelBody>
    </Panel>
  );
}

/** What the numbers mean, and how to look closer from a terminal. */
function SshActivityGuide() {
  return (
    <HelpGuide title="What do these numbers mean? Should I worry?">
      <p>
        Every server on the internet gets hundreds or thousands of failed SSH logins a day: bots trying common usernames
        and passwords. A high number is normal and not a sign that someone is after you in particular.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Failed logins</strong>: wrong passwords, unknown users and rejected keys in the last 24 hours.
        </li>
        <li>
          <strong>Banned now</strong>: addresses fail2ban is blocking for failing too often. They are let back in after
          the ban time.
        </li>
        <li>
          <strong>Trying most</strong>: the addresses behind most of the failures. If your own address is there, you may
          be using an old password or key.
        </li>
      </ul>
      <p>
        What actually protects you: SSH keys instead of passwords (then guessing can't work at all), no root login, and
        fail2ban to slow the rest down. The SSH hardening and fail2ban recipes set these up.
      </p>
      <Note>Look closer from an SSH session:</Note>
      <Command label="Recent failures:" text="sudo journalctl -u ssh --since today | grep -i 'failed\|invalid' | tail -20" />
      <Command label="Successful logins (check they are all yours):" text="sudo journalctl -u ssh --since '-7 days' | grep Accepted" />
      <Command label="Unban an address (yours, for example):" text="sudo fail2ban-client set sshd unbanip 203.0.113.7" />
    </HelpGuide>
  );
}
