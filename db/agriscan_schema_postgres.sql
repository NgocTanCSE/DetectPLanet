-- Copyright 2026 Lê Ngọc Tân
-- SPDX-License-Identifier: Apache-2.0

-- =============================================================================
-- DetectPlanet — PostgreSQL Production Schema (UTF-8)
--
-- Tables are defined in foreign-key dependency order, with indexes for
-- production query patterns (user-scoped scans, recent-first ordering, status
-- filtering). The file is idempotent and safe to run on both fresh databases
-- and existing databases: columns added after the original schema are declared
-- in CREATE TABLE *and* added via ALTER TABLE ... ADD COLUMN IF NOT EXISTS
-- before any index/constraint that references them. Manual upgrade path for
-- live databases: db/migrations/001_consolidate_schema.sql.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Crops / plant types
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS crops (
  id        SERIAL PRIMARY KEY,
  slug      VARCHAR(32)  NOT NULL UNIQUE,   -- 'rice','tomato','fruit'
  name      VARCHAR(64)  NOT NULL,           -- 'Lúa nước'
  label     VARCHAR(64)  NOT NULL,           -- 'Lúa' (display on pills)
  icon      VARCHAR(64)  NOT NULL DEFAULT 'eco',
  created_at TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- slug is already indexed by its UNIQUE constraint; keep no duplicate index.
DROP INDEX IF EXISTS idx_crops_slug;

-- -----------------------------------------------------------------------------
-- 2. Users (Google-authenticated accounts)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id         SERIAL PRIMARY KEY,
  google_id  VARCHAR(255) NOT NULL UNIQUE,
  email      VARCHAR(255) NOT NULL UNIQUE,
  name       VARCHAR(255) NOT NULL,
  avatar     VARCHAR(512) NOT NULL DEFAULT '',
  status     VARCHAR(16)  NOT NULL DEFAULT 'active',
  suspended_at TIMESTAMP  NULL,
  suspended_reason TEXT   NOT NULL DEFAULT '',
  deleted_at TIMESTAMP    NULL,
  created_at TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_users_status CHECK (status IN ('active','suspended','deleted'))
);

-- Upgrade older databases where these columns did not exist yet.
ALTER TABLE users ADD COLUMN IF NOT EXISTS status VARCHAR(16) NOT NULL DEFAULT 'active';
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMP NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'users'::regclass AND conname = 'chk_users_status'
  ) THEN
    ALTER TABLE users ADD CONSTRAINT chk_users_status
      CHECK (status IN ('active','suspended','deleted'));
  END IF;
END $$;

-- google_id/email UNIQUE constraints already create their indexes.
DROP INDEX IF EXISTS idx_users_google_id;
DROP INDEX IF EXISTS idx_users_email;
CREATE INDEX IF NOT EXISTS idx_users_status  ON users (status);
CREATE INDEX IF NOT EXISTS idx_users_deleted ON users (deleted_at);

-- -----------------------------------------------------------------------------
-- 3. Sessions (7-day expiry server-side tokens)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sessions (
  id         VARCHAR(64) PRIMARY KEY,   -- 32-byte hex token
  user_id    INTEGER   NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMP NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- (user_id) is a prefix of (user_id, expires_at); keep only the composite + expiry.
DROP INDEX IF EXISTS idx_sessions_user;
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_sessions_user_expires ON sessions (user_id, expires_at);

-- -----------------------------------------------------------------------------
-- 4. Scans — single source of truth for HistoryRecord + ScanSession + ResultReport.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS scans (
  id             VARCHAR(32)    PRIMARY KEY,
  crop_id        INTEGER   REFERENCES crops(id) ON DELETE SET NULL,
  user_id        INTEGER   REFERENCES users(id) ON DELETE SET NULL,
  crop           VARCHAR(32)    NOT NULL DEFAULT '',
  crop_label     VARCHAR(64)    NOT NULL,
  disease        VARCHAR(128)   NOT NULL,
  pathogen       VARCHAR(255)   NOT NULL DEFAULT '',
  severity       VARCHAR(32)    NOT NULL DEFAULT 'healthy'
                 CHECK (severity IN ('healthy','warning','danger')),
  image          VARCHAR(255)   NOT NULL DEFAULT '',
  confidence     DECIMAL(5,2)   NOT NULL DEFAULT 0
                 CHECK (confidence >= 0 AND confidence <= 100),
  recommendation TEXT,
  status_spread  VARCHAR(64)    NOT NULL DEFAULT '',
  status_stage   VARCHAR(64)    NOT NULL DEFAULT '',
  status_loss    VARCHAR(64)    NOT NULL DEFAULT '',
  scan_status    VARCHAR(32)    NOT NULL DEFAULT 'processing'
                 CHECK (scan_status IN ('processing','done','failed')),
  is_saved       SMALLINT       NOT NULL DEFAULT 0 CHECK (is_saved IN (0,1)),
  created_at     TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at     TIMESTAMP      NULL  -- soft delete support
);

ALTER TABLE scans ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP NULL;

CREATE INDEX IF NOT EXISTS idx_scans_user_deleted_created
  ON scans (user_id, deleted_at, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scans_deleted_created
  ON scans (deleted_at, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scans_crop      ON scans (crop);
CREATE INDEX IF NOT EXISTS idx_scans_status    ON scans (scan_status);
CREATE INDEX IF NOT EXISTS idx_scans_created   ON scans (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scans_user      ON scans (user_id);
CREATE INDEX IF NOT EXISTS idx_scans_user_status ON scans (user_id, scan_status);
CREATE INDEX IF NOT EXISTS idx_scans_user_created ON scans (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scans_deleted   ON scans (deleted_at) WHERE deleted_at IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 5. Scan pipeline steps
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS scan_pipeline_steps (
  scan_id     VARCHAR(32)   NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  id          VARCHAR(32)   NOT NULL,
  icon        VARCHAR(64)   NOT NULL DEFAULT 'hourglass_empty',
  title       VARCHAR(128)  NOT NULL,
  descr       VARCHAR(255)  NOT NULL DEFAULT '',
  step_status VARCHAR(32)   NOT NULL DEFAULT '',
  is_active   SMALLINT      NOT NULL DEFAULT 0 CHECK (is_active IN (0,1)),
  icon_bg     VARCHAR(32)   NOT NULL DEFAULT '',
  icon_color  VARCHAR(32)   NOT NULL DEFAULT '',
  sort_order  SMALLINT      NOT NULL DEFAULT 0,
  created_at  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (scan_id, id)
);

DROP INDEX IF EXISTS idx_pipeline_scan;
CREATE INDEX IF NOT EXISTS idx_pipeline_sort ON scan_pipeline_steps (scan_id, sort_order);

-- -----------------------------------------------------------------------------
-- 6. Detections — abnormal leaf regions from AI model
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS scan_detections (
  scan_id    VARCHAR(32)    NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  id         VARCHAR(32)    NOT NULL,
  top        VARCHAR(16)    NOT NULL,
  left_pos   VARCHAR(16)    NOT NULL,
  confidence VARCHAR(32)    NOT NULL,
  severity   VARCHAR(32)    NOT NULL DEFAULT 'danger'
             CHECK (severity IN ('healthy','warning','danger')),
  sort_order SMALLINT       NOT NULL DEFAULT 0,
  created_at TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (scan_id, id)
);

DROP INDEX IF EXISTS idx_detection_scan;
CREATE INDEX IF NOT EXISTS idx_detection_sort ON scan_detections (scan_id, sort_order);

-- -----------------------------------------------------------------------------
-- 7. Articles — home "tips & alerts" cards
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS articles (
  id          VARCHAR(32)   PRIMARY KEY,
  image       VARCHAR(255)  NOT NULL,
  label       VARCHAR(64)   NOT NULL,
  label_color VARCHAR(32)   NOT NULL DEFAULT '',
  time        VARCHAR(32)   NOT NULL,
  title       VARCHAR(128)  NOT NULL,
  action      VARCHAR(32)   NOT NULL DEFAULT '',
  tag_bg      VARCHAR(32)   NOT NULL DEFAULT '',
  url         VARCHAR(255)  NOT NULL DEFAULT '',
  published_at TIMESTAMP    NULL,           -- absolute publish time; API still sorts by `time` (phase sau)
  created_at  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Backfill published_at for existing rows from the relative Vietnamese `time`
-- string (best-effort); falls back to created_at. API ordering is NOT changed yet.
ALTER TABLE articles ADD COLUMN IF NOT EXISTS published_at TIMESTAMP NULL;
UPDATE articles
   SET published_at = CASE
         WHEN time ~ '^[0-9]+ phút' THEN created_at - make_interval(mins  => substring(time from '^([0-9]+)')::int)
         WHEN time ~ '^[0-9]+ giờ'  THEN created_at - make_interval(hours => substring(time from '^([0-9]+)')::int)
         WHEN time ~ '^[0-9]+ ngày' THEN created_at - make_interval(days  => substring(time from '^([0-9]+)')::int)
         ELSE created_at
       END
 WHERE published_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_articles_published ON articles (published_at DESC);

-- -----------------------------------------------------------------------------
-- 8. Guides — /guides endpoint & ResultReport.accordion
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS guides (
  id       VARCHAR(32)  PRIMARY KEY,
  icon     VARCHAR(64)  NOT NULL DEFAULT 'help',
  title    VARCHAR(128) NOT NULL,
  subtitle VARCHAR(255) NOT NULL DEFAULT '',
  sort_order   SMALLINT NOT NULL DEFAULT 0,
  is_published SMALLINT NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_guides_is_published CHECK (is_published IN (0,1))
);

ALTER TABLE guides ADD COLUMN IF NOT EXISTS sort_order   SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE guides ADD COLUMN IF NOT EXISTS is_published SMALLINT NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'guides'::regclass AND conname = 'chk_guides_is_published'
  ) THEN
    ALTER TABLE guides ADD CONSTRAINT chk_guides_is_published
      CHECK (is_published IN (0,1));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_guides_published_sort ON guides (is_published, sort_order);

-- -----------------------------------------------------------------------------
-- 9. Guide sections — AccordionItem.sections
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS guide_sections (
  id         SERIAL        PRIMARY KEY,
  guide_id   VARCHAR(32)   NOT NULL REFERENCES guides(id) ON DELETE CASCADE,
  icon       VARCHAR(64)   NOT NULL DEFAULT 'lens_blur',
  title      VARCHAR(128)  NOT NULL DEFAULT '',
  body       TEXT          NOT NULL,
  badge      VARCHAR(64)   NOT NULL DEFAULT '',
  badge_bg   VARCHAR(32)   NOT NULL DEFAULT '',
  badge_text VARCHAR(32)   NOT NULL DEFAULT '',
  bg         VARCHAR(32)   NOT NULL DEFAULT '',
  sort_order SMALLINT      NOT NULL DEFAULT 0,
  created_at TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_guide_sections_guide_sort UNIQUE (guide_id, sort_order)
);

-- Old databases may have duplicate sort_order values; renumber deterministically
-- (1..N per guide) before creating the unique index.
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

-- Unique index (guide_id, sort_order) covers these two old indexes.
DROP INDEX IF EXISTS idx_section_guide;
DROP INDEX IF EXISTS idx_section_guide_sort;

-- -----------------------------------------------------------------------------
-- 10. Audit log — trace important actions (save/unsave/analyze/delete/login/logout)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_log (
  id          SERIAL        PRIMARY KEY,
  user_id     INTEGER   REFERENCES users(id) ON DELETE SET NULL,
  action      VARCHAR(32)   NOT NULL,
  target_table VARCHAR(32) NOT NULL,
  target_id   VARCHAR(64)   NOT NULL,
  old_values  JSONB,
  new_values  JSONB,
  created_at  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_audit_user     ON audit_log (user_id);
DROP INDEX IF EXISTS idx_audit_target;
DROP INDEX IF EXISTS idx_audit_action;
CREATE INDEX IF NOT EXISTS idx_audit_created  ON audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_action_created
  ON audit_log (action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_target_created
  ON audit_log (target_table, created_at DESC);

-- =============================================================================
-- 11. User Roles — vai trò hệ thống (admin, farmer, agronomist, expert)
-- =============================================================================
CREATE TABLE IF NOT EXISTS user_roles (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(32)   NOT NULL UNIQUE,   -- 'admin','farmer','agronomist','expert'
  description VARCHAR(255) NOT NULL DEFAULT '',
  created_at  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at  TIMESTAMP     NULL               -- soft delete
);

-- name is already covered by its UNIQUE constraint.
DROP INDEX IF EXISTS idx_user_roles_name;
CREATE INDEX IF NOT EXISTS idx_user_roles_deleted ON user_roles (deleted_at) WHERE deleted_at IS NOT NULL;

-- =============================================================================
-- 12. User Profiles — hồ sơ chi tiết người dùng
-- =============================================================================
CREATE TABLE IF NOT EXISTS user_profiles (
  user_id       INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  phone         VARCHAR(32)  NOT NULL DEFAULT '',
  address       VARCHAR(255) NOT NULL DEFAULT '',
  province      VARCHAR(64)  NOT NULL DEFAULT '',
  district      VARCHAR(64)  NOT NULL DEFAULT '',
  ward          VARCHAR(64)  NOT NULL DEFAULT '',
  farming_area  DECIMAL(10,2) NOT NULL DEFAULT 0 CHECK (farming_area >= 0),
  language      VARCHAR(8)   NOT NULL DEFAULT 'vi' CHECK (language IN ('vi','en')),
  timezone      VARCHAR(64)  NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  avatar_url    VARCHAR(512) NOT NULL DEFAULT '',
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- =============================================================================
-- 13. User Role Assignments — liên kết user với vai trò (m-n)
-- =============================================================================
CREATE TABLE IF NOT EXISTS user_role_assignments (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id     INTEGER NOT NULL REFERENCES user_roles(id) ON DELETE CASCADE,
  assigned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  assigned_by INTEGER   REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (user_id, role_id)
);

DROP INDEX IF EXISTS idx_user_roles_user;
CREATE INDEX IF NOT EXISTS idx_user_roles_role ON user_role_assignments (role_id);

-- =============================================================================
-- 14. User Devices — thiết bị đã đăng nhập (push notification, last seen)
-- =============================================================================
CREATE TABLE IF NOT EXISTS user_devices (
  id          VARCHAR(64) PRIMARY KEY,   -- device ID / installation ID
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_name VARCHAR(128) NOT NULL DEFAULT '',
  platform    VARCHAR(16) NOT NULL DEFAULT '' CHECK (platform IN ('android','ios','web')),
  push_token  VARCHAR(512) NOT NULL DEFAULT '',
  app_version VARCHAR(32)  NOT NULL DEFAULT '',
  last_seen   TIMESTAMP    NULL,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at  TIMESTAMP    NULL               -- soft delete
);

CREATE INDEX IF NOT EXISTS idx_user_devices_user ON user_devices (user_id);
CREATE INDEX IF NOT EXISTS idx_user_devices_push ON user_devices (push_token) WHERE push_token <> '';
CREATE INDEX IF NOT EXISTS idx_user_devices_deleted ON user_devices (deleted_at) WHERE deleted_at IS NOT NULL;

-- =============================================================================
-- 15. User Activity Logs — lịch sử hoạt động (login, logout, view, share, save)
-- =============================================================================
CREATE TABLE IF NOT EXISTS user_activity_logs (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER   REFERENCES users(id) ON DELETE SET NULL,
  action      VARCHAR(32)   NOT NULL,            -- 'login','logout','view_result','share','save_scan','delete_scan'
  target_table VARCHAR(32) NOT NULL DEFAULT '',
  target_id   VARCHAR(64)   NOT NULL DEFAULT '',
  ip_address  VARCHAR(45)   NOT NULL DEFAULT '', -- IPv4 or IPv6
  user_agent  VARCHAR(512) NOT NULL DEFAULT '',
  created_at  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_activity_user   ON user_activity_logs (user_id);
CREATE INDEX IF NOT EXISTS idx_activity_action ON user_activity_logs (action);
CREATE INDEX IF NOT EXISTS idx_activity_created ON user_activity_logs (created_at DESC);

-- =============================================================================
-- 16. User Settings — cài đặt cá nhân (thông báo, ngôn ngữ, đơn vị)
-- =============================================================================
CREATE TABLE IF NOT EXISTS user_settings (
  user_id            INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  notifications_on   SMALLINT NOT NULL DEFAULT 1 CHECK (notifications_on IN (0,1)),
  email_notifications SMALLINT NOT NULL DEFAULT 0 CHECK (email_notifications IN (0,1)),
  push_notifications  SMALLINT NOT NULL DEFAULT 1 CHECK (push_notifications IN (0,1)),
  language            VARCHAR(8)  NOT NULL DEFAULT 'vi' CHECK (language IN ('vi','en')),
  unit_system         VARCHAR(16) NOT NULL DEFAULT 'metric' CHECK (unit_system IN ('metric','imperial')),
  created_at          TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- =============================================================================
-- 17. Notifications — thông báo gửi cho người dùng
-- =============================================================================
CREATE TABLE IF NOT EXISTS notifications (
  id          VARCHAR(64) PRIMARY KEY,
  user_id     INTEGER   NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       VARCHAR(255) NOT NULL,
  body        TEXT        NOT NULL,
  type        VARCHAR(32) NOT NULL DEFAULT 'info' CHECK (type IN ('info','warning','success','error','alert')),
  is_read     SMALLINT    NOT NULL DEFAULT 0 CHECK (is_read IN (0,1)),
  data        JSONB,                              -- dữ liệu kèm theo (scan_id, deep_link, …)
  broadcast_id VARCHAR(32) NULL,
  created_at  TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  read_at     TIMESTAMP   NULL
);

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS broadcast_id VARCHAR(32) NULL;

-- (user_id) is a prefix of (user_id, is_read); keep the composite index.
DROP INDEX IF EXISTS idx_notifications_user;
CREATE INDEX IF NOT EXISTS idx_notifications_read ON notifications (user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_broadcast ON notifications (broadcast_id);
-- Dùng bởi job aggregate-reports: NOT EXISTS (... WHERE n.data->>'alertId' = ?)
CREATE INDEX IF NOT EXISTS idx_notifications_alert_id ON notifications ((data->>'alertId'));

-- =============================================================================
-- 18. Guide Categories — phân loại hướng dẫn bệnh (theo loại cây, nhóm bệnh)
-- =============================================================================
CREATE TABLE IF NOT EXISTS guide_categories (
  id          VARCHAR(32) PRIMARY KEY,
  name        VARCHAR(128) NOT NULL,
  slug        VARCHAR(64)  NOT NULL UNIQUE,
  description TEXT         NOT NULL DEFAULT '',
  icon        VARCHAR(64)  NOT NULL DEFAULT 'help',
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at  TIMESTAMP    NULL               -- soft delete
);

-- slug is already covered by its UNIQUE constraint.
DROP INDEX IF EXISTS idx_guide_categories_slug;
CREATE INDEX IF NOT EXISTS idx_guide_categories_deleted ON guide_categories (deleted_at) WHERE deleted_at IS NOT NULL;

-- =============================================================================
-- 19. Guide Category Map — liên kết hướng dẫn với phân loại (m-n)
-- =============================================================================
CREATE TABLE IF NOT EXISTS guide_category_map (
  guide_id    VARCHAR(32) NOT NULL REFERENCES guides(id) ON DELETE CASCADE,
  category_id VARCHAR(32) NOT NULL REFERENCES guide_categories(id) ON DELETE CASCADE,
  PRIMARY KEY (guide_id, category_id)
);

DROP INDEX IF EXISTS idx_guide_category_guide;
CREATE INDEX IF NOT EXISTS idx_guide_category_cat   ON guide_category_map (category_id);

-- =============================================================================
-- 20. Documents — tài liệu đính kèm (PDF, video, link ngoài) cho hướng dẫn
-- =============================================================================
CREATE TABLE IF NOT EXISTS documents (
  id          VARCHAR(32) PRIMARY KEY,
  guide_id    VARCHAR(32)   REFERENCES guides(id) ON DELETE CASCADE,
  title       VARCHAR(128) NOT NULL,
  file_url    VARCHAR(512) NOT NULL,
  file_type   VARCHAR(16)  NOT NULL DEFAULT 'pdf' CHECK (file_type IN ('pdf','video','link','image')),
  file_size   INTEGER      NULL,              -- bytes
  sort_order  SMALLINT     NOT NULL DEFAULT 0,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at  TIMESTAMP    NULL               -- soft delete
);

CREATE INDEX IF NOT EXISTS idx_documents_guide ON documents (guide_id);
CREATE INDEX IF NOT EXISTS idx_documents_sort  ON documents (guide_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_documents_deleted ON documents (deleted_at) WHERE deleted_at IS NOT NULL;

-- =============================================================================
-- 21. User Crop Preferences — cây trồng mà người dùng quan tâm (để nhận cảnh báo)
-- =============================================================================
CREATE TABLE IF NOT EXISTS user_crop_preferences (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  crop_id     INTEGER NOT NULL REFERENCES crops(id) ON DELETE CASCADE,
  is_active   SMALLINT NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, crop_id)
);

DROP INDEX IF EXISTS idx_user_crop_prefs_user;
CREATE INDEX IF NOT EXISTS idx_user_crop_prefs_crop ON user_crop_preferences (crop_id);

-- =============================================================================
-- 22. Crop Disease Alerts — cảnh báo bệnh mùa / bệnh đang xuất hiện theo cây trồng
-- =============================================================================
CREATE TABLE IF NOT EXISTS crop_disease_alerts (
  id            VARCHAR(32) PRIMARY KEY,
  crop_id       INTEGER   NOT NULL REFERENCES crops(id) ON DELETE CASCADE,
  disease_name  VARCHAR(128) NOT NULL,           -- 'Bệnh Đốm Nâu'
  disease_label VARCHAR(128) NOT NULL,           -- hiển thị cho người dùng
  severity      VARCHAR(32)   NOT NULL DEFAULT 'warning' CHECK (severity IN ('healthy','warning','danger')),
  season_months VARCHAR(64)   NOT NULL DEFAULT '', -- '1,2,3,12' = tháng 1,2,3,12 (mùa bệnh)
  province      VARCHAR(64)   NOT NULL DEFAULT '', -- '' = toàn quốc, hoặc tên tỉnh (34 đơn vị)
  description   TEXT        NOT NULL DEFAULT '', -- mô tả bệnh và triệu chứng
  recommendation TEXT       NOT NULL DEFAULT '', -- khuyên xử lý
  is_active     SMALLINT    NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  start_date    DATE        NULL,                -- bắt đầu hiệu lực (nếu có)
  end_date      DATE        NULL,                -- hết hiệu lực (nếu có)
  source        VARCHAR(16) NOT NULL DEFAULT 'manual', -- manual | official | weather | community
  risk_score    SMALLINT    NOT NULL DEFAULT 0,  -- 0-100 (chỉ cảnh báo thời tiết)
  valid_from    DATE        NULL,                -- hiệu lực từ ngày
  valid_to      DATE        NULL,                -- hết hiệu lực ngày (NULL = không hết hạn)
  external_id   VARCHAR(160) NOT NULL DEFAULT '',-- khoá chống trùng cho job
  source_url    VARCHAR(512) NOT NULL DEFAULT '',-- link nguồn (tin chính thức)
  created_at    TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_crop_alerts_source CHECK (source IN ('manual','official','weather','community')),
  CONSTRAINT chk_crop_alerts_risk_score CHECK (risk_score BETWEEN 0 AND 100)
);

-- Column upgrades for databases created before GĐ1/GĐ2. Must run BEFORE the
-- indexes below, otherwise CREATE INDEX fails on a missing column.
ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS province    VARCHAR(64)  NOT NULL DEFAULT '';
ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS source      VARCHAR(16)  NOT NULL DEFAULT 'manual';
ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS risk_score  SMALLINT     NOT NULL DEFAULT 0;
ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS valid_from  DATE         NULL;
ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS valid_to    DATE         NULL;
ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS external_id VARCHAR(160) NOT NULL DEFAULT '';
ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS source_url  VARCHAR(512) NOT NULL DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'crop_disease_alerts'::regclass AND conname = 'chk_crop_alerts_source'
  ) THEN
    ALTER TABLE crop_disease_alerts ADD CONSTRAINT chk_crop_alerts_source
      CHECK (source IN ('manual','official','weather','community'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'crop_disease_alerts'::regclass AND conname = 'chk_crop_alerts_risk_score'
  ) THEN
    ALTER TABLE crop_disease_alerts ADD CONSTRAINT chk_crop_alerts_risk_score
      CHECK (risk_score BETWEEN 0 AND 100);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_crop_alerts_crop ON crop_disease_alerts (crop_id);
-- (is_active) is a prefix of this composite index, which matches AlertController.
DROP INDEX IF EXISTS idx_crop_alerts_active;
CREATE INDEX IF NOT EXISTS idx_crop_alerts_dispatch
  ON crop_disease_alerts (is_active, crop_id, province, valid_to);
CREATE INDEX IF NOT EXISTS idx_crop_alerts_season ON crop_disease_alerts (season_months);
CREATE INDEX IF NOT EXISTS idx_crop_alerts_province ON crop_disease_alerts (province);
CREATE INDEX IF NOT EXISTS idx_crop_alerts_valid_to ON crop_disease_alerts (valid_to);
CREATE INDEX IF NOT EXISTS idx_crop_alerts_source ON crop_disease_alerts (source);
CREATE UNIQUE INDEX IF NOT EXISTS uq_crop_alerts_external
  ON crop_disease_alerts (external_id) WHERE external_id <> '';

-- =============================================================================
-- 20b. Weather snapshots — cache dự báo Open-Meteo theo tỉnh (GĐ2)
-- =============================================================================
CREATE TABLE IF NOT EXISTS weather_snapshots (
  id         BIGSERIAL PRIMARY KEY,
  province   VARCHAR(64) NOT NULL,
  fetched_at TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  forecast   JSONB       NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_weather_province_time
  ON weather_snapshots (province, fetched_at DESC);
CREATE INDEX IF NOT EXISTS idx_weather_fetched_at
  ON weather_snapshots (fetched_at);

-- =============================================================================
-- 20b-2. Official ingest — tin chính thức chờ duyệt (GĐ3)
-- =============================================================================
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
  UNIQUE (source_url, disease_label, province),
  CONSTRAINT chk_official_ingest_severity CHECK (severity IN ('healthy','warning','danger')),
  CONSTRAINT chk_official_ingest_status CHECK (status IN ('pending','approved','rejected'))
);
CREATE INDEX IF NOT EXISTS idx_ingest_status ON official_ingest (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ingest_created ON official_ingest (created_at DESC);

-- Upgrade older official_ingest tables (constraints/FK).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'official_ingest'::regclass AND conname = 'chk_official_ingest_severity'
  ) THEN
    ALTER TABLE official_ingest ADD CONSTRAINT chk_official_ingest_severity
      CHECK (severity IN ('healthy','warning','danger'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'official_ingest'::regclass AND conname = 'chk_official_ingest_status'
  ) THEN
    ALTER TABLE official_ingest ADD CONSTRAINT chk_official_ingest_status
      CHECK (status IN ('pending','approved','rejected'));
  END IF;
END $$;

UPDATE official_ingest oi
   SET alert_id = NULL
 WHERE oi.alert_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM crop_disease_alerts a WHERE a.id = oi.alert_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'official_ingest'::regclass AND conname = 'fk_official_ingest_alert'
  ) AND NOT EXISTS (
    SELECT 1 FROM pg_constraint c
      JOIN pg_class rt ON rt.oid = c.confrelid
     WHERE c.conrelid = 'official_ingest'::regclass
       AND c.contype = 'f'
       AND rt.relname = 'crop_disease_alerts'
  ) THEN
    ALTER TABLE official_ingest ADD CONSTRAINT fk_official_ingest_alert
      FOREIGN KEY (alert_id) REFERENCES crop_disease_alerts(id) ON DELETE SET NULL;
  END IF;
END $$;

-- =============================================================================
-- 20b-3. Báo cáo cộng đồng (GĐ4)
-- =============================================================================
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
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_disease_reports_status CHECK (status IN ('pending','verified','rejected'))
);
CREATE INDEX IF NOT EXISTS idx_reports_cluster
  ON disease_reports (province, crop_slug, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_user
  ON disease_reports (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_status_created
  ON disease_reports (status, created_at DESC);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'disease_reports'::regclass AND conname = 'chk_disease_reports_status'
  ) THEN
    ALTER TABLE disease_reports ADD CONSTRAINT chk_disease_reports_status
      CHECK (status IN ('pending','verified','rejected'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS disease_report_votes (
  report_id  VARCHAR(32) NOT NULL REFERENCES disease_reports(id) ON DELETE CASCADE,
  user_id    INTEGER     NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (report_id, user_id)
);

-- =============================================================================
-- 20c. Job runs — trạng thái lần chạy gần nhất của từng job nền
-- =============================================================================
CREATE TABLE IF NOT EXISTS job_runs (
  name             VARCHAR(48) PRIMARY KEY,
  last_run_at      TIMESTAMP   NULL,
  last_status      VARCHAR(16) NOT NULL DEFAULT '',
  last_message     TEXT        NOT NULL DEFAULT '',
  last_duration_ms INTEGER     NOT NULL DEFAULT 0,
  CONSTRAINT chk_job_runs_last_status
    CHECK (last_status IN ('','ok','error','skipped','running','degraded','locked'))
);

DO $$
DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def
    FROM pg_constraint c
   WHERE c.conrelid = 'job_runs'::regclass
     AND c.conname = 'chk_job_runs_last_status';
  IF def IS NULL THEN
    ALTER TABLE job_runs ADD CONSTRAINT chk_job_runs_last_status
      CHECK (last_status IN ('','ok','error','skipped','running','degraded','locked'));
  ELSIF def NOT LIKE '%running%' OR def NOT LIKE '%degraded%' OR def NOT LIKE '%locked%' THEN
    ALTER TABLE job_runs DROP CONSTRAINT chk_job_runs_last_status;
    ALTER TABLE job_runs ADD CONSTRAINT chk_job_runs_last_status
      CHECK (last_status IN ('','ok','error','skipped','running','degraded','locked'));
  END IF;
END $$;

-- =============================================================================
-- End of extended production schema (user management + document management + safety alerts)
-- =============================================================================



-- -----------------------------------------------------------------------------
-- Chat history (per account). Created at runtime by ChatController as well,
-- so existing databases pick it up without a manual migration.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS chat_messages (
  id         BIGSERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       VARCHAR(16) NOT NULL,          -- 'user' | 'assistant'
  content    TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_user ON chat_messages (user_id, created_at);

-- =============================================================================
-- 21. Admin app — khóa người dùng, báo cáo AI, thông báo hàng loạt
-- (users.status/suspended/deleted_at and guides.sort_order/is_published are
--  added earlier, before their indexes.)
-- =============================================================================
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

CREATE INDEX IF NOT EXISTS idx_admin_reports_created ON admin_reports (created_at DESC);

CREATE TABLE IF NOT EXISTS notification_broadcasts (
  id           VARCHAR(32) PRIMARY KEY,
  title        VARCHAR(255) NOT NULL,
  body         TEXT        NOT NULL,
  type         VARCHAR(32) NOT NULL DEFAULT 'info',
  target       VARCHAR(16) NOT NULL DEFAULT 'all',
  target_value VARCHAR(128) NOT NULL DEFAULT '',
  recipients   INTEGER     NOT NULL DEFAULT 0,
  created_at   TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_notification_broadcasts_type CHECK (type IN ('info','warning','success','error','alert'))
);

UPDATE notifications n
   SET broadcast_id = NULL
 WHERE n.broadcast_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM notification_broadcasts b WHERE b.id = n.broadcast_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'notification_broadcasts'::regclass AND conname = 'chk_notification_broadcasts_type'
  ) THEN
    ALTER TABLE notification_broadcasts ADD CONSTRAINT chk_notification_broadcasts_type
      CHECK (type IN ('info','warning','success','error','alert'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'notifications'::regclass AND conname = 'fk_notifications_broadcast'
  ) AND NOT EXISTS (
    SELECT 1 FROM pg_constraint c
      JOIN pg_class rt ON rt.oid = c.confrelid
     WHERE c.conrelid = 'notifications'::regclass
       AND c.contype = 'f'
       AND rt.relname = 'notification_broadcasts'
  ) THEN
    ALTER TABLE notifications ADD CONSTRAINT fk_notifications_broadcast
      FOREIGN KEY (broadcast_id) REFERENCES notification_broadcasts(id) ON DELETE SET NULL;
  END IF;
END $$;

-- =============================================================================
-- 22. Schema migrations/version — runtime guard cho api/services/schema.php
-- =============================================================================
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       VARCHAR(128) NOT NULL DEFAULT '',
  applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Tương thích DB cũ đã có bảng schema_migrations theo dạng khác (ví dụ
-- id TEXT PRIMARY KEY + applied_at, không có version/name): bổ sung cột và
-- ghi version kèm id deterministic để không đụng các dòng migration khác.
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
    VALUES ('agriscan_schema_v3', 3, '002_job_statuses_and_indexes')
    ON CONFLICT DO NOTHING;
  ELSE
    INSERT INTO schema_migrations (version, name)
    VALUES (3, '002_job_statuses_and_indexes')
    ON CONFLICT (version) DO NOTHING;
  END IF;
END $$;
