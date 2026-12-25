import { Command, GuideHeading, HelpGuide } from "@/components/help/help-guide";

/** The Logs page: where each kind of log comes from. */
export function LogsGuide() {
  return (
    <HelpGuide title="Need help? Reading logs">
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Journal</strong>: what every service prints. Pick a service (like <code>nginx</code> or <code>docker</code>) and
          the level <em>Errors and worse</em> to see only what went wrong. <strong>Follow</strong> adds new lines as they come.
        </li>
        <li>
          <strong>Files</strong>: the logs in <code>/var/log</code> (Nginx visits and errors, logins in <code>auth.log</code>) and
          PM2&apos;s logs for Node apps. Only these folders can be opened.
        </li>
        <li>
          <strong>Scheduled</strong>: what runs on its own: systemd timers (updates, certificate renewal) and cron jobs.
        </li>
        <li>The search box takes plain text or a regular expression, like <code>error|failed</code>.</li>
      </ul>
      <GuideHeading>The same over SSH</GuideHeading>
      <Command text="journalctl -u nginx -p err --since -1h" />
      <Command text="sudo tail -f /var/log/nginx/error.log" />
    </HelpGuide>
  );
}
