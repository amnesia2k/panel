// Builds panel-helper.
// Usage: bun scripts/build.mjs [version]
//
// The helper links libpam through cgo, so release binaries are built on Linux
// for the host's own architecture (CI runs one job per architecture). Build
// on the oldest supported glibc (Ubuntu 22.04) so the binary runs on every
// supported distro. On other systems this only checks that the code compiles.
import { execFileSync } from "node:child_process";
import { arch as hostArch, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const version = process.argv[2] ?? process.env.PANEL_VERSION ?? "dev";
const GOARCH = { x64: "amd64", arm64: "arm64" };

if (platform() !== "linux") {
  execFileSync("go", ["build", "./..."], { cwd: dir, stdio: "inherit", env: { ...process.env, CGO_ENABLED: "0" } });
  console.log("helper: compile check only (release builds need Linux with libpam0g-dev; use the dev container)");
  process.exit(0);
}

const arch = GOARCH[hostArch()];
if (!arch) throw new Error(`unsupported build architecture: ${hostArch()}`);
const out = join(dir, "bin", `panel-helper-linux-${arch}`);
execFileSync(
  "go",
  ["build", "-trimpath", "-ldflags", `-s -w -X main.version=${version}`, "-o", out, "./cmd/panel-helper"],
  { cwd: dir, stdio: "inherit", // -D_GNU_SOURCE: msteinert/pam builds with -std=c99, which hides RTLD_NEXT on
  // glibc 2.35 (Ubuntu 22.04) otherwise.
  env: { CGO_CFLAGS: "-O2 -g -D_GNU_SOURCE", ...process.env, CGO_ENABLED: "1" } },
);
console.log(`built ${out}`);
