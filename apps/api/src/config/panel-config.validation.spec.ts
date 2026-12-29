import {
  PanelConfigError,
  validatePanelConfig,
} from './panel-config.validation';

const MINIMAL = `
[server]
base_path = "/p-7f3a9c"
[tls]
cert = "/etc/panel/tls/cert.pem"
key = "/etc/panel/tls/key.pem"
`;

describe('validatePanelConfig', () => {
  it('fills in the defaults: port 8443, root allowed, the usual admin groups', () => {
    const config = validatePanelConfig(MINIMAL, {});

    expect(config.server.port).toBe(8443);
    expect(config.auth.allow_root).toBe(true);
    expect(config.auth.admin_groups).toEqual(['sudo', 'admin', 'wheel']);
    expect(config.helper.socket).toBe('/run/panel/helper.sock');
  });

  it('keeps allow_root = false where an older installer wrote it', () => {
    const config = validatePanelConfig(
      `${MINIMAL}\n[auth]\nallow_root = false\n`,
      {},
    );

    expect(config.auth.allow_root).toBe(false);
  });

  it('refuses to run without a TLS certificate', () => {
    expect(() =>
      validatePanelConfig('[server]\nbase_path = "/p"\n', {}),
    ).toThrow(/tls.cert and tls.key are required/);
  });

  it('allows plain HTTP in development but never in production', () => {
    const text = '[server]\nbase_path = "/p"\n[tls]\ninsecure_http = true\n';

    expect(validatePanelConfig(text, {}).tls.insecure_http).toBe(true);
    expect(() => validatePanelConfig(text, { NODE_ENV: 'production' })).toThrow(
      PanelConfigError,
    );
  });

  it.each([
    [
      'a misspelt key',
      `${MINIMAL}\n[auth]\nallow_rooot = true\n`,
      /invalid config/i,
    ],
    [
      'a base path that escapes the panel',
      MINIMAL.replace('/p-7f3a9c', '/../etc'),
      /base_path/,
    ],
    [
      'a port out of range',
      MINIMAL.replace('[server]', '[server]\nport = 70000'),
      /server.port/,
    ],
    ['broken TOML', 'not = [valid', /not valid TOML/],
  ])('rejects %s', (_case, text, error) => {
    expect(() => validatePanelConfig(text, {})).toThrow(error);
  });

  it('takes another release server only as a complete, https-only set', () => {
    const source = `${MINIMAL}
[updates]
latest_url = "https://releases.test/latest.json"
release_url = "https://releases.test/panel/releases"
release_pubkey = "/etc/panel/test-release.pub"
`;
    expect(validatePanelConfig(source, {}).updates.latest_url).toBe(
      'https://releases.test/latest.json',
    );
    expect(() =>
      validatePanelConfig(
        `${MINIMAL}\n[updates]\nlatest_url = "https://releases.test/latest.json"\n`,
        {},
      ),
    ).toThrow(PanelConfigError);
    expect(() =>
      validatePanelConfig(source.replace('https://releases.test/latest', 'http://releases.test/latest'), {}),
    ).toThrow(PanelConfigError);
  });
});
