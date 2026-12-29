import { DatabaseSync } from 'node:sqlite';
import { HttpException } from '@nestjs/common';
import { migrate } from '../../../db/database';
import { MIGRATIONS } from '../../../db/migrations';
import { SqliteFilePinsRepository } from '../repositories/sqlite-file-pins.repository';
import {
  FilePinsService,
  MAX_PINS_PER_ACCOUNT,
  normalizePinPath,
} from './file-pins.service';

function setup() {
  const db = new DatabaseSync(':memory:');
  migrate(db, MIGRATIONS);
  return new FilePinsService(new SqliteFilePinsRepository(db));
}

describe('FilePinsService', () => {
  it('keeps each account its own pins, once each', () => {
    const pins = setup();
    pins.add('alice', '/var/www/shop/');
    pins.add('alice', '/var/www/shop');
    pins.add('bob', '/etc/nginx');
    expect(pins.list('alice').map((p) => p.path)).toEqual(['/var/www/shop']);
    expect(pins.list('bob').map((p) => p.path)).toEqual(['/etc/nginx']);
    expect(pins.remove('alice', '/var/www/shop')).toEqual([]);
  });

  it('stops at the limit', () => {
    const pins = setup();
    for (let i = 0; i < MAX_PINS_PER_ACCOUNT; i++) pins.add('alice', `/srv/${i}`);
    expect(() => pins.add('alice', '/srv/one-more')).toThrow(HttpException);
    // Pinning one already there is still fine.
    expect(() => pins.add('alice', '/srv/0')).not.toThrow();
  });

  it('spells a folder one way', () => {
    expect(normalizePinPath('/')).toBe('/');
    expect(normalizePinPath('//var//www/')).toBe('/var/www');
  });
});
