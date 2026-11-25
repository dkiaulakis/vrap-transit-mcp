#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"

BACKUP_FILE="${1:-}"
DB_PATH="${2:-${VRAP_DB_PATH:-$PROJECT_DIR/data/vrap.sqlite}}"
BACKUP_DIR="${VRAP_BACKUP_DIR:-$PROJECT_DIR/data/backups}"

if [[ -z "$BACKUP_FILE" && -d "$BACKUP_DIR" ]]; then
  BACKUP_FILE="$(find "$BACKUP_DIR" -maxdepth 1 -type f -name '*.sqlite.gz' | sort -r | head -n 1 || true)"
fi

if [[ -z "$BACKUP_FILE" || ! -f "$BACKUP_FILE" ]]; then
  echo "Error: backup file not found (pass path as \$1 or ensure $BACKUP_DIR has *.sqlite.gz)" >&2
  exit 1
fi

mkdir -p "$(dirname "$DB_PATH")"
TMP_RESTORE="$(mktemp "${DB_PATH}.restore.XXXXXX")"
trap 'rm -f "$TMP_RESTORE"' EXIT

if [[ "$BACKUP_FILE" == *.gz ]]; then
  gzip -dc "$BACKUP_FILE" > "$TMP_RESTORE"
else
  cp "$BACKUP_FILE" "$TMP_RESTORE"
fi

if command -v sqlite3 >/dev/null 2>&1; then
  INTEGRITY="$(sqlite3 "$TMP_RESTORE" "PRAGMA integrity_check;")"
else
  INTEGRITY="$(NODE_PATH="$PROJECT_DIR/node_modules:${NODE_PATH:-}" node -e "
    const Database = require('better-sqlite3');
    const db = new Database(process.argv[1], { readonly: true });
    const row = db.prepare('PRAGMA integrity_check').get();
    db.close();
    process.stdout.write(String(Object.values(row || {})[0] || 'fail'));
  " "$TMP_RESTORE")"
fi

if [[ "$INTEGRITY" != "ok" ]]; then
  echo "Error: backup failed integrity_check ($INTEGRITY); aborting rollback" >&2
  exit 1
fi

if [[ -f "$DB_PATH" ]]; then
  cp "$DB_PATH" "${DB_PATH}.pre-rollback.$(date -u +%Y%m%dT%H%M%SZ)"
fi

rm -f "${DB_PATH}-wal" "${DB_PATH}-shm"
mv "$TMP_RESTORE" "$DB_PATH"
chmod 640 "$DB_PATH"

if command -v docker >/dev/null 2>&1 && [[ -f "$PROJECT_DIR/docker-compose.yml" ]]; then
  docker compose -f "$PROJECT_DIR/docker-compose.yml" restart || true
fi

echo "Restored verified SQLite backup from $BACKUP_FILE -> $DB_PATH"
