import { type AnsiSegment, hasAnsi, parseAnsi, stripAnsi } from "./ansi";

/** Levels as the log view colours them; syslog's eight collapse into these. */
export type LogLevel = "error" | "warn" | "notice" | "info" | "debug";

/** One request from an Nginx access log. */
export interface HttpRequestFields {
  ip: string;
  method?: string;
  path?: string;
  status: number;
  bytes?: number;
  referrer?: string;
  agent?: string;
}

/** A log line taken apart for display. Every field but `message` is optional. */
export interface LogLine {
  /** 1-based position in what was read. */
  n: number;
  /** The plain line, for search, copy and download. */
  text: string;
  /** When it happened, when the line says so with a time zone. */
  time?: Date;
  /** The time as written, when it has no zone (Nginx's error log, old syslog): shown as is. */
  timeText?: string;
  level?: LogLevel;
  /** The unit, program, container or host that wrote it. */
  source?: string;
  message: string;
  /** The message's colours, when it had terminal colour codes. */
  segments?: AnsiSegment[];
  /** A JSON object line (pino, winston, Docker's own), for the expandable view. */
  json?: Record<string, unknown>;
  http?: HttpRequestFields;
  /** A `tail` header between files ("==> app-out.log <=="). */
  header?: boolean;
}

/**
 * How to read the lines. `auto` recognises Nginx, syslog, ISO-timestamped
 * and JSON lines per line; `docker` and `compose` know their prefixes;
 * `plain` only finds levels and colours.
 */
export type LogFormat = "auto" | "docker" | "compose" | "nginx-access" | "nginx-error" | "plain";

const MONTHS: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

/** "203.0.113.7 - - [25/Dec/2026:10:00:00 +0000] "GET /x HTTP/1.1" 200 512 "-" "curl/8"" (combined, or common without the last two). */
const NGINX_ACCESS = /^(\S+) \S+ \S+ \[(\d{2})\/(\w{3})\/(\d{4}):(\d{2}:\d{2}:\d{2}) ([+-]\d{4})\] "(?:([A-Z]+) (\S+)(?: [^"]*)?|[^"]*)" (\d{3}) (\d+|-)(?: "((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)")?/;
/** "2026/12/25 10:00:00 [error] 123#123: *4 message" (server-local time, no zone). */
const NGINX_ERROR = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}:\d{2}:\d{2}) \[(\w+)\] \d+#\d+: (?:\*\d+ )?(.*)$/;
/** A leading ISO-8601 time: journald's short-iso, rsyslog's high-precision, Docker's --timestamps, PM2's --time. */
const ISO_PREFIX = /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?):?\s+(.*)$/;
/** Classic syslog: "Dec 25 10:00:00 host program[123]: message". */
const SYSLOG_CLASSIC = /^([A-Z][a-z]{2}) ([ \d]\d) (\d{2}:\d{2}:\d{2}) (.*)$/;
/** After a syslog time: "host program[pid]: message". */
const SYSLOG_REST = /^(\S+) ([^\s:[\]]+)(?:\[\d+\])?: (.*)$/;
/** Compose's "web-1  | message". */
const COMPOSE_PREFIX = /^([\w.-]+)\s+\| ?(.*)$/;
const TAIL_HEADER = /^==> (.+) <==$/;

/** Words that give a plain line's level away, as apps and tools write them. */
const LEVEL_WORDS: [RegExp, LogLevel][] = [
  [/\b(?:FATAL|PANIC|CRIT(?:ICAL)?|EMERG(?:ENCY)?|ALERT|ERR(?:OR)?|E!|Traceback|Unhandled|Exception)\b|\berror:/i, "error"],
  [/\b(?:WARN(?:ING)?|W!|DEPRECATED)\b|\bwarning:/i, "warn"],
  [/\bNOTICE\b/i, "notice"],
  [/\b(?:DEBUG|TRACE|VERBOSE)\b/i, "debug"],
  [/\bINFO\b/i, "info"],
];

/** Syslog and Nginx level names. */
const LEVEL_NAMES: Record<string, LogLevel> = {
  emerg: "error",
  alert: "error",
  crit: "error",
  critical: "error",
  err: "error",
  error: "error",
  fatal: "error",
  panic: "error",
  warn: "warn",
  warning: "warn",
  notice: "notice",
  info: "info",
  information: "info",
  debug: "debug",
  trace: "debug",
  verbose: "debug",
};

/** pino's numeric levels. */
function pinoLevel(n: number): LogLevel {
  if (n >= 50) return "error";
  if (n >= 40) return "warn";
  if (n >= 30) return "info";
  return "debug";
}

/** syslog priority 0-7 (journald). */
export function levelFromPriority(priority: number): LogLevel {
  if (priority <= 3) return "error";
  if (priority === 4) return "warn";
  if (priority === 5) return "notice";
  if (priority === 6) return "info";
  return "debug";
}

/** The level a status code means: 5xx went wrong on the server, 4xx at the client. */
function levelFromStatus(status: number): LogLevel {
  if (status >= 500) return "error";
  if (status >= 400) return "warn";
  return "info";
}

/** A Date from an ISO-ish string, trimming nanoseconds Docker writes and JS can't read. */
function isoDate(text: string): Date | undefined {
  const normal = text
    .replace(" ", "T")
    .replace(",", ".")
    .replace(/(\.\d{3})\d+/, "$1")
    .replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const d = new Date(normal);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

function levelFromText(message: string): LogLevel | undefined {
  for (const [pattern, level] of LEVEL_WORDS) if (pattern.test(message)) return level;
  return undefined;
}

/** A JSON object line's useful fields: message, level, time, source. */
function fromJson(line: LogLine, value: Record<string, unknown>): void {
  line.json = value;
  const msg = value.msg ?? value.message ?? value.log ?? value.event;
  if (typeof msg === "string") line.message = msg.replace(/\n$/, "");
  const level = value.level ?? value.severity ?? value.lvl;
  if (typeof level === "number") line.level = pinoLevel(level);
  else if (typeof level === "string") line.level = LEVEL_NAMES[level.toLowerCase()] ?? line.level;
  const time = value.time ?? value.timestamp ?? value.ts ?? value["@timestamp"];
  if (!line.time && !line.timeText) {
    if (typeof time === "number") line.time = new Date(time < 1e12 ? time * 1000 : time);
    else if (typeof time === "string") line.time = isoDate(time);
  }
  const source = value.name ?? value.logger ?? value.service ?? value.context;
  if (!line.source && typeof source === "string") line.source = source;
}

/** The message's own structure: JSON, colours, and a level from its words. */
function readMessage(line: LogLine, rawMessage: string): void {
  const message = stripAnsi(rawMessage);
  line.message = message;
  if (hasAnsi(rawMessage)) {
    const segments = parseAnsi(rawMessage);
    if (segments.some((s) => s.tone || s.bold)) line.segments = segments;
  }
  const trimmed = message.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const value: unknown = JSON.parse(trimmed);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        line.segments = undefined;
        fromJson(line, value as Record<string, unknown>);
      }
    } catch {
      // Not JSON after all: shown as text.
    }
  }
  line.level ??= levelFromText(line.message);
}

function nginxAccess(line: LogLine, m: RegExpMatchArray): void {
  const [, ip = "", day = "", mon = "", year = "", clock = "", zone = "", method, path, status = "0", bytes = "-", referrer, agent] = m;
  line.time = isoDate(`${year}-${String((MONTHS[mon] ?? 0) + 1).padStart(2, "0")}-${day}T${clock}${zone}`);
  const code = Number(status);
  line.http = {
    ip,
    status: code,
    ...(method ? { method } : {}),
    ...(path ? { path } : {}),
    ...(bytes !== "-" ? { bytes: Number(bytes) } : {}),
    ...(referrer && referrer !== "-" ? { referrer } : {}),
    ...(agent && agent !== "-" ? { agent } : {}),
  };
  line.level = levelFromStatus(code);
  line.source = ip;
  line.message = method && path ? `${method} ${path}` : stripAnsi(m.input ?? "");
}

function nginxError(line: LogLine, m: RegExpMatchArray): void {
  const [, year = "", month = "", day = "", clock = "", level = "", message = ""] = m;
  line.timeText = `${year}-${month}-${day} ${clock}`;
  line.level = LEVEL_NAMES[level.toLowerCase()] ?? "info";
  line.source = "nginx";
  line.message = message;
}

/** A line after its time: "host program[pid]: message", or just a message. */
function afterTime(line: LogLine, rest: string, syslogShape: boolean): void {
  const sys = syslogShape ? SYSLOG_REST.exec(rest) : null;
  if (sys) {
    line.source = at(sys, 2);
    readMessage(line, at(sys, 3));
    return;
  }
  readMessage(line, rest);
}

/** A capture group, empty when it didn't take part. */
function at(m: RegExpMatchArray, i: number): string {
  return m[i] ?? "";
}

/** One line taken apart. `n` is its 1-based position. */
export function parseLogLine(raw: string, n: number, format: LogFormat = "auto"): LogLine {
  const text = stripAnsi(raw);
  const line: LogLine = { n, text, message: text };

  const header = TAIL_HEADER.exec(text);
  if (header) {
    line.header = true;
    line.message = at(header, 1);
    return line;
  }

  let rest = raw;
  if (format === "compose") {
    const m = COMPOSE_PREFIX.exec(stripAnsi(rest));
    if (m) {
      line.source = at(m, 1);
      rest = at(m, 2);
    }
  }
  if (format === "docker" || format === "compose") {
    const m = ISO_PREFIX.exec(rest);
    if (m) {
      line.time = isoDate(at(m, 1));
      rest = at(m, 2);
    }
    readMessage(line, rest);
    return line;
  }

  if (format === "auto" || format === "nginx-access") {
    const m = NGINX_ACCESS.exec(text);
    if (m) {
      nginxAccess(line, m);
      return line;
    }
  }
  if (format === "auto" || format === "nginx-error") {
    const m = NGINX_ERROR.exec(text);
    if (m) {
      nginxError(line, m);
      return line;
    }
  }
  if (format === "auto") {
    const iso = ISO_PREFIX.exec(rest);
    if (iso) {
      line.time = isoDate(at(iso, 1));
      afterTime(line, at(iso, 2), true);
      return line;
    }
    const classic = SYSLOG_CLASSIC.exec(text);
    if (classic) {
      line.timeText = `${at(classic, 1)} ${at(classic, 2).trim()} ${at(classic, 3)}`;
      afterTime(line, at(classic, 4), true);
      return line;
    }
  }
  readMessage(line, rest);
  return line;
}

/** Text split into parsed lines; a trailing newline adds no empty line. */
export function parseLogText(text: string, format: LogFormat = "auto"): LogLine[] {
  if (!text) return [];
  const raw = text.split("\n");
  if (raw.at(-1) === "") raw.pop();
  return raw.map((line, i) => parseLogLine(line, i + 1, format));
}

/**
 * Compose's output starts each line with "service  | "; PM2's and a
 * container's don't. Read from the first lines, so a page that shows
 * either (an app's logs) picks the right one.
 */
export function guessAppLogFormat(text: string): LogFormat {
  const sample = text.split("\n", 20).filter(Boolean);
  const compose = sample.filter((l) => COMPOSE_PREFIX.test(l)).length;
  return sample.length > 0 && compose * 2 >= sample.length ? "compose" : "docker";
}

/** The format a log file is in, from its path: Nginx's access and error logs have their own. */
export function formatForPath(path: string): LogFormat {
  const name = path.split("/").pop() ?? "";
  if (/access\.log(\.\d+)?$/.test(name)) return "nginx-access";
  if (path.includes("/nginx/") && /error\.log(\.\d+)?$/.test(name)) return "nginx-error";
  return "auto";
}
