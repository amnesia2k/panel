import { Command, GuideHeading, HelpGuide, Warning } from "@/components/help/help-guide";

/** The Services list: what a service is and what the states mean. */
export function ServicesGuide() {
  return (
    <HelpGuide title="Need help? What services are">
      <p>
        A service is a program systemd keeps running in the background: Nginx, Docker, a database, SSH. This page lists every
        one on the server and whether it is running, and opens one to start, stop or restart it and read its log.
      </p>
      <GuideHeading>What the states mean</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Running</strong>: up now. <strong>Ran and finished</strong>: a one-time job (a setup script) that did its work.
        </li>
        <li>
          <strong>Failed</strong>: it crashed or wouldn't start. Open it: the log at the bottom usually says why.
        </li>
        <li>
          <strong>Starts at boot</strong> means systemd starts it after a reboot. <strong>Started by other units</strong> means
          something else pulls it in, so it can't be switched on or off by itself.
        </li>
      </ul>
      <p>The same list over SSH:</p>
      <Command text="systemctl list-units --type=service --all" />
    </HelpGuide>
  );
}

/** One service's page: the buttons, the guards and the log. */
export function ServiceGuide({ name }: { name: string }) {
  return (
    <HelpGuide title="Need help? Controlling a service">
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Restart</strong> stops it and starts it again, to pick up a changed config. <strong>Reload</strong> asks it to
          re-read its config without stopping, if it supports that (Nginx does).
        </li>
        <li>
          <strong>Stop</strong> lasts until the next reboot if it starts at boot; <strong>Don&apos;t start at boot</strong> keeps
          it off after reboots too.
        </li>
        <li>The log shows its newest lines and refreshes every few seconds.</li>
      </ul>
      <Warning>
        SSH, D-Bus and systemd&apos;s own services keep the server reachable: stopping or restarting one asks for your password
        and its name typed. The panel&apos;s own services are restarted from Settings, never here.
      </Warning>
      <GuideHeading>The same over SSH</GuideHeading>
      <Command text={`sudo systemctl restart ${name}`} />
      <Command text={`journalctl -u ${name} -n 100 --no-pager`} />
    </HelpGuide>
  );
}
