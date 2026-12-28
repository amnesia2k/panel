import { Command, HelpGuide, Note, Warning } from "@/components/help/help-guide";
import { valueOr, type GuideContext } from "./guide-context";

export function PanelDomainGuide({ values }: GuideContext) {
  const domain = valueOr(values, "domain", "panel.example.com");
  return (
    <HelpGuide title="Need help? The panel on a domain">
      <p>
        Opens the panel at <code>https://{domain}</code> with a free certificate from Let&apos;s Encrypt. Nginx forwards only the
        panel&apos;s own path to it; every other path on the domain answers 404, as on the panel&apos;s port. The panel keeps
        answering on its current address and port too, so a broken domain or certificate never locks you out.
      </p>
      <p>
        The Nginx file is named after the domain&apos;s first part (<code>panel</code> for panel.example.com) unless you pick
        another name. The certificate is got first and the file is written with its HTTPS lines already in, so the panel is
        never served over plain http://. After the preview you can edit the file before applying (Cloudflare&apos;s{" "}
        <code>real_ip_header</code> lines, say); keep the <code>listen 443 ssl</code> lines and the panel&apos;s path. If nginx
        -t or the check at the end fails, everything is undone.
      </p>
      <p>Before you start:</p>
      <ol className="list-decimal pl-5">
        <li>
          At your domain&apos;s DNS, add an A record for <code>{domain}</code> pointing to this server. The preview checks it.
        </li>
        <li>Apply Server setup › Web server first: it installs Nginx and Certbot, and opens ports 80 and 443.</li>
      </ol>
      <Note>Check the DNS from your computer:</Note>
      <Command text={`nslookup ${domain}`} />
      <p>
        You log in again on the new address: each address has its own login. To stop using the domain, delete its site on the
        Sites page (or undo this job); the panel itself isn&apos;t changed by either.
      </p>
      <Warning>
        Keep the old address until the new one works for you. To close it later, limit who can reach the panel&apos;s port with
        Settings › Access (the IP allowlist) rather than the firewall, which keeps the panel&apos;s port open on purpose.
      </Warning>
    </HelpGuide>
  );
}
