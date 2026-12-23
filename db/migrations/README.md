# Database migrations

Thư mục này chứa migration PostgreSQL cho các DB đã tồn tại. Toàn bộ migration
được viết **idempotent** (có thể chạy lại nhiều lần).

## Cách chạy

DB mới tinh (Docker lần đầu, volume rỗng): `docker-compose.yml` tự mount
`db/agriscan_schema_postgres.sql` → `/docker-entrypoint-initdb.d/init.sql` và
`db/seed_data.sql` → `/docker-entrypoint-initdb.d/seed_data.sql`, không cần chạy
migration.

DB đang chạy (volume đã có dữ liệu), từ thư mục gốc project:

```bash
# Cách khuyến nghị: tự đọc DB_NAME/DB_USER/DB_PASS từ .env (hoặc env) và chạy mọi *.sql
./db/migrations/run.sh

# Chạy 1 file cụ thể:
./db/migrations/run.sh db/migrations/001_consolidate_schema.sql
```

Script `run.sh` gọi `docker compose exec -T postgres psql -v ON_ERROR_STOP=1 ...`
và in hướng dẫn nếu thiếu `DB_PASS`. Hoặc chạy tay:

```bash
docker exec -i agriscan-postgres psql -U postgres -d agriscan \
  -v ON_ERROR_STOP=1 < db/migrations/001_consolidate_schema.sql
```

Hoặc dùng biến môi trường / chuỗi kết nối:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/001_consolidate_schema.sql
```

## Trước khi chạy migration (backup / rollback)

**Luôn backup trước khi migrate DB đang chạy.** Không chạy migration trên DB live
khi chưa có bản dump.

```bash
# Tạo backup nén vào backups/agriscan_YYYYmmdd_HHMMSS.sql.gz (đọc DB_* từ .env)
./scripts/backup-db.sh

# Hoặc dump tay:
docker exec agriscan-postgres pg_dump -U postgres -d agriscan > backup_before_migration.sql
```

Sau khi migrate, verify version + timezone + constraint/index (xem mục dưới).
Nếu có sự cố, **rollback = restore backup**:

```bash
# Dừng api/scheduler trước khi restore bản lớn (tuỳ môi trường)
./scripts/restore-db.sh backups/agriscan_YYYYmmdd_HHMMSS.sql.gz
# Script restore sẽ hỏi xác nhận RESTORE và dùng --clean --if-exists.
```

Lưu ý: migration là thêm cột/index/constraint (không xoá dữ liệu), nhưng DDL
không tự rollback ngược; cách an toàn nhất là giữ backup trước khi chạy.
`docker compose down -v` sẽ **xoá sạch volume/dữ liệu** — chỉ dùng cho DB dev
khi chấp nhận mất dữ liệu.

### Tương thích bảng `schema_migrations` kiểu cũ

Một số DB đang chạy có thể đã có bảng `schema_migrations` theo dạng khác
(ví dụ `id TEXT PRIMARY KEY`, `applied_at` — không có `version`/`name`, do cơ
chế hardening/migration khác tạo). Migration 001/002, `schema.sql` và
`api/services/schema.php` xử lý tương thích: tự bổ sung cột `version`/`name`
(`ADD COLUMN IF NOT EXISTS`) và ghi row version kèm `id` deterministic
(`agriscan_schema_v2`, `agriscan_schema_v3`) nếu bảng có cột `id`, không xoá
các row migration cũ. Khi đó verify bằng `SELECT version, name, applied_at ...
WHERE version IS NOT NULL` (các row cũ có `version IS NULL`).

## Thứ tự migration

Luôn chạy theo thứ tự **001 → 002** (trên DB đã consolidated chỉ cần 002 nếu đã ở
version 2). `./db/migrations/run.sh` tự sắp xếp `*.sql` theo alphabet nên chạy
đúng thứ tự; nếu chạy tay từng file:

```bash
docker exec -i agriscan-postgres psql -U postgres -d agriscan -v ON_ERROR_STOP=1 \
  < db/migrations/001_consolidate_schema.sql
docker exec -i agriscan-postgres psql -U postgres -d agriscan -v ON_ERROR_STOP=1 \
  < db/migrations/002_job_statuses_and_indexes.sql
```

Cả hai file idempotent; chạy lại lần 2 không lỗi và không nhân đôi version
(`ON CONFLICT (version) DO NOTHING`). Sau khi chạy, verify:

```bash
docker compose exec -T postgres psql -U postgres -d agriscan \
  -c "SELECT version, name, applied_at FROM schema_migrations ORDER BY version;"
# Kỳ vọng: version 3 (002_job_statuses_and_indexes); DB chạy cả 001 rồi 002 có thể có thêm version 2.
# Với bảng schema_migrations kiểu cũ còn row version NULL, lọc:
#   ... -c "SELECT version, name, applied_at FROM schema_migrations WHERE version IS NOT NULL ORDER BY version;"
```

## Kiểm tra version schema

Bảng `schema_migrations` (tạo bởi `db/agriscan_schema_postgres.sql` và migration 001)
lưu version đã áp dụng. Version hiện tại là **3** (`002_job_statuses_and_indexes`),
khớp `agriscanSchemaVersion()` trong `api/services/schema.php`. Kiểm tra:

```bash
docker compose exec -T postgres psql -U postgres -d agriscan \
  -c "SELECT version, name, applied_at FROM schema_migrations ORDER BY version;"
```

DB mới tinh chạy `db/agriscan_schema_postgres.sql` sẽ có sẵn version 3.
DB đang ở version 2 chỉ cần chạy `002_job_statuses_and_indexes.sql` (hoặc
`./db/migrations/run.sh` để chạy lần lượt 001 → 002).

`api/services/schema.php::ensureDbSchema()` đọc `MAX(version)` trước; nếu đã đạt
version hiện tại thì **không chạy DDL nào**. Nếu chưa đạt (DB cũ chưa có bảng
`schema_migrations`), nó lấy `pg_advisory_lock`, kiểm tra lại version, chạy full
ensure idempotent, ghi version rồi unlock; lỗi đọc/ghi bảng version hoặc lock
được fallback an toàn (log lỗi, vẫn chạy ensure như trước).

## `001_consolidate_schema.sql` làm gì

- Thêm các cột còn thiếu cho bảng cũ (`crop_disease_alerts`, `users`, `guides`,
  `notifications`, `scans.deleted_at`, `articles.published_at`) trước mọi index.
- Tạo các bảng thêm sau schema gốc (`weather_snapshots`, `official_ingest`,
  `disease_reports`, `disease_report_votes`, `job_runs`, `chat_messages`,
  `admin_reports`, `notification_broadcasts`).
- Thêm CHECK constraint (users.status, guides.is_published,
  crop_disease_alerts.source/risk_score, official_ingest.status/severity,
  disease_reports.status, job_runs.last_status, notification_broadcasts.type).
- Thêm FK `official_ingest.alert_id → crop_disease_alerts(id) ON DELETE SET NULL`
  (dọn `alert_id` treo trước) và `notifications.broadcast_id →
  notification_broadcasts(id) ON DELETE SET NULL`.
- Chuẩn hoá `guide_sections.sort_order` nếu dữ liệu cũ trùng, rồi tạo unique
  index `uq_guide_sections_guide_sort (guide_id, sort_order)`.
- Backfill `articles.published_at` từ chuỗi `time` tiếng Việt (best-effort,
  fallback `created_at`). **Lưu ý:** `HomeController` hiện vẫn `ORDER BY time`
  (chưa dùng `published_at`; sẽ chuyển ở phase sau).
- Thêm index phục vụ query thật (scans theo user/deleted_at/created_at,
  disease_reports status/created_at, crop_disease_alerts dispatch, weather
  snapshots fetched_at, notifications expression `data->>'alertId'`…).
- Xoá các index trùng prefix/unique thừa (crops.slug, users.google_id/email,
  sessions.user_id, guide_sections/scan_pipeline_steps/scan_detections prefix,
  guide_category_map.guide_id, user_crop_preferences.user_id…).
- Tạo bảng `schema_migrations` và ghi version `2` (`001_consolidate_schema`)
  để runtime `ensureDbSchema()` bỏ qua DDL ở các request sau.

## `002_job_statuses_and_indexes.sql` làm gì

- Cập nhật CHECK `job_runs.last_status` cho phép thêm `running`, `degraded`,
  `locked` (khớp `api/services/jobs.php::jobRecord`/`jobRunSafely`).
- Thêm index `notifications(user_id, created_at DESC)`,
  `official_ingest(created_at DESC)`.
- Thay `audit_log(action)` / `audit_log(target_table, target_id)` bằng composite
  `(action, created_at DESC)` / `(target_table, created_at DESC)` cho query
  `GET /admin/audit?action=&table=`.
- Ghi version `3` vào `schema_migrations`.

## Kiểm tra seed + schema (không cần DB)

```bash
node db/validate_seed.js   # UTF-8, không chuỗi garbled, crop_id theo slug, idempotent,
                           # schema_migrations version khớp schema.php, job_runs statuses khớp jobs.php,
                           # quét SQL tĩnh api/**/*.php ↔ schema (db/validate_sql.js)
```

## Lưu ý / rủi ro

- Migration chạy trong một transaction (`BEGIN; ... COMMIT;`).
- Nếu dữ liệu cũ đang vi phạm CHECK mới (ví dụ `disease_reports.status` lạ),
  migration sẽ dừng và rollback; cần dọn dữ liệu rồi chạy lại.
- `api/services/schema.php::ensureDbSchema()` cũng thực hiện các nâng cấp
  tương đương ở runtime để API không lỗi trên DB cũ chưa kịp chạy migration.
- Không xoá bảng dead (user_roles, user_devices, documents…) để giữ tương thích.
- **Cảnh báo volume Postgres cũ / timezone:** migration không đổi timezone của
  cluster/volume đang chạy. Volume tạo từ image/cấu hình cũ có thể giữ timezone
  khác UTC/Asia/Ho_Chi_Minh (DB live Phase 6/7 đang `SHOW timezone = UTC` dù
  compose đặt `TZ/PGTZ=Asia/Ho_Chi_Minh`) trong khi PHP/app kỳ vọng thống nhất.
  Kiểm tra bằng:
  ```bash
  docker compose exec -T postgres psql -U postgres -d agriscan -c "SHOW timezone;"
  ```
  Nếu lệch, đặt thống nhất ở cả DB và PHP (ví dụ `ALTER DATABASE agriscan SET timezone TO 'UTC';`
  rồi reconnect, hoặc đặt `APP_TIMEZONE`/cấu hình PHP tương ứng) — chỉ làm trong
  cửa sổ bảo trì sau khi backup vì ảnh hưởng cách hiểu `TIMESTAMP` hiện có. Với DB dev có
  thể `docker compose down -v` để init lại volume (lệnh này **xoá dữ liệu**).

### Lưu ý riêng khi migrate bản sao schema live (đã test trên bản sao schema-only)

- **Constraint/FK cũ khác tên:** DB live có thể đã có sẵn constraint tên khác
  (ví dụ `users_status_check`, `official_ingest_status_check`,
  `disease_reports_status_check`, `crop_disease_alerts_source_check`,
  `notification_broadcasts_type_check` dạng `NOT VALID`, FK
  `notifications_broadcast_id_fkey ON DELETE CASCADE`). Migration 001/002 giữ
  nguyên các object cũ; nếu đã có FK tương đương trên cùng cột (ví dụ
  `notifications.broadcast_id → notification_broadcasts`) thì **không thêm FK
  trùng** `fk_notifications_broadcast`; tương tự với
  `official_ingest.alert_id → crop_disease_alerts`. Vì vậy trên DB live có thể
  còn FK cũ `ON DELETE CASCADE` thay vì `SET NULL` — hành vi xoá broadcast vẫn
  an toàn vì code admin xoá notifications trước, nhưng nên rà lại nếu muốn đồng
  nhất đúng schema mới.
- **Cột/bảng thêm ngoài schema:** DB live có thể có cột/bảng riêng khác (ví dụ
  `disease_reports.deleted_at`, các bảng `lab_*`); migration không xoá/không
  đụng tới chúng.
- **Index tương đương tên khác:** DB live có thể đã có index cùng mục đích tên
  khác (ví dụ `idx_reports_status` vs `idx_reports_status_created`,
  `idx_crop_alerts_lookup` vs `idx_crop_alerts_dispatch`); migration chỉ tạo
  index mới nếu chưa có tên tương ứng, không tự xoá index lạ. Có thể dọn thủ
  công sau khi xác nhận.
- **`schema_migrations` kiểu cũ:** các row migration cũ (`id`/`applied_at`) được
  giữ lại với `version IS NULL`; row của ta thêm `agriscan_schema_v2/v3` với
  `version = 2/3`. Verify bằng `WHERE version IS NOT NULL`.
- Đã kiểm chứng trên bản sao schema-only của DB live (PostgreSQL 16 tạm, không
  dùng DB live): restore dump → chạy `001` → `002` → chạy lại lần 2 đều OK;
  rows hardening cũ còn nguyên; `articles.published_at` được thêm; `job_runs`
  nhận `running/degraded/locked` và chặn status lạ; các index mới có đủ; số
  dòng bảng mẫu không đổi sau migration.
