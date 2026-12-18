# Opina

Self-hosted CSAT and feedback surveys. One container, SQLite, multi-project admin panel, and a lightweight embeddable widget.

## Stack

- Nuxt 4 + Nuxt UI + nuxt-auth-utils
- SQLite via Drizzle (`better-sqlite3` in local Nuxt/Node workers; `bun:sqlite` in production Docker)
- Vanilla TypeScript widget (Vite IIFE)
- Bun workspaces (package manager + production runtime)

## Requirements

- Bun **1.2+** (Volta pin included)
- Node.js **22.x** (Nuxt dev workers; also used to compile `better-sqlite3`)

## Quick start

```bash
bun install
make env
make dev          # Nuxt with hot reload on :3000
```

`make up` runs the **production** Docker image (no HMR). Use `make dev` while working on the UI.

### First-time setup

There is **no default user**. On first boot the server prints a one-time setup URL:

```bash
make up
make install-url   # or: cat data/setup-url.txt
```

Open `/setup/<token>`, create the owner account. The token expires in 30 minutes; restart to mint a new one. To wipe data and start over: `make reset-data && make up`.

## Docker / Make

```bash
make dev       # Nuxt HMR on the host
make up        # production Docker image
make logs      # follow Docker logs
make health    # GET /api/health
make restart   # restart Docker container
make down      # stop Docker (keeps ./data)
make help      # all commands
```

Data lives in `./data` (`opina.db`). `make env` creates `.env` from `.env.example` if missing.

## Scripts

| Command | Purpose |
| --- | --- |
| `bun run dev` / `make dev` | Nuxt admin + API (HMR) |
| `make demo` | Vue demo site on `:3001` |
| `make widget` | Build widget into `packages/widget/dist/` (+ sync to `apps/server/public/`) |
| `bun run build` | Build widget, then server |
| `bun run test` | Run tests |
| `bun run db:generate` | Generate Drizzle migrations from schema |

## Widget demo

With `make dev` running on `:3000`:

```bash
make demo   # http://localhost:3001
```

Allow `http://localhost:3001` (and optionally `http://127.0.0.1:3001`) on the project origins.

## MCP (remote agents)

Endpoint: `POST/GET https://<your-host>/mcp` with `Authorization: Bearer opina_pat_…`.

Mint tokens in **Instance → MCP access** (session auth only — PATs are never created/revoked over MCP).

| Tool | Purpose |
| --- | --- |
| `list_projects` / `get_project` / `create_project` / `update_project` | Projects |
| `rotate_project_key` / `delete_project` | Destructive; require `confirm: true` |
| `list_surveys` / `get_survey` / `create_survey` / `update_survey` / `delete_survey` | Surveys (incl. page-feedback `helpful` + `data-opina-slot`) |
| `list_responses` / `get_response` / `find_response` / `update_response` / `delete_response` | Responses (screenshots as metadata, not binary) |
| `export_responses` / `import_responses` / `get_import_job` | Export text (≤512KiB / 2k rows) + CSV import |
| `get_project_stats` / `get_instance_stats` | Stats windows (1–365 days) |
| `list_webhooks` / `create_webhook` / `update_webhook` / `delete_webhook` | Outbound webhooks |
| `resolve_favicon` / `get_backup_status` | Helpers (backup **status** only) |

**Not exposed over MCP (by design):** create/revoke PATs, run backup (DB exfiltration), login/logout/setup/session. Manage those in the admin UI.

## Production deploy

1. Set a strong `NUXT_SESSION_PASSWORD` (32+ random chars) and HTTPS `NUXT_PUBLIC_URL`.
2. Persist a volume on `/data`.
3. Prefer `docker-compose.prod.yml` (or any Docker host / Coolify with the same env).
4. Open the setup URL from the logs, create the owner, add your site origins, paste the install snippet.
5. Optionally enable `OPINA_BACKUP_S3_*` and run a backup + restore once.

Local Docker compose allows the example password via `OPINA_ALLOW_INSECURE=1`. Production compose does not.

## Backups (optional)

Set `OPINA_BACKUP_S3_*` in `.env` (see `.env.example`). The Nitro task `backup:r2` runs on the configured cron. From the panel: **Instance → Run backup now**.

### Restore

```bash
gunzip opina-….db.gz
# If screenshots were backed up:
# tar -xzf opina-….screenshots.tar.gz -C ./data
docker compose -f docker-compose.prod.yml -p opina stop opina
cp opina-….db ./data/opina.db
docker compose -f docker-compose.prod.yml -p opina start opina
```
