import { Command, Note, Output } from "@/components/help/help-guide";
import { TextField } from "@/components/ui/text-field";
import { agentCommands, keygenCommand, listKeysCommand, type Computer } from "../ssh-commands";
import { KeyFilesGuide, PassphraseGuide } from "./ssh-access-guides";

/** Which terminal to open on each computer. */
const TERMINAL: Record<Computer, string> = {
  windows: "Open PowerShell: press the Windows key, type PowerShell, press Enter. Windows 10 and 11 already include OpenSSH, so you don't need PuTTY.",
  mac: "Open Terminal: press Cmd+Space, type Terminal, press Enter.",
  linux: "Open a terminal: Ctrl+Alt+T on most desktops.",
};

/** What `ls ~/.ssh` shows on a computer that has a key. */
const LISTING: Record<Computer, string> = {
  windows: "Mode   Length Name\n-a---     411 id_ed25519\n-a---     103 id_ed25519.pub\n-a---     828 known_hosts",
  mac: "-rw-------  1 you  staff  411 Mar  1 14:02 id_ed25519\n-rw-r--r--  1 you  staff  103 Mar  1 14:02 id_ed25519.pub",
  linux: "-rw------- 1 you you 411 Mar  1 14:02 id_ed25519\n-rw-r--r-- 1 you you 103 Mar  1 14:02 id_ed25519.pub",
};

const KEYGEN_OUTPUT = `Generating public/private ed25519 key pair.
Enter passphrase (empty for no passphrase):
Enter same passphrase again:
Your identification has been saved in …/id_ed25519
Your public key has been saved in …/id_ed25519.pub
The key fingerprint is:
SHA256:noJ1jPogtAPYYqY9h6mFoSI0VbtqC0K53efLv5d9aKI alice@web-1
The key's randomart image is:
+--[ED25519 256]--+
|      .o+*=.     |
|       ...       |
+----[SHA256]-----+`;

interface WalkthroughProps {
  computer: Computer;
  label: string;
  onLabel: (label: string) => void;
  perServer: boolean;
  onPerServer: (perServer: boolean) => void;
  fileName: string;
}

/** Screens 1 to 4: the terminal, an existing key, a new key, the agent. */
export function Walkthrough({ computer, label, onLabel, perServer, onPerServer, fileName }: WalkthroughProps) {
  return (
    <ol className="flex list-decimal flex-col gap-6 pl-5 text-sm marker:text-muted-foreground">
      <li className="flex flex-col gap-2">
        <span className="font-medium">Open a terminal on your computer</span>
        <p>{TERMINAL[computer]}</p>
      </li>

      <li className="flex flex-col gap-2">
        <span className="font-medium">Check for a key you already have</span>
        <Command text={listKeysCommand(computer)} />
        <Note>If you see these two files, you have a key: skip to step 5. id_ed25519 is private and never leaves your computer; id_ed25519.pub is public, the only one the panel wants. Older id_rsa.pub and id_ecdsa.pub keys work too.</Note>
        <Output>{LISTING[computer]}</Output>
        <Note>"Cannot find path" or "No such file or directory" means there is no key yet: go on to step 3.</Note>
      </li>

      <li className="flex flex-col gap-3">
        <span className="font-medium">Make a key</span>
        <TextField label="Label" value={label} onChange={(event) => onLabel(event.target.value)} hint="Only for you, to tell keys apart later." className="max-w-sm" />
        <fieldset className="flex flex-col gap-1.5">
          <legend className="text-sm font-medium">File name</legend>
          <label className="flex items-center gap-2">
            <input type="radio" checked={!perServer} onChange={() => onPerServer(false)} />
            id_ed25519: one key for this computer
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" checked={perServer} onChange={() => onPerServer(true)} />
            {fileName.startsWith("id_ed25519_") ? fileName : "id_ed25519_<server>"}: one key for this server
          </label>
          <KeyFilesGuide />
        </fieldset>
        <Command text={keygenCommand(computer, label, fileName)} />
        <Note>
          It asks for a passphrase twice: a password for the key file, never sent to the server, and it can't be reset if
          you forget it. Press Enter twice for none. When it worked, it prints the fingerprint and a picture:
        </Note>
        <Output>{KEYGEN_OUTPUT}</Output>
        <Note>"already exists. Overwrite (y/n)?" means you have a key with that name: answer n and use it, or pick the other file name.</Note>
        <PassphraseGuide computer={computer} fileName={fileName} />
      </li>

      <li className="flex flex-col gap-2">
        <span className="font-medium">Type the passphrase once a session (optional)</span>
        {agentCommands(computer, fileName).map((command) => (
          <Command key={command} text={command} />
        ))}
        <Note>Skip this if your key has no passphrase.</Note>
      </li>
    </ol>
  );
}
