# Development environment

| File | Purpose |
|---|---|
| `config.dev.toml` | Used by `bun run dev` on your machine. Plain HTTP on 127.0.0.1:8443, base path `/panel`. |
| `Dockerfile`, `compose.yaml` | Linux container (Debian 12) that builds everything and runs the helper as root and the API as user `panel`, like a real install. bun builds; Node 22 runs the API. Base images are pinned by digest. |
| `config.container.toml`, `entrypoint.sh` | Config and start script for that container. `entrypoint.sh` creates the dev-only accounts: `alice` (admin, in `sudo`) and `bob` (viewer), with their passwords in the file. |
| `smoke-auth.sh` | End-to-end login check against the running container. |
| `data/` | The API's SQLite database under `bun run dev` (`storage.data_dir = "./data"`, resolved from this folder; git-ignored). Delete it to start fresh. |

```bash
docker compose -f dev/compose.yaml up --build
curl http://127.0.0.1:8443/panel/api/v1/health
# {"status":"ok", ..., "helper":{"reachable":true, ...}}
# open http://127.0.0.1:8443/panel/ and log in as alice or bob
sh dev/smoke-auth.sh   # from the repo root, once the container is up
```

The container has no systemd, so it is not used to test the installer, recipes, sites or app deploys. Those tests are in `installer/test/` (listed in the [README](../README.md#building-and-testing-a-release-locally)). They take a release tarball and run it in a privileged systemd container (Debian 12/13, Ubuntu 22.04/24.04) with production-like workloads, or on a throwaway CI runner with `TARGET=local`.
