# Vận hành — DetectPlanet

Tài liệu ngắn cho kiểm tra tĩnh, backup/restore DB và checklist production.
Tổng hợp thay đổi sau đợt sửa lỗi: [`docs/FIX_SUMMARY.md`](./FIX_SUMMARY.md).

## 1. Kiểm tra tĩnh (không cần mạng / DB / Docker)

```bash
npm run verify                      # hoặc: bash scripts/verify-static.sh
```

Script kiểm tra:
- parse toàn bộ `package.json` trong repo;
- `bash -n` cho `up.sh` và `scripts/*.sh`;
- `node --check` cho JS thuần (`scripts/*.js`, `frontend_admin/scripts/*.js`,
  `workers/ai-worker/src/*.js`);
- chạy `node frontend_admin/scripts/validate.js` (module + export validation);
- parse 2 `AndroidManifest.xml` nếu máy có `python3`;
- chạy `node scripts/check-contracts.js`: đối chiếu route trong `api/router.php` với
  endpoint FE gọi (`frontend/services/*.js`, `frontend_admin/src/**/*.js`), kiểm tra riêng
  `/admin/jobs/run`, `/admin/system` và field job; thiếu route rõ ràng → exit 1;
- chạy `node scripts/check-env.js`: mọi biến `getenv()` trong `api/**/*.php` phải có
  trong `.env.example` (test-only `ALLOW_SKIP_DB` được whitelist cảnh báo);
- chạy `node scripts/check-secrets.js`: quét secret thô (Google API key `AIza…`,
  AWS/GitHub/Slack token, PEM private key, `storePassword`/`keyPassword` literal);
  bỏ qua `ml/`, binary, file local `.env`/`keystore.properties` và template `.example`;
- `bash -n db/migrations/run.sh` (nếu có) và chạy `node db/validate_seed.js` (nếu có);
- chạy worker unit tests `node --test workers/ai-worker/test/*.test.js` (Node built-in
  test runner, offline, không cần `npm install`).

CI: `.github/workflows/ci.yml` chạy các bước trên trên Node 22 (bao gồm worker tests),
cộng thêm setup PHP 8.2, `php -l` toàn bộ `api/**/*.php`, validate admin và
`node scripts/check-contracts.js`.

## 2. Backup / Restore PostgreSQL

Container `postgres` dùng chung `DB_NAME`/`DB_USER`/`DB_PASS` với API (đọc từ `.env`).
Thư mục `backups/` đã được gitignore.

```bash
# Tạo backup nén -> backups/agriscan_YYYYmmdd_HHMMSS.sql.gz
./scripts/backup-db.sh

# Restore (yêu cầu gõ RESTORE để xác nhận; ghi đè theo dump --clean)
./scripts/restore-db.sh backups/agriscan_20260101_120000.sql.gz
```

Ghi chú:
- Trước khi restore bản lớn nên dừng API/scheduler:
  `docker compose stop api scheduler` rồi `docker compose start api scheduler` sau khi xong.
- Script đọc `.env` (có thể đổi bằng `ENV_FILE=...`); service mặc định `postgres`, đổi bằng
  `PG_SERVICE=...`.
- Backup không tự động theo lịch; nên chạy cron/backup ngoài máy chủ và kiểm tra định kỳ
  khả năng restore vào DB tạm.
- `docker compose down -v` sẽ xoá volume `postgres_data` — luôn backup trước.

## 4. Schema & migrations PostgreSQL

- Schema hiện tại **version 3** (`agriscanSchemaVersion()` trong `api/services/schema.php`,
  khớp `db/agriscan_schema_postgres.sql` và migration). DB mới tinh do Docker init từ
  `db/agriscan_schema_postgres.sql` đã ở version 3.
- DB cũ đang chạy: chạy migration idempotent theo thứ tự 001 → 002 từ thư mục gốc:

```bash
./db/migrations/run.sh                                  # tất cả *.sql, đọc DB_* từ .env
./db/migrations/run.sh db/migrations/002_job_statuses_and_indexes.sql
```

  `001_consolidate_schema.sql` đưa DB cũ lên version 2; `002_job_statuses_and_indexes.sql`
  lên version 3 (mở rộng CHECK `job_runs.last_status` cho `running/degraded/locked`, thêm
  index composite). `run.sh` cần `.env` có `DB_PASS` (hoặc truyền `DB_PASS=...`), dùng
  `docker compose exec -T postgres psql -v ON_ERROR_STOP=1`.
- `api/services/schema.php::ensureDbSchema()` kiểm tra `MAX(version)` trong
  `schema_migrations`; nếu đã >= 3 thì bỏ qua DDL (fast path), nếu chưa thì lấy
  `pg_advisory_lock`, chạy full ensure idempotent rồi ghi version.
- Kiểm tra version sau khi migrate:

```bash
docker compose exec -T postgres psql -U postgres -d agriscan \
  -c "SELECT version, name, applied_at FROM schema_migrations ORDER BY version;"
# Với schema_migrations kiểu cũ còn row version NULL, lọc:
#   ... -c "SELECT version, name, applied_at FROM schema_migrations WHERE version IS NOT NULL ORDER BY version;"
```

  Kỳ vọng có dòng version `3` (`002_job_statuses_and_indexes`). Chi tiết từng migration:
  `db/migrations/README.md`. Kiểm tra seed/schema không cần DB: `node db/validate_seed.js`
  (đã nằm trong `npm run verify`).

### Hiện trạng DB live & quy trình migrate an toàn

Chẩn đoán read-only DB live (chưa migrate): PostgreSQL **16.16**; timezone **UTC** dù
compose mới đặt `TZ`/`PGTZ=Asia/Ho_Chi_Minh` (volume cũ giữ timezone cũ).
`schema_migrations` live có kiểu cũ (`id TEXT PRIMARY KEY`, `applied_at`, **không có
`version`/`name`**) với 16 row hardening cũ; chưa có version 3, thiếu
`articles.published_at`, `chk_job_runs_last_status` và nhiều index mới; có thêm cột/FK
ngoài schema (`disease_reports.deleted_at`, FK `notifications_broadcast_id_fkey
ON DELETE CASCADE`) cần giữ/kiểm tra khi migrate.

Migration 001/002 đã tương thích `schema_migrations` kiểu cũ: tự thêm cột
`version`/`name`, ghi row deterministic `agriscan_schema_v2`/`agriscan_schema_v3` và giữ
các row cũ với `version IS NULL`. Verify bằng truy vấn có `WHERE version IS NOT NULL`.

Quy trình migrate live (chỉ hướng dẫn — chưa tự chạy):

```bash
# 1) Backup bắt buộc trước khi migrate
./scripts/backup-db.sh        # hoặc pg_dump thủ công ra file riêng

# 2) (Nếu được) dừng scheduler/api tránh ghi trong lúc DDL
docker compose stop scheduler api

# 3) Chạy 001 → 002 (idempotent, đọc DB_* từ .env)
./db/migrations/run.sh
# Hoặc 2 lệnh psql:
# docker exec -i agriscan-postgres psql -U postgres -d agriscan -v ON_ERROR_STOP=1 < db/migrations/001_consolidate_schema.sql
# docker exec -i agriscan-postgres psql -U postgres -d agriscan -v ON_ERROR_STOP=1 < db/migrations/002_job_statuses_and_indexes.sql

# 4) Verify version 2/3, cột/index/constraint và timezone
docker compose exec -T postgres psql -U postgres -d agriscan \
  -c "SELECT version, name, applied_at FROM schema_migrations WHERE version IS NOT NULL ORDER BY version;"
docker compose exec -T postgres psql -U postgres -d agriscan -c "SHOW timezone;"
# Kiểm tra articles.published_at, chk_job_runs_last_status, index mới; dữ liệu cột/FK ngoài schema vẫn còn.

# 5) Rebuild API/scheduler vì image không bind mount code
docker compose up -d --build api scheduler
```

- **Rollback:** `./scripts/restore-db.sh <backup>` (gõ `RESTORE`; dump `--clean --if-exists`).
- **Timezone:** live đang UTC; migration không đổi timezone cluster/volume. Trước khi đổi
  sang `Asia/Ho_Chi_Minh` phải đánh giá dữ liệu cột `TIMESTAMP` (không timezone) và thống
  nhất PHP/DB (ví dụ `ALTER DATABASE agriscan SET timezone TO 'Asia/Ho_Chi_Minh';` rồi reconnect).
- **Kết quả test liên quan:** sub5 legacy test OK (Docker fresh+old DB version 3) và Phase 7
  test migration trên bản sao schema-only dump từ DB live **PASS** (restore vào PG tạm, chạy
  001 + 002 lần 1 và lần 2 đều OK; `notifications`/`official_ingest` giữ đúng 1 FK tương
  đương — live copy giữ `ON DELETE CASCADE`; constraint cũ `NOT VALID` giữ nguyên; index
  tương đương tên khác không bị xoá; `articles.published_at` có, `job_runs` CHECK đủ 7
  status, rows cũ `version NULL` còn nguyên, dữ liệu mẫu và `disease_reports.deleted_at`/
  `lab_*` không đổi). `db/migrations/README.md` (sub5) đã có mục tương thích
  `schema_migrations` kiểu cũ + backup/restore + cảnh báo timezone + lưu ý migrate bản sao
  live; các số liệu chẩn đoán live cụ thể được ghi tại đây và `docs/FIX_SUMMARY.md`.

## 5. Worker Cloudflare AI (`workers/ai-worker`)

Cấu hình thực tế trong `workers/ai-worker/wrangler.toml` (không hardcode `account_id`):

- **Account**: export `CLOUDFLARE_ACCOUNT_ID` (và `CLOUDFLARE_API_TOKEN` hoặc
  `npx wrangler login`) trước khi deploy; không commit account_id/token.
- **Secret bắt buộc**: `AI_SHARED_SECRET` đặt bằng
  `npx wrangler secret put AI_SHARED_SECRET --env production` (và `--env staging`).
  Worker fail-closed: thiếu secret thì `/predict` và `/chat` trả 401 (chỉ `/health` mở).
- **Vars trong `wrangler.toml`**: `ALLOW_INSECURE_AUTH="false"` ở mọi env (chỉ dev local
  có thể bật `"true"` nếu cố ý); `IMAGE_URI_ALLOWLIST=""` mặc định tắt `imageUri` — muốn
  bật phải liệt kê hostname HTTPS công khai, cách nhau dấu phẩy.
  Models mặc định: `@cf/meta/llama-4-scout-17b-16e-instruct` (vision),
  `@cf/meta/llama-3.3-70b-instruct-fp8-fast` (chat), khớp backend.
- **Deploy**: `cd workers/ai-worker && npm install && npx wrangler deploy --env production`
  (hoặc `npm run deploy:prod` từ thư mục worker). Dev local: copy
  `workers/ai-worker/.dev.vars.example` → `.dev.vars` (gitignored) rồi `npm run dev`.
- **Nối PHP với worker**: đặt `AI_ENDPOINT=https://<worker>/predict`,
  `CHAT_ENDPOINT=https://<worker>/chat` và `AI_BEARER=<AI_SHARED_SECRET>` (nên tách khỏi
  `CLOUDFLARE_API_TOKEN`). Nếu gọi Cloudflare Workers AI REST trực tiếp thì để trống
  `AI_ENDPOINT`/`CHAT_ENDPOINT` và dùng `CLOUDFLARE_ACCOUNT_ID`/`CLOUDFLARE_API_TOKEN`.

## 6. Tests

- **Static (offline)**: `npm run verify` — 20 checks (package.json, `bash -n`
  gồm `up.sh`/`scripts/*.sh`/`db/migrations/run.sh`, `node --check`, admin validate,
  AndroidManifest XML, API contracts, env 38/38, secret scan, `db/validate_seed.js`,
  worker unit tests).
- **Worker**: `cd workers/ai-worker && npm test` (`node --test test/*.test.js`, Node >=18,
  không cần mạng/dependency ngoài; 2 file, 31 tests, pass 31/31 — auth fail-closed, sanitize,
  SSRF allowlist, normalize prediction, models khớp backend, JSON lỗi trả 400).
  `scripts/verify-static.sh` cũng chạy trực tiếp `node --test workers/ai-worker/test/*.test.js`
  từ root.
- **PHP** (số sub6 xác nhận Phase 3 trên container/PostgreSQL tạm, chưa chạy DB live):
  `docker exec agriscan-api php /var/www/html/tests/run.php` (offline fixture, không gọi
  mạng) — offline không DB với `ALLOW_SKIP_DB=1`: **132 passed, 0 failed, 1 skipped**;
  trên PostgreSQL tạm: **137 passed, 0 failed, 0 skipped**. Nếu thiếu DB mà không đặt
  `ALLOW_SKIP_DB=1`, runner trả **exit 2** khi có test bị skip (đặt `ALLOW_SKIP_DB=1` thì
  exit 0 và in `SKIPPED`). Integration cộng đồng:
  `docker exec agriscan-api php /var/www/html/tests/integration_g4.php` — **16 passed,
  0 failed** trên PostgreSQL tạm (transaction + rollback, không để lại dữ liệu). PHP lint
  toàn bộ `api/**/*.php` (sub4): **43/43 OK**.
- **Smoke HTTP E2E** (sub4, container + PostgreSQL **tạm**, chưa phải live DB):
  - Bộ cơ bản **34/34 PASS** — guest `/history` rỗng, token sai 401, route admin jobs chạy
    đúng, `/health` không lộ message/model, SSRF private 400, upload JSON hỏng 400, CORS
    preflight 204.
  - Mở rộng **96/96 PASS**; cross-user report confirm/delete **9/9 PASS**; 2 gap BE
    **11/11 PASS**: `AdminNotificationsController.php` dùng chung `validateTargetInput` cho
    preview/broadcast, `target=user` phải số nguyên dương (sai → 400);
    `AdminOverviewController.php` `/admin/system` merge `jobRegistry()` + `job_runs`, job
    chưa chạy trả `status:'never', message:'', durationMs:0, lastRunAt:null`. PHP lint 2
    file sửa OK. Tất cả trên container/DB tạm, chưa live DB.
- **Smoke jobs E2E** (sub6 Phase 4, PostgreSQL tạm, không gọi mạng ngoài):
  - `weather-risk`: fixture `open_meteo_blight` + `WEATHER_PROVINCES="Hà Nội"` → tạo 2 alert
    đúng `valid_from=2026-12-23`/`valid_to=2026-12-27`; chạy lại idempotent (tạo mới 0, cập
    nhật 2); fixture `{}` → status `error`, không ghi dở; `loop` 1 lượt không treo.
  - `aggregate-reports`: gộp 2 biến thể nhãn (“Bệnh Đạo Ôn Smoke”/“benh dao on smoke”) thành
    1 alert; chỉ 3 user active nhận notification (suspended/deleted = 0); chạy lại không
    nhân đôi; reject còn dưới ngưỡng → alert `is_active=0`.
  - `officialPublishIngest`: happy path tạo official alert + tắt weather trùng + ingest
    approved; gọi lại idempotent; rollback atomic khi lỗi (weather vẫn active, ingest vẫn
    pending). `official-feed` HTTP không có fixture offline → test error path fail-closed +
    unit parser.
  - Advisory lock 2 process song song: process 1 `ok` (~2.5s), process 2 `locked` (0ms),
    không chạy trùng.
  - `weekly-ai-report` thiếu credential → error nhanh, không treo.
- **UI/contract ghi nhận** (sub3 Phase 4/5, FE user Phase 7/8): AI report object render qua
  `ReportItems.js`/`report.js` (allowlist save + fallback string cũ); contract admin↔BE
  (Notifications validate target/preview + map lỗi theo `field`, Guides 409/icon help, Alerts
  toggle `isActive`, Community/Official 409 + pagination, System job
  `skipped/degraded/locked` + map trạng thái chưa chạy `never`/`idle`/`not_run`/`''`);
  Alerts/Guides dùng FlatList; a11y `ReportItems` + toàn bộ `Pressable` có role/label;
  History load-more 100/trang (dedupe, footer Tải thêm/Đã hiển thị tất cả, chặn
  `onEndReached` khi search/filter), `fetchHistory` limit/offset, `getSavedReports` tối đa
  5×200. `validate` **78/78**, `npm run verify` **20/20**. 2 gap BE (sub4 Phase 5) **đã sửa
  và verified 11/11**: `validateTargetInput` dùng chung preview/broadcast + `target=user`
  phải số nguyên dương → 400; `/admin/system` merge `jobRegistry()` + `job_runs`, job chưa
  chạy trả `status:'never', message:'', durationMs:0, lastRunAt:null`.

## 7. Checklist production

- **Docker Compose >= 2.24**: `docker-compose.prod.yml` dùng tag `!reset []` để bỏ publish
  port host của `postgres`/`api`; Compose cũ hơn sẽ lỗi parse.
- **DB_PASS mạnh, không dùng mặc định**: `docker-compose.prod.yml` bắt buộc `DB_PASS` phải
  set (`${DB_PASS:?}`); `.env.example` chỉ có `postgres` cho dev — đổi trước khi deploy.
  Đổi `DB_PASS`/`DB_NAME`/`DB_USER` tự áp dụng cho cả container postgres và API.
- **Auth**: production nên đặt `REQUIRE_AUTH=true` (backend đòi Bearer token cho route dữ
  liệu); app có thể đặt `REQUIRE_LOGIN=true` nếu muốn chặn ở màn Login. Mặc định dev cả hai
  đều `false`.
- **URL công khai**: đặt `PUBLIC_URL=https://<domain>` (hoặc `APP_URL`) để link ảnh/OAuth
  không phụ thuộc Host header.
- **Timezone**: đặt `TZ=Asia/Ho_Chi_Minh` (đã là mặc định trong compose cho `postgres`,
  `api`, `scheduler`), trùng với `APP_TIMEZONE=Asia/Ho_Chi_Minh` cho scheduler; riêng
  `api/config.php` hiện hardcode `Asia/Ho_Chi_Minh` (không đọc `APP_TIMEZONE`). DB live
  hiện vẫn UTC do volume cũ: kiểm tra `SHOW timezone;`; trước khi `ALTER DATABASE agriscan
  SET timezone TO 'Asia/Ho_Chi_Minh';` cần đánh giá dữ liệu cột `TIMESTAMP` hiện có để
  không lệch giờ.
  `TRUSTED_PROXIES` (comma-separated IP/CIDR) chỉ cần khi proxy không nằm trong dải private/
  loopback; `ALLOW_SKIP_DB=1` chỉ dùng cho test local khi cố ý bỏ qua DB.
- **Google OAuth**: đặt `GOOGLE_REDIRECT_URI=https://<domain>/auth/google/callback` và đăng ký
  đúng URI này trong Google Cloud Console; không dùng `com.agriscan.ai://auth`. Cần
  `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` thật.
- **HTTPS/nginx**: `docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build -d`
  — chỉ nginx expose 80/443; đặt cert tại `nginx/certs/fullchain.pem` và `privkey.pem`.
  Nginx đã cấu hình `client_max_body_size 32m` và timeout proxy 180s cho upload/vision.
- **Web tĩnh**: repo hiện không có web app (đã bỏ Expo web); volume `web_static` mặc định rỗng.
  API vẫn chạy qua nginx tại `/detectplanet_api/` và `/uploads/`.
- **API nội bộ host dev**: `http://localhost:887` (emulator dùng `10.0.2.2:887`, cần
  `adb reverse tcp:1887 tcp:1887` cho OAuth flow và `tcp:8081` cho Metro).
- **Release APK**: cấu hình `android/keystore.properties` (và
  `frontend_admin/android/keystore.properties`) từ file `.example` hoặc env `RELEASE_*`;
  không commit keystore/password. Manifest hiện ghi cứng `usesCleartextTraffic="true"` để gọi
  API LAN/emulator — khi backend có HTTPS nên chuyển sang `network_security_config`.
- **Backups**: chạy `./scripts/backup-db.sh` trước khi nâng cấp/`down -v`/restore.
- **Admin**: token lấy từ `ADMIN_TOKEN` trong `.env`; đổi token trong app (Settings) hoặc
  rebuild APK vì bản release nhúng token build-time.
