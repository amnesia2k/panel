/**
 * Compares two release versions ("0.10.0" > "0.9.2"): -1, 0 or 1. Numeric
 * parts compare as numbers; a pre-release ("0.3.0-rc.1") comes before its
 * release. Not full semver, but releases are plain x.y.z.
 */
export function compareVersions(a: string, b: string): number {
  const [coreA, preA] = split(a);
  const [coreB, preB] = split(b);
  const length = Math.max(coreA.length, coreB.length);
  for (let i = 0; i < length; i++) {
    const diff = (coreA[i] ?? 0) - (coreB[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  if (preA === preB) return 0;
  if (preA === '') return 1;
  if (preB === '') return -1;
  return preA < preB ? -1 : 1;
}

function split(version: string): [number[], string] {
  const withoutBuild = version.split('+')[0] ?? '';
  const dash = withoutBuild.indexOf('-');
  const core = dash < 0 ? withoutBuild : withoutBuild.slice(0, dash);
  const pre = dash < 0 ? '' : withoutBuild.slice(dash + 1);
  return [core.split('.').map((part) => Number.parseInt(part, 10) || 0), pre];
}

/** Whether `latest` is newer than the running version ("dev" never is). */
export function isNewer(latest: string, current: string): boolean {
  if (!/^\d/.test(current)) return false;
  return compareVersions(latest, current) > 0;
}
