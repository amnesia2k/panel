import { Command, GuideHeading, HelpGuide, Warning } from "@/components/help/help-guide";

/** The firewall page: what a rule does and how not to lock yourself out. */
export function FirewallGuide() {
  return (
    <HelpGuide title="Need help? Firewall rules">
      <p>
        UFW decides which ports the internet can reach. Each rule lets a port in (<strong>allow</strong>), slows down repeated
        attempts (<strong>limit</strong>, good for SSH) or blocks it (<strong>deny</strong>).
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>Open a port only for what must be public: 80 and 443 for sites, your SSH port.</li>
        <li>A database port should stay closed, or be allowed only from one address (fill in <em>From</em>).</li>
        <li>Docker publishes ports past UFW: a container&apos;s published port is reachable even without a rule.</li>
      </ul>
      <Warning>
        The panel won&apos;t delete the last rule that lets SSH in, or deny the SSH port, so you can&apos;t lock yourself out by
        mistake. Keep your provider&apos;s web console handy anyway.
      </Warning>
      <GuideHeading>The same over SSH</GuideHeading>
      <Command text="sudo ufw status numbered" />
      <Command text="sudo ufw allow 8080/tcp" />
    </HelpGuide>
  );
}
