# Kế hoạch fix FE + kiểm thử toàn bộ mutation app admin (DetectPlanet)

Trạng thái: **Đã hoàn thành** — xem báo cáo chi tiết tại
[`tasks/admin-fe-mutation-test-report.md`](./admin-fe-mutation-test-report.md).

## Mục tiêu
- [x] Rà soát và sửa lỗi UI/UX phía app người dùng + app admin (không chỉ đọc API).
- [x] Kiểm thử thật trên AVD toàn bộ chức năng ghi của app admin (mutation), không chỉ GET/PHP tests:
  - [x] Người dùng: sửa tên, khoá, mở khoá, xoá mềm, khôi phục.
  - [x] Nhật ký quét: xoá mềm, khôi phục.
  - [x] Cẩm nang: tạo, sửa, xuất bản/ẩn, thêm/sửa/xoá/sắp xếp mục, xoá cẩm nang.
  - [x] Cảnh báo: tạo, sửa, bật/tắt, xoá.
  - [x] Thông báo: preview, gửi broadcast, xem chi tiết, xoá lần gửi.
  - [x] Báo cáo cộng đồng: xác minh, từ chối.
  - [x] Tin chính thức: nhập tay, nhập URL, duyệt, từ chối.
  - [x] Báo cáo AI: tạo tổng hợp, lưu, xem chi tiết, xoá.
  - [x] Hệ thống: chạy job nền.
  - [x] Cài đặt: kiểm tra kết nối/lưu cấu hình.
- [x] Ghi nhận mọi lỗi FE phát hiện qua UI AVD → sửa code → build/cài lại → test lại → báo cáo.

## Kiểm tra trước khi test
- [x] Xác nhận API + DB + AVD đang chạy (`docker compose ps`, `/health`, `adb devices`).
- [x] Xác nhận app user + app admin trỏ `:887` và có token admin đúng.
- [x] Chuẩn bị dữ liệu test tạm (user test, report cộng đồng chờ duyệt) — đã dọn sau khi test.

## Việc cần rà FE
- [x] Sửa modal/hiển thị lỗi admin (form/modal cao bị cắt đáy, không bấm được nút — đã fix scroll + reset form).
- [x] Kiểm tra text overflow / long error / empty state trên các screen admin.
- [x] Đảm bảo mutation có toast + refresh list đúng sau khi thành công.
- [x] Chạy `frontend_admin npm run validate`, `bundle:check`, `npm run verify` toàn repo.

## Ghi chú
- Mọi thao tác test đã dọn dữ liệu tạm hoặc khôi phục trạng thái ban đầu.
- Báo cáo cuối: [`tasks/admin-fe-mutation-test-report.md`](./admin-fe-mutation-test-report.md).
