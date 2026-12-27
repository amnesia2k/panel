import {
  bytesToText,
  keyFromBytes,
  keyFromRef,
  splitCommandLine,
} from './key-value-engine';

describe('splitCommandLine', () => {
  it('splits like redis-cli, with quotes and escapes', () => {
    expect(splitCommandLine('SET  user:1 "Ada Lovelace"')).toEqual([
      'SET',
      'user:1',
      'Ada Lovelace',
    ]);
    expect(splitCommandLine("HSET h f 'it is'")).toEqual([
      'HSET',
      'h',
      'f',
      'it is',
    ]);
    expect(splitCommandLine('SET k "a\\nb\\x41"')).toEqual([
      'SET',
      'k',
      'a\nbA',
    ]);
    expect(splitCommandLine('SET k ""')).toEqual(['SET', 'k', '']);
    expect(splitCommandLine('   ')).toEqual([]);
  });

  it('refuses an unclosed quote', () => {
    expect(() => splitCommandLine('SET k "open')).toThrow('quote');
  });
});

describe('keys as bytes', () => {
  it('round-trips a key through its ref, binary or not', () => {
    const text = keyFromBytes(Buffer.from('user:1'));
    expect(text).toEqual({
      name: 'user:1',
      ref: Buffer.from('user:1').toString('base64'),
      binary: false,
    });
    const raw = Buffer.from([0xff, 0x00, 0x41]);
    const binary = keyFromBytes(raw);
    expect(binary.binary).toBe(true);
    expect(keyFromRef(binary.ref).equals(raw)).toBe(true);
  });

  it("shows values that aren't UTF-8 as base64", () => {
    expect(bytesToText(Buffer.from('héllo'))).toEqual({
      text: 'héllo',
      binary: false,
    });
    expect(bytesToText(Buffer.from([0xc3, 0x28]))).toEqual({
      text: 'wyg=',
      binary: true,
    });
  });
});
