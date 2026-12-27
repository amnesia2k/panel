import { Command, GuideHeading, HelpGuide, Note, Warning } from "@/components/help/help-guide";

/** The Alerts page: what each rule watches, setting up a channel, and why one might stay quiet. */
export function AlertsGuide() {
  return (
    <HelpGuide title="Need help? Alerts">
      <p>
        The panel checks every rule once a minute. When one finds a problem it sends one message to every channel that is on,
        and one more when the problem clears. Nothing is sent again while it stays the same.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li><strong>Disk</strong> and <strong>CPU</strong>: above a percent you pick. CPU waits the minutes you set, so a deploy&apos;s burst doesn&apos;t count.</li>
        <li><strong>A service failed</strong>: systemd marked a service failed (it crashed, or wouldn&apos;t start).</li>
        <li><strong>A container stopped</strong>: it exited with an error code or died. A clean stop (code 0) doesn&apos;t alert.</li>
        <li><strong>A site is down</strong>: the panel&apos;s own sites, requested by their address as a visitor would. Two failed checks in a row, or an answer of 500 and up.</li>
        <li><strong>Certificate</strong>: under 14 days left (renewal normally happens at 30), or certbot&apos;s renewal failed.</li>
        <li><strong>A database stops answering</strong>: the panel logs in to each saved database connection every 5 minutes. Two failed tries in a row (about 10 minutes) alert. SQLite files aren&apos;t watched: a file can&apos;t go down.</li>
      </ul>
      <p>
        Leave a rule&apos;s target empty to watch everything of that kind, or name one mount, service, container or domain. For a
        database, the easiest way is the <em>Alert me</em> button on its Overview tab.
      </p>
      <GuideHeading>Telegram</GuideHeading>
      <ol className="flex list-decimal flex-col gap-1 pl-5">
        <li>In Telegram, message <strong>@BotFather</strong>, send <code>/newbot</code> and copy the token it gives you.</li>
        <li>Send your new bot any message (bots can&apos;t write to you first).</li>
        <li>Open this address in a browser with your token in it; your chat id is the number after <code>&quot;chat&quot;:{"{"}&quot;id&quot;:</code>.</li>
      </ol>
      <Command text="https://api.telegram.org/bot<token>/getUpdates" />
      <GuideHeading>Email</GuideHeading>
      <p>
        Use your mail provider&apos;s SMTP settings, or a sending service (Postmark, Mailgun, Amazon SES, Brevo). Gmail and
        Outlook need an app password, not your normal one. Many cloud providers block port 25, so use 587 or 465.
      </p>
      <GuideHeading>Webhook</GuideHeading>
      <p>
        A JSON POST with <code>text</code> (Slack, Mattermost), <code>content</code> (Discord) and the details (<code>state</code>,{" "}
        <code>title</code>, <code>message</code>, <code>server</code>, <code>at</code>). Paste the incoming-webhook address your chat tool gives you.
      </p>
      <Note>Press &quot;Send test&quot; after adding a channel: if it doesn&apos;t arrive, the reason shows next to it.</Note>
      <Warning>
        Passwords, bot tokens and webhook addresses stay on this server and are never shown again, not even to admins. Anyone
        with a webhook&apos;s address can post to it, so treat it like a password.
      </Warning>
    </HelpGuide>
  );
}
