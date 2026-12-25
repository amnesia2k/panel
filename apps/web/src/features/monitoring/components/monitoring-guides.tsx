import { Command, GuideHeading, HelpGuide, Note, Output, Warning } from "@/components/help/help-guide";

/** What the tiles and charts measure, and which numbers deserve attention. */
export function UsageGuide() {
  return (
    <HelpGuide title="Need help? What these numbers mean, and when to worry">
      <GuideHeading>CPU</GuideHeading>
      <p>
        How busy the processors are, as a share of all of them. Short spikes (a deploy, a backup) are normal. Staying above
        80–90% for a long time means the server is too small for its work, or something is stuck in a loop: the Processes
        list below shows what.
      </p>
      <GuideHeading>Memory</GuideHeading>
      <p>
        The share in real use by programs. Linux also fills spare memory with a file cache to speed things up; that part is
        handed back whenever a program needs it, so it isn't counted as used. Above 90% for long, the server may start
        killing processes: add swap, or a bigger plan.
      </p>
      <GuideHeading>Swap</GuideHeading>
      <p>
        Disk space used as overflow memory. A little in use is normal. Lots in use, and growing, means memory is too small
        and things are slowing down.
      </p>
      <GuideHeading>Load</GuideHeading>
      <p>
        How many tasks were running or waiting, averaged over 1, 5 and 15 minutes. Compare it with the number of CPUs (in
        the System card): load at or below that number is fine; well above it for long means work is queuing up.
      </p>
      <GuideHeading>Charts</GuideHeading>
      <p>
        Live updates every few seconds; the longer ranges show history the panel keeps: every minute for 24 hours,
        5-minute averages for 7 days and hourly averages for 30 days. An average smooths out short spikes, so look at
        the 24 h view for those. Hover a chart to read exact values.
        A rising memory line that never comes back down after deploys often means an app leaks memory.
      </p>
      <Note>The same numbers in a terminal, live (q to quit):</Note>
      <Command text="htop" />
    </HelpGuide>
  );
}

/** Finding what fills the disk, and freeing it safely. */
export function DiskGuide() {
  return (
    <HelpGuide title="Need help? Disk getting full: finding and freeing space">
      <p>
        A full disk stops databases from writing, apps from logging and updates from installing, often all at once. Act
        when it passes 80–85%.
      </p>
      <GuideHeading>1. Find what is big</GuideHeading>
      <Command label="The largest folders on the main disk:" text="sudo du -xh / --max-depth=2 2>/dev/null | sort -rh | head -20" />
      <Command label="Or browse interactively (install it from Essentials):" text="sudo ncdu -x /" />
      <GuideHeading>2. Usual suspects, and safe ways to shrink them</GuideHeading>
      <Command label="System logs (keeps the last 500 MB):" text="sudo journalctl --vacuum-size=500M" />
      <Command label="Downloaded package files:" text="sudo apt-get clean" />
      <Command label="Packages nothing needs any more (old kernels):" text="sudo apt-get autoremove --purge" />
      <Command label="Docker: what it uses, then remove stopped containers, unused images and build cache:" text="docker system df && docker system prune" />
      <Warning>
        <code>docker system prune</code> asks before deleting and keeps volumes (your data). Never add <code>--volumes</code>{" "}
        unless you are sure no volume holds data you need.
      </Warning>
      <Note>
        App logs (PM2 in ~/.pm2/logs, files your app writes) and old backups or database dumps are the other usual causes. A
        disk that keeps filling needs log rotation or a bigger disk, not repeated cleaning.
      </Note>
      <Command label="Check afterwards:" text="df -h /" />
    </HelpGuide>
  );
}

/** Reading the process list, and stopping one properly. */
export function ProcessGuide() {
  return (
    <HelpGuide title="Need help? Reading this list, and stopping a process">
      <p>
        The busiest programs right now, like the top of <code>htop</code>. Sort by CPU to find what keeps the processors busy,
        or by memory to find what uses it.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li><strong>PID</strong>: the process number, used to stop it.</li>
        <li><strong>User</strong>: the account it runs as. Your apps should run as your app user, not root.</li>
        <li><strong>CPU</strong> can pass 100%: 200% means two full processors.</li>
      </ul>
      <GuideHeading>Stopping something</GuideHeading>
      <p>Stop it through whatever started it, so it doesn't come straight back:</p>
      <Command label="A PM2 app:" text="pm2 restart my-app" />
      <Command label="A Docker container:" text="docker restart my-container" />
      <Command label="A system service:" text="sudo systemctl restart nginx" />
      <Command label="Anything else, by PID (asks it to stop cleanly):" text="sudo kill 12345" />
      <Note>
        Use <code>sudo kill -9 12345</code> only when it ignores a normal kill: it gets no chance to save its work.
      </Note>
    </HelpGuide>
  );
}

/** The machine's facts, and looking after Panel itself. */
export function SystemGuide() {
  return (
    <HelpGuide title="Need help? Keeping Panel itself up to date">
      <p>Panel is managed with the panelctl command, from an SSH session on the server:</p>
      <Command label="Update to the newest signed release (your settings and data are kept):" text="sudo panelctl update" />
      <Command label="Preview the update without installing:" text="sudo panelctl update --dry-run" />
      <Command label="Version and whether its services run:" text="sudo panelctl status" />
      <Output>{"Panel 0.3.0\n  panel-api.service      active\n  panel-helper.service   active"}</Output>
      <Command label="Something wrong? Checks everything, with a hint for each problem:" text="sudo panelctl doctor" />
      <Command label="Puts the panel's own files and services back as installed:" text="sudo panelctl repair" />
      <Note>
        An update that fails to start rolls back to the version you had. Uninstalling (<code>sudo panelctl uninstall</code>)
        removes Panel only: what you set up with it (users, packages, sites) stays.
      </Note>
    </HelpGuide>
  );
}
