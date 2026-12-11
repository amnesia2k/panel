// Cross-compiles panel-helper for the supported Linux architectures.
// Usage: bun scripts/build.mjs [version]
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const version = process.argv[2] ?? process.env.PANEL_VERSION ?? "dev";

for (const arch of ["amd64", "arm64"]) {
  const out = join(dir, "bin", `panel-helper-linux-${arch}`);
  execFileSync(
    "go",
    ["build", "-trimpath", "-ldflags", `-s -w -X main.version=${version}`, "-o", out, "./cmd/panel-helper"],
    // CGO is off until PAM lands in Phase 1; PAM will need native builds per arch.
    { cwd: dir, stdio: "inherit", env: { ...process.env, GOOS: "linux", GOARCH: arch, CGO_ENABLED: "0" } },
  );
  console.log(`built ${out}`);
}
