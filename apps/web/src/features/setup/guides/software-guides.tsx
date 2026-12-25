import { Command, GuideHeading, HelpGuide, Note, Output, Step, Steps, Warning } from "@/components/help/help-guide";
import { type GuideContext, valueOr } from "./guide-context";

export function NodeGuide({ host, values }: GuideContext) {
  const user = valueOr(values, "user", "your-username");
  const version = valueOr(values, "version", "26");
  return (
    <HelpGuide title="Need help? Using Node.js after it's installed">
      <p>
        Node.js is installed with nvm (Node Version Manager) in /home/{user}/.nvm, for {user} only. Each user can have
        several versions and switch between them, which a system-wide install can't do.
      </p>
      <Steps>
        <Step title={`Log in as ${user} (a new login, so the shell loads nvm):`}>
          <Command text={`ssh ${user}@${host}`} />
        </Step>
        <Step title="Check the versions:">
          <Command text="node --version && npm --version" />
          <Output>{`v${version}.x.x\n11.x.x`}</Output>
          <Note>
            <code>node: command not found</code> means the shell started before nvm was installed: log out and in again.
          </Note>
        </Step>
        <Step title="Need another version for one app? Install it next to this one:">
          <Command text="nvm install 22" />
          <Command text="nvm use 22" />
          <Note>
            <code>nvm ls</code> lists them, and <code>nvm alias default 22</code> changes the version new logins get. Put a
            <code>.nvmrc</code> file with the version number in an app's folder, and <code>nvm use</code> there picks it.
          </Note>
        </Step>
      </Steps>
      <GuideHeading>Good to know</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          Don't run node or npm with sudo: root doesn't have this nvm, so <code>sudo npm</code> fails or finds another Node.
          Apps run as {user}.
        </li>
        <li>
          Scripts and cron jobs don't load nvm by themselves. Start them with <code>. ~/.nvm/nvm.sh &&</code>, or use the
          full path from <code>which node</code>.
        </li>
        <li>To keep an app running after you log out and after a restart, set up PM2 next.</li>
      </ul>
    </HelpGuide>
  );
}

export function Pm2Guide({ host, values }: GuideContext) {
  const user = valueOr(values, "user", "your-username");
  return (
    <HelpGuide title="Need help? Running an app with PM2">
      <p>
        PM2 starts your Node.js apps in the background, restarts them when they crash, and keeps their logs. This recipe
        also starts PM2 at boot as {user} (the pm2-{user} service), so your apps come back after a restart.
      </p>
      <Steps>
        <Step title={`Log in as ${user} and go to your app's folder:`}>
          <Command text={`ssh ${user}@${host}`} />
          <Command text="cd /var/www/my-app" />
        </Step>
        <Step title="Start the app. Pick the line that matches how you start it today:">
          <Command label="An npm start script:" text="pm2 start npm --name my-app -- start" />
          <Command label="A built file:" text="pm2 start dist/main.js --name my-app" />
          <Command label="An ecosystem.config.js in the folder:" text="pm2 start ecosystem.config.js" />
        </Step>
        <Step title="Check it is online:">
          <Command text="pm2 ls" />
          <Note>
            The status should read <code>online</code>. <code>errored</code> or a restart count that keeps growing means
            it crashes on start: read the logs below.
          </Note>
        </Step>
        <Step title="Save the list. This is the step people forget: at boot PM2 starts what was saved, nothing else.">
          <Command text="pm2 save" />
        </Step>
      </Steps>
      <GuideHeading>Everyday commands</GuideHeading>
      <Command label="Logs (Ctrl+C to stop watching):" text="pm2 logs my-app" />
      <Command label="After a deploy:" text="pm2 restart my-app" />
      <Command label="Remove it (then pm2 save again):" text="pm2 delete my-app" />
      <Note>
        Logs are rotated (pm2-logrotate), so they won't fill the disk. Have the app listen on 127.0.0.1 and put Nginx in
        front of it for a domain and HTTPS.
      </Note>
      <Warning>Don't use sudo pm2: that starts a second PM2 as root, which the boot service doesn't know about.</Warning>
    </HelpGuide>
  );
}

export function GoGuide({ values }: GuideContext) {
  const version = valueOr(values, "version", "");
  return (
    <HelpGuide title="Need help? Using Go after it's installed">
      <p>
        Go is installed in /usr/local/go for every user, and /etc/profile.d/panel-go.sh puts it on the PATH at login.
      </p>
      <Steps>
        <Step title="Log out and back in (PATH changes only apply to new logins), then check:">
          <Command text="go version" />
          <Output>{`go version go${version || "1.x.x"} linux/amd64`}</Output>
        </Step>
        <Step title="Build an app in its folder:">
          <Command text="go build -o app ." />
        </Step>
      </Steps>
      <Note>
        Downloaded modules go in ~/go of the user who builds. Run the binary with systemd, Docker or PM2
        (<code>pm2 start ./app --name my-app</code>) to keep it running. Picking a newer version here later replaces this
        one; undo brings the old one back.
      </Note>
    </HelpGuide>
  );
}

export function PythonGuide() {
  return (
    <HelpGuide title="Need help? Installing packages the right way">
      <p>
        Debian and Ubuntu protect their own Python: <code>pip install</code> outside a virtual environment stops with
        “externally-managed-environment”. Give each app its own environment instead:
      </p>
      <Steps>
        <Step title="In the app's folder, make the environment once:">
          <Command text="python3 -m venv .venv" />
        </Step>
        <Step title="Install the app's packages into it:">
          <Command text=".venv/bin/pip install -r requirements.txt" />
        </Step>
        <Step title="Run the app with that environment's Python:">
          <Command text=".venv/bin/python app.py" />
          <Note>
            Or <code>source .venv/bin/activate</code> first, then plain <code>python</code> and <code>pip</code> use it
            until you type <code>deactivate</code>.
          </Note>
        </Step>
      </Steps>
      <Note>Packages with C code (psycopg2, mysqlclient, some ML libraries) need the Build tools recipe.</Note>
    </HelpGuide>
  );
}

export function DockerGuide() {
  return (
    <HelpGuide title="Need help? Docker already set up, checking it, and ports">
      <GuideHeading>“Already set up on this server”</GuideHeading>
      <p>
        Docker was installed before the panel, in any of its forms: Docker's own packages (docker-ce), the distribution's
        docker.io, or the snap. The panel counts that as done and leaves it alone. You don't need this recipe. Docker
        from the distribution is fine and gets security updates from it. Keep it, especially if containers run here.
      </p>
      <Note>
        On docker.io and want Docker's own packages? Use “Switch to Docker's own packages”, just below this step. It
        stops your containers, swaps Docker and starts them again.
      </Note>
      <Warning>
        Don't remove docker.io on a server in use: every container stops at once and stays down until Docker is
        installed again. Images, volumes and containers stay on disk (in /var/lib/docker), but there is downtime and old{" "}
        <code>docker-compose</code> commands stop working.
      </Warning>
      <GuideHeading>After installing</GuideHeading>
      <Command label="Check the engine and Compose:" text="sudo docker version && sudo docker compose version" />
      <Command label="Run a test container (it prints “Hello from Docker!” and exits):" text="sudo docker run --rm hello-world" />
      <Note>To drop the sudo, use the Docker without sudo recipe.</Note>
      <GuideHeading>Ports</GuideHeading>
      <p>
        Docker opens published ports in the firewall itself, past UFW. Publish on 127.0.0.1 and put Nginx in front:
      </p>
      <Command label="In compose.yaml:" text={'ports:\n  - "127.0.0.1:3000:3000"'} />
      <Note>
        The log cap applies to containers created after it is set. Recreate older ones (<code>docker compose up -d
        --force-recreate</code>) to cap their logs too.
      </Note>
    </HelpGuide>
  );
}

export function DockerSwitchGuide() {
  return (
    <HelpGuide title="Need help? What the switch does, before you start, and if something goes wrong">
      <p>
        Your server runs the distribution's Docker (docker.io). This swaps it for Docker's own packages: newer releases,
        the current <code>docker compose</code> and Buildx, and the commands in Docker's docs. docker.io is fine too, so
        switching is optional.
      </p>
      <Steps>
        <Step title="The panel downloads Docker's packages while everything still runs. If that fails, nothing has changed." />
        <Step title="It writes down which containers are running, then stops them (each gets 30 seconds to shut down)." />
        <Step title="It removes docker.io, but not your images, volumes, networks or /etc/docker." />
        <Step title="It installs Docker Engine and Compose from Docker's repository and starts Docker." />
        <Step title="It starts the same containers again." />
      </Steps>
      <Warning>
        Your containers are down for a minute or two. Do it at a quiet time, and take a snapshot of the server at your
        host first if you can.
      </Warning>
      <GuideHeading>Before you start</GuideHeading>
      <Command label="See what's running (these are the ones that start again):" text="sudo docker ps" />
      <Command
        label="Find scripts that use the old docker-compose command (with a dash):"
        text="grep -rn 'docker-compose ' /var/www ~/*.sh 2>/dev/null"
      />
      <Note>Change those to docker compose, with a space. The dashed command goes away with docker.io.</Note>
      <GuideHeading>If something goes wrong</GuideHeading>
      <p>
        If Docker's packages fail to install, the panel puts docker.io back and starts your containers again. If a
        container doesn't come back, the job log says which one:
      </p>
      <Command label="Start it again:" text="sudo docker start <name>" />
      <Command label="Or, for a Compose app, from its folder:" text="sudo docker compose up -d" />
      <Note>
        The list of containers that were running is also saved as running-containers.txt in the job's folder under
        /var/lib/panel/job-backups.
      </Note>
    </HelpGuide>
  );
}

export function BuildToolsGuide() {
  return (
    <HelpGuide title="Need help? When you need this">
      <p>
        Some packages ship C or C++ code that is compiled when you install them: for example bcrypt for npm, and
        psycopg2 or mysqlclient for pip. Without a compiler they fail with errors mentioning <code>gcc</code>,{" "}
        <code>make</code> or <code>node-gyp</code>.
      </p>
      <Note>
        This installs build-essential (gcc, g++, make), pkg-config and the OpenSSL headers. Nothing to do afterwards: run
        the failed install again.
      </Note>
      <Note>
        Some packages need one more header package, named in their error. The common ones: <code>Python.h</code> missing →{" "}
        <code>sudo apt install python3-dev</code>; <code>pg_config</code> missing → <code>sudo apt install libpq-dev</code>;{" "}
        <code>mysql_config</code> missing → <code>sudo apt install libmariadb-dev</code>.
      </Note>
    </HelpGuide>
  );
}

export function EssentialsGuide() {
  return (
    <HelpGuide title="Need help? What the extras are for">
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li><code>curl</code>, <code>git</code>, <code>unzip</code>, <code>ca-certificates</code>: downloads, cloning code, archives, and trusting HTTPS sites. Always installed.</li>
        <li><code>htop</code>: a live view of CPU, memory and processes. Run it, press q to quit.</li>
        <li><code>jq</code>: reads and filters JSON in scripts.</li>
        <li><code>tmux</code>: keeps a terminal running after you disconnect. Start with <code>tmux</code>, leave with Ctrl+B then D, come back with <code>tmux attach</code>.</li>
        <li><code>ncdu</code>: finds what fills the disk. Try <code>sudo ncdu /</code>.</li>
        <li><code>rsync</code>: copies folders between computers, sending only what changed.</li>
        <li><code>vim</code>: a terminal text editor. <code>nano</code>, the simpler one, is already there.</li>
        <li>
          <code>neovim</code>: a modern vim, started with <code>nvim</code>. Ubuntu 22.04 ships an older version than
          24.04 and Debian 13.
        </li>
      </ul>
      <Note>Tools already installed are left as they are. To see or change one tool at a time, open Tools in the sidebar.</Note>
    </HelpGuide>
  );
}

export function WebServerGuide({ host }: GuideContext) {
  return (
    <HelpGuide title="Need help? Checking Nginx, and getting HTTPS">
      <Steps>
        <Step title={`Open http://${host} in a browser. A “Welcome to nginx!” page means it works.`}>
          <Note>
            It doesn't load? Allow web traffic: the Firewall recipe's web option, and your provider's firewall if it has
            one (ports 80 and 443).
          </Note>
        </Step>
        <Step title="Point your domain at this server: at your domain registrar, add an A record for the domain (and www) with this server's IP address. It can take minutes to a few hours to spread." />
        <Step title="Get a free HTTPS certificate once the domain points here. Sites in this panel will do it for you; until then:">
          <Command text="sudo certbot --nginx -d example.com -d www.example.com" />
          <Note>Certbot renews certificates by itself before they expire.</Note>
        </Step>
      </Steps>
      <GuideHeading>Useful commands</GuideHeading>
      <Command label="Check the configuration (do this before every reload):" text="sudo nginx -t" />
      <Command label="Apply configuration changes without dropping visitors:" text="sudo systemctl reload nginx" />
      <Command label="Watch errors:" text="sudo tail -f /var/log/nginx/error.log" />
    </HelpGuide>
  );
}
