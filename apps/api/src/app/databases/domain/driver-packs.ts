/**
 * Driver packs (PLAN.md 5.9.3): the heavy, rarely used database drivers
 * live outside the base release, as signed tarballs on the same GitHub
 * release, fetched the first time an admin needs one. Each pack is built
 * from packages/driver-packs/<name> by installer/release/build-driver-packs.mjs.
 */
export const DRIVER_PACK_NAMES = [
  'sqlserver',
  'oracle',
  'cassandra',
  'neo4j',
] as const;
export type DriverPackName = (typeof DRIVER_PACK_NAMES)[number];

export interface DriverPackSpec {
  name: DriverPackName;
  /** The npm package the pack carries, loaded with require from the pack. */
  driver: string;
  /** For "Install the SQL Server driver". */
  label: string;
}

export const DRIVER_PACKS: Record<DriverPackName, DriverPackSpec> = {
  sqlserver: { name: 'sqlserver', driver: 'tedious', label: 'SQL Server' },
  oracle: { name: 'oracle', driver: 'oracledb', label: 'Oracle' },
  cassandra: {
    name: 'cassandra',
    driver: 'cassandra-driver',
    label: 'Cassandra / ScyllaDB',
  },
  neo4j: { name: 'neo4j', driver: 'neo4j-driver', label: 'Neo4j' },
};

export function isDriverPackName(value: string): value is DriverPackName {
  return (DRIVER_PACK_NAMES as readonly string[]).includes(value);
}

/** The release asset that lists the packs, their files and sizes (in SHA256SUMS too). */
export const DRIVER_PACKS_MANIFEST = 'driver-packs.json';

/** A pack's file on the release: driver-pack-sqlserver-0.12.0.tar.gz. */
export function driverPackFile(name: DriverPackName, version: string): string {
  return `driver-pack-${name}-${version}.tar.gz`;
}

/** What pack.json at the root of every pack says. */
export interface PackInfo {
  name: DriverPackName;
  driver: string;
  driverVersion: string;
  panelVersion: string;
}

/** One pack as driver-packs.json lists it. */
export interface ManifestPack {
  name: DriverPackName;
  file: string;
  /** The tarball's size, shown before downloading it. */
  bytes: number;
  driver: string;
  driverVersion: string;
}

export interface PacksManifest {
  panelVersion: string;
  packs: ManifestPack[];
}

/** A pack can't be installed, and why; the page shows the message. */
export class DriverPackError extends Error {
  override readonly name = 'DriverPackError';

  constructor(
    /** refused: a signature or checksum didn't match; unavailable: no release to fetch from, or the download failed. */
    readonly kind: 'refused' | 'unavailable',
    message: string,
  ) {
    super(message);
  }
}

/** An engine needs a pack that isn't installed yet: the page offers to install it. */
export class DriverPackMissingError extends Error {
  override readonly name = 'DriverPackMissingError';

  constructor(readonly pack: DriverPackName) {
    super(
      `The ${DRIVER_PACKS[pack].label} driver isn't installed yet. An admin can install it from this page (it is downloaded once from the panel's release and checked against the release signature).`,
    );
  }
}

/** Parses and checks driver-packs.json (already checked against the signed SHA256SUMS). */
export function parsePacksManifest(
  text: string,
  version: string,
): PacksManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new DriverPackError(
      'refused',
      `${DRIVER_PACKS_MANIFEST} on the release isn't valid JSON.`,
    );
  }
  const value = raw as { panelVersion?: unknown; packs?: unknown };
  if (value.panelVersion !== version || !Array.isArray(value.packs)) {
    throw new DriverPackError(
      'refused',
      `${DRIVER_PACKS_MANIFEST} is for another release than ${version}.`,
    );
  }
  const packs: ManifestPack[] = [];
  for (const item of value.packs as unknown[]) {
    const pack = item as Record<string, unknown>;
    const name = typeof pack.name === 'string' ? pack.name : '';
    if (!isDriverPackName(name)) continue;
    if (
      pack.file !== driverPackFile(name, version) ||
      typeof pack.bytes !== 'number' ||
      !Number.isSafeInteger(pack.bytes) ||
      pack.bytes <= 0 ||
      pack.driver !== DRIVER_PACKS[name].driver ||
      typeof pack.driverVersion !== 'string'
    ) {
      throw new DriverPackError(
        'refused',
        `${DRIVER_PACKS_MANIFEST} lists the ${name} pack wrongly.`,
      );
    }
    packs.push({
      name,
      file: pack.file,
      bytes: pack.bytes,
      driver: pack.driver,
      driverVersion: pack.driverVersion,
    });
  }
  return { panelVersion: version, packs };
}
