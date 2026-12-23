<?php
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Runtime schema upgrades.
 *
 * Dev databases were created from older versions of db/agriscan_schema_postgres.sql.
 * Every upgrade here is idempotent (IF NOT EXISTS / ON CONFLICT / pg_constraint
 * checks) so it is safe to run on every boot, and the same statements are mirrored
 * in the schema file + db/migrations/001_consolidate_schema.sql and
 * db/migrations/002_job_statuses_and_indexes.sql (run in order 001 → 002).
 *
 * Current schema version: 3. ensureDbSchema() only skips full DDL when
 * schema_migrations.MAX(version) >= 3 (see agriscanSchemaVersion()).
 */

require_once __DIR__ . '/provinces.php';

/**
 * Crop catalogue used by scans, alerts and preferences.
 * `fruit` is kept for rows created before the 9-crop scan picker existed;
 * `other` is not a real crop and is hidden from the preference list.
 */
function agriscanCrops() {
    return [
        // slug        name          label        icon
        ['rice',      'Lúa nước',    'Lúa',       'eco'],
        ['tomato',    'Cà chua',     'Cà chua',   'nature'],
        ['fruit',     'Trái cây',    'Trái cây',  'apple'],
        ['maize',     'Ngô',         'Ngô',       'eco'],
        ['potato',    'Khoai tây',   'Khoai tây', 'eco'],
        ['coffee',    'Cà phê',      'Cà phê',    'eco'],
        ['pepper',    'Hồ tiêu',     'Hồ tiêu',   'eco'],
        ['soybean',   'Đậu nành',    'Đậu nành',  'nature'],
        ['vegetable', 'Rau cải',     'Rau cải',   'nature'],
        ['other',     'Cây khác',    'Cây khác',  'eco'],
    ];
}

/** True when constraint `$name` exists on `$table` (idempotent DDL helper). */
function agriscanConstraintExists($pdo, $table, $name) {
    $stmt = $pdo->prepare(
        "SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass(?) AND conname = ? LIMIT 1"
    );
    $stmt->execute([$table, $name]);
    return (bool) $stmt->fetchColumn();
}

/** Add a CHECK constraint once. `$table`, `$name`, `$expr` are trusted constants. */
function ensureCheck($pdo, $table, $name, $expr) {
    if (agriscanConstraintExists($pdo, $table, $name)) return;
    $pdo->exec("ALTER TABLE $table ADD CONSTRAINT $name CHECK ($expr)");
}

/** Add a FOREIGN KEY constraint once. */
function ensureForeignKey($pdo, $table, $name, $column, $refTable, $refColumn, $onDelete = 'SET NULL') {
    if (agriscanConstraintExists($pdo, $table, $name)) return;
    $pdo->exec(
        "ALTER TABLE $table ADD CONSTRAINT $name FOREIGN KEY ($column)
         REFERENCES $refTable($refColumn) ON DELETE $onDelete"
    );
}

/**
 * True nếu đã có FK trên `$table.$column` trỏ tới `$refTable` (kể cả tên khác,
 * ví dụ DB live có sẵn notifications_broadcast_id_fkey ON DELETE CASCADE).
 */
function agriscanForeignKeyExists($pdo, $table, $column, $refTable) {
    $stmt = $pdo->prepare(
        "SELECT 1 FROM pg_constraint c
           JOIN pg_class rt ON rt.oid = c.confrelid
           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
          WHERE c.conrelid = to_regclass(?) AND c.contype = 'f'
            AND rt.relname = ? AND a.attname = ? LIMIT 1"
    );
    $stmt->execute([$table, $refTable, $column]);
    return (bool) $stmt->fetchColumn();
}

function ensureCrops($pdo) {
    $stmt = $pdo->prepare(
        "INSERT INTO crops (slug, name, label, icon) VALUES (?, ?, ?, ?)
         ON CONFLICT (slug) DO NOTHING"
    );
    foreach (agriscanCrops() as $crop) {
        $stmt->execute($crop);
    }
}

function ensureScanSchema($pdo) {
    $pdo->exec("ALTER TABLE scans ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP NULL");
    $pdo->exec("CREATE INDEX IF NOT EXISTS idx_scans_user_deleted_created ON scans (user_id, deleted_at, created_at DESC)");
    $pdo->exec("CREATE INDEX IF NOT EXISTS idx_scans_deleted_created ON scans (deleted_at, created_at DESC)");
}

function ensureArticlesSchema($pdo) {
    // published_at được thêm để chuẩn bị sort tuyệt đối; API hiện vẫn ORDER BY time.
    $pdo->exec("ALTER TABLE articles ADD COLUMN IF NOT EXISTS published_at TIMESTAMP NULL");
    $pdo->exec(
        "UPDATE articles
            SET published_at = CASE
                  WHEN time ~ '^[0-9]+ phút' THEN created_at - make_interval(mins  => substring(time from '^([0-9]+)')::int)
                  WHEN time ~ '^[0-9]+ giờ'  THEN created_at - make_interval(hours => substring(time from '^([0-9]+)')::int)
                  WHEN time ~ '^[0-9]+ ngày' THEN created_at - make_interval(days  => substring(time from '^([0-9]+)')::int)
                  ELSE created_at
                END
          WHERE published_at IS NULL"
    );
    $pdo->exec("CREATE INDEX IF NOT EXISTS idx_articles_published ON articles (published_at DESC)");
}

function ensureGuideSchema($pdo) {
    $hasUnique = $pdo->query(
        "SELECT 1 FROM pg_indexes
          WHERE schemaname = current_schema()
            AND tablename = 'guide_sections'
            AND indexname IN ('uq_guide_sections_guide_sort', 'guide_sections_guide_id_sort_order_key')
          LIMIT 1"
    )->fetchColumn();
    if (!$hasUnique) {
        // Dữ liệu cũ có thể trùng sort_order → đánh số lại 1..N theo guide.
        $pdo->exec(
            "WITH ranked AS (
               SELECT id, row_number() OVER (PARTITION BY guide_id ORDER BY sort_order, id) AS rn
                 FROM guide_sections
             )
             UPDATE guide_sections gs
                SET sort_order = r.rn
               FROM ranked r
              WHERE r.id = gs.id AND gs.sort_order <> r.rn"
        );
        $pdo->exec(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_guide_sections_guide_sort
               ON guide_sections (guide_id, sort_order)"
        );
    }
}

function ensureAlertSchema($pdo) {
    // GĐ1 — cảnh báo theo khu vực.
    $pdo->exec("ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS province VARCHAR(64) NOT NULL DEFAULT ''");

    // GĐ2 — nguồn cảnh báo, điểm rủi ro, thời hạn hiệu lực, khoá chống trùng.
    $pdo->exec("ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS source VARCHAR(16) NOT NULL DEFAULT 'manual'");
    $pdo->exec("ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS risk_score SMALLINT NOT NULL DEFAULT 0");
    $pdo->exec("ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS valid_from DATE NULL");
    $pdo->exec("ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS valid_to DATE NULL");
    $pdo->exec("ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS external_id VARCHAR(160) NOT NULL DEFAULT ''");
    $pdo->exec("ALTER TABLE crop_disease_alerts ADD COLUMN IF NOT EXISTS source_url VARCHAR(512) NOT NULL DEFAULT ''");

    ensureCheck($pdo, 'crop_disease_alerts', 'chk_crop_alerts_source',
        "source IN ('manual','official','weather','community')");
    ensureCheck($pdo, 'crop_disease_alerts', 'chk_crop_alerts_risk_score',
        "risk_score BETWEEN 0 AND 100");

    $pdo->exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_crop_alerts_external
           ON crop_disease_alerts (external_id) WHERE external_id <> ''"
    );
    $pdo->exec("CREATE INDEX IF NOT EXISTS idx_crop_alerts_province ON crop_disease_alerts (province)");
    $pdo->exec("CREATE INDEX IF NOT EXISTS idx_crop_alerts_valid_to ON crop_disease_alerts (valid_to)");
    $pdo->exec("CREATE INDEX IF NOT EXISTS idx_crop_alerts_source ON crop_disease_alerts (source)");
    $pdo->exec(
        "CREATE INDEX IF NOT EXISTS idx_crop_alerts_dispatch
           ON crop_disease_alerts (is_active, crop_id, province, valid_to)"
    );
}

function ensureJobSchema($pdo) {
    $pdo->exec(
        "CREATE TABLE IF NOT EXISTS weather_snapshots (
           id         BIGSERIAL PRIMARY KEY,
           province   VARCHAR(64) NOT NULL,
           fetched_at TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
           forecast   JSONB       NOT NULL
         )"
    );
    $pdo->exec(
        "CREATE INDEX IF NOT EXISTS idx_weather_province_time
           ON weather_snapshots (province, fetched_at DESC)"
    );
    $pdo->exec("CREATE INDEX IF NOT EXISTS idx_weather_fetched_at ON weather_snapshots (fetched_at)");

    $pdo->exec(
        "CREATE TABLE IF NOT EXISTS job_runs (
           name             VARCHAR(48) PRIMARY KEY,
           last_run_at      TIMESTAMP   NULL,
           last_status      VARCHAR(16) NOT NULL DEFAULT '',
           last_message     TEXT        NOT NULL DEFAULT '',
           last_duration_ms INTEGER     NOT NULL DEFAULT 0
         )"
    );
    $jobStatusCheck = "last_status IN ('','ok','error','skipped','running','degraded','locked')";
    $jobDef = null;
    if (agriscanConstraintExists($pdo, 'job_runs', 'chk_job_runs_last_status')) {
        $jobDef = $pdo->query(
            "SELECT pg_get_constraintdef(oid) FROM pg_constraint
              WHERE conrelid = to_regclass('job_runs')
                AND conname = 'chk_job_runs_last_status' LIMIT 1"
        )->fetchColumn();
    }
    if ($jobDef === false || $jobDef === null
        || strpos((string) $jobDef, 'running') === false
        || strpos((string) $jobDef, 'degraded') === false
        || strpos((string) $jobDef, 'locked') === false
    ) {
        // DB cũ có CHECK chỉ cho phép ('','ok','error','skipped') → thay thế.
        $pdo->exec("ALTER TABLE job_runs DROP CONSTRAINT IF EXISTS chk_job_runs_last_status");
        $pdo->exec("ALTER TABLE job_runs ADD CONSTRAINT chk_job_runs_last_status CHECK ($jobStatusCheck)");
    }
}

function ensureOfficialSchema($pdo) {
    $pdo->exec(
        "CREATE TABLE IF NOT EXISTS official_ingest (
           id           BIGSERIAL PRIMARY KEY,
           source_url   VARCHAR(512)  NOT NULL,
           title        TEXT          NOT NULL,
           published_at DATE          NULL,
           province     VARCHAR(64)   NOT NULL DEFAULT '',
           crop_slug    VARCHAR(32)   NOT NULL DEFAULT '',
           disease_name VARCHAR(128)  NOT NULL DEFAULT '',
           disease_label VARCHAR(128)  NOT NULL DEFAULT '',
           severity     VARCHAR(32)   NOT NULL DEFAULT 'warning',
           summary      TEXT          NOT NULL DEFAULT '',
           status       VARCHAR(16)   NOT NULL DEFAULT 'pending',
           alert_id     VARCHAR(32)   NULL,
           created_at   TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
           reviewed_at  TIMESTAMP     NULL,
           UNIQUE (source_url, disease_label, province)
         )"
    );
    ensureCheck($pdo, 'official_ingest', 'chk_official_ingest_severity',
        "severity IN ('healthy','warning','danger')");
    ensureCheck($pdo, 'official_ingest', 'chk_official_ingest_status',
        "status IN ('pending','approved','rejected')");
    if (!agriscanConstraintExists($pdo, 'official_ingest', 'fk_official_ingest_alert')
        && !agriscanForeignKeyExists($pdo, 'official_ingest', 'alert_id', 'crop_disease_alerts')) {
        // Dọn alert_id treo trước khi thêm FK.
        $pdo->exec(
            "UPDATE official_ingest oi
                SET alert_id = NULL
              WHERE oi.alert_id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM crop_disease_alerts a WHERE a.id = oi.alert_id)"
        );
        ensureForeignKey($pdo, 'official_ingest', 'fk_official_ingest_alert',
            'alert_id', 'crop_disease_alerts', 'id', 'SET NULL');
    }
    $pdo->exec("CREATE INDEX IF NOT EXISTS idx_ingest_status ON official_ingest (status, created_at DESC)");
    $pdo->exec("CREATE INDEX IF NOT EXISTS idx_ingest_created ON official_ingest (created_at DESC)");
}

function ensureReportSchema($pdo) {
    $pdo->exec(
        "CREATE TABLE IF NOT EXISTS disease_reports (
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
         )"
    );
    ensureCheck($pdo, 'disease_reports', 'chk_disease_reports_status',
        "status IN ('pending','verified','rejected')");
    $pdo->exec(
        "CREATE INDEX IF NOT EXISTS idx_reports_cluster
           ON disease_reports (province, crop_slug, created_at DESC)"
    );
    $pdo->exec(
        "CREATE INDEX IF NOT EXISTS idx_reports_user
           ON disease_reports (user_id, created_at DESC)"
    );
    $pdo->exec(
        "CREATE INDEX IF NOT EXISTS idx_reports_status_created
           ON disease_reports (status, created_at DESC)"
    );
    $pdo->exec(
        "CREATE TABLE IF NOT EXISTS disease_report_votes (
           report_id  VARCHAR(32) NOT NULL REFERENCES disease_reports(id) ON DELETE CASCADE,
           user_id    INTEGER     NOT NULL REFERENCES users(id) ON DELETE CASCADE,
           created_at TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
           PRIMARY KEY (report_id, user_id)
         )"
    );
}

function ensureAdminSchema($pdo) {
    // Khóa / xóa mềm người dùng (admin app).
    $pdo->exec("ALTER TABLE users ADD COLUMN IF NOT EXISTS status VARCHAR(16) NOT NULL DEFAULT 'active'");
    $pdo->exec("ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMP NULL");
    $pdo->exec("ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_reason TEXT NOT NULL DEFAULT ''");
    $pdo->exec("ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP NULL");
    ensureCheck($pdo, 'users', 'chk_users_status', "status IN ('active','suspended','deleted')");
    $pdo->exec("CREATE INDEX IF NOT EXISTS idx_users_status ON users (status)");
    $pdo->exec("CREATE INDEX IF NOT EXISTS idx_users_deleted ON users (deleted_at)");

    // Cẩm nang: thứ tự + bật/tắt.
    $pdo->exec("ALTER TABLE guides ADD COLUMN IF NOT EXISTS sort_order SMALLINT NOT NULL DEFAULT 0");
    $pdo->exec("ALTER TABLE guides ADD COLUMN IF NOT EXISTS is_published SMALLINT NOT NULL DEFAULT 1");
    ensureCheck($pdo, 'guides', 'chk_guides_is_published', "is_published IN (0,1)");
    $pdo->exec("CREATE INDEX IF NOT EXISTS idx_guides_published_sort ON guides (is_published, sort_order)");

    // Báo cáo do AI tổng hợp, lưu lại để tra cứu.
    $pdo->exec(
        "CREATE TABLE IF NOT EXISTS admin_reports (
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
         )"
    );
    $pdo->exec(
        "CREATE INDEX IF NOT EXISTS idx_admin_reports_created
           ON admin_reports (created_at DESC)"
    );

    // Mỗi lần gửi thông báo hàng loạt.
    $pdo->exec(
        "CREATE TABLE IF NOT EXISTS notification_broadcasts (
           id           VARCHAR(32) PRIMARY KEY,
           title        VARCHAR(255) NOT NULL,
           body         TEXT        NOT NULL,
           type         VARCHAR(32) NOT NULL DEFAULT 'info',
           target       VARCHAR(16) NOT NULL DEFAULT 'all',
           target_value VARCHAR(128) NOT NULL DEFAULT '',
           recipients   INTEGER     NOT NULL DEFAULT 0,
           created_at   TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP
         )"
    );
    ensureCheck($pdo, 'notification_broadcasts', 'chk_notification_broadcasts_type',
        "type IN ('info','warning','success','error','alert')");

    $pdo->exec("ALTER TABLE notifications ADD COLUMN IF NOT EXISTS broadcast_id VARCHAR(32) NULL");
    if (!agriscanConstraintExists($pdo, 'notifications', 'fk_notifications_broadcast')
        && !agriscanForeignKeyExists($pdo, 'notifications', 'broadcast_id', 'notification_broadcasts')) {
        // Dọn broadcast_id treo trước khi thêm FK.
        $pdo->exec(
            "UPDATE notifications n
                SET broadcast_id = NULL
              WHERE n.broadcast_id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM notification_broadcasts b WHERE b.id = n.broadcast_id)"
        );
        ensureForeignKey($pdo, 'notifications', 'fk_notifications_broadcast',
            'broadcast_id', 'notification_broadcasts', 'id', 'SET NULL');
    }
    $pdo->exec("CREATE INDEX IF NOT EXISTS idx_notifications_broadcast ON notifications (broadcast_id)");
    $pdo->exec("CREATE INDEX IF NOT EXISTS idx_notifications_alert_id ON notifications ((data->>'alertId'))");
    $pdo->exec("CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications (user_id, created_at DESC)");

    // Audit log filters: action/target_table + ORDER BY created_at DESC.
    $pdo->exec("CREATE INDEX IF NOT EXISTS idx_audit_action_created ON audit_log (action, created_at DESC)");
    $pdo->exec("CREATE INDEX IF NOT EXISTS idx_audit_target_created ON audit_log (target_table, created_at DESC)");
}

/** Bỏ các index trùng prefix/unique thừa (đồng bộ schema.sql + migration). */
function ensureIndexCleanup($pdo) {
    foreach ([
        'idx_crops_slug', 'idx_users_google_id', 'idx_users_email',
        'idx_sessions_user', 'idx_pipeline_scan', 'idx_detection_scan',
        'idx_section_guide', 'idx_section_guide_sort', 'idx_user_roles_name',
        'idx_user_roles_user', 'idx_guide_categories_slug', 'idx_guide_category_guide',
        'idx_user_crop_prefs_user', 'idx_crop_alerts_active', 'idx_notifications_user',
        'idx_audit_action', 'idx_audit_target']
        as $idx) {
        $pdo->exec("DROP INDEX IF EXISTS $idx");
    }
}

/** Phiên bản schema hiện tại (khớp db/agriscan_schema_postgres.sql + migrations). */
function agriscanSchemaVersion() {
    return 3;
}

/** Khóa advisory cố định cho việc nâng cấp schema (tránh 2 request chạy DDL cùng lúc). */
function agriscanSchemaLockKey() {
    return 748392615;
}

/** True nếu schema_migrations đã đạt version hiện tại; DB cũ chưa có bảng → false. */
function agriscanSchemaVersionIsCurrent($pdo, $version) {
    try {
        // to_regclass tránh ném lỗi "relation does not exist" (và tránh abort transaction)
        // trên DB cũ chưa có bảng schema_migrations.
        $exists = $pdo->query("SELECT to_regclass('schema_migrations') IS NOT NULL")->fetchColumn();
        if (!$exists) return false;
        // Bảng schema_migrations kiểu cũ (id/applied_at) chưa có cột version → chưa đạt.
        $hasVersion = $pdo->query(
            "SELECT 1 FROM information_schema.columns
              WHERE table_schema = current_schema()
                AND table_name = 'schema_migrations'
                AND column_name = 'version' LIMIT 1"
        )->fetchColumn();
        if (!$hasVersion) return false;
        $stmt = $pdo->query("SELECT MAX(version) FROM schema_migrations");
        return (int) $stmt->fetchColumn() >= (int) $version;
    } catch (Throwable $e) {
        // Chưa đọc được bảng version → chạy full ensure (idempotent).
        return false;
    }
}

function agriscanEnsureSchemaVersionTable($pdo) {
    $pdo->exec(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
           version    INTEGER PRIMARY KEY,
           name       VARCHAR(128) NOT NULL DEFAULT '',
           applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
         )"
    );
    // Tương thích bảng schema_migrations kiểu cũ (id TEXT PRIMARY KEY + applied_at):
    // bổ sung cột version/name để version guard hoạt động mà không đụng dữ liệu cũ.
    $pdo->exec("ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS version INTEGER");
    $pdo->exec("ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS name VARCHAR(128) NOT NULL DEFAULT ''");
}

/** Ghi version sau khi DDL xong; lỗi ghi version không được làm hỏng request. */
function agriscanSchemaRecordVersion($pdo, $version, $name = 'runtime-ensure') {
    try {
        agriscanEnsureSchemaVersionTable($pdo);
        $hasId = $pdo->query(
            "SELECT 1 FROM information_schema.columns
              WHERE table_schema = current_schema()
                AND table_name = 'schema_migrations'
                AND column_name = 'id' LIMIT 1"
        )->fetchColumn();
        $cols    = $hasId ? 'id, version, name' : 'version, name';
        $marks   = $hasId ? '?, ?, ?' : '?, ?';
        $conflict = $hasId ? 'ON CONFLICT DO NOTHING' : 'ON CONFLICT (version) DO NOTHING';
        $params  = $hasId
            ? ['agriscan_schema_v' . (int) $version, (int) $version, (string) $name]
            : [(int) $version, (string) $name];
        $stmt = $pdo->prepare(
            "INSERT INTO schema_migrations ($cols) VALUES ($marks) $conflict"
        );
        $stmt->execute($params);
        return true;
    } catch (Throwable $e) {
        error_log('agriscan schema version record failed: ' . $e->getMessage());
        return false;
    }
}

function ensureDbSchema($pdo) {
    static $done = false;
    if ($done) return;

    $version = agriscanSchemaVersion();

    // Fast path: DB đã ở version hiện tại → không chạy DDL nào.
    if (agriscanSchemaVersionIsCurrent($pdo, $version)) {
        $done = true;
        return;
    }

    $locked = false;
    try {
        // Blocking advisory lock: request khác chờ request đầu nâng cấp xong rồi tự
        // re-check version bên dưới và bỏ qua DDL. Nếu DB không hỗ trợ/không có
        // quyền lock → fallback chạy tiếp như hành vi cũ.
        try {
            $stmt = $pdo->prepare("SELECT pg_advisory_lock(?)");
            $stmt->execute([agriscanSchemaLockKey()]);
            $locked = true;
        } catch (Throwable $e) {
            error_log('agriscan schema advisory lock failed: ' . $e->getMessage());
        }

        // Double-check sau khi lấy lock (request khác có thể vừa migrate xong).
        if (agriscanSchemaVersionIsCurrent($pdo, $version)) {
            $done = true;
            return;
        }

        ensureCrops($pdo);
        ensureScanSchema($pdo);
        ensureArticlesSchema($pdo);
        ensureAlertSchema($pdo);
        ensureIndexCleanup($pdo);
        ensureGuideSchema($pdo);
        ensureJobSchema($pdo);
        ensureOfficialSchema($pdo);
        ensureReportSchema($pdo);
        ensureAdminSchema($pdo);

        // Ghi version sau khi toàn bộ DDL thành công; lỗi ghi version → lần sau
        // sẽ chạy lại full ensure (vẫn idempotent), không làm hỏng request.
        agriscanSchemaRecordVersion($pdo, $version, 'runtime-ensure');

        $done = true;
    } finally {
        if ($locked) {
            try {
                $pdo->prepare("SELECT pg_advisory_unlock(?)")->execute([agriscanSchemaLockKey()]);
            } catch (Throwable $e) {
                error_log('agriscan schema advisory unlock failed: ' . $e->getMessage());
            }
        }
    }
}
