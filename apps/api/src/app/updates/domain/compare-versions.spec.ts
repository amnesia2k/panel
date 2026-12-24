import { compareVersions, isNewer } from './compare-versions';

describe('compareVersions', () => {
  it.each([
    ['0.10.0', '0.9.2', 1],
    ['0.3.0', '0.3.0', 0],
    ['0.3.0', '0.3.1', -1],
    ['1.0', '1.0.0', 0],
    ['0.3.0-rc.1', '0.3.0', -1],
    ['0.3.0', '0.3.0-rc.1', 1],
    ['0.3.0-rc.2', '0.3.0-rc.1', 1],
  ])('%s vs %s is %i', (a, b, want) => {
    expect(compareVersions(a, b)).toBe(want);
  });

  it('never calls a newer release available for a dev build', () => {
    expect(isNewer('9.9.9', 'dev')).toBe(false);
    expect(isNewer('0.3.0', '0.2.0')).toBe(true);
    expect(isNewer('0.2.0', '0.2.0')).toBe(false);
  });
});
