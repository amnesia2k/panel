import {
  commandName,
  gateCommand,
  parseCommandInfo,
  redactCommand,
} from './redis-command-gate';

const info = (flags: string[], categories: string[] = []) => ({
  flags,
  categories,
});

describe('commandName', () => {
  it('names container commands with their subcommand', () => {
    expect(commandName(['GET', 'k'])).toBe('get');
    expect(commandName(['CONFIG', 'GET', 'maxmemory'])).toBe('config|get');
    expect(commandName(['config'])).toBe('config');
  });
});

describe('parseCommandInfo', () => {
  it('reads flags and ACL categories from a COMMAND INFO entry', () => {
    const entry = [
      Buffer.from('get'),
      2,
      [Buffer.from('readonly'), Buffer.from('fast')],
      1,
      1,
      1,
      [Buffer.from('@read'), Buffer.from('@string'), Buffer.from('@fast')],
    ];
    expect(parseCommandInfo(entry)).toEqual({
      flags: ['readonly', 'fast'],
      categories: ['@read', '@string', '@fast'],
    });
    expect(parseCommandInfo(null)).toBeNull();
  });
});

describe('gateCommand', () => {
  it('lets read-only connections run only commands the server flags readonly', () => {
    expect(
      gateCommand('get', info(['readonly', 'fast'], ['@read']), true),
    ).toEqual({ ok: true });
    const set = gateCommand(
      'set',
      info(['write', 'denyoom'], ['@write']),
      true,
    );
    expect(set.ok).toBe(false);
    expect(
      gateCommand('set', info(['write', 'denyoom'], ['@write']), false),
    ).toEqual({ ok: true });
    // A script may write, so it isn't readonly.
    expect(
      gateCommand('eval', info(['noscript'], ['@scripting']), true).ok,
    ).toBe(false);
  });

  it('never runs KEYS, blocking, subscribing or connection-changing commands', () => {
    for (const name of [
      'keys',
      'monitor',
      'subscribe',
      'select',
      'multi',
      'auth',
      'client|kill',
    ]) {
      expect(gateCommand(name, info(['readonly']), false).ok).toBe(false);
    }
    expect(
      gateCommand('blpop', info(['write', 'blocking'], ['@write']), false).ok,
    ).toBe(false);
  });

  it('refuses @dangerous and @admin commands, except the server reads', () => {
    expect(
      gateCommand(
        'flushall',
        info(['write'], ['@keyspace', '@write', '@dangerous']),
        false,
      ).ok,
    ).toBe(false);
    expect(
      gateCommand(
        'config|set',
        info(['admin'], ['@admin', '@dangerous']),
        false,
      ).ok,
    ).toBe(false);
    expect(
      gateCommand(
        'config|get',
        info(['admin'], ['@admin', '@dangerous']),
        true,
      ),
    ).toEqual({ ok: true });
    expect(
      gateCommand('info', info(['loading'], ['@slow', '@dangerous']), true),
    ).toEqual({ ok: true });
  });

  it("refuses a command the server doesn't know", () => {
    expect(gateCommand('nope', null, false)).toEqual({
      ok: false,
      reason: 'The server doesn\'t know the command "NOPE".',
    });
  });
});

describe('redactCommand', () => {
  it('keeps the command and drops every argument', () => {
    expect(redactCommand(['SET', 'user:1', 'secret'])).toBe('SET ? ?');
    expect(redactCommand(['config', 'get', 'maxmemory'])).toBe('CONFIG GET ?');
    expect(redactCommand(['PING'])).toBe('PING');
  });
});
