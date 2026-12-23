#!/usr/bin/env node
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 *
 * Kiểm tra nhanh db/seed_data.sql sau khi regenerate:
 *   1. UTF-8 hợp lệ, không có ký tự thay thế (U+FFFD)
 *   2. Không còn các chuỗi tiếng Việt garbled đã biết
 *   3. scans.crop_id không hardcode số 1/2/3 (phải là subquery theo slug)
 *   4. Mọi INSERT đều có ON CONFLICT ... DO NOTHING (idempotent)
 *   5. Version schema_migrations khớp giữa schema.php / schema.sql / migrations
 *   6. CHECK job_runs.last_status chứa đủ status mà api/services/jobs.php ghi
 *   7. Các bảng/cột chính (sessions, articles.published_at, official_ingest,
 *      notifications, job_runs, crop_disease_alerts…) còn trong schema.sql
 *
 * Chạy: node db/validate_seed.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, 'seed_data.sql');
const errors = [];
const warnings = [];

let sql;
try {
  sql = fs.readFileSync(file, 'utf8');
} catch (err) {
  console.error('Không đọc được ' + file + ': ' + err.message);
  process.exit(1);
}

// 1. UTF-8 / replacement character
if (sql.includes('\uFFFD')) {
  errors.push('Có ký tự thay thế Unicode (U+FFFD) trong seed_data.sql');
}
// Buffer check: round-trip UTF-8 must be identical
const buf = fs.readFileSync(file);
if (Buffer.from(buf.toString('utf8'), 'utf8').compare(buf) !== 0) {
  errors.push('seed_data.sql không phải UTF-8 hợp lệ');
}

// 2. Garbled Vietnamese phrases from earlier seed versions
const garbled = [
  'Nguyên nhãn', 'khoá học', 'Ném Sinh', 'Hư hỏng', 'việt chức',
  'tẩm máp', 'Đẻ trục', 'thuốc insecticidal', 'Sâu Nâu Rùa', 'thâm thâm',
  'Kinh nghiệp', 'Cận thể', 'bón thận', 'luân hóa', 'Sớm cho thu hoạch',
];
for (const phrase of garbled) {
  if (sql.includes(phrase)) errors.push('Còn chuỗi garbled: ' + JSON.stringify(phrase));
}

// 3. scans.crop_id must be subquery by slug, not numeric literal
const scansMatch = sql.match(/INSERT INTO scans \(([\s\S]*?)\nON CONFLICT \(id\) DO NOTHING;/);
if (!scansMatch) {
  errors.push('Không tìm thấy block INSERT INTO scans');
} else {
  const cols = scansMatch[1].split('\n')[0];
  if (!/crop_id/.test(cols)) errors.push('Block scans không có cột crop_id');
  const badCropId = /^\s*\('S\d+',\s*[123]\s*,/m.test(scansMatch[1]);
  if (badCropId) errors.push('scans.crop_id còn hardcode số 1/2/3');
  if (!/SELECT id FROM crops WHERE slug = '/.test(scansMatch[1])) {
    errors.push('scans.crop_id không dùng subquery (SELECT id FROM crops WHERE slug = ...)');
  }
}

// 4. Idempotent: every INSERT has ON CONFLICT ... DO NOTHING
const inserts = sql.match(/INSERT INTO /g) || [];
const conflicts = sql.match(/ON CONFLICT[\s\S]*?DO NOTHING;/g) || [];
if (inserts.length !== conflicts.length) {
  errors.push('Số INSERT (' + inserts.length + ') khác số ON CONFLICT ... DO NOTHING (' + conflicts.length + ')');
}

// 5-7. Đối chiếu schema/migration/schema.php và code jobs
const rootDir = path.join(__dirname, '..');
const readRoot = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8');

try {
  const schemaSql = readRoot('db/agriscan_schema_postgres.sql');
  const schemaPhp = readRoot('api/services/schema.php');
  const jobsPhp = readRoot('api/services/jobs.php');
  const migDir = path.join(__dirname, 'migrations');
  const migFiles = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();

  // 5. schema_migrations version — Phase 4: version hiện tại là 3 ở cả 3 nơi
  const EXPECTED_SCHEMA_VERSION = 3;
  const mPhp = schemaPhp.match(/function agriscanSchemaVersion\(\)\s*\{\s*return\s+(\d+)\s*;/);
  const phpVer = mPhp ? parseInt(mPhp[1], 10) : null;
  if (!mPhp) errors.push('Không tìm thấy agriscanSchemaVersion() trong api/services/schema.php');
  else if (phpVer !== EXPECTED_SCHEMA_VERSION) {
    errors.push('agriscanSchemaVersion()=' + phpVer + ', kỳ vọng ' + EXPECTED_SCHEMA_VERSION);
  }

  if (!/CREATE TABLE IF NOT EXISTS schema_migrations\b/.test(schemaSql)) {
    errors.push('schema.sql thiếu bảng schema_migrations');
  }
  const schemaVers = [...schemaSql.matchAll(/INSERT INTO schema_migrations \(version, name\)\s*VALUES\s*\((\d+),/g)]
    .map((m) => parseInt(m[1], 10));
  if (!schemaVers.length) {
    errors.push('schema.sql thiếu INSERT INTO schema_migrations');
  } else {
    const schemaMax = Math.max(...schemaVers);
    if (schemaMax !== EXPECTED_SCHEMA_VERSION) {
      errors.push('schema.sql version=' + schemaMax + ', kỳ vọng ' + EXPECTED_SCHEMA_VERSION);
    }
    if (phpVer !== null && schemaMax !== phpVer) {
      errors.push('Version lệch: schema.php=' + phpVer + ', schema.sql=' + schemaMax);
    }
  }

  if (!migFiles.some((f) => /^002_.*\.sql$/.test(f))) {
    errors.push('Thiếu migration 002_*.sql trong db/migrations');
  }

  let maxMig = 0;
  for (const f of migFiles) {
    const ms = readRoot('db/migrations/' + f);
    const vers = [...ms.matchAll(/INSERT INTO schema_migrations \(version, name\)\s*VALUES\s*\((\d+),/g)]
      .map((m) => parseInt(m[1], 10));
    if (vers.length) maxMig = Math.max(maxMig, ...vers);
  }
  if (maxMig !== EXPECTED_SCHEMA_VERSION) {
    errors.push('migration max version=' + maxMig + ', kỳ vọng ' + EXPECTED_SCHEMA_VERSION);
  }
  if (phpVer !== null && maxMig !== phpVer) {
    errors.push('Version lệch: schema.php=' + phpVer + ', migration max=' + maxMig);
  }

  // 6. job_runs.last_status CHECK vs jobs.php statuses
  const mStatus = jobsPhp.match(/in_array\(\$status,\s*\[([^\]]+)\]/);
  if (!mStatus) {
    errors.push('Không tìm thấy danh sách status trong api/services/jobs.php');
  } else {
    const statuses = [...mStatus[1].matchAll(/'([^']*)'/g)].map((m) => m[1]);
    const mCheck = schemaSql.match(/chk_job_runs_last_status\s+CHECK\s*\(\s*last_status\s+IN\s*\(([^)]*)\)/);
    if (!mCheck) {
      errors.push('schema.sql thiếu CHECK chk_job_runs_last_status');
    } else {
      const allowed = [...mCheck[1].matchAll(/'([^']*)'/g)].map((m) => m[1]);
      for (const st of statuses) {
        if (!allowed.includes(st)) errors.push("job_runs CHECK thiếu status '" + st + "'");
      }
    }
  }

  // 7. Các bảng/cột chính mà controller/job/service đang query (tĩnh, không
  //    parse câu SQL động — chỉ kiểm tra column có mặt trong CREATE TABLE)
  const requiredCols = [
    ['articles', 'published_at'],
    ['official_ingest', 'alert_id'],
    ['official_ingest', 'status'],
    ['notifications', 'broadcast_id'],
    ['notifications', 'type'],
    ['notifications', 'data'],
    ['notifications', 'user_id'],
    ['notifications', 'created_at'],
    ['notification_broadcasts', 'id'],
    ['notification_broadcasts', 'type'],
    ['job_runs', 'last_status'],
    ['sessions', 'id'],
    ['schema_migrations', 'version'],
    ['crop_disease_alerts', 'external_id'],
    ['crop_disease_alerts', 'source'],
    ['crop_disease_alerts', 'valid_to'],
    ['scans', 'deleted_at'],
    ['guides', 'is_published'],
    ['guides', 'sort_order'],
    ['audit_log', 'action'],
    ['audit_log', 'target_table'],
    ['audit_log', 'created_at'],
    ['disease_reports', 'status'],
    ['disease_reports', 'created_at'],
    ['chat_messages', 'user_id'],
    ['chat_messages', 'created_at'],
  ];
  for (const [table, col] of requiredCols) {
    const block = schemaSql.match(new RegExp('CREATE TABLE IF NOT EXISTS ' + table + ' \\(([\\s\\S]*?)\\n\\);'));
    if (!block) {
      errors.push('schema.sql thiếu bảng ' + table);
    } else if (!new RegExp('\\b' + col + '\\b').test(block[1])) {
      errors.push('schema.sql thiếu cột ' + table + '.' + col);
    }
  }

  // 8. Index chính cho các query đã kiểm ở Phase 3
  const requiredIndexes = [
    'idx_notifications_read',
    'idx_notifications_user_created',
    'idx_notifications_broadcast',
    'idx_notifications_alert_id',
    'idx_scans_user_deleted_created',
    'idx_scans_deleted_created',
    'idx_reports_status_created',
    'idx_crop_alerts_dispatch',
    'idx_ingest_status',
    'idx_ingest_created',
    'idx_audit_action_created',
    'idx_audit_target_created',
    'idx_guides_published_sort',
    'idx_weather_fetched_at',
  ];
  for (const idx of requiredIndexes) {
    if (!new RegExp('CREATE (UNIQUE )?INDEX IF NOT EXISTS ' + idx + '\\b').test(schemaSql)) {
      errors.push('schema.sql thiếu index ' + idx);
    }
  }
} catch (err) {
  errors.push('Không đọc được file schema/migration: ' + err.message);
}

// 9. Quét SQL tĩnh trong api/{controllers,services,jobs,middleware} ↔ schema
try {
  const { validateApiSql } = require('./validate_sql');
  const schemaSql = readRoot('db/agriscan_schema_postgres.sql');
  const migDir = path.join(__dirname, 'migrations');
  const migFiles = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
  const migSqls = migFiles.map((f) => readRoot('db/migrations/' + f));
  const scan = validateApiSql(rootDir, schemaSql, migSqls);
  errors.push(...scan.errors);
  warnings.push(...scan.warnings);
  if (process.env.VALIDATE_SQL_VERBOSE === '1') {
    console.log(
      'validate_sql: quét ' + scan.totals.files + ' file PHP, ' + scan.tableCount + ' bảng schema; ' +
      'INSERT=' + scan.totals.insert + ', UPDATE=' + scan.totals.update + ', FROM/JOIN=' + scan.totals.select +
      ', lỗi=' + scan.errors.length + ', cảnh báo=' + scan.warnings.length
    );
  }
} catch (err) {
  errors.push('Không chạy được static SQL scan: ' + err.message);
}

if (warnings.length) {
  console.warn('validate_seed: ' + warnings.length + ' cảnh báo SQL (không fail):');
  for (const w of warnings.slice(0, 20)) console.warn('  ! ' + w);
  if (warnings.length > 20) console.warn('  ... và ' + (warnings.length - 20) + ' cảnh báo khác');
}

if (errors.length) {
  console.error('validate_seed: FAIL (' + errors.length + ')');
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}

console.log('validate_seed: OK — ' + inserts.length + ' INSERT idempotent, UTF-8 sạch, crop_id theo slug, schema version=3, static SQL khớp schema.');
