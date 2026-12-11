// Dev loop: TypeScript in watch mode plus `node --watch` on the output.
// Uses dev/config.dev.toml unless PANEL_CONFIG is already set.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const POLL_MS = 300;
const dir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env, PANEL_CONFIG: process.env.PANEL_CONFIG ?? resolve(dir, "../../dev/config.dev.toml") };
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
// The API runs on Node in production (Node 22, bundled by the installer), so dev does too.
const node = "node";
// node:sqlite still prints an ExperimentalWarning on Node 22; it is expected.

const build = spawn(node, [tsc, "-p", "tsconfig.build.json", "--watch", "--preserveWatchOutput"], { cwd: dir, stdio: "inherit", env });
let server;
const waitForBuild = setInterval(() => {
  if (!existsSync(resolve(dir, "dist/main.js"))) return;
  clearInterval(waitForBuild);
  server = spawn(node, ["--disable-warning=ExperimentalWarning", "--watch", "dist/main.js"], { cwd: dir, stdio: "inherit", env });
}, POLL_MS);

const stop = () => {
  build.kill();
  server?.kill();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
