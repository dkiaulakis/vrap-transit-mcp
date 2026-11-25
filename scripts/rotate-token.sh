#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
ENV_FILE="${1:-${VRAP_ENV_FILE:-$PROJECT_DIR/.env}}"

if command -v openssl >/dev/null 2>&1; then
  NEW_TOKEN="$(openssl rand -hex 32)"
else
  NEW_TOKEN="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"
fi

if [[ ${#NEW_TOKEN} -ne 64 ]]; then
  echo "Error: failed to generate 32-byte hex token" >&2
  exit 1
fi

mkdir -p "$(dirname "$ENV_FILE")"
touch "$ENV_FILE"
chmod 600 "$ENV_FILE"

TMP_ENV="$(mktemp "${ENV_FILE}.tmp.XXXXXX")"
trap 'rm -f "$TMP_ENV"' EXIT

grep -v '^VRAP_MCP_WRITE_TOKEN=' "$ENV_FILE" > "$TMP_ENV" || true
printf 'VRAP_MCP_WRITE_TOKEN=%s\n' "$NEW_TOKEN" >> "$TMP_ENV"
chmod 600 "$TMP_ENV"
mv "$TMP_ENV" "$ENV_FILE"

unset NEW_TOKEN
echo "Rotated VRAP_MCP_WRITE_TOKEN in $ENV_FILE (permissions 600; secret value omitted)."
