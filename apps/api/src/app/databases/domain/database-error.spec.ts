import { DatabaseError, scrubSecrets, toDatabaseError } from './database-error';

describe('toDatabaseError', () => {
  it('maps PostgreSQL codes', () => {
    expect(
      toDatabaseError(
        {
          code: '28P01',
          message: 'password authentication failed for user "x"',
        },
        [],
      ).kind,
    ).toBe('wrong_password');
    expect(toDatabaseError({ code: '3D000' }, []).kind).toBe(
      'database_missing',
    );
    expect(toDatabaseError({ code: '25006' }, []).kind).toBe('read_only');
    expect(
      toDatabaseError(
        {
          code: '57014',
          message: 'canceling statement due to statement timeout',
        },
        [],
      ).kind,
    ).toBe('timeout');
    expect(
      toDatabaseError(
        { code: '57014', message: 'canceling statement due to user request' },
        [],
      ).kind,
    ).toBe('cancelled');
  });

  it('maps MySQL errnos', () => {
    expect(
      toDatabaseError({ errno: 1045, code: 'ER_ACCESS_DENIED_ERROR' }, []).kind,
    ).toBe('wrong_password');
    expect(toDatabaseError({ errno: 1792 }, []).kind).toBe('read_only');
    expect(toDatabaseError({ errno: 3024 }, []).kind).toBe('timeout');
    expect(toDatabaseError({ errno: 1969 }, []).kind).toBe('timeout');
    expect(toDatabaseError({ errno: 1317 }, []).kind).toBe('cancelled');
  });

  it('maps network and TLS failures', () => {
    expect(
      toDatabaseError(
        { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 10.0.0.1:5432' },
        [],
      ).kind,
    ).toBe('unreachable');
    expect(
      toDatabaseError({ code: 'SELF_SIGNED_CERT_IN_CHAIN' }, []).kind,
    ).toBe('tls_unverified');
    expect(
      toDatabaseError(
        {
          message:
            'no pg_hba.conf entry for host "1.2.3.4", user "u", database "d", no encryption',
        },
        [],
      ).kind,
    ).toBe('tls_required');
    expect(
      toDatabaseError(
        { message: 'The server does not support SSL connections' },
        [],
      ).kind,
    ).toBe('tls_required');
  });

  it('keeps the database message for query errors, scrubbed', () => {
    const error = toDatabaseError(
      { code: '42601', message: 'syntax error at or near "hunter2"' },
      ['hunter2'],
    );
    expect(error).toBeInstanceOf(DatabaseError);
    expect(error.kind).toBe('query_failed');
    expect(error.message).toBe('syntax error at or near "********"');
  });

  it('never repeats a password or a connection string', () => {
    expect(
      scrubSecrets('failed for postgres://u:s3cret@h/d and s3cret', ['s3cret']),
    ).toBe('failed for [connection string] and ********');
  });
});
