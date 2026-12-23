#!/usr/bin/env node
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 *
 * API contract check (thuần Node, không dependency/mạng):
 *   1. Parse route trong api/router.php (exact, prefix admin, preg_match pattern).
 *   2. Quét string literal đường dẫn API trong frontend/services/*.js và
 *      frontend_admin/src/**\/*.js.
 *   3. Báo endpoint FE gọi mà router không có (critical -> exit 1) và route
 *      router chưa thấy FE gọi (cảnh báo, không fail).
 *   4. Kiểm tra riêng /admin/jobs/run và fields job của /admin/system
 *      (đối chiếu mềm với AdminOverviewController.php + SystemScreen.js).
 *
 * Usage: node scripts/check-contracts.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ROUTER = path.join(ROOT, 'api/router.php');
const ADMIN_OVERVIEW = path.join(ROOT, 'api/controllers/AdminOverviewController.php');
const SYSTEM_SCREEN = path.join(ROOT, 'frontend_admin/src/screens/SystemScreen.js');

// Whitelist các alias/dynamic không đi qua router.php (hoặc do pattern regex xử lý).
const WHITELIST = [
  { path: '/samples', reason: 'proxy ảnh mẫu tĩnh, không qua router.php' },
  { path: '/uploads', reason: 'static uploads do web server phục vụ' },
];

function relative(f) {
  return path.relative(ROOT, f);
}

function walkJs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'node_modules' || ent.name === '.git') continue;
      walkJs(p, out);
    } else if (ent.isFile() && ent.name.endsWith('.js')) {
      out.push(p);
    }
  }
  return out;
}

function parseRouter() {
  const src = fs.readFileSync(ROUTER, 'utf8');
  const lines = src.split(/\r?\n/);
  const routes = [];
  let section = null;
  let method = null;

  function regexToTemplate(phpPattern) {
    const delim = phpPattern[0];
    const end = phpPattern.lastIndexOf(delim);
    const body = end > 0 ? phpPattern.slice(1, end) : phpPattern;
    let template = body
      .replace(/^\^/, '')
      .replace(/\$$/, '')
      .replace(/\\\//g, '/')
      .replace(/\([^()]*\)/g, ':param');
    return template;
  }

  function addRegex(phpPattern, m, lineNo) {
    const template = regexToTemplate(phpPattern);
    // Chỉ nhận pattern route dạng template đơn giản; nếu còn metachar thì bỏ qua cảnh báo.
    if (/[\[\]()*+?^$\\]/.test(template)) {
      console.warn(`  ⚠️  Không parse được regex route ở router.php:${lineNo}: ${phpPattern}`);
      return;
    }
    routes.push({ kind: 'regex', method: m, path: template, raw: phpPattern, line: lineNo });
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;

    if (/function\s+adminRoute\b/.test(line)) {
      section = 'admin';
      continue;
    }
    if (/function\s+routeRequest\b/.test(line)) {
      section = 'request';
      method = null;
      continue;
    }
    if (section === null && /\$method\s*===\s*'(GET|POST|PUT|PATCH|DELETE)'/.test(line)) {
      // outside functions unlikely
    }

    if (section === 'admin') {
      // Special route xử lý riêng trong adminRoute(): admin/jobs/run (POST).
      const jobsMatch = line.match(/\$target\s*===\s*'([^']+)'/);
      if (jobsMatch && jobsMatch[1] === 'admin/jobs/run') {
        routes.push({ kind: 'exact', method: 'POST', path: 'admin/jobs/run', line: lineNo });
      }
      // Prefix admin controllers: strpos($target, 'admin/users') === 0
      const prefixMatch = line.match(/strpos\(\s*\$target\s*,\s*'([^']+)'\s*\)\s*===?\s*0/);
      if (prefixMatch) {
        routes.push({
          kind: 'prefix',
          method: 'ANY',
          path: prefixMatch[1],
          line: lineNo,
        });
      }
      // in_array($target, ['admin/overview', 'admin/system', 'admin/audit'], true)
      if (/in_array\(\s*\$target\s*,/.test(line)) {
        const arr = line.match(/\[([^\]]*)\]/);
        if (arr) {
          const re = /'([^']+)'/g;
          let m;
          while ((m = re.exec(arr[1]))) {
            routes.push({ kind: 'exact', method: 'ANY', path: m[1], line: lineNo });
          }
        }
      }
      continue;
    }

    if (section === 'request') {
      const methodMatch = line.match(/\$method\s*===\s*'(GET|POST|PUT|PATCH|DELETE)'/);
      if (methodMatch) method = methodMatch[1];

      const eqRe = /\$target\s*===\s*'([^']*)'/g;
      let m;
      while ((m = eqRe.exec(line))) {
        routes.push({
          kind: 'exact',
          method: method || 'ANY',
          path: m[1] === '' ? '' : m[1].replace(/^\/+/, ''),
          line: lineNo,
        });
      }

      const pmRe = /preg_match\(\s*(['"])(#?[^'"]*?)\1\s*,\s*\$target/g;
      while ((m = pmRe.exec(line))) {
        addRegex(m[2], method || 'ANY', lineNo);
      }
    }
  }

  // Dedupe (method+path) giữ line đầu.
  const seen = new Set();
  const unique = [];
  for (const r of routes) {
    const key = `${r.method} ${r.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(r);
  }
  return unique;
}

function normalizeEndpoint(raw) {
  let s = String(raw || '').trim();
  if (s.length < 2 || !s.startsWith('/') || s.startsWith('//')) return null;
  s = s.split(/[?#]/)[0];
  if (!s || s === '/') return null;
  // Bỏ static asset rõ ràng.
  if (/\.(png|jpe?g|gif|svg|webp|ico|css|js|json|map|woff2?|ttf)$/i.test(s)) return null;
  if (/^\/(uploads|static|assets|favicon)(\/|$)/.test(s)) return null;
  // Thay placeholder template literal/${...} bằng __id__.
  s = s.replace(/\$\{[^}]*\}/g, '__id__');
  // Chuẩn hoá bỏ trailing slash (trừ root).
  s = s.replace(/\/+$/, '');
  if (!s) return null;
  return s;
}

function scanFrontend() {
  const files = [
    ...walkJs(path.join(ROOT, 'frontend/services')).filter((f) => path.dirname(f) === path.join(ROOT, 'frontend/services')),
    ...walkJs(path.join(ROOT, 'frontend_admin/src')),
  ].sort();

  const endpoints = [];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    const re = /(['"`])(\/[^'"`\r\n]*?)\1/g;
    let m;
    while ((m = re.exec(src))) {
      const raw = m[2];
      const normalized = normalizeEndpoint(raw);
      if (!normalized) continue;
      const before = src.slice(0, m.index);
      const lineNo = before.split(/\r?\n/).length;
      endpoints.push({
        raw,
        path: normalized.replace(/^\/+/, ''),
        display: '/' + normalized.replace(/^\/+/, ''),
        file: relative(file),
        line: lineNo,
      });
    }
  }
  return endpoints;
}

function routeMatchesCandidate(route, candidate) {
  if (route.kind === 'prefix') {
    return candidate === route.path || candidate.startsWith(route.path + '/');
  }
  if (route.kind === 'exact') {
    return candidate === route.path;
  }
  if (route.kind === 'regex') {
    const cSeg = candidate.split('/');
    const rSeg = route.path.split('/');
    if (cSeg.length !== rSeg.length) return false;
    for (let i = 0; i < rSeg.length; i++) {
      if (rSeg[i].startsWith(':param')) {
        // Dynamic placeholder hoặc segment literal hợp lệ.
        if (!/^(__id__|[A-Za-z0-9_\-]+)$/.test(cSeg[i])) return false;
      } else if (rSeg[i] !== cSeg[i]) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function matchRoute(routes, candidate) {
  return routes.find((r) => routeMatchesCandidate(r, candidate));
}

function whitelistedFor(displayPath) {
  const p = displayPath.replace(/\/+$/, '') || '/';
  return WHITELIST.find((w) => p === w.path || p.startsWith(w.path + '/'));
}

function checkSystemJobFields(warnings) {
  const result = { ok: true, fields: [], feFields: [] };
  if (!fs.existsSync(ADMIN_OVERVIEW) || !fs.existsSync(SYSTEM_SCREEN)) {
    warnings.push('Không tìm thấy AdminOverviewController.php hoặc SystemScreen.js để kiểm tra field job');
    return result;
  }
  const php = fs.readFileSync(ADMIN_OVERVIEW, 'utf8');
  const screen = fs.readFileSync(SYSTEM_SCREEN, 'utf8');

  // Lấy block $jobs[] = [ ... ]; trong method system().
  const blockMatch = php.match(/\$jobs\[\]\s*=\s*\[([\s\S]*?)\];/);
  const controllerFields = new Set();
  if (blockMatch) {
    const keyRe = /'([A-Za-z0-9_]+)'\s*=>/g;
    let m;
    while ((m = keyRe.exec(blockMatch[1]))) controllerFields.add(m[1]);
  }
  result.fields = [...controllerFields].sort();

  const aliases = {
    lastStatus: 'status',
    lastMessage: 'message',
    lastDurationMs: 'durationMs',
    runAt: 'lastRunAt',
  };
  const readRe = /\bjob\.([A-Za-z0-9_]+)/g;
  const reads = new Set();
  let m;
  while ((m = readRe.exec(screen))) reads.add(m[1]);
  result.feFields = [...reads].sort();

  for (const prop of result.feFields) {
    const canonical = aliases[prop] || prop;
    if (controllerFields.size === 0) {
      warnings.push('/admin/system: không parse được field jobs từ controller (kiểm tra mềm thủ công)');
      result.ok = false;
      break;
    }
    if (!controllerFields.has(canonical)) {
      warnings.push(`/admin/system: FE đọc job.${prop} nhưng controller không trả '${canonical}'`);
      result.ok = false;
    }
  }
  return result;
}

function main() {
  if (!fs.existsSync(ROUTER)) {
    console.error('❌ Không tìm thấy api/router.php');
    process.exit(1);
  }

  const routes = parseRouter();
  const endpoints = scanFrontend();
  const warnings = [];
  const critical = [];

  console.log('== API contract check ==');
  console.log(`Router: ${routes.length} route definitions (exact/prefix/regex)`);
  console.log(`Frontend: ${endpoints.length} endpoint references (frontend/services + frontend_admin/src)`);

  // Dedupe theo path để báo mismatch rõ ràng.
  const uniquePaths = new Map();
  for (const e of endpoints) {
    if (!uniquePaths.has(e.path)) uniquePaths.set(e.path, []);
    uniquePaths.get(e.path).push(`${e.file}:${e.line}`);
  }

  // 1. FE gọi nhưng router không có.
  const missing = [];
  const whitelisted = [];
  for (const [p, refs] of [...uniquePaths.entries()].sort()) {
    const display = '/' + p;
    if (matchRoute(routes, p)) continue;
    const w = whitelistedFor(display);
    if (w) {
      whitelisted.push({ path: display, reason: w.reason, refs });
      continue;
    }
    missing.push({ path: display, refs });
  }

  if (missing.length > 0) {
    for (const m of missing) {
      critical.push(`Thiếu route cho ${m.path} (${m.refs.join(', ')})`);
    }
  } else {
    console.log('✓ Không có endpoint FE nào thiếu route trong api/router.php');
  }

  for (const w of whitelisted) {
    console.log(`  - whitelist ${w.path}: ${w.reason}`);
  }

  // 2. Route router chưa thấy FE gọi (warning).
  const unused = [];
  for (const r of routes) {
    const display = r.path === '' ? '/' : '/' + r.path;
    const used = endpoints.some((e) => routeMatchesCandidate(r, e.path));
    if (!used) unused.push(`${display} [${r.method}] (router.php:${r.line})`);
  }
  if (unused.length > 0) {
    console.log(`⚠️  Route router chưa thấy FE gọi (${unused.length}, cảnh báo không fail):`);
    for (const u of unused.slice(0, 30)) console.log(`    - ${u}`);
    if (unused.length > 30) console.log(`    ... và ${unused.length - 30} route khác`);
  }

  // 3. Bắt buộc /admin/jobs/run phải có route POST/admin.
  const jobsRoute = matchRoute(routes, 'admin/jobs/run');
  if (!jobsRoute) {
    critical.push('Thiếu route /admin/jobs/run trong api/router.php (FE SystemScreen.js gọi để chạy job)');
  } else {
    console.log(`✓ /admin/jobs/run có route (${jobsRoute.method}, router.php:${jobsRoute.line})`);
  }

  // 4. Kiểm tra mềm /admin/system fields job khớp controller <-> FE.
  const systemRoute = matchRoute(routes, 'admin/system');
  if (!systemRoute) {
    critical.push('Thiếu route /admin/system trong api/router.php');
  } else {
    console.log(`✓ /admin/system có route (${systemRoute.method}, router.php:${systemRoute.line})`);
  }
  const jobFields = checkSystemJobFields(warnings);
  if (jobFields.fields.length > 0) {
    if (jobFields.ok) {
      console.log(
        `✓ /admin/system job fields khớp: controller=[${jobFields.fields.join(', ')}], FE đọc=[${jobFields.feFields.join(', ')}]`,
      );
    } else {
      console.log(
        `⚠️  /admin/system job fields lệch (mềm, không fail): controller=[${jobFields.fields.join(', ')}], FE đọc=[${jobFields.feFields.join(', ')}]`,
      );
    }
  }

  if (warnings.length > 0) {
    console.log('⚠️  Cảnh báo:');
    for (const w of warnings) console.log(`    - ${w}`);
  }

  if (critical.length > 0) {
    console.error('\n❌ Critical mismatch:');
    for (const c of critical) console.error(`    - ${c}`);
    console.error(`\nKết quả: FAIL (${critical.length} critical, ${warnings.length} warning)`);
    process.exit(1);
  }

  console.log(`\nKết quả: PASS (0 critical, ${warnings.length} warning)`);
  process.exit(0);
}

main();
