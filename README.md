# VRAP Transit Planner (`vrap-transit`)

Multilingual (8-language), mobile-first public transit planner, SQLite + GTFS + Registrų Centras address engine, and MCP 2.0 server for **SĮ Vilniaus rajono autobusų parkas (VRAP)** (`https://vrap.mpro.site`).

## Architecture

- **Database (`src/db/schema.js`):** SQLite (`WAL`, `busy_timeout=5000`, `foreign_keys=ON`) with GTFS tables, FTS5 full-text indexes (`stops_fts`, `rc_addresses_fts`, `announcements_fts`), preserved `vrap.lt` pages/charts/announcements, Decision T3-410 tariffs, `timetable_overrides`, `lost_found_tickets`, `data_contradictions`, `emergency_state`, and `mcp_audit_log`.
- **Services (`src/services/`):**
  - `plannerEngine.js` — door-to-door & stop-to-stop routing (`depart_at`/`arrive_by`, 0–3 `via` stops, 4–45 min transfers, <=350 m walkable transfers, T3-410 fares, active announcements & overrides).
  - `addressService.js` — diacritic/Cyrillic-insensitive FTS5 stop & RC search with bounded live Registrų Centras fallback.
  - `lostFoundService.js` — live `Europe/Vilnius` dispatch/office hours & `VRAP-LF-XXXXXX` ticket intake.
  - `emergencyService.js` — `normal | readonly | maintenance | banner` circuit breaker with instant `VRAP_EMERGENCY_MODE` / `VRAP_EMERGENCY_BANNER` env override.
- **HTTP Server (`src/server.js`):** Express + `helmet` (strict CSP, `frame-ancestors 'none'`, `x-powered-by` disabled) + `compression` + 512 KB JSON limit + static assets + `/mcp` + `/api` + discovery + SSR/multilingual pages.
- **MCP 2.0 Server (`src/mcp/server.js` & `bin/vrap-mcp.js`):**
  - Stateless Streamable HTTP (`POST /mcp`, fresh `McpServer` + `StreamableHTTPServerTransport({ sessionIdGenerator: undefined })` per request; `405` on `GET`/`DELETE`; Host/Origin DNS-rebinding allowlist).
  - Stdio transport (`bin/vrap-mcp.js`, never logs to stdout).
  - 10 public read tools, 5 Bearer-protected write tools (`timingSafeEqual` + `mcp_audit_log` + `assertWritable` except `set_emergency_mode`), 6 resources, 4 prompts.

## Local Development

```bash
npm install
cp .env.example .env
./scripts/rotate-token.sh .env

# Ingest GTFS + vrap.lt data (when needed)
npm run ingest

# Start HTTP server (default 127.0.0.1:8792)
npm start

# Run tests
npm test
```

## MCP 2.0 Setup

### HTTP (`https://vrap.mpro.site/mcp` or `http://127.0.0.1:8792/mcp`)

- Read tools, resources, and prompts work without a token.
- Write tools require `Authorization: Bearer <VRAP_MCP_WRITE_TOKEN>`.
- Allowed `Host` / `Origin`: `localhost`, `127.0.0.1`, `[::1]`, `vrap.mpro.site`, plus comma-separated `VRAP_ALLOWED_HOSTS`.

### Stdio (`vrap-mcp`)

```json
{
  "mcpServers": {
    "vrap-transit": {
      "command": "node",
      "args": ["bin/vrap-mcp.js"],
      "env": {
        "VRAP_DB_PATH": "./data/vrap.sqlite"
      }
    }
  }
}
```

## Docker Deployment

Multi-stage `node:22-alpine` image running as non-root `node` on port `8792` with `/api/health` healthcheck:

```bash
docker build -t vrap-transit:latest .
docker run -d --name vrap-transit \
  -p 127.0.0.1:8792:8792 \
  --env-file .env \
  -v "$(pwd)/data:/app/data" \
  vrap-transit:latest
```

## Emergency & Security Operations

- **Emergency circuit-breaker (`scripts/emergency.sh`):**
  ```bash
  ./scripts/emergency.sh --mode banner --banner "Kelio darbai Nemenčinės plente" --reason "roadworks"
  ./scripts/emergency.sh --mode readonly --reason "audit"
  ./scripts/emergency.sh --mode maintenance --reason "db upgrade"
  ./scripts/emergency.sh --mode normal --reason "recovered"
  ```
- **SQLite backup & retention (`scripts/backup-db.sh`):**
  Creates `.backup` + `PRAGMA integrity_check` + `gzip` in `data/backups/` with 14-day pruning.
- **SQLite rollback (`scripts/rollback.sh`):**
  Verifies backup integrity before atomic restore and container restart.
- **Rotate MCP write token (`scripts/rotate-token.sh`):**
  Generates a 32-byte hex `VRAP_MCP_WRITE_TOKEN` into `.env` (`chmod 600`) without printing the secret.
- **OWASP live/local audit (`scripts/security-audit.mjs`):**
  ```bash
  node scripts/security-audit.mjs --url http://127.0.0.1:8792
  ```
