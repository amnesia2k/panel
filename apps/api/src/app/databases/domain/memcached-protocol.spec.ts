import {
  checkKey,
  getComplete,
  globMatch,
  MemcachedReplyError,
  parseGet,
  parseMetadump,
  parseStats,
  replyComplete,
} from './memcached-protocol';

const b = (text: string) => Buffer.from(text, 'utf8');

describe('memcached replies', () => {
  it('reads stats', () => {
    expect(
      parseStats(b('STAT pid 1\r\nSTAT curr_items 42\r\nEND\r\n')),
    ).toEqual({ pid: '1', curr_items: '42' });
  });

  it('reads values by their length, whatever they contain', () => {
    const reply = b(
      'VALUE k 0 9\r\nab\r\nEND\r\n\r\nVALUE j 5 1\r\nx\r\nEND\r\n',
    );
    expect(getComplete(reply)).toBe(true);
    const items = parseGet(reply);
    expect(items.map((i) => [i.key, i.flags, i.value.toString()])).toEqual([
      ['k', 0, 'ab\r\nEND\r\n'],
      ['j', 5, 'x'],
    ]);
    expect(getComplete(b('VALUE k 0 9\r\nab\r\nEND\r\n'))).toBe(false);
    expect(parseGet(b('END\r\n'))).toEqual([]);
  });

  it('reads a metadump as Memcached 1.6 writes it (OK first, bare \\n line ends)', () => {
    const reply = b(
      'OK\r\nkey=panel%3Ak exp=1798349705 la=1 cas=3 fetch=yes cls=1 size=71 flags=0 \nEND\r\n',
    );
    expect(replyComplete(reply, 'multi')).toBe(true);
    expect(parseMetadump(reply)).toEqual([
      { key: 'panel:k', exp: 1798349705, size: 71 },
    ]);
  });

  it('reads a metadump with URL-encoded keys', () => {
    const reply = b(
      'key=user%3A1 exp=-1 la=1 cas=2 fetch=no cls=1 size=63\r\nkey=a%20b exp=1700000000 la=1 cas=3 fetch=no cls=1 size=70\r\nEND\r\n',
    );
    expect(parseMetadump(reply)).toEqual([
      { key: 'user:1', exp: -1, size: 63 },
      { key: 'a b', exp: 1700000000, size: 70 },
    ]);
  });

  it('turns server errors into errors', () => {
    expect(replyComplete(b('CLIENT_ERROR bad command\r\n'), 'multi')).toBe(
      true,
    );
    expect(() =>
      parseMetadump(b('CLIENT_ERROR lru crawler disabled\r\n')),
    ).toThrow(MemcachedReplyError);
    expect(() => parseStats(b('ERROR\r\n'))).toThrow(MemcachedReplyError);
  });

  it('knows when a multi-line reply ends', () => {
    expect(replyComplete(b('STAT pid 1\r\n'), 'multi')).toBe(false);
    expect(replyComplete(b('STAT pid 1\r\nEND\r\n'), 'multi')).toBe(true);
    expect(replyComplete(b('STORED\r\n'), 'line')).toBe(true);
  });
});

describe('keys and patterns', () => {
  it('checks keys the way Memcached does', () => {
    expect(() => checkKey('ok:key')).not.toThrow();
    expect(() => checkKey('has space')).toThrow();
    expect(() => checkKey('x'.repeat(251))).toThrow();
    expect(() => checkKey('')).toThrow();
  });

  it('matches globs', () => {
    expect(globMatch('', 'anything')).toBe(true);
    expect(globMatch('user:*', 'user:1')).toBe(true);
    expect(globMatch('user:?', 'user:12')).toBe(false);
    expect(globMatch('a.b*', 'axb')).toBe(false);
  });
});
