#!/usr/bin/env node
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 *
 * Quét SQL tĩnh (conservative) trong api/controllers, api/services, api/jobs,
 * api/middleware và đối chiếu với schema PostgreSQL:
 *   - INSERT INTO <table> (col1, col2, ...): bảng + đủ cột (lỗi nếu thiếu)
 *   - UPDATE <table> SET col = ...: bảng + cột (lỗi nếu thiếu)
 *   - SELECT ... FROM/JOIN <table>: bảng tồn tại (cảnh báo nếu thiếu — tránh
 *     false positive với CTE/alias/bảng hệ thống)
 *
 * Bỏ qua: subquery FROM (, CTE/alias lạ, dynamic $var/{$var}, bảng hệ thống
 * (pg_*, information_schema.*), câu lệnh bị ghép chuỗi động (set clause rỗng).
 */

'use strict';

const fs = require('fs');
const path = require('path');

const SYSTEM_TABLE_PREFIXES = ['pg_', 'information_schema', 'sqlite_'];

function isSystemTable(name) {
  const lower = name.toLowerCase();
  return SYSTEM_TABLE_PREFIXES.some((p) => lower === p || lower.startsWith(p));
}

/** Parse CREATE TABLE + ALTER TABLE ADD COLUMN từ schema.sql và migrations. */
function parseSchemaTables(sqlSources) {
  const tables = new Map();

  const ensureTable = (name) => {
    if (!tables.has(name)) tables.set(name, new Set());
    return tables.get(name);
  };

  for (const sql of sqlSources) {
    const createRe = /CREATE TABLE IF NOT EXISTS\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([\s\S]*?)\n\);/g;
    let m;
    while ((m = createRe.exec(sql)) !== null) {
      const cols = ensureTable(m[1]);
      const lines = m[2].split('\n');
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('--')) continue;
        if (/^(CONSTRAINT|PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY)\b/i.test(line)) continue;
        const cm = line.match(/^"?([a-zA-Z_][a-zA-Z0-9_]*)"?\s+/);
        if (cm) cols.add(cm[1]);
      }
    }

    const alterRe = /ALTER TABLE\s+([a-zA-Z_][a-zA-Z0-9_]*)\s+ADD COLUMN(?:\s+IF NOT EXISTS)?\s+([a-zA-Z_][a-zA-Z0-9_]*)/gi;
    while ((m = alterRe.exec(sql)) !== null) {
      ensureTable(m[1]).add(m[2]);
    }
  }

  return tables;
}

/**
 * Trích các string literal trong file PHP (bỏ comment PHP), kèm line bắt đầu.
 * Đủ dùng cho code hiện tại (không có heredoc); SQL nằm trong string literal.
 */
function extractPhpStrings(src) {
  const out = [];
  let i = 0;
  let line = 1;

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];

    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '#') {
      // PHP attribute #[...] hiếm trong api; coi # là comment tới cuối dòng.
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') line++;
        i++;
      }
      i += 2;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      const startLine = line;
      i++;
      let buf = '';
      while (i < src.length) {
        const c = src[i];
        if (c === '\\' && i + 1 < src.length) {
          const esc = src[i + 1];
          // Giữ nguyên nội dung gần đúng; chỉ cần cho parser SQL tĩnh.
          if (esc === quote || esc === '\\') buf += esc;
          else buf += c + esc;
          if (esc === '\n') line++;
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        if (c === '\n') line++;
        buf += c;
        i++;
      }
      out.push({ text: buf, line: startLine });
      continue;
    }

    if (ch === '\n') line++;
    i++;
  }

  return out;
}

function splitTopLevelCommas(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  let inQuote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuote) {
      if (c === inQuote) inQuote = null;
      continue;
    }
    if (c === '\'' || c === '"') {
      inQuote = c;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function hasDynamic(text) {
  return /\$[a-zA-Z_]|\$[0-9]|\{\$|\.\s*['"]|['"]\s*\./.test(text);
}

/**
 * Quét 1 file PHP.
 * @returns {{errors: string[], warnings: string[], stats: object}}
 */
function scanPhpFile(relPath, content, tables) {
  const errors = [];
  const warnings = [];
  const stats = { insert: 0, update: 0, select: 0 };

  const strings = extractPhpStrings(content);
  for (const { text, line } of strings) {
    if (!/\b(?:INSERT|UPDATE|SELECT|DELETE|FROM|JOIN)\b/i.test(text)) continue;

    // 1. INSERT INTO table (cols)
    const insertRe = /\bINSERT\s+INTO\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)/gis;
    let m;
    while ((m = insertRe.exec(text)) !== null) {
      const table = m[1];
      const rawCols = m[2];
      if (isSystemTable(table)) continue;
      if (hasDynamic(rawCols)) continue; // danh sách cột động → bỏ qua
      const colTokens = rawCols.split(',').map((s) => s.trim()).filter(Boolean);
      const cols = [];
      let malformed = false;
      for (const tok of colTokens) {
        const clean = tok.replace(/^"|"$/g, '');
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(clean)) {
          malformed = true;
          break;
        }
        cols.push(clean);
      }
      if (malformed || !cols.length) continue;
      stats.insert++;
      if (!tables.has(table)) {
        errors.push(relPath + ':' + line + ' INSERT INTO bảng không tồn tại: ' + table);
        continue;
      }
      const tableCols = tables.get(table);
      for (const c of cols) {
        if (!tableCols.has(c)) {
          errors.push(relPath + ':' + line + ' INSERT cột không tồn tại: ' + table + '.' + c);
        }
      }
    }

    // 2. UPDATE table [alias] SET col = ...
    const updateRe = /\bUPDATE\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s+(?:AS\s+)?(?!(?:SET)\b)[a-zA-Z_][a-zA-Z0-9_]*)?\s+SET\s+([\s\S]*?)(?=\bWHERE\b|\bRETURNING\b|\bON\s+CONFLICT\b|;|$)/gi;
    while ((m = updateRe.exec(text)) !== null) {
      const table = m[1];
      const setClause = m[2].trim();
      if (isSystemTable(table)) continue;
      if (!setClause || hasDynamic(setClause)) continue;
      stats.update++;

      if (!tables.has(table)) {
        errors.push(relPath + ':' + line + ' UPDATE bảng không tồn tại: ' + table);
        continue;
      }
      const tableCols = tables.get(table);
      const assignments = splitTopLevelCommas(setClause);
      let parsedAny = false;
      for (const part of assignments) {
        const am = part.trim().match(/^"?([a-zA-Z_][a-zA-Z0-9_]*)"?\s*=/);
        if (!am) continue; // phần không phải assignment đơn giản (dynamic) → bỏ qua phần đó
        parsedAny = true;
        if (!tableCols.has(am[1])) {
          errors.push(relPath + ':' + line + ' UPDATE cột không tồn tại: ' + table + '.' + am[1]);
        }
      }
      if (!parsedAny) stats.update--;
    }

    // 3. FROM / JOIN table — chỉ cảnh báo nếu bảng lạ (tránh false positive CTE/alias).
    //    Chỉ xét literal trông giống SQL thật (có SELECT/WITH); bỏ qua câu tiếng Việt
    //    kiểu "from ..."/"invalid JSON from ...".
    if (!/\b(?:SELECT|WITH)\b/i.test(text)) continue;
    const cteNames = new Set();
    const cteRe = /\bWITH\s+([a-zA-Z_][a-zA-Z0-9_]*)\s+AS\s*\(/gi;
    let cm2;
    while ((cm2 = cteRe.exec(text)) !== null) cteNames.add(cm2[1].toLowerCase());

    const fromRe = /\b(?:FROM|JOIN)\s+([a-zA-Z_][a-zA-Z0-9_]*)/gi;
    while ((m = fromRe.exec(text)) !== null) {
      const table = m[1];
      if (isSystemTable(table)) continue;
      if (cteNames.has(table.toLowerCase())) continue;
      // "EXTRACT(EPOCH FROM last_run_at)" hiếm; tránh coi tên cột sau FROM là bảng:
      const before = text.slice(Math.max(0, m.index - 64), m.index);
      if (/\bEXTRACT\s*\([^)]*\b$/i.test(before)) continue;
      if (/\bSUBSTRING\s*\([^)]*\b$/i.test(before)) continue;
      stats.select++;
      if (!tables.has(table)) {
        warnings.push(relPath + ':' + line + ' FROM/JOIN bảng không có trong schema: ' + table);
      }
    }
  }

  return { errors, warnings, stats };
}

/**
 * Quét toàn bộ API PHP và đối chiếu schema.
 * @param {string} rootDir thư mục gốc project
 * @param {string} schemaSql nội dung db/agriscan_schema_postgres.sql
 * @param {string[]} migrationSqls nội dung các migration *.sql
 */
function validateApiSql(rootDir, schemaSql, migrationSqls) {
  const tables = parseSchemaTables([schemaSql, ...migrationSqls]);
  const dirs = ['api/controllers', 'api/services', 'api/jobs', 'api/middleware'];
  const files = [];
  for (const d of dirs) {
    const abs = path.join(rootDir, d);
    if (!fs.existsSync(abs)) continue;
    for (const f of fs.readdirSync(abs).sort()) {
      if (f.endsWith('.php')) files.push(d + '/' + f);
    }
  }

  const errors = [];
  const warnings = [];
  const totals = { files: files.length, insert: 0, update: 0, select: 0 };

  for (const rel of files) {
    const content = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    const res = scanPhpFile(rel, content, tables);
    errors.push(...res.errors);
    warnings.push(...res.warnings);
    totals.insert += res.stats.insert;
    totals.update += res.stats.update;
    totals.select += res.stats.select;
  }

  return { errors, warnings, totals, tableCount: tables.size };
}

module.exports = { validateApiSql, parseSchemaTables, extractPhpStrings, scanPhpFile };
