<?php
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Admin controller (duyệt tin chính thức — GĐ3).
 *
 * Tất cả route yêu cầu header X-Admin-Token = ADMIN_TOKEN.
 * ADMIN_TOKEN rỗng → route trả 404 (tắt hoàn toàn).
 *
 *   GET  /admin/ingest?status=pending&limit=50
 *   POST /admin/ingest/{id}/approve
 *   POST /admin/ingest/{id}/reject
 */

require_once __DIR__ . '/../services/database.php';
require_once __DIR__ . '/../services/schema.php';
require_once __DIR__ . '/../services/official_feed.php';
require_once __DIR__ . '/../middleware/admin.php';

class AdminController {
    public function handle($method, $target) {
        $pdo = requireAdmin();

        if ($method === 'GET' && $target === 'admin/ingest') {
            $this->listIngest($pdo);
            return;
        }

        if ($method === 'POST' && preg_match('#^admin/ingest/(\d+)/(approve|reject)$#', $target, $m)) {
            $this->reviewIngest($pdo, (int) $m[1], $m[2]);
            return;
        }

        if ($method === 'GET' && $target === 'admin/reports') {
            $this->listReports($pdo);
            return;
        }

        if ($method === 'POST' && preg_match('#^admin/reports/([A-Za-z0-9_]+)/(verify|reject)$#', $target, $m)) {
            $this->reviewReport($pdo, $m[1], $m[2]);
            return;
        }

        if ($method === 'POST' && $target === 'admin/ingest/fetch') {
            $this->fetchByUrl($pdo);
            return;
        }

        if ($method === 'POST' && $target === 'admin/ingest') {
            $this->createManual($pdo);
            return;
        }

        sendJson(['error' => 'not found'], 404);
    }

    /**
     * Nhập tay một cảnh báo chính thức (khi cán bộ đọc công văn/website tỉnh).
     *
     * Body: { title, disease_label, province?, crop?, disease_name?, severity?,
     *         summary?, published_at?, source_url?, auto_publish? }
     */
    private function createManual($pdo) {
        $body = readJsonBody();

        $title = trim((string) ($body['title'] ?? ''));
        $label = trim((string) ($body['disease_label'] ?? ''));
        if ($title === '' || $label === '') {
            sendJson(['error' => 'invalid', 'message' => 'Thiếu title hoặc disease_label.'], 400);
        }

        $province = trim((string) ($body['province'] ?? ''));
        if ($province !== '' && !isVnProvince($province)) {
            sendJson(['error' => 'invalid province', 'message' => 'Tỉnh/thành không hợp lệ.'], 400);
        }

        $crop = trim((string) ($body['crop'] ?? 'other')) ?: 'other';
        $stmt = $pdo->prepare("SELECT 1 FROM crops WHERE slug = ?");
        $stmt->execute([$crop]);
        if (!$stmt->fetchColumn()) $crop = 'other';

        $severity = trim((string) ($body['severity'] ?? 'warning'));
        if (!in_array($severity, ['warning', 'danger'], true)) $severity = 'warning';

        $published = trim((string) ($body['published_at'] ?? ''));
        if ($published === '' || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $published)) {
            $published = date('Y-m-d');
        }

        $sourceUrl = trim((string) ($body['source_url'] ?? ''));
        if ($sourceUrl === '') {
            $sourceUrl = 'manual-entry:' . date('YmdHis');
        }

        $summary = trim((string) ($body['summary'] ?? ''));

        $autoPublish = filter_var($body['auto_publish'] ?? false, FILTER_VALIDATE_BOOLEAN);
        $alertId = null;
        $id = null;
        try {
            $pdo->beginTransaction();
            $insert = $pdo->prepare(
                "INSERT INTO official_ingest
                   (source_url, title, published_at, province, crop_slug, disease_name,
                    disease_label, severity, summary, status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
                 ON CONFLICT (source_url, disease_label, province) DO NOTHING
                 RETURNING id"
            );
            $insert->execute([
                mb_substr($sourceUrl, 0, 500),
                mb_substr($title, 0, 500),
                $published,
                $province,
                $crop,
                trim((string) ($body['disease_name'] ?? '')),
                mb_substr($label, 0, 120),
                $severity,
                mb_substr($summary, 0, 2000),
            ]);
            $id = $insert->fetchColumn();
            $insert->closeCursor();

            if (!$id) {
                $pdo->rollBack();
                sendJson(['error' => 'duplicate', 'message' => 'Tin này đã tồn tại.'], 409);
            }

            if ($autoPublish) {
                $row = [
                    'id'            => (int) $id,
                    'source_url'    => $sourceUrl,
                    'published_at'  => $published,
                    'province'      => $province,
                    'crop_slug'     => $crop,
                    'disease_name'  => trim((string) ($body['disease_name'] ?? '')),
                    'disease_label' => $label,
                    'severity'      => $severity,
                    'summary'       => $summary,
                ];
                $alertId = officialPublishIngest($pdo, $row);
                if (!$alertId) {
                    $pdo->rollBack();
                    sendJson(['error' => 'publish failed', 'message' => 'Không tạo được cảnh báo (thiếu cây trồng?).'], 500);
                }
            }
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            error_log('[admin.ingest.create] ' . $e->getMessage());
            sendJson(['error' => 'server', 'message' => 'Không nhập được tin. Vui lòng thử lại.'], 500);
        }

        sendJson([
            'ok'      => true,
            'id'      => (int) $id,
            'status'  => $alertId ? 'approved' : 'pending',
            'alertId' => $alertId,
        ], 201);
    }

    /**
     * Nhập từ URL: tải bài, bóc thực thể, lưu chờ duyệt.
     * Dùng khi cán bộ dán link công văn/tin của tỉnh.
     */
    private function fetchByUrl($pdo) {
        $body = readJsonBody();
        $url  = trim((string) ($body['url'] ?? ''));

        if ($url === '' || !preg_match('#^https?://#i', $url)) {
            sendJson(['error' => 'invalid url'], 400);
        }
        if (!isSafeImageUrl($url)) {
            sendJson([
                'error'   => 'blocked url',
                'message' => 'Chỉ nhận URL công khai (không phải địa chỉ nội bộ).',
            ], 400);
        }

        $html = officialHttpGet($url, 20);
        if (!is_string($html) || $html === '' || strlen($html) > 3 * 1024 * 1024) {
            sendJson(['error' => 'fetch failed', 'message' => 'Không tải được bài.'], 502);
        }

        $article = officialParseArticle($html, $url);
        $extract = officialExtract($article);

        if (empty($extract['pests']) || empty($extract['provinces'])) {
            sendJson([
                'error'   => 'not enough data',
                'message' => 'Không nhận ra tỉnh hoặc dịch hại. Hãy dùng nhập tay.',
                'parsed'  => [
                    'title'     => $article['title'],
                    'provinces' => $extract['provinces'],
                    'pests'     => $extract['pests'],
                ],
            ], 422);
        }

        $provinces = count($extract['provinces']) > 3 ? [''] : $extract['provinces'];
        $created = [];
        try {
            $pdo->beginTransaction();
            $insert = $pdo->prepare(
                "INSERT INTO official_ingest
                   (source_url, title, published_at, province, crop_slug, disease_name,
                    disease_label, severity, summary, status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
                 ON CONFLICT (source_url, disease_label, province) DO NOTHING
                 RETURNING id"
            );

            foreach (array_slice($extract['pests'], 0, 3) as $pest) {
                foreach ($provinces as $province) {
                    $insert->execute([
                        mb_substr($url, 0, 500),
                        mb_substr($article['title'], 0, 500),
                        $article['published_at'],
                        $province,
                        $pest['crop'],
                        $pest['name_en'],
                        $pest['label'],
                        $extract['severity'] ?: 'warning',
                        mb_substr($extract['summary'], 0, 2000),
                    ]);
                    $newId = $insert->fetchColumn();
                    $insert->closeCursor();
                    if ($newId) $created[] = (int) $newId;
                }
            }
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            error_log('[admin.ingest.fetch] ' . $e->getMessage());
            sendJson(['error' => 'server', 'message' => 'Không lưu được tin từ URL. Vui lòng thử lại.'], 500);
        }

        sendJson([
            'ok'        => true,
            'created'   => $created,
            'resolved'  => $extract['resolved'],
            'severity'  => $extract['severity'],
            'provinces' => $provinces,
            'pests'     => array_map(fn($p) => $p['label'], $extract['pests']),
        ], 201);
    }

    /**
     * Duyệt báo cáo cộng đồng: verify (tính hệ số 2 khi gom cụm) hoặc reject.
     */
    private function listReports($pdo) {
        $status = trim((string) ($_GET['status'] ?? 'pending'));
        [$page, $perPage, $offset] = $this->adminListPagination(50);

        if ($status === '' || $status === 'all') {
            $countStmt = $pdo->prepare("SELECT COUNT(*) FROM disease_reports");
            $countStmt->execute();
            $total = (int) $countStmt->fetchColumn();
            $stmt = $pdo->prepare(
                "SELECT r.*, c.label AS crop_label, u.email
                   FROM disease_reports r
                   LEFT JOIN crops c ON c.id = r.crop_id
                   LEFT JOIN users u ON u.id = r.user_id
                  ORDER BY r.created_at DESC LIMIT $perPage OFFSET $offset"
            );
            $stmt->execute();
        } else {
            $countStmt = $pdo->prepare("SELECT COUNT(*) FROM disease_reports WHERE status = ?");
            $countStmt->execute([$status]);
            $total = (int) $countStmt->fetchColumn();
            $stmt = $pdo->prepare(
                "SELECT r.*, c.label AS crop_label, u.email
                   FROM disease_reports r
                   LEFT JOIN crops c ON c.id = r.crop_id
                   LEFT JOIN users u ON u.id = r.user_id
                  WHERE r.status = ?
                  ORDER BY r.created_at DESC LIMIT $perPage OFFSET $offset"
            );
            $stmt->execute([$status]);
        }

        $items = array_map(function ($r) {
            return [
                'id'           => $r['id'],
                'userEmail'    => $r['email'],
                'crop'         => $r['crop_slug'],
                'cropLabel'    => $r['crop_label'],
                'diseaseLabel' => $r['disease_label'],
                'province'     => $r['province'],
                'ward'         => $r['ward'],
                'note'         => $r['note'],
                'status'       => $r['status'],
                'createdAt'    => $r['created_at'],
            ];
        }, $stmt->fetchAll());
        adminList($items, $page, $perPage, $total);
    }

    private function reviewReport($pdo, $id, $action) {
        $stmt = $pdo->prepare("SELECT id, status FROM disease_reports WHERE id = ? LIMIT 1");
        $stmt->execute([$id]);
        $report = $stmt->fetch();
        if (!$report) {
            sendJson(['error' => 'not found'], 404);
        }

        $current = (string) $report['status'];
        $target = $action === 'verify' ? 'verified' : 'rejected';
        if ($current === 'rejected' && $target === 'verified') {
            sendJson(['error' => 'invalid_state', 'message' => 'Báo cáo đã bị từ chối, không thể xác minh.'], 409);
        }
        if ($current !== $target) {
            $pdo->prepare("UPDATE disease_reports SET status = ? WHERE id = ?")->execute([$target, $id]);
        }

        sendJson(['ok' => true, 'status' => $target]);
    }

    private function listIngest($pdo) {
        $status = trim((string) ($_GET['status'] ?? 'pending'));
        [$page, $perPage, $offset] = $this->adminListPagination(50);

        if ($status === '' || $status === 'all') {
            $countStmt = $pdo->prepare("SELECT COUNT(*) FROM official_ingest");
            $countStmt->execute();
            $total = (int) $countStmt->fetchColumn();
            $stmt = $pdo->prepare(
                "SELECT * FROM official_ingest ORDER BY created_at DESC LIMIT $perPage OFFSET $offset"
            );
            $stmt->execute();
        } else {
            $countStmt = $pdo->prepare("SELECT COUNT(*) FROM official_ingest WHERE status = ?");
            $countStmt->execute([$status]);
            $total = (int) $countStmt->fetchColumn();
            $stmt = $pdo->prepare(
                "SELECT * FROM official_ingest WHERE status = ? ORDER BY created_at DESC LIMIT $perPage OFFSET $offset"
            );
            $stmt->execute([$status]);
        }

        $items = array_map([$this, 'mapRow'], $stmt->fetchAll());
        adminList($items, $page, $perPage, $total);
    }

    /** Hỗ trợ cả ?limit= cũ của app admin lẫn ?page=&per_page= mới. */
    private function adminListPagination($defaultLimit = 50) {
        $limitParam = isset($_GET['limit']) ? (int) $_GET['limit'] : null;
        if ($limitParam !== null && !isset($_GET['per_page'])) {
            $perPage = min(200, max(1, $limitParam));
            $page = max(1, (int) ($_GET['page'] ?? 1));
            return [$page, $perPage, ($page - 1) * $perPage];
        }
        [$page, $perPage, $offset] = adminPagination($defaultLimit);
        return [$page, $perPage, $offset];
    }

    private function reviewIngest($pdo, $id, $action) {
        $stmt = $pdo->prepare("SELECT * FROM official_ingest WHERE id = ? LIMIT 1");
        $stmt->execute([$id]);
        $row = $stmt->fetch();
        if (!$row) {
            sendJson(['error' => 'not found', 'message' => 'Không có tin này.'], 404);
        }

        if ($action === 'reject') {
            if ($row['status'] === 'approved') {
                sendJson(['error' => 'invalid_state', 'message' => 'Tin đã được duyệt, không thể từ chối.'], 409);
            }
            if ($row['status'] === 'rejected') {
                sendJson(['ok' => true, 'status' => 'rejected']);
            }
            try {
                $pdo->beginTransaction();
                $upd = $pdo->prepare(
                    "UPDATE official_ingest
                        SET status = 'rejected', reviewed_at = CURRENT_TIMESTAMP
                      WHERE id = ? AND status = 'pending'"
                );
                $upd->execute([$id]);
                if ($upd->rowCount() === 0) {
                    $pdo->rollBack();
                    sendJson(['error' => 'invalid_state', 'message' => 'Trạng thái tin đã thay đổi, vui lòng tải lại.'], 409);
                }
                if (!empty($row['alert_id'])) {
                    $pdo->prepare(
                        "UPDATE crop_disease_alerts
                            SET is_active = 0, updated_at = CURRENT_TIMESTAMP
                          WHERE id = ?"
                    )->execute([$row['alert_id']]);
                }
                $pdo->commit();
            } catch (Throwable $e) {
                if ($pdo->inTransaction()) $pdo->rollBack();
                error_log('[admin.ingest.reject] ' . $e->getMessage());
                sendJson(['error' => 'server', 'message' => 'Không từ chối được tin. Vui lòng thử lại.'], 500);
            }
            sendJson(['ok' => true, 'status' => 'rejected']);
        }

        // Duyệt tin: chỉ pending → approved. Tin đã rejected không bao giờ publish.
        if ($row['status'] === 'rejected') {
            sendJson(['error' => 'invalid_state', 'message' => 'Tin đã bị từ chối, không thể duyệt.'], 409);
        }
        if ($row['status'] === 'approved' && !empty($row['alert_id'])) {
            sendJson(['ok' => true, 'status' => 'approved', 'alertId' => $row['alert_id']]);
        }

        $alertId = null;
        try {
            $pdo->beginTransaction();
            $lock = $pdo->prepare("SELECT * FROM official_ingest WHERE id = ? FOR UPDATE");
            $lock->execute([$id]);
            $fresh = $lock->fetch();
            if (!$fresh) {
                $pdo->rollBack();
                sendJson(['error' => 'not found', 'message' => 'Không có tin này.'], 404);
            }
            if ($fresh['status'] === 'rejected') {
                $pdo->rollBack();
                sendJson(['error' => 'invalid_state', 'message' => 'Tin đã bị từ chối, không thể duyệt.'], 409);
            }
            if ($fresh['status'] === 'approved' && !empty($fresh['alert_id'])) {
                $pdo->commit();
                sendJson(['ok' => true, 'status' => 'approved', 'alertId' => $fresh['alert_id']]);
            }
            $alertId = officialPublishIngest($pdo, $fresh);
            if (!$alertId) {
                $pdo->rollBack();
                sendJson([
                    'error' => 'publish failed',
                    'message' => 'Không tạo được cảnh báo (thiếu cây trồng?).',
                ], 500);
            }
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            error_log('[admin.ingest.approve] ' . $e->getMessage());
            sendJson(['error' => 'server', 'message' => 'Không duyệt được tin. Vui lòng thử lại.'], 500);
        }

        sendJson(['ok' => true, 'status' => 'approved', 'alertId' => $alertId]);
    }

    private function mapRow($r) {
        return [
            'id'            => (int) $r['id'],
            'sourceUrl'     => $r['source_url'],
            'title'         => $r['title'],
            'publishedAt'   => $r['published_at'],
            'province'      => $r['province'],
            'crop'          => $r['crop_slug'],
            'diseaseName'   => $r['disease_name'],
            'diseaseLabel'  => $r['disease_label'],
            'severity'      => $r['severity'],
            'summary'       => $r['summary'],
            'status'        => $r['status'],
            'alertId'       => $r['alert_id'],
            'createdAt'     => $r['created_at'],
            'reviewedAt'    => $r['reviewed_at'],
        ];
    }
}
