-- Copyright 2026 Lê Ngọc Tân
-- SPDX-License-Identifier: Apache-2.0

-- =============================================================================
-- 002_job_statuses_and_indexes.sql — Idempotent migration (PostgreSQL 16)
--
-- Phase 3:
--   1. job_runs.last_status CHECK bổ sung các trạng thái job mới đang được
--      api/services/jobs.php ghi: 'running', 'degraded', 'locked'
--      (trước đây bị CHECK cũ chặn và phải fallback về 'error').
--   2. Index bổ sung theo query thật:
--      - notifications(user_id, created_at DESC): GET /notifications
--      - official_ingest(created_at DESC): admin list status=all
--      - audit_log(action, created_at DESC) / (target_table, created_at DESC):
--        thay cho index đơn (action) / (target_table, target_id).
--   3. Ghi version 3 vào schema_migrations.
--
-- Chạy:
--   ./db/migrations/run.sh
--   ./db/migrations/run.sh db/migrations/002_job_statuses_and_indexes.sql
--
-- Idempotent: chạy lại nhiều lần an toàn. Giả định DB đã có các bảng nền
-- (chạy 001 trước trên DB quá cũ); riêng job_runs/schema_migrations được tạo
-- IF NOT EXISTS để file vẫn chạy được trên DB đã consolidated.
-- =============================================================================

BEGIN;

-- 1. Bảng version & job_runs (phòng trường hợp DB chưa có job_runs)
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       VARCHAR(128) NOT NULL DEFAULT '',
  applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS job_runs (
  name             VARCHAR(48) PRIMARY KEY,
  last_run_at      TIMESTAMP   NULL,
  last_status      VARCHAR(16) NOT NULL DEFAULT '',
  last_message     TEXT        NOT NULL DEFAULT '',
  last_duration_ms INTEGER     NOT NULL DEFAULT 0
);

-- Thay CHECK cũ (chỉ '', ok, error, skipped) bằng tập trạng thái đầy đủ.
-- DROP + ADD là idempotent; ADD sẽ validate dữ liệu hiện có (các giá trị cũ
-- đều nằm trong tập mới nên không thể fail).
ALTER TABLE job_runs DROP CONSTRAINT IF EXISTS chk_job_runs_last_status;
ALTER TABLE job_runs ADD CONSTRAINT chk_job_runs_last_status
  CHECK (last_status IN ('','ok','error','skipped','running','degraded','locked'));

-- 2. Index bổ sung / thay thế
CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ingest_created
  ON official_ingest (created_at DESC);

DROP INDEX IF EXISTS idx_audit_action;
DROP INDEX IF EXISTS idx_audit_target;
CREATE INDEX IF NOT EXISTS idx_audit_action_created
  ON audit_log (action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_target_created
  ON audit_log (target_table, created_at DESC);

-- 3. Ghi version 3 (tương thích cả schema_migrations chuẩn lẫn bảng cũ id/applied_at)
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

COMMIT;
