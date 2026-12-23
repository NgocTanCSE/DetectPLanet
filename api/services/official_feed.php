<?php
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Đọc tin từ website Cục Trồng trọt & BVTV (GĐ3).
 *
 * Lưu ý đã khảo sát (xem tasks/notes-ppd.md):
 *  - ppd.gov.vn không còn mục "Cảnh báo SVGH" cập nhật (bài mới nhất 2017),
 *    không có RSS/sitemap. Tin dịch hại nằm rải rác ở "Tin mới nhất" và
 *    "Công bố dịch".
 *  - Vì vậy pipeline chỉ ĐỀ XUẤT tin cho người duyệt, không tự đăng hàng loạt.
 *
 * Không đăng lại toàn văn: chỉ lưu tiêu đề, tóm tắt ngắn và link nguồn.
 */

require_once __DIR__ . '/text.php';
require_once __DIR__ . '/provinces.php';
require_once __DIR__ . '/keywords.php';
require_once __DIR__ . '/disease_risk.php';
require_once __DIR__ . '/jobs.php';

const OFFICIAL_HTTP_MAX_BYTES = 3145728; // 3MB — đủ cho 1 bài HTML, chặn response phình to
const OFFICIAL_HTTP_MAX_REDIRECTS = 3;

/**
 * Kiểm tra host literal / IP resolve có phải địa chỉ công cộng không.
 * Trả ['host','port','ip','is_ip'] hoặc null nếu bị chặn.
 */
function officialResolvePublicUrl($url) {
    if (!is_string($url) || $url === '') return null;
    if (preg_match('/[\x00-\x20\x7f]/', $url)) return null; // chặn khoảng trắng/CRLF injection
    $parts = parse_url($url);
    if (!is_array($parts)) return null;
    if (!empty($parts['user']) || !empty($parts['pass'])) return null;

    $scheme = strtolower((string) ($parts['scheme'] ?? ''));
    if ($scheme !== 'http' && $scheme !== 'https') return null;

    $host = strtolower(trim((string) ($parts['host'] ?? ''), " \t\n\r\0\x0B."));
    if ($host === '' || $host === 'localhost' || preg_match('/\.(local|internal|localhost)$/i', $host)) {
        return null;
    }
    // URL có IPv6 literal (host chứa ':') → không resolve bằng gethostbynamel an toàn.
    if (strpos($host, ':') !== false || strpos($host, '[') !== false) return null;
    // Dạng số/hex/thiếu octet của IPv4 có thể bị resolver hiểu thành IP private.
    if (preg_match('/^\d+$/', $host) || preg_match('/^0x[0-9a-f]+$/i', $host)) return null;
    $dotParts = explode('.', $host);
    if (count($dotParts) > 1 && count($dotParts) !== 4 && array_reduce($dotParts, function ($ok, $p) {
        return $ok && preg_match('/^\d+$/', $p);
    }, true)) {
        return null;
    }
    if (count($dotParts) === 4 && array_reduce($dotParts, function ($ok, $p) {
        return $ok && preg_match('/^\d+$/', $p);
    }, true)) {
        foreach ($dotParts as $octet) {
            if ((int) $octet > 255) return null;
        }
    }

    $port = isset($parts['port']) ? (int) $parts['port'] : ($scheme === 'https' ? 443 : 80);
    if ($port !== 80 && $port !== 443) return null;

    $isIp = filter_var($host, FILTER_VALIDATE_IP) !== false;
    if ($isIp) {
        $ips = [$host];
    } else {
        $ips = gethostbynamel($host);
        if ($ips === false || empty($ips)) return null;
    }

    foreach ($ips as $ip) {
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false) {
            return null;
        }
        // Dải CGNAT 100.64.0.0/10 / multicast / benchmark không nằm trọn trong cờ PHP.
        if (preg_match('/^(\d+)\.(\d+)\./', $ip, $m)) {
            $a = (int) $m[1];
            $b = (int) $m[2];
            if ($a === 100 && $b >= 64 && $b <= 127) return null;
            if ($a === 198 && ($b === 18 || $b === 19)) return null;
            if ($a >= 224) return null;
        }
    }

    // URL chuẩn hoá (host không dấu chấm cuối) để CURLOPT_RESOLVE khớp đúng host.
    $path = $parts['path'] ?? '/';
    if ($path === '' || $path[0] !== '/') $path = '/' . $path;
    $query = isset($parts['query']) ? '?' . $parts['query'] : '';
    $canonical = $scheme . '://' . $host
        . ((($scheme === 'https' && $port === 443) || ($scheme === 'http' && $port === 80)) ? '' : ':' . $port)
        . $path . $query;

    return ['url' => $canonical, 'host' => $host, 'port' => $port, 'ip' => $ips[0], 'is_ip' => $isIp];
}

/**
 * GET HTML với timeout, UA định danh, chặn SSRF ở từng hop chuyển hướng.
 * Không bật CURLOPT_FOLLOWLOCATION; tự xử lý redirect và validate từng URL
 * đích (scheme, port, IP công cộng) trước khi request. Trả null khi lỗi.
 */
function officialHttpGet($url, $timeout = 20) {
    $current = $url;

    for ($hop = 0; $hop <= OFFICIAL_HTTP_MAX_REDIRECTS; $hop++) {
        $target = officialResolvePublicUrl($current);
        if ($target === null) {
            error_log('official: blocked/unsafe URL ' . $current);
            return null;
        }
        if (!function_exists('curl_init')) {
            // Fallback stream không pin được IP theo CURLOPT_RESOLVE → từ chối để
            // không tạo lỗ hổng DNS rebinding; ext-curl là bắt buộc cho fetch an toàn.
            error_log('official: ext-curl required for SSRF-safe fetch');
            return null;
        }
        $current = $target['url'];

        $nextUrl = null;
        $resolved = false;

        for ($attempt = 1; $attempt <= 2; $attempt++) {
            $body = false;
            $code = 0;
            $err  = '';
            $location = '';

            $buf = '';
            $ch = curl_init($current);
            $opts = [
                CURLOPT_RETURNTRANSFER => false,
                CURLOPT_TIMEOUT        => $timeout,
                CURLOPT_CONNECTTIMEOUT => 8,
                CURLOPT_FOLLOWLOCATION => false,
                CURLOPT_USERAGENT      => 'DetectPlanet/1.0 (canh bao dich benh)',
                CURLOPT_WRITEFUNCTION  => function ($ch, $chunk) use (&$buf) {
                    if (strlen($buf) + strlen($chunk) > OFFICIAL_HTTP_MAX_BYTES) {
                        return 0;
                    }
                    $buf .= $chunk;
                    return strlen($chunk);
                },
            ];
            if (defined('CURLOPT_PROTOCOLS')) {
                $opts[CURLOPT_PROTOCOLS] = CURLPROTO_HTTP | CURLPROTO_HTTPS;
            }
            if (!$target['is_ip']) {
                $opts[CURLOPT_RESOLVE] = [$target['host'] . ':' . $target['port'] . ':' . $target['ip']];
            }
            curl_setopt_array($ch, $opts);
            $ok = curl_exec($ch);
            $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
            $err  = curl_error($ch);
            $location = (string) curl_getinfo($ch, CURLINFO_REDIRECT_URL);
            curl_close($ch);
            $body = ($ok !== false) ? $buf : false;

            if ($body !== false && $code >= 200 && $code < 300) {
                return $body;
            }

            if (in_array($code, [301, 302, 303, 307, 308], true) && $location !== '') {
                $nextUrl = officialAbsoluteUrl($location, $current);
                if ($nextUrl === '') {
                    error_log("official: invalid redirect location from $current");
                    return null;
                }
                $resolved = true;
                break;
            }

            error_log("official: GET $current failed (attempt $attempt, http=$code, err=$err)");
            if ($attempt === 1) usleep(1000000);
        }

        if ($resolved && $nextUrl !== null) {
            $current = $nextUrl;
            continue;
        }
        return null;
    }

    error_log('official: too many redirects for ' . $url);
    return null;
}

function officialDom($html) {
    $doc = new DOMDocument();
    libxml_use_internal_errors(true);
    $doc->loadHTML('<?xml encoding="UTF-8">' . $html, LIBXML_NOWARNING | LIBXML_NOERROR);
    libxml_clear_errors();
    return $doc;
}

/**
 * Text của node, đã bỏ script/style và gom khoảng trắng.
 */
function officialNodeText($node) {
    if (!$node) return '';
    $doc = $node->ownerDocument;
    $xpath = new DOMXPath($doc);
    foreach ($xpath->query('.//script|.//style|.//noscript', $node) as $n) {
        if ($n->parentNode) $n->parentNode->removeChild($n);
    }
    $text = $node->textContent;
    $text = preg_replace('/\s+/u', ' ', $text);
    return trim($text);
}

/**
 * Ghép href tương đối thành URL tuyệt đối.
 */
function officialAbsoluteUrl($href, $baseUrl) {
    $href = trim(html_entity_decode((string) $href));
    if ($href === '' || stripos($href, 'javascript:') === 0 || strpos($href, '#') === 0) {
        return '';
    }
    if (preg_match('#^https?://#i', $href)) return $href;
    $parts = parse_url($baseUrl);
    $scheme = strtolower((string) ($parts['scheme'] ?? 'https'));
    if ($scheme !== 'http' && $scheme !== 'https') $scheme = 'https';
    if (strpos($href, '//') === 0) return $scheme . ':' . $href;

    $host   = $parts['host'] ?? 'ppd.gov.vn';
    if (strpos($href, '/') === 0) return "$scheme://$host$href";

    $path = $parts['path'] ?? '/';
    $dir = rtrim(dirname($path), '/');
    return "$scheme://$host$dir/$href";
}

/**
 * Lấy danh sách bài từ một trang danh mục.
 *
 * @return array<int, array{url:string,title:string}>
 */
function officialParseListing($html, $pageUrl, $allowedPrefixes = []) {
    $doc = officialDom($html);
    $xpath = new DOMXPath($doc);
    $pageHost = parse_url($pageUrl, PHP_URL_HOST);

    $items = [];
    $seen = [];

    foreach ($xpath->query('//a[@href]') as $a) {
        $href  = $a->getAttribute('href');
        $title = trim(preg_replace('/\s+/u', ' ', $a->textContent));
        if (mb_strlen($title) < 20) continue;

        $url = officialAbsoluteUrl($href, $pageUrl);
        if ($url === '' || isset($seen[$url])) continue;
        if (strtolower((string) parse_url($url, PHP_URL_HOST)) !== strtolower((string) $pageHost)) continue;

        $path = parse_url($url, PHP_URL_PATH) ?? '';
        if (substr($path, -5) !== '.html') continue;

        // Chỉ nhận bài chi tiết (>= 2 đoạn path), bỏ trang danh mục cấp 1.
        $segments = array_values(array_filter(explode('/', trim($path, '/'))));
        if (count($segments) < 2) continue;

        if (!empty($allowedPrefixes)) {
            $ok = false;
            foreach ($allowedPrefixes as $prefix) {
                if (strpos($path, $prefix) === 0) { $ok = true; break; }
            }
            if (!$ok) continue;
        }

        $seen[$url] = true;
        $items[] = ['url' => $url, 'title' => $title];
    }

    return $items;
}

/**
 * Bóc tiêu đề / ngày đăng / nội dung từ trang bài viết.
 *
 * @return array{title:string,published_at:?string,body:string,source_url:string}
 */
function officialParseArticle($html, $url) {
    $doc = officialDom($html);
    $xpath = new DOMXPath($doc);

    $title = '';
    foreach (['//h1', '//meta[@property="og:title"]/@content', '//title'] as $q) {
        $nodes = $xpath->query($q);
        if ($nodes && $nodes->length) {
            $title = trim($nodes->item(0)->textContent);
            if ($title === '') $title = trim($nodes->item(0)->nodeValue);
            if ($title !== '') break;
        }
    }

    $published = null;
    foreach (['//div[contains(@class,"date")]', '//span[contains(@class,"date")]'] as $q) {
        $nodes = $xpath->query($q);
        if ($nodes && $nodes->length) {
            if (preg_match('#(\d{1,2})/(\d{1,2})/(\d{4})#', $nodes->item(0)->textContent, $m)) {
                $published = sprintf('%04d-%02d-%02d', (int) $m[3], (int) $m[2], (int) $m[1]);
                break;
            }
        }
    }
    if ($published === null) {
        $nodes = $xpath->query('//meta[@property="article:published_time"]/@content');
        if ($nodes && $nodes->length) {
            $ts = strtotime(trim($nodes->item(0)->nodeValue));
            if ($ts) $published = date('Y-m-d', $ts);
        }
    }

    $bodyNode = null;
    foreach ([
        '//article[contains(@class,"article-detail")]',
        '//div[contains(@class,"article-detail")]',
        '//div[contains(@class,"page-content")]',
        '//body',
    ] as $q) {
        $nodes = $xpath->query($q);
        if ($nodes && $nodes->length) { $bodyNode = $nodes->item(0); break; }
    }
    $body = officialNodeText($bodyNode);

    // Bỏ tiêu đề + dòng ngày ở đầu nội dung để tóm tắt không lặp.
    if ($title !== '' && strpos($body, $title) === 0) {
        $body = trim(mb_substr($body, mb_strlen($title)));
    }
    $body = preg_replace('/^Ngày đăng:\s*\d{1,2}\/\d{1,2}\/\d{4}\s*/u', '', $body);
    $body = preg_replace('/^Lượt xem\s*\d+\s*/u', '', $body);

    return [
        'title'        => $title,
        'published_at' => $published,
        'body'         => trim($body),
        'source_url'   => $url,
    ];
}

/**
 * Rút thực thể từ một bài.
 *
 * @return array{
 *   provinces:string[], pests:array, crops:string[],
 *   severity:string, resolved:bool, summary:string
 * }
 */
function officialExtract($article) {
    $title = $article['title'] ?? '';
    $body  = $article['body'] ?? '';
    $all   = $title . '. ' . $body;

    $provinces = matchProvinces($all);
    $pests     = extractPests($all);
    $crops     = extractCrops($all);
    $severity  = severityFromText($all);
    $resolved  = isResolvedOutbreak($all);

    // Tóm tắt: ưu tiên câu đầu có chứa tên dịch hại hoặc địa danh.
    $summary = mb_substr($body, 0, 500);
    if (mb_strlen($summary) >= 500) $summary = mb_substr($summary, 0, 497) . '…';

    return [
        'provinces' => $provinces,
        'pests'     => $pests,
        'crops'     => $crops,
        'severity'  => $severity,
        'resolved'  => $resolved,
        'summary'   => $summary,
    ];
}

/**
 * Ngày cutoff (YYYY-MM-DD) cho tin chính thức: bài cũ hơn 2 năm (giờ VN)
 * không có giá trị cảnh báo. Tách hàm thuần để test được với mốc thời gian cố định.
 */
function officialCutoffDate($now = null) {
    $tz = new DateTimeZone('Asia/Ho_Chi_Minh');
    $at = ($now instanceof DateTimeInterface)
        ? DateTimeImmutable::createFromInterface($now)->setTimezone($tz)
        : new DateTimeImmutable('now', $tz);
    return $at->modify('-2 years')->format('Y-m-d');
}

/**
 * Bài có published_at hợp lệ và cũ hơn cutoff?
 */
function officialIsStaleArticle($publishedAt, $cutoffDate) {
    if (!is_string($publishedAt) || !is_string($cutoffDate)) return false;
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $publishedAt)) return false;
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $cutoffDate)) return false;
    return $publishedAt < $cutoffDate;
}

/**
 * Tạo (hoặc cập nhật) cảnh báo `source='official'` từ một dòng official_ingest.
 *
 * - Chỉ lưu tiêu đề + tóm tắt + link; không đăng lại toàn văn.
 * - Cảnh báo hết hạn sau 30 ngày kể từ ngày đăng bài.
 * - Tắt cảnh báo thời tiết trùng bệnh/khu vực để không hiện 2 thẻ giống nhau.
 *
 * @return string|null alert id
 */
function officialPublishIngest($pdo, array $row) {
    return jobWithTransaction($pdo, function ($pdo) use ($row) {
        $cropSlug = $row['crop_slug'] ?: 'other';
        $stmt = $pdo->prepare("SELECT id FROM crops WHERE slug = ? LIMIT 1");
        $stmt->execute([$cropSlug]);
        $cropId = $stmt->fetchColumn();
        if (!$cropId) {
            $stmt->execute(['other']);
            $cropId = $stmt->fetchColumn();
        }
        if (!$cropId) return null;

        $province    = isVnProvince($row['province'] ?? '') ? $row['province'] : '';
        $published   = !empty($row['published_at']) ? $row['published_at'] : date('Y-m-d');
        $validTo     = date('Y-m-d', strtotime($published . ' +30 days'));
        $label       = $row['disease_label'] ?: ($row['disease_name'] ?: 'Cảnh báo dịch hại');
        $diseaseName = $row['disease_name'] ?: $label;

        $externalId = 'official:' . sha1($row['source_url'] . '|' . $label . '|' . $province);
        $alertId    = 'alt_o_' . substr(sha1($externalId), 0, 24);

        $description = trim((string) ($row['summary'] ?? ''));
        if ($description === '') {
            $description = $row['title'];
        }

        $recommendation = 'Theo dõi đồng ruộng thường xuyên, áp dụng phòng trừ tổng hợp (IPM). '
            . 'Đọc khuyến cáo chi tiết trong bài gốc và liên hệ khuyến nông địa phương trước khi xử lý.';

        $pdo->prepare(
            "INSERT INTO crop_disease_alerts
               (id, crop_id, disease_name, disease_label, severity, season_months, province,
                description, recommendation, is_active, source, risk_score,
                valid_from, valid_to, external_id, source_url)
             VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, 1, 'official', 0, ?, ?, ?, ?)
             ON CONFLICT (external_id) WHERE external_id <> ''
             DO UPDATE SET severity       = EXCLUDED.severity,
                           description    = EXCLUDED.description,
                           recommendation = EXCLUDED.recommendation,
                           valid_from     = EXCLUDED.valid_from,
                           valid_to       = EXCLUDED.valid_to,
                           source_url     = EXCLUDED.source_url,
                           is_active      = 1,
                           updated_at     = CURRENT_TIMESTAMP"
        )->execute([
            $alertId,
            $cropId,
            $diseaseName,
            $label,
            $row['severity'] ?: 'warning',
            $province,
            mb_substr($description, 0, 2000),
            $recommendation,
            $published,
            $validTo,
            $externalId,
            $row['source_url'],
        ]);

        // Ẩn bản dự báo thời tiết trùng bệnh (cùng tỉnh hoặc toàn quốc) — so
        // khớp theo cùng chuẩn hoá/alias với job weather-risk.
        $wStmt = $pdo->prepare(
            "SELECT id, disease_name, disease_label
               FROM crop_disease_alerts
              WHERE source = 'weather' AND is_active = 1
                AND crop_id = ?
                AND (province = ? OR province = '' OR ? = '')"
        );
        $wStmt->execute([$cropId, $province, $province]);
        $weatherIds = [];
        foreach ($wStmt->fetchAll() as $wa) {
            if (riskDiseaseNamesMatch($label, (string) ($wa['disease_name'] ?? ''))
                || riskDiseaseNamesMatch($label, (string) ($wa['disease_label'] ?? ''))
            ) {
                $weatherIds[] = (string) $wa['id'];
            }
        }
        if ($weatherIds) {
            $placeholders = implode(',', array_fill(0, count($weatherIds), '?'));
            $pdo->prepare(
                "UPDATE crop_disease_alerts
                    SET is_active = 0, updated_at = CURRENT_TIMESTAMP
                  WHERE id IN ($placeholders) AND source = 'weather'"
            )->execute($weatherIds);
        }

        $pdo->prepare(
            "UPDATE official_ingest
                SET status = 'approved', alert_id = ?, reviewed_at = CURRENT_TIMESTAMP
              WHERE id = ?"
        )->execute([$alertId, $row['id']]);

        return $alertId;
    });
}
