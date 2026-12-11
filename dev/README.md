# Development environment

| File | Purpose |
|---|---|
| `config.dev.toml` | Used by `bun run dev` on your machine. Plain HTTP on 127.0.0.1:8443, base path `/panel`. |
| `Dockerfile`, `compose.yaml` | Linux container (Debian 12) that builds everything and runs the helper as root and the API as user `panel`, like a real install. bun builds; Node 22 runs the API. Base images are pinned by digest. |
| `config.container.toml`, `entrypoint.sh` | Config and start script for that container. |

```bash
docker compose -f dev/compose.yaml up --build
curl http://127.0.0.1:8443/panel/api/v1/health
# {"status":"ok", ..., "helper":{"reachable":true, ...}}
```

The container has no systemd, so it is not used to test the installer. From Phase 1, installer and zero-disruption tests run in full VMs (Ubuntu 22.04/24.04, Debian 12/13) with systemd.
