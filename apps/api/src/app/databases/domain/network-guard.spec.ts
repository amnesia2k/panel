import {
  classifyAddress,
  NetworkRefusedError,
  resolveDatabaseHost,
  unmapIpv4,
} from './network-guard';

const lookupTo =
  (...addresses: string[]) =>
  () =>
    Promise.resolve(addresses.map((address) => ({ address })));

describe('classifyAddress', () => {
  it.each([
    ['127.0.0.1', 'loopback'],
    ['::1', 'loopback'],
    ['10.1.2.3', 'private'],
    ['172.20.0.5', 'private'],
    ['192.168.1.10', 'private'],
    ['100.100.1.1', 'private'],
    ['fd12:3456::1', 'private'],
    ['169.254.1.1', 'link-local'],
    ['fe80::1', 'link-local'],
    ['169.254.169.254', 'metadata'],
    ['fd00:ec2::254', 'metadata'],
    ['0.0.0.0', 'unspecified'],
    ['::', 'unspecified'],
    ['224.0.0.1', 'multicast'],
    ['8.8.8.8', 'public'],
    ['2606:4700::1111', 'public'],
  ])('%s is %s', (address, kind) => {
    expect(classifyAddress(address)).toBe(kind);
  });

  it('applies the IPv4 rules to IPv4-mapped IPv6', () => {
    expect(unmapIpv4('::ffff:10.0.0.1')).toBe('10.0.0.1');
    expect(classifyAddress('::ffff:169.254.169.254')).toBe('metadata');
    expect(classifyAddress('::ffff:a9fe:a9fe')).toBe('metadata');
    expect(classifyAddress('::ffff:7f00:1')).toBe('loopback');
  });
});

describe('resolveDatabaseHost', () => {
  it('passes a public name and keeps it for TLS', async () => {
    await expect(
      resolveDatabaseHost('db.example.com', false, lookupTo('93.184.216.34')),
    ).resolves.toEqual({
      address: '93.184.216.34',
      servername: 'db.example.com',
      local: false,
    });
  });

  it('treats loopback as this server', async () => {
    await expect(
      resolveDatabaseHost('localhost', false, lookupTo('127.0.0.1', '::1')),
    ).resolves.toMatchObject({ local: true, address: '127.0.0.1' });
  });

  it('refuses private addresses unless allowed', async () => {
    await expect(
      resolveDatabaseHost('10.0.0.5', false, lookupTo()),
    ).rejects.toThrow(NetworkRefusedError);
    await expect(
      resolveDatabaseHost('10.0.0.5', true, lookupTo()),
    ).resolves.toMatchObject({ address: '10.0.0.5', local: false });
  });

  it('never allows the metadata service', async () => {
    await expect(
      resolveDatabaseHost('169.254.169.254', true, lookupTo()),
    ).rejects.toThrow(/metadata/);
    await expect(
      resolveDatabaseHost('evil.example', true, lookupTo('169.254.169.254')),
    ).rejects.toThrow(NetworkRefusedError);
  });

  it('refuses a name when any of its addresses is refused', async () => {
    await expect(
      resolveDatabaseHost(
        'mixed.example',
        false,
        lookupTo('93.184.216.34', '192.168.0.1'),
      ),
    ).rejects.toThrow(NetworkRefusedError);
  });

  it('turns a DNS failure into a plain refusal', async () => {
    await expect(
      resolveDatabaseHost('nope.invalid', false, () =>
        Promise.reject(new Error('ENOTFOUND')),
      ),
    ).rejects.toThrow("couldn't be found");
  });

  it('accepts bracketed IPv6', async () => {
    await expect(
      resolveDatabaseHost('[::1]', false, lookupTo()),
    ).resolves.toMatchObject({ address: '::1', local: true });
  });
});
