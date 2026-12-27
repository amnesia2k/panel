import { redactStatement } from './redact';

describe('redactStatement', () => {
  it('replaces strings and numbers with ?', () => {
    expect(
      redactStatement("SELECT * FROM users WHERE email = 'a@b.c' AND id > 42"),
    ).toBe('SELECT * FROM users WHERE email = ? AND id > ?');
  });

  it('handles doubled quotes and backslash escapes', () => {
    expect(
      redactStatement("UPDATE t SET note = 'it''s \\' fine' WHERE x = 1"),
    ).toBe('UPDATE t SET note = ? WHERE x = ?');
  });

  it('keeps identifiers with digits and quoted identifiers', () => {
    expect(redactStatement('SELECT col_2, "Table 9".a1 FROM t1 LIMIT 10')).toBe(
      'SELECT col_2, "Table 9".a1 FROM t1 LIMIT ?',
    );
    expect(redactStatement('SELECT `order 1` FROM `db`.`t`')).toBe(
      'SELECT `order 1` FROM `db`.`t`',
    );
  });

  it('drops comments and dollar-quoted bodies', () => {
    expect(
      redactStatement(
        '-- token abc123\nSELECT 1 /* secret */ , $$body$$, $x$more$x$, $1 # note',
      ),
    ).toBe('SELECT ?   , ?, ?, $1');
  });

  it('redacts prefixed strings and decimals', () => {
    expect(redactStatement("SELECT E'\\n', X'ff', 3.14, 1e10")).toBe(
      'SELECT ?, ?, ?, ?',
    );
  });
});
