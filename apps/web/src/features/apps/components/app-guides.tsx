import { Command, GuideHeading, HelpGuide, Note, Output, Step, Steps, Warning } from "@/components/help/help-guide";
import type { AppSettings, DeployKey } from "../apps-contracts";

/** The whole path from "my code is on GitHub" to a running app with a domain. */
export function AppsPageGuide() {
  return (
    <HelpGuide title="Need help? From a Git repository to a running app">
      <p>
        An app here is code from a Git repository (GitHub, GitLab, Bitbucket or your own Git server), copied to{" "}
        <code>/var/www/&lt;name&gt;</code>, built, and kept running by one of the server's accounts. Each deploy fetches the
        branch's newest commit; if the new version doesn't answer on its port within a minute, the previous one is put back.
      </p>
      <GuideHeading>Before you start</GuideHeading>
      <Steps>
        <Step title="An account to run the app (not root): Server setup → Admin account, or any account you made." />
        <Step title="For a Node.js app with PM2: Server setup → Node.js, then PM2, both for that account." />
        <Step title="For Docker Compose: Server setup → Docker, then Docker access for that account." />
        <Step title="Your app must listen on the port in the PORT environment variable (or a fixed port you enter in the form)." />
      </Steps>
      <GuideHeading>Then</GuideHeading>
      <Steps>
        <Step title="Press Add an app, enter a name, the account and the repository address." />
        <Step title="Give the server access: a deploy key for SSH addresses, nothing for public HTTPS ones, or a token for private HTTPS ones." />
        <Step title="Pick the branch. The panel reads it and fills in the install, build and start commands; check them, preview, and apply." />
        <Step title="On the app's page, press Create a site for it to give it a domain with HTTPS." />
      </Steps>
      <GuideHeading>Reading the list</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li><strong>Running / Stopped</strong>: what PM2 or Docker reports now (refreshed every 15 seconds).</li>
        <li><strong>The short code after the branch</strong> is the deployed commit; compare it with the newest one on GitHub.</li>
        <li><strong>Open to the internet</strong>: Docker publishes a port past the firewall. The app's page says how to fix it.</li>
      </ul>
      <GuideHeading>Other apps and folders</GuideHeading>
      <p>
        Apps started by hand (PM2, Docker Compose, a systemd service) and every folder in <code>/var/www</code> and{" "}
        <code>/srv</code>, with the account that owns each and its Git branch. The panel only reads them. A PM2 app shows up
        only while it runs; a stopped one appears as its folder if that is in <code>/var/www</code> or <code>/srv</code>.
      </p>
    </HelpGuide>
  );
}

/** Adding an app: what each of the first three fields means. */
export function NewAppGuide() {
  return (
    <HelpGuide title="Need help? Finding the repository address and choosing the account">
      <Steps>
        <Step title="On GitHub, open the repository, press the green Code button and copy the address:">
          <Output>{"SSH:   git@github.com:you/shop.git\nHTTPS: https://github.com/you/shop.git"}</Output>
          <Note>
            Prefer SSH for a private repository: the panel makes a key that can only read this one repository. HTTPS is easiest for a
            public one. GitLab and Bitbucket have the same Clone button.
          </Note>
        </Step>
        <Step title="Runs as: pick the account that will own the files and run the app. The list is this server's accounts; yours is picked first.">
          <Note>
            Your admin account is fine for most servers. For a separate account just for apps (like deploy), create it on the server first,
            then reload this page:
          </Note>
          <Command text="sudo adduser deploy" />
        </Step>
        <Step title="The name becomes the folder /var/www/<name> and the PM2 process or Compose project name. It can't be changed later." />
      </Steps>
      <Warning>
        Never run apps as root. If the app has a security hole, an attacker gets only what its account can reach, not the whole
        server.
      </Warning>
    </HelpGuide>
  );
}

/** Checking an unknown Git server's fingerprint before trusting it. */
export function HostKeyGuide({ host }: { host: string }) {
  return (
    <HelpGuide title="Need help? Checking the fingerprint">
      <p>
        The fingerprint proves the server you're talking to is really <strong>{host}</strong>. Get the real one from its owner (a
        page of their documentation, or your company's admin), never from the server itself. On the Git server, the admin can
        print it with:
      </p>
      <Command text="for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf $f; done" />
      <Output>{"256 SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU root@git (ED25519)"}</Output>
      <Warning>
        If the fingerprints don't match, stop: don't tick the box. Something between this server and {host} may be reading your
        code.
      </Warning>
    </HelpGuide>
  );
}

const DEPLOY_KEY_STEPS: Record<DeployKey["provider"], string> = {
  github: "On GitHub: the repository → Settings → Deploy keys → Add deploy key. Paste the key, name it after this server, leave \"Allow write access\" off, and press Add key.",
  gitlab: "On GitLab: the project → Settings → Repository → Deploy keys → Add new key. Paste the key, leave \"Grant write permissions\" off, and press Add key.",
  bitbucket: "On Bitbucket: the repository → Repository settings → Access keys → Add key. Paste the key and save.",
  other: "On your Git server, add the key as a read-only deploy key for this repository (ask its admin if you're not sure where).",
};

/** Adding the deploy key to the repository. */
export function DeployKeyGuide({ provider }: { provider: DeployKey["provider"] }) {
  return (
    <HelpGuide title="Need help? Adding the deploy key">
      <Steps>
        <Step title="Copy the public key above with its copy button. It is safe to share: only the server has the matching private key." />
        <Step title={DEPLOY_KEY_STEPS[provider]} />
        <Step title="Back here, press Test access. It should list the repository's branches." />
      </Steps>
      <GuideHeading>When the test fails</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li><strong>Permission denied (publickey)</strong>: the key isn't added yet, or was added to a different repository.</li>
        <li><strong>Repository not found</strong>: the address has a typo, or the key belongs to another repository. GitHub uses one deploy key per repository; the panel makes one per app.</li>
      </ul>
      <Note>The private key stays in the account's ~/.ssh/panel_&lt;app&gt; and never leaves the server.</Note>
    </HelpGuide>
  );
}

/** Making a read-only token for a private HTTPS repository. */
export function TokenGuide() {
  return (
    <HelpGuide title="Need help? Making an access token">
      <Steps>
        <Step title="GitHub: your picture → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token.">
          <Note>
            Repository access: Only select repositories → this one. Permissions: Contents → Read-only. Set an expiry date and
            remember to replace it (deploy again with the new token) before then.
          </Note>
        </Step>
        <Step title="GitLab: the project → Settings → Access tokens → Add new token, role Reporter, scope read_repository." />
        <Step title="Paste it above and press Test access. The panel stores it where only the app's account can read it; it is never shown again." />
      </Steps>
      <Warning>Never use a token that can write or delete repositories: the server only needs to read this one.</Warning>
    </HelpGuide>
  );
}

/** The app's page: what each panel does, and the commands to look yourself. */
export function AppPageGuide({ app }: { app: AppSettings }) {
  const pm2 = app.runtime === "pm2";
  return (
    <HelpGuide title="Need help? Deploying, logs and when the app won't start">
      <Steps>
        <Step title="Deploy fetches the newest commit on the branch, installs, builds, runs the migration command, and restarts. If the app doesn't answer on its port within a minute, the previous version is put back." />
        <Step title="Create a site for it gives the app a domain with HTTPS: the port is filled in for you." />
        <Step title="Restart / Stop / Start control the running app without deploying." />
      </Steps>
      <GuideHeading>Look for yourself on the server</GuideHeading>
      <p>Log in as {app.user} (or run these with sudo -u {app.user} -i first):</p>
      {pm2 ? (
        <>
          <Command text="pm2 list" />
          <Output>{`│ 0  │ ${app.name}  │ fork │ 0  │ online │ 0%  │ 52.1mb │`}</Output>
          <Command text={`pm2 logs ${app.name} --lines 100`} />
        </>
      ) : (
        <>
          <Command text={`cd /var/www/${app.name} && docker compose --project-name ${app.name} ps`} />
          <Command text={`cd /var/www/${app.name} && docker compose --project-name ${app.name} logs --tail 100`} />
        </>
      )}
      <Command text={`curl -I http://127.0.0.1:${app.port}`} />
      <Note>Any HTTP answer (200, 301, 404) means the app is up. "Connection refused" means nothing listens on {app.port}.</Note>
      <GuideHeading>When a deploy is rolled back</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>Open the deploy in the Deploys list: the step that failed shows the command's output.</li>
        <li><strong>Didn't answer on port {app.port}</strong>: the app crashed at start (check Logs: often a missing .env value) or listens on another port.</li>
        <li><strong>Build failed</strong>: the same error you'd see running the build on your computer. Fix it, push, and deploy again.</li>
      </ul>
      <Warning>
        Migrations are not undone by a rollback: the old code runs against the new database. Write migrations that the previous
        version still works with (add columns, don't rename or drop them in the same release).
      </Warning>
    </HelpGuide>
  );
}

/** The .env file: format, and what happens on save. */
export function EnvGuide() {
  return (
    <HelpGuide title="Need help? The .env file">
      <p>One setting per line, as KEY=value. Lines starting with # are comments.</p>
      <Output>{"DATABASE_URL=postgresql://shop:secret@127.0.0.1:5432/shop\nSESSION_SECRET=a-long-random-string\n# Quote values with spaces:\nSITE_NAME=\"My shop\""}</Output>
      <Steps>
        <Step title="Make a random secret on the server:">
          <Command text="openssl rand -hex 32" />
        </Step>
        <Step title="Save, then press Deploy (or Restart): a running app keeps the old values until it restarts." />
      </Steps>
      <Note>
        PORT and NODE_ENV are set by the panel for PM2 apps. The file is readable only by the app's account; the last 10 versions
        are kept as backups on the server.
      </Note>
      <Warning>Never commit .env to Git: anyone who can read the repository would get your passwords.</Warning>
    </HelpGuide>
  );
}

/** Setting up the webhook on GitHub or GitLab. */
export function WebhookGuide({ url, branch }: { url: string; branch: string }) {
  return (
    <HelpGuide title="Need help? Deploying on every push">
      <Steps>
        <Step title="Press Turn on, and copy the Payload URL and the secret." />
        <Step title="GitHub: the repository → Settings → Webhooks → Add webhook.">
          <Output>{`Payload URL:   ${url}\nContent type:  application/json\nSecret:        (the secret)\nEvents:        Just the push event`}</Output>
        </Step>
        <Step title="GitLab: the project → Settings → Webhooks → Add new webhook. URL as above, Secret token: the secret, Trigger: Push events." />
        <Step title={`Push to ${branch}. GitHub's webhook page shows a green tick and the answer "Deploying"; the deploy appears in Deploys below.`} />
      </Steps>
      <GuideHeading>Answers you may see in Recent Deliveries</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li><strong>200 "Deploying …"</strong>: a deploy started.</li>
        <li><strong>200 "Received. It isn't a push"</strong>: GitHub's test ping. Normal right after adding the webhook.</li>
        <li><strong>200 "A push to refs/heads/… only"</strong>: a push to another branch; nothing happens.</li>
        <li><strong>200 "Already deployed"</strong> or <strong>"Not deployed: …"</strong>: nothing new, or something to fix first (the reason says what).</li>
        <li><strong>409</strong>: another change was running. Press Redeliver on GitHub, or Deploy here.</li>
        <li><strong>403</strong>: the secret doesn't match. Copy it again, or make a new one and update the webhook.</li>
        <li><strong>415</strong>: the content type isn't application/json. Edit the webhook and change it.</li>
      </ul>
      <Warning>
        The URL must be reachable from the internet. If you open the panel through an SSH tunnel or a private address, GitHub can't
        reach it: give the panel a domain first, or deploy with the button.
      </Warning>
    </HelpGuide>
  );
}
