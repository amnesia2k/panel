/** The computer someone sets their key up on; the walkthrough's tabs. */
export type Computer = "windows" | "mac" | "linux";

export const COMPUTERS: readonly { id: Computer; label: string }[] = [
  { id: "windows", label: "Windows" },
  { id: "mac", label: "macOS" },
  { id: "linux", label: "Linux" },
];

/** Picks the tab from the browser's own report; people can switch it. */
export function detectComputer(userAgent: string): Computer {
  if (/windows/i.test(userAgent)) return "windows";
  if (/mac os x|macintosh/i.test(userAgent)) return "mac";
  return "linux";
}

/** The default key name, or one per server (see the guide on key files). */
export function keyFileName(perServer: boolean, server: string): string {
  return perServer ? `id_ed25519_${safeName(server)}` : "id_ed25519";
}

/** A server name as it can appear in a file name and a Host line. */
export function safeName(server: string): string {
  return server.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^-+|-+$/g, "") || "server";
}

/** Where the private key lives, as each system's shell writes it. */
export function keyPath(computer: Computer, fileName: string): string {
  return computer === "windows" ? `$env:USERPROFILE\\.ssh\\${fileName}` : `~/.ssh/${fileName}`;
}

/**
 * The same path in an ssh config file. ssh reads ~ there on every system,
 * Windows included, and doesn't read PowerShell's $env.
 */
export function configKeyPath(fileName: string): string {
  return `~/.ssh/${fileName}`;
}

/** `ssh-keygen` with the label and file filled in. */
export function keygenCommand(computer: Computer, label: string, fileName: string): string {
  return `ssh-keygen -t ed25519 -C "${label.replace(/"/g, "")}" -f ${keyPath(computer, fileName)}`;
}

/** Lists the .ssh folder, to see whether a key is already there. */
export function listKeysCommand(computer: Computer): string {
  return computer === "windows" ? "Get-ChildItem $env:USERPROFILE\\.ssh" : "ls -l ~/.ssh";
}

/** Loads the key into the agent, so the passphrase is typed once a session. */
export function agentCommands(computer: Computer, fileName: string): string[] {
  const path = keyPath(computer, fileName);
  if (computer === "windows") {
    return ["Set-Service ssh-agent -StartupType Automatic; Start-Service ssh-agent", `ssh-add ${path}`];
  }
  if (computer === "mac") return [`ssh-add --apple-use-keychain ${path}`];
  return [`ssh-add ${path}`];
}

/** Shows the key's fingerprint, to compare with the panel's. */
export function fingerprintCommand(computer: Computer, fileName: string): string {
  return `ssh-keygen -lf ${keyPath(computer, fileName)}.pub`;
}

/** The default SSH port: -p is only needed for another. */
const DEFAULT_SSH_PORT = 22;

export interface Login {
  user: string;
  host: string;
  port: number;
  /** Only for a key that isn't the default id_ed25519. */
  fileName?: string;
}

/** The ssh command to log in with, -p and -i only when needed. */
export function sshCommand(computer: Computer, login: Login): string {
  const parts = ["ssh"];
  if (login.port !== DEFAULT_SSH_PORT) parts.push("-p", String(login.port));
  if (login.fileName && login.fileName !== "id_ed25519") parts.push("-i", keyPath(computer, login.fileName));
  parts.push(`${login.user}@${login.host}`);
  return parts.join(" ");
}

/**
 * A ~/.ssh/config block, so `ssh <name>` is enough. IdentitiesOnly stops
 * ssh offering every key it has, which servers count as failed attempts
 * ("Too many authentication failures").
 */
export function hostBlock(name: string, login: Login): string {
  const lines = [
    `Host ${safeName(name)}`,
    `    HostName ${login.host}`,
    `    User ${login.user}`,
    `    Port ${login.port}`,
    `    IdentityFile ${configKeyPath(login.fileName ?? "id_ed25519")}`,
    "    IdentitiesOnly yes",
  ];
  return lines.join("\n") + "\n";
}

/** Opens ~/.ssh/config in a plain editor. */
export function openConfigCommand(computer: Computer): string {
  if (computer === "windows") return "notepad $env:USERPROFILE\\.ssh\\config";
  if (computer === "mac") return "touch ~/.ssh/config && open -e ~/.ssh/config";
  return "nano ~/.ssh/config";
}
