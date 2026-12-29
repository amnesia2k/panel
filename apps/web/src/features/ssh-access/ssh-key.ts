/**
 * Checks a public key file in the browser, before anything is sent: the
 * walkthrough's upload refuses private keys, PuTTY files and files with
 * more than one key here, so a private key never leaves the computer. The
 * helper checks the key again (sshkey.go) and works out its own
 * fingerprint; these checks only help.
 */

/** The biggest file the upload reads: a 16384-bit RSA key is about 2.8 KiB. */
export const MAX_KEY_FILE_BYTES = 16 * 1024;

/** The key types the helper accepts (sshkey.go's sshKeyTypes). */
export const SSH_KEY_TYPES = [
  "ssh-ed25519",
  "ssh-rsa",
  "ecdsa-sha2-nistp256",
  "ecdsa-sha2-nistp384",
  "ecdsa-sha2-nistp521",
  "sk-ssh-ed25519@openssh.com",
  "sk-ecdsa-sha2-nistp256@openssh.com",
] as const;

/** What the helper allows in a key's label (sshkey.go's sshCommentPattern). */
const COMMENT_PATTERN = /^[A-Za-z0-9 @._+:()=,/-]{0,200}$/;

/** The helper's limit on one key line. */
const MAX_KEY_LINE = 8 * 1024;

export interface PublicKey {
  type: string;
  /** The base64 body. */
  body: string;
  comment: string;
  /** The one line to install: type, body and label. */
  line: string;
  /** True when it came from an RFC 4716 (---- BEGIN SSH2 PUBLIC KEY ----) file. */
  converted: boolean;
}

export type KeyCheck =
  | { kind: "ok"; key: PublicKey }
  | { kind: "private" }
  | { kind: "ppk" }
  | { kind: "several"; keys: PublicKey[] }
  | { kind: "invalid"; reason: string };

const PRIVATE_KEY = /-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY-----/;
const PUTTY_KEY = /^PuTTY-User-Key-File-\d+:/m;
const RFC4716_BLOCK = /---- BEGIN SSH2 PUBLIC KEY ----([\s\S]*?)---- END SSH2 PUBLIC KEY ----/g;

/** Checks what was picked, dropped or pasted. */
export function checkPublicKey(text: string): KeyCheck {
  if (PRIVATE_KEY.test(text)) return { kind: "private" };
  if (PUTTY_KEY.test(text)) return { kind: "ppk" };
  const trimmed = text.trim();
  if (trimmed === "") return { kind: "invalid", reason: "The file is empty." };

  const keys: PublicKey[] = [];
  const rfc = [...trimmed.matchAll(RFC4716_BLOCK)];
  if (rfc.length > 0) {
    for (const block of rfc) {
      const key = fromRfc4716(block[1] ?? "");
      if (typeof key === "string") return { kind: "invalid", reason: key };
      keys.push(key);
    }
  } else {
    for (const raw of trimmed.split(/\r?\n/)) {
      const line = raw.trim();
      if (line === "" || line.startsWith("#")) continue;
      const key = parseKeyLine(line);
      if (typeof key === "string") return { kind: "invalid", reason: key };
      keys.push(key);
    }
  }
  if (keys.length === 0) return { kind: "invalid", reason: "There is no public key in it." };
  if (keys.length > 1) return { kind: "several", keys };
  return { kind: "ok", key: keys[0] as PublicKey };
}

function parseKeyLine(line: string): PublicKey | string {
  if (line.length > MAX_KEY_LINE) return "The line is too long for a public key.";
  const fields = line.split(/\s+/);
  const [type = "", body = ""] = fields;
  if (!(SSH_KEY_TYPES as readonly string[]).includes(type)) {
    if (fields.some((f) => (SSH_KEY_TYPES as readonly string[]).includes(f))) {
      return "The line starts with options (like command= or from=). Upload the .pub file as ssh-keygen wrote it.";
    }
    return "This doesn't look like a public key. It should start with ssh-ed25519, ssh-rsa or ecdsa-sha2-.";
  }
  const comment = fields.slice(2).join(" ");
  return makeKey(type, body, comment, false);
}

/** The headers (Comment: "...") and base64 lines of one RFC 4716 block. */
function fromRfc4716(inner: string): PublicKey | string {
  const lines = inner.split(/\r?\n/).map((l) => l.trim());
  let comment = "";
  const body: string[] = [];
  let continued = false;
  for (const line of lines) {
    if (line === "") continue;
    // A header ends with a backslash when it goes on to the next line.
    if (continued || /^[A-Za-z0-9-]+:/.test(line)) {
      const header = /^Comment:\s*(.*)$/i.exec(line);
      if (header && !continued) comment = (header[1] ?? "").replace(/\\$/, "").replace(/^"|"$/g, "").trim();
      continued = line.endsWith("\\");
      continue;
    }
    body.push(line);
  }
  const base64 = body.join("");
  const type = blobType(base64);
  if (!type) return "The key inside the SSH2 block isn't valid.";
  return makeKey(type, base64, comment, true);
}

function makeKey(type: string, body: string, comment: string, converted: boolean): PublicKey | string {
  if (blobType(body) !== type) return "The key's body doesn't match its type, so it was cut or changed when copied.";
  if (!COMMENT_PATTERN.test(comment)) {
    return "The key's label has characters the server doesn't accept. Make the key again with a plain label: ssh-keygen -C \"my-laptop\".";
  }
  const line = comment === "" ? `${type} ${body}` : `${type} ${body} ${comment}`;
  return { type, body, comment, line, converted };
}

function decodeBase64(body: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) return undefined;
  try {
    return Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  } catch {
    return undefined;
  }
}

/** The algorithm a key's body names (its first length-prefixed string). */
function blobType(body: string): string | undefined {
  const blob = decodeBase64(body);
  if (!blob || blob.length < 4) return undefined;
  const length = ((blob[0] ?? 0) << 24) | ((blob[1] ?? 0) << 16) | ((blob[2] ?? 0) << 8) | (blob[3] ?? 0);
  if (length <= 0 || length + 4 > blob.length) return undefined;
  const type = String.fromCharCode(...blob.slice(4, 4 + length));
  return (SSH_KEY_TYPES as readonly string[]).includes(type) ? type : undefined;
}

/**
 * The key's SHA256 fingerprint as ssh-keygen -lf prints it: "SHA256:" and
 * the base64 of the hash of the decoded body, without padding.
 */
export async function keyFingerprint(key: Pick<PublicKey, "body">): Promise<string> {
  const blob = decodeBase64(key.body);
  if (!blob) throw new Error("not a public key");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", blob));
  return `SHA256:${btoa(String.fromCharCode(...digest)).replace(/=+$/, "")}`;
}

/** The type as ssh-keygen -lf shows it, in brackets after the label. */
export function keyTypeLabel(type: string): string {
  if (type.includes("ed25519")) return "ED25519";
  if (type.includes("ecdsa")) return "ECDSA";
  if (type === "ssh-rsa") return "RSA";
  return type;
}
