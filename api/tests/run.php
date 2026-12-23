<?php
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — PHP test runner (không cần framework).
 *
 *   docker exec agriscan-api php /var/www/html/tests/run.php
 *
 * Offline: mọi test dùng fixture trong tests/fixtures, không gọi mạng.
 */

require_once __DIR__ . '/../services/provinces.php';
require_once __DIR__ . '/../services/weather.php';
require_once __DIR__ . '/../services/disease_risk.php';
require_once __DIR__ . '/../services/keywords.php';
require_once __DIR__ . '/../services/official_feed.php';
require_once __DIR__ . '/../services/ai.php';
require_once __DIR__ . '/../services/jobs.php';
require_once __DIR__ . '/../jobs/aggregate_reports.php';

$pass = 0;
$fail = 0;
$skipped = 0;
$failures = [];

function check($name, $condition, $detail = '') {
    global $pass, $fail, $failures;
    if ($condition) {
        $pass++;
        echo "  ✓ $name\n";
    } else {
        $fail++;
        $failures[] = $name . ($detail !== '' ? " — $detail" : '');
        echo "  ✗ $name" . ($detail !== '' ? " — $detail" : '') . "\n";
    }
}

function fixture($name) {
    $path = __DIR__ . '/fixtures/' . $name;
    putenv('WEATHER_FIXTURE=' . $path);
    return weatherFetchForecast(21.0, 105.85, 7);
}

echo "── provinces ──\n";
$provinces = vnProvinces();
$coords = vnProvinceCoords();
check('có 34 tỉnh', count($provinces) === 34, 'count=' . count($provinces));
check('có toạ độ cho cả 34 tỉnh', count($coords) === 34, 'count=' . count($coords));
$missing = array_diff($provinces, array_keys($coords));
check('không thiếu toạ độ', empty($missing), implode(', ', $missing));
$extra = array_diff(array_keys($coords), $provinces);
check('không thừa tỉnh lạ', empty($extra), implode(', ', $extra));
check('toạ độ nằm trong lãnh thổ VN', (function () use ($coords) {
    foreach ($coords as [$lat, $lon]) {
        if ($lat < 8 || $lat > 24 || $lon < 102 || $lon > 110) return false;
    }
    return true;
})());

echo "── weather adapter ──\n";
$wet = fixture('open_meteo_wet.json');
check('parse được fixture ẩm', is_array($wet) && count($wet['days']) === 7, 'days=' . (is_array($wet) ? count($wet['days']) : 0));
check('có số giờ ẩm >= 10', ($wet['days'][0]['humid_hours'] ?? 0) >= 10, 'humid_hours=' . ($wet['days'][0]['humid_hours'] ?? 0));
check('có tổng mưa > 0', ($wet['days'][0]['rain'] ?? 0) > 0);

$dry = fixture('open_meteo_dry.json');
check('parse được fixture khô', is_array($dry) && count($dry['days']) === 7);

$blight = fixture('open_meteo_blight.json');
check('fixture mốc sương mát ẩm', ($blight['days'][0]['tmean'] ?? 99) <= 22 && ($blight['days'][0]['rh'] ?? 0) >= 90);

echo "── risk rules ──\n";
$rules = riskRules();
check('có 6 luật', count($rules) === 6, 'count=' . count($rules));
check('mọi luật có test + recommendation', (function () use ($rules) {
    foreach ($rules as $r) {
        if (!isset($r['test']) || !is_callable($r['test'])) return false;
        if (empty($r['recommendation'])) return false;
        if (empty($r['crop'])) return false;
    }
    return true;
})());

$blast = $rules['rice_blast'];
$wetScore = riskScore($wet, $blast);
$dryScore = riskScore($dry, $blast);
check('đạo ôn: thời tiết ẩm → nguy cơ cao', $wetScore >= 60, "score=$wetScore");
check('đạo ôn: thời tiết khô → không cảnh báo', $dryScore === 0, "score=$dryScore");
check('đạo ôn: điểm không vượt 100', $wetScore <= 100);

$sheath = $rules['rice_sheath_blight'];
check('khô vằn: fixture 25°C không kích hoạt (cần 28-32°C)', riskScore($wet, $sheath) === 0);

$lateBlight = $rules['tomato_late_blight'];
check('mốc sương: 2 ngày mát ẩm liên tiếp → nguy cơ cao', riskScore($blight, $lateBlight) >= 60, 'score=' . riskScore($blight, $lateBlight));
check('mốc sương: thời tiết nóng ẩm không kích hoạt', riskScore($wet, $lateBlight) === 0);

$singleDay = ['days' => [$blight['days'][0]]];
check('mốc sương: 1 ngày chưa đủ ngưỡng liên tiếp', riskScore($singleDay, $lateBlight) === 0);

check('severity 60 → danger', riskSeverity(60) === 'danger');
check('severity 40 → warning', riskSeverity(40) === 'warning');
check('severity 39 → không cảnh báo', riskSeverity(39) === '');

echo "── weather validation & risk threshold ──\n";
$wetRaw = json_decode((string) file_get_contents(__DIR__ . '/fixtures/open_meteo_wet.json'), true);
check('payload hợp lệ → normalize được', is_array(weatherNormalize($wetRaw)));

$missingDaily = $wetRaw;
unset($missingDaily['daily']['relative_humidity_2m_mean']);
check('thiếu daily.rh → null (không mặc định 0)', weatherNormalize($missingDaily) === null);

$nullTemp = $wetRaw;
$nullTemp['daily']['temperature_2m_min'][0] = null;
check('thiếu giá trị nhiệt độ ngày → null', weatherNormalize($nullTemp) === null);

$badRh = $wetRaw;
$badRh['daily']['relative_humidity_2m_mean'][0] = 150;
check('RH ngoài 0-100 → null', weatherNormalize($badRh) === null);

$badHourly = $wetRaw;
$badHourly['hourly']['relative_humidity_2m'][0] = -5;
check('hourly RH âm → null', weatherNormalize($badHourly) === null);

$missingHourly = $wetRaw;
unset($missingHourly['hourly']);
check('thiếu hourly → null', weatherNormalize($missingHourly) === null);

check('threshold 20 bị kẹp lên 40', riskThreshold(20) === 40);
check('threshold 40 giữ nguyên', riskThreshold(40) === 40);
check('threshold 150 bị kẹp về 100', riskThreshold(150) === 100);
check('threshold rác → mặc định 40', riskThreshold('abc') === 40);

echo "── so khớp tên bệnh giữa weather/official ──\n";
check('Bệnh đạo ôn khớp Rice blast', riskDiseaseNamesMatch('Bệnh đạo ôn', 'Rice blast') === true);
check('Bệnh đạo ôn không khớp Bệnh khô vằn', riskDiseaseNamesMatch('Bệnh đạo ôn', 'Bệnh khô vằn') === false);
check('alias Early Blight khớp nhãn đốm lá sớm',
    riskDiseaseNamesMatch('Bệnh đốm lá sớm', 'Bệnh vàng lá (Early Blight)') === true);

echo "── mô tả & chuẩn hoá tên ──\n";
$desc = riskDescribe($wet, $blast);
check('mô tả có số liệu (°C, %, mm)', strpos($desc, '°C') !== false && strpos($desc, '%') !== false && strpos($desc, 'mm') !== false);
check('mô tả ghi rõ là nguy cơ', mb_strpos($desc, 'nguy cơ') !== false);

check('chuẩn hoá: "Bệnh Vàng Lá (Early Blight)" chứa "early blight"',
    strpos(riskNormalizeName('Bệnh Vàng Lá (Early Blight)'), 'early blight') !== false);
check('chuẩn hoá: "Bệnh Đạo Ôn" chứa "dao on"',
    strpos(riskNormalizeName('Bệnh Đạo Ôn'), 'dao on') !== false);
check('chuẩn hoá: tên khác không khớp nhầm',
    strpos(riskNormalizeName('Bệnh Thối Trái'), 'dao on') === false);

echo "── tỉnh: map tên cũ → mới ──\n";
check('Bình Dương → TP. Hồ Chí Minh', matchProvinces('Bình Dương') === ['TP. Hồ Chí Minh']);
check('Hà Nam → Ninh Bình', matchProvinces('Hà Nam') === ['Ninh Bình']);
check('Thừa Thiên Huế → Huế', matchProvinces('Thừa Thiên Huế') === ['Huế']);
check('Bà Rịa - Vũng Tàu → TP. Hồ Chí Minh', matchProvinces('Bà Rịa - Vũng Tàu') === ['TP. Hồ Chí Minh']);
check('Kiên Giang → An Giang', matchProvinces('Kiên Giang') === ['An Giang']);
$multi = matchProvinces('Dịch xuất hiện ở Sơn La và Nghệ An');
sort($multi);
check('nhận nhiều tỉnh', $multi === ['Nghệ An', 'Sơn La'], implode(',', $multi));
check('không nhầm Hà Nội thành tỉnh khác', matchProvinces('Hà Nội') === ['Hà Nội']);
check('text không có tỉnh → rỗng', matchProvinces('giá phân bón tăng') === []);

echo "── keywords ──\n";
$pests = extractPests('Bệnh đạo ôn gây hại trên lúa');
check('nhận bệnh đạo ôn', count($pests) === 1 && $pests[0]['label'] === 'Bệnh đạo ôn');
check('cây suy ra là lúa', ($pests[0]['crop'] ?? '') === 'rice');
check('mức độ: công bố dịch → danger', severityFromText('UBND tỉnh công bố dịch trên diện rộng') === 'danger');
check('mức độ: hết dịch → rỗng', severityFromText('công bố hết dịch rệp sáp') === '');
check('phát hiện tin hết dịch', isResolvedOutbreak('công bố hết dịch chổi rồng') === true);
check('lọc tin hành chính', isPestHeadline('Danh sách tổ chức xuất khẩu quả kiwi') === false);
check('giữ tin dịch hại', isPestHeadline('Công bố dịch rệp sáp bột hồng trên cây sắn') === true);

echo "── parser tin chính thức (fixture) ──\n";
$listingHtml = (string) file_get_contents(__DIR__ . '/fixtures/ppd/listing-cong-bo-dich.html');
$listing = officialParseListing($listingHtml, 'https://ppd.gov.vn/cong-bo-dich.html', ['/cong-bo-dich/']);
check('parse được danh mục', count($listing) > 0, 'items=' . count($listing));
$allDetail = true;
foreach ($listing as $item) {
    if (strpos($item['url'], '/cong-bo-dich/') === false
        || substr($item['url'], -5) !== '.html'
        || mb_strlen($item['title']) < 20) $allDetail = false;
}
check('chỉ lấy bài chi tiết, đúng tiền tố', $allDetail);

$articleHtml = (string) file_get_contents(__DIR__ . '/fixtures/ppd/article-tay-ninh.html');
$article = officialParseArticle($articleHtml, 'https://ppd.gov.vn/tin-moi-nhat/tinh-tay-ninh-cong-bo-het-dich-rep-sap-bot-hong-tren-cay-san.html');
check('bóc tiêu đề', mb_strpos($article['title'], 'Tây Ninh') !== false, $article['title']);
check('bóc ngày đăng', $article['published_at'] === '2021-08-10', (string) $article['published_at']);
check('bóc nội dung', mb_strlen($article['body']) > 200, 'len=' . mb_strlen($article['body']));

$extract = officialExtract($article);
check('nhận tỉnh Tây Ninh', $extract['provinces'] === ['Tây Ninh'], implode(',', $extract['provinces']));
check('nhận rệp sáp bột hồng', count($extract['pests']) >= 1);
check('đánh dấu tin đã hết dịch', $extract['resolved'] === true);
check('tin hết dịch không có mức độ', $extract['severity'] === '');
check('tóm tắt <= 500 ký tự', mb_strlen($extract['summary']) <= 500);

$article2 = officialParseArticle(
    (string) file_get_contents(__DIR__ . '/fixtures/ppd/article-son-la.html'),
    'https://ppd.gov.vn/cong-bo-dich/cong-bo-het-dich-choi-rong-hai-san-tren-dia-ban-tinh-son-la.html'
);
$extract2 = officialExtract($article2);
check('bài Sơn La: nhận tỉnh', $extract2['provinces'] === ['Sơn La'], implode(',', $extract2['provinces']));
check('bài Sơn La: nhận bệnh chổi rồng', ($extract2['pests'][0]['label'] ?? '') === 'Bệnh chổi rồng');

echo "── admin report helpers ──\n";
require_once __DIR__ . '/../services/admin_report.php';

$json1 = adminExtractJson("```json\n{\"summary\":\"ok\",\"highlights\":[],\"actions\":[]}\n```");
check('bóc JSON trong fence', is_array($json1) && ($json1['summary'] ?? '') === 'ok');
$json2 = adminExtractJson('Đây là báo cáo: {"summary":"có dữ liệu","highlights":[{"title":"a"}],"actions":[]} Hết.');
check('bóc JSON giữa văn bản', is_array($json2) && ($json2['summary'] ?? '') === 'có dữ liệu');
check('JSON hỏng trả null', adminExtractJson('không có json') === null);

echo "── AI helpers ──\n";
$llm1 = parseLLMJson("```json\n{\"disease\":\"Rice blast\",\"confidence\":0.5}\n```");
check('parse JSON trong fence', is_array($llm1) && ($llm1['disease'] ?? '') === 'Rice blast');
$llm2 = parseLLMJson('{"disease":"Blast","x":1} {"disease":"Other"}');
check('lấy object JSON đầu tiên khi có 2 object', is_array($llm2) && ($llm2['disease'] ?? '') === 'Blast');
$llm3 = parseLLMJson('Đây là kết quả: {"disease":"Brown spot","severity":"warning"} Hết.');
check('bóc JSON giữa văn bản', is_array($llm3) && ($llm3['disease'] ?? '') === 'Brown spot');
check('JSON bị cắt dở → null', parseLLMJson('{"disease":"Blast"') === null);
check('không có disease → null', parseLLMJson('{"foo":"bar"}') === null);

check('confidence 0 → 0', normalizeConfidence(0) === 0.0);
check('confidence 0.5 (phân số) → 50', normalizeConfidence(0.5) === 50.0);
check('confidence 1 → 1% (không nhân 100)', normalizeConfidence(1) === 1.0);
check('confidence 50 → 50', normalizeConfidence(50) === 50.0);
check('confidence 150 → clamp 100', normalizeConfidence(150) === 100.0);
check('confidence âm → 0', normalizeConfidence(-10) === 0.0);
check('confidence chuỗi "0.25" → 25', normalizeConfidence('0.25') === 25.0);

$longStr = str_repeat('x', 5000);
$pred = normalizePrediction([
    'crop' => str_repeat('c', 200),
    'crop_label' => str_repeat('l', 300),
    'disease' => 'Rice blast',
    'disease_label' => str_repeat('b', 300),
    'pathogen' => str_repeat('p', 300),
    'severity' => 'weird',
    'confidence' => 30,
    'recommendation' => $longStr,
    'regions' => [
        ['top' => '32', 'left' => '38%', 'confidence' => 80, 'severity' => 'danger'],
        ['top' => 'abc', 'left' => 150, 'confidence' => 0.5, 'severity' => 'bad'],
        'not-an-array',
    ],
    'topk' => [
        ['label' => str_repeat('k', 200), 'display_label' => str_repeat('d', 300), 'score' => 0.5],
    ],
]);
check('crop bị cắt <= 80', mb_strlen($pred['crop']) <= 80);
check('crop_label bị cắt <= 120', mb_strlen($pred['crop_label']) <= 120);
check('disease_label bị cắt <= 120', mb_strlen($pred['disease_label']) <= 120);
check('pathogen bị cắt <= 160', mb_strlen($pred['pathogen']) <= 160);
check('recommendation bị cắt <= 2000', mb_strlen($pred['recommendation']) <= 2000);
check('topk label/display bị cắt', mb_strlen($pred['topk'][0]['label']) <= 120 && mb_strlen($pred['topk'][0]['display_label']) <= 160);
check('severity lạ + confidence 30 → danger', $pred['severity'] === 'danger');
check('regions lọc phần tử không phải array', count($pred['detections']) === 2);
check('top số → có %', $pred['detections'][0]['top'] === '32%');
check('left "38%" giữ hợp lệ', $pred['detections'][0]['left'] === '38%');
check('top rác → mặc định 50%', $pred['detections'][1]['top'] === '50%');
check('left 150 → clamp 100%', $pred['detections'][1]['left'] === '100%');
check('confidence vùng 0.5 → 50%', $pred['detections'][1]['confidence'] === '50.0%');
check('score topk 0.5 → 50', $pred['topk'][0]['score'] === 50.0);

$wp = aiWorkerPredictPayload('data:image/jpeg;base64,AQID', 'Prompt ABC');
check('worker payload /predict đúng contract',
    $wp === [
        'image' => 'data:image/jpeg;base64,AQID',
        'prompt' => 'Prompt ABC',
        'max_tokens' => 2048,
        'temperature' => 0.3,
    ]);
$wc = aiWorkerChatPayload([['role' => 'user', 'content' => 'hi']]);
check('worker payload /chat đúng contract',
    $wc === [
        'messages' => [['role' => 'user', 'content' => 'hi']],
        'max_tokens' => 1024,
        'temperature' => 0.7,
        'top_p' => 0.9,
    ]);

echo "── admin period clamp ──\n";
check('period hợp lệ giữ nguyên',
    adminNormalizePeriod('2026-01-01', '2026-01-07') === ['2026-01-01', '2026-01-07']);
$rev = adminNormalizePeriod('2026-01-07', '2026-01-01');
check('period đảo ngược được sắp lại', $rev === ['2026-01-01', '2026-01-07']);
$bad = adminNormalizePeriod('not-a-date', '2026-01-01');
check('period sai định dạng → fallback 7 ngày', count($bad) === 2 && $bad[0] <= $bad[1]);
$future = adminNormalizePeriod('2026-01-01', date('Y-m-d', strtotime('+30 days')));
check('period tương lai bị kẹp về hôm nay', $future[1] <= date('Y-m-d', strtotime('+1 day')));
$wide = adminNormalizePeriod('2020-01-01', '2026-01-01');
$wideDays = (int) floor((strtotime($wide[1]) - strtotime($wide[0])) / 86400) + 1;
check('period tối đa 366 ngày', $wideDays <= 366 && $wideDays > 0);

echo "── job registry ──\n";
$reg = jobRegistry();
check('job registry có timeout cho mọi job', (function () use ($reg) {
    foreach ($reg as $meta) {
        if (!isset($meta['timeout']) || (int) $meta['timeout'] <= 0) return false;
    }
    return true;
})());
check('jobRegistry có 4 job', count($reg) === 4);

echo "── job status fallback & due decision ──\n";
$c1 = jobCompatStatus('running');
$c2 = jobCompatStatus('degraded');
check('running fallback → error + prefix', $c1 === ['error', '[RUNNING] ']);
check('degraded fallback → error + prefix', $c2 === ['error', '[DEGRADED] ']);
check('ok/error/skipped giữ nguyên khi fallback',
    jobCompatStatus('ok') === ['ok', '']
    && jobCompatStatus('error') === ['error', '']
    && jobCompatStatus('skipped') === ['skipped', '']);
check('running chưa quá timeout → chưa due', jobDueDecision('running', 100, 3600, 600) === false);
check('running quá timeout → due (crash recovery)', jobDueDecision('running', 601, 3600, 600) === true);
check('error chờ tối đa 30 phút', jobDueDecision('error', 1799, 7 * 86400, 600) === false
    && jobDueDecision('error', 1800, 7 * 86400, 600) === true);
check('ok chờ đủ interval', jobDueDecision('ok', 3599, 3600, 600) === false
    && jobDueDecision('ok', 3600, 3600, 600) === true);

echo "── official_feed URL safety & cutoff ──\n";
check('officialAbsoluteUrl: relative path',
    officialAbsoluteUrl('/cong-bo-dich/a.html', 'https://ppd.gov.vn/tin-moi-nhat.html') === 'https://ppd.gov.vn/cong-bo-dich/a.html');
check('officialAbsoluteUrl: protocol-relative giữ scheme',
    officialAbsoluteUrl('//ppd.gov.vn/a.html', 'http://ppd.gov.vn/x.html') === 'http://ppd.gov.vn/a.html');
check('officialAbsoluteUrl: chặn javascript:',
    officialAbsoluteUrl('JavaScript:alert(1)', 'https://ppd.gov.vn/') === ''
    && officialAbsoluteUrl('javascript:alert(1)', 'https://ppd.gov.vn/') === '');
check('officialResolvePublicUrl: chặn loopback/private/IPv6/port lạ/userinfo',
    officialResolvePublicUrl('http://127.0.0.1/') === null
    && officialResolvePublicUrl('http://10.0.0.1/') === null
    && officialResolvePublicUrl('http://169.254.169.254/') === null
    && officialResolvePublicUrl('http://100.64.0.1/') === null
    && officialResolvePublicUrl('http://[::1]/') === null
    && officialResolvePublicUrl('http://8.8.8.8:8080/') === null
    && officialResolvePublicUrl('http://user:pass@8.8.8.8/') === null
    && officialResolvePublicUrl('ftp://8.8.8.8/') === null
    && officialResolvePublicUrl('http://2130706433/') === null
    && officialResolvePublicUrl('http://127.1/') === null
    && officialResolvePublicUrl('http://999.1.1.1/') === null);
$pub = officialResolvePublicUrl('https://8.8.8.8/a/b?x=1');
check('officialResolvePublicUrl: IP công khai được canonical hoá',
    is_array($pub) && $pub['url'] === 'https://8.8.8.8/a/b?x=1' && $pub['ip'] === '8.8.8.8');
check('officialCutoffDate: -2 năm theo giờ VN',
    officialCutoffDate(new DateTimeImmutable('2026-12-23 12:00:00', new DateTimeZone('Asia/Ho_Chi_Minh'))) === '2024-12-23');
check('officialIsStaleArticle: so theo ngày YYYY-MM-DD',
    officialIsStaleArticle('2024-12-22', '2024-12-23') === true
    && officialIsStaleArticle('2024-12-23', '2024-12-23') === false
    && officialIsStaleArticle('2024-12-24', '2024-12-23') === false
    && officialIsStaleArticle('not-a-date', '2024-12-23') === false
    && officialIsStaleArticle(null, '2024-12-23') === false);

echo "── aggregate_reports normalisation ──\n";
$k1 = aggregateClusterKey('Sơn La', 'rice', 'Bệnh Đạo Ôn');
$k2 = aggregateClusterKey('Sơn La', 'rice', '  bệnh đạo ôn  ');
$k3 = aggregateClusterKey('Sơn La', 'rice', 'Bệnh khô vằn');
$k4 = aggregateClusterKey('Hà Nội', 'rice', 'Bệnh Đạo Ôn');
check('gom cụm: bỏ dấu/case/khoảng trắng cho cùng key', $k1 === $k2, "$k1 vs $k2");
check('gom cụm: bệnh khác → key khác', $k1 !== $k3);
check('gom cụm: tỉnh khác → key khác', $k1 !== $k4);
check('gom cụm: crop rỗng coi là other',
    aggregateClusterKey('Sơn La', '', 'Bệnh đạo ôn') === aggregateClusterKey('Sơn La', 'other', 'Bệnh đạo ôn'));

echo "── jobs SQLite fallback (không cần DB server) ──\n";
if (in_array('sqlite', PDO::getAvailableDrivers(), true)) {
    $sq = new PDO('sqlite::memory:');
    $sq->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $sq->exec(
        "CREATE TABLE job_runs (
           name TEXT PRIMARY KEY,
           last_run_at TIMESTAMP NULL,
           last_status TEXT NOT NULL DEFAULT '',
           last_message TEXT NOT NULL DEFAULT '',
           last_duration_ms INTEGER NOT NULL DEFAULT 0
         )"
    );
    jobRecord($sq, 'weather-risk', 'running', 'Đang chạy…', 0);
    $srow = jobLastRun($sq, 'weather-risk');
    check('sqlite: jobRecord upsert + trạng thái running', ($srow['last_status'] ?? '') === 'running');
    check('sqlite: jobIsDue running chưa quá timeout → false', jobIsDue($sq, 'weather-risk', 3600) === false);
    $sq->exec("UPDATE job_runs SET last_status='ok', last_run_at=datetime('now','-2 hours') WHERE name='weather-risk'");
    check('sqlite: jobIsDue ok quá interval → true', jobIsDue($sq, 'weather-risk', 3600) === true);
    $sq->exec("UPDATE job_runs SET last_status='running', last_run_at=datetime('now','-2 hours') WHERE name='weather-risk'");
    check('sqlite: jobIsDue running quá timeout → true (crash recovery)', jobIsDue($sq, 'weather-risk', 3600) === true);
    $sr = jobRunSafely($sq, 'weather-risk', function ($pdo) {
        return ['status' => 'ok', 'message' => 'sqlite smoke'];
    }, ['timeout' => 60]);
    check('sqlite: jobRunSafely chạy xong + ghi ok', ($sr['status'] ?? '') === 'ok'
        && (jobLastRun($sq, 'weather-risk')['last_status'] ?? '') === 'ok');

    $thrown = jobRunSafely($sq, 'weather-risk', function ($pdo) {
        throw new RuntimeException('boom test');
    }, ['timeout' => 60]);
    $erow = jobLastRun($sq, 'weather-risk');
    check('sqlite: jobRunSafely bắt exception → error + message',
        ($thrown['status'] ?? '') === 'error'
        && ($thrown['message'] ?? '') === 'boom test'
        && ($erow['last_status'] ?? '') === 'error'
        && ($erow['last_message'] ?? '') === 'boom test');
    $sr2 = jobRunSafely($sq, 'weather-risk', function ($pdo) {
        return ['status' => 'ok', 'message' => 'after exception'];
    }, ['timeout' => 60]);
    check('sqlite: lock được nhả sau exception', ($sr2['status'] ?? '') === 'ok');

    $sq->exec("CREATE TABLE tx_test (id INTEGER PRIMARY KEY, val TEXT)");
    $caught = false;
    try {
        jobWithTransaction($sq, function ($pdo) {
            $pdo->exec("INSERT INTO tx_test (id, val) VALUES (1, 'x')");
            throw new RuntimeException('rollback test');
        });
    } catch (Throwable $e) {
        $caught = true;
    }
    check('sqlite: jobWithTransaction rollback khi exception',
        $caught && (int) $sq->query('SELECT COUNT(*) FROM tx_test')->fetchColumn() === 0);

    $sq->beginTransaction();
    $sq->exec("INSERT INTO tx_test (id, val) VALUES (2, 'outer')");
    try {
        jobWithTransaction($sq, function ($pdo) {
            $pdo->exec("INSERT INTO tx_test (id, val) VALUES (3, 'inner')");
            throw new RuntimeException('nested rollback');
        });
    } catch (Throwable $e) {
        // bỏ qua — chỉ inner bị rollback
    }
    $outerStillActive = $sq->inTransaction();
    $sq->commit();
    $rows = $sq->query('SELECT id FROM tx_test ORDER BY id')->fetchAll(PDO::FETCH_COLUMN);
    check('sqlite: jobWithTransaction nested savepoint chỉ rollback inner',
        $outerStillActive && array_map('intval', $rows) === [2]);
} else {
    echo "  - bỏ qua SQLite fallback test (thiếu pdo_sqlite)\n";
}

// Test DB (bắt buộc rõ ràng — không báo OK im lặng nếu thiếu DB).
require_once __DIR__ . '/../config.php';
require_once __DIR__ . '/../services/schema.php';
if ($pdo) {
    ensureDbSchema($pdo);

    $from = date('Y-m-d', strtotime('-6 days'));
    $to = date('Y-m-d');
    $metrics = adminMetrics($pdo, $from, $to);
    check('metrics có đủ nhóm', isset($metrics['users'], $metrics['scans'], $metrics['alerts'],
        $metrics['community'], $metrics['official'], $metrics['notifications']));
    check('by_day đủ 7 ngày', count($metrics['scans']['by_day']) === 7,
        'count=' . count($metrics['scans']['by_day']));
    check('period đúng khoảng', $metrics['period']['from'] === $from && $metrics['period']['to'] === $to);

    $pdo->beginTransaction();
    $rid = adminSaveReport($pdo, $from, $to, [
        'summary' => 'Tóm tắt thử nghiệm.',
        'highlights' => [['title' => 'A', 'detail' => 'B', 'level' => 'info']],
        'actions' => [['title' => 'C', 'detail' => 'D', 'priority' => 'high']],
    ], $metrics, 'test-model', 'Báo cáo test');
    $stmt = $pdo->prepare("SELECT summary, highlights FROM admin_reports WHERE id = ?");
    $stmt->execute([$rid]);
    $saved = $stmt->fetch();
    check('lưu báo cáo AI', (bool) $saved && $saved['summary'] === 'Tóm tắt thử nghiệm.');
    $hl = $saved ? json_decode($saved['highlights'], true) : null;
    check('lưu highlights dạng JSON', is_array($hl) && ($hl[0]['title'] ?? '') === 'A');
    $pdo->rollBack();
} else {
    $skipped++;
    echo "  ⚠ SKIP admin metrics/report DB tests — không kết nối được database\n";
}

echo "\n──────────────────────────────\n";
printf("%d passed, %d failed, %d skipped\n", $pass, $fail, $skipped);
if ($fail > 0) {
    echo "Failures:\n";
    foreach ($failures as $f) echo " - $f\n";
    exit(1);
}
if ($skipped > 0) {
    $allowSkip = in_array(
        strtolower((string) (getenv('ALLOW_SKIP_DB') ?: '')),
        ['1', 'true', 'yes', 'on'],
        true
    );
    echo "SKIPPED: DB tests chưa chạy (thiếu DB). ";
    if ($allowSkip) {
        echo "OK (DB tests skipped — ALLOW_SKIP_DB=1).\n";
        exit(0);
    }
    echo "Đặt ALLOW_SKIP_DB=1 nếu chủ ý bỏ qua, hoặc cấu hình DB_* để chạy đủ.\n";
    exit(2);
}
echo "OK\n";
