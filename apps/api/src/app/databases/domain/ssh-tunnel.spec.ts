import { NetworkRefusedError } from './network-guard';
import {
  checkPrivateKeyText,
  checkTunnelTargetAddress,
  checkTunnelTargetName,
  fingerprintOf,
  fingerprintOfPublicKeyLine,
  isFingerprint,
  isPlainHostname,
  parseGetentHosts,
  sameFingerprint,
} from './ssh-tunnel';

describe('host key fingerprints', () => {
  // The fingerprint `ssh-keygen -lf` prints is the SHA-256 of the key blob,
  // base64 without padding: the same blob gives the same text here.
  const blob = Buffer.from('an ssh key blob');
  const line = `ssh-ed25519 ${blob.toString('base64')} root@jump`;

  it('match the form ssh-keygen -lf prints', () => {
    const fingerprint = fingerprintOf(blob);
    expect(fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
    expect(isFingerprint(fingerprint)).toBe(true);
    expect(fingerprintOfPublicKeyLine(line)).toBe(fingerprint);
  });

  it('compare exactly', () => {
    const fingerprint = fingerprintOf(blob);
    expect(sameFingerprint(fingerprint, fingerprint)).toBe(true);
    expect(sameFingerprint(fingerprint, fingerprintOf(Buffer.from('x')))).toBe(
      false,
    );
    expect(sameFingerprint(fingerprint, '')).toBe(false);
  });
});

describe('the network guard behind a jump host', () => {
  it("allows the jump host's own private and loopback addresses", () => {
    expect(checkTunnelTargetAddress('10.0.0.5')).toBe('10.0.0.5');
    expect(checkTunnelTargetAddress('127.0.0.1')).toBe('127.0.0.1');
    expect(checkTunnelTargetAddress('::ffff:192.168.1.4')).toBe('192.168.1.4');
  });

  it("never its cloud's metadata service, by address or by name", () => {
    expect(() => checkTunnelTargetAddress('169.254.169.254')).toThrow(
      NetworkRefusedError,
    );
    expect(() => checkTunnelTargetAddress('fd00:ec2::254')).toThrow(/metadata/);
    expect(() => checkTunnelTargetName('metadata.google.internal')).toThrow(
      /metadata/,
    );
    expect(() => checkTunnelTargetName('169.254.169.254')).toThrow(/metadata/);
  });

  it('refuses addresses no database listens on, and names that are options', () => {
    expect(() => checkTunnelTargetAddress('169.254.10.1')).toThrow();
    expect(() => checkTunnelTargetAddress('0.0.0.0')).toThrow();
    expect(() => checkTunnelTargetName('-oProxyCommand=x')).toThrow();
    expect(isPlainHostname('db-1.internal')).toBe(true);
    expect(isPlainHostname('db;rm -rf /')).toBe(false);
  });
});

describe('parseGetentHosts', () => {
  it('reads every address, and ignores lines that are not getent', () => {
    expect(
      parseGetentHosts(
        'Welcome to the jump host!\n10.0.0.5        db.internal\nfd12::5  db.internal\n10.0.0.5 again\n',
      ),
    ).toEqual(['10.0.0.5', 'fd12::5']);
    expect(parseGetentHosts('')).toEqual([]);
  });
});

describe('checkPrivateKeyText', () => {
  it('turns away a public key with the reason', () => {
    expect(() => checkPrivateKeyText('ssh-ed25519 AAAA me@laptop')).toThrow(
      /public key/,
    );
    expect(() => checkPrivateKeyText('hello')).toThrow(/BEGIN/);
    expect(() =>
      checkPrivateKeyText(
        '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----',
      ),
    ).not.toThrow();
  });
});
