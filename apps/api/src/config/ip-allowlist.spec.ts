import { buildAllowlist, isAllowed, LiveAllowlist } from './ip-allowlist';

describe('ip allowlist', () => {
  const list = buildAllowlist(['203.0.113.7', '10.0.0.0/8', '2001:db8::/32']);

  it.each([
    ['203.0.113.7', true],
    ['::ffff:203.0.113.7', true],
    ['10.20.30.40', true],
    ['2001:db8::1', true],
    ['203.0.113.8', false],
    ['11.0.0.1', false],
    ['2001:db9::1', false],
    ['not-an-ip', false],
  ])('%s → %s', (ip, allowed) => {
    expect(isAllowed(list, ip)).toBe(allowed);
  });

  it.each([
    '10.0.0.0/33',
    'example.com',
    '10.0.0.0/8/1',
    '10.0.0.0/x',
    '::/129',
  ])('rejects %s', (entry) => {
    expect(() => buildAllowlist([entry])).toThrow();
  });
});

describe('live allowlist', () => {
  it('lets everyone in while empty, then only the list', () => {
    const live = new LiveAllowlist([]);
    expect(live.allows('198.51.100.1')).toBe(true);
    live.set(['203.0.113.0/24']);
    expect(live.allows('198.51.100.1')).toBe(false);
    expect(live.allows('203.0.113.9')).toBe(true);
    expect(live.entries).toEqual(['203.0.113.0/24']);
  });

  it('keeps the old list when the new one is invalid', () => {
    const live = new LiveAllowlist(['203.0.113.7']);
    expect(() => live.set(['nope'])).toThrow();
    expect(live.entries).toEqual(['203.0.113.7']);
  });
});
