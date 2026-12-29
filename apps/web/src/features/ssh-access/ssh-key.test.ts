import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkPublicKey, keyFingerprint, type KeyCheck, type PublicKey } from "./ssh-key";

// Made with ssh-keygen; each fingerprint is what `ssh-keygen -lf` printed.
const ED25519 = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDk/F0RZwWbP4cwhbjREvTYpsCMMqrMeSTYBu0tHm9wN alice@laptop";
const ED25519_FP = "SHA256:noJ1jPogtAPYYqY9h6mFoSI0VbtqC0K53efLv5d9aKI";
const RSA =
  "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQCwG2b4QMgDg3AKSHnefGmCIXzvEB5SSmJBtVQtEInQ3/hO+W3U+DojPTQNLj+P/MxJtZVTvVngxJ/KBhmFAnF/8msXGk5E994oFG6BZvkmwbyUTWUtdGmtsIxJ+FtW2M+uBiC2M3k+QD8NA/EyWbhc7AGgVE353QgaHs1gME1e15PnGYDEBK/gOywpuEXfd8Sr0LW0OyNNLDMlI4dfSYp56wNBu8ZVtER7WKFdLMFqtoR/W3mURzujz3DDov/i/Qs5HoeZ+ixxFAoAyffq2TN5xi6ewCIH9iLcp9AaoJuSfG3MOyql5teFOBW5dwXf/n3PT3PWLlt5dkA5miHexSmkznesGUqrkra/ZMDkm4qiH0LNkG4qHcV9bBrup46w62k87ZtVSDzNQmDxjc6q+WgaA1C6InF1VMkeduDEARQut/RJdMXtG3l0A8aB2qZ5p56CXAIfgBueBQdWwsgMzfQg0fyfSNs8RwQ5aId7fOVgDdOEszUxumIO1dZs0TPSTiU= alice@laptop";
const RSA_FP = "SHA256:e/BjH/q7pEjISfW6jHnSnJ4eeDLCE9MsSP2KOp9Y2ok";
const ECDSA =
  "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBOWV3hE+MnqotomXAHzUGFr/XXTT4IMt4T1cGQIv9Aze3jxomNbcnp2tmua9HYWle3znP1l9QK3+te+/NxxVuOk= alice@laptop";
const ECDSA_FP = "SHA256:uy5U280uS8ESl3o4rkNjlhYZbjjZamlaO6JQW42M/ho";

// ssh-keygen -e -f id_rsa.pub (the comment header changed to a plain one).
const RSA_RFC4716 = `---- BEGIN SSH2 PUBLIC KEY ----
Comment: "alice@laptop"
AAAAB3NzaC1yc2EAAAADAQABAAABgQCwG2b4QMgDg3AKSHnefGmCIXzvEB5SSmJBtVQtEI
nQ3/hO+W3U+DojPTQNLj+P/MxJtZVTvVngxJ/KBhmFAnF/8msXGk5E994oFG6BZvkmwbyU
TWUtdGmtsIxJ+FtW2M+uBiC2M3k+QD8NA/EyWbhc7AGgVE353QgaHs1gME1e15PnGYDEBK
/gOywpuEXfd8Sr0LW0OyNNLDMlI4dfSYp56wNBu8ZVtER7WKFdLMFqtoR/W3mURzujz3DD
ov/i/Qs5HoeZ+ixxFAoAyffq2TN5xi6ewCIH9iLcp9AaoJuSfG3MOyql5teFOBW5dwXf/n
3PT3PWLlt5dkA5miHexSmkznesGUqrkra/ZMDkm4qiH0LNkG4qHcV9bBrup46w62k87ZtV
SDzNQmDxjc6q+WgaA1C6InF1VMkeduDEARQut/RJdMXtG3l0A8aB2qZ5p56CXAIfgBueBQ
dWwsgMzfQg0fyfSNs8RwQ5aId7fOVgDdOEszUxumIO1dZs0TPSTiU=
---- END SSH2 PUBLIC KEY ----
`;

// The shape of a private key file, cut short: never a real key in the repository.
const PRIVATE = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ\n-----END OPENSSH PRIVATE KEY-----\n";
const PPK = "PuTTY-User-Key-File-3: ssh-ed25519\nEncryption: none\nComment: eddsa-key-20260101\nPublic-Lines: 2\n";

function okKey(check: KeyCheck): PublicKey {
  if (check.kind !== "ok") throw new Error(`expected a key, got ${check.kind}`);
  return check.key;
}

describe("checkPublicKey", () => {
  it.each([
    [ED25519, ED25519_FP],
    [RSA, RSA_FP],
    [ECDSA, ECDSA_FP],
  ])("works out the fingerprint ssh-keygen -lf prints", async (line, fingerprint) => {
    const key = okKey(checkPublicKey(`${line}\n`));
    expect(key.line).toBe(line);
    expect(await keyFingerprint(key)).toBe(fingerprint);
  });

  it("refuses private keys and PuTTY files", () => {
    expect(checkPublicKey(PRIVATE).kind).toBe("private");
    expect(checkPublicKey("-----BEGIN RSA PRIVATE KEY-----\nMIIE\n").kind).toBe("private");
    expect(checkPublicKey("-----BEGIN PRIVATE KEY-----\nMIIE\n").kind).toBe("private");
    expect(checkPublicKey(PPK).kind).toBe("ppk");
  });

  it("asks which key when a file holds several", () => {
    const check = checkPublicKey(`${ED25519}\n# old\n${RSA}\n`);
    expect(check.kind).toBe("several");
    expect(check.kind === "several" ? check.keys.map((k) => k.type) : []).toEqual(["ssh-ed25519", "ssh-rsa"]);
  });

  it("converts an RFC 4716 key to one line", async () => {
    const key = okKey(checkPublicKey(RSA_RFC4716));
    expect(key.converted).toBe(true);
    expect(key.line).toBe(RSA);
    expect(await keyFingerprint(key)).toBe(RSA_FP);
  });

  it("refuses what isn't one clean key", () => {
    expect(checkPublicKey("").kind).toBe("invalid");
    expect(checkPublicKey("hello world").kind).toBe("invalid");
    expect(checkPublicKey(`command="ls" ${ED25519}`).kind).toBe("invalid");
    // A body cut short when copied no longer names its type.
    expect(checkPublicKey("ssh-ed25519 AAAAC3NzaC1 alice").kind).toBe("invalid");
    // The type and body disagree.
    expect(checkPublicKey(ED25519.replace("ssh-ed25519", "ssh-rsa")).kind).toBe("invalid");
    expect(checkPublicKey(`${ED25519.replace("alice@laptop", "alice's <laptop>")}`).kind).toBe("invalid");
  });
});

describe("the upload", () => {
  // The checks run before anything leaves the browser: the upload itself
  // has no way to send a request, only the install page after it does.
  it("never talks to the server", () => {
    const source = readFileSync(fileURLToPath(new URL("./components/key-upload.tsx", import.meta.url)), "utf8");
    expect(source).not.toMatch(/@\/lib\/api|fetch\(|axios|-api"|-hooks"/);
  });
});
