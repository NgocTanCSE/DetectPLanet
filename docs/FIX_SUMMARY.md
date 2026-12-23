# Tổng hợp sửa lỗi — DetectPlanet

Tài liệu tổng kết các thay đổi chính sau 7 nhóm sửa lỗi (FE user, FE admin,
BE API/security, DB/schema, jobs/worker/tests, Ops/docs). Chỉ ghi các nội dung
đã xác nhận qua đọc code, output kiểm tra cục bộ hoặc ghi nhận trong
`tasks/fix-execution-plan.md`; chưa commit git và không đụng `ml/`/notebook/dữ
liệu train.

## 1. Các nhóm đã sửa

### FE người dùng (`frontend/`)
- Sửa `ResultScreen` không còn báo “Cây khỏe” khi loading/lỗi; tăng contrast theme,
  sửa `Badge`, copy tiếng Việt; `ReportScreen` prefill cây trồng/back/race; `ScanScreen`
  bỏ tiến trình giả; `HistoryScreen` chống crash/thống kê; `SettingsScreen` login/loading
  và nút nguy hiểm; `ChatScreen` confirm/context; `Input` multiline/focus; touch target/a11y.
- `frontend/services/api.js`, `auth.js`, `storage.js` + `App.js`: sửa AbortController retry,
  không nuốt lỗi mạng/401, `verifySession` không xoá token oan/timeout, race token khởi động.
- Motion/a11y: `utils/motion.js`, `components/motion/*`, `Button/Card/layout`, hook
  `useReduceMotion` dùng chung; sửa safe-area bottom inset; `HomeScreen` retry/abort và
  quick chips overflow.
- `HistoryScreen` + `services/api.js` + `services/storage.js` (Phase 7/8): load-more phân
  trang **100 bản ghi/lần** (dedupe, footer “Tải thêm”/“Đã hiển thị tất cả”, chặn
  `onEndReached` khi đang search/filter); `fetchHistory` hỗ trợ `limit`/`offset`;
  `getSavedReports` gom tối đa **5×200**.
- Đã kiểm tra: parse/JS syntax, contract FE–router qua `scripts/check-contracts.js` và
  `npm run verify` **20/20**.

### FE admin (`frontend_admin/src/**`, `frontend_admin/scripts/*`)
- `SystemScreen`: đọc đúng field job (`status/message/durationMs/lastRunAt`), tránh double
  fetch, gọi `POST /admin/jobs/run`; `GuidesScreen` chống crash badge; timeout AI 100s;
  confirm broadcast; `SettingsScreen` nút test không lưu; icon menu/lens_blur;
  `AuditScreen` reset page/clamp; `UsersScreen` đóng modal khi lỗi; empty state;
  a11y/contrast/touch target; `ModalSheet` reduce-motion; `targetLabel` slug; xử lý 401 global.
- **Phase 4/5 (FE Admin):** sửa lỗi critical AI report object bị render như string bằng
  `frontend_admin/src/components/ReportItems.js` + `frontend_admin/src/utils/report.js`
  (allowlist payload save AI report; hiển thị `highlights`/`actions` dạng object + fallback
  string cũ). Đối chiếu contract admin↔BE: Notifications validate target/preview + map lỗi
  validate theo `field`, Guides 409/icon help, Alerts toggle `isActive`, Community/Official
  409 + pagination `page`/`per_page`, System hiển thị job `skipped/degraded/locked` và map
  đủ trạng thái chưa chạy (`never`/`idle`/`not_run`/`''`); Alerts/Guides chuyển `FlatList`;
  a11y `ReportItems` + toàn bộ `Pressable` có role/label. Đã thêm `ReportItems.js` +
  `utils/report.js` vào validate.
- `frontend_admin/scripts/validate.js` hiện pass **78/78 checks**.
- **2 gap BE (sub4 Phase 5) đã sửa & verified (11/11 PASS):**
  - `AdminNotificationsController.php`: `validateTargetInput` dùng chung cho preview và
    broadcast; `target=user` bắt buộc số nguyên dương (sai → HTTP 400).
  - `AdminOverviewController.php`: `/admin/system` merge `jobRegistry()` + `job_runs`;
    job chưa từng chạy trả `status:'never', message:'', durationMs:0, lastRunAt:null`.

### BE API & security (`api/router.php`, `api/controllers/*`, `api/middleware/*`, `api/services/*`, `api/config.php`, `api/index.php`)
- Bỏ fallback `user_id=1`, `userScope` fail-closed; lọc `deleted_at`; sắp xếp severity;
  không leak lỗi PDO; chuẩn hoá Host/public URL (`PUBLIC_URL`/`APP_URL`, `publicBaseUrl`).
- Thêm/chỉnh SSRF helper, validate preferences/boolean/date, rate limit 3 báo cáo/ngày
  atomic, rate limit tin cậy proxy (`TRUSTED_PROXIES`), upload validate/cleanup, chat/history
  route, approve/rejected ingest, route `POST /admin/jobs/run`, timezone cấu hình, OAuth
  redirect linh hoạt qua Host/`GOOGLE_REDIRECT_URI`.
- `scripts/check-contracts.js`: `api/router.php` ↔ endpoint FE **PASS** (50 route definitions,
  107 endpoint refs; `/admin/jobs/run` có route POST; `/admin/system` fields job khớp
  controller↔FE; 5 cảnh báo route router chưa thấy FE gọi, không fail).

### DB & schema (`db/`, `api/services/schema.php`)
- Schema hiện tại **version 3** (`agriscanSchemaVersion()` trong `api/services/schema.php`),
  khớp `db/agriscan_schema_postgres.sql`.
- Migration idempotent cho DB cũ: `db/migrations/001_consolidate_schema.sql` (lên v2) và
  `db/migrations/002_job_statuses_and_indexes.sql` (lên v3); runner `db/migrations/run.sh`
  đọc `DB_*` từ `.env`, gọi `psql -v ON_ERROR_STOP=1`. Tài liệu: `db/migrations/README.md`.
- Thêm CHECK/FK/index còn thiếu, bỏ index trùng; seed dùng `crop_id` theo slug; sửa nội dung
  tiếng Việt trong `db/generate_seed.js` + regenerate `db/seed_data.sql`.
- Thêm `db/validate_seed.js` (UTF-8/garbled/`crop_id`/idempotent, nằm trong `verify-static`)
  và `db/validate_sql.js` (quét SQL tĩnh đối chiếu schema). Ghi nhận Docker test fresh+old DB
  ở version 3 trong `tasks/fix-execution-plan.md`; sub5 Phase 6 đã legacy test OK.
- **Chẩn đoán DB live (read-only, chưa migrate):** PostgreSQL **16.16**, timezone **UTC**
  dù compose mới đặt `TZ`/`PGTZ` (volume cũ giữ timezone cũ). `schema_migrations` live đang
  ở kiểu cũ (`id TEXT PRIMARY KEY`, `applied_at`, **không có `version`/`name`**) với 16 row
  hardening cũ; chưa có version 3, thiếu `articles.published_at`,
  `chk_job_runs_last_status` và nhiều index mới. Live có thêm cột/FK ngoài schema mới
  (`disease_reports.deleted_at`, FK `notifications_broadcast_id_fkey ON DELETE CASCADE`) —
  cần lưu ý khi migrate/verify, không tự xoá.
- Migration `001`/`002` đã được sub5 làm tương thích `schema_migrations` kiểu cũ: tự thêm
  cột `version`/`name`, ghi row deterministic `agriscan_schema_v2`/`agriscan_schema_v3`
  (giữ các row cũ với `version IS NULL`). Verify bằng
  `SELECT version, name, applied_at FROM schema_migrations WHERE version IS NOT NULL ORDER BY version;`.
- **Sub5 Phase 7 — test migration trên bản sao schema-only dump từ DB live (read-only với
  live):** restore dump vào PostgreSQL tạm, chạy `001` + `002` lần 1 và lần 2 đều **PASS**.
  Đã phát hiện/sửa xung đột FK trùng (`notifications_broadcast_id_fkey ON DELETE CASCADE`
  có sẵn từ live vs FK mới `fk_notifications_broadcast SET NULL`): schema/001/`schema.php`
  giờ chỉ thêm FK nếu chưa có FK tương đương trên cùng cột. Test lại fresh + live copy:
  `notifications` giữ đúng 1 FK (live copy giữ `CASCADE`), `official_ingest` đúng 1 FK;
  `articles.published_at` có, `job_runs` CHECK đủ 7 status, rows hardening cũ `version NULL`
  còn nguyên, dữ liệu mẫu không đổi, `disease_reports.deleted_at`/bảng `lab_*` không bị
  đụng. Constraint cũ dạng `NOT VALID` được giữ nguyên; index tương đương tên khác không
  tự xoá. **DB live thật vẫn chưa migrate**; cần backup + `./db/migrations/run.sh` theo mục 3.

### Jobs, worker & tests
- Scheduler/job (`api/jobs/*`, `api/services/jobs.php`, `JobController.php`): advisory lock
  chống chạy trùng, trạng thái `running` + timeout/crash recovery, ghi `job_runs`, transaction
  cho job/official publish, deadline + HTTP status cho AI, validate weather payload,
  aggregate reports chuẩn hoá/disable stale/active users, official redirect.
- Worker (`workers/ai-worker/`): auth **fail-closed** với `AI_SHARED_SECRET`, chỉ cho phép
  insecure khi `ALLOW_INSECURE_AUTH="true"`, chặn SSRF/allowlist `IMAGE_URI_ALLOWLIST`,
  system prompt phía server, giới hạn kích thước/sanitize input, normalize prediction,
  `confidence=1`, truncate output. `wrangler.toml` không hardcode `account_id`; thêm
  `.dev.vars.example` và 2 file test.
- Tests:
  - Worker: `node --test workers/ai-worker/test/*.test.js` — 2 file, **31 tests, pass 31/31**
    (auth fail-closed, sanitize, SSRF allowlist, normalize prediction, models khớp backend,
    malformed JSON trả 400).
  - PHP (kết quả sub6 xác nhận Phase 3 trên môi trường container/PostgreSQL tạm — **chưa
    chạy trên DB live**):
    - Offline không DB (`ALLOW_SKIP_DB=1`, `api/tests/run.php`): **132 passed, 0 failed,
      1 skipped**.
    - Trên PostgreSQL tạm: `api/tests/run.php` **137 passed, 0 failed, 0 skipped**;
      `api/tests/integration_g4.php` **16 passed, 0 failed**.
    - PHP lint toàn bộ `api/**/*.php` (sub4): **43/43 OK**.
    - `tests/run.php` trả **exit 2** nếu có test DB bị skip khi thiếu DB, trừ khi đặt
      `ALLOW_SKIP_DB=1` (khi đó exit 0 kèm `SKIPPED`).
  - **Smoke jobs E2E (sub6 Phase 4, PostgreSQL tạm, không gọi mạng ngoài):**
    - `weather-risk`: fixture `open_meteo_blight` + `WEATHER_PROVINCES="Hà Nội"` → tạo 2
      alert đúng `valid_from=2026-12-23`/`valid_to=2026-12-27`; chạy lại idempotent (tạo
      mới 0, cập nhật 2); fixture `{}` → status `error`, không ghi dở; `loop` 1 lượt không treo.
    - `aggregate-reports`: gộp 2 biến thể nhãn (“Bệnh Đạo Ôn Smoke”/“benh dao on smoke”)
      thành 1 alert; chỉ 3 user active nhận notification (suspended/deleted = 0); chạy lại
      không nhân đôi; reject còn dưới ngưỡng → alert `is_active=0`.
    - `officialPublishIngest`: happy path tạo official alert + tắt weather trùng + ingest
      approved; gọi lại idempotent; rollback atomic khi lỗi (weather vẫn active, ingest vẫn
      pending). `official-feed` HTTP không có fixture offline → test error path fail-closed
      + unit parser.
    - Advisory lock 2 process song song: process 1 `ok` (~2.5s), process 2 `locked` (0ms),
      không chạy trùng.
    - `weekly-ai-report` thiếu credential → error nhanh, không treo.

### Ops, config & tài liệu
- **Android (cả 2 app)**: `build.gradle` đọc release signing từ `keystore.properties`/env
  `RELEASE_*`, tạo `keystore.properties.example` (không commit keystore/password); thiếu cấu
  hình fallback debug kèm cảnh báo; rủi ro release dùng debug key đã ghi rõ. Manifest ghi
  cứng `android:usesCleartextTraffic="true"` cho API LAN/emulator (cả 2 app); `minify/R8`
  đang tắt có chủ đích.
- **Nginx**: thêm `client_max_body_size 32m` và timeout proxy 180s cho API (cả dev/prod).
- **Env/compose/up.sh**: `.env.example` đồng bộ `REQUIRE_AUTH=false`, `REQUIRE_LOGIN`,
  `DB_SSLMODE`, `AI_BEARER`, `UPLOAD_DIR`, `WEATHER_*`, `GOOGLE_OAUTH_BASE`, `PORT`, `TZ`,
  `APP_TIMEZONE`, `PUBLIC_URL`/`APP_URL`, `TRUSTED_PROXIES`, `ALLOW_SKIP_DB` (không comment
  inline). Docker compose dùng chung `DB_*` cho postgres/API, thêm `TZ`/`PGTZ`, đưa
  `GOOGLE_REDIRECT_URI` mặc định rỗng; `docker-compose.prod.yml` chỉ nginx expose 80/443
  (postgres/api dùng `ports: !reset []`, cần Compose >= 2.24), bắt buộc set `DB_PASS`.
  `up.sh` sửa vòng health (bỏ qua service healthcheck disabled), in đúng port PostgreSQL
  15432, bỏ tuyên bố web không tồn tại.
- **Scripts/CI/tài liệu**: `scripts/verify-static.sh` (20 checks offline), `check-contracts.js`,
  `check-env.js` (38/38 biến getenv), `check-secrets.js`, `backup-db.sh`, `restore-db.sh`
  (confirm `RESTORE`), `.github/workflows/ci.yml` (Node 22 + static checks + worker tests +
  PHP lint + admin validate + contracts). Tài liệu: `docs/OPERATIONS.md`,
  `frontend_admin/README.md`, `AGENTS.md`, `README.md`, `BUILD_ERROR_AUDIT_PLAN.md`
  (đánh dấu historical); xoá `eas.json` legacy.

## 2. Cách kiểm chứng

Chạy tại thư mục gốc:

```bash
npm run verify                              # 20 checks offline (bao gồm worker tests)
node --test workers/ai-worker/test/*.test.js  # 2 file, 31 tests
node frontend_admin/scripts/validate.js     # 78/78 checks
node scripts/check-contracts.js             # PASS, 0 critical
node scripts/check-env.js                   # 38/38 biến getenv có trong .env.example
node scripts/check-secrets.js               # không phát hiện secret thô
node db/validate_seed.js                    # OK
npm run check:name                          # AppRegistry name khớp native
bash -n up.sh && bash -n db/migrations/run.sh
```

Kết quả kiểm tra cuối (Phase 10, sau khi sub5/sub6 hoàn tất):
- `bash scripts/verify-static.sh` → **20 passed, 0 failed**.
- `node --test workers/ai-worker/test/*.test.js` → **31 tests pass, 0 fail** (2 file).
- `node db/validate_seed.js` → **OK** (UTF-8/idempotent/`crop_id` theo slug/schema version=3,
  static SQL khớp schema).
- `npm run check:name` OK; YAML `docker-compose.yml`/`docker-compose.prod.yml`/
  `.github/workflows/ci.yml` parse OK; `check-env` **38/38**; `check-secrets` sạch;
  `bash -n up.sh`/`db/migrations/run.sh` OK; admin validate **78/78**.

PHP tests (số sub6 xác nhận Phase 3 trên container/PostgreSQL tạm, chưa chạy DB live;
sub Ops không có PHP/Docker nên chưa chạy lại):

```bash
# Offline không DB: 132 passed, 0 failed, 1 skipped
docker exec -e ALLOW_SKIP_DB=1 agriscan-api php /var/www/html/tests/run.php

# Trên PostgreSQL tạm: 137 passed, 0 failed, 0 skipped
docker exec agriscan-api php /var/www/html/tests/run.php

# Integration cộng đồng trên PostgreSQL tạm: 16 passed, 0 failed
docker exec agriscan-api php /var/www/html/tests/integration_g4.php

# PHP lint toàn bộ api/**/*.php: 43/43 OK (sub4)
find api -type f -name '*.php' -print0 | while IFS= read -r -d '' f; do php -l "$f"; done
```

Lưu ý: `tests/run.php` trả **exit 2** nếu có test DB bị skip khi thiếu DB, trừ khi đặt
`ALLOW_SKIP_DB=1` (khi đó exit 0 kèm `SKIPPED`).

Smoke HTTP E2E (sub4, container + PostgreSQL **tạm**, chưa phải live DB):
- Bộ cơ bản: **34/34 PASS** — guest `/history` trả rỗng, token sai 401, route admin jobs
  chạy đúng, `/health` không lộ message/model, SSRF private trả 400, upload JSON hỏng trả
  400, CORS preflight trả 204.
- Mở rộng: **96/96 PASS**; cross-user report confirm/delete: **9/9 PASS**; 2 gap BE:
  **11/11 PASS** (validateTargetInput dùng chung preview/broadcast + target=user phải số
  nguyên dương → 400; `/admin/system` merge `jobRegistry()` + `job_runs`, job chưa chạy
  `status:'never', message:'', durationMs:0, lastRunAt:null`). PHP lint 2 file sửa OK.
- Tất cả smoke đều chạy trên container/DB tạm, **chưa chạy live DB**.

Tổng hợp số liệu kiểm chứng cuối (trừ DB live):
- `npm run verify` / `verify-static`: **20/20**; `check-contracts`: PASS; admin validate:
  **78/78**; worker tests: **31/31**.
- PHP offline không DB: **132 pass, 1 skip**; PHP trên PG tạm: **137 pass** +
  `integration_g4.php` **16 pass**; PHP lint: **43/43**.
- HTTP smoke trên container/PG tạm: **34/34 + 96/96 + 9/9 + 11/11 PASS**.
- Migration fresh/legacy/live-copy (schema-only dump): **PASS**, schema version **3**;
  `db/validate_seed.js` OK.

UI/contract (sub3 Phase 4/5): `frontend_admin/scripts/validate.js` **78/78**; FE Admin sửa
render object AI report bằng `ReportItems.js`/`report.js` và đồng bộ contract admin↔BE
(Notifications validate target/preview + map lỗi theo `field`, Guides 409/icon help, Alerts
toggle `isActive`, Community/Official 409 + pagination, System job
`skipped/degraded/locked` + trạng thái chưa chạy `never`/`idle`/`not_run`/`''`), Alerts/Guides
dùng FlatList; a11y `ReportItems` + toàn bộ `Pressable` có role/label. FE user Phase 7/8:
History load-more 100/trang (dedupe, footer “Tải thêm”/“Đã hiển thị tất cả”, chặn
`onEndReached` khi search/filter), `fetchHistory` limit/offset, `getSavedReports` tối đa
5×200; `npm run verify` **20/20**.

## 3. Áp dụng khi merge

### Database
- **DB mới** (Docker volume rỗng): compose tự chạy `db/agriscan_schema_postgres.sql` +
  `seed_data.sql` → đã ở schema version 3, không cần chạy migration.
- **DB live hiện tại (chưa migrate):** PostgreSQL 16.16, timezone UTC, `schema_migrations`
  kiểu cũ (`id TEXT PK`, `applied_at`, không `version`/`name`, 16 row cũ), chưa có version 3;
  thiếu `articles.published_at`, `chk_job_runs_last_status`, nhiều index mới; có thêm
  `disease_reports.deleted_at` và FK `notifications_broadcast_id_fkey ON DELETE CASCADE`
  ngoài schema mới. Migration 001/002 tự thêm cột `version`/`name` và ghi row
  `agriscan_schema_v2/v3` (row cũ `version IS NULL`) — không xoá row cũ.
- **Quy trình migrate an toàn (chưa tự chạy):**
  ```bash
  # 1) Backup bắt buộc
  ./scripts/backup-db.sh          # hoặc pg_dump thủ công ra file riêng
  # 2) Nếu được: dừng scheduler/api để tránh ghi trong lúc DDL
  docker compose stop scheduler api
  # 3) Chạy migration idempotent 001 → 002 (đọc DB_* từ .env)
  ./db/migrations/run.sh
  #    hoặc 2 lệnh psql:
  #    docker exec -i agriscan-postgres psql -U postgres -d agriscan -v ON_ERROR_STOP=1 < db/migrations/001_consolidate_schema.sql
  #    docker exec -i agriscan-postgres psql -U postgres -d agriscan -v ON_ERROR_STOP=1 < db/migrations/002_job_statuses_and_indexes.sql
  # 4) Verify version 2/3 (lọc row cũ version NULL), cột/index/constraint và timezone
  docker compose exec -T postgres psql -U postgres -d agriscan \
    -c "SELECT version, name, applied_at FROM schema_migrations WHERE version IS NOT NULL ORDER BY version;"
  docker compose exec -T postgres psql -U postgres -d agriscan -c "SHOW timezone;"
  # 5) Rebuild API/scheduler vì image không bind mount code
  docker compose up -d --build api scheduler
  ```
  Kỳ vọng version 3 (`002_job_statuses_and_indexes`) và có version 2 (`001_consolidate_schema`).
  Kiểm tra thêm sự hiện diện `articles.published_at`, constraint `chk_job_runs_last_status`,
  các index mới và dữ liệu cột `disease_reports.deleted_at`/FK ngoài schema vẫn được giữ.
  **Rollback:** `./scripts/restore-db.sh <backup>` (gõ `RESTORE`, dùng dump `--clean --if-exists`).
  **Timezone:** live đang UTC dù compose đặt `TZ/PGTZ=Asia/Ho_Chi_Minh`; migration không đổi
  timezone cluster/volume. Trước khi đổi UTC → `Asia/Ho_Chi_Minh` phải đánh giá dữ liệu
  timestamp hiện có (cột `TIMESTAMP` không timezone) và thống nhất PHP/DB, ví dụ
  `ALTER DATABASE agriscan SET timezone TO 'Asia/Ho_Chi_Minh';` rồi reconnect.

### Env & production
- Copy `.env.example` → `.env`, đổi `DB_PASS` mạnh (không dùng `postgres`), review
  `REQUIRE_AUTH=true` (và `REQUIRE_LOGIN` nếu muốn chặn login), `GOOGLE_REDIRECT_URI` https
  (hoặc để trống nếu Host/`X-Forwarded-Proto` đúng), `PUBLIC_URL`, `TZ=Asia/Ho_Chi_Minh`,
  `ADMIN_TOKEN`, `JOB_SECRET`, `CLOUDFLARE_*`/`AI_*`.
- Production: Docker Compose >= 2.24, cert tại `nginx/certs/{fullchain,privkey}.pem`,
  chạy `docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build -d`
  (chỉ nginx expose 80/443). Chi tiết: `docs/OPERATIONS.md`.

### Android / APK
- Copy `android/keystore.properties.example` → `android/keystore.properties` (và tương tự
  trong `frontend_admin/android/`) hoặc đặt env `RELEASE_*`; tạo keystore bằng `keytool`
  (không commit keystore/password).
- **Rebuild APK cả 2 app** sau khi đổi `.env` vì `react-native-config` nhúng biến lúc build
  (`API_URL`, `ADMIN_TOKEN`, `GOOGLE_*`, `REQUIRE_LOGIN`). Manifest đang bật cleartext HTTP để
  gọi API LAN/emulator; khi backend có HTTPS nên chuyển sang `network_security_config`.
- Admin dùng Metro port **8082** (`adb reverse tcp:8082 tcp:8082`); user app port 8081 +
  `adb reverse tcp:1887 tcp:1887` cho OAuth relay.

### Worker Cloudflare AI
```bash
cd workers/ai-worker
npm install
export CLOUDFLARE_ACCOUNT_ID=<account-id>   # hoặc npx wrangler login; không commit
export CLOUDFLARE_API_TOKEN=<token>
npx wrangler secret put AI_SHARED_SECRET --env production
npx wrangler secret put AI_SHARED_SECRET --env staging
npx wrangler deploy --env production
```
- `ALLOW_INSECURE_AUTH` giữ `"false"` ở production/staging; `IMAGE_URI_ALLOWLIST=""` mặc
  định tắt `imageUri` (bật bằng danh sách hostname HTTPS công khai cách nhau dấu phẩy).
- Nếu PHP gọi worker: đặt `AI_ENDPOINT=https://<worker>/predict`,
  `CHAT_ENDPOINT=https://<worker>/chat`, `AI_BEARER=<AI_SHARED_SECRET>`. Nếu gọi Workers AI
  REST trực tiếp thì để trống `AI_ENDPOINT`/`CHAT_ENDPOINT` và dùng `CLOUDFLARE_*`.
- Dev local: copy `workers/ai-worker/.dev.vars.example` → `.dev.vars` (gitignored), `npm run dev`.

### File mới sẽ được `git add` khi commit
- `docs/` (`FIX_SUMMARY.md`, `OPERATIONS.md`), `scripts/` (`verify-static.sh`,
  `check-contracts.js`, `check-env.js`, `check-secrets.js`, `backup-db.sh`, `restore-db.sh`),
  `.github/workflows/ci.yml`, `db/migrations/` (001, 002, `run.sh`, README),
  `db/validate_seed.js`, `db/validate_sql.js`, `workers/ai-worker/test/`,
  `workers/ai-worker/src/helpers.js`, `workers/ai-worker/.dev.vars.example`,
  `workers/ai-worker/.gitignore`, `android/keystore.properties.example`,
  `frontend_admin/android/keystore.properties.example`, `tasks/fix-execution-plan.md`.
- File nguồn mới của sub3 (đúng ownership sub3): `frontend_admin/src/components/ReportItems.js`,
  `frontend_admin/src/utils/report.js`.
- **KHÔNG commit**: `.env`, `*.env.local`, `keystore.properties`/`*.keystore` release,
  `backups/`, `.dev.vars`, `detectplanet_ml_code.zip` (file user đang dùng).
- `ml/README.md` + `ml/notebooks/colab_train.ipynb` là thay đổi sẵn có của user, không phải
  của sub; `eas.json` đã bị xoá (legacy Expo/EAS).

## 4. Rủi ro / giới hạn còn lại

- **Chưa chạy app/Metro/APK thật trên emulator/thiết bị**, chưa build APK release hoặc test
  luồng OAuth UI end-to-end sau khi merge; cần smoke test cả 2 app.
- **Chưa chạy CI GitHub thật** (mới chạy local + parse YAML); bước PHP lint cần runner PHP 8.2.
- **Kết quả PHP/DB tests, smoke jobs, smoke HTTP và migration** là trên môi trường
  tạm/container, chưa chạy DB live: sub6 Phase 3 xác nhận offline 132 pass + 1 skipped
  (`ALLOW_SKIP_DB=1`), PostgreSQL tạm 137 pass + `integration_g4.php` 16 pass; sub6 Phase 4
  xác nhận smoke jobs E2E (weather-risk/aggregate-reports/officialPublishIngest/advisory
  lock/weekly-ai-report, chi tiết mục trên) — `official-feed` HTTP chưa có fixture offline
  nên chỉ test error path fail-closed + unit parser; sub4 xác nhận PHP lint 43/43 (2 file
  sửa cũng OK), HTTP smoke **34/34 + 96/96 PASS**, cross-user report confirm/delete
  **9/9 PASS**, 2 gap BE **11/11 PASS** trên container/PG tạm; sub5 xác nhận Docker
  fresh+old DB version 3, legacy test OK và Phase 7 test migration trên bản sao schema-only
  của DB live **PASS** (001+002 chạy lại 2 lần; FK tương đương không nhân đôi — live copy
  giữ `CASCADE`, `official_ingest` 1 FK; constraints cũ `NOT VALID` giữ nguyên; index tương
  đương tên khác không tự xoá; dữ liệu mẫu/cột `disease_reports.deleted_at`/bảng `lab_*`
  không đổi). DB live thật chưa được migrate; cần chạy backup + `./db/migrations/run.sh` +
  verify theo mục 3 khi merge.
- **PII ở `/reports`**: cần rà lại dữ liệu công khai (vị trí `lat/lon/ward`, báo cáo cộng
  đồng, hiển thị email admin) trước khi mở rộng; chưa có thay đổi Ops cho phần này.
- **OAuth state one-time chưa làm**; **broadcast idempotency chưa làm** — cần cân nhắc bổ
  sung nếu mở public/scale.
- **Chưa dọn file đã track**: còn `_tmp_parse_test.php`, `detectplanet_ml_code.zip`
  (untracked), ~2041 đường dẫn `.cxx`/`debug.keystore` đã track; `.gitignore` mới chỉ chặn
  file phát sinh mới, không tự untrack. Nên `git rm --cached` các artifact `.cxx`/`_tmp`
  trong một commit dọn dẹp riêng (không xoá dữ liệu người dùng).
- **Timezone volume PostgreSQL cũ**: compose đã đặt `TZ`/`PGTZ=Asia/Ho_Chi_Minh`, nhưng DB
  live hiện vẫn **UTC** (volume đã init trước) — cần đánh giá dữ liệu cột `TIMESTAMP` trước
  khi `ALTER DATABASE ... SET timezone`; migration không tự đổi timezone.
- **Release Android**: chưa có keystore release thật; `minifyEnabled/R8` đang tắt và
  `usesCleartextTraffic="true"` vẫn bật trong release để hỗ trợ API HTTP LAN — cần cấu hình
  keystore, bật R8 sau khi test kỹ, và chuyển sang HTTPS/`network_security_config` khi deploy.
- **`frontend_admin` chưa có `package-lock.json`** (cài offline không tạo được), nên cài đặt
  dependency admin chưa tái lập hoàn toàn; nên tạo lockfile khi có mạng.
- **`check-contracts` còn 5 cảnh báo không fail**: `/health`, `/`, `/auth/google/callback`,
  `/jobs/run` (gọi bằng curl/ops, không qua FE) và `DELETE /reports/:id` chưa thấy FE gọi.
- **Một số mục Medium/Low trong `tasks/fix-execution-plan.md`** (FlatList/virtualization,
  cache/offline, tách boilerplate admin, i18n, retention/backup tự động, thêm test hồi quy)
  chưa làm trong đợt này.
