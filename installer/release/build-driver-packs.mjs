// Builds the driver packs (PLAN.md 5.9.3): one tarball per heavy database
// driver, plus driver-packs.json listing them. The release signs them in
// SHA256SUMS with everything else; the API fetches a pack the first time an
// admin needs that engine and checks it against that signature.
//
//   bun installer/release/build-driver-packs.mjs <version> [outDir] [name ...]
//
// Packs are pure JavaScript and the same for every CPU, so they are built
// once, on the host, not per architecture.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// The same names, drivers and limits the API checks
// (apps/api/src/app/databases/domain/driver-packs.ts and pack-tar.ts);
// building a pack the API would refuse should fail here instead.
const PACKS = {
  sqlserver: "tedious",
  oracle: "oracledb",
  cassandra: "cassandra-driver",
  neo4j: "neo4j-driver",
};
const MAX_PACK_BYTES = 64 * 1024 * 1024;
const MAX_PACK_UNPACKED_BYTES = 256 * 1024 * 1024;
const MAX_PACK_ENTRIES = 20_000;
const BLOCK = 512;
/** ustar's name field holds 100 bytes; a longer path goes in a pax header. */
const USTAR_NAME_MAX = 100;

const [version, outArg, ...nameArgs] = process.argv.slice(2);
if (!version || !/^\d+\.\d+\.\d+(-[0-9a-z.]+)?$/.test(version)) {
  console.error("usage: bun installer/release/build-driver-packs.mjs <version> [outDir] [name ...]");
  process.exit(1);
}
const out = resolve(outArg ?? join(root, "dist", "release", version));
const names = nameArgs.length ? nameArgs : Object.keys(PACKS);
for (const name of names) if (!PACKS[name]) throw new Error(`unknown driver pack ${name}`);
mkdirSync(out, { recursive: true });

// A copy of the workspace's manifests only, so the frozen lockfile applies
// but nothing from the checkout's own node_modules leaks into a pack.
// The real path: on Windows tmpdir() can be an 8.3 short name, which bun's
// workspace lookup doesn't match against the lockfile.
const work = realpathSync.native(mkdtempSync(join(tmpdir(), "panel-driver-packs-")));
try {
  copyManifests(work);
  const listed = [];
  for (const name of names) listed.push(buildPack(work, name));
  const manifest = { panelVersion: version, packs: listed };
  writeFileSync(join(out, "driver-packs.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`driver packs in ${out}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}

function copyManifests(dest) {
  for (const file of ["package.json", "bun.lock", "bunfig.toml"]) {
    copyFileSync(join(root, file), join(dest, file));
  }
  const { workspaces } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  for (const pattern of workspaces) {
    if (!pattern.endsWith("/*")) throw new Error(`unsupported workspace pattern ${pattern}`);
    const parent = pattern.slice(0, -2);
    for (const entry of readdirSync(join(root, parent), { withFileTypes: true })) {
      const manifest = join(root, parent, entry.name, "package.json");
      if (!entry.isDirectory() || !existsSync(manifest)) continue;
      mkdirSync(join(dest, parent, entry.name), { recursive: true });
      copyFileSync(manifest, join(dest, parent, entry.name, "package.json"));
    }
  }
}

function buildPack(work, name) {
  const driver = PACKS[name];
  rmSync(join(work, "node_modules"), { recursive: true, force: true });
  // Hoisted, so the pack is one flat node_modules with no symlinks;
  // --ignore-scripts, so no dependency's install script ever runs (oracledb
  // has one: it only prints a message, and the pack doesn't need it).
  execFileSync(
    "bun",
    ["install", "--frozen-lockfile", "--production", "--ignore-scripts", "--linker", "hoisted", "--filter", `@panel/driver-pack-${name}`],
    { cwd: work, stdio: "inherit" },
  );
  const modules = join(work, "node_modules");
  strip(modules, name);
  const files = collect(modules, work);

  const driverVersion = JSON.parse(readFileSync(join(modules, driver, "package.json"), "utf8")).version;
  const info = { name, driver, driverVersion, panelVersion: version };
  writeFileSync(join(work, "pack.json"), `${JSON.stringify(info, null, 2)}\n`);
  smokeLoad(work, driver);

  const tar = tarball([{ path: "pack.json", full: join(work, "pack.json"), mode: 0o644 }, ...files]);
  const gz = gzipSync(tar, { level: 9 });
  if (gz.length > MAX_PACK_BYTES) throw new Error(`${name}: ${gz.length} bytes is over the API's pack size limit`);
  const file = `driver-pack-${name}-${version}.tar.gz`;
  writeFileSync(join(out, file), gz);
  console.log(`${file}: ${(gz.length / 1024 / 1024).toFixed(1)} MB (${files.length} files)`);
  return { name, file, bytes: gz.length, driver, driverVersion };
}

/** Drops what never runs on a server: the same rules as the release Dockerfile. */
function strip(modules, name) {
  for (const dir of [".bin", ".cache", "@panel"]) {
    rmSync(join(modules, dir), { recursive: true, force: true });
  }
  if (name === "oracle") {
    // Thick mode's compiled add-ons (one per OS and CPU), its install
    // script and examples. Thin mode is pure JavaScript; the add-on is
    // only ever loaded by initOracleClient(), which the panel never calls.
    for (const dir of ["build", "package", "examples"]) {
      rmSync(join(modules, "oracledb", dir), { recursive: true, force: true });
    }
  }
  walk(modules, (full, entry) => {
    const lower = entry.name.toLowerCase();
    if (entry.isDirectory()) {
      // Builds for browsers and React Native that Node never loads.
      if ((lower === "browser" || lower === "react-native") && full.includes(`${sep}dist${sep}`)) {
        rmSync(full, { recursive: true, force: true });
        return false;
      }
      return true;
    }
    const keepDoc = /^(licen[cs]e|copying|notice)/.test(lower);
    if (/\.(map|ts|mts|cts)$/.test(lower) || (lower.endsWith(".md") && !keepDoc)) rmSync(full);
    return false;
  });
}

/** Every file, with the checks the API makes: no links, nothing native. */
function collect(modules, base) {
  const files = [];
  let total = 0;
  walk(modules, (full, entry) => {
    const stat = lstatSync(full);
    const path = relative(base, full).split(sep).join(posix.sep);
    if (stat.isSymbolicLink()) throw new Error(`${path} is a symlink; packs hold plain files only`);
    if (entry.isDirectory()) return true;
    if (!stat.isFile()) throw new Error(`${path} is not a plain file`);
    // Nothing may run a compiled native module on a user's server.
    if (entry.name.endsWith(".node") || entry.name === "binding.gyp") {
      throw new Error(`${path} is a native module; driver packs are pure JavaScript only`);
    }
    total += stat.size;
    files.push({ path, full, mode: stat.mode & 0o111 ? 0o755 : 0o644 });
    return false;
  });
  if (files.length + 1 > MAX_PACK_ENTRIES) throw new Error(`${files.length} files is over the API's limit`);
  if (total > MAX_PACK_UNPACKED_BYTES) throw new Error(`${total} bytes unpacked is over the API's limit`);
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function walk(dir, visit) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      visit(full, entry);
      continue;
    }
    if (visit(full, entry) && entry.isDirectory()) walk(full, visit);
  }
}

/** Loads the driver from the stripped tree with Node, the runtime the API uses. */
function smokeLoad(work, driver) {
  const script = `require('node:module').createRequire(process.argv[1])(${JSON.stringify(driver)})`;
  execFileSync("node", ["-e", script, join(work, "pack.json")], { stdio: "inherit" });
}

/**
 * A reproducible ustar archive: sorted paths, owner 0, time 0, so the same
 * lockfile gives the same bytes. Long paths get a pax header.
 */
function tarball(files) {
  const blocks = [];
  for (const file of files) {
    const data = readFileSync(file.full);
    if (Buffer.byteLength(file.path) > USTAR_NAME_MAX) {
      blocks.push(entry("././@PaxHeader", "x", 0o644, paxRecord("path", file.path)));
    }
    blocks.push(entry(truncate(file.path), "0", file.mode, data));
  }
  blocks.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(blocks);
}

function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(body);
  // The length counts its own digits.
  while (String(length).length + Buffer.byteLength(body) !== length) {
    length = String(length).length + Buffer.byteLength(body);
  }
  return Buffer.from(`${length}${body}`);
}

function truncate(path) {
  const bytes = Buffer.from(path);
  return bytes.length > USTAR_NAME_MAX ? bytes.subarray(0, USTAR_NAME_MAX).toString("latin1") : path;
}

function entry(name, type, mode, data) {
  const header = Buffer.alloc(BLOCK);
  header.write(name, 0, USTAR_NAME_MAX, "latin1");
  octal(header, 100, 8, mode);
  octal(header, 108, 8, 0);
  octal(header, 116, 8, 0);
  octal(header, 124, 12, data.length);
  octal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header.write(type, 156, 1, "latin1");
  header.write("ustar\0", 257, 6, "latin1");
  header.write("00", 263, 2, "latin1");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "latin1");
  const padding = Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK);
  return Buffer.concat([header, data, padding]);
}

function octal(header, offset, length, value) {
  header.write(`${value.toString(8).padStart(length - 1, "0")}\0`, offset, length, "latin1");
}
