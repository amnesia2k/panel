import { createHash, createPublicKey, verify } from 'node:crypto';
import { DriverPackError } from './driver-packs';

/** A SHA-256 as SHA256SUMS writes it. */
const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Checks SHA256SUMS against its detached Ed25519 signature, exactly as the
 * installer does (`openssl pkeyutl -verify -rawin`, install.sh
 * verify_signature): a pure Ed25519 signature over the file's bytes.
 * Returns the checked list of file → SHA-256; throws (refused) otherwise.
 */
export function verifySums(
  sums: Buffer,
  signature: Buffer,
  publicKeyPem: string,
): Map<string, string> {
  let ok: boolean;
  try {
    ok = verify(null, sums, createPublicKey(publicKeyPem), signature);
  } catch {
    ok = false;
  }
  if (!ok) {
    throw new DriverPackError(
      'refused',
      "The release's SHA256SUMS signature doesn't verify with the panel's release key, so nothing from it was installed.",
    );
  }
  return parseSums(sums.toString('utf8'));
}

/** `<sha256>  <name>` (or `<sha256> *<name>`) per line, as sha256sum writes it. */
export function parseSums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split('\n')) {
    const match = /^([0-9a-fA-F]{64}) [ *](\S+)$/.exec(line.trim());
    if (match?.[1] && match[2]) sums.set(match[2], match[1].toLowerCase());
  }
  return sums;
}

/** Throws (refused) unless `data` is the file SHA256SUMS lists under `name`. */
export function checkListed(
  sums: Map<string, string>,
  name: string,
  data: Buffer,
): void {
  const expected = sums.get(name);
  if (!expected || !SHA256_HEX.test(expected)) {
    throw new DriverPackError(
      'refused',
      `${name} isn't listed in the release's signed SHA256SUMS, so it wasn't installed.`,
    );
  }
  const actual = createHash('sha256').update(data).digest('hex');
  if (actual !== expected) {
    throw new DriverPackError(
      'refused',
      `${name} doesn't match the release's signed checksum, so it wasn't installed. It may have been damaged on the way; try again.`,
    );
  }
}
