import { Command, HelpGuide, Note, Warning } from "@/components/help/help-guide";
import { valueOr, type GuideContext } from "./guide-context";

/** ssh-key-add: one line added to the account's authorized_keys. */
export function SshKeyAddGuide({ host, values }: GuideContext) {
  const user = valueOr(values, "username", "your-username");
  return (
    <HelpGuide title="Need help? What adding a key does">
      <p>
        It adds the key as one line to /home/{user}/.ssh/authorized_keys. The folder becomes 0700 and the file 0600, both
        owned by {user}, or sshd ignores them. Other keys stay as they are; a key that is already there changes nothing.
      </p>
      <Command label="Then log in from the computer the key came from:" text={`ssh ${user}@${host}`} />
      <Note>SSH access (Server setup › Access) walks you through making a key, and checks the login for you.</Note>
    </HelpGuide>
  );
}

/** ssh-key-remove: one line out, the rest kept. */
export function SshKeyRemoveGuide({ values }: GuideContext) {
  const user = valueOr(values, "username", "the account");
  return (
    <HelpGuide title="Need help? What removing a key does">
      <p>
        The file is backed up, then only that key's line goes; every other line stays byte for byte. The computer with that
        key can no longer log in as {user}. Undo puts the line back.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>A key Panel didn't add needs the account name typed: someone put it there on purpose.</li>
        <li>The last key of an account without password login is refused, unless you turn password login on in the same change.</li>
      </ul>
      <Warning>Removing a key someone used today cuts that computer off. Check the warning in the preview first.</Warning>
    </HelpGuide>
  );
}

/** ssh-password-login: one account's Match block. */
export function SshPasswordLoginGuide({ values }: GuideContext) {
  const user = valueOr(values, "username", "the account");
  return (
    <HelpGuide title="Need help? Password login for one account">
      <p>
        The choice goes into /etc/ssh/sshd_config.d/99-panel-users.conf as a <code>Match User {user}</code> block, closed with{" "}
        <code>Match all</code>. sshd checks it (<code>sshd -t</code>), reloads (open sessions stay), and the panel asks{" "}
        <code>sshd -T</code> for every listed account and one that isn't. Any wrong answer puts the old file back.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>Not allowed needs a key; for an admin, a login with it in the last 7 days.</li>
        <li>Allowed needs a password {user} can log in with, and is best with fail2ban and a rate-limited SSH port.</li>
      </ul>
      <Warning>
        Turning password login off doesn't lock you out of this panel: the panel login goes through HTTPS, not SSH. If keys
        stop working, come back and allow password login again.
      </Warning>
    </HelpGuide>
  );
}
