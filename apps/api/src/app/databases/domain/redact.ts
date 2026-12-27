/**
 * The query history and the logs keep the shape of a statement, never its
 * values: `WHERE email = 'a@b.c'` becomes `WHERE email = ?`. Literals can
 * hold personal data or secrets (an UPDATE that sets a password hash).
 * Comments go too, since people paste notes and tokens into them.
 *
 * This is a tokenizer, not a parser: it only needs to tell strings,
 * comments and numbers from identifiers.
 */
export function redactStatement(sql: string): string {
  let out = '';
  let i = 0;
  const n = sql.length;
  const isIdentChar = (c: string | undefined) =>
    c !== undefined && /[A-Za-z0-9_$]/.test(c);

  while (i < n) {
    const c = sql[i] ?? '';
    const next = sql[i + 1];

    // -- line comment / # line comment (MySQL)
    if ((c === '-' && next === '-') || c === '#') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? n : end;
      continue;
    }
    // /* block comment */
    if (c === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      out += ' ';
      continue;
    }
    // 'string', E'string', X'hex', B'bits', N'national'
    if (
      c === "'" ||
      (/[EeXxBbNn]/.test(c) && next === "'" && !isIdentChar(sql[i - 1]))
    ) {
      i += c === "'" ? 1 : 2;
      while (i < n) {
        if (sql[i] === '\\') {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += '?';
      continue;
    }
    // $$body$$ or $tag$body$tag$ (PostgreSQL); $1 placeholders stay.
    if (c === '$' && !isIdentChar(sql[i - 1])) {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        i = end === -1 ? n : end + tag[0].length;
        out += '?';
        continue;
      }
    }
    // "identifier" and `identifier` are kept whole.
    if (c === '"' || c === '`') {
      const end = sql.indexOf(c, i + 1);
      const stop = end === -1 ? n : end + 1;
      out += sql.slice(i, stop);
      i = stop;
      continue;
    }
    // Numbers that aren't part of an identifier (t1, col_2 stay).
    if (/[0-9]/.test(c) && !isIdentChar(sql[i - 1])) {
      const number = /^(?:0x[0-9a-fA-F]+|\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/.exec(
        sql.slice(i),
      );
      const length = number?.[0].length ?? 1;
      if (!isIdentChar(sql[i + length])) {
        out += '?';
        i += length;
        continue;
      }
    }
    if (isIdentChar(c)) {
      const word = /^[A-Za-z0-9_$]+/.exec(sql.slice(i))?.[0] ?? c;
      out += word;
      i += word.length;
      continue;
    }
    out += c;
    i += 1;
  }
  return out.replace(/[ \t]+\n/g, '\n').trim();
}
