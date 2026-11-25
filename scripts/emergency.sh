#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"

MODE=""
BANNER=""
REASON=""
ACTOR="${USER:-ops-cli}"
MCP_URL="${VRAP_MCP_URL:-http://127.0.0.1:${PORT:-8792}/mcp}"
ENV_FILE="${VRAP_ENV_FILE:-$PROJECT_DIR/.env}"
APPLY_COMPOSE=0

usage() {
  cat <<'EOF'
Usage: emergency.sh --mode <normal|readonly|maintenance|banner> [options]

Options:
  --mode <mode>       Target mode: normal | readonly | maintenance | banner (required)
  --banner <text>     Optional emergency banner text
  --reason <text>     Optional operator reason for audit log
  --actor <id>        Operator identifier (default: current user)
  --url <mcp-url>     MCP HTTP endpoint (default: http://127.0.0.1:8792/mcp)
  --env-file <path>   Path to .env file for compose override (default: ./.env)
  --compose           Also update VRAP_EMERGENCY_MODE in .env and restart compose service
  -h, --help          Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode) MODE="${2:-}"; shift 2 ;;
    --banner) BANNER="${2:-}"; shift 2 ;;
    --reason) REASON="${2:-}"; shift 2 ;;
    --actor) ACTOR="${2:-}"; shift 2 ;;
    --url) MCP_URL="${2:-}"; shift 2 ;;
    --env-file) ENV_FILE="${2:-}"; shift 2 ;;
    --compose) APPLY_COMPOSE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

case "$MODE" in
  normal|readonly|maintenance|banner) ;;
  *)
    echo "Error: --mode must be one of: normal, readonly, maintenance, banner" >&2
    exit 2
    ;;
esac

if [[ -z "${VRAP_MCP_WRITE_TOKEN:-}" && -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

if [[ "$APPLY_COMPOSE" -eq 1 ]]; then
  touch "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  tmp_env="$(mktemp "${ENV_FILE}.tmp.XXXXXX")"
  grep -vE '^VRAP_EMERGENCY_(MODE|BANNER)=' "$ENV_FILE" > "$tmp_env" || true
  printf 'VRAP_EMERGENCY_MODE=%s\n' "$MODE" >> "$tmp_env"
  if [[ -n "$BANNER" ]]; then
    printf 'VRAP_EMERGENCY_BANNER=%s\n' "$BANNER" >> "$tmp_env"
  fi
  chmod 600 "$tmp_env"
  mv "$tmp_env" "$ENV_FILE"
  if command -v docker >/dev/null 2>&1 && [[ -f "$PROJECT_DIR/docker-compose.yml" ]]; then
    docker compose -f "$PROJECT_DIR/docker-compose.yml" up -d
  fi
  echo "Updated $ENV_FILE with VRAP_EMERGENCY_MODE=$MODE"
fi

if [[ -z "${VRAP_MCP_WRITE_TOKEN:-}" ]]; then
  if [[ "$APPLY_COMPOSE" -eq 1 ]]; then
    exit 0
  fi
  echo "Error: VRAP_MCP_WRITE_TOKEN is not set and not found in $ENV_FILE" >&2
  exit 1
fi

payload="$(node -e "
  const [mode, bannerText, reason, actor] = process.argv.slice(1);
  process.stdout.write(JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'set_emergency_mode',
      arguments: { mode, bannerText, reason, actor }
    }
  }));
" "$MODE" "$BANNER" "$REASON" "$ACTOR")"

response="$(curl -fsS -X POST "$MCP_URL" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H "Authorization: Bearer ${VRAP_MCP_WRITE_TOKEN}" \
  -d "$payload")"

echo "$response"
