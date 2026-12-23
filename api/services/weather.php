<?php
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Open-Meteo adapter (GĐ2).
 *
 * Open-Meteo: miễn phí cho mục đích phi thương mại, không cần API key.
 *   https://open-meteo.com/en/docs
 *
 * Chỉ lấy dữ liệu cần cho bảng luật rủi ro:
 *   - nhiệt độ max/min/mean theo ngày
 *   - độ ẩm trung bình ngày
 *   - tổng mưa ngày
 *   - số giờ độ ẩm >= 90% (tính từ dữ liệu hourly, xấp xỉ thời gian lá ướt)
 *
 * Payload được validate chặt: thiếu field hoặc giá trị ngoài miền hợp lệ thì
 * trả null và log lý do, KHÔNG mặc định 0 (vì 0 che mất lỗi và làm sai điểm rủi ro).
 */

const WEATHER_HTTP_MAX_BYTES = 2097152; // 2MB — payload 7 ngày chỉ vài chục KB

/**
 * GET JSON với timeout + 1 lần thử lại. Trả null khi lỗi (không throw).
 * Dùng cURL nếu có, fallback stream wrapper nếu PHP thiếu ext-curl.
 */
function weatherHttpGet($url, $timeout = 20) {
    for ($attempt = 1; $attempt <= 2; $attempt++) {
        $body = false;
        $code = 0;
        $err  = '';

        if (function_exists('curl_init')) {
            $buf = '';
            $ch = curl_init($url);
            curl_setopt_array($ch, [
                CURLOPT_RETURNTRANSFER => false,
                CURLOPT_TIMEOUT        => $timeout,
                CURLOPT_CONNECTTIMEOUT => 8,
                CURLOPT_FOLLOWLOCATION => true,
                CURLOPT_MAXREDIRS      => 3,
                CURLOPT_USERAGENT      => 'DetectPlanet/1.0',
                CURLOPT_WRITEFUNCTION  => function ($ch, $chunk) use (&$buf) {
                    if (strlen($buf) + strlen($chunk) > WEATHER_HTTP_MAX_BYTES) {
                        return 0;
                    }
                    $buf .= $chunk;
                    return strlen($chunk);
                },
            ]);
            $ok   = curl_exec($ch);
            $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
            $err  = curl_error($ch);
            curl_close($ch);
            $body = ($ok !== false) ? $buf : false;
        } else {
            $ctx = stream_context_create(['http' => [
                'method'          => 'GET',
                'timeout'         => $timeout,
                'ignore_errors'   => true,
                'follow_location' => 1,
                'max_redirects'   => 3,
                'user_agent'      => 'DetectPlanet/1.0',
            ]]);
            $body = @file_get_contents($url, false, $ctx, 0, WEATHER_HTTP_MAX_BYTES + 1);
            if (is_string($body) && strlen($body) > WEATHER_HTTP_MAX_BYTES) {
                $body = false;
                $err = 'response too large';
            }
            $headers = $http_response_header ?? [];
            foreach ($headers as $h) {
                if (preg_match('#^HTTP/\S+\s+(\d{3})#', $h, $m)) $code = (int) $m[1];
            }
            if ($body === false && $err === '') $err = 'stream request failed';
        }

        if ($body !== false && $code >= 200 && $code < 300) {
            return $body;
        }
        error_log("weather: attempt $attempt failed (http=$code, err=$err)");
        if ($attempt === 1) usleep(800000);
    }
    return null;
}

/**
 * Lấy dự báo 7 ngày và chuẩn hoá.
 *
 * @return array|null ['days' => [['date','tmax','tmin','tmean','rh','rain','humid_hours'], ...]]
 */
function weatherFetchForecast($lat, $lon, $days = 7) {
    // Cho phép test offline bằng fixture JSON.
    $fixture = getenv('WEATHER_FIXTURE') ?: '';
    if ($fixture !== '' && is_file($fixture)) {
        $rawText = file_get_contents($fixture);
        if ($rawText === false) {
            error_log('weather: cannot read fixture ' . $fixture);
            return null;
        }
        $raw = json_decode($rawText, true);
        return is_array($raw) ? weatherNormalize($raw) : null;
    }

    $base = getenv('OPEN_METEO_BASE') ?: 'https://api.open-meteo.com/v1/forecast';
    $query = http_build_query([
        'latitude'      => $lat,
        'longitude'     => $lon,
        'daily'         => 'temperature_2m_max,temperature_2m_min,temperature_2m_mean,'
                         . 'relative_humidity_2m_mean,precipitation_sum',
        'hourly'        => 'relative_humidity_2m,precipitation',
        'timezone'      => 'Asia/Ho_Chi_Minh',
        'forecast_days' => $days,
    ]);

    $body = weatherHttpGet($base . '?' . $query);
    if ($body === null) return null;

    $raw = json_decode($body, true);
    if (!is_array($raw)) {
        error_log('weather: invalid JSON from Open-Meteo (' . json_last_error_msg() . ')');
        return null;
    }
    return weatherNormalize($raw);
}

/**
 * Trích một số hữu hạn trong miền [min,max]; trả null nếu thiếu/sai/ngoài miền.
 */
function weatherNumber($value, $min, $max) {
    if (!is_int($value) && !is_float($value) && !(is_string($value) && is_numeric($value))) {
        return null;
    }
    $n = (float) $value;
    if (!is_finite($n) || $n < $min || $n > $max) return null;
    return $n;
}

/**
 * Chuẩn hoá payload Open-Meteo về cấu trúc nội bộ.
 * Trả null (kèm error_log) nếu payload thiếu field bắt buộc hoặc giá trị vô lý.
 */
function weatherNormalize($raw) {
    if (!is_array($raw)) return null;
    $daily = $raw['daily'] ?? null;
    if (!is_array($daily)) {
        error_log('weather: payload missing daily');
        return null;
    }

    foreach ([
        'time',
        'temperature_2m_max',
        'temperature_2m_min',
        'relative_humidity_2m_mean',
        'precipitation_sum',
    ] as $key) {
        if (!isset($daily[$key]) || !is_array($daily[$key])) {
            error_log("weather: payload missing daily.$key");
            return null;
        }
    }

    $times = $daily['time'];
    $count = count($times);
    if ($count === 0) {
        error_log('weather: payload has empty daily.time');
        return null;
    }
    foreach (['temperature_2m_max', 'temperature_2m_min', 'relative_humidity_2m_mean', 'precipitation_sum'] as $key) {
        if (count($daily[$key]) < $count) {
            error_log("weather: daily.$key shorter than daily.time");
            return null;
        }
    }

    // Số giờ ẩm >= 90% mỗi ngày (xấp xỉ thời gian lá ướt).
    $humidByDate = [];
    $hourly = $raw['hourly'] ?? null;
    if (!is_array($hourly)
        || !isset($hourly['time']) || !is_array($hourly['time'])
        || !isset($hourly['relative_humidity_2m']) || !is_array($hourly['relative_humidity_2m'])
    ) {
        error_log('weather: payload missing hourly.time/relative_humidity_2m');
        return null;
    }
    if (count($hourly['time']) !== count($hourly['relative_humidity_2m'])) {
        error_log('weather: hourly.time and hourly.relative_humidity_2m length mismatch');
        return null;
    }
    foreach ($hourly['time'] as $i => $ts) {
        $rh = $hourly['relative_humidity_2m'][$i] ?? null;
        if ($rh === null) continue; // Open-Meteo có thể trả null cho giờ thiếu dữ liệu
        $rhNum = weatherNumber($rh, 0, 100);
        if ($rhNum === null) {
            error_log('weather: invalid hourly relative_humidity_2m at index ' . $i);
            return null;
        }
        if ($rhNum >= 90) {
            $date = substr((string) $ts, 0, 10);
            $humidByDate[$date] = ($humidByDate[$date] ?? 0) + 1;
        }
    }

    $out = [];
    foreach ($times as $i => $date) {
        $date = (string) $date;
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
            error_log('weather: invalid daily date at index ' . $i);
            return null;
        }

        $tmin = weatherNumber($daily['temperature_2m_min'][$i] ?? null, -50, 60);
        $tmax = weatherNumber($daily['temperature_2m_max'][$i] ?? null, -50, 60);
        $rh   = weatherNumber($daily['relative_humidity_2m_mean'][$i] ?? null, 0, 100);
        $rain = weatherNumber($daily['precipitation_sum'][$i] ?? null, 0, 2000);
        if ($tmin === null || $tmax === null || $rh === null || $rain === null) {
            error_log('weather: missing/invalid daily values at ' . $date);
            return null;
        }
        if ($tmin > $tmax) {
            error_log('weather: tmin > tmax at ' . $date);
            return null;
        }

        $meanRaw = $daily['temperature_2m_mean'][$i] ?? null;
        if ($meanRaw !== null) {
            $tmean = weatherNumber($meanRaw, -50, 60);
            if ($tmean === null) {
                error_log('weather: invalid daily temperature_2m_mean at ' . $date);
                return null;
            }
        } else {
            $tmean = ($tmin + $tmax) / 2;
        }

        $humidHours = (int) ($humidByDate[$date] ?? 0);
        if ($humidHours < 0 || $humidHours > 24) {
            error_log('weather: invalid humid_hours at ' . $date);
            return null;
        }

        $out[] = [
            'date'        => $date,
            'tmax'        => round($tmax, 1),
            'tmin'        => round($tmin, 1),
            'tmean'       => round($tmean, 1),
            'rh'          => round($rh, 0),
            'rain'        => round($rain, 1),
            'humid_hours' => $humidHours,
        ];
    }

    if (empty($out)) return null;

    return [
        'days'       => $out,
        'fetched_at' => gmdate('c'),
    ];
}

/**
 * Lưu bản dự báo gần nhất để debug/đối chiếu (job tự dọn bản cũ > 30 ngày).
 */
function weatherSaveSnapshot($pdo, $province, $forecast) {
    if (!is_array($forecast)) return;
    $json = json_encode($forecast, JSON_UNESCAPED_UNICODE);
    if ($json === false) return;
    $pdo->prepare("INSERT INTO weather_snapshots (province, forecast) VALUES (?, ?::jsonb)")
        ->execute([$province, $json]);
}
