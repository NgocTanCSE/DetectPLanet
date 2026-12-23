<?php
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Job bookkeeping helpers (GĐ2).
 *
 * Mọi job nền ghi trạng thái vào bảng job_runs để:
 *  - scheduler biết job nào "đến giờ" (loop không cần cron hệ điều hành),
 *  - /health và admin nhìn thấy lần chạy gần nhất.
 *
 * An toàn khi chạy đồng thời / crash:
 *  - dùng advisory lock của DB (PostgreSQL) hoặc GET_LOCK (MySQL) theo tên job;
 *  - ghi trạng thái 'running' trước khi chạy, cập nhật kết quả sau khi xong;
 *  - nếu tiến trình chết giữa chừng, lock được DB nhả khi mất kết nối và
 *    jobIsDue coi bản ghi 'running' quá hạn timeout là được phép chạy lại.
 */

/**
 * Chuẩn hoá status dự phòng khi DB còn CHECK constraint cũ (chỉ cho phép
 * '','ok','error','skipped'). Schema mới đã cho phép đủ 'running','degraded',
 * 'locked' nên hàm này chỉ được gọi trong nhánh catch khi gặp lỗi CHECK cũ.
 * Trả [status_lưu_được, prefix_thông_điệp].
 */
function jobCompatStatus($status) {
    $status = (string) $status;
    $prefix = $status === 'running' ? '[RUNNING] ' : ($status === 'degraded' ? '[DEGRADED] ' : '');
    $fallback = in_array($status, ['running', 'degraded'], true) ? 'error' : $status;
    if (!in_array($fallback, ['', 'ok', 'error', 'skipped'], true)) $fallback = 'ok';
    return [$fallback, $prefix];
}

/**
 * Ghi (upsert) kết quả một lần chạy.
 */
function jobRecord($pdo, $name, $status, $message, $durationMs) {
    $status = (string) $status;
    if (!in_array($status, ['', 'ok', 'error', 'skipped', 'running', 'degraded', 'locked'], true)) {
        $status = 'ok';
    }
    try {
        $driver = (string) $pdo->getAttribute(PDO::ATTR_DRIVER_NAME);
    } catch (Throwable $e) {
        $driver = '';
    }
    if ($driver === 'mysql') {
        $sql = "INSERT INTO job_runs (name, last_run_at, last_status, last_message, last_duration_ms)
                VALUES (?, CURRENT_TIMESTAMP, ?, ?, ?)
                ON DUPLICATE KEY UPDATE
                    last_run_at      = CURRENT_TIMESTAMP,
                    last_status      = VALUES(last_status),
                    last_message     = VALUES(last_message),
                    last_duration_ms = VALUES(last_duration_ms)";
    } else {
        $sql = "INSERT INTO job_runs (name, last_run_at, last_status, last_message, last_duration_ms)
                VALUES (?, CURRENT_TIMESTAMP, ?, ?, ?)
                ON CONFLICT (name) DO UPDATE
                   SET last_run_at      = CURRENT_TIMESTAMP,
                       last_status      = EXCLUDED.last_status,
                       last_message     = EXCLUDED.last_message,
                       last_duration_ms = EXCLUDED.last_duration_ms";
    }
    $stmt = $pdo->prepare($sql);
    $params = [$name, $status, mb_substr((string) $message, 0, 1000), (int) $durationMs];
    try {
        $stmt->execute($params);
    } catch (Throwable $e) {
        // Tương thích DB cũ có CHECK chỉ cho phép ('','ok','error','skipped'):
        // 'running'/'degraded' được ghi tạm thành 'error' (vẫn giữ retry/crash
        // recovery) kèm prefix trong message để không mất thông tin. DB mới
        // (schema hiện tại) đã cho phép các status này nên không vào nhánh catch.
        $isCheck = (string) $e->getCode() === '23514'
            || stripos($e->getMessage(), 'chk_job_runs') !== false
            || stripos($e->getMessage(), 'check constraint') !== false;
        if (!$isCheck) throw $e;
        [$fallback, $label] = jobCompatStatus($status);
        $stmt->execute([$name, $fallback, mb_substr($label . (string) $message, 0, 1000), (int) $durationMs]);
    }
}

/**
 * Lần chạy gần nhất của job, hoặc null.
 */
function jobLastRun($pdo, $name) {
    $stmt = $pdo->prepare(
        "SELECT name, last_run_at, last_status, last_message, last_duration_ms
           FROM job_runs WHERE name = ? LIMIT 1"
    );
    $stmt->execute([$name]);
    $row = $stmt->fetch();
    return $row ?: null;
}

/**
 * Timeout tối đa (giây) cho một job — dùng để phát hiện bản ghi 'running' bị treo.
 */
function jobTimeoutSeconds($name) {
    $registry = jobRegistry();
    $timeout = (int) ($registry[$name]['timeout'] ?? 0);
    return $timeout > 0 ? $timeout : 1800;
}

/**
 * Quyết định thuần (không DB) xem job có đến giờ chạy chưa.
 *  - 'running': chỉ cho chạy lại khi đã quá timeout (crash recovery);
 *  - 'error': thử lại sau tối đa 30 phút thay vì chờ hết interval;
 *  - còn lại: chờ đủ interval.
 */
function jobDueDecision($status, $ageSeconds, $intervalSeconds, $timeoutSeconds) {
    $age = (float) $ageSeconds;
    if ($age < 0) $age = 0;
    $status = (string) $status;
    if ($status === 'running') {
        return $age >= (int) $timeoutSeconds;
    }
    if ($status === 'error') {
        return $age >= min((int) $intervalSeconds, 1800);
    }
    return $age >= (int) $intervalSeconds;
}

/**
 * Job đã đến giờ chạy chưa?
 *
 * Tính tuổi bằng CURRENT_TIMESTAMP của DB (cùng nguồn thời gian với job_runs)
 * để tránh lệch timezone giữa PHP và PostgreSQL/MySQL.
 */
function jobIsDue($pdo, $name, $intervalSeconds) {
    try {
        $driver = (string) $pdo->getAttribute(PDO::ATTR_DRIVER_NAME);
    } catch (Throwable $e) {
        $driver = '';
    }
    if ($driver === 'mysql') {
        $ageExpr = 'TIMESTAMPDIFF(SECOND, last_run_at, NOW())';
    } elseif ($driver === 'sqlite') {
        $ageExpr = "CAST(strftime('%s','now') - strftime('%s', last_run_at) AS INTEGER)";
    } else {
        $ageExpr = 'EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - last_run_at))';
    }
    $stmt = $pdo->prepare(
        "SELECT last_run_at, last_status, $ageExpr AS age_seconds
           FROM job_runs WHERE name = ? LIMIT 1"
    );
    $stmt->execute([$name]);
    $last = $stmt->fetch();
    if (!$last || empty($last['last_run_at'])) return true;

    $age = (float) ($last['age_seconds'] ?? 0);
    $status = (string) ($last['last_status'] ?? '');
    return jobDueDecision($status, $age, $intervalSeconds, jobTimeoutSeconds($name));
}

/**
 * Khoá theo tên job (session-level advisory lock).
 * Trả về false nếu job đang chạy ở tiến trình/kết nối khác.
 */
function jobAcquireLock($pdo, $name) {
    $key = 'agriscan_job:' . $name;
    try {
        $driver = (string) $pdo->getAttribute(PDO::ATTR_DRIVER_NAME);
    } catch (Throwable $e) {
        $driver = '';
    }

    try {
        if ($driver === 'pgsql') {
            $stmt = $pdo->prepare('SELECT pg_try_advisory_lock(CAST(? AS bigint))');
            $stmt->execute([crc32($key)]);
            $got = $stmt->fetchColumn();
            return in_array($got, [true, 1, '1', 't', 'true'], true);
        }
        if ($driver === 'mysql') {
            $stmt = $pdo->prepare('SELECT GET_LOCK(?, 0)');
            $stmt->execute([$key]);
            $got = $stmt->fetchColumn();
            return (string) $got === '1';
        }
    } catch (Throwable $e) {
        error_log('job lock error for ' . $name . ': ' . $e->getMessage());
        return false;
    }
    return true; // driver khác (test/sqlite): không hỗ trợ lock, chạy tuần tự
}

/**
 * Nhả advisory lock của job.
 */
function jobReleaseLock($pdo, $name) {
    $key = 'agriscan_job:' . $name;
    try {
        $driver = (string) $pdo->getAttribute(PDO::ATTR_DRIVER_NAME);
    } catch (Throwable $e) {
        $driver = '';
    }
    try {
        if ($driver === 'pgsql') {
            $stmt = $pdo->prepare('SELECT pg_advisory_unlock(CAST(? AS bigint))');
            $stmt->execute([crc32($key)]);
            $stmt->fetchColumn();
        } elseif ($driver === 'mysql') {
            $stmt = $pdo->prepare('SELECT RELEASE_LOCK(?)');
            $stmt->execute([$key]);
            $stmt->fetchColumn();
        }
    } catch (Throwable $e) {
        error_log('job unlock error for ' . $name . ': ' . $e->getMessage());
    }
}

/**
 * Chạy callback trong transaction; nếu đã ở trong transaction (vd test bọc
 * ngoài) thì dùng SAVEPOINT để vẫn rollback cục bộ được.
 */
function jobWithTransaction($pdo, callable $fn) {
    if ($pdo->inTransaction()) {
        $sp = 'job_sp_' . bin2hex(random_bytes(4));
        $pdo->exec('SAVEPOINT ' . $sp);
        try {
            $result = $fn($pdo);
            $pdo->exec('RELEASE SAVEPOINT ' . $sp);
            return $result;
        } catch (Throwable $e) {
            try {
                $pdo->exec('ROLLBACK TO SAVEPOINT ' . $sp);
                $pdo->exec('RELEASE SAVEPOINT ' . $sp);
            } catch (Throwable $ignored) {
                // để exception gốc nổi lên
            }
            throw $e;
        }
    }

    $pdo->beginTransaction();
    try {
        $result = $fn($pdo);
        $pdo->commit();
        return $result;
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            try {
                $pdo->rollBack();
            } catch (Throwable $ignored) {
                // để exception gốc nổi lên
            }
        }
        throw $e;
    }
}

/**
 * Chạy một hàm job, có lock chống chạy trùng, ghi 'running' trước, bắt mọi
 * exception và luôn ghi job_runs + nhả lock.
 *
 * @param callable $fn function(PDO $pdo): array{status,message}
 * @param array    $options ['timeout' => int]
 */
function jobRunSafely($pdo, $name, callable $fn, array $options = []) {
    $start = hrtime(true);

    if (!jobAcquireLock($pdo, $name)) {
        return [
            'job'        => $name,
            'status'     => 'locked',
            'ok'         => false,
            'message'    => 'Job đang chạy ở tiến trình khác — bỏ qua lần này.',
            'durationMs' => 0,
        ];
    }

    try {
        try {
            jobRecord($pdo, $name, 'running', 'Đang chạy…', 0);
        } catch (Throwable $e) {
            error_log("job $name: không ghi được trạng thái running: " . $e->getMessage());
        }

        try {
            $result = $fn($pdo);
            $status  = $result['status']  ?? 'ok';
            $message = $result['message'] ?? '';
            $extra   = $result;
        } catch (Throwable $e) {
            $status  = 'error';
            $message = $e->getMessage();
            $extra   = [];
            error_log(sprintf(
                "job %s failed at %s:%d — %s\n%s",
                $name,
                $e->getFile(),
                $e->getLine(),
                $e->getMessage(),
                $e->getTraceAsString()
            ));
        }

        $duration = (int) round((hrtime(true) - $start) / 1e6);
        try {
            jobRecord($pdo, $name, (string) $status, (string) $message, $duration);
        } catch (Throwable $e) {
            error_log("job $name: không ghi được job_runs: " . $e->getMessage());
        }

        return array_merge($extra, [
            'job'        => $name,
            'status'     => $status,
            'ok'         => $status !== 'error' && $status !== 'locked',
            'message'    => (string) $message,
            'durationMs' => $duration,
        ]);
    } finally {
        jobReleaseLock($pdo, $name);
    }
}

/**
 * Tập luật job đã triển khai — scheduler dùng để biết job nào đến giờ.
 * Thêm job mới ở đây (GĐ3/GĐ4) là scheduler tự chạy.
 *
 * `timeout` (giây) là hạn mức tối đa ước tính cho một lượt chạy; dùng để phát
 * hiện trạng thái 'running' bị treo sau crash (advisory lock tự nhả khi mất
 * kết nối, còn timeout này để jobIsDue cho phép chạy lại).
 */
function jobRegistry() {
    return [
        'weather-risk' => [
            'file'     => __DIR__ . '/../jobs/weather_risk.php',
            'function' => 'jobWeatherRisk',
            'interval' => 6 * 3600,
            'timeout'  => 2400,
        ],
        'official-feed' => [
            'file'     => __DIR__ . '/../jobs/official_alerts.php',
            'function' => 'jobOfficialFeed',
            'interval' => 12 * 3600,
            'timeout'  => 1800,
        ],
        'aggregate-reports' => [
            'file'     => __DIR__ . '/../jobs/aggregate_reports.php',
            'function' => 'jobAggregateReports',
            'interval' => 3600,
            'timeout'  => 900,
        ],
        // Báo cáo tuần: chỉ chạy thứ Hai (weekday = 1), cách nhau 7 ngày.
        'weekly-ai-report' => [
            'file'     => __DIR__ . '/../jobs/weekly_report.php',
            'function' => 'jobWeeklyAiReport',
            'interval' => 7 * 24 * 3600,
            'timeout'  => 600,
            'weekday'  => 1,
        ],
    ];
}
