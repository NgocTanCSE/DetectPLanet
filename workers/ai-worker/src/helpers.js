/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Pure helpers cho Cloudflare Worker (tách khỏi index.js để test bằng node:test).
 * Không phụ thuộc Cloudflare runtime ngoài fetch/Request/Response tiêu chuẩn.
 */

// Đồng bộ với giới hạn upload/ảnh của PHP API (ScanController: 10MB).
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGE_BASE64_CHARS = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 65536;
export const MAX_CHAT_MESSAGES = 20;
export const MAX_CHAT_CONTENT_CHARS = 4000;
export const MAX_JSON_RESPONSE_CHARS = 600;

// Đồng bộ với backend (docker-compose.yml / api/config.php / .env.example).
export const DEFAULT_VISION_MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';
export const DEFAULT_CHAT_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

export const CHAT_SYSTEM_PROMPT = `Bạn là trợ lý AI chuyên về nông nghiệp, điều trị bệnh thực vật. Trả lời ngắn gọn, thực tế, bằng tiếng Việt. Luôn ưu tiên giải pháp hữu cơ và an toàn cho môi trường.`;

export function truncateText(value, max) {
  return String(value ?? '').trim().slice(0, max);
}

/** Clamp number hữu hạn vào [min,max]; giá trị không hợp lệ dùng fallback. */
export function clampNumber(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/** So sánh chuỗi constant-time (tránh lộ secret qua timing). */
export function constantTimeEqual(a, b) {
  const enc = new TextEncoder();
  const ab = enc.encode(String(a));
  const bb = enc.encode(String(b));
  const len = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i++) {
    diff |= (ab[i] || 0) ^ (bb[i] || 0);
  }
  return diff === 0;
}

/**
 * Shared-secret auth — FAIL-CLOSED.
 * Khi AI_SHARED_SECRET chưa đặt, mọi request bị từ chối trừ khi dev đặt rõ
 * ALLOW_INSECURE_AUTH="true" (boolean true cũng được).
 */
export function isAuthorized(request, env) {
  const safeEnv = env || {};
  if (!safeEnv.AI_SHARED_SECRET) {
    return safeEnv.ALLOW_INSECURE_AUTH === 'true' || safeEnv.ALLOW_INSECURE_AUTH === true;
  }
  const header = request && request.headers && typeof request.headers.get === 'function'
    ? (request.headers.get('Authorization') || '')
    : '';
  return constantTimeEqual(header, `Bearer ${safeEnv.AI_SHARED_SECRET}`);
}

/** Extract the FIRST complete JSON object (ignores braces inside strings). */
export function extractFirstJsonObject(text) {
  if (typeof text !== 'string') return null;
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') { inString = true; continue; }
    if (c === '{') { depth++; continue; }
    if (c === '}') {
      depth--;
      if (depth === 0) {
        const json = text.slice(start, i + 1);
        try {
          const data = JSON.parse(json);
          return data && typeof data === 'object' && !Array.isArray(data) && data.disease
            ? data
            : null;
        } catch (e) {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * Parse JSON from LLM response (handles code fences + stray prose + duplicated
 * objects — same strategy as PHP parseLLMJson).
 */
export function parseLLMJson(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const s = text.trim();
  const fenceRe = /```[a-zA-Z]*\s*([\s\S]*?)\s*```/g;
  let m;
  while ((m = fenceRe.exec(s)) !== null) {
    const block = m[1].trim();
    try {
      const data = JSON.parse(block);
      if (data && typeof data === 'object' && !Array.isArray(data) && data.disease) return data;
    } catch (e) {
      // thử trích object đầu tiên trong block
    }
    const first = extractFirstJsonObject(block);
    if (first) return first;
  }
  const first = extractFirstJsonObject(s);
  if (first) return first;
  try {
    const data = JSON.parse(s);
    return data && typeof data === 'object' && !Array.isArray(data) && data.disease ? data : null;
  } catch (e) {
    return null;
  }
}

/**
 * Clamp confidence to 0-100.
 * Quy ước: chỉ coi là phân số khi 0 < n < 1 (0.5 → 50); số 1 là 1%.
 */
export function normalizeConfidence(value) {
  let n = Number(value);
  if (!isFinite(n) || n < 0) n = 0;
  if (n > 0 && n < 1) n *= 100;
  return Math.round(Math.min(100, n) * 10) / 10;
}

/** Force severity into the allowed enum; derive a safe default when invalid. */
export function normalizeSeverity(value, confidence) {
  const sev = String(value || '').toLowerCase();
  if (sev === 'healthy' || sev === 'warning' || sev === 'danger') return sev;
  return confidence >= 70 ? 'warning' : 'danger';
}

/** Chuẩn hoá vị trí top/left thành chuỗi "xx%" trong 0-100. */
export function normalizePercentPosition(value, fallback = '50%') {
  if (typeof value === 'number' || (typeof value === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(value))) {
    const n = Number(value);
    if (!isFinite(n)) return fallback;
    return `${Math.round(Math.max(0, Math.min(100, n)) * 10) / 10}%`;
  }
  if (typeof value === 'string') {
    const m = value.trim().match(/^(\d{1,3}(?:\.\d+)?)\s*%$/);
    if (m) {
      const n = Number(m[1]);
      if (isFinite(n)) return `${Math.round(Math.max(0, Math.min(100, n)) * 10) / 10}%`;
    }
  }
  return fallback;
}

/** Chặn host nội bộ / literal IP private (IPv6 literal cũng bị chặn). */
export function isBlockedHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) {
    return true;
  }
  if (host.startsWith('[') || host.includes(':')) return true; // IPv6 literal (ULA/link-local/loopback)
  // URL parser thường đã chuẩn hoá, nhưng chặn thêm dạng số/hex/thiếu octet.
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return true;
  const parts = host.split('.');
  if (parts.length > 1 && parts.every((p) => /^\d+$/.test(p))) {
    if (parts.length !== 4 || parts.some((p) => Number(p) > 255)) return true;
    const a = Number(parts[0]);
    const b = Number(parts[1]);
    if (a === 10 || a === 127 || a === 0 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.slice(i, i + chunk));
  }
  return btoa(binary);
}

export async function readBytesLimited(resp, maxBytes) {
  if (resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch (e) { /* ignore */ }
        throw new Error('image too large');
      }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out;
  }
  const buf = await resp.arrayBuffer();
  if (buf.byteLength > maxBytes) throw new Error('image too large');
  return new Uint8Array(buf);
}

/**
 * Fetch ảnh từ imageUri chỉ khi host nằm trong IMAGE_URI_ALLOWLIST.
 * Không theo redirect, chỉ https, chỉ content-type ảnh, giới hạn 10MB.
 */
export async function fetchImageAsDataUrl(rawUrl, env, fetchImpl = null) {
  const allow = String((env && env.IMAGE_URI_ALLOWLIST) || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (!allow.length) throw new Error('imageUri is disabled');

  let url;
  try {
    url = new URL(rawUrl);
  } catch (e) {
    throw new Error('invalid imageUri');
  }
  if (url.protocol !== 'https:') throw new Error('imageUri must be https');
  if (url.username || url.password) throw new Error('credentials not allowed in imageUri');
  if (url.port && url.port !== '443') throw new Error('port not allowed');
  const host = url.hostname.toLowerCase();
  if (isBlockedHostname(host)) throw new Error('blocked host');
  if (!allow.includes(host)) throw new Error('host not allowlisted');

  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw new Error('fetch unavailable');
  const resp = await doFetch(url.toString(), { redirect: 'manual', method: 'GET' });
  if (resp.status >= 300 && resp.status < 400) throw new Error('redirects not allowed');
  if (!resp.ok) throw new Error(`Failed to fetch image: ${resp.status}`);
  const mimeType = String(resp.headers.get('content-type') || '').toLowerCase().split(';')[0].trim();
  if (!['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(mimeType)) {
    throw new Error('unsupported image content-type');
  }
  const lenHeader = Number(resp.headers.get('content-length') || 0);
  if (lenHeader > MAX_IMAGE_BYTES) throw new Error('image too large');
  const bytes = await readBytesLimited(resp, MAX_IMAGE_BYTES);
  return `data:${mimeType === 'image/jpg' ? 'image/jpeg' : mimeType};base64,${bytesToBase64(bytes)}`;
}

/** Normalize raw model prediction thành contract ổn định. */
export function normalizePrediction(result) {
  const p = result && typeof result === 'object' && !Array.isArray(result) ? result : {};
  const confidence = normalizeConfidence(p.confidence);
  const severity = normalizeSeverity(p.severity, confidence);

  const regions = Array.isArray(p.regions) ? p.regions : [];
  const detections = regions
    .filter((r) => r && typeof r === 'object' && !Array.isArray(r))
    .slice(0, 8)
    .map((r, i) => {
      const regConf = normalizeConfidence(r.confidence);
      return {
        id: 'd' + (i + 1),
        top: normalizePercentPosition(r.top, '50%'),
        left: normalizePercentPosition(r.left, '50%'),
        confidence: Number(regConf).toFixed(1) + '%',
        severity: normalizeSeverity(r.severity, regConf),
      };
    });

  const topk = (Array.isArray(p.topk) ? p.topk : [])
    .filter((t) => t && typeof t === 'object' && !Array.isArray(t))
    .slice(0, 5)
    .map((t) => ({
      label: truncateText(t.label, 120),
      display_label: truncateText(t.display_label || t.label, 160),
      score: normalizeConfidence(t.score),
    }));

  return {
    crop: truncateText(p.crop, 80) || 'plant',
    crop_label: truncateText(p.crop_label || p.crop, 120) || 'Cây trồng',
    disease: truncateText(p.disease || p.disease_label, 120) || 'Unknown',
    disease_label: truncateText(p.disease_label || p.disease, 120) || 'Chưa xác định',
    pathogen: truncateText(p.pathogen, 160),
    severity,
    confidence,
    recommendation: truncateText(p.recommendation || 'Vui lòng tham khảo chuyên gia bán địa phương.', 2000),
    detections,
    topk,
  };
}

/**
 * Lọc message chat: bỏ mọi role system từ client, chỉ nhận user/assistant,
 * giới hạn số lượng + độ dài. Trả mảng rỗng nếu không còn message hợp lệ.
 */
export function sanitizeChatMessages(rawMessages) {
  if (!Array.isArray(rawMessages)) return [];
  const clean = [];
  for (const m of rawMessages.slice(-MAX_CHAT_MESSAGES)) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
    const role = m.role === 'assistant' ? 'assistant' : (m.role === 'user' ? 'user' : null);
    if (!role) continue;
    const content = typeof m.content === 'string' ? m.content.trim() : '';
    if (!content) continue;
    clean.push({ role, content: content.slice(0, MAX_CHAT_CONTENT_CHARS) });
  }
  return clean;
}

/** Luôn prepend system prompt của server trước message sạch của client. */
export function buildChatMessages(rawMessages) {
  const clean = sanitizeChatMessages(rawMessages);
  if (!clean.length) return [];
  return [{ role: 'system', content: CHAT_SYSTEM_PROMPT }, ...clean];
}
