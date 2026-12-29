import { Command, GuideHeading, HelpGuide, Note, Output, Step, Steps, Warning } from "@/components/help/help-guide";
import type { Computer } from "../ssh-commands";
import { keyPath } from "../ssh-commands";

/** The page's own guide: what SSH access is for, in a few lines. */
export function SshAccessGuide() {
  return (
    <HelpGuide title="Need help? What this page does">
      <p>
        It walks you through what you would type to set up an SSH key: make the key on your computer, upload the public
        half here, log in with it, and only then turn password login off for your account if you want to.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>The browser reads your .pub file itself and refuses a private key before anything is sent.</li>
        <li>Adding, removing and password changes each show a preview first and ask for your password.</li>
        <li>Every change can be undone from Server setup › History.</li>
      </ul>
    </HelpGuide>
  );
}

/** The passphrase and the agent, for screens 3 and 4. */
export function PassphraseGuide({ computer, fileName }: { computer: Computer; fileName: string }) {
  return (
    <HelpGuide title="Need help? The passphrase and the agent">
      <p>
        The passphrase is a password for the key file on your computer. It is never sent to the server, and nobody can
        reset it for you: if you forget it, make a new key and add that one.
      </p>
      <Command label="Change it later (it asks for the old one first):" text={`ssh-keygen -p -f ${keyPath(computer, fileName)}`} />
      <p>
        An empty passphrase works, but then anyone who copies the file can log in as you. The agent keeps the unlocked key
        in memory, so you type the passphrase once a session instead of on every login.
      </p>
      {computer === "windows" ? (
        <Note>On Windows, starting the agent service needs PowerShell opened as administrator (right-click › Run as administrator). ssh-add itself doesn't.</Note>
      ) : null}
      {computer === "mac" ? <Note>--apple-use-keychain keeps the passphrase in your macOS keychain, so it survives a restart.</Note> : null}
    </HelpGuide>
  );
}

/** One key per computer or per server, and why IdentitiesOnly matters. */
export function KeyFilesGuide() {
  return (
    <HelpGuide title="Need help? One key per computer, or one per server?">
      <p>
        <strong>One key per computer</strong> (the default id_ed25519) is simplest: add the same .pub file to every server
        you use. <strong>One key per server</strong> (id_ed25519_web-1) means a lost or leaked key only opens one server.
      </p>
      <p>
        With several keys, add a Host block to ~/.ssh/config (the builder below). <code>IdentitiesOnly yes</code> makes
        ssh offer only that key. Without it ssh tries every key it has, and the server counts each one as a failed
        attempt: after a few you get "Too many authentication failures" before the right key is tried.
      </p>
    </HelpGuide>
  );
}

/** "I lost my computer or my key": not locked out for good. */
export function LostKeyGuide() {
  return (
    <HelpGuide title="I lost my computer or my key">
      <p>You are not locked out for good. Any one of these gets you back in:</p>
      <Steps>
        <Step title="This panel: log in here as usual. The panel login doesn't go through SSH, so you can add a new key or turn password login back on from this page." />
        <Step title="Your provider's web console (DigitalOcean, Hetzner, AWS…). It isn't SSH, so the SSH settings don't affect it. Log in with your account's password." />
        <Step title="Reset the root password from the provider's dashboard, or boot its rescue mode, if you don't know the password either." />
        <Step title="Another key that is already on the server (a second computer)." />
      </Steps>
      <GuideHeading>Then</GuideHeading>
      <Steps>
        <Step title="Make a new key on your new computer and add it here." />
        <Step title="Remove the old key from the keys list, so whoever has the old computer can't use it." />
      </Steps>
      <GuideHeading>Next time</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>Add a second device's key (another computer, or a password manager that works as an SSH agent).</li>
        <li>Keep a password on your admin account, so the provider's console still works.</li>
      </ul>
    </HelpGuide>
  );
}

/** What to check when the login doesn't work. */
export function TroubleshootingGuide({ computer, login }: { computer: Computer; login: string }) {
  return (
    <HelpGuide title="Need help? The login doesn't work">
      <GuideHeading>Permission denied (publickey)</GuideHeading>
      <p>The server didn't accept any key ssh offered. Run it with -v to see which keys it tried:</p>
      <Command text={login.replace(/^ssh /, "ssh -v ")} />
      <Note>Look for "Offering public key: …". If your key isn't listed, add -i with its path, or the Host block below.</Note>
      <GuideHeading>Too many authentication failures</GuideHeading>
      <p>ssh offered too many other keys first. Add <code>IdentitiesOnly yes</code> (the config builder below does).</p>
      <GuideHeading>REMOTE HOST IDENTIFICATION HAS CHANGED</GuideHeading>
      <p>
        Expected after the server was rebuilt or reinstalled: it has new host keys. Compare them with the fingerprints on
        this page first; if they match, forget the old one:
      </p>
      <Command text="ssh-keygen -R <this server's address>" />
      <Warning>If you didn't rebuild the server and the fingerprints don't match, don't connect: something is in between.</Warning>
      {computer === "windows" ? (
        <>
          <GuideHeading>UNPROTECTED PRIVATE KEY FILE</GuideHeading>
          <p>Windows gave other accounts access to the key file. Give it back to you only:</p>
          <Command text={`icacls ${keyPath(computer, "id_ed25519")} /inheritance:r /grant:r "$($env:USERNAME):(R)"`} />
        </>
      ) : (
        <>
          <GuideHeading>Bad permissions</GuideHeading>
          <p>ssh refuses a key file others can read:</p>
          <Command text="chmod 700 ~/.ssh && chmod 600 ~/.ssh/id_*" />
          <Note>Only your private key files: the .pub files may stay readable.</Note>
        </>
      )}
      <GuideHeading>On the server</GuideHeading>
      <p>The panel sets ~/.ssh to 0700 and authorized_keys to 0600, owned by the account. If you changed them by hand, sshd ignores the file. In an SSH session that still works:</p>
      <Output>ls -ld ~/.ssh ~/.ssh/authorized_keys</Output>
    </HelpGuide>
  );
}

/** Before turning password login off: what still works. */
export function PasswordLoginGuide() {
  return (
    <HelpGuide title="Need help? Password login per account">
      <p>
        Each account can follow the server's own setting, or have password login allowed or not allowed whatever the
        server says. sshd decides; the panel only shows what <code>sshd -T</code> answers.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>Not allowed needs a key on the account. For an admin, a login with that key in the last 7 days too.</li>
        <li>Allowed needs a password the account can log in with. Use a long one: bots guess SSH passwords all day.</li>
        <li>The panel refuses any change that would leave no admin able to SSH in.</li>
      </ul>
      <Warning>
        Turning passwords off doesn't lock you out of this panel: the panel login goes through HTTPS, not SSH. If your key
        stops working, come back here and allow password login again.
      </Warning>
    </HelpGuide>
  );
}
