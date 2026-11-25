#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"

DB_PATH="${1:-${VRAP_DB_PATH:-$PROJECT_DIR/data/vrap.sqlite}}"
BACKUP_DIR="${2:-${VRAP_BACKUP_DIR:-$PROJECT_DIR/data/backups}}"
RETENTION_DAYS="${VRAP_BACKUP_RETENTION_DAYS:-14}"

if [[ ! -f "$DB_PATH" ]]; then
  echo "Error: SQLite database not found at $DB_PATH" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BASE_NAME="$(basename "$DB_PATH" .sqlite)"
TMP_SQLITE="$BACKUP_DIR/${BASE_NAME}-${STAMP}.sqlite.tmp"
OUT_GZ="$BACKUP_DIR/${BASE_NAME}-${STAMP}.sqlite.gz"

trap 'rm -f "$TMP_SQLITE"' EXIT

if command -v sqlite3 >/dev/null 2>&1; then
  sqlite3 "$DB_PATH" ".backup '$TMP_SQLITE'"
  INTEGRITY="$(sqlite3 "$TMP_SQLITE" "PRAGMA integrity_check;")"
else
  INTEGRITY="$(NODE_PATH="$PROJECT_DIR/node_modules:${NODE_PATH:-}" node -e "
    const Database = require('better-sqlite3');
    const [src, dst] = process.argv.slice(1);
    (async () => {
      const db = new Database(src, { readonly: true });
      await db.backup(dst);
      db.close();
      const checkDb = new Database(dst, { readonly: true });
      const row = checkDb.prepare('PRAGMA integrity_check').get();
      checkDb.close();
      process.stdout.write(String(Object.values(row || {})[0] || 'fail'));
    })().catch((err) => { console.error(err); process.exit(1); });
  " "$DB_PATH" "$TMP_SQLITE")"
fi

if [[ "$INTEGRITY" != "ok" ]]; then
  echo "Error: SQLite backup integrity_check failed: $INTEGRITY" >&2
  exit 1
fi

gzip -9 -c "$TMP_SQLITE" > "$OUT_GZ"
chmod 600 "$OUT_GZ"
rm -f "$TMP_SQLITE"

# Prune backups older than retention window
find "$BACKUP_DIR" -maxdepth 1 -type f -name "${BASE_NAME}-*.sqlite.gz" -mtime +"$RETENTION_DAYS" -delete

echo "Backup created and verified: $OUT_GZ"
