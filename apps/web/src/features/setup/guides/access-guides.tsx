import { Command, GuideHeading, HelpGuide, Note, Output, PlatformTabs, Step, Steps, Warning } from "@/components/help/help-guide";
import { openTerminal } from "@/components/help/platform";
import { type GuideContext, valueOr } from "./guide-context";

/** Where to turn when SSH stops letting you in. */
function LockedOut() {
  return (
    <Note>
      Locked out anyway? Every VPS provider has a web console (often called VNC, Console or Rescue) in its control panel.
      It works without SSH: log in there as root or your admin user and undo the change from this panel's job page, or
      fix the file by hand.
    </Note>
  );
}

export function AdminUserGuide({ host, values }: GuideContext) {
  const user = valueOr(values, "username", "your-username");
  return (
    <HelpGuide title="Need help? What this does and what to do after">
      <p>
        Working as root means one typo can break the whole server, and attackers try root first. This makes an everyday
        account, <code>{user}</code>, that can still do anything by putting <code>sudo</code> in front of a command.
      </p>
      <GuideHeading>What it changes</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>Creates the account with a home folder (/home/{user}) and the password you set, or keeps an existing account.</li>
        <li>Adds it to the sudo group, so it can run admin commands with its own password.</li>
        <li>If you pasted an SSH key, puts it in /home/{user}/.ssh/authorized_keys.</li>
      </ul>
      <GuideHeading>After it finishes</GuideHeading>
      <Steps>
        <Step title={`Log in to this panel as ${user} with the password you set (in setup mode, root is logged out for you).`} />
        <Step title="Log in over SSH from your computer:">
          <Command text={`ssh ${user}@${host}`} />
          <Note>Type yes if asked about the fingerprint. Without a key it asks for the password; nothing shows while you type.</Note>
        </Step>
        <Step title="Check that sudo works. It asks for this account's password, then prints root:">
          <Command text="sudo whoami" />
          <Output>root</Output>
        </Step>
      </Steps>
      <Note>Keep the password in a password manager: the panel doesn't store it and can't show it again.</Note>
    </HelpGuide>
  );
}

export function SshHardeningGuide({ host, me }: GuideContext) {
  return (
    <HelpGuide title="Need help? How to do this safely">
      <p>
        Bots try thousands of passwords a day against every server on the internet, mostly for root. This turns off the
        two things they rely on. Each option checks first that you still have a way in.
      </p>
      <GuideHeading>Before you turn passwords off</GuideHeading>
      <Steps>
        <Step title="Make sure your admin user has an SSH key. If not, add one with the Admin user recipe (it has its own step-by-step guide)." />
        <Step title="Log in once with the key, from your computer. This forces a key login and fails if the key doesn't work:">
          <Command text={`ssh -o PreferredAuthentications=publickey ${me}@${host}`} />
          <Note>
            If it says <code>Permission denied (publickey)</code>, the key isn't set up: fix that first. If it logs you in,
            the panel has now seen your key login and allows the change.
          </Note>
        </Step>
        <Step title="Keep that SSH window open while you apply. An open session stays connected even if something goes wrong." />
        <Step title="Apply, then open a second terminal and log in again the same way to confirm." />
      </Steps>
      <GuideHeading>What changes for you</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <code>ssh root@{host}</code> is refused. Log in as {me} and use <code>sudo</code>, or <code>sudo -i</code> for a
          root shell.
        </li>
        <li>With passwords off, only computers whose key is on the server can log in. A new laptop needs its key added first.</li>
        <li>Your sudo password and the panel login are unchanged.</li>
      </ul>
      <LockedOut />
    </HelpGuide>
  );
}

export function SshPortGuide({ host, me, values }: GuideContext) {
  const port = valueOr(values, "port", "2222");
  return (
    <HelpGuide title="Need help? The full two-step process">
      <p>
        Moving SSH off port 22 doesn't stop a determined attacker, but it removes almost all of the automated noise from
        your logs. It is done in two applies, so there is never a moment when SSH isn't reachable.
      </p>
      <Warning>
        Many providers (AWS, Google Cloud, Azure, Oracle, Hetzner and DigitalOcean firewalls) filter traffic before it
        reaches the server. If yours does, allow TCP port {port} in the provider's control panel <strong>before step 2</strong>,
        or the new port will time out even though the server listens on it.
      </Warning>
      <PlatformTabs>
        {(platform) => (
          <Steps>
            <Step title={`First apply: enter ${port} as the port, leave "close the old port" off, preview, and apply.`}>
              <Note>SSH now listens on both 22 and {port}, and the server firewall lets {port} in. Nothing else changes yet.</Note>
            </Step>
            <Step title={`${openTerminal(platform)} Keep any SSH session you already have open, and log in on the new port:`}>
              <Command text={`ssh -p ${port} ${me}@${host}`} />
              <Note>
                Logged in? Go on. If it hangs and then says <code>Connection timed out</code>, a firewall in front of the
                server is blocking {port} (see the warning above). <code>Connection refused</code> means the first apply
                didn't finish: check its job page.
              </Note>
            </Step>
            <Step
              title={`Optional but handy: save the port so plain "ssh myserver" works. Add this to ${
                platform === "windows" ? "%USERPROFILE%\\.ssh\\config" : "~/.ssh/config"
              } (create the file if it doesn't exist):`}
            >
              <Command text={`Host myserver\n  HostName ${host}\n  User ${me}\n  Port ${port}`} />
              {platform === "windows" ? <Command label="Opens the file in Notepad:" text="notepad $env:USERPROFILE\.ssh\config" /> : null}
            </Step>
            <Step title={"Second apply: come back here, turn on \"close the old port\", preview and apply."}>
              <Note>
                The panel only allows it after it has seen a login on {port}. SSH then listens on {port} only, and port 22
                is closed in the firewall.
              </Note>
            </Step>
            <Step title="Check from your computer: the new port works and the old one doesn't.">
              <Command text={`ssh -p ${port} ${me}@${host}`} />
              <Command text={`ssh ${me}@${host}`} />
              <Note>The second one should fail with "Connection refused" or time out.</Note>
            </Step>
          </Steps>
        )}
      </PlatformTabs>
      <GuideHeading>Things that use SSH and need the new port too</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <code>scp</code> takes it with a capital P: <code>scp -P {port} file.txt {me}@{host}:</code>
        </li>
        <li>Deploy tools, CI pipelines (GitHub Actions secrets), SFTP apps such as FileZilla or WinSCP, and VS Code Remote-SSH.</li>
        <li>If you use fail2ban, it watches the SSH log, not a port, so it keeps working.</li>
      </ul>
      <LockedOut />
    </HelpGuide>
  );
}

export function FirewallGuide({ host }: GuideContext) {
  return (
    <HelpGuide title="Need help? What gets blocked, and opening more ports later">
      <p>
        UFW blocks every incoming connection except the ones you allow. Outgoing traffic (updates, API calls, emails)
        is not affected. Before it turns on, the panel lets in SSH and the panel's own port, so you stay connected.
      </p>
      <GuideHeading>Check it from the server</GuideHeading>
      <Command text="sudo ufw status verbose" />
      <Output>{"Status: active\nTo                Action      From\n22/tcp            LIMIT IN    Anywhere\n80/tcp            ALLOW IN    Anywhere\n443/tcp           ALLOW IN    Anywhere\n8443/tcp          ALLOW IN    Anywhere   (this panel)"}</Output>
      <GuideHeading>Open another port (for example an app on 3000)</GuideHeading>
      <Command text="sudo ufw allow 3000/tcp" />
      <Note>
        Usually you don't need to: put the app behind Nginx on 80/443 and keep its own port closed. To close a port
        again, list the rules with numbers and delete one:
      </Note>
      <Command text="sudo ufw status numbered" />
      <Command text="sudo ufw delete 4" />
      <Warning>
        Docker ignores UFW: a container started with <code>-p 3000:3000</code> is open to the internet even if UFW says
        3000 is closed. Publish container ports as <code>127.0.0.1:3000:3000</code> and reach them through Nginx.
      </Warning>
      <Note>
        Your VPS provider may also have its own firewall in front of the server. Both must allow a port for it to work
        from outside. Test from your computer with a browser at http://{host} once a site runs.
      </Note>
    </HelpGuide>
  );
}

export function Fail2banGuide() {
  return (
    <HelpGuide title="Need help? Seeing bans, and unbanning yourself">
      <p>
        fail2ban reads the SSH log. When one address fails to log in too many times within 10 minutes, it blocks that
        address for the ban time. Bots move on; a person who mistypes a password a few times is unaffected.
      </p>
      <GuideHeading>See who is banned</GuideHeading>
      <Command text="sudo fail2ban-client status sshd" />
      <Output>{"|- Currently failed: 3\n|- Total failed:     1290\n`- Actions\n   |- Currently banned: 12\n   `- Banned IP list:   203.0.113.7 198.51.100.20 ..."}</Output>
      <GuideHeading>If you banned yourself</GuideHeading>
      <Steps>
        <Step title="Wait for the ban time to pass, or connect from another network (a phone hotspot) or your provider's web console." />
        <Step title="Find your home address: search “what is my IP” in a browser on the banned network." />
        <Step title="Unban it:">
          <Command text="sudo fail2ban-client set sshd unbanip 203.0.113.7" />
        </Step>
      </Steps>
      <Note>Using SSH keys avoids this: key logins don't fail, so they never count towards a ban.</Note>
    </HelpGuide>
  );
}

export function DockerAccessGuide({ values }: GuideContext) {
  const user = valueOr(values, "username", "your-username");
  return (
    <HelpGuide title="Need help? Using docker without sudo">
      <Warning>
        Anyone in the docker group can start a container that mounts the whole disk, which is the same as being root. Only
        add admins.
      </Warning>
      <Note>
        Set up <strong>Docker</strong> first: installing it creates the docker group. Until then this recipe says it is
        blocked.
      </Note>
      <Steps>
        <Step title={`After applying, ${user} must log out of SSH and log back in: group changes only apply to new logins.`}>
          <Note>To use it in the current session without logging out, run:</Note>
          <Command text="newgrp docker" />
        </Step>
        <Step title="Check it works without sudo:">
          <Command text="docker ps" />
          <Note>
            A table header (CONTAINER ID, IMAGE…) means it works. <code>permission denied while trying to connect to the
            Docker daemon socket</code> means the session is older than the change: log out and in again.
          </Note>
        </Step>
      </Steps>
      <Note>Works with Docker from Docker's repository and with the distribution's docker.io package.</Note>
    </HelpGuide>
  );
}
