<?php
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Admin: tổng hợp số liệu bằng AI và lưu báo cáo.
 *
 *   POST   /admin/ai/summary            {range?|from?,to?}   sinh, không lưu
 *   GET    /admin/ai/reports?page       danh sách báo cáo đã lưu
 *   GET    /admin/ai/reports/{id}       chi tiết
 *   POST   /admin/ai/reports            {range?|from?,to?,title?}  sinh + lưu
 *   DELETE /admin/ai/reports/{id}
 */

require_once __DIR__ . '/../middleware/admin.php';
require_once __DIR__ . '/../services/admin_report.php';

class AdminAiController {
    public function handle($method, $target) {
        $pdo = requireAdmin();

        if ($method === 'POST' && $target === 'admin/ai/summary') {
            $this->summary($pdo);
            return;
        }

        if ($method === 'GET' && $target === 'admin/ai/reports') {
            $this->index($pdo);
            return;
        }

        if ($method === 'POST' && $target === 'admin/ai/reports') {
            $this->create($pdo);
            return;
        }

        if ($method === 'POST' && $target === 'admin/ai/reports/save') {
            $this->save($pdo);
            return;
        }

        if ($method === 'GET' && preg_match('#^admin/ai/reports/([A-Za-z0-9_\-]+)$#', $target, $m)) {
            $this->show($pdo, $m[1]);
            return;
        }

        if ($method === 'DELETE' && preg_match('#^admin/ai/reports/([A-Za-z0-9_\-]+)$#', $target, $m)) {
            $this->destroy($pdo, $m[1]);
            return;
        }

        sendJson(['error' => 'not found'], 404);
    }

    /** Khoảng ngày từ body: range hoặc from/to (validate strict, clamp tối đa 366 ngày). */
    private function period() {
        $body = adminBody();

        $from = trim((string) ($body['from'] ?? ''));
        $to = trim((string) ($body['to'] ?? ''));

        if ($from !== '' || $to !== '') {
            if ($from === '' || $to === '') {
                sendJson(['error' => 'invalid', 'message' => 'Cần cung cấp cả from và to.'], 400);
            }
            return $this->normalizePeriod($from, $to, true);
        }

        $range = (int) ($body['range'] ?? 7);
        if (!in_array($range, [7, 30, 90], true)) $range = 7;

        return [date('Y-m-d', strtotime('-' . ($range - 1) . ' days')), date('Y-m-d')];
    }

    /** Validate YYYY-MM-DD, đảm bảo from <= to, clamp tối đa 366 ngày. */
    private function normalizePeriod($from, $to, $clamp = true) {
        $fromDt = DateTime::createFromFormat('!Y-m-d', $from);
        $toDt = DateTime::createFromFormat('!Y-m-d', $to);
        if (!$fromDt || $fromDt->format('Y-m-d') !== $from || !$toDt || $toDt->format('Y-m-d') !== $to) {
            sendJson(['error' => 'invalid', 'message' => 'Ngày phải có định dạng YYYY-MM-DD.'], 400);
        }
        if ($fromDt > $toDt) {
            sendJson(['error' => 'invalid', 'message' => 'Ngày bắt đầu phải trước ngày kết thúc.'], 400);
        }
        $days = (int) $fromDt->diff($toDt)->days;
        if ($days > 366) {
            if (!$clamp) {
                sendJson(['error' => 'invalid', 'message' => 'Khoảng ngày tối đa 366 ngày.'], 400);
            }
            $fromDt = clone $toDt;
            $fromDt->modify('-366 days');
        }
        return [$fromDt->format('Y-m-d'), $toDt->format('Y-m-d')];
    }

    private function summary($pdo) {
        [$from, $to] = $this->period();
        $result = adminGenerateReport($pdo, $from, $to);

        if (!$result['ok']) {
            sendJson([
                'error'   => 'ai_failed',
                'message' => $result['error'] ?? 'AI không phản hồi.',
                'metrics' => $result['metrics'],
            ], 502);
        }

        sendJson([
            'from'     => $from,
            'to'       => $to,
            'report'   => $result['report'],
            'metrics'  => $result['metrics'],
            'model'    => $result['model'],
            'generatedAt' => date('c'),
        ]);
    }

    private function index($pdo) {
        [$page, $perPage, $offset] = adminPagination(20);

        $total = (int) $pdo->query("SELECT COUNT(*) FROM admin_reports")->fetchColumn();

        $stmt = $pdo->prepare(
            "SELECT id, title, period_start, period_end, summary, model, created_at
               FROM admin_reports
              ORDER BY created_at DESC
              LIMIT $perPage OFFSET $offset"
        );
        $stmt->execute();

        $items = array_map(function ($r) {
            return [
                'id'          => $r['id'],
                'title'       => $r['title'],
                'periodStart' => $r['period_start'],
                'periodEnd'   => $r['period_end'],
                'summary'     => $r['summary'],
                'model'       => $r['model'],
                'createdAt'   => $r['created_at'],
            ];
        }, $stmt->fetchAll());

        adminList($items, $page, $perPage, $total);
    }

    private function show($pdo, $id) {
        $stmt = $pdo->prepare("SELECT * FROM admin_reports WHERE id = ?");
        $stmt->execute([$id]);
        $r = $stmt->fetch();
        if (!$r) {
            sendJson(['error' => 'not found', 'message' => 'Không tìm thấy báo cáo.'], 404);
        }

        sendJson([
            'id'          => $r['id'],
            'title'       => $r['title'],
            'periodStart' => $r['period_start'],
            'periodEnd'   => $r['period_end'],
            'summary'     => $r['summary'],
            'highlights'  => $r['highlights'] ? json_decode($r['highlights'], true) : [],
            'actions'     => $r['actions'] ? json_decode($r['actions'], true) : [],
            'metrics'     => $r['metrics'] ? json_decode($r['metrics'], true) : null,
            'model'       => $r['model'],
            'createdAt'   => $r['created_at'],
        ]);
    }

    private function create($pdo) {
        $body = adminBody();
        [$from, $to] = $this->period();

        $result = adminGenerateReport($pdo, $from, $to);
        if (!$result['ok']) {
            sendJson([
                'error'   => 'ai_failed',
                'message' => $result['error'] ?? 'AI không phản hồi.',
                'metrics' => $result['metrics'],
            ], 502);
        }

        $title = trim((string) ($body['title'] ?? ''));
        if (mb_strlen($title) > 255) {
            sendJson(['error' => 'invalid', 'message' => 'Tiêu đề tối đa 255 ký tự.', 'field' => 'title'], 400);
        }
        $id = adminSaveReport($pdo, $from, $to, $result['report'], $result['metrics'], $result['model'], $title);

        adminAudit($pdo, 'admin.report.ai_create', 'admin_reports', $id, null, [
            'from' => $from, 'to' => $to, 'title' => $title,
        ]);

        sendJson([
            'ok'      => true,
            'id'      => $id,
            'from'    => $from,
            'to'      => $to,
            'report'  => $result['report'],
            'metrics' => $result['metrics'],
            'model'   => $result['model'],
        ], 201);
    }

    /**
     * Lưu nguyên văn báo cáo đã sinh (không gọi lại AI).
     * Body: {from, to, title?, report:{summary,highlights,actions}, metrics, model}
     */
    private function save($pdo) {
        $body = adminBody();
        $from = trim((string) ($body['from'] ?? ''));
        $to = trim((string) ($body['to'] ?? ''));
        $report = $body['report'] ?? null;

        if ($from === '' || $to === '' || !is_array($report) || empty($report['summary'])) {
            sendJson(['error' => 'invalid', 'message' => 'Thiếu from/to hoặc nội dung báo cáo.'], 400);
        }
        [$from, $to] = $this->normalizePeriod($from, $to, false);

        $report = $this->sanitizeReport($report);
        $metrics = $this->sanitizeMetrics($body['metrics'] ?? []);

        $modelRaw = $body['model'] ?? '';
        if (!is_string($modelRaw) || mb_strlen($modelRaw) > 128) {
            sendJson(['error' => 'invalid', 'message' => 'Trường model không hợp lệ (tối đa 128 ký tự).', 'field' => 'model'], 400);
        }
        $model = trim($modelRaw);

        $titleRaw = $body['title'] ?? '';
        if (!is_string($titleRaw) || mb_strlen(trim($titleRaw)) > 255) {
            sendJson(['error' => 'invalid', 'message' => 'Tiêu đề tối đa 255 ký tự.', 'field' => 'title'], 400);
        }
        $title = trim($titleRaw);

        $id = adminSaveReport($pdo, $from, $to, $report, $metrics, $model, $title);

        adminAudit($pdo, 'admin.report.ai_save', 'admin_reports', $id, null, [
            'from' => $from, 'to' => $to, 'title' => $title,
        ]);

        sendJson(['ok' => true, 'id' => $id], 201);
    }

    /** Validate cấu trúc report từ client (allowlist key, giới hạn kích thước). */
    private function sanitizeReport($report) {
        if (!is_array($report)) {
            sendJson(['error' => 'invalid', 'message' => 'Report không hợp lệ.'], 400);
        }
        $allowed = ['summary', 'highlights', 'actions'];
        foreach (array_keys($report) as $k) {
            if (!in_array($k, $allowed, true)) {
                sendJson(['error' => 'invalid', 'message' => "Trường report.$k không được phép."], 400);
            }
        }
        $summary = (isset($report['summary']) && is_string($report['summary'])) ? trim($report['summary']) : '';
        if ($summary === '' || mb_strlen($summary) > 4000) {
            sendJson(['error' => 'invalid', 'message' => 'report.summary phải từ 1 đến 4000 ký tự.'], 400);
        }
        $highlights = $this->sanitizeReportItems($report['highlights'] ?? [], 'level', ['info', 'warning', 'danger'], 'info', 10);
        $actions = $this->sanitizeReportItems($report['actions'] ?? [], 'priority', ['high', 'medium', 'low'], 'medium', 10);
        return ['summary' => $summary, 'highlights' => $highlights, 'actions' => $actions];
    }

    private function sanitizeReportItems($items, $enumField, array $enums, $defaultEnum, $maxItems) {
        if (!is_array($items) || count($items) > $maxItems) {
            sendJson(['error' => 'invalid', 'message' => 'Danh sách report tối đa ' . $maxItems . ' mục.'], 400);
        }
        $allowed = ['title', 'detail', $enumField];
        $out = [];
        foreach ($items as $item) {
            if (!is_array($item)) {
                sendJson(['error' => 'invalid', 'message' => 'Mục report phải là object.'], 400);
            }
            foreach (array_keys($item) as $k) {
                if (!in_array($k, $allowed, true)) {
                    sendJson(['error' => 'invalid', 'message' => "Trường $k không được phép trong report item."], 400);
                }
            }
            $title = isset($item['title']) && is_string($item['title']) ? trim($item['title']) : '';
            $detail = isset($item['detail']) && is_string($item['detail']) ? trim($item['detail']) : '';
            if (mb_strlen($title) > 200 || mb_strlen($detail) > 800) {
                sendJson(['error' => 'invalid', 'message' => 'Tiêu đề/nội dung mục report quá dài.'], 400);
            }
            $enumVal = $item[$enumField] ?? $defaultEnum;
            if (!is_string($enumVal) || !in_array($enumVal, $enums, true)) {
                sendJson(['error' => 'invalid', 'message' => "Giá trị $enumField không hợp lệ."], 400);
            }
            $out[] = ['title' => $title, 'detail' => $detail, $enumField => $enumVal];
        }
        return $out;
    }

    /** Allowlist key metrics từ client + giới hạn depth/kích thước để tránh lưu rác/DoS. */
    private function sanitizeMetrics($metrics) {
        if ($metrics === null || $metrics === '') return [];
        if (!is_array($metrics)) {
            sendJson(['error' => 'invalid', 'message' => 'metrics phải là object.'], 400);
        }
        if (!$metrics) return [];
        $allowedTop = ['period', 'users', 'scans', 'alerts', 'community', 'official', 'notifications'];
        foreach (array_keys($metrics) as $k) {
            if (!in_array($k, $allowedTop, true)) {
                sendJson(['error' => 'invalid', 'message' => "metrics.$k không được phép."], 400);
            }
        }
        $clean = $this->sanitizeMetricValue($metrics, 0);
        $encoded = json_encode($clean, JSON_UNESCAPED_UNICODE);
        if ($encoded === false || strlen($encoded) > 300000) {
            sendJson(['error' => 'invalid', 'message' => 'metrics quá lớn.'], 400);
        }
        return $clean;
    }

    private function sanitizeMetricValue($value, $depth) {
        if ($depth > 6) {
            sendJson(['error' => 'invalid', 'message' => 'metrics lồng quá sâu.'], 400);
        }
        if ($value === null || is_bool($value) || is_int($value) || is_float($value)) {
            return $value;
        }
        if (is_string($value)) {
            if (mb_strlen($value) > 500) {
                sendJson(['error' => 'invalid', 'message' => 'Giá trị metrics quá dài.'], 400);
            }
            return $value;
        }
        if (!is_array($value)) {
            sendJson(['error' => 'invalid', 'message' => 'Giá trị metrics không hợp lệ.'], 400);
        }
        if (count($value) > 200) {
            sendJson(['error' => 'invalid', 'message' => 'metrics có quá nhiều phần tử.'], 400);
        }
        $out = [];
        foreach ($value as $k => $v) {
            if (is_string($k) && mb_strlen($k) > 64) {
                sendJson(['error' => 'invalid', 'message' => 'Key metrics quá dài.'], 400);
            }
            $out[$k] = $this->sanitizeMetricValue($v, $depth + 1);
        }
        return $out;
    }

    private function destroy($pdo, $id) {
        $stmt = $pdo->prepare("SELECT * FROM admin_reports WHERE id = ?");
        $stmt->execute([$id]);
        $r = $stmt->fetch();
        if (!$r) {
            sendJson(['error' => 'not found', 'message' => 'Không tìm thấy báo cáo.'], 404);
        }

        $pdo->prepare("DELETE FROM admin_reports WHERE id = ?")->execute([$id]);
        adminAudit($pdo, 'admin.report.ai_delete', 'admin_reports', $id, ['title' => $r['title']], null);
        sendJson(['ok' => true, 'deleted' => true]);
    }
}
