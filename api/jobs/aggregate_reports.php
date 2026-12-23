<?php
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Job: gom báo cáo cộng đồng thành cảnh báo (GĐ4).
 *
 * Cứ mỗi giờ:
 *   1. Nhóm báo cáo 7 ngày qua theo (tỉnh, cây, bệnh) — nhãn bệnh được chuẩn
 *      hoá (trim/bỏ dấu/case fold) để "Đạo ôn" và "đạo ôn" không tạo 2 cảnh báo.
 *   2. Nhóm có >= COMMUNITY_MIN_USERS người khác nhau → upsert alert
 *      source='community', hiệu lực 7 ngày. Nếu đang có alert active cho cùng
 *      cụm thì tái sử dụng (idempotent); nếu chưa/đã hết hạn thì tạo alert id
 *      mới cho đợt bùng phát mới để thông báo được gửi lại.
 *   3. Gửi thông báo trong app cho người cùng tỉnh đang theo dõi cây đó
 *      (chỉ user active, mỗi người 1 thông báo/alert, batch insert).
 *   4. Tắt alert cộng đồng đã hết hạn hoặc không còn cụm đủ ngưỡng.
 *
 * Toàn bộ job nằm trong một transaction (hoặc SAVEPOINT nếu caller đã mở
 * transaction — vd integration test).
 *
 * Chạy: php jobs/run.php aggregate-reports
 */

require_once __DIR__ . '/../services/schema.php';
require_once __DIR__ . '/../services/jobs.php';
require_once __DIR__ . '/../services/disease_risk.php';

/**
 * Chuẩn hoá nhãn bệnh để gom cụm (bỏ dấu/case fold/khoảng trắng thừa).
 * Fallback lowercase nếu vnFold rỗng (vd nhãn toàn ký tự đặc biệt).
 */
function aggregateNormalizeLabel($label) {
    $raw = trim((string) $label);
    $norm = riskNormalizeName($raw);
    return $norm !== '' ? $norm : mb_strtolower($raw, 'UTF-8');
}

/**
 * Khoá gom cụm ổn định cho (tỉnh, cây, bệnh đã chuẩn hoá).
 */
function aggregateClusterKey($province, $cropSlug, $label) {
    $slug = trim((string) $cropSlug) ?: 'other';
    return trim((string) $province) . '|' . $slug . '|' . aggregateNormalizeLabel($label);
}

function jobAggregateReports($pdo) {
    ensureDbSchema($pdo);

    $minUsers = (int) (getenv('COMMUNITY_MIN_USERS') ?: 3);
    if ($minUsers < 2) $minUsers = 2;

    return jobWithTransaction($pdo, function ($pdo) use ($minUsers) {
        // Tắt alert cộng đồng đã hết hạn trước khi tìm alert active để tái sử dụng.
        $expired = (int) $pdo->exec(
            "UPDATE crop_disease_alerts
                SET is_active = 0, updated_at = CURRENT_TIMESTAMP
              WHERE source = 'community' AND is_active = 1
                AND valid_to IS NOT NULL AND valid_to < CURRENT_DATE"
        );

        // Chỉ tính báo cáo chưa bị từ chối và của user còn active.
        $stmt = $pdo->query(
            "SELECT r.province, r.crop_slug, r.disease_label, r.user_id, r.status
               FROM disease_reports r
               JOIN users u ON u.id = r.user_id
              WHERE r.status <> 'rejected'
                AND r.province <> ''
                AND r.created_at >= NOW() - INTERVAL '7 days'
                AND u.deleted_at IS NULL
                AND COALESCE(u.status, 'active') = 'active'"
        );

        $groups = [];
        foreach ($stmt->fetchAll() as $row) {
            $province = trim((string) $row['province']);
            if ($province === '') continue;
            $cropSlug = trim((string) ($row['crop_slug'] ?? '')) ?: 'other';
            $rawLabel = trim((string) ($row['disease_label'] ?? ''));
            if ($rawLabel === '') $rawLabel = 'Bệnh chưa xác định';
            $normLabel = aggregateNormalizeLabel($rawLabel);

            $key = aggregateClusterKey($province, $cropSlug, $rawLabel);
            if (!isset($groups[$key])) {
                $groups[$key] = [
                    'key'       => $key,
                    'province'  => $province,
                    'crop_slug' => $cropSlug,
                    'label'     => $rawLabel,
                    'norm'      => $normLabel,
                    'users'     => [],
                ];
            }
            if ($groups[$key]['label'] === '' && $rawLabel !== '') {
                $groups[$key]['label'] = $rawLabel;
            }
            $uid = (int) $row['user_id'];
            $groups[$key]['users'][$uid] = true;
        }

        $clusters = [];
        foreach ($groups as $g) {
            $users = count($g['users']);
            if ($users < $minUsers) continue;
            $g['users'] = $users;
            $clusters[] = $g;
        }
        usort($clusters, function ($a, $b) {
            return $b['users'] <=> $a['users'];
        });

        $cropStmt = $pdo->prepare("SELECT id, label FROM crops WHERE slug = ? LIMIT 1");
        $cropCache = [];
        $findActive = $pdo->prepare(
            "SELECT id, external_id, disease_label
               FROM crop_disease_alerts
              WHERE source = 'community' AND is_active = 1
                AND crop_id = ? AND province = ?
                AND (valid_to IS NULL OR valid_to >= CURRENT_DATE)
              ORDER BY created_at DESC"
        );
        $upsert = $pdo->prepare(
            "INSERT INTO crop_disease_alerts
               (id, crop_id, disease_name, disease_label, severity, season_months, province,
                description, recommendation, is_active, source, risk_score,
                valid_from, valid_to, external_id, source_url)
             VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, 1, 'community', 0, ?, ?, ?, '')
             ON CONFLICT (external_id) WHERE external_id <> ''
             DO UPDATE SET severity       = EXCLUDED.severity,
                           description    = EXCLUDED.description,
                           recommendation = EXCLUDED.recommendation,
                           valid_from     = EXCLUDED.valid_from,
                           valid_to       = EXCLUDED.valid_to,
                           is_active      = 1,
                           updated_at     = CURRENT_TIMESTAMP"
        );
        $recipientsStmt = $pdo->prepare(
            "SELECT DISTINCT u.id
               FROM users u
               JOIN user_profiles p ON p.user_id = u.id AND p.province = ?
               JOIN user_crop_preferences pref
                    ON pref.user_id = u.id AND pref.crop_id = ? AND pref.is_active = 1
              WHERE u.deleted_at IS NULL
                AND COALESCE(u.status, 'active') = 'active'
                AND NOT EXISTS (
                    SELECT 1 FROM notifications n
                     WHERE n.user_id = u.id
                       AND n.data->>'alertId' = ?
              )"
        );

        $today = date('Y-m-d');
        $validTo = date('Y-m-d', strtotime('+7 days'));
        $alertCount = 0;
        $activeKeys = [];
        $notes = [];

        $recommendation = 'Đây là tín hiệu từ cộng đồng, chưa phải kết luận của cơ quan chuyên môn. '
            . 'Kiểm tra đồng ruộng, đối chiếu với khuyến nông địa phương và chỉ xử lý khi xác định đúng bệnh.';

        foreach ($clusters as $c) {
            $slug = $c['crop_slug'];
            if (!array_key_exists($slug, $cropCache)) {
                $cropStmt->execute([$slug]);
                $cropCache[$slug] = $cropStmt->fetch() ?: null;
            }
            $crop = $cropCache[$slug];
            if (!$crop) continue;

            $users = $c['users'];
            $severity = $users >= 5 ? 'danger' : 'warning';
            $province = $c['province'];
            $label = $c['label'] !== '' ? $c['label'] : 'Bệnh chưa xác định';
            $activeKeys[$c['key']] = true;

            // Tái sử dụng alert active của cùng cụm để giữ idempotency; nếu
            // chưa có (hoặc đã hết hạn/tắt) thì tạo epoch mới cho đợt bùng phát mới.
            $existingId = null;
            $externalId = null;
            $findActive->execute([(int) $crop['id'], $province]);
            foreach ($findActive->fetchAll() as $a) {
                if (aggregateNormalizeLabel($a['disease_label']) === $c['norm']) {
                    $existingId = (string) $a['id'];
                    $externalId = (string) $a['external_id'];
                    break;
                }
            }
            if ($externalId === null || $externalId === '') {
                $keyHash = sha1($province . '|' . $slug . '|' . $c['norm']);
                $externalId = 'community:' . $keyHash . ':' . date('YmdHis') . ':' . bin2hex(random_bytes(3));
            }
            $alertId = $existingId ?: 'alt_c_' . substr(sha1($externalId), 0, 24);

            $description = sprintf(
                '%d người tại %s báo cáo %s trên %s trong 7 ngày qua.',
                $users,
                $province,
                $label,
                $crop['label']
            );

            $upsert->execute([
                $alertId,
                (int) $crop['id'],
                $label,
                $label,
                $severity,
                $province,
                $description,
                $recommendation,
                $today,
                $validTo,
                $externalId,
            ]);
            $alertCount++;

            $recipientsStmt->execute([$province, (int) $crop['id'], $alertId]);
            $dataJson = json_encode([
                'alertId'  => $alertId,
                'deepLink' => 'alerts',
                'province' => $province,
            ], JSON_UNESCAPED_UNICODE);

            foreach ($recipientsStmt->fetchAll() as $u) {
                $uid = (int) $u['id'];
                $noteId = 'ntf_' . substr(sha1($alertId . '|' . $uid), 0, 24);
                $notes[] = [
                    $noteId,
                    $uid,
                    'Cảnh báo cộng đồng: ' . $label . ' — ' . $crop['label'],
                    $description . ' Mở mục Cảnh báo để xem chi tiết.',
                    $dataJson,
                ];
            }
        }

        // Batch insert thông báo, mỗi chunk 100 dòng.
        $notifications = 0;
        foreach (array_chunk($notes, 100) as $chunk) {
            $placeholders = implode(',', array_fill(0, count($chunk), "(?, ?, ?, ?, 'alert', ?::jsonb)"));
            $params = [];
            foreach ($chunk as $note) {
                foreach ($note as $v) $params[] = $v;
            }
            $ins = $pdo->prepare(
                "INSERT INTO notifications (id, user_id, title, body, type, data)
                 VALUES $placeholders
                 ON CONFLICT DO NOTHING"
            );
            $ins->execute($params);
            $notifications += $ins->rowCount();
        }

        // Tắt alert cộng đồng không còn cụm đủ ngưỡng (vd báo cáo bị reject).
        $staleStmt = $pdo->query(
            "SELECT a.id, a.province, a.disease_label, c.slug AS crop_slug
               FROM crop_disease_alerts a
               LEFT JOIN crops c ON c.id = a.crop_id
              WHERE a.source = 'community' AND a.is_active = 1"
        );
        $staleIds = [];
        foreach ($staleStmt->fetchAll() as $a) {
            $slug = trim((string) ($a['crop_slug'] ?? '')) ?: 'other';
            $key = aggregateClusterKey($a['province'], $slug, $a['disease_label']);
            if (!isset($activeKeys[$key])) $staleIds[] = (string) $a['id'];
        }
        $deactivated = 0;
        foreach (array_chunk($staleIds, 200) as $chunk) {
            $placeholders = implode(',', array_fill(0, count($chunk), '?'));
            $upd = $pdo->prepare(
                "UPDATE crop_disease_alerts
                    SET is_active = 0, updated_at = CURRENT_TIMESTAMP
                  WHERE id IN ($placeholders) AND source = 'community' AND is_active = 1"
            );
            $upd->execute($chunk);
            $deactivated += $upd->rowCount();
        }

        return [
            'status'  => 'ok',
            'message' => sprintf(
                'cụm=%d, alert=%d, thông báo mới=%d, hết hạn=%d, tắt do hết cụm=%d',
                count($clusters),
                $alertCount,
                $notifications,
                $expired,
                $deactivated
            ),
            'alerts'        => $alertCount,
            'notifications' => $notifications,
        ];
    });
}
