import { Command, GuideHeading, HelpGuide, Note, Step, Steps, Warning } from "@/components/help/help-guide";

/** The whole path from "I have an app and a domain" to a working https:// link. */
export function SitesPageGuide() {
  return (
    <HelpGuide title="Need help? From an app on this server to https://your-domain">
      <p>
        A site connects a domain name to something on this server. You need three things: a domain you own, its DNS pointing
        here, and an app running on a port (or a folder of files). The panel does the rest: the Nginx configuration, the free
        HTTPS certificate and its renewal.
      </p>
      <Steps>
        <Step title="Make sure the web server is set up (Server setup → Web server) and the firewall allows ports 80 and 443." />
        <Step title="Start your app and check it answers on the server. For an app on port 3000:">
          <Command text="curl -I http://127.0.0.1:3000" />
          <Note>Any HTTP answer (200, 301, 404) means it is running. "Connection refused" means it isn't.</Note>
        </Step>
        <Step title="At your domain provider, add an A record for the domain with this server's IP address. The Add a site page shows how, step by step." />
        <Step title="Press Add a site, fill in the domain and the port, and preview. The last step shows the Nginx configuration: add anything you need (headers a CDN like Cloudflare wants), continue, and apply. It takes about a minute." />
      </Steps>
      <GuideHeading>Reading the list</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li><strong>On / Off</strong>: whether Nginx serves the site. Off keeps all its settings and the certificate.</li>
        <li><strong>HTTPS, N days left</strong>: the certificate renews by itself about 30 days before expiry. Under 20 days means renewal is failing; check it on the server:</li>
      </ul>
      <Command text="sudo certbot renew --dry-run" />
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li><strong>Other sites on this server</strong>: sites set up by hand or by another tool. The panel only reads them and won't create a second configuration for a domain one of them serves. <strong>Adopt</strong> lets the panel take one over: the form is filled from it, and the preview shows the old file being turned off. Undo brings it back.</li>
        <li><strong>Renew certificate</strong>: gets a new certificate now. Only needed when automatic renewal failed; its guide says how to find out why.</li>
      </ul>
      <Warning>
        On a server already in production, adding a site doesn't touch your other sites: each change is tested with nginx -t
        first and Nginx is reloaded, not restarted, so open connections aren't dropped.
      </Warning>
    </HelpGuide>
  );
}
