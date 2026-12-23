-- Copyright 2026 Lê Ngọc Tân
-- SPDX-License-Identifier: Apache-2.0

-- =============================================================================
-- 001_consolidate_schema.sql — Idempotent consolidation migration (PostgreSQL 16)
--
-- Mục tiêu: nâng DB được tạo từ các bản schema cũ lên schema hiện tại mà không
-- phá dữ liệu. Mọi câu lệnh đều an toàn khi chạy lại nhiều lần:
--   * CREATE TABLE / INDEX ... IF NOT EXISTS
--   * ALTER TABLE ... ADD COLUMN IF NOT EXISTS
--   * thêm CHECK / FK trong DO block có kiểm tra pg_constraint
--
-- KHÔNG chứa seed data. DB mới tinh: chạy db/agriscan_schema_postgres.sql trước
-- (hoặc dùng docker entrypoint initdb); DB đang chạy: chạy file này.
--
-- Cách chạy:
--   docker exec -i agriscan-postgres psql -U postgres -d agriscan \
--     < db/migrations/001_consolidate_schema.sql
-- hoặc:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/001_consolidate_schema.sql
--
-- Lưu ý: migration chỉ chạy khi các bảng nền (crops, users, scans, guides,
-- guide_sections, crop_disease_alerts...) đã tồn tại. File này idempotent và
-- giữ nguyên tên bảng/cột cũ; không xoá bảng dead.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Bỏ index thừa (trùng prefix hoặc trùng UNIQUE constraint)
-- -----------------------------------------------------------------------------
DROP INDEX IF EXISTS idx_crops_slug;
DROP INDEX IF EXISTS idx_users_google_id;
DROP INDEX IF EXISTS idx_users_email;
DROP INDEX IF EXISTS idx_sessions_user;
DROP INDEX IF EXISTS idx_pipeline_scan;
DROP INDEX IF EXISTS idx_detection_scan;
DROP INDEX IF EXISTS idx_section_guide;
DROP INDEX IF EXISTS idx_section_guide_sort;
DROP INDEX IF EXISTS idx_user_roles_name;
DROP INDEX IF EXISTS idx_user_roles_user;
DROP INDEX IF EXISTS idx_guide_categories_slug;
DROP INDEX IF EXISTS idx_guide_category_guide;
DROP INDEX IF EXISTS idx_user_crop_prefs_user;
DROP INDEX IF EXISTS idx_crop_alerts_active;
DROP INDEX IF EXISTS idx_notifications_user;

-- -----------------------------------------------------------------------------
-- 2. Cột bổ sung cho bảng cũ (PHẢI chạy trước CREATE INDEX dùng các cột này)
-- -----------------------------------------------------------------------------
ALTER TABLE users ADD COLUMN IF NOT EXISTS status VARCHAR(16) NOT NULL DEFAULT 'active';
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMP NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP NULL;

ALTER TABLE guides ADD COLUMN IF NOT EXISTS sort_order   SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE guides ADD COLUMN IF NOT EXISTS is_published SMALLINT NOT NULL DEFAULT 1;

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS broadcast_id VARCHAR(32) NULL;

ALTER TABLE scans ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP NULL;

ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS province    VARCHAR(64)  NOT NULL DEFAULT '';
ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS source      VARCHAR(16)  NOT NULL DEFAULT 'manual';
ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS risk_score  SMALLINT     NOT NULL DEFAULT 0;
ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS valid_from  DATE         NULL;
ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS valid_to    DATE         NULL;
ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS external_id VARCHAR(160) NOT NULL DEFAULT '';
ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS source_url  VARCHAR(512) NOT NULL DEFAULT '';

-- Articles: thêm mốc thời gian tuyệt đối published_at (API hiện vẫn ORDER BY `time`,
-- chưa chuyển sang dùng published_at — sẽ làm ở phase sau). Backfill best-effort từ
-- chuỗi tiếng Việt `time`; không parse được thì lấy created_at.
ALTER TABLE articles ADD COLUMN IF NOT EXISTS published_at TIMESTAMP NULL;
UPDATE articles
   SET published_at = CASE
         WHEN time ~ '^[0-9]+ phút' THEN created_at - make_interval(mins  => substring(time from '^([0-9]+)')::int)
         WHEN time ~ '^[0-9]+ giờ'  THEN created_at - make_interval(hours => substring(time from '^([0-9]+)')::int)
         WHEN time ~ '^[0-9]+ ngày' THEN created_at - make_interval(days  => substring(time from '^([0-9]+)')::int)
         ELSE created_at
       END
 WHERE published_at IS NULL;

-- -----------------------------------------------------------------------------
-- 3. Các bảng được thêm sau schema gốc
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS weather_snapshots (
  id         BIGSERIAL PRIMARY KEY,
  province   VARCHAR(64) NOT NULL,
  fetched_at TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  forecast   JSONB       NOT NULL
);

CREATE TABLE IF NOT EXISTS official_ingest (
  id            BIGSERIAL PRIMARY KEY,
  source_url    VARCHAR(512)  NOT NULL,
  title         TEXT          NOT NULL,
  published_at  DATE          NULL,
  province      VARCHAR(64)   NOT NULL DEFAULT '',
  crop_slug     VARCHAR(32)   NOT NULL DEFAULT '',
  disease_name  VARCHAR(128)  NOT NULL DEFAULT '',
  disease_label VARCHAR(128)  NOT NULL DEFAULT '',
  severity      VARCHAR(32)   NOT NULL DEFAULT 'warning',
  summary       TEXT          NOT NULL DEFAULT '',
  status        VARCHAR(16)   NOT NULL DEFAULT 'pending',
  alert_id      VARCHAR(32)   NULL,
  created_at    TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_at   TIMESTAMP     NULL,
  UNIQUE (source_url, disease_label, province)
);

CREATE TABLE IF NOT EXISTS disease_reports (
  id            VARCHAR(32)  PRIMARY KEY,
  user_id       INTEGER      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  crop_id       INTEGER      NULL REFERENCES crops(id) ON DELETE SET NULL,
  crop_slug     VARCHAR(32)  NOT NULL DEFAULT '',
  disease_label VARCHAR(128) NOT NULL DEFAULT '',
  province      VARCHAR(64)  NOT NULL DEFAULT '',
  ward          VARCHAR(128) NOT NULL DEFAULT '',
  note          TEXT         NOT NULL DEFAULT '',
  image_url     VARCHAR(512) NOT NULL DEFAULT '',
  lat           DECIMAL(9,6) NULL,
  lon           DECIMAL(9,6) NULL,
  status        VARCHAR(16)  NOT NULL DEFAULT 'pending',
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS disease_report_votes (
  report_id  VARCHAR(32) NOT NULL REFERENCES disease_reports(id) ON DELETE CASCADE,
  user_id    INTEGER     NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (report_id, user_id)
);

CREATE TABLE IF NOT EXISTS job_runs (
  name             VARCHAR(48) PRIMARY KEY,
  last_run_at      TIMESTAMP   NULL,
  last_status      VARCHAR(16) NOT NULL DEFAULT '',
  last_message     TEXT        NOT NULL DEFAULT '',
  last_duration_ms INTEGER     NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id         BIGSERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       VARCHAR(16) NOT NULL,
  content    TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_reports (
  id           VARCHAR(32) PRIMARY KEY,
  title        VARCHAR(255) NOT NULL,
  period_start DATE        NOT NULL,
  period_end   DATE        NOT NULL,
  summary      TEXT        NOT NULL,
  highlights   JSONB,
  actions      JSONB,
  metrics      JSONB,
  model        VARCHAR(128) NOT NULL DEFAULT '',
  created_at   TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS notification_broadcasts (
  id           VARCHAR(32) PRIMARY KEY,
  title        VARCHAR(255) NOT NULL,
  body         TEXT        NOT NULL,
  type         VARCHAR(32) NOT NULL DEFAULT 'info',
  target       VARCHAR(16) NOT NULL DEFAULT 'all',
  target_value VARCHAR(128) NOT NULL DEFAULT '',
  recipients   INTEGER     NOT NULL DEFAULT 0,
  created_at   TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- -----------------------------------------------------------------------------
-- 4. Ràng buộc CHECK (DO block để idempotent — PostgreSQL không có ADD CHECK IF NOT EXISTS)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'users'::regclass AND conname = 'chk_users_status') THEN
    ALTER TABLE users ADD CONSTRAINT chk_users_status CHECK (status IN ('active','suspended','deleted'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'guides'::regclass AND conname = 'chk_guides_is_published') THEN
    ALTER TABLE guides ADD CONSTRAINT chk_guides_is_published CHECK (is_published IN (0,1));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'crop_disease_alerts'::regclass AND conname = 'chk_crop_alerts_source') THEN
    ALTER TABLE crop_disease_alerts ADD CONSTRAINT chk_crop_alerts_source CHECK (source IN ('manual','official','weather','community'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'crop_disease_alerts'::regclass AND conname = 'chk_crop_alerts_risk_score') THEN
    ALTER TABLE crop_disease_alerts ADD CONSTRAINT chk_crop_alerts_risk_score CHECK (risk_score BETWEEN 0 AND 100);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'official_ingest'::regclass AND conname = 'chk_official_ingest_severity') THEN
    ALTER TABLE official_ingest ADD CONSTRAINT chk_official_ingest_severity CHECK (severity IN ('healthy','warning','danger'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'official_ingest'::regclass AND conname = 'chk_official_ingest_status') THEN
    ALTER TABLE official_ingest ADD CONSTRAINT chk_official_ingest_status CHECK (status IN ('pending','approved','rejected'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'disease_reports'::regclass AND conname = 'chk_disease_reports_status') THEN
    ALTER TABLE disease_reports ADD CONSTRAINT chk_disease_reports_status CHECK (status IN ('pending','verified','rejected'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'job_runs'::regclass AND conname = 'chk_job_runs_last_status') THEN
    ALTER TABLE job_runs ADD CONSTRAINT chk_job_runs_last_status CHECK (last_status IN ('','ok','error','skipped'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'notification_broadcasts'::regclass AND conname = 'chk_notification_broadcasts_type') THEN
    ALTER TABLE notification_broadcasts ADD CONSTRAINT chk_notification_broadcasts_type CHECK (type IN ('info','warning','success','error','alert'));
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 5. Khoá ngoại bổ sung (dọn dữ liệu treo trước khi thêm FK)
-- -----------------------------------------------------------------------------
UPDATE official_ingest oi
   SET alert_id = NULL
 WHERE oi.alert_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM crop_disease_alerts a WHERE a.id = oi.alert_id);

UPDATE notifications n
   SET broadcast_id = NULL
 WHERE n.broadcast_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM notification_broadcasts b WHERE b.id = n.broadcast_id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'official_ingest'::regclass AND conname = 'fk_official_ingest_alert')
     AND NOT EXISTS (
       SELECT 1 FROM pg_constraint c JOIN pg_class rt ON rt.oid = c.confrelid
        WHERE c.conrelid = 'official_ingest'::regclass AND c.contype = 'f'
          AND rt.relname = 'crop_disease_alerts'
     ) THEN
    ALTER TABLE official_ingest ADD CONSTRAINT fk_official_ingest_alert
      FOREIGN KEY (alert_id) REFERENCES crop_disease_alerts(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'notifications'::regclass AND conname = 'fk_notifications_broadcast')
     AND NOT EXISTS (
       SELECT 1 FROM pg_constraint c JOIN pg_class rt ON rt.oid = c.confrelid
        WHERE c.conrelid = 'notifications'::regclass AND c.contype = 'f'
          AND rt.relname = 'notification_broadcasts'
     ) THEN
    ALTER TABLE notifications ADD CONSTRAINT fk_notifications_broadcast
      FOREIGN KEY (broadcast_id) REFERENCES notification_broadcasts(id) ON DELETE SET NULL;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 6. UNIQUE(guide_id, sort_order): dedupe dữ liệu cũ rồi tạo unique index
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = current_schema()
       AND tablename = 'guide_sections'
       AND indexname IN ('uq_guide_sections_guide_sort', 'guide_sections_guide_id_sort_order_key')
  ) THEN
    WITH ranked AS (
      SELECT id, row_number() OVER (PARTITION BY guide_id ORDER BY sort_order, id) AS rn
        FROM guide_sections
    )
    UPDATE guide_sections gs
       SET sort_order = r.rn
      FROM ranked r
     WHERE r.id = gs.id AND gs.sort_order <> r.rn;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_guide_sections_guide_sort
      ON guide_sections (guide_id, sort_order);
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 7. Index phục vụ query thực tế
-- -----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_users_status  ON users (status);
CREATE INDEX IF NOT EXISTS idx_users_deleted ON users (deleted_at);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_sessions_user_expires ON sessions (user_id, expires_at);

CREATE INDEX IF NOT EXISTS idx_scans_user_deleted_created ON scans (user_id, deleted_at, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scans_deleted_created ON scans (deleted_at, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scans_crop      ON scans (crop);
CREATE INDEX IF NOT EXISTS idx_scans_status    ON scans (scan_status);
CREATE INDEX IF NOT EXISTS idx_scans_created   ON scans (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scans_user      ON scans (user_id);
CREATE INDEX IF NOT EXISTS idx_scans_user_status ON scans (user_id, scan_status);
CREATE INDEX IF NOT EXISTS idx_scans_user_created ON scans (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scans_deleted   ON scans (deleted_at) WHERE deleted_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_pipeline_sort ON scan_pipeline_steps (scan_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_detection_sort ON scan_detections (scan_id, sort_order);

CREATE INDEX IF NOT EXISTS idx_articles_published ON articles (published_at DESC);
CREATE INDEX IF NOT EXISTS idx_guides_published_sort ON guides (is_published, sort_order);

CREATE INDEX IF NOT EXISTS idx_audit_user     ON audit_log (user_id);
DROP INDEX IF EXISTS idx_audit_target;
DROP INDEX IF EXISTS idx_audit_action;
CREATE INDEX IF NOT EXISTS idx_audit_created  ON audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_action_created
  ON audit_log (action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_target_created
  ON audit_log (target_table, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_roles_deleted ON user_roles (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_user_roles_role ON user_role_assignments (role_id);
CREATE INDEX IF NOT EXISTS idx_user_devices_user ON user_devices (user_id);
CREATE INDEX IF NOT EXISTS idx_user_devices_push ON user_devices (push_token) WHERE push_token <> '';
CREATE INDEX IF NOT EXISTS idx_user_devices_deleted ON user_devices (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_activity_user   ON user_activity_logs (user_id);
CREATE INDEX IF NOT EXISTS idx_activity_action ON user_activity_logs (action);
CREATE INDEX IF NOT EXISTS idx_activity_created ON user_activity_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_read ON notifications (user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_broadcast ON notifications (broadcast_id);
CREATE INDEX IF NOT EXISTS idx_notifications_alert_id ON notifications ((data->>'alertId'));
CREATE INDEX IF NOT EXISTS idx_guide_categories_deleted ON guide_categories (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_guide_category_cat   ON guide_category_map (category_id);
CREATE INDEX IF NOT EXISTS idx_documents_guide ON documents (guide_id);
CREATE INDEX IF NOT EXISTS idx_documents_sort  ON documents (guide_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_documents_deleted ON documents (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_user_crop_prefs_crop ON user_crop_preferences (crop_id);

CREATE INDEX IF NOT EXISTS idx_crop_alerts_crop ON crop_disease_alerts (crop_id);
CREATE INDEX IF NOT EXISTS idx_crop_alerts_dispatch ON crop_disease_alerts (is_active, crop_id, province, valid_to);
CREATE INDEX IF NOT EXISTS idx_crop_alerts_season ON crop_disease_alerts (season_months);
CREATE INDEX IF NOT EXISTS idx_crop_alerts_province ON crop_disease_alerts (province);
CREATE INDEX IF NOT EXISTS idx_crop_alerts_valid_to ON crop_disease_alerts (valid_to);
CREATE INDEX IF NOT EXISTS idx_crop_alerts_source ON crop_disease_alerts (source);
CREATE UNIQUE INDEX IF NOT EXISTS uq_crop_alerts_external
  ON crop_disease_alerts (external_id) WHERE external_id <> '';

CREATE INDEX IF NOT EXISTS idx_weather_province_time ON weather_snapshots (province, fetched_at DESC);
CREATE INDEX IF NOT EXISTS idx_weather_fetched_at ON weather_snapshots (fetched_at);

CREATE INDEX IF NOT EXISTS idx_ingest_status ON official_ingest (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_cluster ON disease_reports (province, crop_slug, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_user ON disease_reports (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_status_created ON disease_reports (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_messages_user ON chat_messages (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_admin_reports_created ON admin_reports (created_at DESC);

-- -----------------------------------------------------------------------------
-- 8. Schema migration/version tracking (khớp api/services/schema.php)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       VARCHAR(128) NOT NULL DEFAULT '',
  applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Tương thích bảng schema_migrations kiểu cũ (id + applied_at, không có
-- version/name) — ví dụ được tạo bởi cơ chế migration khác trên DB đang chạy.
DO $$
BEGIN
  ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS version INTEGER;
  ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS name VARCHAR(128) NOT NULL DEFAULT '';
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'schema_migrations'
       AND column_name = 'id'
  ) THEN
    INSERT INTO schema_migrations (id, version, name)
    VALUES ('agriscan_schema_v2', 2, '001_consolidate_schema')
    ON CONFLICT DO NOTHING;
  ELSE
    INSERT INTO schema_migrations (version, name)
    VALUES (2, '001_consolidate_schema')
    ON CONFLICT (version) DO NOTHING;
  END IF;
END $$;

COMMIT;
