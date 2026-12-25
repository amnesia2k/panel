import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// A stand-in for a project's own eslint: flags `var`, ignores ignored.js.
const FAKE_ESLINT = `
class ESLint {
  constructor(options) { this.cwd = options.cwd; }
  async isPathIgnored(file) { return file.endsWith("ignored.js"); }
  async lintText(text) {
    const messages = text.includes("var ")
      ? [{ line: 1, column: 1, endLine: 1, endColumn: 4, severity: 2, message: "Unexpected var.", ruleId: "no-var" }]
      : [];
    return [{ messages }];
  }
}
module.exports = { ESLint };
`;

let project;
beforeAll(() => {
  project = mkdtempSync(join(tmpdir(), "panel-eslint-"));
  mkdirSync(join(project, "node_modules", "eslint"), { recursive: true });
  writeFileSync(join(project, "package.json"), "{}");
  writeFileSync(join(project, "node_modules", "eslint", "package.json"), JSON.stringify({ name: "eslint", main: "index.js" }));
  writeFileSync(join(project, "node_modules", "eslint", "index.js"), FAKE_ESLINT);
});
afterAll(() => rmSync(project, { recursive: true, force: true }));

/** Starts the server and returns send() and next(predicate). */
function startServer() {
  // Under bun, --no-install: bun would otherwise fetch a missing eslint
  // from the registry, which node (what the server runs on) never does.
  const runtimeArgs = process.versions.bun ? ["--no-install"] : [];
  const child = spawn(process.execPath, [...runtimeArgs, join(import.meta.dir, "eslint-server.cjs"), "--stdio"], { cwd: project });
  const received = [];
  const waiters = [];
  let buffer = Buffer.alloc(0);
  child.stdout.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const end = buffer.indexOf("\r\n\r\n");
      if (end < 0) return;
      const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, end).toString())[1]);
      if (buffer.length < end + 4 + length) return;
      received.push(JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString()));
      buffer = buffer.subarray(end + 4 + length);
      for (const w of [...waiters]) w();
    }
  });
  const send = (message) => {
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
    child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    child.stdin.write(body);
  };
  const next = (predicate) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out waiting for the server")), 5000);
      const check = () => {
        const index = received.findIndex(predicate);
        if (index < 0) return;
        const [found] = received.splice(index, 1);
        clearTimeout(timer);
        waiters.splice(waiters.indexOf(check), 1);
        resolve(found);
      };
      waiters.push(check);
      check();
    });
  return { child, send, next };
}

test("lints open files with the project's own eslint", async () => {
  const { child, send, next } = startServer();
  const rootUri = pathToFileURL(project).href;
  send({ id: 1, method: "initialize", params: { rootUri, capabilities: {} } });
  const init = await next((m) => m.id === 1);
  expect(init.result.capabilities.textDocumentSync.change).toBe(1);
  send({ method: "initialized", params: {} });

  const uri = pathToFileURL(join(project, "src", "a.js")).href;
  send({ method: "textDocument/didOpen", params: { textDocument: { uri, languageId: "javascript", version: 1, text: "var x = 1;\n" } } });
  const first = await next((m) => m.method === "textDocument/publishDiagnostics" && m.params.uri === uri);
  expect(first.params.diagnostics).toEqual([
    { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, severity: 1, source: "eslint", message: "Unexpected var.", code: "no-var" },
  ]);

  send({ method: "textDocument/didChange", params: { textDocument: { uri, version: 2 }, contentChanges: [{ text: "const x = 1;\n" }] } });
  const fixed = await next((m) => m.method === "textDocument/publishDiagnostics" && m.params.uri === uri);
  expect(fixed.params.diagnostics).toEqual([]);

  const ignored = pathToFileURL(join(project, "ignored.js")).href;
  send({ method: "textDocument/didOpen", params: { textDocument: { uri: ignored, languageId: "javascript", version: 1, text: "var y;\n" } } });
  const none = await next((m) => m.method === "textDocument/publishDiagnostics" && m.params.uri === ignored);
  expect(none.params.diagnostics).toEqual([]);

  send({ id: 2, method: "textDocument/hover", params: {} });
  const unsupported = await next((m) => m.id === 2);
  expect(unsupported.error.code).toBe(-32601);

  send({ id: 3, method: "shutdown" });
  await next((m) => m.id === 3);
  const exited = new Promise((resolve) => child.on("exit", resolve));
  send({ method: "exit" });
  expect(await exited).toBe(0);
});

test("says once when the project's eslint won't load", async () => {
  const empty = mkdtempSync(join(tmpdir(), "panel-eslint-none-"));
  try {
    writeFileSync(join(empty, "package.json"), "{}");
    const { child, send, next } = startServer();
    send({ id: 1, method: "initialize", params: { rootUri: pathToFileURL(empty).href, capabilities: {} } });
    await next((m) => m.id === 1);
    const uri = pathToFileURL(join(empty, "a.ts")).href;
    send({ method: "textDocument/didOpen", params: { textDocument: { uri, languageId: "typescript", version: 1, text: "var x;\n" } } });
    const warning = await next((m) => m.method === "window/showMessage");
    expect(warning.params.message).toContain("ESLint couldn't run");
    child.kill();
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
