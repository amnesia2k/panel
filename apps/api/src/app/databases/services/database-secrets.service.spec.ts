import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  chmodSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PanelConfig } from '../../../config/panel-config.validation';
import {
  DatabaseSecretsService,
  SECRETS_KEY_FILE,
  SecretsKeyError,
} from './database-secrets.service';

describe('DatabaseSecretsService', () => {
  let dir: string;
  const make = () =>
    new DatabaseSecretsService({
      storage: { data_dir: dir },
    } as unknown as PanelConfig);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'panel-secrets-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('round-trips and never stores the plain text', () => {
    const secrets = make();
    const sealed = secrets.encrypt('hunter2');
    expect(sealed).toMatch(/^v1:/);
    expect(sealed).not.toContain('hunter2');
    expect(secrets.decrypt(sealed)).toBe('hunter2');
    // A fresh IV each time.
    expect(secrets.encrypt('hunter2')).not.toBe(sealed);
  });

  it('keeps an empty password empty', () => {
    expect(make().encrypt('')).toBe('');
    expect(make().decrypt('')).toBe('');
  });

  it('creates a 32-byte key and reuses it across instances', () => {
    const sealed = make().encrypt('x');
    const key = readFileSync(join(dir, SECRETS_KEY_FILE));
    expect(key).toHaveLength(32);
    expect(make().decrypt(sealed)).toBe('x');
  });

  if (process.platform !== 'win32') {
    it('creates the key as 0600 and tightens a looser one', () => {
      make().encrypt('x');
      const path = join(dir, SECRETS_KEY_FILE);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      chmodSync(path, 0o644);
      make().encrypt('y');
      expect(statSync(path).mode & 0o777).toBe(0o600);
    });
  }

  it('refuses a damaged key or a tampered ciphertext', () => {
    const sealed = make().encrypt('x');
    const tampered = `${sealed.slice(0, -4)}AAAA`;
    expect(() => make().decrypt(tampered)).toThrow(SecretsKeyError);
    writeFileSync(join(dir, SECRETS_KEY_FILE), 'short');
    expect(() => make().decrypt(sealed)).toThrow(SecretsKeyError);
  });
});
