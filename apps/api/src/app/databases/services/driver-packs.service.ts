import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { APP_VERSION } from '../../../config/app.constants';
import { PANEL_CONFIG } from '../../../config/panel-config.module';
import type { PanelConfig } from '../../../config/panel-config.validation';
import { RELEASE_PUBKEY_PEM } from '../../../config/release-key';
import {
  DRIVER_PACK_NAMES,
  DRIVER_PACKS,
  DRIVER_PACKS_MANIFEST,
  DriverPackError,
  DriverPackMissingError,
  parsePacksManifest,
  type DriverPackName,
  type PackInfo,
  type PacksManifest,
} from '../domain/driver-packs';
import { MAX_PACK_UNPACKED_BYTES, readPackTar } from '../domain/pack-tar';
import { checkListed, verifySums } from '../domain/release-sums';
import {
  DRIVER_PACK_SOURCE,
  type DriverPackSource,
} from '../providers/driver-pack-source.provider';

/** Made by the installer, owned by the panel user (PLAN.md 4.1). */
export const DEFAULT_DRIVER_PACKS_DIR = '/var/lib/panel/driver-packs';
/** SHA256SUMS lists a handful of files: a few hundred bytes. */
const MAX_SUMS_BYTES = 64 * 1024;
/** An Ed25519 signature is 64 bytes. */
const MAX_SIGNATURE_BYTES = 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;
/** The largest pack (SQL Server's, with Azure's libraries) is a few MB packed. */
const MAX_PACK_BYTES = 64 * 1024 * 1024;
/** A failed manifest fetch isn't retried by every page load. */
const MANIFEST_RETRY_MS = 10 * 60_000;
/** How long a page waits for the release's list before answering without sizes. */
const MANIFEST_WAIT_MS = 5_000;
/** Each pack's own record of what it holds, at its root. */
const PACK_INFO = 'pack.json';

/** For tests (and CI's local packs): another version or signing key. */
export interface DriverPacksEnv {
  version: string;
  publicKeyPem: string;
}
export const DRIVER_PACKS_ENV = Symbol('DRIVER_PACKS_ENV');

/** What an engine needs from the packs: its driver module, or DriverPackMissingError. */
export interface DriverLoader {
  load(pack: DriverPackName): unknown;
}
export const DRIVER_LOADER = Symbol('DRIVER_LOADER');

export interface DriverPackStatus {
  name: DriverPackName;
  label: string;
  driver: string;
  installed: boolean;
  /** The download's size when the release's list has been read, else null. */
  bytes: number | null;
  driverVersion: string | null;
}

export interface DriverPacksView {
  version: string;
  /** False on a development build, which has no release to fetch packs from. */
  available: boolean;
  packs: DriverPackStatus[];
}

/**
 * Fetches, checks, unpacks and loads driver packs. A pack is only ever
 * unpacked after SHA256SUMS verifies with the release key and the pack's
 * checksum matches it: the same trust as the release itself (and the
 * installer's update check). Packs live in
 * <driver_packs_dir>/<panel version>/<name>, so an update fetches the
 * packs of its own release and older ones are removed.
 */
@Injectable()
export class DriverPacksService implements DriverLoader {
  private readonly logger = new Logger(DriverPacksService.name);
  private readonly modules = new Map<DriverPackName, unknown>();
  private readonly installing = new Map<DriverPackName, Promise<void>>();
  private manifest?: PacksManifest;
  private manifestFailedAt = 0;
  private manifestFetch?: Promise<void>;
  private readonly version: string;
  private readonly publicKeyPem?: string;

  constructor(
    @Inject(PANEL_CONFIG) private readonly config: PanelConfig,
    @Inject(DRIVER_PACK_SOURCE) private readonly source: DriverPackSource,
    @Optional() @Inject(DRIVER_PACKS_ENV) env?: DriverPacksEnv,
  ) {
    this.version = env?.version ?? APP_VERSION;
    this.publicKeyPem = env?.publicKeyPem;
  }

  private root(): string {
    return this.config.storage.driver_packs_dir ?? DEFAULT_DRIVER_PACKS_DIR;
  }

  private packDir(name: DriverPackName): string {
    return join(this.root(), this.version, name);
  }

  private get available(): boolean {
    return this.version !== 'dev';
  }

  /** The release key, or [updates] release_pubkey for a mirror. */
  private releaseKey(): string {
    if (this.publicKeyPem) return this.publicKeyPem;
    const path = this.config.updates.release_pubkey;
    if (!path) return RELEASE_PUBKEY_PEM;
    try {
      return readFileSync(path, 'utf8');
    } catch {
      throw new DriverPackError(
        'unavailable',
        `The panel can't read the release key in ${path} ([updates] release_pubkey).`,
      );
    }
  }

  /** The pack's own record, when it is unpacked for this release. */
  private installedInfo(name: DriverPackName): PackInfo | null {
    try {
      const info = JSON.parse(
        readFileSync(join(this.packDir(name), PACK_INFO), 'utf8'),
      ) as PackInfo;
      return info.name === name && info.panelVersion === this.version
        ? info
        : null;
    } catch {
      return null;
    }
  }

  isInstalled(name: DriverPackName): boolean {
    return this.installedInfo(name) !== null;
  }

  /** The release's signed SHA256SUMS, checked, as file → SHA-256. */
  private async sums(): Promise<Map<string, string>> {
    const [sums, signature] = await Promise.all([
      this.source.fetch(this.version, 'SHA256SUMS', MAX_SUMS_BYTES),
      this.source.fetch(this.version, 'SHA256SUMS.sig', MAX_SIGNATURE_BYTES),
    ]);
    return verifySums(sums, signature, this.releaseKey());
  }

  private async loadManifest(
    sums: Map<string, string>,
  ): Promise<PacksManifest> {
    const data = await this.source.fetch(
      this.version,
      DRIVER_PACKS_MANIFEST,
      MAX_MANIFEST_BYTES,
    );
    checkListed(sums, DRIVER_PACKS_MANIFEST, data);
    this.manifest = parsePacksManifest(data.toString('utf8'), this.version);
    return this.manifest;
  }

  /**
   * Each pack, installed or not, with its download size once the
   * release's list has been read. The list is fetched once; the page
   * waits for it at most MANIFEST_WAIT_MS and shows the size on its next
   * look when GitHub is slow.
   */
  async status(): Promise<DriverPacksView> {
    if (
      this.available &&
      !this.manifest &&
      Date.now() - this.manifestFailedAt > MANIFEST_RETRY_MS
    ) {
      this.manifestFetch ??= this.sums()
        .then((sums) => this.loadManifest(sums))
        .then(
          () => undefined,
          (error: unknown) => {
            this.manifestFailedAt = Date.now();
            this.logger.warn(
              `Couldn't read the release's driver pack list: ${error instanceof Error ? error.message : 'error'}`,
            );
          },
        )
        .finally(() => (this.manifestFetch = undefined));
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        this.manifestFetch,
        new Promise((resolve) => (timer = setTimeout(resolve, MANIFEST_WAIT_MS))),
      ]);
      clearTimeout(timer);
    }
    return {
      version: this.version,
      available: this.available,
      packs: DRIVER_PACK_NAMES.map((name) => {
        const listed = this.manifest?.packs.find((p) => p.name === name);
        const info = this.installedInfo(name);
        return {
          name,
          label: DRIVER_PACKS[name].label,
          driver: DRIVER_PACKS[name].driver,
          installed: info !== null,
          bytes: listed?.bytes ?? null,
          driverVersion: info?.driverVersion ?? listed?.driverVersion ?? null,
        };
      }),
    };
  }

  /** Downloads, checks and unpacks one pack. Safe to call twice at once. */
  async install(name: DriverPackName): Promise<DriverPackStatus> {
    const running = this.installing.get(name);
    if (running) await running;
    else {
      const work = this.fetchAndUnpack(name);
      this.installing.set(name, work);
      try {
        await work;
      } finally {
        this.installing.delete(name);
      }
    }
    const view = await this.status();
    const pack = view.packs.find((p) => p.name === name);
    if (!pack) throw new DriverPackError('unavailable', `No ${name} pack.`);
    return pack;
  }

  private async fetchAndUnpack(name: DriverPackName): Promise<void> {
    if (!this.available) {
      throw new DriverPackError(
        'unavailable',
        'This is a development build, so there is no release to fetch driver packs from. Build them with bun installer/release/build-driver-packs.mjs.',
      );
    }
    const sums = await this.sums();
    const manifest = await this.loadManifest(sums);
    const listed = manifest.packs.find((p) => p.name === name);
    if (!listed) {
      throw new DriverPackError(
        'unavailable',
        `Release ${this.version} has no ${DRIVER_PACKS[name].label} driver pack.`,
      );
    }
    const tarball = await this.source.fetch(
      this.version,
      listed.file,
      MAX_PACK_BYTES,
    );
    // Checked before anything is unpacked: an unsigned or changed pack
    // never touches the disk.
    checkListed(sums, listed.file, tarball);
    let tar: Buffer;
    try {
      tar = gunzipSync(tarball, { maxOutputLength: MAX_PACK_UNPACKED_BYTES * 2 });
    } catch {
      throw new DriverPackError('refused', `${listed.file} isn't a valid .tar.gz.`);
    }
    const entries = readPackTar(tar);
    const infoEntry = entries.find((entry) => entry.path === PACK_INFO);
    const info = JSON.parse(infoEntry?.data.toString('utf8') ?? '{}') as Partial<PackInfo>;
    if (
      info.name !== name ||
      info.driver !== DRIVER_PACKS[name].driver ||
      info.panelVersion !== this.version
    ) {
      throw new DriverPackError(
        'refused',
        `${listed.file} says it is a different pack than the release lists.`,
      );
    }

    const versionDir = join(this.root(), this.version);
    mkdirSync(versionDir, { recursive: true, mode: 0o700 });
    const staging = join(versionDir, `.${name}-${randomBytes(6).toString('hex')}`);
    try {
      mkdirSync(staging, { mode: 0o700 });
      for (const entry of entries) {
        const target = join(staging, ...entry.path.split('/'));
        if (entry.kind === 'dir') {
          mkdirSync(target, { recursive: true, mode: 0o700 });
          continue;
        }
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        // wx: a second entry for the same path is a malformed pack.
        writeFileSync(target, entry.data, { flag: 'wx', mode: 0o600 });
        if (entry.executable) chmodSync(target, 0o700);
      }
      const final = this.packDir(name);
      rmSync(final, { recursive: true, force: true });
      renameSync(staging, final);
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      if (error instanceof DriverPackError) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      throw new DriverPackError(
        code === 'EEXIST' ? 'refused' : 'unavailable',
        code === 'EEXIST'
          ? `${listed.file} lists a file twice.`
          : `The panel couldn't unpack the driver into ${versionDir} (${code ?? 'error'}). Run sudo panelctl repair to restore its folder.`,
      );
    }
    this.modules.delete(name);
    this.prune();
    this.logger.log(
      `Installed the ${DRIVER_PACKS[name].label} driver pack (${info.driverVersion ?? ''}).`,
    );
  }

  /** Packs of other releases are never loaded again: remove them. */
  private prune(): void {
    try {
      for (const entry of readdirSync(this.root())) {
        if (entry !== this.version)
          rmSync(join(this.root(), entry), { recursive: true, force: true });
      }
    } catch {
      // Leftovers cost disk only.
    }
  }

  /**
   * The pack's driver module, required from the pack's own folder (so its
   * dependencies resolve inside the pack, never from the API's). Throws
   * DriverPackMissingError when it isn't installed.
   */
  load(name: DriverPackName): unknown {
    const loaded = this.modules.get(name);
    if (loaded !== undefined) return loaded;
    const dir = this.packDir(name);
    if (!this.isInstalled(name) || !existsSync(join(dir, 'node_modules')))
      throw new DriverPackMissingError(name);
    const required: unknown = createRequire(join(dir, PACK_INFO))(
      DRIVER_PACKS[name].driver,
    );
    this.modules.set(name, required);
    return required;
  }
}
