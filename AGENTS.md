# Project Guide: DetectPlanet (React Native CLI)

This project has been **migrated from Expo Go (SDK 57) to pure React Native CLI**.
Expo SDK is fully removed — no `expo*` packages remain in `package.json`.

## React Native docs
- Main docs: https://reactnative.dev/
- Android setup: https://reactnative.dev/docs/environment-setup
- AppRegistry: https://reactnative.dev/docs/appregistry
- react-native-image-picker: https://github.com/react-native-image-picker/react-native-image-picker
- react-native-encrypted-storage: https://github.com/emeraldsanto/react-native-encrypted-storage

> Web bundle/E2E/Playwright đã bỏ cùng Expo migration (không còn `react-native-web`, script
> `web:bundle`/`web:serve`/`e2e`, hay test Playwright). Không dùng `eas.json`/EAS nữa.

## Build commands
```bash
npm start                  # Metro dev server (app người dùng, cổng 8081)
npm run android            # Run on connected emulator/device
npm run android:reverse    # adb reverse 8081 (Metro) + 1887 (Google OAuth relay)
npm run android:release    # Local production APK (build only, does not install)
npm run android:install    # Build APK + adb install -r
npm run check:name         # Kiểm tra app.json name khớp MainActivity.getMainComponentName()
```

App admin là dự án RN CLI riêng trong `frontend_admin/` (xem mục riêng bên dưới; Metro cổng 8082,
`npm run validate`, `npm run bundle:check`).

## Kiểm tra tĩnh & CI
```bash
npm run verify                      # scripts/verify-static.sh (offline, không cần DB/Docker)
node scripts/check-contracts.js     # đối chiếu route api/router.php <-> endpoint FE
```
`verify` kiểm tra parse `package.json`, `bash -n` (gồm `db/migrations/run.sh`), `node --check`,
admin validate, XML manifest, `check-contracts.js`, `check-env.js` (`api getenv` <-> `.env.example`),
`check-secrets.js` (quét secret thô), `db/validate_seed.js` (nếu có) và worker tests
(`node --test workers/ai-worker/test/*.test.js`); báo thiếu route rõ ràng -> exit 1.
CI `.github/workflows/ci.yml` chạy các bước này (gồm worker tests) + setup PHP 8.2 +
`php -l` toàn bộ `api/**/*.php`. Vận hành backup/restore & production: `docs/OPERATIONS.md`.

### Release signing (cả 2 app)
- Không commit keystore/password. Copy `android/keystore.properties.example` →
  `android/keystore.properties` (gitignored) rồi điền `storeFile`, `storePassword`, `keyAlias`,
  `keyPassword`, hoặc đặt env `RELEASE_STORE_FILE`, `RELEASE_STORE_PASSWORD`,
  `RELEASE_KEY_ALIAS`, `RELEASE_KEY_PASSWORD`.
- App admin dùng file mẫu tương ứng: `frontend_admin/android/keystore.properties.example`.
- Không có cấu hình release → Gradle fallback `debug.keystore` kèm cảnh báo; chỉ dùng nội bộ/dev,
  **không phát hành Play Store**. Release APK ký debug key không thể cập nhật nếu sau này đổi khoá.
- `minifyEnabled`/R8 đang tắt (`enableProguardInReleaseBuilds = false`) vì chưa có bước test APK
  thực tế với keep rule của react-native-config/encrypted-storage; bật sau khi kiểm thử kỹ.

## Schema & worker & tests
- Schema hiện tại **version 3** (`api/services/schema.php`); DB cũ chạy migration idempotent
  `./db/migrations/run.sh` (001 → 002), kiểm tra `SELECT version, name, applied_at FROM schema_migrations ORDER BY version;`.
- Worker `workers/ai-worker`: deploy cần `CLOUDFLARE_ACCOUNT_ID` từ env (không hardcode),
  secret `AI_SHARED_SECRET` (`npx wrangler secret put AI_SHARED_SECRET --env production`),
  `ALLOW_INSECURE_AUTH="false"`, `IMAGE_URI_ALLOWLIST=""` mặc định; PHP nối worker dùng
  `AI_ENDPOINT`/`CHAT_ENDPOINT` + `AI_BEARER` trùng `AI_SHARED_SECRET`. Chi tiết:
  `docs/OPERATIONS.md`.
- Tests: `cd workers/ai-worker && npm test` (node --test, 31 tests); PHP
  `docker exec agriscan-api php /var/www/html/tests/run.php` (exit 2 nếu skip DB trừ
  `ALLOW_SKIP_DB=1`). `npm run verify` hiện 20 checks offline (gồm worker tests, 31/31 pass).

## Background jobs (cảnh báo dịch bệnh)

```bash
# Xem trạng thái job gần nhất
curl -s http://localhost:887/health | python3 -m json.tool

# Chạy tay job thời tiết (34 tỉnh, ~40s) — cần JOB_SECRET trong .env
curl -s -X POST http://localhost:887/jobs/run \
  -H "Content-Type: application/json" \
  -H "X-Job-Token: $JOB_SECRET" \
  -d '{"job":"weather-risk"}'

# Hoặc chạy trong container
docker exec agriscan-api php /var/www/html/jobs/run.php weather-risk

# Test offline (không gọi mạng): dùng fixture + giới hạn tỉnh
docker exec -e WEATHER_FIXTURE=/var/www/html/tests/fixtures/open_meteo_blight.json \
  -e WEATHER_PROVINCES="Hà Nội" \
  agriscan-api php /var/www/html/jobs/run.php weather-risk

# Chạy test PHP
docker exec agriscan-api php /var/www/html/tests/run.php
```

Env liên quan (`/.env`):

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `WEATHER_ENABLED` | `1` | `0` = tắt hoàn toàn cảnh báo thời tiết |
| `RISK_THRESHOLD` | `40` | Điểm rủi ro tối thiểu để tạo cảnh báo (0–100) |
| `OPEN_METEO_BASE` | `https://api.open-meteo.com/v1/forecast` | Endpoint dự báo |
| `WEATHER_PROVINCES` | *(rỗng = 34 tỉnh)* | Giới hạn tỉnh khi test/ops |
| `JOB_SECRET` | random | Token cho `POST /jobs/run`; rỗng = tắt route |
| `OFFICIAL_ENABLED` | `0` | Bật job nhập tin chính thức (GĐ3) |
| `AUTO_APPROVE_OFFICIAL` | `false` | `true` = tự đăng tin đủ tỉnh + bệnh + mức độ (không đăng tin "hết dịch") |
| `ADMIN_TOKEN` | random | Token cho `/admin/ingest*`, `/admin/reports*`; rỗng = tắt route |
| `REQUIRE_AUTH` | `false` | `true` = bắt buộc Bearer token cho mọi route dữ liệu (GĐ4) |
| `REQUIRE_LOGIN` | `false` | `true` = app chặn ở màn Login ngay khi mở; `false` = mở Trang chủ, đăng nhập tự nguyện trong Cài đặt |
| `COMMUNITY_MIN_USERS` | `3` | Số người khác nhau tối thiểu để gom thành cảnh báo cộng đồng |

Scheduler (`agriscan-scheduler`) gọi `php jobs/run.php loop` mỗi 30 phút; job nào đã đến giờ
(theo bảng `job_runs`) thì chạy. Không cần cron hệ điều hành.

## Tin chính thức (GĐ3) — duyệt tay

`ppd.gov.vn` **không còn** mục cảnh báo cập nhật (bài mới nhất 2017, không RSS/sitemap).
Vì vậy job `official-feed` chỉ *đề xuất* tin vào bảng `official_ingest` (status `pending`),
mặc định không tự đăng. Chi tiết khảo sát: `tasks/notes-ppd.md`.

```bash
ADMIN=$(grep '^ADMIN_TOKEN=' .env | cut -d= -f2)

# 1. Chạy job (chỉ khi OFFICIAL_ENABLED=1)
docker exec -e OFFICIAL_ENABLED=1 agriscan-api php /var/www/html/jobs/run.php official-feed

# 2. Xem tin chờ duyệt
curl -s "http://localhost:887/admin/ingest?status=pending" -H "X-Admin-Token: $ADMIN"

# 3. Duyệt / từ chối
curl -s -X POST "http://localhost:887/admin/ingest/12/approve" -H "X-Admin-Token: $ADMIN"
curl -s -X POST "http://localhost:887/admin/ingest/12/reject"  -H "X-Admin-Token: $ADMIN"

# 4. Nhập tay (khi đọc công văn giấy / site tỉnh)
curl -s -X POST http://localhost:887/admin/ingest \
  -H "Content-Type: application/json" -H "X-Admin-Token: $ADMIN" \
  -d '{"title":"Nghệ An: công bố dịch đạo ôn","disease_label":"Bệnh đạo ôn",
       "province":"Nghệ An","crop":"rice","severity":"danger",
       "summary":"...","auto_publish":false}'

# 5. Nhập theo URL bài báo (tự bóc tỉnh/bệnh, vẫn chờ duyệt)
curl -s -X POST http://localhost:887/admin/ingest/fetch \
  -H "Content-Type: application/json" -H "X-Admin-Token: $ADMIN" \
  -d '{"url":"https://ppd.gov.vn/..."}'
```

Cảnh báo `source='official'` hết hạn sau 30 ngày kể từ `published_at`. Khi duyệt một tin,
hệ thống tự tắt cảnh báo `weather` trùng bệnh + khu vực để không hiện hai thẻ giống nhau.


## Báo cáo cộng đồng + thông báo (GĐ4)

Người dùng gửi báo cáo dịch (ẩn danh, tối đa 3/ngày). Job `aggregate-reports` chạy mỗi giờ:
≥3 người cùng tỉnh báo cùng bệnh trong 7 ngày → 1 cảnh báo `source='community'`
(≥5 người → `danger`), hiệu lực 7 ngày, kèm thông báo trong app cho người cùng tỉnh
đang theo dõi cây đó.

```bash
# Chạy job gom cụm
docker exec agriscan-api php /var/www/html/jobs/run.php aggregate-reports

# Test tích hợp (transaction + rollback, không để lại dữ liệu)
docker exec agriscan-api php /var/www/html/tests/integration_g4.php

# API (cần Bearer token)
curl -s http://localhost:887/reports -H "Authorization: Bearer $TOKEN"
curl -s -X POST http://localhost:887/reports -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"disease_label":"Bệnh đạo ôn","crop":"rice","province":"Nghệ An","ward":"Diễn Châu"}'
curl -s -X POST http://localhost:887/reports/rep_xxx/confirm -H "Authorization: Bearer $TOKEN"
curl -s -X DELETE http://localhost:887/reports/rep_xxx -H "Authorization: Bearer $TOKEN"

# Thông báo
curl -s http://localhost:887/notifications -H "Authorization: Bearer $TOKEN"
curl -s http://localhost:887/notifications/unread-count -H "Authorization: Bearer $TOKEN"
curl -s -X POST http://localhost:887/notifications/read -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{}'

# Admin duyệt báo cáo
curl -s "http://localhost:887/admin/reports?status=pending" -H "X-Admin-Token: $ADMIN"
curl -s -X POST http://localhost:887/admin/reports/rep_xxx/verify -H "X-Admin-Token: $ADMIN"
curl -s -X POST http://localhost:887/admin/reports/rep_xxx/reject -H "X-Admin-Token: $ADMIN"
```

**Quyền riêng tư:** API công khai không trả `user_id`/email/tên — chỉ trả `mine` (báo cáo
của chính mình). Người dùng xoá được báo cáo của mình (`DELETE /reports/{id}`, người khác
nhận 403). Admin thấy email để chống spam, không hiển thị cho người dùng cuối.

**Đăng nhập:** mặc định app mở thẳng Trang chủ và cho dùng như khách; người dùng đăng nhập
Google trong **Cài đặt** khi muốn đồng bộ nhật ký / gửi báo dịch. Đặt `REQUIRE_LOGIN=true`
để chặn ở màn Login ngay khi mở, và `REQUIRE_AUTH=true` để backend đòi Bearer token.
Backend đọc env lúc chạy (`docker compose up -d api` sau khi đổi `.env`); biến của app
(`API_URL`, `REQUIRE_LOGIN`, `GOOGLE_*`…) được `react-native-config` nhúng lúc build nên
phải rebuild debug/release APK (hoặc build lại qua Gradle) khi thay đổi.

**Google OAuth trên emulator/máy thật:** `GOOGLE_REDIRECT_URI` để trống trong `.env.example`
và docker-compose (`${GOOGLE_REDIRECT_URI:-}`) — API tự suy ra
`http(s)://<Host>/auth/google/callback` từ request (xem `api/controllers/AuthController.php`).
App dev mở flow qua `http://localhost:1887/auth/google/start` nên callback thực tế là
`http://localhost:1887/auth/google/callback`; URI này phải được đăng ký trong Google Console.
Cần `adb reverse tcp:1887 tcp:1887` (và `tcp:8081` cho Metro); cổng 887 không reverse được
vì dưới 1024. Production đặt `GOOGLE_REDIRECT_URI=https://<domain>/auth/google/callback` hoặc
để trống nếu Host/`X-Forwarded-Proto` từ nginx đã đúng. KHÔNG dùng custom scheme
`com.agriscan.ai://auth` cho OAuth client "Web application". Nếu Google báo
`Error 400: redirect_uri_mismatch`, kiểm tra lại URI đã đăng ký và `adb reverse`.

## App quản trị (frontend_admin) — **React Native CLI (APK Android riêng)**

Bảng điều khiển nội bộ riêng, **React Native CLI 0.86** (dùng chung DB + API với app người dùng).
Tên hiển thị: **DetectPlanet Admin**, package: `com.agriscan.admin`.
Không có màn đăng nhập: mọi request gửi `X-Admin-Token` từ `EncryptedStorage` (cấu hình qua màn Cài đặt).

```bash
cd frontend_admin
npm install                # lưu ý: hiện chưa có package-lock.json trong repo
npm run start              # Metro cổng 8082 (hoặc để npm run android tự chạy)
npm run android            # Cài debug APK + Metro cổng 8082
npm run android:reverse    # adb reverse tcp:8082 tcp:8082
npm run android:release    # Build APK release (android/app/build/outputs/apk/release/app-release.apk)
npm run bundle:check       # Validate JS bundle
npm run validate           # Module + export validation (script scripts/validate.js)
```

Màn hình: Dashboard, Nhật ký quét, Người dùng, Cẩm nang, Cảnh báo, Báo cáo cộng đồng,
Tin chính thức, Thông báo, Báo cáo AI, Lịch sử thao tác, Hệ thống, Cài đặt.

Backend admin (đều cần `X-Admin-Token`, xem `api/middleware/admin.php`):

- `admin/overview|system|audit` — KPI 7/30/90 ngày, health, audit log.
- `admin/users*` — sửa, **khoá có lý do**, mở khoá, xoá mềm, khôi phục.
- `admin/guides*`, `admin/alerts*`, `admin/scans*` — CRUD + reorder + xoá mềm/khôi phục.
- `admin/notifications*` — preview số người nhận, broadcast, thống kê đọc, xoá.
- `admin/ai/summary|reports*` — tổng hợp bằng Cloudflare Workers AI, lưu kèm `metrics` gốc.
- Route cũ dùng chung: `admin/ingest*` (duyệt tin chính thức), `admin/reports*` (duyệt báo cáo).

Job `weekly-ai-report` chạy **thứ Hai** qua scheduler (registry `weekday => 1`), tạo báo cáo
tuần và lưu vào `admin_reports`. Chạy tay:

```bash
docker exec agriscan-api php /var/www/html/jobs/run.php weekly-ai-report
```

Lưu ý vận hành:

- Token lưu trong `EncryptedStorage` thiết bị; APK release nhúng token build-time từ `frontend_admin/.env` (đọc qua `react-native-config`).
- Xoá người dùng là xoá mềm (`deleted_at`, `status='deleted'`), khôi phục được; tài khoản
  bị khoá/xoá nhận 403 khi gọi API. (Không có hard delete người dùng qua API admin.)
- Release signing: dùng `frontend_admin/android/keystore.properties` (mẫu trong
  `keystore.properties.example`) hoặc env `RELEASE_*`; thiếu cấu hình sẽ fallback debug kèm cảnh báo.
- Manifest admin cũng ghi cứng `android:usesCleartextTraffic="true"` (giống app người dùng).
- Sửa PHP phải `docker compose up -d --build api scheduler` (image không bind mount).
- Emulator: API base mặc định `http://10.0.2.2:887`; máy thật đổi trong Cài đặt → IP LAN máy chủ.
- Chỉ cài song song app người dùng (`com.agriscan.ai`) — không xung đột.

## Animation (chuyển trang + phần tử)

Toàn bộ dùng `Animated` có sẵn của React Native — **không** thêm Reanimated /
Gesture Handler, nên không phải build lại APK.

| File | Vai trò |
|---|---|
| `frontend/utils/motion.js` | token thời lượng/easing/lò xo, `staggerDelay()`, `useReduceMotion()`, `useCountUp()` |
| `frontend/components/motion/FadeInView.js` | khối xuất hiện (opacity + translate + scale), có `delay` để so le |
| `frontend/components/motion/ScreenTransition.js` | bọc `ActiveScreen` trong `App.js`, trượt theo hướng `forward` / `back` / `tab` |
| `frontend/components/Card.js`, `Button.js` | nhún nhẹ (spring scale) khi chạm |
| `frontend/components/layout/BottomNav.js` | icon tab active pop + chấm xanh fade/scale |

Quy ước khi thêm mới:

- Chỉ animate `opacity` + `transform` để dùng native driver (`nativeDriver` trong
  `utils/motion.js` tự tắt trên web).
- Danh sách dùng `delay={staggerDelay(index)}` để so le, tối đa ~8 item.
- Tôn trọng "giảm chuyển động": hook `useReduceMotion()` trả `true` thì hiện ngay,
  không animate.
- Hướng chuyển trang do `getTransitionDirection(from, to)` trong `App.js` quyết định;
  thêm màn mới thì bổ sung vào `SCREEN_TAB_INDEX` nếu nó thuộc một tab.

## Lỗi thường gặp khi chạy dev

**1. Metro báo `An unknown error occurred while installing React Native DevTools` +
`The SUID sandbox helper binary ... chrome-sandbox is owned by root and has mode 4755`.**
Electron của DevTools cần `chrome-sandbox` thuộc root. Sửa một lần:

```bash
sudo chown root:root ~/.cache/dotslash/64/*/React\ Native\ DevTools-linux-x64/chrome-sandbox
sudo chmod 4755 ~/.cache/dotslash/64/*/React\ Native\ DevTools-linux-x64/chrome-sandbox
```

Không có sudo thì chạy tạm: `ELECTRON_DISABLE_SANDBOX=1 npm start`
(lỗi này **không** ảnh hưởng bundler — chỉ `j`/DevTools không mở được).

**2. Trình duyệt trong emulator báo `localhost refused to connect` / `ERR_CONNECTION_REFUSED`
ở `http://localhost:1887/auth/google/start`.**
`adb reverse` bị mất mỗi lần khởi động lại emulator/adb. Chạy lại:

```bash
npm run android:reverse        # 8081 (Metro) + 1887 (Google OAuth relay)
```

**3. APK release mở lên nhưng mọi dữ liệu trống (`Chưa có dữ liệu`), không có request nào
tới API.** Nguyên nhân trước đây: plugin Gradle của RN 0.86 ép
`manifestPlaceholders["usesCleartextTraffic"]="false"` cho **mọi** build release, nên
placeholder `${usesCleartextTraffic}` trong `AndroidManifest.xml` làm release chặn toàn bộ
HTTP tới `10.0.2.2:887`. Hiện **cả hai** manifest (`android/` và `frontend_admin/android/`)
đã ghi cứng `android:usesCleartextTraffic="true"` và không còn dùng placeholder — **đừng**
đổi lại thành `${usesCleartextTraffic}`. Khi backend có domain HTTPS thì thay bằng
`network_security_config` (chỉ cho phép cleartext với host dev nếu muốn siết bảo mật).

**4. `npm run android:release` chỉ build APK, KHÔNG cài.** Dùng:

```bash
npm run android:install        # build + adb install -r
```

**5. Thay đổi DB trong `.env` không có tác dụng / API lỗi kết nối.** `docker-compose.yml`
dùng chung `DB_NAME`/`DB_USER`/`DB_PASS` cho cả container `postgres` và `api`; sau khi sửa
`.env` phải `docker compose up -d` (và `docker compose down -v` nếu muốn init lại schema trên
volume cũ — lệnh này xoá dữ liệu).

