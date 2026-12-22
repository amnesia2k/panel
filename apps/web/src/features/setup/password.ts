/** The helper's limits for a new account's password (recipes/inputs.go). */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

/** Letters and digits without look-alikes (0/O, 1/l/I), so it can be read out or retyped. */
const ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** 20 characters from 57 is about 117 bits: far past what can be guessed. */
const GENERATED_LENGTH = 20;

/** A random password from the browser's CSPRNG, without modulo bias. */
export function generatePassword(random: (bytes: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
  // The largest multiple of the alphabet size below 256: bytes above it are
  // redrawn, so every character is equally likely.
  const limit = 256 - (256 % ALPHABET.length);
  let out = "";
  while (out.length < GENERATED_LENGTH) {
    for (const byte of random(new Uint8Array(GENERATED_LENGTH))) {
      if (byte < limit && out.length < GENERATED_LENGTH) out += ALPHABET[byte % ALPHABET.length];
    }
  }
  return out;
}

export type Strength = "too-short" | "weak" | "fair" | "strong";

/**
 * A rough guide, not a guarantee: length counts most, mixed character kinds
 * a little, and a run of one character or a plain sequence counts against.
 */
export function passwordStrength(password: string): Strength {
  const length = [...password].length;
  if (length < PASSWORD_MIN) return "too-short";
  if (/^(.)\1+$/u.test(password) || /^(?:0123456789|1234567890|abcdefghijkl|qwertyuiop)/i.test(password)) return "weak";
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((pattern) => pattern.test(password)).length;
  if (length >= 20 || (length >= 16 && kinds >= 3)) return "strong";
  if (length >= 14 || kinds >= 3) return "fair";
  return "weak";
}
