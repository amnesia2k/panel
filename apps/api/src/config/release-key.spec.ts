import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_RELEASE_URL, RELEASE_PUBKEY_PEM } from './release-key';

/**
 * The API checks driver packs with the key the installer checks releases
 * with. A rotated key changed in one place only would make every pack
 * refused (or, worse, trusted by a key the installer no longer uses).
 */
describe('release key', () => {
  const installer = readFileSync(
    join(__dirname, '..', '..', '..', '..', 'installer', 'install.sh'),
    'utf8',
  );

  it('is the key in install.sh', () => {
    const match = /DEFAULT_RELEASE_PUBKEY_PEM="(-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----)"/.exec(
      installer,
    );
    expect(match?.[1]).toBe(RELEASE_PUBKEY_PEM);
  });

  it('downloads from the release URL in install.sh', () => {
    expect(installer).toContain(
      `readonly DEFAULT_RELEASE_URL="${DEFAULT_RELEASE_URL}"`,
    );
  });
});
