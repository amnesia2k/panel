import { ChangeRefusedError, type KeyChange } from '../engines/data-change';
import { MemcachedEngine } from '../engines/memcached.engine';
import { buildKeyCommand, keysChanged, quoteArg } from './key-change';

const ref = (text: string) => Buffer.from(text, 'utf8').toString('base64');
const db = { database: 0 };

describe('buildKeyCommand', () => {
  it('builds each change as one command, previewed and audited without values', () => {
    const cases: Array<[KeyChange, string, string]> = [
      [
        {
          ...db,
          kind: 'key.set',
          ref: ref('user:1'),
          value: 'Ada',
          ttl: 'keep',
        },
        'SET user:1 Ada KEEPTTL',
        'SET ? ? ?',
      ],
      [
        { ...db, kind: 'key.set', ref: ref('k'), value: 'a b', ttl: 60 },
        'SET k "a b" EX 60',
        'SET ? ? ? ?',
      ],
      [
        { ...db, kind: 'key.set', ref: ref('k'), value: 'v', ttl: 'none' },
        'SET k v',
        'SET ? ?',
      ],
      [
        { ...db, kind: 'key.expire', ref: ref('k'), ttl: 'none' },
        'PERSIST k',
        'PERSIST ?',
      ],
      [
        { ...db, kind: 'key.expire', ref: ref('k'), ttl: 30 },
        'EXPIRE k 30',
        'EXPIRE ? ?',
      ],
      [
        { ...db, kind: 'key.rename', ref: ref('a'), newRef: ref('b') },
        'RENAMENX a b',
        'RENAMENX ? ?',
      ],
      [
        { ...db, kind: 'key.delete', refs: [ref('a'), ref('b'), ref('a')] },
        'DEL a b',
        'DEL ? ?',
      ],
      [
        {
          ...db,
          kind: 'key.hashSet',
          ref: ref('h'),
          field: 'name',
          value: '<b>x</b>',
        },
        'HSET h name <b>x</b>',
        'HSET ? ? ?',
      ],
      [
        { ...db, kind: 'key.hashDelete', ref: ref('h'), fields: ['a', 'b'] },
        'HDEL h a b',
        'HDEL ? ? ?',
      ],
      [
        { ...db, kind: 'key.listPush', ref: ref('l'), value: 'x', end: 'head' },
        'LPUSH l x',
        'LPUSH ? ?',
      ],
      [
        { ...db, kind: 'key.listSet', ref: ref('l'), index: -1, value: 'x' },
        'LSET l -1 x',
        'LSET ? ? ?',
      ],
      [
        { ...db, kind: 'key.setAdd', ref: ref('s'), members: ['a'] },
        'SADD s a',
        'SADD ? ?',
      ],
      [
        { ...db, kind: 'key.setRemove', ref: ref('s'), members: ['a'] },
        'SREM s a',
        'SREM ? ?',
      ],
      [
        { ...db, kind: 'key.zsetAdd', ref: ref('z'), member: 'm', score: 1.5 },
        'ZADD z CH 1.5 m',
        'ZADD ? ? ? ?',
      ],
      [
        { ...db, kind: 'key.zsetRemove', ref: ref('z'), members: ['m'] },
        'ZREM z m',
        'ZREM ? ?',
      ],
    ];
    for (const [change, statement, audited] of cases) {
      const built = buildKeyCommand(change);
      expect(built.statement).toBe(statement);
      expect(built.audited).toBe(audited);
      expect(built.destructive).toBe(false);
    }
  });

  it('keeps a key that is not UTF-8 as its bytes, and shows them escaped', () => {
    const bytes = Buffer.from([0xff, 0x41]);
    const built = buildKeyCommand({
      ...db,
      kind: 'key.delete',
      refs: [bytes.toString('base64')],
    });
    expect(built.argv[1]).toEqual(bytes);
    expect(built.statement).toBe('DEL "\\xffA"');
  });

  it('refuses changes that would do something else than asked', () => {
    const refused: KeyChange[] = [
      { ...db, kind: 'key.rename', ref: ref('a'), newRef: ref('a') },
      { ...db, kind: 'key.delete', refs: [] },
      { ...db, kind: 'key.expire', ref: ref('k'), ttl: 0 },
      { ...db, kind: 'key.expire', ref: ref('k'), ttl: 1.5 },
      { ...db, kind: 'key.set', ref: '', value: 'v', ttl: 'keep' },
      { ...db, kind: 'key.set', ref: 'not base64!', value: 'v', ttl: 'keep' },
      {
        ...db,
        kind: 'key.zsetAdd',
        ref: ref('z'),
        member: 'm',
        score: Number.NaN,
      },
    ];
    for (const change of refused) {
      expect(() => buildKeyCommand(change)).toThrow(ChangeRefusedError);
    }
  });

  it('cuts a long value in the preview and says by how much', () => {
    expect(quoteArg('x'.repeat(2005))).toBe(
      `"${'x'.repeat(2000)}" …(5 more characters)`,
    );
  });
});

describe('keysChanged', () => {
  it('counts keys, not items, and refuses a rename onto an existing key', () => {
    expect(keysChanged('reply', 2)).toBe(2);
    expect(keysChanged('nonzero', 3)).toBe(1);
    expect(keysChanged('nonzero', 0)).toBe(0);
    expect(keysChanged('one', 'OK')).toBe(1);
    expect(keysChanged('renamenx', 1)).toBe(1);
    expect(() => keysChanged('renamenx', 0)).toThrow(/already exists/);
  });
});

describe('Memcached changes', () => {
  const engine = new MemcachedEngine();

  it('sets and deletes, nothing else', () => {
    expect(
      engine.previewChange({
        ...db,
        kind: 'key.set',
        ref: ref('k'),
        value: 'v w',
        ttl: 60,
      }),
    ).toMatchObject({ statement: 'set k "v w" 60', audited: 'set ? ? ?' });
    expect(
      engine.previewChange({
        ...db,
        kind: 'key.delete',
        refs: [ref('a'), ref('b')],
      }),
    ).toMatchObject({
      statement: 'delete a\ndelete b',
      audited: 'delete ? (2 keys)',
    });
    expect(() =>
      engine.previewChange({
        ...db,
        kind: 'key.hashSet',
        ref: ref('h'),
        field: 'f',
        value: 'v',
      }),
    ).toThrow(ChangeRefusedError);
    expect(() =>
      engine.previewChange({
        ...db,
        kind: 'key.set',
        ref: ref('k'),
        value: 'v',
        ttl: 'keep',
      }),
    ).toThrow(/can't keep/);
    expect(() =>
      engine.previewChange({
        ...db,
        kind: 'key.set',
        ref: ref('k'),
        value: 'v',
        ttl: 40 * 24 * 3600,
      }),
    ).toThrow(/30 days/);
    expect(() =>
      engine.previewChange({
        ...db,
        kind: 'key.set',
        ref: ref('a b'),
        value: 'v',
        ttl: 'none',
      }),
    ).toThrow(ChangeRefusedError);
  });
});
