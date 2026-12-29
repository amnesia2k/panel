import {
  ArgumentMetadata,
  BadRequestException,
  Injectable,
  PipeTransform,
} from '@nestjs/common';
import { ErrorCodes } from '../exceptions/error-codes.enum';

/**
 * Global input inspection. Registered FIRST in main.ts, before ValidationPipe.
 *
 * What it does: rejects (400) any body/query/param string that carries
 * executable markup or an active URI, and any prototype-pollution key.
 * What it does NOT do: rewrite input, or stop SQL/NoSQL injection. SQL injection
 * is stopped by parameterized queries (Drizzle / ORM); Mongo operator injection
 * is stopped by typed DTOs + `whitelist` + `forbidNonWhitelisted`.
 *
 * Reject, never mutate: silently "cleaning" input corrupts data and hides attacks.
 * Output is still escaped at every HTML sink (emails, PDFs, server HTML).
 *
 * Reference implementation: vocintervue-server/src/common/pipes/xss.pipe.ts
 */

const MAX_NESTING_DEPTH = 20;
const MAX_VISITED_VALUES = 10_000;

/** Secrets: never inspected (a password may legitimately contain `<`). */
const OPAQUE_FIELDS = new Set([
  'password',
  'authpassword',
  'oldpassword',
  'currentpassword',
  'newpassword',
  'confirmpassword',
  'pin',
  'otp',
  'verificationcode',
  'credential',
  'accesstoken',
  'refreshtoken',
  'secret',
  // A Git host's access token (app recipe).
  'token',
  // A database connection string carries its password (Databases).
  'connectionstring',
  // A database administrator's login, typed once to create the panel's
  // own account (Databases › Let the panel log in).
  'adminpassword',
  // An SSH tunnel's private key and its passphrase (Databases › connection).
  'sshprivatekey',
  'sshpassphrase',
]);

/**
 * Plain-text fields that may legitimately contain code samples (`<Button<T>>`,
 * `x < y`). Add per project. They MUST be escaped wherever they are rendered.
 */
const NARRATIVE_TEXT_FIELDS = new Set<string>([
  // An app's shell commands: `npm ci --only=production` looks like an
  // event handler, `a > b` like markup. Shown as React text, run by the
  // app's own account, never written into a page.
  'installcommand',
  'buildcommand',
  'migratecommand',
  'startcommand',
  // An app's .env file: `MAIL_FROM=Shop <shop@example.com>`. Shown only in
  // a textarea, which renders it as text.
  'envfile',
  // A tool's config file (~/.vimrc, init.lua): Vim mappings are written
  // <leader>w and <CR>. Shown only in a textarea, saved as the account.
  'configfile',
  // A file saved from the code editor (TSX, HTML, Markdown are markup by
  // nature). Shown only inside the editor, which renders text, and saved
  // as the folder's owner.
  'filecontent',
  // The code editor's language-server messages (POST /editor/lsp/:id/
  // messages): JSON carrying source files. Handed only to the language
  // server (which the helper checks them for), never rendered.
  'lspmessages',
  // Shell aliases (Settings › Prompt, aliases and PATH): `ll=ls -l > out`
  // reads like markup. Shown as React text, written only into the
  // account's own ~/.bashrc, single-quoted.
  'aliases',
  // SQL from the Databases query editor and saved queries (`a < b`,
  // `'<p>'` as a value), and a value typed into a row filter. Shown only
  // in the editor or as React text, sent to the database as a statement
  // or a bound parameter, never written into a page.
  'sql',
  'statement',
  'filtertext',
  // A value typed into a cell or a new row (Databases › Browse): a column
  // may hold HTML on purpose. Sent only as a bound parameter, shown as
  // React text in the grid and the preview, never written into a page.
  'cellvalue',
  // The same for key-value stores (a cached HTML fragment, set members)
  // and a document typed as Extended JSON (a field may hold HTML). Sent
  // to the database as a command argument or a parsed document, shown
  // as text in the preview and the editor.
  'cellvalues',
  'documentjson',
  // A search engine's query DSL and line protocol for a time-series write
  // (Databases, 7.5): JSON or text that may hold any value, HTML included.
  // Sent to the engine as a request body, shown as text in the editor and
  // the preview, never written into a page.
  'searchbody',
  'lineprotocol',
  // A site's Nginx configuration as the admin edited it (the site form's
  // last step): `add_header Content-Security-Policy "img-src data:"` reads
  // like an active URI. Shown only in the editor and the preview's diff
  // as text, checked by nginx -t, never written into a page.
  'customconfig',
]);

/**
 * Fields that carry HTML on purpose and are cleaned by their own handler with a
 * strict allowlist (sanitize-html). Add per project, one handler per field.
 */
const SANITIZED_HTML_FIELDS = new Set<string>([]);

const DANGEROUS_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

const ACTIVE_MARKUP_PATTERNS = [
  /<\s*\/?\s*[a-z][^>]*>/i, // any HTML tag
  /\bon[a-z0-9_-]+\s*=/i, // event handler attributes
  /\bsrcdoc\s*=/i,
  /(?:javascript|vbscript)\s*:/i, // active URIs
  /data\s*:\s*(?:text\/html|image\/svg\+xml)/i,
  /expression\s*\(/i, // CSS expression()
] as const;

/** `new_password`, `newPassword` and `new-password` all match `newpassword`. */
function normalizeFieldName(value: string): string {
  return value.replace(/[_-]/g, '').toLowerCase();
}

function decodeHtmlEntities(value: string): string {
  const namedEntities: Readonly<Record<string, string>> = {
    amp: '&',
    colon: ':',
    gt: '>',
    lt: '<',
    newline: '\n',
    quot: '"',
    tab: '\t',
  };
  return value
    .replace(
      /&#(?:x([0-9a-f]+)|([0-9]+));?/gi,
      (
        entity,
        hexadecimal: string | undefined,
        decimal: string | undefined,
      ) => {
        const codePoint = Number.parseInt(
          hexadecimal ?? decimal ?? '',
          hexadecimal ? 16 : 10,
        );
        return Number.isInteger(codePoint) &&
          codePoint >= 0 &&
          codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : entity;
      },
    )
    .replace(/&([a-z]+);?/gi, (entity, name: string) => {
      return namedEntities[name.toLowerCase()] ?? entity;
    });
}

/** Undo the usual obfuscation (entities, URL-encoding twice, control chars). */
function canonicalizeForInspection(value: string): string {
  let canonical = value.normalize('NFKC');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    canonical = decodeHtmlEntities(canonical);
    try {
      canonical = decodeURIComponent(canonical);
    } catch {
      break;
    }
  }
  return canonical
    .split('')
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return !(
        codePoint <= 8 ||
        codePoint === 11 ||
        codePoint === 12 ||
        (codePoint >= 14 && codePoint <= 31) ||
        codePoint === 127
      );
    })
    .join('');
}

export function hasActiveMarkup(value: string): boolean {
  const canonical = canonicalizeForInspection(value);
  return ACTIVE_MARKUP_PATTERNS.some((pattern) => pattern.test(canonical));
}

function isRecord(value: object): value is Record<string, unknown> {
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

@Injectable()
export class XssSanitizationPipe implements PipeTransform<unknown, unknown> {
  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    if (!['body', 'query', 'param'].includes(metadata.type)) return value;
    this.inspect(value, undefined, 0, { visited: 0 });
    return value;
  }

  private inspect(
    value: unknown,
    fieldName: string | undefined,
    depth: number,
    budget: { visited: number },
  ): void {
    budget.visited += 1;
    if (depth > MAX_NESTING_DEPTH || budget.visited > MAX_VISITED_VALUES) {
      throw this.invalid('Request structure exceeds safe inspection limits');
    }

    const normalizedField = fieldName
      ? normalizeFieldName(fieldName)
      : undefined;
    if (normalizedField && OPAQUE_FIELDS.has(normalizedField)) return;

    if (typeof value === 'string') {
      if (normalizedField && NARRATIVE_TEXT_FIELDS.has(normalizedField)) return;
      if (normalizedField && SANITIZED_HTML_FIELDS.has(normalizedField)) return;
      if (hasActiveMarkup(value)) {
        throw this.invalid('Input contains executable markup or an active URI');
      }
      return;
    }

    if (Array.isArray(value)) {
      for (const item of value) {
        this.inspect(item, fieldName, depth + 1, budget);
      }
      return;
    }

    if (value === null || typeof value !== 'object' || !isRecord(value)) return;
    for (const key of Object.keys(value)) {
      if (DANGEROUS_KEYS.has(key.toLowerCase())) {
        throw this.invalid('Request contains a prohibited object key');
      }
      this.inspect(value[key], key, depth + 1, budget);
    }
  }

  private invalid(message: string): BadRequestException {
    return new BadRequestException({
      message,
      code: ErrorCodes.INVALID_INPUT,
    });
  }
}
