<?php
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Job trigger controller.
 *
 * POST /jobs/run        (header X-Job-Token: <JOB_SECRET>)   — ops/test trigger
 * POST /admin/jobs/run  (header X-Admin-Token: <ADMIN_TOKEN>) — admin app trigger
 *   Body: { "job": "weather-risk" }
 *
 * Cả hai route dùng chung jobRunSafely(): advisory lock chống chạy trùng, ghi
 * trạng thái running, timeout/crash recovery và log lỗi có ngữ cảnh. Route tự
 * tắt (404) nếu token tương ứng chưa được cấu hình.
 */

require_once __DIR__ . '/../services/database.php';
require_once __DIR__ . '/../services/schema.php';
require_once __DIR__ . '/../services/jobs.php';
require_once __DIR__ . '/../middleware/rate_limit.php';

class JobController {
    /**
     * Legacy ops route: POST /jobs/run với header X-Job-Token.
     */
    public function handle($target) {
        global $pdo;

        $secret = (string) (getenv('JOB_SECRET') ?: '');
        if ($secret === '') {
            sendJson(['ok' => false, 'error' => 'not found'], 404);
        }

        if (!rateLimit('jobs:run:' . clientIp(), 60, 60)) {
            sendJson(['ok' => false, 'error' => 'rate limited', 'message' => 'Quá nhiều yêu cầu chạy job.'], 429);
        }

        $given = (string) ($_SERVER['HTTP_X_JOB_TOKEN'] ?? '');
        if ($given === '' || !hash_equals($secret, $given)) {
            sendJson([
                'ok'      => false,
                'error'   => 'unauthorized',
                'message' => 'Sai hoặc thiếu X-Job-Token.',
            ], 401);
        }

        $pdo = requireDb();
        $this->dispatch($pdo, true);
    }

    /**
     * Admin app route: POST /admin/jobs/run với header X-Admin-Token.
     * Có thể truyền sẵn $pdo đã qua requireAdmin(); nếu không sẽ tự gọi
     * requireAdmin() (router/admin controller có thể gọi trực tiếp hàm này).
     */
    public function handleAdmin($pdo = null) {
        if ($pdo === null) {
            require_once __DIR__ . '/../middleware/admin.php';
            $pdo = requireAdmin();
        }
        if (!rateLimit('admin-jobs:' . clientIp(), 60, 60)) {
            sendJson(['ok' => false, 'error' => 'rate limited', 'message' => 'Quá nhiều yêu cầu chạy job.'], 429);
        }
        $this->dispatch($pdo, false);
    }

    /**
     * Đọc body, tìm job, chạy dưới lock và trả response chuẩn { ok, ... }.
     */
    private function dispatch($pdo, $legacy) {
        $body = readJsonBody();
        $job = trim((string) ($body['job'] ?? ''));

        $registry = jobRegistry();
        if ($job === '' || !isset($registry[$job])) {
            sendJson([
                'ok'    => false,
                'error' => $job === '' ? 'missing job' : 'unknown job',
                'jobs'  => array_keys($registry),
            ], 400);
        }

        ensureDbSchema($pdo);
        $meta = $registry[$job];

        $result = jobRunSafely($pdo, $job, function ($pdo) use ($meta) {
            require_once $meta['file'];
            $fn = $meta['function'];
            if (!function_exists($fn)) {
                return ['status' => 'error', 'message' => "Thiếu hàm $fn"];
            }
            $out = $fn($pdo);
            return is_array($out) ? $out : ['status' => 'ok', 'message' => ''];
        }, ['timeout' => $meta['timeout'] ?? null]);

        $status = (string) ($result['status'] ?? 'ok');
        $code = 200;
        if ($status === 'error') $code = 500;
        elseif ($status === 'locked') $code = 409;
        $result['ok'] = $status !== 'error' && $status !== 'locked';

        if (!$legacy) {
            adminAudit($pdo, 'admin.job.run', 'jobs', $job, null, [
                'status'     => $status,
                'durationMs' => $result['durationMs'] ?? 0,
            ]);
        }

        // Giữ nguyên các field cũ (job/status/message/durationMs) và thêm ok
        // để tương thích cả ops route lẫn admin app.
        sendJson($result, $code);
    }
}
