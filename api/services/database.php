<?php
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Database helpers & response utilities.
 * Extracted from api/index.php to keep the router lean.
 */

require_once __DIR__ . '/../config.php';

/**
 * Send JSON response and exit.
 */
function sendJson($data, $code = 200) {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
    exit;
}

/**
 * Read and decode a JSON request body.
 * - Enforces a maximum raw body size (Content-Length + actual stream bytes).
 * - Returns [] for an empty body.
 * - Sends 400 for malformed JSON / non-object JSON instead of silently [].
 */
function readJsonBody($maxBytes = 2097152) {
    static $rawCache = null;
    $len = (int) ($_SERVER['CONTENT_LENGTH'] ?? 0);
    if ($len > $maxBytes) {
        sendJson([
            'error'   => 'payload too large',
            'message' => 'Dữ liệu gửi lên vượt quá giới hạn cho phép.',
        ], 413);
    }
    if ($rawCache === null) {
        $raw = file_get_contents('php://input', false, null, 0, $maxBytes + 1);
        $rawCache = $raw === false ? '' : $raw;
    }
    $raw = $rawCache;
    if (strlen($raw) > $maxBytes) {
        sendJson([
            'error'   => 'payload too large',
            'message' => 'Dữ liệu gửi lên vượt quá giới hạn cho phép.',
        ], 413);
    }
    if (trim($raw) === '') return [];

    $data = json_decode($raw, true);
    if (json_last_error() !== JSON_ERROR_NONE || !is_array($data)) {
        sendJson([
            'error'   => 'invalid json',
            'message' => 'Body JSON không hợp lệ.',
        ], 400);
    }
    return $data;
}

/**
 * Parse boolean-like values strictly. Returns true/false or null if invalid.
 */
function parseBoolStrict($value) {
    if (is_bool($value)) return $value;
    if (is_int($value) || is_float($value)) {
        if ((int) $value === 0) return false;
        if ((int) $value === 1) return true;
        return null;
    }
    if (is_string($value)) {
        $v = strtolower(trim($value));
        if (in_array($v, ['1', 'true', 'yes', 'on'], true)) return true;
        if (in_array($v, ['0', 'false', 'no', 'off', ''], true)) return false;
    }
    return null;
}

/**
 * Require a working PDO connection. Returns honest 503 when DB is down.
 */
function requireDb() {
    global $pdo;
    if ($pdo === null) {
        sendJson([
            'error' => 'Cơ sở dữ liệu không khả dụng',
            'message' => 'Không thể kết nối database. Kiểm tra dịch vụ postgres.',
        ], 503);
    }
    return $pdo;
}

/**
 * Chặn tài khoản bị khóa / xóa mềm. Gọi sau khi biết user id.
 * Trả 403 và xóa phiên hiện tại (nếu có token) để app đăng nhập lại.
 */
function assertUserNotBlocked($pdo, $userId) {
    if ($userId === null || $userId === '') return;
    try {
        $stmt = $pdo->prepare("SELECT status, deleted_at FROM users WHERE id = ?");
        $stmt->execute([(int) $userId]);
        $u = $stmt->fetch();
    } catch (Throwable $e) {
        return; // DB cũ chưa có cột → bỏ qua, không chặn nhầm.
    }
    if (!$u) return;

    $blocked = !empty($u['deleted_at']) || (($u['status'] ?? 'active') === 'suspended');
    if (!$blocked) return;

    try {
        $pdo->prepare("DELETE FROM sessions WHERE user_id = ?")->execute([(int) $userId]);
    } catch (Throwable $e) {
        // ignore
    }

    sendJson([
        'error'   => 'account_suspended',
        'message' => !empty($u['deleted_at'])
            ? 'Tài khoản đã bị xóa. Vui lòng liên hệ quản trị viên.'
            : 'Tài khoản đã bị khóa. Vui lòng liên hệ quản trị viên.',
    ], 403);
}

/**
 * Extract authenticated user ID from Bearer token.
 * Returns NULL when no/invalid/expired token (guest mode). Never impersonates
 * another user. When REQUIRE_AUTH=true, sends 401 and exits instead.
 */
function getUserIdFromToken() {
    global $pdo;
    if ($pdo === null) return null;
    $token = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    if (preg_match('/^Bearer\s+(.+)$/i', $token, $m)) {
        $token = trim($m[1]);
    } else {
        $token = trim((string) ($_SERVER['HTTP_X_AUTH_TOKEN'] ?? ''));
    }
    $requireAuth = strtolower(getenv('REQUIRE_AUTH') ?: '') === 'true';
    if (!$token) {
        if ($requireAuth) {
            sendJson([
                'error'   => 'No session token',
                'message' => 'Vui lòng đăng nhập để sử dụng tính năng này.',
            ], 401);
        }
        return null;
    }
    // New sessions store sha256(token); legacy sessions stored the raw token.
    $hash = hash('sha256', $token);
    $stmt = $pdo->prepare(
        "SELECT user_id FROM sessions
          WHERE (id = ? OR id = ?) AND expires_at > NOW()
          LIMIT 1"
    );
    $stmt->execute([$token, $hash]);
    $row = $stmt->fetch();
    if (!$row) {
        if ($requireAuth) {
            sendJson([
                'error'   => 'Invalid or expired session',
                'message' => 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
            ], 401);
        }
        return null;
    }
    assertUserNotBlocked($pdo, (int) $row['user_id']);
    return (int) $row['user_id'];
}

/**
 * Build SQL WHERE fragment scoping scans to the authenticated user.
 *
 * Guest mode (no valid token) maps to user_id IS NULL: anonymous scans are
 * stored with user_id NULL by ScanController, and ResultController already
 * treats NULL as the guest owner. This keeps Home / History / result/latest
 * consistent with result/{id} for guests instead of returning empty data
 * with `AND 1=0`. (Set REQUIRE_AUTH=true to require login for data routes.)
 */
function userScope($userId) {
    if ($userId === null || $userId === '' || (int) $userId <= 0) {
        return 'AND user_id IS NULL';
    }
    return 'AND user_id = ' . (int) $userId;
}

/**
 * Build the public base URL without trusting an arbitrary Host header.
 * Prefers PUBLIC_URL / APP_URL from config env; otherwise falls back to a
 * sanitized Host value.
 */
function publicBaseUrl() {
    global $PUBLIC_URL;
    $configured = trim((string) ($PUBLIC_URL ?? ''));
    if ($configured !== '' && preg_match('#^https?://[A-Za-z0-9.\-]+(:\d{1,5})?(/[A-Za-z0-9._~\-/]*)?$#i', $configured)) {
        return rtrim($configured, '/');
    }
    $host = (string) ($_SERVER['HTTP_HOST'] ?? '');
    if (!preg_match('#^[A-Za-z0-9.\-]+(:\d{1,5})?$#', $host) || strpos($host, '..') !== false) {
        $host = 'localhost';
    }
    $proto = ((!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
              || strtolower((string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https')
        ? 'https' : 'http';
    return $proto . '://' . $host;
}

/**
 * Return true when an IP literal is a globally routable public address.
 * Blocks private, loopback, link-local, CGNAT, multicast, documentation,
 * IPv6 ULA/link-local and IPv4-mapped IPv6 forms.
 */
function isPublicIp($ip) {
    $ip = trim((string) $ip);
    if ($ip === '' || strpos($ip, '%') !== false) return false;
    if (preg_match('/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i', $ip, $m)) {
        $ip = $m[1];
    }
    if (filter_var($ip, FILTER_VALIDATE_IP) === false) return false;

    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false) {
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false) {
            return false;
        }
        $long = ip2long($ip);
        if ($long === false) return false;
        $blocked = [
            ['100.64.0.0', '100.127.255.255'],   // CGNAT
            ['192.0.0.0', '192.0.2.255'],        // IETF / TEST-NET-1
            ['198.18.0.0', '198.19.255.255'],    // benchmarking
            ['240.0.0.0', '255.255.255.255'],    // reserved / broadcast
        ];
        foreach ($blocked as $range) {
            $a = ip2long($range[0]);
            $b = ip2long($range[1]);
            if ($a !== false && $b !== false && $long >= $a && $long <= $b) return false;
        }
        return true;
    }

    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false) {
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false) {
            return false;
        }
        $bin = inet_pton($ip);
        if ($bin === false || strlen($bin) !== 16) return false;
        $b0 = ord($bin[0]);
        $b1 = ord($bin[1]);
        if (($b0 & 0xFE) === 0xFC) return false;                  // fc00::/7 ULA
        if ($b0 === 0xFE && ($b1 & 0xC0) === 0x80) return false;  // fe80::/10 link-local
        if ($b0 === 0xFF) return false;                           // multicast
        if ($bin === inet_pton('::') || $bin === inet_pton('::1')) return false;
        if ($b0 === 0x20 && $b1 === 0x01 && ord($bin[2]) === 0x0D && ord($bin[3]) === 0xB8) {
            return false; // 2001:db8::/32 documentation
        }
        return true;
    }
    return false;
}

/**
 * Resolve a hostname (or IP literal) and return all public IPs, or [] if any
 * resolved address is private/reserved or resolution fails.
 */
function resolvePublicHost($host) {
    $host = trim((string) $host);
    if ($host === '') return [];
    $host = rtrim($host, '.');
    $lower = strtolower($host);
    if ($lower === 'localhost' || $lower === 'localhost.localdomain') return [];

    $bare = trim($host, '[]');
    if (filter_var($bare, FILTER_VALIDATE_IP) !== false) {
        return isPublicIp($bare) ? [$bare] : [];
    }

    $ips = [];
    $records = @dns_get_record($host, DNS_A | DNS_AAAA);
    if (is_array($records)) {
        foreach ($records as $r) {
            if (!empty($r['ip'])) $ips[] = $r['ip'];
            if (!empty($r['ipv6'])) $ips[] = $r['ipv6'];
        }
    }
    if (!$ips) {
        $v4 = @gethostbynamel($host);
        if (is_array($v4)) $ips = $v4;
    }
    $ips = array_values(array_unique(array_filter($ips, 'is_string')));
    if (!$ips) return [];
    foreach ($ips as $ip) {
        if (!isPublicIp($ip)) return [];
    }
    return $ips;
}

/**
 * Validate that a URL points to a public HTTP(S) host on the standard port.
 */
function isSafeImageUrl($url) {
    if (!is_string($url) || trim($url) === '') return false;
    if (preg_match('/[\x00-\x1f\x7f]/', $url)) return false;

    $parsed = parse_url($url);
    if ($parsed === false) return false;

    $scheme = strtolower($parsed['scheme'] ?? '');
    if ($scheme !== 'http' && $scheme !== 'https') return false;
    if (!empty($parsed['user']) || !empty($parsed['pass'])) return false;

    $port = isset($parsed['port']) ? (int) $parsed['port'] : ($scheme === 'https' ? 443 : 80);
    if (!(($scheme === 'http' && $port === 80) || ($scheme === 'https' && $port === 443))) return false;

    $host = $parsed['host'] ?? '';
    if ($host === '') return false;
    return count(resolvePublicHost($host)) > 0;
}

/**
 * Fetch a public URL safely: no redirects, IP pinned to the validated address,
 * TLS verified against the original hostname, bounded time and size.
 *
 * @return array{ok:bool,body?:string,status?:int,error?:string}
 */
function safeFetchUrl($url, $maxBytes = 10485760, $timeout = 20) {
    if (!isSafeImageUrl($url)) {
        return ['ok' => false, 'error' => 'unsafe_url'];
    }
    $parsed = parse_url($url);
    $scheme = strtolower($parsed['scheme']);
    $host = $parsed['host'];
    $bareHost = trim($host, '[]');
    $ips = resolvePublicHost($bareHost);
    if (!$ips) {
        return ['ok' => false, 'error' => 'unsafe_host'];
    }
    $port = isset($parsed['port']) ? (int) $parsed['port'] : ($scheme === 'https' ? 443 : 80);
    $ip = $ips[0];
    $ipForUrl = strpos($ip, ':') !== false ? '[' . $ip . ']' : $ip;
    $path = $parsed['path'] ?? '/';
    if ($path === '') $path = '/';
    if (!empty($parsed['query'])) $path .= '?' . $parsed['query'];

    $defaultPort = ($scheme === 'https') ? 443 : 80;
    $target = $scheme . '://' . $ipForUrl . ($port === $defaultPort ? '' : ':' . $port) . $path;
    $hostHeader = $bareHost . ($port === $defaultPort ? '' : ':' . $port);

    $ctx = stream_context_create([
        'http' => [
            'method'          => 'GET',
            'header'          => "Host: $hostHeader\r\nUser-Agent: DetectPlanet/1.0\r\nAccept: image/*\r\nConnection: close\r\n",
            'timeout'         => $timeout,
            'follow_location' => 0,
            'max_redirects'   => 0,
            'ignore_errors'   => true,
        ],
        'ssl' => [
            'verify_peer'      => true,
            'verify_peer_name' => true,
            'peer_name'        => $bareHost,
            'SNI_enabled'      => true,
        ],
    ]);

    $fp = @fopen($target, 'rb', false, $ctx);
    if (!$fp) {
        return ['ok' => false, 'error' => 'connect_failed'];
    }
    $meta = stream_get_meta_data($fp);
    $headers = $meta['wrapper_data'] ?? ($http_response_header ?? []);
    $status = 0;
    if (is_array($headers)) {
        foreach ($headers as $h) {
            if (is_string($h) && preg_match('#^HTTP/\S+\s+(\d{3})#', $h, $mm)) {
                $status = (int) $mm[1];
            }
        }
    }
    if ($status < 200 || $status >= 300) {
        fclose($fp);
        return ['ok' => false, 'error' => 'http_' . $status, 'status' => $status];
    }
    $body = stream_get_contents($fp, $maxBytes + 1);
    fclose($fp);
    if ($body === false) {
        return ['ok' => false, 'error' => 'read_failed'];
    }
    if (strlen($body) > $maxBytes) {
        return ['ok' => false, 'error' => 'too_large'];
    }
    return ['ok' => true, 'body' => $body, 'status' => $status];
}

/**
 * Format relative time in Vietnamese.
 */
function fmtTime($created) {
    if (!$created) return '';
    $ts = strtotime($created);
    if (!$ts) return '';
    $diff = time() - $ts;
    if ($diff < 60)  return 'Vừa quét lúc ' . date('H:i', $ts);
    if ($diff < 3600) return (int) floor($diff / 60) . ' phút trước';
    if ($diff < 86400) return (int) floor($diff / 3600) . ' giờ trước';
    return date('d/m/Y H:i', $ts);
}

/**
 * Confidence to string with one decimal.
 */
function confStr($c) {
    return ($c === null || $c === '') ? '' : number_format((float) $c, 1);
}

$sevLabel = ['healthy' => 'Cây khỏe', 'warning' => 'Cảnh báo nhỏ', 'danger' => 'Nguy hiểm'];

function mapRecent($r) {
    global $sevLabel;
    return [
        'id'         => $r['id'],
        'plant'      => $r['crop_label'],
        'disease'    => $r['disease'],
        'image'      => $r['image'],
        'confidence' => confStr($r['confidence']),
        'time'       => fmtTime($r['created_at']),
        'severity'   => $r['severity'],
        'label'      => $sevLabel[$r['severity']] ?? $r['severity'],
    ];
}

function mapRecord($r) {
    return [
        'id'        => $r['id'],
        'crop'      => $r['crop'],
        'cropLabel' => $r['crop_label'],
        'title'     => $r['disease'],
        'confidence'=> confStr($r['confidence']),
        'severity'  => $r['severity'],
        'time'      => fmtTime($r['created_at']),
        'image'     => $r['image'],
        'is_saved'  => (int) $r['is_saved'],
    ];
}

function mapPipeline($row) {
    return [
        'id'        => $row['id'],
        'icon'      => $row['icon'],
        'title'     => $row['title'],
        'desc'      => $row['descr'],
        'status'    => $row['step_status'],
        'active'    => (bool) $row['is_active'],
        'iconBg'    => $row['icon_bg'],
        'iconColor' => $row['icon_color'],
    ];
}

function mapDetection($row) {
    return [
        'id'         => $row['id'],
        'top'        => $row['top'],
        'left'       => $row['left_pos'],
        'confidence' => $row['confidence'],
        'severity'   => $row['severity'],
    ];
}

function emptySession() {
    return ['id' => '', 'crop' => '', 'disease' => '', 'image' => '', 'confidence' => '',
            'severity' => 'healthy', 'time' => '', 'pipeline' => [], 'detections' => []];
}

function emptyReport() {
    return ['id' => '', 'crop' => '', 'disease' => '', 'pathogen' => '', 'severity' => 'healthy',
            'image' => '', 'confidence' => '', 'time' => '',
            'status' => ['spread' => '', 'stage' => '', 'loss' => ''],
            'recommendation' => '', 'accordion' => [], 'detections' => []];
}

function loadGuides($pdo) {
    $guides = $pdo->query(
        "SELECT * FROM guides WHERE is_published = 1 ORDER BY sort_order ASC, id ASC"
    )->fetchAll();
    $out = [];
    foreach ($guides as $g) {
        $secs = $pdo->prepare("SELECT * FROM guide_sections WHERE guide_id=? ORDER BY sort_order, id");
        $secs->execute([$g['id']]);
        $sections = array_map(function ($s) {
            return [
                'icon'      => $s['icon'],
                'title'     => $s['title'],
                'body'      => $s['body'],
                'badge'     => $s['badge'],
                'badgeBg'   => $s['badge_bg'],
                'badgeText' => $s['badge_text'],
                'bg'        => $s['bg'],
            ];
        }, $secs->fetchAll());
        $out[] = ['id' => $g['id'], 'icon' => $g['icon'], 'title' => $g['title'],
                  'subtitle' => $g['subtitle'], 'sections' => $sections];
    }
    return $out;
}
