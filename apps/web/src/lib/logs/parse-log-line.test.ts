import { describe, expect, it } from "vitest";
import { parseAnsi, stripAnsi } from "./ansi";
import { levelFromPriority, parseLogLine, parseLogText } from "./parse-log-line";

const ESC = "\u001b";

describe("ansi", () => {
  it("turns colour codes into segments and drops other escapes", () => {
    const line = `${ESC}[31merror${ESC}[0m: ${ESC}[1mboom${ESC}[22m${ESC}]0;title\u0007 ${ESC}[2Kdone`;
    expect(stripAnsi(line)).toBe("error: boom done");
    expect(parseAnsi(line)).toEqual([{ text: "error", tone: "danger" }, { text: ": " }, { text: "boom", bold: true }, { text: " done" }]);
  });

  it("keeps only what a progress bar drew last", () => {
    expect(stripAnsi("10%\r50%\rdone")).toBe("done");
  });

  it("never passes markup through as anything but text", () => {
    expect(stripAnsi("<script>x</script>")).toBe("<script>x</script>");
  });
});

describe("parseLogLine", () => {
  it("takes an Nginx access line apart", () => {
    const line = parseLogLine('203.0.113.7 - - [25/Dec/2026:10:00:00 +0000] "GET /api/x?y=1 HTTP/1.1" 502 157 "-" "curl/8.5"', 1);
    expect(line.http).toEqual({ ip: "203.0.113.7", method: "GET", path: "/api/x?y=1", status: 502, bytes: 157, agent: "curl/8.5" });
    expect(line.level).toBe("error");
    expect(line.time?.toISOString()).toBe("2026-12-25T10:00:00.000Z");
  });

  it("reads a request Nginx couldn't parse", () => {
    const line = parseLogLine('198.51.100.2 - - [25/Dec/2026:10:00:00 +0100] "\\x16\\x03" 400 150 "-" "-"', 1);
    expect(line.http?.status).toBe(400);
    expect(line.http?.method).toBeUndefined();
    expect(line.level).toBe("warn");
  });

  it("takes an Nginx error line apart, keeping its zone-less time as written", () => {
    const line = parseLogLine("2026/12/25 10:00:00 [crit] 812#812: *3 connect() failed", 1);
    expect(line).toMatchObject({ timeText: "2026-12-25 10:00:00", level: "error", source: "nginx", message: "connect() failed" });
  });

  it("reads journald and rsyslog lines with their program", () => {
    const line = parseLogLine("2026-12-25T10:00:00+0000 web sshd[912]: Failed password for root", 1);
    expect(line).toMatchObject({ source: "sshd", message: "Failed password for root" });
    expect(line.time?.toISOString()).toBe("2026-12-25T10:00:00.000Z");
    const classic = parseLogLine("Dec 25 10:00:00 web CRON[1]: (root) CMD (true)", 1);
    expect(classic).toMatchObject({ timeText: "Dec 25 10:00:00", source: "CRON" });
  });

  it("reads Docker's nanosecond timestamps and Compose's service prefix", () => {
    const docker = parseLogLine("2026-12-25T10:00:00.123456789Z WARN slow query", 1, "docker");
    expect(docker.time?.toISOString()).toBe("2026-12-25T10:00:00.123Z");
    expect(docker).toMatchObject({ level: "warn", message: "WARN slow query" });
    const compose = parseLogLine("web-1  | 2026-12-25T10:00:00Z listening", 1, "compose");
    expect(compose).toMatchObject({ source: "web-1", message: "listening" });
  });

  it("reads pino JSON lines", () => {
    const line = parseLogLine('{"level":50,"time":1798192800000,"name":"api","msg":"db down","err":{"code":"ECONNREFUSED"}}', 1, "plain");
    expect(line).toMatchObject({ level: "error", source: "api", message: "db down" });
    expect(line.json?.err).toEqual({ code: "ECONNREFUSED" });
  });

  it("finds a plain line's level and keeps its colours", () => {
    const line = parseLogLine(`${ESC}[33mwarning:${ESC}[39m disk almost full`, 1, "plain");
    expect(line.level).toBe("warn");
    expect(line.message).toBe("warning: disk almost full");
    expect(line.segments?.[0]).toEqual({ text: "warning:", tone: "amber" });
    expect(parseLogLine("all good", 1).level).toBeUndefined();
  });

  it("marks tail's headers between files", () => {
    expect(parseLogLine("==> /home/a/.pm2/logs/app-error.log <==", 1)).toMatchObject({ header: true, message: "/home/a/.pm2/logs/app-error.log" });
  });
});

describe("parseLogText", () => {
  it("numbers lines and ignores the trailing newline", () => {
    expect(parseLogText("a\nb\n").map((l) => [l.n, l.text])).toEqual([
      [1, "a"],
      [2, "b"],
    ]);
    expect(parseLogText("")).toEqual([]);
  });

  // A guard against a pattern that backtracks badly (seconds per line), not a benchmark:
  // the budget leaves room for a busy CI runner.
  it("parses 5,000 lines, and long hostile ones, without stalling", () => {
    const text = Array.from({ length: 5000 }, (_, i) => `2026-12-25T10:00:00Z host app[1]: line ${i} ERROR maybe`).join("\n");
    const hostile = `1.2.3.4 - - [25/Dec/2026:10:00:00 +0000] "${'\\"'.repeat(2000)}`;
    const started = performance.now();
    expect(parseLogText(text)).toHaveLength(5000);
    parseLogLine(hostile, 1);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});

describe("levelFromPriority", () => {
  it("maps syslog priorities", () => {
    expect([0, 3, 4, 5, 6, 7].map(levelFromPriority)).toEqual(["error", "error", "warn", "notice", "info", "debug"]);
  });
});
