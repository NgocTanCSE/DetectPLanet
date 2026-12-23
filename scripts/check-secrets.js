#!/usr/bin/env node
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 *
 * Quét secret thô trong source/config (offline, không dependency):
 *   - private key block (PEM)
 *   - Google API key (AIza...), AWS access key (AKIA...), GitHub/Slack token
 *   - storePassword/keyPassword literal không phải placeholder/debug 'android'
 *
 * Bỏ qua: ml/, node_modules/, .git/, build artifacts, binary, file local
 * (.env, .env.local, keystore.properties) và *.example cho pattern password
 * (để không báo nhầm template/debug keystore).
 *
 * Usage: node scripts/check-secrets.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'ml', 'backups', 'build', '.gradle', '.cxx',
  'dist', 'web-build', 'vendor', '.idea', '.vscode', 'Pods',
]);

const SKIP_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp',
  '.ttf', '.otf', '.woff', '.woff2', '.eot',
  '.zip', '.gz', '.tar', '.tgz', '.7z', '.apk', '.aab', '.jar',
  '.keystore', '.jks', '.p12', '.pfx', '.pem', '.key',
  '.so', '.o', '.a', '.bin', '.class', '.dex', '.pdf',
  '.bundle', '.map', '.log',
]);

const FINDINGS = [];

function isExampleFile(name) {
  return name === '.env.example' || name.endsWith('.example');
}

function isSkippedLocal(name) {
  if (name === '.env' || name === 'keystore.properties') return true;
  if (name.startsWith('.env.') && !isExampleFile(name)) return true;
  return false;
}

function scanLine(file, lineNo, line) {
  const checks = [
    { name: 'private-key', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
    { name: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
    { name: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
    { name: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
    { name: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  ];
  for (const c of checks) {
    if (c.re.test(line)) {
      FINDINGS.push(`${path.relative(ROOT, file)}:${lineNo} [${c.name}]`);
    }
  }

  const base = path.basename(file);
  if (!isExampleFile(base) && base !== 'check-secrets.js') {
    const m = line.match(/\b(?:storePassword|keyPassword)\s*[:=]\s*['"]([^'"]+)['"]/);
    if (m && !/^(android|CHANGE_ME|REPLACE_ME|YOUR_.*|example|password)$/i.test(m[1])) {
      FINDINGS.push(`${path.relative(ROOT, file)}:${lineNo} [keystore-password-literal]`);
    }
  }
}

function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      walk(path.join(dir, ent.name));
    } else if (ent.isFile()) {
      const file = path.join(dir, ent.name);
      if (isSkippedLocal(ent.name)) continue;
      const ext = path.extname(ent.name).toLowerCase();
      if (SKIP_EXT.has(ext)) continue;
      let stat;
      try {
        stat = fs.statSync(file);
      } catch {
        continue;
      }
      if (stat.size > 2 * 1024 * 1024) continue; // bỏ file quá lớn/generated
      let content;
      try {
        content = fs.readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      // Bỏ file nhị phân có NUL byte.
      if (content.includes('\u0000')) continue;
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        scanLine(file, i + 1, lines[i]);
      }
    }
  }
}

function main() {
  walk(ROOT);
  console.log('== Secret scan (bỏ qua ml/, binary, file local) ==');
  if (FINDINGS.length > 0) {
    console.error(`❌ Phát hiện ${FINDINGS.length} dấu hiệu secret thô:`);
    for (const f of FINDINGS) console.error(`    - ${f}`);
    process.exit(1);
  }
  console.log('✓ Không phát hiện secret thô (AIza/private key/ghp_/AKIA/storePassword literal)');
  process.exit(0);
}

main();
