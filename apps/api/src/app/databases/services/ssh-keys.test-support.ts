import { utils } from 'ssh2';

/** How to lock a test key with a passphrase, as ssh2 takes it. */
export interface LockedKeyOptions {
  passphrase: string;
  cipher: string;
  rounds: number;
}

/**
 * An ed25519 key for a test, which ssh2 can read back. About 1 in 300 of
 * the keys ssh2 makes has a public key starting with a zero byte, which it
 * drops, and then its own parser refuses the key ("Malformed OpenSSH
 * private key"). The panel never makes keys (it reads ones made by
 * ssh-keygen), so only the tests meet this; making another key keeps them
 * from failing at random.
 */
export function ed25519Key(locked?: LockedKeyOptions): {
  private: string;
  public: string;
} {
  for (;;) {
    const key = utils.generateKeyPairSync('ed25519', locked);
    if (!(utils.parseKey(key.private, locked?.passphrase) instanceof Error))
      return key;
  }
}
