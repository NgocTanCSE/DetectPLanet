/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

import EncryptedStorage from 'react-native-encrypted-storage';
import { DEFAULT_ADMIN_TOKEN, DEFAULT_API_BASE, STORAGE_KEYS } from '../config';

let apiBase = DEFAULT_API_BASE;
let adminToken = DEFAULT_ADMIN_TOKEN;
let initialized = false;
let unauthorizedHandler = null;
let lastUnauthorizedAt = 0;

export class ApiError extends Error {
  constructor(message, status, payload) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

/** Đăng ký callback global khi gặp 401 (token admin sai/thiếu). */
export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = typeof handler === 'function' ? handler : null;
}

export async function initConfig() {
  if (initialized) return;
  try {
    const [storedBase, storedToken] = await Promise.all([
      EncryptedStorage.getItem(STORAGE_KEYS.apiBase),
      EncryptedStorage.getItem(STORAGE_KEYS.adminToken),
    ]);
    if (storedBase) apiBase = storedBase;
    if (storedToken) adminToken = storedToken;
  } catch {
    /* dùng giá trị build-time */
  }
  initialized = true;
}

export function getApiBase() {
  return apiBase;
}

export function getAdminToken() {
  return adminToken;
}

function normalizeBase(value) {
  const next = String(value || '').trim().replace(/\/$/, '');
  if (!/^https?:\/\//i.test(next)) {
    throw new Error('Địa chỉ API phải bắt đầu bằng http:// hoặc https://');
  }
  return next;
}

function normalizeToken(value) {
  const next = String(value || '').trim();
  if (!next) throw new Error('Chưa nhập admin token.');
  return next;
}

export async function saveConfig({ base, token }) {
  const nextBase = normalizeBase(base);
  const nextToken = normalizeToken(token);
  // Chỉ cập nhật bộ nhớ sau khi ghi EncryptedStorage thành công.
  await EncryptedStorage.setItem(STORAGE_KEYS.apiBase, nextBase);
  await EncryptedStorage.setItem(STORAGE_KEYS.adminToken, nextToken);
  apiBase = nextBase;
  adminToken = nextToken;
}

function buildQuery(query) {
  if (!query) return '';
  const parts = [];
  Object.entries(query).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  });
  return parts.length ? `?${parts.join('&')}` : '';
}

function cleanErrorMessage(data, status) {
  const raw = data && (data.message || data.error);
  let message = raw ? String(raw) : `Máy chủ trả lỗi ${status}`;
  if (/<(!doctype|html|head|body)\b/i.test(message) || /<\/?[a-z][\s\S]*>/i.test(message)) {
    return `Máy chủ trả lỗi ${status} (phản hồi không phải JSON).`;
  }
  message = message.replace(/\s+/g, ' ').trim();
  if (message.length > 240) message = `${message.slice(0, 239)}…`;
  return message;
}

async function request(
  method,
  path,
  { query, body, timeout = 25000, base, token, signal, suppressUnauthorized } = {},
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const onExternalAbort = () => controller.abort();
  const externalSignal = signal;
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort);
  }

  const baseUrl = base || apiBase;
  const adminTokenValue = token || adminToken;
  const url = `${String(baseUrl).replace(/\/$/, '')}${path}${buildQuery(query)}`;

  try {
    const res = await fetch(url, {
      method,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Admin-Token': adminTokenValue,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { message: text };
      }
    }

    if (!res.ok) {
      if (res.status === 401 && !suppressUnauthorized) {
        const now = Date.now();
        if (now - lastUnauthorizedAt > 2000) {
          lastUnauthorizedAt = now;
          try {
            unauthorizedHandler?.(data);
          } catch {
            /* callback lỗi không được che lỗi API */
          }
        }
      }
      throw new ApiError(cleanErrorMessage(data, res.status), res.status, data);
    }
    return data;
  } catch (error) {
    if (error.name === 'AbortError') {
      if (externalSignal && externalSignal.aborted) {
        const cancelled = new ApiError('Đã huỷ yêu cầu.', -1, null);
        cancelled.cancelled = true;
        throw cancelled;
      }
      throw new ApiError('Hết thời gian chờ máy chủ. Kiểm tra API đang chạy.', 0, null);
    }
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      'Không kết nối được API. Kiểm tra địa chỉ trong Cài đặt và mạng.',
      0,
      null,
    );
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

export const api = {
  get: (path, query, options) => request('GET', path, { query, ...options }),
  post: (path, body, options) => request('POST', path, { body: body ?? {}, ...options }),
  patch: (path, body, options) => request('PATCH', path, { body: body ?? {}, ...options }),
  del: (path, options) => request('DELETE', path, options),
};

/**
 * Kiểm tra kết nối bằng giá trị nháp (không ghi vào cấu hình đang dùng).
 * Dùng cho nút "Kiểm tra" ở màn Cài đặt.
 */
export async function testConnection({ base, token, timeout = 15000 }) {
  const nextBase = normalizeBase(base);
  const nextToken = normalizeToken(token);
  return request('GET', '/admin/system', {
    base: nextBase,
    token: nextToken,
    timeout,
    suppressUnauthorized: true,
  });
}

export function errorMessage(error) {
  if (!error) return '';
  return error.message || String(error);
}
