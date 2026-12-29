import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PanelConfig } from '../../../config/panel-config.validation';
import type { DriverPackName, PacksManifest } from '../domain/driver-packs';
import { DirectoryDriverPackSource } from '../providers/driver-pack-source.provider';
import {
  DriverPacksService,
  type DriverLoader,
} from '../services/driver-packs.service';

/**
 * For the integration specs (never built into the release: see
 * tsconfig.build.json): installs the packs CI built with
 * installer/release/build-driver-packs.mjs the way a server does. They are
 * published as a release signed with a key made for the run, then
 * fetched, verified and unpacked by DriverPacksService.
 */
export const TEST_PACKS_DIR = process.env.DB_TEST_DRIVER_PACKS;

let work: string | undefined;
let installing: Promise<DriverPacksService> | undefined;
let installed: DriverPacksService | undefined;

export function installTestPacks(): Promise<DriverPacksService> {
  installing ??= (async () => {
    const dir = TEST_PACKS_DIR;
    if (!dir) throw new Error('DB_TEST_DRIVER_PACKS is not set');
    work = mkdtempSync(join(tmpdir(), 'panel-test-packs-'));
    const release = join(work, 'release');
    mkdirSync(release);
    const manifest = JSON.parse(
      readFileSync(join(dir, 'driver-packs.json'), 'utf8'),
    ) as PacksManifest;
    const files = ['driver-packs.json', ...manifest.packs.map((p) => p.file)];
    const lines = files.map((file) => {
      copyFileSync(join(dir, file), join(release, file));
      const sha = createHash('sha256')
        .update(readFileSync(join(release, file)))
        .digest('hex');
      return `${sha}  ${file}`;
    });
    const sums = Buffer.from(`${lines.join('\n')}\n`);
    const keys = generateKeyPairSync('ed25519');
    writeFileSync(join(release, 'SHA256SUMS'), sums);
    writeFileSync(
      join(release, 'SHA256SUMS.sig'),
      sign(null, sums, keys.privateKey),
    );
    const config = {
      storage: { data_dir: work, driver_packs_dir: join(work, 'packs') },
      updates: { check: false },
    } as unknown as PanelConfig;
    const service = new DriverPacksService(
      config,
      new DirectoryDriverPackSource(release),
      {
        version: manifest.panelVersion,
        publicKeyPem: keys.publicKey
          .export({ type: 'spki', format: 'pem' })
          .toString(),
      },
    );
    for (const pack of manifest.packs) await service.install(pack.name);
    installed = service;
    return service;
  })();
  return installing;
}

/**
 * A loader an engine can be made with before the packs are installed:
 * it asks the installed service at connect time (installTestPacks() must
 * have finished by then, e.g. in a file-level beforeAll).
 */
export const testPackLoader: DriverLoader = {
  load(pack: DriverPackName): unknown {
    if (!installed) throw new Error('installTestPacks() has not finished');
    return installed.load(pack);
  },
};

export function removeTestPacks(): void {
  if (work) rmSync(work, { recursive: true, force: true });
}
