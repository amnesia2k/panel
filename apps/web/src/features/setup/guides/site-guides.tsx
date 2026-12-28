import { Command, GuideHeading, HelpGuide, Note, Output, PlatformTabs, Step, Steps, Warning } from "@/components/help/help-guide";
import { openTerminal } from "@/components/help/platform";
import { type GuideContext, valueOr } from "./guide-context";

/** Adding or changing a site: DNS first, then what each setting does, then what to do when it fails. */
export function SiteGuide({ host, values }: GuideContext) {
  const domain = valueOr(values, "domain", "app.example.com");
  const port = typeof values.port === "string" && values.port !== "" ? values.port : "3000";
  const upstream = valueOr(values, "upstream", "port");
  return (
    <HelpGuide title="Need help? Putting a domain in front of your app">
      <p>
        A site makes <strong>{domain}</strong> open your app. Nginx answers visitors on ports 80 and 443 and passes each request
        on to your app; Let's Encrypt gives the free certificate for the padlock. You need a domain you control and an app (or a
        folder of files) on this server.
      </p>
      <GuideHeading>Before you start: point the domain at this server</GuideHeading>
      <Steps>
        <Step title="Find this server's public IP address. It is the address you log in with, or run this on the server:">
          <Command text="curl -4 ifconfig.me" />
          <Output>203.0.113.10</Output>
        </Step>
        <Step title="At your domain provider (Namecheap, Cloudflare, GoDaddy, ...), open the DNS settings and add an A record:">
          <Output>{`Type: A    Name: ${hostLabel(domain)}    Value: 203.0.113.10    TTL: Automatic`}</Output>
          <Note>
            Name is the part before your main domain: <code>app</code> for app.example.com, or <code>@</code> for example.com
            itself. If you ticked "Also answer on www.", add a second A record with the name <code>www</code>. On Cloudflare, set
            the cloud to grey (DNS only) until the certificate is issued.
          </Note>
        </Step>
        <Step title="Wait a few minutes, then check from your own computer that the domain answers with this server's address:">
          <PlatformTabs>
            {(platform) => (
              <div className="flex flex-col gap-2">
                <p>{openTerminal(platform)}</p>
                <Command text={platform === "windows" ? `nslookup ${domain}` : `dig +short ${domain}`} />
                <Output>{platform === "windows" ? `Name:    ${domain}\nAddress:  203.0.113.10` : "203.0.113.10"}</Output>
                <Note>
                  No address, or an old one, means the record hasn't spread yet (usually minutes, sometimes an hour). The
                  preview below also checks this and says so.
                </Note>
              </div>
            )}
          </PlatformTabs>
        </Step>
        <Step title="Open ports 80 and 443. The panel's Firewall recipe does it on this server; many cloud providers (AWS, Oracle, Google, Azure) also have their own firewall in their dashboard, where you must allow 80 and 443 too." />
      </Steps>

      <GuideHeading>Fill in the form</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>File name</strong>: the site's file in <code>/etc/nginx/sites-available</code>. Left empty, it is the
          domain's first part (<code>{domain.split(".")[0]}</code> for {domain}). A site keeps its file
          name once made.
        </li>
        <li>
          <strong>Points to, port</strong>: an app on this server. Start it first and check it answers on the server:
          <Command text={`curl -I http://127.0.0.1:${port}`} />
          <Output>HTTP/1.1 200 OK</Output>
          <span>
            Have the app listen on 127.0.0.1 (not 0.0.0.0), so visitors can only reach it through Nginx and HTTPS.
          </span>
        </li>
        <li>
          <strong>Points to, address</strong>: an app on another machine, as <code>host:port</code> (for example a private
          address like <code>10.0.0.5:8080</code>). Traffic between the two servers is plain HTTP, so keep it on a private
          network.
        </li>
        <li>
          <strong>Points to, folder</strong>: a static site (HTML, a built React or Vue app). The files go in{" "}
          <code>/var/www/{domain}</code>; the panel puts a placeholder index.html there and never overwrites yours. Copy your
          build there from your computer:
          <Command text={`scp -r dist/* your-username@${host}:/var/www/${domain}/`} />
        </li>
        <li>
          <strong>WebSocket support</strong>: keep it on unless you know the app doesn't need it.
        </li>
        <li>
          <strong>Extra domains</strong>: other names for the same site, like example.org next to example.com. Visitors on
          them are sent to {domain}. Each needs its own A record pointing here, like the main domain; they all go on one
          certificate.
        </li>
        <li>
          <strong>Login name and password</strong>: for a site only some people should see (a staging copy, an admin tool).
          The browser asks for them before showing anything. The password is stored only as a hash; leave it empty when editing
          to keep it. Anyone with the login can share it, so this isn't a replacement for your app's own accounts.
        </li>
        <li>
          <strong>Compress text (gzip)</strong>: pages, CSS, JavaScript and JSON travel compressed, often 3 to 5 times
          smaller. Keep it on unless your app already compresses its answers itself.
        </li>
        <li>
          <strong>Largest upload</strong>: raise it if users upload files bigger than {String(values.max_upload ?? 10)} MB.
        </li>
        <li>
          <strong>Test certificate</strong>: only for practice. Browsers show a warning for it. Edit the site and turn it off to
          get a real one.
        </li>
      </ul>

      {values.replace_existing === true ? (
        <>
          <GuideHeading>Taking over an existing site</GuideHeading>
          <p>
            When the old file already has the site's file name (<code>shop</code> for shop.example.com), the panel's file
            replaces it in place, and the preview shows the old lines against the new. Otherwise the old configuration is turned
            off: a link in sites-enabled is removed (the file stays in sites-available), or a file in conf.d is removed. Undo
            puts it back either way. Compare the old file with the form
            before applying: anything special in it (extra locations, headers, redirects) isn't carried over by the form, so copy
            those lines into the configuration in the last step. Keep a copy:
          </p>
          <Command text="sudo nginx -T > ~/nginx-before-panel.txt" />
          <Note>If the site looks wrong afterwards, undo the job: the old configuration comes back and Nginx reloads.</Note>
        </>
      ) : null}

      <GuideHeading>The last step: the configuration</GuideHeading>
      <p>
        After the preview, the panel shows the Nginx file it will write, in an editor: one <code>server</code> block with the
        domain and the usual proxy headers, as you would write it before running certbot. Change it if you need to (a header
        Cloudflare wants, a longer timeout), press <strong>Continue with my changes</strong>, and the preview is made again
        from your text. Leave HTTPS out: certbot adds the certificate&apos;s lines and the http:// redirect when you apply,
        marked <code># managed by Certbot</code>. Later edits show the file with those lines and keep your text;{" "}
        <strong>Rebuild from the form</strong> starts over from the form.
      </p>
      <Note>Your text is checked with nginx -t and by opening the site at the end. If either fails, the whole job is undone.</Note>

      <GuideHeading>What happens when you apply</GuideHeading>
      <Steps>
        <Step title={`Nginx gets a configuration file for ${domain}. Each change is checked with nginx -t before Nginx reloads, so a mistake can't take down your other sites.`} />
        <Step title="With HTTPS on, certbot first does a test run against Let's Encrypt's staging service, then gets the real certificate. The test run catches DNS and firewall problems without using up your weekly certificate limit." />
        <Step title="certbot adds HTTPS to the file, as sudo certbot --nginx does: the certificate's lines and a redirect from http:// to https://. Its timer renews the certificate about 30 days before it expires, reloading Nginx." />
        <Step title={`Last, the panel opens https://${domain} from the server itself to check it answers.`} />
      </Steps>
      <Note>If any step fails, the steps before it are undone and your other sites keep running as they were.</Note>

      <GuideHeading>When it doesn't work</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>"Nothing listens on port {port} yet"</strong> in the preview: the app isn't running. Start it (Apps, or{" "}
          <code>pm2 ls</code>) and press Check again, or the check at the end fails and the site is undone.
        </li>
        <li>
          <strong>"apache2 already listens on port 80"</strong> (or another program): only one program can answer on ports 80
          and 443. Find out what it serves before changing anything:
          <Command text="sudo ss -ltnp '( sport = :80 or sport = :443 )'" />
          <span>If it serves other sites, keep it running and set this domain up in that program instead.</span>
        </li>
        <li>
          <strong>The certificate step fails</strong> with "Timeout during connect" or "unauthorized": Let's Encrypt couldn't
          reach this server for {domain}. Check the DNS record above, and the cloud provider's firewall for port 80.
        </li>
        <li>
          <strong>502 Bad Gateway</strong> in the browser: Nginx works but your app isn't answering
          {upstream === "port" ? ` on port ${port}` : ""}. Is it running? <code>pm2 ls</code> or{" "}
          <code>sudo systemctl status your-app</code> shows it, and the curl command above tests it.
        </li>
        <li>
          <strong>"too many certificates already issued"</strong>: Let's Encrypt allows 5 certificates for the same names a
          week. Wait, or use a test certificate meanwhile. Deleting a site with "Delete its certificate too" off keeps the
          certificate for when you add it back.
        </li>
        <li>
          <strong>413 Request Entity Too Large</strong>: raise Largest upload.
        </li>
      </ul>
      <Command label="Nginx's own error log, on the server:" text="sudo tail -n 50 /var/log/nginx/error.log" />
      {upstream === "folder" ? null : (
        <Warning>
          Don't open your app's port ({upstream === "port" ? port : "the app port"}) in the firewall: then people could skip
          HTTPS and reach the app directly.
        </Warning>
      )}
    </HelpGuide>
  );
}

/** Deleting a site: what goes, what stays, and how to keep a copy first. */
export function SiteRemoveGuide({ values }: GuideContext) {
  const domain = valueOr(values, "domain", "app.example.com");
  return (
    <HelpGuide title="Need help? What deleting a site does">
      <p>
        Nginx stops answering for {domain} and its configuration file is deleted. Your app keeps running and its files, its
        database and a static site's folder (<code>/var/www/{domain}</code>) are all kept. Only sites the panel made can be
        deleted here.
      </p>
      <Steps>
        <Step title="Preview first: it lists every file that will go. Nothing is removed until you apply." />
        <Step title="Want a copy of the configuration? Save it on the server before you apply:">
          <Command text={`sudo cp /etc/nginx/sites-available/${domain}.conf ~/${domain}.nginx.bak`} />
          <Note>On Nginx installed from nginx.org the file is /etc/nginx/conf.d/{domain}.conf instead.</Note>
        </Step>
        <Step title="Apply. Nginx is checked with nginx -t and reloaded; your other sites are not interrupted." />
      </Steps>
      <GuideHeading>Delete its certificate too?</GuideHeading>
      <p>
        Leave it off if you might bring the site back: adding it again then reuses the certificate. Turn it on when you're done
        with the domain for good. Let's Encrypt gives at most 5 certificates for the same names each week, so deleting and
        re-adding a site many times in a row can lock you out for a few days.
      </p>
      <Warning>
        Just want the site offline for a while? Edit it and turn off "Site is on" instead: everything is kept and turning it on
        again is instant. Deleting can be undone from the job page, but the certificate can't be brought back once deleted.
      </Warning>
    </HelpGuide>
  );
}

/** The first label of a domain, as DNS providers ask for it ("@" for a bare domain is a guess). */
function hostLabel(domain: string): string {
  const parts = domain.split(".");
  return parts.length > 2 ? parts.slice(0, -2).join(".") : "@";
}

/** Renewing a certificate early: when it helps, and the weekly limit. */
export function SiteRenewGuide({ values }: GuideContext) {
  const domain = valueOr(values, "domain", "app.example.com");
  return (
    <HelpGuide title="Need help? When to renew by hand">
      <p>
        Certificates last 90 days and certbot renews them by itself about 30 days before they expire. Renew by hand only when
        the Sites page shows fewer than 20 days left (automatic renewal is failing) or after fixing whatever made it fail.
      </p>
      <Steps>
        <Step title="First see why the automatic renewal failed. On the server:">
          <Command text="sudo certbot renew --dry-run" />
          <Output>{"Congratulations, all simulated renewals succeeded"}</Output>
          <Note>
            "Timeout during connect" means Let's Encrypt can't reach port 80: check the firewall and your cloud provider's
            firewall. "NXDOMAIN" or "unauthorized" means the DNS record changed.
          </Note>
        </Step>
        <Step title={`Then apply here. The new certificate for ${domain} is used right away (Nginx reloads); visitors notice nothing.`} />
      </Steps>
      <Warning>
        Let's Encrypt gives at most 5 certificates for the same names each week. Renewing again and again uses them up and then
        locks you out for days, so renew once, then check the result.
      </Warning>
    </HelpGuide>
  );
}
