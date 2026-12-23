# Báo cáo fix FE + kiểm thử toàn bộ mutation app admin (DetectPlanet)

Ngày: 2026-12-24  
Môi trường: AVD `emulator-5554` (`vrtest`), DetectPlanet backend `http://localhost:887`,
app admin release `com.agriscan.admin` kết nối `http://10.0.2.2:887`, admin token trong
EncryptedStorage = `test-admin-token-123` (giá trị build-time).

## 1. Lỗi tìm thấy & đã sửa

| # | Lỗi | Nguyên nhân | Fix |
|---|---|---|---|
| 1 | Form/modal cao bị che/cắt ở đáy, không bấm được nút `Lưu mục`/`Lưu` khi có nhiều trường (screenshot admin + form mục cẩm nang) | `ModalSheet.SrollView` không bị giới hạn chiều cao trong sheet nên nội dung tràn ra ngoài, footer/fields bị cắt, không cuộn tới nút được | `frontend_admin/src/components/UI.js`: thêm `sheetScroll: { flexShrink: 1 }`, `sheet.overflow: 'hidden'`; kiểm tra lại bằng form mục dài (scroll tới nút, lưu thành công) |
| 2 | Mở lại form sau khi Huỷ vẫn dính dữ liệu cũ | State modal không reset khi đóng/huỷ | `GuidesScreen.js`, `NotificationsScreen.js`, `OfficialScreen.js` (Nhập tay + Nhập URL): reset form khi `visible === false`; đã test lại trên bản build mới |
| 3 | Lưu báo cáo AI xong modal vẫn mở, phải tự đóng | `AiReportsScreen.save()` không đóng `GenerateModal` | `AiReportsScreen.js`: `setGenerateOpen(false)` sau khi lưu thành công; test lại: bấm `Lưu báo cáo` → modal đóng, list cập nhật `1 báo cáo đã lưu` |
| 4 | Preview số người nhận thông báo trả sai (VD: báo 1 người dù có 2 user active; chọn user id 2 lại báo 2 người) | `AdminNotificationsController::preview()` dùng `$stmt->fetchColumn()` trên query `SELECT u.id` (trả về id user đầu tiên, không phải COUNT) | `api/controllers/AdminNotificationsController.php`: đếm `count($stmt->fetchAll(PDO::FETCH_COLUMN))`; test API/UI: `all` → 2 người, `user 1` → 1, `user 2` → 1; broadcast thực tế gửi đúng 2 người |
| 5 | Nội dung AI gọi sai thương hiệu “AgriScan AI” (báo cáo AI sinh ra ghi “hệ thống AgriScan AI…”) | Prompt hệ thống trong `api/services/admin_report.php` và `api/services/ai.php` còn chuỗi cũ; một số UA/seed/banner cũng còn | Đổi prompt sang `DetectPlanet`; đổi User-Agent sang `DetectPlanet/1.0`; sửa tiêu đề seed `art-009` và banner `up.sh`. Test chat: trả lời “Tôi là trợ lý khuyến nông của DetectPlanet.”; `/admin/ai/summary` HTTP 200 (6.6s), output không còn `AgriScan` |

Ghi chú thêm: lỗi hiển thị ảnh/scan cũ trong screenshot admin đã được xử lý từ trước
(API `:887`, dữ liệu guest, `userScope`), lần này kiểm tra lại modal scan hiển thị ảnh,
detections, pipeline, xoá mềm/khôi phục bình thường.

## 2. Ma trận kiểm thử mutation trên UI AVD

Tất cả thao tác đều bấm trực tiếp trên AVD, sau mỗi thao tác đối chiếu PostgreSQL
(`docker exec agriscan-postgres psql -U postgres -d agriscan`) và/hoặc API.

| Màn hình | Thao tác đã bấm | Kết quả đối chiếu |
|---|---|---|
| Người dùng | Sửa tên `UI Test User` → `UI Test Edited` | `users.name` cập nhật, toast thành công |
| Người dùng | Khoá kèm lý do `test suspend reason` | `status='suspended'`, `suspended_reason` đúng |
| Người dùng | Mở khoá | `status='active'`, `suspended_reason` rỗng |
| Người dùng | Xoá mềm + xác nhận `XOÁ` | `status='deleted'`, `deleted_at` có giá trị |
| Người dùng | Khôi phục | `status='active'`, `deleted_at=NULL` |
| Cẩm nang | Tạo `UI Test Guide`, sửa tiêu đề/phụ đề | `guides` INSERT/UPDATE đúng |
| Cẩm nang | Tắt/xuất bản công tắc `Đang xuất bản` + lưu | `is_published` 1 → 0 |
| Cẩm nang | Thêm 2 mục `Alpha`, `Beta`; sửa `Alpha` → `Alpha_Edited` | `guide_sections` tạo id 26/27, UPDATE title đúng |
| Cẩm nang | Đưa `Beta` lên rồi xuống | `sort_order` đổi 1/2 → 2/1 → 1/2, UI đổi thứ tự đúng |
| Cẩm nang | Xoá mục, xoá cẩm nang + xác nhận | bảng `guides`/`guide_sections` xoá sạch |
| Cảnh báo | Tạo thủ công `UI Test Alert` (Lúa, Toàn quốc, risk 50) | `crop_disease_alerts` INSERT, `is_active=1` |
| Cảnh báo | Sửa tên hiển thị → `UI Test Alert Edited` | `disease_label` cập nhật |
| Cảnh báo | Toggle công tắc tắt cảnh báo | `is_active=0`; lọc “Đã tắt” hiển thị đúng |
| Cảnh báo | Xoá cảnh báo trong tab “Đã tắt” | row bị xoá, còn đúng 2 cảnh báo weather gốc (Huế, Quảng Trị) |
| Thông báo | `Kiểm tra người nhận` (preview) | trước fix báo 1; sau fix báo **2 người** (2 user active) |
| Thông báo | Gửi broadcast title/body, xác nhận `GỬI` | `notification_broadcasts.recipients=2`, 2 row `notifications` cho user 1 & 2 |
| Thông báo | Mở chi tiết, đóng, xoá lần gửi | detail hiển thị đã gửi 2/đã đọc 0/2 người nhận; xoá sạch broadcast + notifications con |
| Báo cáo cộng đồng | Seed 2 báo cáo pending → bấm `Xác minh` (xác nhận) | `disease_reports.status='verified'` |
| Báo cáo cộng đồng | Bấm `Từ chối` (xác nhận) trên báo cáo pending còn lại | `status='rejected'`, tab chờ duyệt trống |
| Tin chính thức | `Nhập tay` → lưu `UI_Test_Official_Approve` (bệnh `Rice_blast_UI`) | `official_ingest` pending; bấm `Duyệt` → approved + tạo `crop_disease_alerts` source `official` |
| Tin chính thức | `Nhập tay` bản reject (chọn tỉnh `An Giang` qua Select) | Select hoạt động; bấm `Từ chối` → `status='rejected'` |
| Tin chính thức | `Nhập từ đường dẫn` URL bài thật `khuyennongvn.gov.vn/...quang-tri...` | HTTP fetch OK, tạo 3 tin pending (Bệnh đạo ôn, Bệnh bạc lá, Rầy nâu), hiển thị list chờ duyệt |
| Báo cáo AI | `Tổng hợp AI` (7 ngày) → gọi Cloudflare thật → hiện summary/highlights/actions/metrics | kết quả AI hiển thị đúng; lưu báo cáo → row `admin_reports`, modal tự đóng sau fix; mở detail + delete OK |
| Hệ thống | Bấm `Chạy` job `aggregate-reports` | toast thành công, `job_runs.last_status='ok'`, message `cụm=0, alert=0...`, audit `admin.job.run` |
| Nhật ký quét | Mở scan `scan_9e95c171` → `Xoá mềm` → xác nhận | `scans.deleted_at` set; nút đổi thành `Khôi phục lượt quét` |
| Nhật ký quét | `Khôi phục lượt quét` | `deleted_at=NULL`, row trở lại list bình thường |
| Cài đặt | Bấm `Kiểm tra` | hiển thị `Cơ sở dữ liệu: đã kết nối`, `AI Cloudflare: sẵn sàng`, `4 tác vụ nền` |
| Cài đặt | Sửa token thành `bad` + `Lưu cấu hình` | trạng thái lưu ghi `3 ký tự` |
| Cài đặt | `Dùng giá trị mặc định đã nhúng` + `Lưu cấu hình` + `Kiểm tra` | khôi phục token 20 ký tự, kiểm tra kết nối thành công |

## 3. Kiểm tra tĩnh & build

- `npm run verify`: **20 passed, 0 failed**.
- `cd frontend_admin && npm run validate`: **78/78 checks passed**.
- `cd frontend_admin && npm run bundle:check`: bundle tạo thành công.
- `docker exec agriscan-api php /var/www/html/tests/run.php`: **137 passed, 0 failed, 0 skipped**.
- Build release admin APK (`./gradlew assembleRelease`): **BUILD SUCCESSFUL**; cài lại AVD
  `adb install -r ...` thành công, app mở và hiển thị dashboard sạch.
- Sau khi rebuild API: `/health` OK, chat trả lời đúng thương hiệu DetectPlanet,
  admin `/admin/ai/summary` HTTP 200 không còn chuỗi AgriScan.

## 4. Dọn dữ liệu test & trạng thái cuối

Đã xoá toàn bộ dữ liệu tạo trong lúc test; đối chiếu DB cuối:

| Bảng | Số dòng cuối |
|---|---:|
| users | 1 (chỉ `dev@agriscan.ai`) |
| scans | 221 (0 bản ghi đang xoá mềm) |
| guides | 8 |
| guide_sections | 24 |
| crop_disease_alerts | 2 (weather Huế + Quảng Trị, active) |
| disease_reports | 0 |
| official_ingest | 0 |
| notification_broadcasts | 0 |
| notifications | 0 |
| admin_reports | 0 |
| audit_log | 0 (đã lưu bản extract test tại `/tmp/opencode/admin_test_audit.log` trước khi dọn) |

Ghi chú sự cố trong lúc automation: một lần bấm nhầm nút xoá đã xoá cảnh báo weather
`Bệnh đạo ôn` tỉnh Quảng Trị (do mục vừa tắt bị ẩn khỏi filter “Đang hiệu lực”); đã
khôi phục nguyên bản từ `audit_log.old_values` (`alt_w_51d7f63c1e81d3e92d212ec8`) và
kiểm tra lại DB chỉ còn đúng 2 cảnh báo weather gốc. App admin sau cùng được đưa về màn
`Tổng quan` với dữ liệu sạch: 1 người dùng, 129 lượt quét 7 ngày, 2 cảnh báo, 0 chờ duyệt.
