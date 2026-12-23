#!/usr/bin/env bash
# Copyright 2026 Lê Ngọc Tân
# SPDX-License-Identifier: Apache-2.0

# ─────────────────────────────────────────────────────────────────────────
# DetectPlanet — Single-command full-stack Docker launcher
#
#   ./up.sh              # build + start everything (detached, WITH database)
#   ./up.sh serverless   # build + start WITHOUT database (MVP: API + Scheduler)
#   ./up.sh -f           # follow logs after starting
#   ./up.sh -f serverless
#   ./up.sh build        # (re)build images only, don't start
#
# Brings up:
#   Default:  PostgreSQL + PHP API + Scheduler
#   Serverless (MVP):  PHP API + Scheduler only (postgres scaled to 0 — no DB)
#
# Lưu ý: base compose KHÔNG có service web/nginx. Nginx chỉ được thêm bởi
# docker-compose.prod.yml (SSL overlay).
# ─────────────────────────────────────────────────────────────────────────
set -euo pipefail

cd "$(dirname "$0")"

# ── Helpers ──────────────────────────────────────────────────────────
log() { echo "  $1"; }
ok()  { echo "✅ $1"; }
warn() { echo "⚠️  $1"; }

# ── 1. Preflight: Docker must be running ─────────────────────────────
if ! docker info >/dev/null 2>&1; then
    echo "❌ Docker is not running. Please start Docker Desktop first."
    exit 1
fi

# ── 2. Ensure .env exists ───────────────────────────────────────────
if [ ! -f .env ]; then
    log "⚡ .env not found — creating from .env.example"
    cp .env.example .env
    warn "Please review .env and set your Google OAuth credentials before deploying."
fi

# ── 3. Parse arguments ──────────────────────────────────────────────
FOLLOW_LOGS=false
BUILD_ONLY=false
SERVERLESS=false

for arg in "$@"; do
    case "$arg" in
        -f|--logs)  FOLLOW_LOGS=true ;;
        build)      BUILD_ONLY=true ;;
        serverless) SERVERLESS=true ;;
        *)           echo "Unknown option: $arg"; echo "Usage: $0 [-f|--logs] [build] [serverless]"  ; exit 1 ;;
    esac
done

# ── 4. Select compose mode ──────────────────────────────────────────
# Default: PostgreSQL + PHP API (both start together)
# Serverless MVP: skip the DB by scaling postgres=0
SCALE_POSTGRES=""
MODE_DESC="PostgreSQL + API + Scheduler"

if [ "$SERVERLESS" = true ]; then
    SCALE_POSTGRES="--scale postgres=0"   # skip postgres container
    MODE_DESC="API + Scheduler (Serverless MVP — no database)"
fi

# ── 5. Build + start ────────────────────────────────────────────────
echo ""
echo "🚀 DetectPlanet — Docker Stack"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "   Mode: $MODE_DESC"
echo ""

if [ "$BUILD_ONLY" = true ]; then
    log "🔨 Building all images..."
    docker compose build
    ok "Build complete."
    exit 0
fi

# Start services (serverless mode scales postgres=0 to skip the DB)
if [ "$SERVERLESS" = true ]; then
    log "🔨 Building and starting serverless stack (API + Scheduler, no DB)..."
    docker compose up -d --build $SCALE_POSTGRES
else
    log "🔨 Building and starting all services ($MODE_DESC)..."
    docker compose up -d --build
fi

# ── 5. Wait for services to be running ──────────────────────────────
log "⏳ Waiting for services to start..."
TOTAL=$(docker compose ps --services 2>/dev/null | wc -l | tr -d ' ')
if [ "$TOTAL" -eq 0 ]; then
    warn "No services found — something went wrong."
    exit 1
fi

READY=false
for i in $(seq 1 60); do
    RUNNING=$(docker compose ps --services --filter "status=running" 2>/dev/null | wc -l | tr -d ' ')
    if [ "$RUNNING" -ge "$TOTAL" ]; then
        READY=true
        break
    fi
    sleep 2
done

# ── Wait for healthy status ─────────────────────────────────────────
# Chỉ chờ service có healthcheck (bỏ qua scheduler vì healthcheck bị disable
# trong docker-compose.yml; tránh chờ vô ích 120s).
log "⏳ Waiting for health checks..."
HEALTHY=false
for i in $(seq 1 60); do
    ALL_OK=true
    for cid in $(docker compose ps -q 2>/dev/null); do
        [ -z "$cid" ] && continue
        status=$(docker inspect --format '{{.State.Status}}' "$cid" 2>/dev/null || echo unknown)
        health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$cid" 2>/dev/null || echo none)
        if [ "$status" != "running" ]; then
            ALL_OK=false
        fi
        if [ "$health" = "starting" ] || [ "$health" = "unhealthy" ]; then
            ALL_OK=false
        fi
    done
    if [ "$ALL_OK" = true ]; then
        HEALTHY=true
        break
    fi
    sleep 2
done

if [ "$READY" = true ]; then
    ok "All $TOTAL services are running."
else
    warn "Some services are still starting up. Check:  docker compose ps"
fi
if [ "$HEALTHY" = true ]; then
    ok "All health-checked services are healthy."
fi

# ── 6. Show status + access info ─────────────────────────────────────
echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
docker compose ps --format "table {{.Name}}\t{{.Status}}\t{{.Ports}}"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo ""
echo "🌐  Web UI:         không có trong base compose (chỉ có qua docker-compose.prod.yml overlay)"
echo "🔌  PHP API:        http://localhost:887"
echo "🧠  AI Service:     Cloudflare Workers AI (called via PHP API, not a local endpoint)"
if [ "$SERVERLESS" = false ]; then
    echo "🗄️   PostgreSQL:    localhost:15432 (map sang 5432 trong container)"
fi
echo ""
echo "📝  Logs:   docker compose logs -f"
echo "🛑  Stop:   docker compose down -v"
echo ""

if [ "$FOLLOW_LOGS" = true ]; then
    log "Streaming logs (Ctrl+C to detach)..."
    docker compose logs -f --tail=20
fi
