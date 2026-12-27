import {
  ConnectionStringError,
  parseConnectionString,
} from './connection-string';

describe('parseConnectionString', () => {
  it('splits a PostgreSQL string and decodes the password', () => {
    expect(
      parseConnectionString(
        'postgres://app:p%40ss%2Fw0rd@db.example.com:6543/shop?sslmode=require',
      ),
    ).toEqual({
      engine: 'postgresql',
      host: 'db.example.com',
      port: 6543,
      database: 'shop',
      username: 'app',
      password: 'p@ss/w0rd',
      tls: 'require',
      options: { sslmode: 'require' },
    });
  });

  it('reads verify-full as verify and a missing port as null', () => {
    const parsed = parseConnectionString(
      'postgresql://u@h/d?sslmode=verify-full',
    );
    expect(parsed.port).toBeNull();
    expect(parsed.tls).toBe('verify');
    expect(parsed.password).toBe('');
  });

  it('knows mysql and mariadb', () => {
    expect(
      parseConnectionString('mysql://root:x@127.0.0.1:3306/app').engine,
    ).toBe('mysql');
    expect(parseConnectionString('mariadb://root@localhost/app').engine).toBe(
      'mariadb',
    );
  });

  it('treats rediss and mongodb+srv as TLS', () => {
    expect(
      parseConnectionString('rediss://:secret@cache:6380/2'),
    ).toMatchObject({
      engine: 'redis',
      database: '2',
      password: 'secret',
      tls: 'verify',
    });
    expect(
      parseConnectionString('mongodb+srv://u:p@cluster0.example.net/app'),
    ).toMatchObject({
      engine: 'mongodb',
      tls: 'verify',
      host: 'cluster0.example.net',
    });
  });

  it('keeps every MongoDB replica host', () => {
    const parsed = parseConnectionString(
      'mongodb://u:p@a.example:27017,b.example:27017/app?replicaSet=rs0',
    );
    expect(parsed.host).toBe('a.example');
    expect(parsed.options).toMatchObject({
      hosts: 'a.example:27017,b.example:27017',
      replicaSet: 'rs0',
    });
  });

  it('reads IPv6 hosts without brackets', () => {
    expect(parseConnectionString('postgres://u@[::1]:5432/d').host).toBe('::1');
  });

  it('refuses unknown schemes, missing hosts and bad Redis databases', () => {
    expect(() => parseConnectionString('ftp://x')).toThrow(
      ConnectionStringError,
    );
    expect(() => parseConnectionString('db.example.com')).toThrow(
      ConnectionStringError,
    );
    expect(() => parseConnectionString('postgres://')).toThrow(
      ConnectionStringError,
    );
    expect(() => parseConnectionString('redis://h/abc')).toThrow(
      ConnectionStringError,
    );
  });

  it('never puts the password in an error message', () => {
    try {
      parseConnectionString('postgres://u:hunter2%zz@h/d');
      throw new Error('expected a failure');
    } catch (error) {
      expect(String(error)).not.toContain('hunter2');
    }
  });
});
