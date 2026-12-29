import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { PanelConfig } from '../../../config/panel-config.validation';
import {
  DriverPackError,
  DriverPackMissingError,
  driverPackFile,
} from '../domain/driver-packs';
import { readPackTar } from '../domain/pack-tar';
import { DirectoryDriverPackSource } from '../providers/driver-pack-source.provider';
import { DriverPacksService } from './driver-packs.service';

/** A tar entry for the tiny writer below; type '2' is a symlink. */
interface TarFile {
  path: string;
  data?: string;
  type?: '0' | '5' | '2';
  linkTo?: string;
}

/** A minimal ustar writer (with pax long names), like installer/release/build-driver-packs.mjs. */
function tar(files: TarFile[]): Buffer {
  const blocks: Buffer[] = [];
  const header = (name: string, size: number, type: string, link = '') => {
    const h = Buffer.alloc(512);
    h.write(name.slice(0, 100), 0);
    h.write('0000644\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
    h.write('00000000000\0', 136);
    h.write('        ', 148);
    h.write(type, 156);
    h.write(link, 157);
    h.write('ustar\0', 257);
    h.write('00', 263);
    let sum = 0;
    for (const byte of h) sum += byte;
    h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    return h;
  };
  const pad = (data: Buffer) =>
    Buffer.concat([data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
  for (const file of files) {
    const data = Buffer.from(file.data ?? '');
    if (file.path.length > 100) {
      const record = ` path=${file.path}\n`;
      let length = record.length + 2;
      if (`${length}${record}`.length !== length) length += 1;
      const pax = Buffer.from(`${length}${record}`);
      blocks.push(header('PaxHeader', pax.length, 'x'), pad(pax));
    }
    blocks.push(header(file.path, data.length, file.type ?? '0', file.linkTo));
    if (data.length > 0) blocks.push(pad(data));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

const VERSION = '0.12.0';

function packTar(extra: TarFile[] = []): Buffer {
  return tar([
    {
      path: 'pack.json',
      data: JSON.stringify({
        name: 'sqlserver',
        driver: 'tedious',
        driverVersion: '20.6.0',
        panelVersion: VERSION,
      }),
    },
    { path: 'node_modules/', type: '5' },
    {
      path: 'node_modules/tedious/package.json',
      data: '{"name":"tedious","main":"index.js"}',
    },
    {
      path: 'node_modules/tedious/index.js',
      data: "module.exports = { fromPack: true, dep: require('helper-dep') };",
    },
    {
      path: `node_modules/helper-dep/${'deep/'.repeat(25)}x.js`,
      data: 'module.exports = 1;',
    },
    {
      path: 'node_modules/helper-dep/package.json',
      data: '{"name":"helper-dep","main":"index.js"}',
    },
    { path: 'node_modules/helper-dep/index.js', data: "module.exports = 'dep';" },
    ...extra,
  ]);
}

const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');

describe('DriverPacksService', () => {
  let dir: string;
  let release: string;
  let packs: string;
  const keys = generateKeyPairSync('ed25519');
  const other = generateKeyPairSync('ed25519');
  const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

  /** Writes a release folder: the pack, driver-packs.json, SHA256SUMS and its signature. */
  function publish(
    options: {
      tarball?: Buffer;
      /** Listed in SHA256SUMS instead of the tarball's real checksum. */
      listedSha?: string;
      signWith?: typeof keys.privateKey;
      unlisted?: boolean;
    } = {},
  ) {
    const file = driverPackFile('sqlserver', VERSION);
    const tarball = options.tarball ?? gzipSync(packTar());
    writeFileSync(join(release, file), tarball);
    const manifest = Buffer.from(
      JSON.stringify({
        panelVersion: VERSION,
        packs: [
          {
            name: 'sqlserver',
            file,
            bytes: tarball.length,
            driver: 'tedious',
            driverVersion: '20.6.0',
          },
        ],
      }),
    );
    writeFileSync(join(release, 'driver-packs.json'), manifest);
    const lines = [`${sha(manifest)}  driver-packs.json`];
    if (!options.unlisted) lines.push(`${options.listedSha ?? sha(tarball)}  ${file}`);
    const sums = Buffer.from(`${lines.join('\n')}\n`);
    writeFileSync(join(release, 'SHA256SUMS'), sums);
    writeFileSync(
      join(release, 'SHA256SUMS.sig'),
      sign(null, sums, options.signWith ?? keys.privateKey),
    );
  }

  function service(version = VERSION): DriverPacksService {
    const config = {
      storage: { data_dir: dir, driver_packs_dir: packs },
      updates: { check: false },
    } as unknown as PanelConfig;
    return new DriverPacksService(
      config,
      new DirectoryDriverPackSource(release),
      { version, publicKeyPem },
    );
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'panel-packs-'));
    release = join(dir, 'release');
    packs = join(dir, 'packs');
    mkdirSync(release);
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('needs the pack before it can load the driver', () => {
    expect(() => service().load('sqlserver')).toThrow(DriverPackMissingError);
  });

  it('installs a signed pack and loads its driver from the pack folder', async () => {
    publish();
    const packsService = service();
    const status = await packsService.install('sqlserver');
    expect(status).toMatchObject({ installed: true, driverVersion: '20.6.0' });
    expect(packsService.load('sqlserver')).toEqual({ fromPack: true, dep: 'dep' });
    const view = await packsService.status();
    expect(view.packs.find((p) => p.name === 'sqlserver')?.bytes).toBeGreaterThan(0);
  });

  it('refuses a release signed with another key, and unpacks nothing', async () => {
    publish({ signWith: other.privateKey });
    await expect(service().install('sqlserver')).rejects.toMatchObject({
      kind: 'refused',
      message: expect.stringContaining("signature doesn't verify") as unknown,
    });
    expect(existsSync(join(packs, VERSION, 'sqlserver'))).toBe(false);
  });

  it('refuses a pack whose checksum differs from the signed list', async () => {
    publish({ listedSha: sha(Buffer.from('something else')) });
    await expect(service().install('sqlserver')).rejects.toMatchObject({
      kind: 'refused',
      message: expect.stringContaining("doesn't match") as unknown,
    });
    expect(existsSync(join(packs, VERSION, 'sqlserver'))).toBe(false);
  });

  it('refuses a pack missing from the signed list', async () => {
    publish({ unlisted: true });
    await expect(service().install('sqlserver')).rejects.toMatchObject({
      kind: 'refused',
      message: expect.stringContaining("isn't listed") as unknown,
    });
  });

  it('refuses a signed pack that holds a native module', async () => {
    publish({
      tarball: gzipSync(
        packTar([{ path: 'node_modules/tedious/build/x.node', data: 'ELF' }]),
      ),
    });
    await expect(service().install('sqlserver')).rejects.toBeInstanceOf(DriverPackError);
    expect(existsSync(join(packs, VERSION, 'sqlserver'))).toBe(false);
  });

  it('has nothing to fetch on a development build', async () => {
    publish();
    await expect(service('dev').install('sqlserver')).rejects.toMatchObject({
      kind: 'unavailable',
    });
  });

  it("removes other releases' packs once a pack is installed", async () => {
    mkdirSync(join(packs, '0.11.0', 'sqlserver'), { recursive: true });
    publish();
    await service().install('sqlserver');
    expect(existsSync(join(packs, '0.11.0'))).toBe(false);
  });
});

describe('readPackTar', () => {
  it('reads long names from pax headers', () => {
    const long = `node_modules/a/${'b/'.repeat(60)}c.js`;
    const entries = readPackTar(tar([{ path: 'pack.json', data: '{}' }, { path: long, data: 'x' }]));
    expect(entries.map((e) => e.path)).toContain(long);
  });

  it.each([
    ['a path outside the pack', { path: 'node_modules/../../etc/passwd', data: 'x' }],
    ['an absolute path', { path: '/etc/cron.d/x', data: 'x' }],
    ['a file outside node_modules', { path: 'run.sh', data: 'x' }],
    ['a symbolic link', { path: 'node_modules/x', type: '2' as const, linkTo: '/etc' }],
    ['binding.gyp', { path: 'node_modules/x/binding.gyp', data: '{}' }],
  ])('refuses %s', (_what, file) => {
    expect(() => readPackTar(tar([{ path: 'pack.json', data: '{}' }, file]))).toThrow(
      DriverPackError,
    );
  });

  it('refuses a damaged header', () => {
    const archive = tar([{ path: 'pack.json', data: '{}' }]);
    archive[0] = 0x41;
    expect(() => readPackTar(archive)).toThrow(/checksum/);
  });
});
