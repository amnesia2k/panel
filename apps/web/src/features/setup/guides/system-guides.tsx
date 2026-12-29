import { Command, GuideHeading, HelpGuide, Note, Output, Warning } from "@/components/help/help-guide";
import { type GuideContext, valueOr } from "./guide-context";

export function SystemUpgradeGuide() {
  return (
    <HelpGuide title="Need help? What to expect">
      <p>
        This refreshes the package lists and installs every available update (the same as <code>sudo apt update && sudo
        apt upgrade</code>). On a new server it can take a few minutes; the job page shows progress as it goes.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>Running services keep running. A few restart briefly as their update installs (Nginx, SSH: open sessions stay).</li>
        <li>Your settings files are kept. If a package ships a new default, yours wins.</li>
        <li>Some updates (the kernel, the C library) only take effect after a restart. The dashboard then shows a notice with a restart button.</li>
      </ul>
      <Warning>
        On a busy production server, run it at a quiet time: a service restarting mid-update drops the requests it was
        handling.
      </Warning>
      <Note>For security updates from now on, without you doing this by hand, set up Automatic security updates in Server setup.</Note>
    </HelpGuide>
  );
}

/** Settings › Server updates: what the count means and how fresh it is. */
export function ServerUpdatesGuide() {
  return (
    <HelpGuide title="Need help? Where the count comes from">
      <p>
        The panel asks apt what <code>sudo apt upgrade</code> would install, using the package lists already on the server. It
        never installs anything on its own: the count only tells you what is waiting.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          The lists are refreshed by apt's daily timer, or by Automatic security updates. If nothing has refreshed them for a
          day, the panel runs <code>apt-get update</code> itself, at most every six hours. That only downloads the lists.
        </li>
        <li><strong>Security</strong> updates fix known holes. Install those soon, at a quiet time.</li>
        <li>Install updates refreshes the lists first, so it may find a few more than the count shows.</li>
      </ul>
      <GuideHeading>Check from a terminal</GuideHeading>
      <Command label="What would be upgraded, from the current lists:" text="apt list --upgradable" />
      <Output>{"Listing...\nopenssl/noble-updates,noble-security 3.0.13-0ubuntu3.5 amd64 [upgradable from: 3.0.13-0ubuntu3.4]"}</Output>
      <Command label="When apt's timer last refreshed the lists, and when it runs next:" text="systemctl list-timers apt-daily.timer" />
    </HelpGuide>
  );
}

export function UnattendedUpgradesGuide({ values }: GuideContext) {
  const time = valueOr(values, "reboot_time", "04:00");
  return (
    <HelpGuide title="Need help? What runs, when, and how to check">
      <p>
        Every day the server downloads and installs security updates by itself (around 06:00, at a random minute). Only
        security updates: new feature versions still wait for you, so nothing changes behaviour unexpectedly.
      </p>
      <GuideHeading>Restarts</GuideHeading>
      <p>
        With automatic restart on, the server restarts at {time} server time, only on days when an update needs it.
        Everything that starts at boot comes back (Nginx, databases, Docker containers with a restart policy, PM2 apps you
        saved). Leave it off if you'd rather restart yourself from the dashboard notice.
      </p>
      <GuideHeading>Check what it did</GuideHeading>
      <Command text="sudo tail -n 30 /var/log/unattended-upgrades/unattended-upgrades.log" />
      <Command label="Try a run without installing anything:" text="sudo unattended-upgrade --dry-run --debug" />
    </HelpGuide>
  );
}

export function TimezoneGuide() {
  return (
    <HelpGuide title="Need help? Finding your zone name">
      <p>
        A zone name is a region and a city, like Africa/Lagos, Europe/London or America/New_York. Start typing a city in
        the box and pick from the list.
      </p>
      <Note>
        UTC is the usual choice for servers: logs from different servers line up, and there are no daylight-saving jumps.
        Pick your own zone if you read the logs yourself and want cron times in local time.
      </Note>
      <Command label="Search the zones from the server:" text="timedatectl list-timezones | grep -i lagos" />
      <Command label="See the current time and zone:" text="timedatectl" />
      <Output>{"               Local time: Wed 2026-12-23 10:15:02 WAT\n                Time zone: Africa/Lagos (WAT, +0100)"}</Output>
      <Note>Apps that are already running keep the old zone until they restart. Times stored in databases are not changed.</Note>
    </HelpGuide>
  );
}

export function HostnameGuide({ values }: GuideContext) {
  const name = valueOr(values, "hostname", "web-1");
  return (
    <HelpGuide title="Need help? Picking a name, and what it changes">
      <p>
        The hostname is the server's own name: it appears in your SSH prompt (<code>you@{name}:~$</code>), in logs and in
        emails the server sends. A short, meaningful name such as <code>web-1</code> or <code>shop-prod</code> helps you
        tell servers apart.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>It doesn't change DNS: a domain still needs an A record at your registrar to point here.</li>
        <li>Your SSH prompt shows the new name from your next login.</li>
        <li>A full name (web-1.example.com) is only needed if this server sends email as that domain.</li>
      </ul>
      <Command label="Check it afterwards:" text="hostnamectl" />
    </HelpGuide>
  );
}

export function SwapGuide() {
  return (
    <HelpGuide title="Need help? Do you need swap, and checking it">
      <p>
        When memory runs out, Linux kills a process to free some: often your database or app. Swap is disk space used as
        overflow, so a busy moment makes things slower instead. Small servers (2 GB of memory or less) almost always
        want it.
      </p>
      <Command label="See memory and swap:" text="free -h" />
      <Output>{"               total        used        free\nMem:           1.9Gi       1.2Gi       180Mi\nSwap:          2.0Gi          0B       2.0Gi"}</Output>
      <Note>
        A little swap in use is normal. Swap that stays heavily used means the server needs more memory: everything gets
        slow. The file is /swapfile, and it is turned on at every boot.
      </Note>
    </HelpGuide>
  );
}
