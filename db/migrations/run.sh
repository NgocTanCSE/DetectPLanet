#!/usr/bin/env bash
# Copyright 2026 Lê Ngọc Tân
# SPDX-License-Identifier: Apache-2.0
#
# Chạy migration PostgreSQL trong container `postgres` của docker compose.
#
#   ./db/migrations/run.sh                         # chạy tất cả *.sql trong db/migrations theo thứ tự
#   ./db/migrations/run.sh db/migrations/001_consolidate_schema.sql
#   DB_PASS=postgres ./db/migrations/run.sh <file>
#
# Đọc DB_NAME / DB_USER / DB_PASS từ biến môi trường trước, sau đó từ .env ở
# thư mục gốc project. Không chạy `docker compose up`; chỉ `docker compose exec`.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT_DIR/.env}"
SERVICE="${POSTGRES_SERVICE:-postgres}"

# Đọc 1 key từ .env (không source để tránh thực thi nội dung lạ / lỗi ký tự).
read_dotenv() {
  local key="$1" default="${2:-}" value=""
  if [[ -f "$ENV_FILE" ]]; then
    value="$(grep -E "^[[:space:]]*${key}[[:space:]]*=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- || true)"
    # Bỏ \r (CRLF) và dấu nháy bao quanh nếu có.
    value="${value%$'\r'}"
    value="${value#\"}"; value="${value%\"}"
    value="${value#\'}"; value="${value%\'}"
  fi
  if [[ -z "$value" ]]; then
    value="$default"
  fi
  printf '%s' "$value"
}

# Biến môi trường thắng .env.
DB_NAME="${DB_NAME:-$(read_dotenv DB_NAME agriscan)}"
DB_USER="${DB_USER:-$(read_dotenv DB_USER postgres)}"
DB_PASS="${DB_PASS:-$(read_dotenv DB_PASS "$(read_dotenv POSTGRES_PASSWORD "")")}"

if [[ -z "$DB_PASS" ]]; then
  cat >&2 <<EOF
[run.sh] Thiếu mật khẩu PostgreSQL (DB_PASS).

Cách xử lý:
  1) Thêm vào $ENV_FILE:   DB_PASS=<mật_khẩu>
  2) Hoặc truyền khi chạy: DB_PASS=<mật_khẩu> $0 [file.sql ...]
  3) Hoặc dùng biến có sẵn: POSTGRES_PASSWORD=<mật_khẩu>

DB_NAME=$DB_NAME, DB_USER=$DB_USER, service=$SERVICE
EOF
  exit 1
fi

# Xác định danh sách file migration.
FILES=()
if [[ $# -gt 0 ]]; then
  for arg in "$@"; do
    if [[ -f "$arg" ]]; then
      FILES+=("$arg")
    elif [[ -f "$ROOT_DIR/$arg" ]]; then
      FILES+=("$ROOT_DIR/$arg")
    elif [[ -f "$SCRIPT_DIR/$arg" ]]; then
      FILES+=("$SCRIPT_DIR/$arg")
    else
      echo "[run.sh] Không tìm thấy file migration: $arg" >&2
      exit 1
    fi
  done
else
  shopt -s nullglob
  for f in "$SCRIPT_DIR"/*.sql; do
    FILES+=("$f")
  done
  shopt -u nullglob
fi

if [[ ${#FILES[@]} -eq 0 ]]; then
  echo "[run.sh] Không có file migration nào trong $SCRIPT_DIR" >&2
  exit 1
fi

cd "$ROOT_DIR"

if ! command -v docker >/dev/null 2>&1; then
  echo "[run.sh] Không tìm thấy lệnh \"docker\". Cần Docker + docker compose." >&2
  exit 1
fi

for file in "${FILES[@]}"; do
  echo "[run.sh] Áp dụng migration: $file"
  docker compose exec -T \
    -e "PGPASSWORD=$DB_PASS" \
    "$SERVICE" \
    psql -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" < "$file"
done

echo ""
echo "[run.sh] Xong. Kiểm tra version:"
echo "  docker compose exec -T $SERVICE psql -U $DB_USER -d $DB_NAME -c \"SELECT version, name, applied_at FROM schema_migrations ORDER BY version;\""
