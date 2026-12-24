import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readAppVersion } from './app.constants';

describe('readAppVersion', () => {
  let release: string;
  let distConfig: string;

  beforeEach(() => {
    release = mkdtempSync(join(tmpdir(), 'panel-release-'));
    // The release layout: <release>/api/apps/api/dist/config.
    distConfig = join(release, 'api', 'apps', 'api', 'dist', 'config');
    mkdirSync(distConfig, { recursive: true });
  });
  afterEach(() => rmSync(release, { recursive: true, force: true }));

  it("reads the release's VERSION file", () => {
    writeFileSync(join(release, 'VERSION'), '0.5.1\n');
    expect(readAppVersion(undefined, distConfig)).toBe('0.5.1');
  });

  it('lets PANEL_VERSION win', () => {
    writeFileSync(join(release, 'VERSION'), '0.5.1\n');
    expect(readAppVersion('0.9.0', distConfig)).toBe('0.9.0');
  });

  it('is dev without a VERSION file, or with junk in it', () => {
    expect(readAppVersion(undefined, distConfig)).toBe('dev');
    writeFileSync(join(release, 'VERSION'), 'not a version\n');
    expect(readAppVersion(undefined, distConfig)).toBe('dev');
  });
});
