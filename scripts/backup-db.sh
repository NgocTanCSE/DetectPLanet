#!/usr/bin/env bash
# Copyright 2026 Lê Ngọc Tân
# SPDX-License-Identifier: Apache-2.0
#
# Backup PostgreSQL (container service `postgres` trong docker-compose.yml).
# Đọc DB_NAME/DB_USER/DB_PASS từ .env (hoặc biến ENV_FILE), ghi nén vào
# backups/agriscan_YYYYmmdd_HHMMSS.sql.gz.
#
# Usage: ./scripts/backup-db.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

ENV_FILE="${ENV_FILE:-.env}"
SERVICE="${PG_SERVICE:-postgres}"
BACKUP_DIR="${BACKUP_DIR:-backups}"

if [ ! -f "$ENV_FILE" ]; then
    echo "❌ Không tìm thấy $ENV_FILE. Tạo từ .env.example trước." >&2
    exit 1
fi

read_env() {
    local key="$1" default="${2:-}" line val
    line="$(grep -E "^[[:space:]]*${key}=" "$ENV_FILE" | tail -n 1 || true)"
    if [ -z "$line" ]; then
        printf '%s' "$default"
        return
    fi
    val="${line#*=}"
    val="${val%$'\r'}"
    val="$(printf '%s' "$val" | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//')"
    if [ "${#val}" -ge 2 ] && { { [ "${val:0:1}" = '"' ] && [ "${val: -1}" = '"' ]; } || { [ "${val:0:1}" = "'" ] && [ "${val: -1}" = "'" ]; }; }; then
        val="${val:1:${#val}-2}"
    fi
    printf '%s' "$val"
}

DB_NAME="$(read_env DB_NAME agriscan)"
DB_USER="$(read_env DB_USER postgres)"
DB_PASS="$(read_env DB_PASS postgres)"

if ! command -v docker >/dev/null 2>&1; then
    echo "❌ Không tìm thấy docker trong PATH." >&2
    exit 1
fi

mkdir -p "$BACKUP_DIR"
TIMESTAMP="$(date +%Y%m%d_%H%M%S)"
OUT="${BACKUP_DIR}/agriscan_${TIMESTAMP}.sql.gz"
TMP="${OUT}.part"
cleanup() { rm -f "$TMP"; }
trap cleanup EXIT

echo "⏳ Dumping database '$DB_NAME' (user '$DB_USER') từ service '$SERVICE'..."
if ! PGPASSWORD="$DB_PASS" docker compose exec -T -e PGPASSWORD "$SERVICE" \
    pg_dump -U "$DB_USER" -d "$DB_NAME" --no-owner --no-privileges --clean --if-exists \
    | gzip -9 > "$TMP"; then
    echo "❌ pg_dump thất bại. Kiểm tra container '$SERVICE' đang chạy: docker compose ps" >&2
    exit 1
fi

if [ ! -s "$TMP" ]; then
    echo "❌ File backup rỗng — huỷ." >&2
    exit 1
fi

mv "$TMP" "$OUT"
trap - EXIT

echo "✅ Backup xong: $OUT ($(du -h "$OUT" | cut -f1))"
echo ""
echo "Restore (ghi đè dữ liệu hiện có trong DB '$DB_NAME'):"
echo "  ./scripts/restore-db.sh \"$OUT\""
echo "Hoặc thủ công:"
echo "  gunzip -c \"$OUT\" | PGPASSWORD='***' docker compose exec -T -e PGPASSWORD '$SERVICE' psql -U '$DB_USER' -d '$DB_NAME' -v ON_ERROR_STOP=1"
