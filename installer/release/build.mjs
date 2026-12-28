// Builds release tarballs, the driver packs and SHA256SUMS (and signs them
// when a key is set).
//
//   bun installer/release/build.mjs 0.1.0 [amd64|arm64 ...]
//
// Signing: set PANEL_SIGNING_KEY to an Ed25519 private key (PEM) file. The
// matching public key goes into RELEASE_PUBKEY_PEM in installer/install.sh.
// Create a pair once, offline:
//   openssl genpkey -algorithm ed25519 -out panel-release.key
//   openssl pkey -in panel-release.key -pubout
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const [version, ...archArgs] = process.argv.slice(2);
if (!version || !/^\d+\.\d+\.\d+(-[0-9a-z.]+)?$/.test(version)) {
  console.error("usage: bun installer/release/build.mjs <version> [amd64|arm64 ...]");
  process.exit(1);
}
const arches = archArgs.length ? archArgs : ["amd64", "arm64"];
const out = join(root, "dist", "release", version);

for (const arch of arches) {
  if (!["amd64", "arm64"].includes(arch)) throw new Error(`unknown arch ${arch}`);
  execFileSync(
    "docker",
    ["buildx", "build", "--platform", `linux/${arch}`, "--build-arg", `VERSION=${version}`, "-f", "installer/release/Dockerfile", "--output", `type=local,dest=${out}`, "."],
    { cwd: root, stdio: "inherit" },
  );
}

// The driver packs (pure JavaScript, the same on every CPU) and their list,
// signed in the same SHA256SUMS.
execFileSync("bun", [join(root, "installer", "release", "build-driver-packs.mjs"), version, out], { cwd: root, stdio: "inherit" });

const tarballs = readdirSync(out)
  .filter((name) => name.endsWith(".tar.gz") || name === "driver-packs.json")
  .sort();
const sums = tarballs
  .map((name) => `${createHash("sha256").update(readFileSync(join(out, name))).digest("hex")}  ${name}`)
  .join("\n");
writeFileSync(join(out, "SHA256SUMS"), `${sums}\n`);
console.log(`\n${sums}`);

const key = process.env.PANEL_SIGNING_KEY;
if (key) {
  if (!existsSync(key)) throw new Error(`PANEL_SIGNING_KEY: no such file ${key}`);
  execFileSync("openssl", ["pkeyutl", "-sign", "-inkey", key, "-rawin", "-in", join(out, "SHA256SUMS"), "-out", join(out, "SHA256SUMS.sig")], { stdio: "inherit" });
  console.log("signed SHA256SUMS");
} else {
  console.log("PANEL_SIGNING_KEY not set: SHA256SUMS is unsigned (install with --sha256)");
}
console.log(`release in ${out}`);
