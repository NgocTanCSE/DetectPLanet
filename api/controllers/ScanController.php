<?php
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Scan controller.
 * GET /scan/session, POST /analyze
 */

require_once __DIR__ . '/../services/database.php';
require_once __DIR__ . '/../services/ai.php';
require_once __DIR__ . '/../middleware/rate_limit.php';

class ScanController {
    /**
     * Crops the app lets the user confirm before analysis. The vision model
     * available on the current Workers plan misidentifies plants often, so the
     * confirmed slug is injected into the prompt as a fixed constraint.
     * Keep slugs in sync with frontend/utils/crops.js.
     */
    private const CROP_HINTS = [
        'rice'      => ['label' => 'Lúa',        'scientific' => 'Oryza sativa'],
        'tomato'    => ['label' => 'Cà chua',    'scientific' => 'Solanum lycopersicum'],
        'maize'     => ['label' => 'Ngô',        'scientific' => 'Zea mays'],
        'potato'    => ['label' => 'Khoai tây',  'scientific' => 'Solanum tuberosum'],
        'coffee'    => ['label' => 'Cà phê',     'scientific' => 'Coffea arabica'],
        'pepper'    => ['label' => 'Hồ tiêu',    'scientific' => 'Piper nigrum'],
        'soybean'   => ['label' => 'Đậu nành',   'scientific' => 'Glycine max'],
        'vegetable' => ['label' => 'Rau cải',    'scientific' => 'Brassica'],
        'other'     => ['label' => 'Cây khác',   'scientific' => ''],
    ];

    public function handle($method) {
        if ($method === 'GET') {
            $this->handleGetScanSession();
        } elseif ($method === 'POST') {
            $this->handleAnalyze();
        } else {
            sendJson(['error' => 'not found'], 404);
        }
    }

    private function handleGetScanSession() {
        global $pdo;
        $pdo = requireDb();
        $uid = getUserIdFromToken();
        $scope = userScope($uid);

        $row = $pdo->query(
            "SELECT id, crop_label AS crop, disease, image, confidence, severity, created_at
             FROM scans WHERE scan_status='processing' AND deleted_at IS NULL $scope ORDER BY created_at DESC LIMIT 1"
        )->fetch();

        if (!$row) {
            sendJson(emptySession());
            return;
        }

        $steps = $pdo->prepare("SELECT * FROM scan_pipeline_steps WHERE scan_id=? ORDER BY sort_order");
        $steps->execute([$row['id']]);

        $dets = $pdo->prepare("SELECT * FROM scan_detections WHERE scan_id=? ORDER BY sort_order");
        $dets->execute([$row['id']]);

        sendJson([
            'id'         => $row['id'],
            'crop'       => $row['crop'],
            'disease'    => $row['disease'],
            'image'      => $row['image'],
            'confidence' => confStr($row['confidence']),
            'severity'   => $row['severity'],
            'time'       => fmtTime($row['created_at']),
            'pipeline'   => array_map('mapPipeline', $steps->fetchAll()),
            'detections' => array_map('mapDetection', $dets->fetchAll()),
        ]);
    }

    private function handleAnalyze() {
        global $pdo;
        $rlKey = (clientIp() . ':analyze');
        if (!rateLimit($rlKey)) {
            sendJson([
                'error'   => 'Rate limit exceeded',
                'message' => 'Quá nhiều yêu cầu phân tích. Vui lòng thử lại sau.',
            ], 429);
            return;
        }

        $pdo = requireDb();
        $uid = getUserIdFromToken();

        // Enforce Content-Length AND actual stream size before decoding.
        $body = readJsonBody(10 * 1024 * 1024);

        // Crop confirmed by the user in the app (see frontend/utils/crops.js).
        $cropSlug = strtolower(trim((string) ($body['crop'] ?? '')));
        $cropHint = null;
        if ($cropSlug !== '' && isset(self::CROP_HINTS[$cropSlug]) && $cropSlug !== 'other') {
            $cropHint = ['slug' => $cropSlug] + self::CROP_HINTS[$cropSlug];
        }

        $imageUri  = (string) ($body['imageUri'] ?? '');
        $rawBase64 = (string) ($body['base64'] ?? '');
        if (!$rawBase64 && preg_match('#^data:image/[\w.+-]+;base64,(.+)$#si', $imageUri, $m)) {
            $rawBase64 = $m[1];
        }

        if (!$rawBase64 && $imageUri !== '' && preg_match('#^https?://#i', $imageUri)) {
            if (!isSafeImageUrl($imageUri)) {
                sendJson([
                    'error'   => 'Invalid image URL',
                    'message' => 'URL ảnh không hợp lệ hoặc trỏ đến địa chỉ nội bộ.',
                ], 400);
                return;
            }
            $fetched = safeFetchUrl($imageUri, 10 * 1024 * 1024, 20);
            if (!empty($fetched['ok']) && strlen((string) $fetched['body']) > 0) {
                $rawBase64 = base64_encode($fetched['body']);
            } else {
                sendJson([
                    'error'   => 'Image fetch failed',
                    'message' => 'Không tải được ảnh từ URL đã cung cấp.',
                ], 400);
                return;
            }
        }

        if ($rawBase64 === '') {
            sendJson([
                'error'   => 'No image provided',
                'message' => 'Không nhận được ảnh. Hãy chụp ảnh lá hoặc chọn ảnh từ thư viện.',
            ], 400);
            return;
        }

        $decoded = base64_decode($rawBase64, true);
        if ($decoded === false || strlen($decoded) === 0) {
            sendJson([
                'error'   => 'Invalid image data',
                'message' => 'Dữ liệu ảnh không hợp lệ.',
            ], 400);
            return;
        }
        if (strlen($decoded) > 10 * 1024 * 1024) {
            sendJson([
                'error'   => 'Payload too large',
                'message' => 'Kích thước ảnh vượt quá giới hạn 10MB.',
            ], 413);
            return;
        }

        // Validate real image content (magic bytes / dimensions), not just base64.
        $info = @getimagesizefromstring($decoded);
        if (!$info || empty($info[0]) || empty($info[1]) || empty($info[2])) {
            sendJson([
                'error'   => 'Invalid image data',
                'message' => 'Dữ liệu không phải ảnh hợp lệ.',
            ], 400);
            return;
        }
        $typeMap = [
            IMAGETYPE_JPEG => ['jpg', 'image/jpeg'],
            IMAGETYPE_PNG  => ['png', 'image/png'],
            IMAGETYPE_WEBP => ['webp', 'image/webp'],
        ];
        $imageType = (int) $info[2];
        if (!isset($typeMap[$imageType])) {
            sendJson([
                'error'   => 'Unsupported image type',
                'message' => 'Chỉ hỗ trợ ảnh JPEG, PNG hoặc WEBP.',
            ], 400);
            return;
        }
        if ((int) $info[0] > 12000 || (int) $info[1] > 12000 || ((int) $info[0] * (int) $info[1]) > 40000000) {
            sendJson([
                'error'   => 'Image too large',
                'message' => 'Kích thước chiều hoặc số điểm ảnh quá lớn.',
            ], 400);
            return;
        }
        [$imageExt, $imageMime] = $typeMap[$imageType];

        $filename = 'leaf_' . bin2hex(random_bytes(6)) . '.' . $imageExt;

        // The web root layout differs between local dev (repo/api) and the
        // container (/var/www/html). Resolve the first writable "uploads"
        // directory instead of hard-coding ../../uploads, which pointed at
        // /var/www/uploads — owned by root, so PHP (www-data) could never
        // write there and every /analyze call failed with "Upload failed".
        $uploadDir = $this->resolveUploadDir();
        if ($uploadDir === null) {
            sendJson([
                'error'   => 'Upload dir unavailable',
                'message' => 'Máy chủ chưa sẵn sàng để lưu ảnh. Vui lòng thử lại sau.',
            ], 500);
            return;
        }
        $dest = $uploadDir . '/' . $filename;
        if (@file_put_contents($dest, $decoded) === false) {
            sendJson([
                'error'   => 'Upload failed',
                'message' => 'Không thể lưu ảnh lên máy chủ.',
            ], 500);
            return;
        }

        $imageUri = publicBaseUrl() . '/uploads/' . $filename;

        $diag = aiDiagnose('data:' . $imageMime . ';base64,' . base64_encode($decoded), $cropHint);
        if (!$diag['ok']) {
            @unlink($dest);
            sendJson([
                'error'   => 'Dịch vụ AI không phản hồi',
                'message' => $diag['error'] ?? 'Không thể nhận diện ảnh. Vui lòng thử lại.',
            ], 503);
            return;
        }
        $pred = $diag['prediction'];

        // A confirmed crop always wins over the model's guess.
        $finalCrop      = $cropHint ? $cropHint['slug'] : $pred['crop'];
        $finalCropLabel = $cropHint ? $cropHint['label'] : $pred['crop_label'];
        $finalDisease   = $pred['disease_label'];
        $severity       = $pred['severity'];
        $confidence     = $pred['confidence'];
        $recommendation = $pred['recommendation'];

        $spread = ($severity === 'healthy') ? 'Không có' : (($severity === 'warning') ? 'Chậm' : 'Nhanh');
        $stage  = ($severity === 'healthy') ? 'Phát triển tốt' : (($severity === 'warning') ? 'Khởi phát' : 'Đang bộc phát');
        $loss   = ($severity === 'healthy') ? '0%' : (($severity === 'warning') ? '5 - 10%' : '15 - 30%');

        $id = 'scan_' . bin2hex(random_bytes(4));

        try {
            $pdo->beginTransaction();
            $stmt = $pdo->prepare("INSERT INTO scans
                (id, crop, crop_label, disease, pathogen, image, confidence, severity,
                 recommendation, status_spread, status_stage, status_loss, scan_status, user_id, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'done', ?, NOW())");
            $stmt->execute([
                $id, $finalCrop, $finalCropLabel, $finalDisease, $pred['pathogen'], $imageUri,
                $confidence, $severity, $recommendation, $spread, $stage, $loss, $uid,
            ]);

            $pStmt = $pdo->prepare("INSERT INTO scan_pipeline_steps
                (scan_id, id, icon, title, descr, step_status, is_active, icon_bg, icon_color, sort_order)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
            $modelName = (strcasecmp($finalCrop, 'rice') === 0)
                ? 'Phân tích Cloudflare LLaMA Vision (Lúa)' : 'Phân tích Cloudflare LLaMA Vision';
            $pStmt->execute([$id, 'p1', 'camera',     'Chụp ảnh lá', 'Đã chụp ảnh', 'Hoàn tất', 1, '#DBEAFE', '#2563EB', 1]);
            $pStmt->execute([$id, 'p2', 'biotech',    $modelName, 'Nhận diện: ' . $finalDisease, 'Hoàn tất', 1, '#FEF3C7', '#D97706', 2]);
            $pStmt->execute([$id, 'p3', 'agronheart', 'Giải pháp điều trị', 'Độ tin cậy: ' . confStr($confidence) . '%', 'Hoàn tất', 1, '#DCFCE7', '#16A34A', 3]);

            $dStmt = $pdo->prepare("INSERT INTO scan_detections
                (scan_id, id, top, left_pos, confidence, severity, sort_order)
                VALUES (?, ?, ?, ?, ?, ?, ?)");
            foreach ($pred['detections'] as $i => $d) {
                $dStmt->execute([$id, $d['id'], $d['top'], $d['left'], $d['confidence'], $d['severity'], $i + 1]);
            }
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            @unlink($dest);
            error_log('[analyze] save failed: ' . $e->getMessage());
            sendJson([
                'error'   => 'server',
                'message' => 'Không lưu được kết quả phân tích. Vui lòng thử lại.',
            ], 500);
        }

        $dets = $pdo->prepare("SELECT * FROM scan_detections WHERE scan_id=? ORDER BY sort_order");
        $dets->execute([$id]);
        $steps = $pdo->prepare("SELECT * FROM scan_pipeline_steps WHERE scan_id=? ORDER BY sort_order");
        $steps->execute([$id]);

        sendJson([
            'id'             => $id,
            'crop'           => $finalCropLabel,
            'disease'        => $finalDisease,
            'pathogen'       => $pred['pathogen'],
            'image'          => $imageUri,
            'confidence'     => confStr($confidence),
            'severity'       => $severity,
            'recommendation' => $recommendation,
            'time'           => fmtTime(date('Y-m-d H:i:s')),
            'status'         => ['spread' => $spread, 'stage' => $stage, 'loss' => $loss],
            'pipeline'       => array_map('mapPipeline', $steps->fetchAll()),
            'detections'     => array_map('mapDetection', $dets->fetchAll()),
            'topk'           => $pred['topk'],
        ]);
    }

    /**
     * Return a writable directory for uploaded leaf photos (public /uploads).
     * Order: UPLOAD_DIR env → <web-root>/uploads → <project>/uploads.
     */
    private function resolveUploadDir() {
        $candidates = [
            getenv('UPLOAD_DIR') ?: null,
            dirname(__DIR__) . '/uploads',        // /var/www/html/uploads in Docker
            dirname(__DIR__, 2) . '/uploads',     // repo/api/uploads in local dev
        ];

        foreach ($candidates as $dir) {
            if (!$dir) {
                continue;
            }
            if (!is_dir($dir)) {
                @mkdir($dir, 0775, true);
            }
            if (is_dir($dir) && is_writable($dir)) {
                return rtrim($dir, '/');
            }
        }

        return null;
    }
}
