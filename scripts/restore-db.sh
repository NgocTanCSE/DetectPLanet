#!/usr/bin/env bash
# Copyright 2026 Lê Ngọc Tân
# SPDX-License-Identifier: Apache-2.0
#
# Restore PostgreSQL từ file .sql hoặc .sql.gz (backup của scripts/backup-db.sh).
# CẢNH BÁO: ghi đè/xoá object theo nội dung dump (--clean --if-exists). Yêu cầu
# gõ RESTORE để xác nhận. Nên dừng api/scheduler trước khi restore bản lớn.
#
# Usage: ./scripts/restore-db.sh backups/agriscan_YYYYmmdd_HHMMSS.sql.gz
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [ "$#" -lt 1 ]; then
    echo "Usage: $0 <backup.sql|backup.sql.gz>" >&2
    exit 1
fi

BACKUP="$1"
if [ ! -f "$BACKUP" ]; then
    echo "❌ Không tìm thấy backup: $BACKUP" >&2
    exit 1
fi

ENV_FILE="${ENV_FILE:-.env}"
SERVICE="${PG_SERVICE:-postgres}"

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

IS_GZIP=false
case "$BACKUP" in
    *.gz) IS_GZIP=true ;;
esac
if [ "$IS_GZIP" = true ] && ! gzip -t "$BACKUP" 2>/dev/null; then
    echo "❌ File .gz hỏng: $BACKUP" >&2
    exit 1
fi

echo "⚠️  RESTORE sẽ ghi đè dữ liệu trong database '$DB_NAME' (service '$SERVICE')"
echo "    từ file: $BACKUP"
echo "    Khuyến nghị dừng api/scheduler trước: docker compose stop api scheduler"
printf 'Gõ RESTORE để tiếp tục: '
read -r CONFIRM
if [ "$CONFIRM" != "RESTORE" ]; then
    echo "Đã huỷ."
    exit 1
fi

if [ "$IS_GZIP" = true ]; then
    if ! gzip -dc "$BACKUP" | PGPASSWORD="$DB_PASS" docker compose exec -T -e PGPASSWORD "$SERVICE" \
        psql -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1; then
        echo "❌ Restore thất bại." >&2
        exit 1
    fi
else
    if ! PGPASSWORD="$DB_PASS" docker compose exec -T -e PGPASSWORD "$SERVICE" \
        psql -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 < "$BACKUP"; then
        echo "❌ Restore thất bại." >&2
        exit 1
    fi
fi

echo "✅ Restore xong. Khởi động lại: docker compose start api scheduler"
