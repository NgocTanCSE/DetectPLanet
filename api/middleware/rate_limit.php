<?php
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — IP-based rate limit middleware.
 * Extracted from api/index.php.
 */

/**
 * Resolve the real client IP.
 *
 * Proxy headers (X-Real-IP / X-Forwarded-For) are trusted only when the
 * immediate peer (REMOTE_ADDR) is a loopback/private address (the nginx
 * container in docker-compose) or matches TRUSTED_PROXIES (comma separated
 * CIDR list). Direct public clients hitting the API port cannot spoof these.
 */
function clientIp() {
    $remote = trim((string) ($_SERVER['REMOTE_ADDR'] ?? ''));
    if ($remote === '') return 'unknown';

    $trusted = trim((string) (getenv('TRUSTED_PROXIES') ?: ''));
    if ($trusted !== '') {
        $isTrusted = false;
        foreach (explode(',', $trusted) as $entry) {
            $entry = trim($entry);
            if ($entry === '') continue;
            if (clientIpMatchesProxy($remote, $entry)) {
                $isTrusted = true;
                break;
            }
        }
    } else {
        // Default: trust headers only from private/loopback peers.
        $isTrusted = filter_var($remote, FILTER_VALIDATE_IP) !== false
            && filter_var($remote, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false;
    }

    if ($isTrusted) {
        $real = trim((string) ($_SERVER['HTTP_X_REAL_IP'] ?? ''));
        if ($real === '') {
            $xfwd = (string) ($_SERVER['HTTP_X_FORWARDED_FOR'] ?? '');
            if ($xfwd !== '') {
                $parts = explode(',', $xfwd);
                $real = trim($parts[0]);
            }
        }
        if ($real !== '' && filter_var($real, FILTER_VALIDATE_IP) !== false) {
            return $real;
        }
    }
    return $remote;
}

/** Match an IP against an exact IP or IPv4 CIDR (e.g. 172.16.0.0/12). */
function clientIpMatchesProxy($ip, $entry) {
    if (strpos($entry, '/') === false) {
        return $ip === $entry;
    }
    [$subnet, $bits] = explode('/', $entry, 2);
    if (!is_numeric($bits)) return false;
    $bits = (int) $bits;
    $ipLong = ip2long($ip);
    $subLong = ip2long($subnet);
    if ($ipLong === false || $subLong === false || $bits < 0 || $bits > 32) return false;
    $mask = $bits === 0 ? 0 : (0xFFFFFFFF << (32 - $bits)) & 0xFFFFFFFF;
    return ($ipLong & $mask) === ($subLong & $mask);
}

/**
 * Atomic file-backed IP rate limit (flock). Returns false when limit exceeded.
 */
function rateLimit($key, $limit = 10, $window = 60) {
    $dir = sys_get_temp_dir() . '/agriscan_ratelimit';
    if (!is_dir($dir)) {
        @mkdir($dir, 0775, true);
    }
    $file = $dir . '/' . hash('sha256', (string) $key) . '.txt';
    $now = time();

    $fp = @fopen($file, 'c+');
    if (!$fp) {
        // Storage unavailable: fail open so the service stays usable.
        return true;
    }
    if (!flock($fp, LOCK_EX)) {
        fclose($fp);
        return true;
    }

    $content = stream_get_contents($fp);
    $entries = [];
    if ($content !== false && $content !== '') {
        foreach (explode("\n", $content) as $line) {
            $t = (int) $line;
            if ($t > 0 && $t > $now - $window) {
                $entries[] = $t;
            }
        }
    }

    $allowed = count($entries) < $limit;
    if ($allowed) {
        $entries[] = $now;
    }

    ftruncate($fp, 0);
    rewind($fp);
    fwrite($fp, implode("\n", $entries) . "\n");
    fflush($fp);
    flock($fp, LOCK_UN);
    fclose($fp);
    return $allowed;
}
