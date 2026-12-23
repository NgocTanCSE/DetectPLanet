#!/usr/bin/env bash
# Copyright 2026 Lê Ngọc Tân
# SPDX-License-Identifier: Apache-2.0
#
# Static verification — KHÔNG cần mạng, node_modules, Docker hay DB.
# Kiểm tra: package.json, bash -n (up.sh/scripts/db migrations), node --check,
# admin validate, AndroidManifest XML, API contracts, env vars, secret scan,
# db/validate_seed.js, worker tests (node --test, offline, không cần npm install).
# Chạy: ./scripts/verify-static.sh (hoặc: npm run verify)
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PASS=0
FAIL=0
ok()   { PASS=$((PASS + 1)); echo "  ✓ $1"; }
fail() { FAIL=$((FAIL + 1)); echo "  ✗ $1" >&2; }
skip() { echo "  - $1"; }

run_check() {
    local desc="$1"
    shift
    local out
    if out=$("$@" 2>&1); then
        ok "$desc"
    else
        fail "$desc"
        if [ -n "$out" ]; then
            printf '%s\n' "$out" | sed 's/^/      /' >&2
        fi
    fi
}

echo "== Static verification (offline) =="

# ── 1. JSON (mọi package.json trong repo) ────────────────────────────
echo "[1/10] package.json"
if out=$(node -e '
const fs = require("fs");
const path = require("path");
const skipDirs = new Set(["node_modules", ".git", "build", ".gradle", ".cxx", "vendor"]);
function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (!skipDirs.has(ent.name)) walk(path.join(dir, ent.name), out);
    } else if (ent.isFile() && ent.name === "package.json") {
      out.push(path.join(dir, ent.name));
    }
  }
  return out;
}
const files = walk(process.cwd()).sort();
let bad = 0;
for (const f of files) {
  try {
    JSON.parse(fs.readFileSync(f, "utf8"));
  } catch (e) {
    console.error(`${path.relative(process.cwd(), f)}: ${e.message}`);
    bad = 1;
  }
}
if (bad) process.exit(1);
if (files.length === 0) { console.error("no package.json found"); process.exit(1); }
console.log(`parsed ${files.length} package.json file(s)`);
' 2>&1); then
    ok "parse tất cả package.json"
else
    fail "parse package.json"
    printf '%s\n' "$out" | sed 's/^/      /' >&2
fi

# ── 2. Bash syntax ───────────────────────────────────────────────────
echo "[2/10] bash -n"
shopt -s nullglob
bash_files=(up.sh scripts/*.sh)
shopt -u nullglob
if [ -f db/migrations/run.sh ]; then
    bash_files+=(db/migrations/run.sh)
fi
if [ "${#bash_files[@]}" -eq 0 ]; then
    fail "không tìm thấy file .sh để kiểm tra"
else
    for f in "${bash_files[@]}"; do
        run_check "bash -n $f" bash -n "$f"
    done
fi

# ── 3. Node syntax (JS thuần) ────────────────────────────────────────
echo "[3/10] node --check"
if ! command -v node >/dev/null 2>&1; then
    fail "node không có trong PATH"
else
    shopt -s nullglob
    js_files=(scripts/*.js frontend_admin/scripts/*.js workers/ai-worker/src/*.js)
    shopt -u nullglob
    if [ "${#js_files[@]}" -eq 0 ]; then
        fail "không tìm thấy file JS thuần để kiểm tra"
    else
        for f in "${js_files[@]}"; do
            run_check "node --check $f" node --check "$f"
        done
    fi
fi

# ── 4. Admin validate script (Node thuần, không cần node_modules) ────
echo "[4/10] frontend_admin validate"
if [ -f frontend_admin/scripts/validate.js ]; then
    run_check "node frontend_admin/scripts/validate.js" node frontend_admin/scripts/validate.js
else
    fail "thiếu frontend_admin/scripts/validate.js"
fi

# ── 5. XML manifest (nếu có python3) ─────────────────────────────────
echo "[5/10] AndroidManifest XML"
if command -v python3 >/dev/null 2>&1; then
    if out=$(python3 - <<'PY' 2>&1
import os
import sys
import xml.etree.ElementTree as ET

files = [
    "android/app/src/main/AndroidManifest.xml",
    "frontend_admin/android/app/src/main/AndroidManifest.xml",
]
missing = [f for f in files if not os.path.isfile(f)]
if missing:
    print("missing: " + ", ".join(missing))
    sys.exit(1)
for f in files:
    ET.parse(f)
    print("XML OK: " + f)
PY
    ); then
        ok "parse 2 AndroidManifest.xml"
    else
        fail "parse AndroidManifest.xml"
        printf '%s\n' "$out" | sed 's/^/      /' >&2
    fi
else
    skip "python3 không có — bỏ qua parse XML manifest"
fi

# ── 6. API contracts (router.php <-> FE endpoints) ────────────────────
echo "[6/10] API contracts"
if [ -f scripts/check-contracts.js ]; then
    run_check "node scripts/check-contracts.js" node scripts/check-contracts.js
else
    fail "thiếu scripts/check-contracts.js"
fi

# ── 7. Env completeness (api getenv <-> .env.example) ─────────────────
echo "[7/10] env vars"
if [ -f scripts/check-env.js ]; then
    run_check "node scripts/check-env.js" node scripts/check-env.js
else
    fail "thiếu scripts/check-env.js"
fi

# ── 8. Secret scan ───────────────────────────────────────────────────
echo "[8/10] secret scan"
if [ -f scripts/check-secrets.js ]; then
    run_check "node scripts/check-secrets.js" node scripts/check-secrets.js
else
    fail "thiếu scripts/check-secrets.js"
fi

# ── 9. DB seed validation (nếu có) ───────────────────────────────────
echo "[9/10] db seed validation"
if [ -f db/validate_seed.js ]; then
    run_check "node db/validate_seed.js" node db/validate_seed.js
else
    skip "không có db/validate_seed.js — bỏ qua"
fi

# ── 10. Worker unit tests (Node built-in test runner, offline) ────────
echo "[10/10] worker tests"
shopt -s nullglob
worker_tests=(workers/ai-worker/test/*.test.js)
shopt -u nullglob
if [ "${#worker_tests[@]}" -eq 0 ]; then
    fail "không tìm thấy workers/ai-worker/test/*.test.js"
else
    run_check "node --test workers/ai-worker/test/*.test.js (${#worker_tests[@]} file)" \
        node --test "${worker_tests[@]}"
fi

echo ""
echo "== Kết quả: $PASS passed, $FAIL failed =="
if [ "$FAIL" -ne 0 ]; then
    exit 1
fi
exit 0
