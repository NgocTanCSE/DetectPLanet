# DetectPlanet — React Native CLI (Android)

> Ứng dụng chẩn đoán bệnh cây trồng cho nông dân, viết bằng React Native CLI (phiên bản 0.86.3), React 19. Đã chuyển hoàn toàn khỏi Expo SDK.

## Chạy nhanh toàn bộ dự án (local / AVD)

Runtime AI dùng **Cloudflare Workers AI REST** (không load model local). Cần có file
`.env` ở root (copy từ `.env.example`) với `CLOUDFLARE_ACCOUNT_ID`,
`CLOUDFLARE_API_TOKEN`, `ADMIN_TOKEN`; Google OAuth là tuỳ chọn (để trống = dùng guest).

```bash
# 1) Backend + PostgreSQL + Scheduler + AI Cloudflare (1 lệnh)
./up.sh                    # hoặc: npm run up / docker compose up -d --build
curl -s http://localhost:887/health

# 2) App người dùng (Metro 8081 — dev)
npm install                # lần đầu
npm start                  # hoặc: npm run android (tự start Metro + cài debug APK)
# Bản release APK standalone (không cần Metro): npm run android:install

# 3) App quản trị — frontend_admin (Metro riêng 8082)
cd frontend_admin
npm install                # lần đầu
npm start                  # Metro 8082
# Bản release APK standalone: npm run android:release
```

- **Nhanh nhất nếu 2 app release APK đã cài** (như trên AVD hiện tại): chỉ cần
  `./up.sh` rồi mở **DetectPlanet** và **DetectPlanet Admin** — không cần Metro.
- **Google OAuth dev trên emulator:** `npm run android:reverse` (user app: 8081 + 1887)
  và `cd frontend_admin && npm run android:reverse` (admin: 8082).
- **Public HTTPS (production):**
  `docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build -d`
  (cần domain/SSL cert, đổi `DB_PASS` mạnh trong `.env`, rebuild APK với `API_URL=https://...`).

## Quick Start

```bash
# 1. Cài đặt dependencies
npm install

# 2. Khởi động Metro dev server
npm start

# 3. Chạy trên Android (emulator/thiết bị phải đang bật)
npm run android

# 4. Kiểm tra AppRegistry name khớp native
npm run check:name

# 5. Kiểm tra tĩnh (offline: JSON, bash -n, node --check, admin validate, XML,
#    API contracts, env vars, secret scan, db seed validation, worker tests)
npm run verify
```

> Web bundle/E2E/Playwright đã được bỏ cùng Expo migration (không còn script/dependency/web app).
> Module validation chỉ còn ở app admin: `cd frontend_admin && npm run validate`.

## Build Android

```bash
# Local production APK
npm run android:release   # ./gradlew assembleRelease -> app-release.apk
npm run android:install   # build + adb install -r (bản release)

# Debug APK (dùng debug.keystore như bình thường)
npm run android
```

Release signing: copy `android/keystore.properties.example` → `android/keystore.properties`
(gitignored, không commit keystore/password) hoặc đặt env
`RELEASE_STORE_FILE`, `RELEASE_STORE_PASSWORD`, `RELEASE_KEY_ALIAS`, `RELEASE_KEY_PASSWORD`.
Nếu thiếu cấu hình release, Gradle fallback `debug.keystore` kèm cảnh báo — chỉ dùng nội bộ,
không phát hành Play Store. App admin tương tự với `frontend_admin/android/keystore.properties.example`.

## Cấu trúc dự án

| Đường dẫn | Mô tả |
|-----------|-------|
| `index.js` | Entry native — đăng ký `App` với `AppRegistry` |
| `frontend/` | Toàn bộ JS app người dùng (App.js, screens/, components/, services/, utils/, hooks/) |
| `frontend/components/` | Thư viện component tái dùng: `Button`, `Card`, `Input`, `Avatar`, `Badge`, `Pill`, `SectionHeader`, `EmptyState`, `ProgressStep` |
| `frontend/App.js` | Navigation shell — định hướng màn hình, xử lý nútBack Android |
| `frontend/screens/` | 12 màn hình (Home, Camera, Scan, Result, History, Guides, Alert, Chat, Settings, Login, Notifications, Report) |
| `frontend/services/api.js` | Wrapper gọi API (fetch, timeout, retry, normalize URL ảnh) |
| `frontend/services/auth.js` | Xác thực Google OAuth + encrypted storage |
| `frontend/services/storage.js` | Lưu/bỏ báo cáo lịch sử |
| `frontend/utils/theme.js` | Design system: màu, typography, spacing, radius, z-index |
| `frontend/utils/dto.js` | Kiểu dữ liệu (JSDoc typedef) + giá trị rỗng |
| `frontend/icons.js` | Hệ thống biểu tượng SVG (react-native-svg) |
| `frontend/hooks/useFonts.js` | Hook load font (đóng gói sẵn trong assets) |
| `android/` | Dự án Android native (RN CLI 0.86.3) |
| `android/app/src/main/assets/fonts/` | Font TTF đi kèm APK |
| `android/keystore.properties.example` | Mẫu cấu hình release signing (copy sang `keystore.properties`) |
| `metro.config.js` | Cấu hình Metro cho React Native |
| `scripts/check-app-registry-name.js` | Kiểm tra `app.json name` khớp `MainActivity.getMainComponentName()` |
| `jsconfig.json` | JavaScript config |
| `babel.config.js` | Cấu hình Babel |
| `.env` | Biến môi trường (API_URL, REQUIRE_LOGIN, GOOGLE_CLIENT_ID, …) |

## Màn hình (screens)

| Màn hình | File | Chức năng |
|----------|------|-----------|
| Đăng nhập | `frontend/screens/LoginScreen.js` | Đăng nhập bằng Google |
| Trang chủ | `frontend/screens/HomeScreen.js` | Chào hỏi, hero CTA, báo cáo đã lưu, thống kê, bài viết |
| Chụp ảnh | `frontend/screens/CameraScreen.js` | Chụp qua máy ảnh hệ thống, chọn từ thư viện, flash, lưới |
| Phân tích | `frontend/screens/ScanScreen.js` | Thanh tiến trình thật, quy trình xử lý mẫu, nút tiếp tục |
| Kết quả | `frontend/screens/ResultScreen.js` | Báo cáo chẩn đoán, phác đồ can thiệp, tư vấn, lưu/chia sẻ |
| Lịch sử | `frontend/screens/HistoryScreen.js` | Danh sách mẫu đã quét, lọc, tìm kiếm, thống kê 7 ngày |
| Cẩm nang | `frontend/screens/GuidesScreen.js` | Danh sách bài hướng dẫn dạng accordion |
| Cài đặt | `frontend/screens/SettingsScreen.js` | Tài khoản, thông tin ứng dụng, giới thiệu |
| Trò chuyện AI | `frontend/screens/ChatScreen.js` | Gửi tin nhắn hỏi về bệnh cây |
| Cảnh báo | `frontend/screens/AlertScreen.js` | Cảnh báo dịch bệnh theo tỉnh/cây trồng |
| Báo cáo dịch | `frontend/screens/ReportScreen.js` | Gửi báo cáo cộng đồng ẩn danh |
| Thông báo | `frontend/screens/NotificationsScreen.js` | Thông báo trong app |

## Biến môi trường (.env)

Xem `.env.example` để có toàn bộ biến (không đặt comment inline sau giá trị). Các biến chính:

```bash
API_URL=http://10.0.2.2:887
# true = app chặn ở màn Login ngay khi mở
REQUIRE_LOGIN=false
# backend: true = mọi route dữ liệu đòi Bearer token (bật ở production nếu muốn)
REQUIRE_AUTH=false
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
# Để trống = API tự suy ra http(s)://<host>/auth/google/callback
GOOGLE_REDIRECT_URI=
CLOUDFLARE_ACCOUNT_ID=...
CLOUDFLARE_API_TOKEN=...
```

Luồng OAuth dev: app mở `http://localhost:1887/auth/google/start` (cần
`adb reverse tcp:1887 tcp:1887`); backend suy ra callback `http://localhost:1887/auth/google/callback`
từ `Host` header — URI này phải có trong Authorized redirect URIs của Google Console.
Không dùng custom scheme `com.agriscan.ai://auth` cho OAuth client loại "Web application".
Production đặt `GOOGLE_REDIRECT_URI=https://<domain>/auth/google/callback` (hoặc để trống nếu
Host/`X-Forwarded-Proto` đã đúng).

## Backend (Docker)

API viết bằng PHP 8.2 + PostgreSQL, chạy qua Docker:

```bash
# Khởi động toàn bộ stack dev (PostgreSQL + PHP API + Scheduler)
./up.sh              # hoặc: docker compose up --build -d
./up.sh serverless   # không DB (API + Scheduler)
./up.sh build        # chỉ build image

# Xem trạng thái container
docker compose ps

# Xem log
docker compose logs -f

# Dừng + xóa volume
docker compose down -v

# Truy cập PostgreSQL (host port 15432 → container 5432)
npm run db:psql
```

API lắng nghe trên cổng 887. AI inference được offload sang Cloudflare Workers AI (không cần container AI cục bộ).
Base compose **không có service web/nginx**; muốn HTTPS + nginx dùng overlay
`docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build -d`
(cần Docker Compose >= 2.24, set `DB_PASS` mạnh trong `.env`; chỉ nginx expose 80/443).
Đổi `DB_PASS`/`DB_NAME`/`DB_USER` trong `.env` được dùng chung cho cả container postgres và API.
Xem thêm `docs/OPERATIONS.md` cho backup/restore DB, kiểm tra tĩnh (`npm run verify`,
`node scripts/check-contracts.js`), schema version 3/migrations (`db/migrations/run.sh`),
deploy worker Cloudflare AI và checklist production. Tổng hợp thay đổi đợt sửa lỗi:
`docs/FIX_SUMMARY.md`. CI: `.github/workflows/ci.yml`
chạy static checks + `php -l` toàn bộ `api/**/*.php` + admin validate + API contract check.

## Cải tiến đã thực hiện (phiên bản gần nhất)

- Thêm thư viện component tái dùng tại `frontend/components/` (9 component)
- Tái cấu trúc tất cả 9 màn hình để dùng component chung, giảm mã trùng lặp
- Sửa biểu tượng actions trên header (trước đây bị mất hoàn toàn)
- Sửa BottomNav hiển thị đúng trên mọi màn hình (trừ camera toàn màn hình & kết quả)
- Thêm xử lý nútBack phần cứng Android
- Sửa nhãn hành động sai chức năng (ví dụ "Thông báo" → "Lịch sử", "Cài đặt")
- Gỡ phần thời tiết giả trên trang chủ
- Sửa nút flash và lưới camera làm việc thật
- Sửa thanh tiến trình phân tích (không còn giả tiến độ)
- Gỡ khóa nút "Phân tích ngay" do heuristic chất lượng ảnh
- Xóa file debug-*.js, file E2E cũ, ảnh chụp màn hình, design.md cũ, build artifact
- Kiểm tra AppRegistry name bằng `npm run check:name`; app admin có `cd frontend_admin && npm run validate`

## ML / model local (không tham gia runtime)

App/API hiện **chỉ dùng Cloudflare Workers AI**; thư mục `ml/` (script train, notebook,
metadata, báo cáo đánh giá) chỉ là tài liệu/thí nghiệm, không được API/FE import hay gọi.
Các file model local không nằm trong git để tránh phình repo; bản backup nằm ở GitHub
Release [`ml-convnext-tiny-v1`](https://github.com/NgocTanCSE/DetectPlanet/releases/tag/ml-convnext-tiny-v1)
(`model.onnx`, `model_fp32.onnx`, `best.pt`, dữ liệu train `benh_lua.zip`/`dsvn_dl.zip`,
2 APK release và DB backup).

```bash
# Tải lại model local về đúng thư mục (chỉ khi cần train/evaluate lại)
mkdir -p ml/outputs/export/convnext_tiny_ft ml/outputs/runs/convnext_tiny_ft
BASE=https://github.com/NgocTanCSE/DetectPLanet/releases/download/ml-convnext-tiny-v1
curl -L -o ml/outputs/export/convnext_tiny_ft/model.onnx      "$BASE/model.onnx"
curl -L -o ml/outputs/export/convnext_tiny_ft/model_fp32.onnx "$BASE/model_fp32.onnx"
curl -L -o ml/outputs/runs/convnext_tiny_ft/best.pt           "$BASE/best.pt"

# Dữ liệu train (tuỳ chọn)
mkdir -p ml/data/raw
curl -L -o ml/data/raw/benh_lua.zip "$BASE/benh_lua.zip"
curl -L -o ml/data/raw/dsvn_dl.zip  "$BASE/dsvn_dl.zip"
```

## Checklist trước khi xoá dự án khỏi thiết bị

- Source code, docs, migration, seed, ML script/meta/report và CI: đã đẩy lên GitHub
  `main`; clone lại bằng `git clone https://github.com/NgocTanCSE/DetectPLanet.git`.
- Model local + raw dataset + APK release + DB backup: tải từ Release
  `ml-convnext-tiny-v1` (link trên).
- **Không có trên GitHub vì bảo mật — phải tự lưu riêng**: `.env` ở root
  (Cloudflare keys, Google OAuth, `ADMIN_TOKEN`, mật khẩu DB) và `frontend_admin/.env`
  (API URL + admin token nhúng lúc build). Có thể lưu vào password manager/Drive riêng.
- Database runtime nằm trong Docker volume `postgres_data`; trước khi chạy
  `docker compose down -v` hãy backup bằng `./scripts/backup-db.sh` (bản dump đã đưa lên
  Release) hoặc restore bằng `./scripts/restore-db.sh backups/<file>.sql.gz`.
- `node_modules/`, `android/**/build/`, `.gradle/`, `.cxx/` là artifact build, tự sinh lại
  bằng `npm install` / Gradle nên không cần backup.

## Giấy phép (License)

Dự án phát hành theo **Apache License 2.0**. Xem toàn văn tại [`LICENSE`](LICENSE).

Mọi file mã nguồn (`.js`, `.php`, `.kt`, `.sql`, `.xml`, `.gradle`, shell script, cấu hình Docker/nginx)
đều mang header ngắn gọn:

```
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */
```

File bên thứ ba (`api/tests/fixtures/ppd/*.html`, `rn_edit_text_material.xml`, Gradle wrapper)
giữ nguyên bản quyền gốc của chúng.

```
Copyright 2026 Lê Ngọc Tân

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

