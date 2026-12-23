<?php
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Job: sinh cảnh báo nguy cơ bệnh theo thời tiết (GĐ2).
 *
 * Luồng: 34 tỉnh → Open-Meteo 7 ngày → chấm điểm 5 ngày đầu → upsert cảnh báo
 * (`source='weather'`) → tắt cảnh báo hết hạn.
 *
 * Mỗi tỉnh được ghi trong một transaction riêng: lỗi ở tỉnh sau không làm mất
 * dữ liệu tỉnh trước, và tỉnh lỗi không để lại snapshot/cảnh báo dở dang.
 *
 * Chạy:
 *   php jobs/run.php weather-risk            (chạy ngay, dùng cho test/ops)
 *   php jobs/run.php loop                    (scheduler gọi mỗi 30 phút)
 */

require_once __DIR__ . '/../services/weather.php';
require_once __DIR__ . '/../services/disease_risk.php';
require_once __DIR__ . '/../services/schema.php';
require_once __DIR__ . '/../services/jobs.php';

function jobWeatherRisk($pdo) {
    $enabled = strtolower((string) (getenv('WEATHER_ENABLED') ?: '1'));
    if ($enabled === '0' || $enabled === 'false' || $enabled === 'off') {
        return ['status' => 'skipped', 'message' => 'WEATHER_ENABLED=0'];
    }

    ensureDbSchema($pdo);

    $threshold = riskThreshold(getenv('RISK_THRESHOLD'));
    $window    = 5;

    // slug => id (bảng crops đã được ensureCrops bổ sung đủ 10 dòng).
    $cropIds = [];
    foreach ($pdo->query("SELECT id, slug FROM crops")->fetchAll() as $row) {
        $cropIds[$row['slug']] = (int) $row['id'];
    }

    $coords = vnProvinceCoords();

    // Giới hạn tỉnh khi test/ops: WEATHER_PROVINCES="Hà Nội,An Giang"
    $only = array_filter(array_map('trim', explode(',', (string) (getenv('WEATHER_PROVINCES') ?: ''))));
    if (!empty($only)) {
        $coords = array_intersect_key($coords, array_flip($only));
        if (empty($coords)) {
            return ['status' => 'error', 'message' => 'WEATHER_PROVINCES không khớp tỉnh nào.'];
        }
    }

    $rules  = riskRules();

    $created    = 0;
    $updated    = 0;
    $suppressed = 0;
    $failed     = 0;
    // Cửa sổ chấm điểm là 5 ngày bắt đầu hôm nay (0..4) → cảnh báo hết hiệu lực
    // sau ngày thứ 5 (today + 4), không cộng thừa 1 ngày.
    $validFrom = date('Y-m-d');
    $validTo   = date('Y-m-d', strtotime('+4 days'));
    $cleanupFailed = false;

    foreach ($coords as $province => $point) {
        [$lat, $lon] = $point;

        $forecast = weatherFetchForecast($lat, $lon, 7);
        if (!$forecast) {
            $failed++;
            error_log("weather-risk: no forecast for $province");
            continue;
        }

        try {
            $counts = jobWithTransaction($pdo, function ($pdo) use (
                $province, $forecast, $rules, $cropIds, $window, $threshold,
                $validFrom, $validTo
            ) {
                $c = 0;
                $u = 0;
                $s = 0;

                weatherSaveSnapshot($pdo, $province, $forecast);

                foreach ($rules as $ruleKey => $rule) {
                    $cropId = $cropIds[$rule['crop']] ?? null;
                    if (!$cropId) continue;

                    $score = riskScore($forecast, $rule, $window);
                    if ($score < $threshold) continue;

                    // Đã có cảnh báo chính thức/manual cùng bệnh → không tạo bản trùng.
                    if (riskHasAuthoritativeAlert($pdo, $cropId, $province, $rule)) {
                        $s++;
                        continue;
                    }

                    $severity = riskSeverity($score);
                    if ($severity === '') $severity = 'warning';

                    $externalId = sprintf('weather:%s:%s:%s', $ruleKey, $province, $validFrom);
                    $exists = $pdo->prepare("SELECT 1 FROM crop_disease_alerts WHERE external_id = ? LIMIT 1");
                    $exists->execute([$externalId]);
                    $isUpdate = (bool) $exists->fetchColumn();

                    $stmt = $pdo->prepare(
                        "INSERT INTO crop_disease_alerts
                           (id, crop_id, disease_name, disease_label, severity, season_months,
                            province, description, recommendation, is_active, source,
                            risk_score, valid_from, valid_to, external_id)
                         VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, 1, 'weather', ?, ?, ?, ?)
                         ON CONFLICT (external_id) WHERE external_id <> ''
                         DO UPDATE SET severity       = EXCLUDED.severity,
                                       risk_score     = EXCLUDED.risk_score,
                                       description    = EXCLUDED.description,
                                       recommendation = EXCLUDED.recommendation,
                                       valid_from     = EXCLUDED.valid_from,
                                       valid_to       = EXCLUDED.valid_to,
                                       is_active      = 1,
                                       updated_at     = CURRENT_TIMESTAMP"
                    );
                    $stmt->execute([
                        'alt_w_' . substr(sha1($externalId), 0, 24),
                        $cropId,
                        $rule['name_en'],
                        $rule['label'],
                        $severity,
                        $province,
                        riskDescribe($forecast, $rule, $window),
                        $rule['recommendation'],
                        $score,
                        $validFrom,
                        $validTo,
                        $externalId,
                    ]);

                    if ($isUpdate) $u++; else $c++;
                }

                return ['created' => $c, 'updated' => $u, 'suppressed' => $s];
            });

            $created    += $counts['created'];
            $updated    += $counts['updated'];
            $suppressed += $counts['suppressed'];
        } catch (Throwable $e) {
            $failed++;
            error_log(sprintf(
                'weather-risk: province %s failed at %s:%d — %s',
                $province,
                $e->getFile(),
                $e->getLine(),
                $e->getMessage()
            ));
        }
    }

    // Tắt cảnh báo thời tiết đã hết hạn + dọn snapshot cũ (> 30 ngày).
    $expired = 0;
    try {
        $expired = jobWithTransaction($pdo, function ($pdo) {
            $expiredRows = $pdo->exec(
                "UPDATE crop_disease_alerts
                    SET is_active = 0, updated_at = CURRENT_TIMESTAMP
                  WHERE source = 'weather' AND is_active = 1
                    AND valid_to IS NOT NULL AND valid_to < CURRENT_DATE"
            );
            $pdo->exec("DELETE FROM weather_snapshots WHERE fetched_at < NOW() - INTERVAL '30 days'");
            return (int) $expiredRows;
        });
    } catch (Throwable $e) {
        $cleanupFailed = true;
        error_log('weather-risk: cleanup failed: ' . $e->getMessage());
    }

    $message = sprintf(
        'tỉnh=%d, tạo mới=%d, cập nhật=%d, bỏ qua do có cảnh báo chính thức=%d, lỗi=%d, hết hạn=%d',
        count($coords), $created, $updated, $suppressed, $failed, $expired
    );
    if ($failed === count($coords)) {
        return ['status' => 'error', 'message' => 'Không lấy được dự báo cho tỉnh nào. ' . $message];
    }
    $status = ($failed > 0 || $cleanupFailed) ? 'degraded' : 'ok';
    return [
        'status'  => $status,
        'message' => $message,
        'created' => $created,
        'updated' => $updated,
        'failed'  => $failed,
    ];
}
