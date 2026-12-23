#!/usr/bin/env node
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 *
 * Kiểm tra mọi biến `getenv('...')` trong `api/**\/*.php` đều được tài liệu
 * trong `.env.example` (Node thuần, không dependency/mạng).
 *
 * Biến test-only được whitelist (cảnh báo nếu thiếu, không fail).
 *
 * Usage: node scripts/check-env.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const API_DIR = path.join(ROOT, 'api');
const ENV_EXAMPLE = path.join(ROOT, '.env.example');

// Chỉ dùng cho test local — nếu thiếu trong .env.example thì chỉ cảnh báo.
const TEST_ONLY = new Set(['ALLOW_SKIP_DB']);

function walkPhp(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git') continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkPhp(p, out);
    else if (ent.isFile() && ent.name.endsWith('.php')) out.push(p);
  }
  return out;
}

function main() {
  if (!fs.existsSync(ENV_EXAMPLE)) {
    console.error('❌ Không tìm thấy .env.example');
    process.exit(1);
  }

  const exampleKeys = new Set();
  for (const line of fs.readFileSync(ENV_EXAMPLE, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=/);
    if (m) exampleKeys.add(m[1]);
  }

  const used = new Map(); // key -> [file:line]
  const re = /getenv\(\s*(['"])([A-Z0-9_]+)\1\s*\)/g;
  const files = walkPhp(API_DIR).sort();
  for (const file of files) {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      let m;
      while ((m = re.exec(line))) {
        const key = m[2];
        if (!used.has(key)) used.set(key, []);
        used.get(key).push(`${path.relative(ROOT, file)}:${idx + 1}`);
      }
    });
  }

  const keys = [...used.keys()].sort();
  const missing = [];
  const testOnlyMissing = [];
  for (const key of keys) {
    if (exampleKeys.has(key)) continue;
    if (TEST_ONLY.has(key)) {
      testOnlyMissing.push(key);
    } else {
      missing.push(key);
    }
  }

  console.log(`API getenv: ${keys.length} biến; .env.example: ${exampleKeys.size} khóa`);
  console.log(`Danh sách: ${keys.join(', ')}`);

  if (testOnlyMissing.length > 0) {
    console.log(`  - test-only chưa có trong .env.example (cảnh báo, không fail): ${testOnlyMissing.join(', ')}`);
  }

  if (missing.length > 0) {
    console.error(`❌ Thiếu trong .env.example (${missing.length}):`);
    for (const key of missing) {
      console.error(`    - ${key} (${used.get(key).slice(0, 5).join(', ')})`);
    }
    process.exit(1);
  }

  console.log(`✓ Tất cả ${keys.length} biến getenv của API đều có trong .env.example`);
  process.exit(0);
}

main();
