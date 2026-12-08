# Docker Compose Guide

This repository ships an environment-variable driven Docker Compose setup.

## Quick Start

### Build from source

Set `API_SERVER_KEY` in a local `.env` file before starting the Hermes gateway. Use the non-root UID and GID that own the host data directories.

```bash
mkdir -p ./hermes_data/hermes-web-ui
HERMES_UID=$(id -u) HERMES_GID=$(id -g) docker compose up -d --build
docker compose logs -f hermes-webui
```

Open `http://localhost:6060`.

## Services

This compose file runs two services:

- `hermes-agent` — Hermes Agent runtime built from the pinned upstream image with Debian package updates
- `hermes-webui` — Web UI dashboard (pre-built image or built from source)

Compose runs the Web UI as a non-root user, drops its Linux capabilities, and prevents it from gaining additional privileges. Its terminal runs with the same restrictions.

## Environment Variables

All key runtime settings are configured from compose variables.

| Variable | Default | Description |
|---|---|---|
| `PORT` | `6060` | Web UI listen port |
| `BIND_HOST` | `0.0.0.0` | Optional Web UI bind host. Defaults to IPv4 for stable WSL/Windows access. Set `::` explicitly if you want IPv6 listening. |
| `HERMES_BIN` | `/opt/hermes/.venv/bin/hermes` | Path to Hermes CLI binary |
| `HERMES_AGENT_IMAGE` | Pinned in the Compose file | Hermes Agent image used by both services |
| `HERMES_AGENT_RUNTIME_IMAGE` | `hermes-agent-local:latest` | Locally built Agent runtime image name |
| `WEBUI_IMAGE` | `hermes-web-ui-local:latest` | Web UI image name |
| `HERMES_DATA_DIR` | `./hermes_data` | Hermes runtime data directory |
| `HERMES_UID`, `HERMES_GID` | `10000`, `10000` | Non-root service identity for both containers and their bind-mounted directories |
| `API_SERVER_KEY` | Empty | Shared gateway API key. Configure it to enable the gateway API for Studio. |
| `API_SERVER_PORT` | `8642` | Default gateway port on the Compose network |
| `HERMES_GATEWAY_BIND_HOST` | `127.0.0.1` | Host interface for published gateway ports |
| `AUTH_DISABLED` | `false` | Set to `true` to allow access to an instance without accounts. Account setup requires a deployment token. Once configured, accounts require a valid session. |
| `CORS_ORIGINS` | Empty | Comma-separated browser origins for cross-site HTTP and WebSocket access, including the public HTTPS origin when a reverse proxy terminates TLS |

Override variables directly from shell:

```bash
PORT=16060 \
AUTH_DISABLED=true \
docker compose up -d hermes-agent hermes-webui
```

Or create a `.env` file in the project root:

```
PORT=6060
AUTH_DISABLED=false
API_SERVER_KEY=replace-with-your-gateway-key
```

## Data Persistence

| Path | Description |
|---|---|
| `${HERMES_DATA_DIR}` (`./hermes_data`) | Hermes runtime data (sessions, config, profiles) |
| `${HERMES_DATA_DIR}/hermes-web-ui` | Web UI data (auth token, etc.) |

- Hermes data persists in `./hermes_data`. The Agent mounts it at `/opt/data` and the Web UI mounts it at `/home/agent/.hermes`.
- Web UI data persists in `./hermes_data/hermes-web-ui/`, mapped to `/home/agent/.hermes-web-ui` in the container.
- When upgrading an installation that ran the Web UI as root, back up Studio state and give the configured service UID and GID access to the existing Web UI data directory before starting the new image.
- With authentication enabled, a token is generated on first run if `AUTH_TOKEN` is unset. Retrieve it from the mounted `.token` file.
- Deleting the token file and restarting will generate a new one.

## Port Mapping

| Port | Service | Description |
|---|---|---|
| `${PORT}` (6060) | hermes-webui | Web UI dashboard |
| 8642-8670 | hermes-agent | Hermes Agent gateway ports published on host loopback by default |

## Code Runtime Behavior

- Hermes CLI binary comes from `HERMES_BIN` env (`packages/server/src/services/hermes-cli.ts`).
- If `HERMES_BIN` is not provided, code falls back to `hermes` in `PATH`.
- The Web UI connects to the Agent over the Compose network. The Agent container owns the gateway processes and Studio checks their HTTP health.
- The Studio SSH file backend requires a trusted host key. Set `TERMINAL_SSH_KNOWN_HOSTS` in the active Profile's `.env` to the in-container path of a provisioned `known_hosts` file, or use the SSH client's default known-hosts locations.
- Upgrade Studio by rebuilding or replacing its image. The in-app update endpoint returns 409 for image-managed installations.

## Common Operations

Recreate webui:

```bash
docker compose up -d --no-deps --force-recreate hermes-webui
```

View auth token:

```bash
cat ./hermes_data/hermes-web-ui/.token
```

Stop:

```bash
docker compose down
```
