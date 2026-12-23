import { Command, HelpGuide, Note, Output, PlatformTabs, Step, Steps, Warning } from "@/components/help/help-guide";
import { openTerminal } from "@/components/help/platform";
import { serverHost } from "./guide-context";

interface SshKeyGuideProps {
  /** The username typed in the form, for the test login. */
  username?: string;
}

const PUB_FILE = { windows: "$env:USERPROFILE\\.ssh\\id_ed25519.pub", unix: "~/.ssh/id_ed25519.pub" } as const;

/** From "what is an SSH key" to a tested key login, for both kinds of computer. */
export function SshKeyGuide({ username }: SshKeyGuideProps) {
  const user = username?.trim() || "your-username";
  const host = serverHost();

  return (
    <HelpGuide title="Need help? How to get an SSH key, step by step">
      <p>
        An SSH key lets your computer log in to this server from a terminal (<code>ssh {user}@{host}</code>) without
        typing the account's password. A key is two files on your computer:
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <code>id_ed25519</code>: the <strong>private</strong> key. It never leaves your computer. Whoever has it can log
          in as you.
        </li>
        <li>
          <code>id_ed25519.pub</code>: the <strong>public</strong> key. Safe to share: it can only check that a login
          comes from your private key. This is the one you paste here.
        </li>
      </ul>
      <Note>Each computer you log in from gets its own key. You can add more keys later.</Note>

      <PlatformTabs>
        {(platform) => (
          <Steps>
            <Step title={openTerminal(platform)} />
            <Step title="Check whether this computer already has a key. Type or paste this, then press Enter:">
              <Command text={platform === "windows" ? `Get-Content ${PUB_FILE.windows}` : `cat ${PUB_FILE.unix}`} />
              <Note>If you have a key, it prints one long line like this. Skip to step 4:</Note>
              <Output>ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGx3...q9k my-laptop</Output>
              <Note>If you don't, it prints an error like one of these. Go to step 3:</Note>
              <Output>
                {platform === "windows"
                  ? "Get-Content : Cannot find path 'C:\\Users\\you\\.ssh\\id_ed25519.pub' because it does not exist."
                  : "cat: /Users/you/.ssh/id_ed25519.pub: No such file or directory"}
              </Output>
              <Note>
                Older keys may be called <code>id_rsa.pub</code> or <code>id_ecdsa.pub</code>: those work too. Check with{" "}
                <code>{platform === "windows" ? "Get-ChildItem $env:USERPROFILE\\.ssh" : "ls ~/.ssh"}</code>.
              </Note>
            </Step>
            <Step title="Make a key (only if step 2 said the file doesn't exist):">
              <Command text={'ssh-keygen -t ed25519 -C "my-laptop"'} />
              <Note>
                The text after <code>-C</code> is just a label so you can tell keys apart later. It asks three questions:
              </Note>
              <ul className="flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
                <li>
                  <em>Enter file in which to save the key</em>: press Enter to keep the suggested place.
                </li>
                <li>
                  <em>Enter passphrase</em>: a password for the key itself. Recommended: if your computer is lost, the key
                  is useless without it. You type it when you log in instead of the server's password. Press Enter for none.
                  Nothing shows while you type: that is normal.
                </li>
                <li>
                  <em>Enter same passphrase again</em>: type it again.
                </li>
              </ul>
              <Note>It ends with "Your public key has been saved in …id_ed25519.pub" and a little picture. Then run step 2 again to see the key.</Note>
              {platform === "windows" ? (
                <Note>
                  If PowerShell says ssh-keygen isn't recognised, turn on the OpenSSH client: Settings → System → Optional
                  features → Add a feature → OpenSSH Client. It comes with Windows 10 (1809+) and 11.
                </Note>
              ) : null}
            </Step>
            <Step title="Copy the public key:">
              <Command text={platform === "windows" ? `Get-Content ${PUB_FILE.windows} | Set-Clipboard` : `pbcopy < ${PUB_FILE.unix}`} />
              <Note>
                {platform === "windows"
                  ? "It prints nothing: the key is now on your clipboard."
                  : "That is for macOS, and it prints nothing: the key is now on your clipboard. On Linux, run the command from step 2 and select the whole line with the mouse."}
              </Note>
            </Step>
            <Step title="Paste it into the SSH public key box above (Ctrl+V, or Cmd+V on a Mac).">
              <Note>
                It must be the whole line, starting with <code>ssh-ed25519</code>, on one line. The panel checks it when
                you preview.
              </Note>
              <Warning>
                Never paste the file without <code>.pub</code>. If what you copied starts with{" "}
                <code>-----BEGIN OPENSSH PRIVATE KEY-----</code>, that is your private key: don't paste it anywhere.
              </Warning>
            </Step>
            <Step title="Preview changes, then apply. When the job finishes, test the login from the same computer:">
              <Command text={`ssh ${user}@${host}`} />
              <Note>The first time, ssh shows the server's fingerprint and asks whether to trust it:</Note>
              <Output>{"Are you sure you want to continue connecting (yes/no/[fingerprint])?"}</Output>
              <Note>
                Type <code>yes</code> and press Enter. If you set a passphrase it asks for that; it should not ask for the
                account's password. You're in when the prompt changes to <code>{user}@…</code>. Type <code>exit</code> to
                leave.
              </Note>
              <Note>
                Still asked for the password? The key on the server doesn't match this computer's key. Check that you
                pasted the <code>.pub</code> line from this computer, and that you typed the same username.
              </Note>
            </Step>
          </Steps>
        )}
      </PlatformTabs>

      <Note>
        Once that login works, the SSH hardening recipe can turn password logins off, which ends password guessing. The
        panel only allows it after it has seen a key login, so you can't lock yourself out.
      </Note>
    </HelpGuide>
  );
}
