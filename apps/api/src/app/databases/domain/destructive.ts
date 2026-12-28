/**
 * Spots statements that may destroy a lot of data at once, so the page
 * can ask for the database's name to be typed first (PLAN.md 5.9.5).
 *
 * This is a confirmation step, not a security boundary: read-only
 * connections are the boundary (the engine refuses the change), and a
 * statement written to slip past this check only skips a prompt its
 * author would have answered anyway. So it errs towards asking: a false
 * alarm costs a typed name, a miss costs a table.
 */
export interface Classification {
  destructive: boolean;
  /** Why, in plain words, when destructive. */
  reason?: string;
}

export type SqlFlavour =
  | 'postgresql'
  | 'mysql'
  | 'sqlite'
  | 'mssql'
  | 'oracle'
  | 'cql';

interface Token {
  /** Upper-cased word, or a single punctuation character. */
  text: string;
  word: boolean;
  depth: number;
}

/**
 * Words and the punctuation that matters (parentheses, semicolons), with
 * strings, quoted names and comments skipped: `'DROP TABLE x'` in a value
 * is not a DROP.
 */
export function sqlTokens(sql: string, flavour: SqlFlavour): Token[] {
  const tokens: Token[] = [];
  let depth = 0;
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i] ?? '';
    const next = sql[i + 1];
    if ((c === '-' && next === '-') || (c === '#' && flavour === 'mysql')) {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? n : end + 1;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    if (
      c === "'" ||
      c === '"' ||
      c === '`' ||
      (c === '[' && (flavour === 'sqlite' || flavour === 'mssql'))
    ) {
      const close = c === '[' ? ']' : c;
      i += 1;
      while (i < n) {
        if (sql[i] === '\\' && flavour === 'mysql' && c !== '`') {
          i += 2;
          continue;
        }
        if (sql[i] === close) {
          if (sql[i + 1] === close && close !== ']') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      // A quoted name still counts as a word (an identifier), never a keyword.
      tokens.push({ text: '"', word: false, depth });
      continue;
    }
    // CQL writes $$…$$ strings too.
    if (c === '$' && (flavour === 'postgresql' || flavour === 'cql')) {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        i = end === -1 ? n : end + tag[0].length;
        tokens.push({ text: '"', word: false, depth });
        continue;
      }
    }
    if (/[A-Za-z_]/.test(c)) {
      const word = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(sql.slice(i))?.[0] ?? c;
      tokens.push({ text: word.toUpperCase(), word: true, depth });
      i += word.length;
      continue;
    }
    if (c === '(') {
      tokens.push({ text: c, word: false, depth });
      depth += 1;
    } else if (c === ')') {
      depth = Math.max(0, depth - 1);
      tokens.push({ text: c, word: false, depth });
    } else if (c === ';' || c === ',') {
      tokens.push({ text: c, word: false, depth });
    }
    i += 1;
  }
  return tokens;
}

/**
 * The word before which UPDATE or DELETE starts a statement: the start,
 * after `;` or `(`, after a WITH clause's `)`, or after EXPLAIN ANALYZE
 * (which runs it). Elsewhere they are part of something else: ON DELETE
 * CASCADE, FOR UPDATE, ON DUPLICATE KEY UPDATE, GRANT UPDATE.
 */
function startsStatement(tokens: Token[], index: number): boolean {
  const before = tokens[index - 1];
  if (!before) return true;
  if (before.text === ';' || before.text === '(' || before.text === ')')
    return true;
  return (
    before.word && (before.text === 'ANALYZE' || before.text === 'VERBOSE')
  );
}

/** Whether a WHERE follows at the same depth before the statement ends. */
function hasWhere(tokens: Token[], index: number): boolean {
  const depth = tokens[index]?.depth ?? 0;
  for (let j = index + 1; j < tokens.length; j += 1) {
    const token = tokens[j];
    if (!token) break;
    if (token.depth < depth) break;
    if (token.depth === depth && token.text === ';') break;
    if (token.depth === depth && token.text === ')') break;
    if (token.depth === depth && token.word && token.text === 'WHERE')
      return true;
  }
  return false;
}

/** Classifies one SQL statement (or several, any of which may be destructive). */
export function classifySql(sql: string, flavour: SqlFlavour): Classification {
  const tokens = sqlTokens(sql, flavour);
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token?.word) continue;
    switch (token.text) {
      case 'DROP':
        // DROP TABLE, and ALTER TABLE ... DROP COLUMN. "ON DROP" doesn't exist.
        return {
          destructive: true,
          reason:
            'It drops something (a table, column, index or database). What it held is gone for good.',
        };
      case 'TRUNCATE':
        return {
          destructive: true,
          reason: 'It empties a whole table.',
        };
      case 'DELETE':
      case 'UPDATE':
        if (startsStatement(tokens, i) && !hasWhere(tokens, i)) {
          return {
            destructive: true,
            reason:
              token.text === 'DELETE'
                ? 'It deletes without a WHERE, so every row in the table goes.'
                : 'It updates without a WHERE, so every row in the table changes.',
          };
        }
        break;
      default:
        break;
    }
  }
  return { destructive: false };
}

/** Redis commands that wipe a whole database (for the key-value console). */
export function classifyRedisCommand(argv: readonly string[]): Classification {
  const name = (argv[0] ?? '').toUpperCase();
  if (name === 'FLUSHDB' || name === 'FLUSHALL') {
    return {
      destructive: true,
      reason:
        name === 'FLUSHALL'
          ? 'It deletes every key in every database on this server.'
          : 'It deletes every key in this database.',
    };
  }
  return { destructive: false };
}

/**
 * A pipeline's writing stage: $out replaces the whole target collection
 * with the results, so whatever it held before is gone; $merge only adds
 * or updates documents.
 */
export function classifyMongoPipeline(
  writingStage: string | null,
): Classification {
  if (writingStage === '$out') {
    return {
      destructive: true,
      reason:
        '$out replaces its target collection with the results: every document it held before is gone.',
    };
  }
  return { destructive: false };
}

/** MongoDB operations that drop or empty a collection or database. */
export function classifyMongoOperation(
  operation: string,
  filter?: unknown,
): Classification {
  if (
    operation === 'drop' ||
    operation === 'dropDatabase' ||
    operation === 'dropIndexes'
  ) {
    return {
      destructive: true,
      reason:
        'It drops a collection, index or database. What it held is gone for good.',
    };
  }
  const empty =
    filter === undefined ||
    (typeof filter === 'object' &&
      filter !== null &&
      Object.keys(filter).length === 0);
  if ((operation === 'deleteMany' || operation === 'updateMany') && empty) {
    return {
      destructive: true,
      reason:
        operation === 'deleteMany'
          ? 'It deletes with an empty filter, so every document goes.'
          : 'It updates with an empty filter, so every document changes.',
    };
  }
  return { destructive: false };
}

/**
 * Cypher that may destroy a lot at once: dropping an index, constraint or
 * database, or a DELETE (DETACH DELETE) in a query that names no WHERE
 * and no property to match on, such as MATCH (n) DETACH DELETE n.
 * Strings and comments are skipped like SQL's (Cypher shares the syntax).
 */
export function classifyCypher(query: string): Classification {
  const tokens = sqlTokens(query, 'postgresql');
  const words = tokens.filter((token) => token.word).map((token) => token.text);
  if (words.includes('DROP')) {
    return {
      destructive: true,
      reason:
        'It drops an index, a constraint or a database. What it held is gone for good.',
    };
  }
  const narrowed =
    words.includes('WHERE') || /\{\s*[A-Za-z_`]/.test(stripCypherStrings(query));
  if (words.includes('DELETE') && !narrowed) {
    return {
      destructive: true,
      reason:
        'It deletes without a WHERE or a property to match on, so every node or relationship it matches goes, with no undo.',
    };
  }
  return { destructive: false };
}

/** The query with its string literals blanked, so a { inside a string isn't a property map. */
function stripCypherStrings(query: string): string {
  // One pass, not a regular expression: an unclosed quote followed by many
  // backslashes made the regex retry from every position (quadratic time).
  let out = '';
  let quote = '';
  for (let i = 0; i < query.length; i += 1) {
    const ch = query[i] ?? '';
    if (quote === '') {
      if (ch === "'" || ch === '"') {
        quote = ch;
        out += "''";
      } else out += ch;
    } else if (ch === '\\') i += 1;
    else if (ch === quote) quote = '';
  }
  return out;
}
