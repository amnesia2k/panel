#!/usr/bin/env node
// A small ESLint language server for the panel's code editor.
//
// Why not vscode-eslint's server: the only npm build of it
// (vscode-langservers-extracted) pulls in TypeScript 4 and the HTML, CSS
// and JSON servers, about 70 MB the release can't afford. Lint diagnostics
// need far less: load the project's own eslint, lint each open file as it
// changes, publish what it reports. No dependencies, so nothing to audit
// but this file.
//
// It runs as the folder's owner (the helper starts it through systemd-run),
// never root: loading eslint runs the project's eslint.config.* and plugins,
// which are the project's code.
"use strict";

const path = require("node:path");
const { createRequire } = require("node:module");
const { fileURLToPath } = require("node:url");

/** Files eslint is asked about; others get no diagnostics. */
const LINTED = new Set([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts", ".vue", ".svelte"]);
/** Typing pauses this long before a lint, so each keystroke isn't one. */
const DEBOUNCE_MS = 250;

const docs = new Map();
const timers = new Map();
let root = "";
let eslintPromise;
let warned = false;
// Lints run one at a time: a burst of edits across files mustn't start a
// dozen eslint runs at once on a small server.
let queue = Promise.resolve();

function send(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}

function notify(method, params) {
  send({ jsonrpc: "2.0", method, params });
}

function showWarning(message) {
  if (warned) return;
  warned = true;
  notify("window/showMessage", { type: 2, message });
}

/** The project's own eslint, from the folder's node_modules. */
function loadESLint() {
  if (!eslintPromise) {
    eslintPromise = (async () => {
      const requireFromProject = createRequire(path.join(root, "package.json"));
      const mod = requireFromProject("eslint");
      // eslint 8.57+ and 9 pick flat or legacy config themselves.
      const ESLint = typeof mod.loadESLint === "function" ? await mod.loadESLint({ cwd: root }) : mod.ESLint;
      if (typeof ESLint !== "function") throw new Error("this eslint has no ESLint class (eslint 7 or newer is needed)");
      return new ESLint({ cwd: root });
    })();
  }
  return eslintPromise;
}

function firstLine(error) {
  const text = error instanceof Error ? error.message : String(error);
  return text.split("\n")[0];
}

/** One ESLint message as an LSP diagnostic. ESLint counts from 1, LSP from 0; both count UTF-16 units. */
function toDiagnostic(m) {
  const line = Math.max((m.line || 1) - 1, 0);
  const character = Math.max((m.column || 1) - 1, 0);
  const endLine = m.endLine ? m.endLine - 1 : line;
  const endCharacter = m.endColumn ? m.endColumn - 1 : character + 1;
  const diagnostic = {
    range: { start: { line, character }, end: { line: endLine, character: endCharacter } },
    severity: m.severity === 2 ? 1 : 2,
    source: "eslint",
    message: m.message,
  };
  if (m.ruleId) diagnostic.code = m.ruleId;
  return diagnostic;
}

async function lint(uri) {
  const text = docs.get(uri);
  if (text === undefined) return;
  let filePath;
  try {
    filePath = fileURLToPath(uri);
  } catch {
    return;
  }
  if (!LINTED.has(path.extname(filePath))) return;
  let diagnostics = [];
  try {
    const eslint = await loadESLint();
    if (await eslint.isPathIgnored(filePath)) {
      diagnostics = [];
    } else {
      const results = await eslint.lintText(text, { filePath, warnIgnored: false });
      diagnostics = (results[0] ? results[0].messages : []).map(toDiagnostic);
    }
  } catch (error) {
    // A config that doesn't load is the project's problem to fix; say so
    // once rather than on every keystroke.
    showWarning(`ESLint couldn't run in this folder: ${firstLine(error)}`);
  }
  // The file may have closed while eslint ran.
  if (docs.has(uri)) notify("textDocument/publishDiagnostics", { uri, diagnostics });
}

function schedule(uri, delay) {
  clearTimeout(timers.get(uri));
  timers.set(
    uri,
    setTimeout(() => {
      timers.delete(uri);
      queue = queue.then(() => lint(uri)).catch(() => undefined);
    }, delay),
  );
}

function handle(message) {
  const { id, method, params } = message;
  if (method === undefined) return; // a response; this server asks nothing
  switch (method) {
    case "initialize":
      root = params && params.rootUri ? fileURLToPath(params.rootUri) : process.cwd();
      send({
        jsonrpc: "2.0",
        id,
        result: {
          capabilities: { textDocumentSync: { openClose: true, change: 1, save: { includeText: false } } },
          serverInfo: { name: "panel-eslint" },
        },
      });
      return;
    case "shutdown":
      send({ jsonrpc: "2.0", id, result: null });
      return;
    case "exit":
      process.exit(0);
      return;
    case "textDocument/didOpen":
      docs.set(params.textDocument.uri, params.textDocument.text);
      schedule(params.textDocument.uri, 0);
      return;
    case "textDocument/didChange": {
      // Full sync (change: 1): the last change holds the whole text.
      const changes = params.contentChanges || [];
      const last = changes[changes.length - 1];
      if (last && typeof last.text === "string") docs.set(params.textDocument.uri, last.text);
      schedule(params.textDocument.uri, DEBOUNCE_MS);
      return;
    }
    case "textDocument/didSave":
      schedule(params.textDocument.uri, 0);
      return;
    case "textDocument/didClose":
      clearTimeout(timers.get(params.textDocument.uri));
      docs.delete(params.textDocument.uri);
      notify("textDocument/publishDiagnostics", { uri: params.textDocument.uri, diagnostics: [] });
      return;
    default:
      if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32601, message: `${method} isn't supported` } });
  }
}

// Content-Length framing over stdin.
let buffer = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd < 0) return;
    const header = buffer.subarray(0, headerEnd).toString("ascii");
    const match = /content-length:\s*(\d+)/i.exec(header);
    if (!match) {
      process.exit(1);
    }
    const length = Number(match[1]);
    const start = headerEnd + 4;
    if (buffer.length < start + length) return;
    const body = buffer.subarray(start, start + length).toString("utf8");
    buffer = buffer.subarray(start + length);
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      continue;
    }
    try {
      handle(message);
    } catch (error) {
      if (message && message.id !== undefined) {
        send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: firstLine(error) } });
      }
    }
  }
});
// The helper closing stdin is the end of the session.
process.stdin.on("end", () => process.exit(0));
