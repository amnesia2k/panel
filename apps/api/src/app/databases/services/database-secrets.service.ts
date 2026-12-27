import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { PANEL_CONFIG } from '../../../config/panel-config.module';
import type { PanelConfig } from '../../../config/panel-config.validation';

/** Inside storage.data_dir, beside panel.db but never in it. */
export const SECRETS_KEY_FILE = 'database-secrets.key';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** Ciphertext version prefix, so the format can change later. */
const VERSION = 'v1';
/** Only the panel account may read the key. */
const KEY_MODE = 0o600;

export class SecretsKeyError extends Error {
  override readonly name = 'SecretsKeyError';
}

/**
 * Encrypts saved database passwords (AES-256-GCM). The key is a file next
 * to the panel's database, not in it: a copy of panel.db alone (a backup,
 * a support bundle) doesn't give away the logins. The key is made on first
 * use, so upgrading needs no installer change.
 */
@Injectable()
export class DatabaseSecretsService {
  private readonly logger = new Logger(DatabaseSecretsService.name);
  private key?: Buffer;

  constructor(@Inject(PANEL_CONFIG) private readonly config: PanelConfig) {}

  private keyPath(): string {
    return join(this.config.storage.data_dir, SECRETS_KEY_FILE);
  }

  private loadKey(): Buffer {
    if (this.key) return this.key;
    const path = this.keyPath();
    let key: Buffer;
    try {
      key = readFileSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new SecretsKeyError(
          "The panel couldn't read its key for saved database passwords.",
        );
      }
      mkdirSync(this.config.storage.data_dir, { recursive: true, mode: 0o700 });
      key = randomBytes(KEY_BYTES);
      // wx: never overwrite a key another process just wrote, or every
      // saved password would become unreadable.
      try {
        writeFileSync(path, key, { mode: KEY_MODE, flag: 'wx' });
      } catch {
        key = readFileSync(path);
      }
    }
    if (key.length !== KEY_BYTES) {
      throw new SecretsKeyError(
        `The key for saved database passwords (${SECRETS_KEY_FILE}) is damaged. Restore it from a backup, or delete it and enter the passwords again.`,
      );
    }
    this.tightenMode(path);
    this.key = key;
    return key;
  }

  /** A key someone made readable by others is put back to 0600 (POSIX only). */
  private tightenMode(path: string): void {
    if (process.platform === 'win32') return;
    const mode = statSync(path).mode & 0o777;
    if ((mode & 0o077) !== 0) {
      chmodSync(path, KEY_MODE);
      this.logger.warn(
        `${SECRETS_KEY_FILE} was readable by other accounts; set back to 0600.`,
      );
    }
  }

  encrypt(plain: string): string {
    if (plain === '') return '';
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.loadKey(), iv);
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return `${VERSION}:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')}`;
  }

  decrypt(ciphertext: string): string {
    if (ciphertext === '') return '';
    const [version, payload] = ciphertext.split(':', 2);
    if (version !== VERSION || !payload) {
      throw new SecretsKeyError(
        "A saved database password couldn't be read. Enter it again.",
      );
    }
    const raw = Buffer.from(payload, 'base64');
    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.loadKey(),
        raw.subarray(0, IV_BYTES),
      );
      decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
      return Buffer.concat([
        decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      throw new SecretsKeyError(
        "A saved database password couldn't be decrypted (the key changed). Enter it again.",
      );
    }
  }
}
