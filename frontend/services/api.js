/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — data-access layer (API client).
 *
 * Features:
 *  - Thin wrapper over platform `fetch` with per-attempt timeout + small retry.
 *  - External AbortController `signal` support on every read wrapper.
 *  - Short-TTL GET cache keyed by BASE_URL + token identity + path (never
 *    shared between guest / different accounts), plus in-flight coalescing.
 *    Errors are never cached. Cache is cleared on auth changes (logout/401)
 *    and selectively invalidated after mutations.
 *  - Every wrapper keeps its legacy empty shape AND adds `{errored, error,
 *    type, status}` on failure so screens can distinguish empty vs error.
 *  - Centralized 401 handling through auth.handleUnauthorized().
 */
import { Platform } from "react-native";
import Config from "react-native-config";
import { emptyReport, emptyScanSession } from "../utils/dto";
import {
  getSessionToken,
  hydrateToken,
  handleUnauthorized,
  onAuthStateChanged,
} from "./auth";

const _DEV_HOST = Platform.OS === "android" ? "10.0.2.2" : "localhost";
const _DEV_URL = `http://${_DEV_HOST}:887`;

let BASE_URL = _DEV_URL;
if (Config && Config.API_URL) {
  BASE_URL = String(Config.API_URL).replace(/\/+$/, "");
}

// Exposed for diagnostics.
export const API_BASE_URL = BASE_URL;

const DEFAULT_TIMEOUT_MS = 15000;
const RETRY_BACKOFF_MS = 300;
const GET_CACHE_TTL_MS = 20000;
const GET_CACHE_MAX_ENTRIES = 100;
const jsonHeaders = {
  "Content-Type": "application/json",
  Accept: "application/json",
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── GET cache / in-flight coalescing ────────────────────────────────────
/** @type {Map<string, {at:number, data:any, path:string}>} */
const _getCache = new Map();
/** @type {Map<string, {key:string, path:string, controller:any, waiters:number, settled:boolean, generation:number, promise:Promise<any>}>} */
const _inflight = new Map();
let cacheGeneration = 0;

function clearApiCache() {
  _getCache.clear();
  cacheGeneration += 1;
  // Abort requests started under the previous auth identity.
  for (const entry of _inflight.values()) {
    try { entry.controller?.abort?.(); } catch { /* ignore */ }
  }
  _inflight.clear();
}

function invalidateCache(prefixes = []) {
  cacheGeneration += 1;
  if (!prefixes.length) {
    _getCache.clear();
    return;
  }
  for (const [key, entry] of _getCache) {
    const path = entry.path || "";
    if (prefixes.some((p) => path === p || path.startsWith(p))) {
      _getCache.delete(key);
    }
  }
}

/**
 * Keep the GET cache bounded: drop expired entries and evict the oldest
 * entries when over capacity (queries with varying query strings/province/
 * result ids could otherwise grow the Map without bound).
 */
function pruneGetCache(now = Date.now()) {
  for (const [key, entry] of _getCache) {
    if (now - entry.at >= GET_CACHE_TTL_MS) _getCache.delete(key);
  }
  while (_getCache.size >= GET_CACHE_MAX_ENTRIES) {
    let oldestKey = null;
    let oldestAt = Infinity;
    for (const [key, entry] of _getCache) {
      if (entry.at < oldestAt) {
        oldestAt = entry.at;
        oldestKey = key;
      }
    }
    if (oldestKey === null) break;
    _getCache.delete(oldestKey);
  }
}

// Any login / logout / 401 session change drops data cached for the old user.
onAuthStateChanged(() => {
  clearApiCache();
});

function abortedResult() {
  return { error: "Request aborted", type: "aborted" };
}

function normalizeImageUrl(url) {
  if (typeof url !== "string" || url.length === 0) return url;
  let u = url;
  const base = BASE_URL.replace(/\/+$/, "");

  if (_DEV_HOST === "10.0.2.2" && /https?:\/\/localhost:887/.test(u)) {
    u = u.replace(/https?:\/\/localhost:887/, base);
  }
  if (_DEV_HOST === "10.0.2.2" && /https?:\/\/127\.0\.0\.1:887/.test(u)) {
    u = u.replace(/https?:\/\/127\.0\.0\.1:887/, base);
  }
  if (_DEV_HOST === "localhost" && u.includes("10.0.2.2:887")) {
    u = u.replace(/https?:\/\/10\.0\.2\.2:887/, base);
  }
  if (u.includes("agriscan.ai/samples/")) {
    const name = u.split("agriscan.ai/samples/").pop();
    u = base + "/samples/" + name;
  }
  return u;
}

function isImageKey(key) {
  return (
    key === "image" ||
    key === "avatar" ||
    key === "imageUrl" ||
    key === "image_url" ||
    key.endsWith("_image") ||
    /Image$/.test(key)
  );
}

/**
 * Recursively rewrite image URLs and normalize crop id aliases.
 */
function normalizeImages(obj) {
  if (obj === null || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(normalizeImages);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    let val;
    if (typeof v === "string" && isImageKey(k) && v.startsWith("http")) {
      val = normalizeImageUrl(v);
    } else {
      val = normalizeImages(v);
    }
    out[k] = val;
    if (k === "crop_id" && out.cropId === undefined) out.cropId = val;
    if (k === "cropId" && out.crop_id === undefined) out.crop_id = val;
  }
  return out;
}

function describeError(json, fallback) {
  return {
    error: (json && (json.error || json.message)) || fallback,
    type: (json && json.type) || "network",
    ...(json && json.status ? { status: json.status } : {}),
  };
}

function failure(emptyValue, json, fallback = "Network error or timeout") {
  if (Array.isArray(emptyValue)) {
    return Object.assign([], emptyValue, { errored: true, ...describeError(json, fallback) });
  }
  return { ...emptyValue, errored: true, ...describeError(json, fallback) };
}

/** Helper exported for screens (e.g. sub1) to detect failed API results. */
export function isApiError(value) {
  if (!value || typeof value !== "object") return false;
  if (value.errored === true) return true;
  if (value.type === "aborted") return true;
  return typeof value.error === "string" && value.error.length > 0;
}

/** Helper exported for screens to extract a consistent error payload. */
export function getApiError(value, fallback = "Network error") {
  if (!isApiError(value)) return null;
  return {
    error: value.error || fallback,
    type: value.type || "network",
    ...(value.status ? { status: value.status } : {}),
  };
}

// ── Core network request (no cache layer) ───────────────────────────────
async function performRequest(path, options = {}) {
  if (!BASE_URL) {
    return { error: "No backend URL configured", type: "network" };
  }

  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  const {
    timeoutMs: _ignored,
    retries: optRetries,
    signal: externalSignal,
    skipCache: _skipCache,
    force: _force,
    ...fetchOptions
  } = options;
  const method = (fetchOptions.method || "GET").toUpperCase();
  const maxRetries =
    optRetries !== undefined ? optRetries : method === "GET" ? 1 : 0;

  // Wait for persisted token (cold-start) before deciding auth headers.
  try {
    await hydrateToken();
  } catch {
    /* ignore hydration errors */
  }

  let lastResult = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (externalSignal?.aborted) return abortedResult();

    // Fresh controller per attempt — retry must not reuse an aborted signal.
    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;

    const onExternalAbort = () => {
      try { controller?.abort?.(); } catch { /* ignore */ }
    };
    if (externalSignal && controller) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener?.("abort", onExternalAbort);
    }

    let didTimeout = false;
    const timer = setTimeout(() => {
      try {
        didTimeout = true;
        controller?.abort?.();
      } catch { /* ignore */ }
    }, timeoutMs);

    const token = getSessionToken();
    const authHeaders = token ? { Authorization: "Bearer " + token } : {};
    // Avoid Content-Type: application/json on body-less GET/HEAD (it triggers
    // an unnecessary CORS preflight on web; React Native ignores it anyway).
    const baseHeaders =
      method === "GET" || method === "HEAD"
        ? { Accept: "application/json" }
        : jsonHeaders;

    let retry = false;
    let result = null;

    try {
      const res = await fetch(BASE_URL + path, {
        ...fetchOptions,
        headers: { ...baseHeaders, ...authHeaders, ...(options.headers || {}) },
        ...(controller ? { signal: controller.signal } : {}),
      });
      const data = await res.json().catch(() => null);

      if (!res.ok) {
        const parsed = normalizeImages(data);
        const fallback =
          res.status === 401
            ? "Phiên đăng nhập đã hết hạn."
            : res.status === 403
              ? "Bạn không có quyền thực hiện thao tác này."
              : `HTTP ${res.status}`;
        result = {
          ...(parsed && typeof parsed === "object" ? parsed : {}),
          error: (parsed && (parsed.error || parsed.message)) || fallback,
          type: "http",
          status: res.status,
        };

        if (res.status === 401 && token) {
          try { handleUnauthorized().catch(() => {}); } catch { /* ignore */ }
        }

        retry = res.status >= 500 && attempt < maxRetries;
      } else {
        return normalizeImages(data);
      }
    } catch (err) {
      if (externalSignal?.aborted) {
        result = abortedResult();
        retry = false;
      } else if (didTimeout) {
        result = { error: "Request timeout", type: "timeout" };
        retry = attempt < maxRetries;
      } else {
        result = { error: "Network error or timeout", type: "network" };
        retry = attempt < maxRetries;
      }
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener?.("abort", onExternalAbort);
    }

    lastResult = result;
    if (!retry) return result;

    await sleep(RETRY_BACKOFF_MS * (attempt + 1));
  }

  return lastResult;
}

// ── Cache/dedupe layer ──────────────────────────────────────────────────
function waitForEntry(entry, signal) {
  if (signal?.aborted) {
    if (entry.waiters === 0 && !entry.settled) {
      try { entry.controller?.abort?.(); } catch { /* ignore */ }
      if (_inflight.get(entry.key) === entry) _inflight.delete(entry.key);
    }
    return Promise.resolve(abortedResult());
  }
  entry.waiters += 1;

  return new Promise((resolve) => {
    let settled = false;
    const detach = () => signal?.removeEventListener?.("abort", onAbort);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      detach();
      entry.waiters = Math.max(0, entry.waiters - 1);
      // Last interested caller is gone → cancel the shared network request.
      if (entry.waiters === 0 && !entry.settled) {
        try { entry.controller?.abort?.(); } catch { /* ignore */ }
        if (_inflight.get(entry.key) === entry) _inflight.delete(entry.key);
      }
      resolve(abortedResult());
    };

    if (signal) signal.addEventListener?.("abort", onAbort);
    entry.promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        detach();
        entry.waiters = Math.max(0, entry.waiters - 1);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        detach();
        entry.waiters = Math.max(0, entry.waiters - 1);
        resolve({ error: "Network error or timeout", type: "network" });
      },
    );
  });
}

/**
 * Public request entry. GET requests go through cache + coalescing;
 * mutations bypass cache and invalidate affected GET keys via callers.
 */
async function request(path, options = {}) {
  if (!BASE_URL) {
    return { error: "No backend URL configured", type: "network" };
  }

  const method = (options.method || "GET").toUpperCase();
  const force = options.force === true || options.skipCache === true;

  if (method !== "GET") {
    return performRequest(path, options);
  }

  if (options.signal?.aborted) return abortedResult();

  try {
    await hydrateToken();
  } catch {
    /* ignore */
  }
  if (options.signal?.aborted) return abortedResult();

  const token = getSessionToken();
  // Never share cache across guest / different accounts.
  const identity = token ? `t:${token}` : "guest";
  const key = `${BASE_URL}|${identity}|${path}`;

  if (!force) {
    const cached = _getCache.get(key);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL_MS) {
      return cached.data;
    }
    const existing = _inflight.get(key);
    if (existing) return waitForEntry(existing, options.signal);
  }

  const controller =
    typeof AbortController !== "undefined" ? new AbortController() : null;
  const generation = cacheGeneration;
  const startedAt = Date.now();
  const entry = {
    key,
    path,
    controller,
    waiters: 0,
    settled: false,
    generation,
    startedAt,
    promise: null,
  };

  entry.promise = performRequest(path, {
    ...options,
    signal: controller?.signal,
  }).then((result) => {
    entry.settled = true;
    if (_inflight.get(key) === entry) _inflight.delete(key);
    // Cache only successful object/array results, never errors/aborts.
    if (
      result &&
      typeof result === "object" &&
      !result.error &&
      !result.errored &&
      generation === cacheGeneration
    ) {
      const prev = _getCache.get(key);
      // Never let an older in-flight request overwrite a newer cached result.
      if (!prev || !prev.startedAt || prev.startedAt <= startedAt) {
        pruneGetCache();
        _getCache.set(key, { at: Date.now(), data: result, path, startedAt });
      }
    }
    return result;
  });

  // Forced reloads always hit the network and do not replace the shared
  // in-flight entry used by non-forced callers.
  if (!force) _inflight.set(key, entry);

  return waitForEntry(entry, options.signal);
}

/* ---- Home ---- */
export async function fetchHome(options = {}) {
  const json = await request("/home", options);
  if (json && !json.error && !json.errored) return json;
  return failure({ stats: [], recent: [], articles: [] }, json);
}

/* ---- Scan session (leaf image + AI pipeline steps) ---- */
export async function fetchScanSession(options = {}) {
  const json = await request("/scan/session", options);
  if (json && !json.error && !json.errored) return json;
  return failure(emptyScanSession(), json);
}

/* ---- Latest or specific diagnosis report ---- */
export async function getResult(id = "", options = {}) {
  const path = id
    ? "/result/" + encodeURIComponent(id)
    : "/result/latest";
  const json = await request(path, options);
  if (json && !json.error && !json.errored) return json;
  return failure(emptyReport(), json);
}

/** @deprecated use getResult — kept for existing screen imports. */
export async function fetchResultReport(id = "", options = {}) {
  return getResult(id, options);
}

/* ---- History ---- */
/**
 * GET /history with optional pagination (backend max limit = 200).
 * @param {{limit?: number, offset?: number, force?: boolean, skipCache?: boolean, signal?: AbortSignal, headers?: Object}} [options]
 * @returns {Promise<{records: Array, filters: Array, total: number, limit: number, offset: number, has_more: boolean, errored?: boolean}>}
 */
export async function fetchHistory(options = {}) {
  const safeOptions = options && typeof options === "object" && !Array.isArray(options)
    ? options
    : {};
  const { limit, offset, ...requestOptions } = safeOptions;
  const params = new URLSearchParams();

  const parseNumber = (value) => {
    if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
    if (typeof value === "string" && value.trim() !== "") {
      const n = Number(value);
      return Number.isFinite(n) ? n : NaN;
    }
    return NaN;
  };
  const rawLimit = parseNumber(limit);
  if (Number.isFinite(rawLimit) && rawLimit > 0) {
    params.set("limit", String(Math.min(200, Math.max(1, Math.trunc(rawLimit)))));
  }
  const rawOffset = parseNumber(offset);
  if (Number.isFinite(rawOffset) && rawOffset >= 0) {
    params.set("offset", String(Math.max(0, Math.trunc(rawOffset))));
  }

  const query = params.toString();
  const path = query ? `/history?${query}` : "/history";
  const requestedLimit = params.has("limit") ? Number(params.get("limit")) : 100;
  const requestedOffset = params.has("offset") ? Number(params.get("offset")) : 0;

  const json = await request(path, requestOptions);
  if (json && !json.error && !json.errored) {
    const records = Array.isArray(json.records) ? json.records : [];
    const totalNum = Number(json.total);
    const total = Number.isFinite(totalNum) ? totalNum : records.length;
    const limitNum = Number(json.limit);
    const offsetNum = Number(json.offset);
    const resLimit = Number.isFinite(limitNum) && limitNum > 0 ? limitNum : requestedLimit;
    const resOffset = Number.isFinite(offsetNum) && offsetNum >= 0 ? offsetNum : requestedOffset;
    const hasMore =
      json.has_more === true ||
      json.has_more === 1 ||
      json.hasMore === true ||
      (Number.isFinite(totalNum) && totalNum > resOffset + records.length);
    return {
      ...json,
      records,
      filters: Array.isArray(json.filters) ? json.filters : [],
      total,
      limit: resLimit,
      offset: resOffset,
      has_more: hasMore,
    };
  }
  return failure(
    {
      records: [],
      filters: [],
      total: 0,
      limit: requestedLimit,
      offset: requestedOffset,
      has_more: false,
    },
    json,
  );
}

/* ---- Guides / help accordion ---- */
export async function fetchGuides(options = {}) {
  const json = await request("/guides", options);
  if (Array.isArray(json)) return json;
  if (json && !json.error && !json.errored) {
    return Array.isArray(json.guides) ? json.guides : [];
  }
  return failure([], json);
}

/* ---- Mutating actions ---- */
async function getAuthHeaders() {
  try { await hydrateToken(); } catch { /* ignore */ }
  const token = getSessionToken();
  return token ? { Authorization: "Bearer " + token } : {};
}

export async function saveRecord(id) {
  const json = await request(`/history/${encodeURIComponent(id)}/save`, {
    method: "POST",
    headers: await getAuthHeaders(),
  });
  invalidateCache(["/history", "/home", "/result/"]);
  if (json && !json.error && !json.errored) return json;
  return { ok: false, ...describeError(json, "network") };
}

export async function unsaveRecord(id) {
  const json = await request(`/history/${encodeURIComponent(id)}/unsave`, {
    method: "POST",
    headers: await getAuthHeaders(),
  });
  invalidateCache(["/history", "/home", "/result/"]);
  if (json && !json.error && !json.errored) return json;
  return { ok: false, ...describeError(json, "network") };
}

export async function analyzeImage(imageUri, base64 = "", crop = "", cropLabel = "", options = {}) {
  const json = await request("/analyze", {
    method: "POST",
    body: JSON.stringify({ imageUri, base64, crop, crop_label: cropLabel }),
    headers: await getAuthHeaders(),
    timeoutMs: 120000,
    signal: options.signal,
  });
  invalidateCache(["/home", "/history", "/scan/session", "/result/"]);
  if (json) return json;
  return failure(emptyScanSession(), null);
}

/* ---- Alerts + location ---- */
export async function fetchAlerts(options = {}) {
  const json = await request("/alerts", {
    ...options,
    method: "GET",
    headers: await getAuthHeaders(),
  });
  if (json && Array.isArray(json.alerts)) return json;
  return failure({ alerts: [], province: "" }, json);
}

export async function fetchCropPreferences(options = {}) {
  const json = await request("/user-crop-preferences", {
    ...options,
    method: "GET",
    headers: await getAuthHeaders(),
  });
  if (json && Array.isArray(json.preferences)) return json;
  return failure({ preferences: [] }, json);
}

export async function saveCropPreference(cropId, isActive) {
  const json = await request("/user-crop-preferences", {
    method: "POST",
    body: JSON.stringify({ crop_id: cropId, is_active: isActive ? 1 : 0 }),
    headers: await getAuthHeaders(),
  });
  invalidateCache(["/user-crop-preferences", "/alerts", "/home"]);
  if (json && !json.error && !json.errored) return json;
  return { ok: false, ...describeError(json, "network") };
}

export async function fetchUserLocation(options = {}) {
  const json = await request("/user-location", {
    ...options,
    method: "GET",
    headers: await getAuthHeaders(),
  });
  if (json && typeof json.province === "string") {
    return { province: json.province, provinces: json.provinces || [] };
  }
  return failure({ province: "", provinces: [] }, json);
}

export async function saveUserLocation(province) {
  const json = await request("/user-location", {
    method: "POST",
    body: JSON.stringify({ province }),
    headers: await getAuthHeaders(),
  });
  invalidateCache(["/user-location", "/alerts", "/reports", "/home"]);
  if (json && !json.error && !json.errored) return json;
  return { ok: false, ...describeError(json, "network") };
}

/* ---- Chat history (per account) ---- */
export async function fetchChatHistory(limit = 100, options = {}) {
  const json = await request(`/chat/history?limit=${limit}`, {
    ...options,
    method: "GET",
    headers: await getAuthHeaders(),
  });
  if (json && Array.isArray(json.messages)) return json;
  return failure({ messages: [] }, json);
}

export async function clearChatHistory() {
  const json = await request("/chat/history/clear", {
    method: "POST",
    body: JSON.stringify({}),
    headers: await getAuthHeaders(),
  });
  invalidateCache(["/chat/history"]);
  if (json && !json.error && !json.errored) return json;
  return { ok: false, ...describeError(json, "network") };
}

export async function chatWithAI(messages, options = {}) {
  const json = await request("/chat", {
    ...options,
    method: "POST",
    body: JSON.stringify({ messages }),
    headers: await getAuthHeaders(),
    timeoutMs: options.timeoutMs || 90000,
  });
  invalidateCache(["/chat/history"]);
  if (!json || json.error || json.errored || typeof json.content !== "string") {
    const err = describeError(json, "Network error or timeout");
    // Keep role/content fallback for legacy callers, add error flags so
    // isApiError(response) works and UI can show a retry action.
    return {
      role: "assistant",
      content:
        "Xin lỗi, tôi không thể trả lời ngay lúc này. Vui lòng thử lại sau.",
      errored: true,
      error: err.error,
      type: err.type,
      ...(err.status ? { status: err.status } : {}),
    };
  }
  return json;
}

/* ---- Báo cáo cộng đồng (GĐ4) ---- */
export async function createReport({ crop, cropId, diseaseLabel, province, ward, note, imageUrl }) {
  const json = await request("/reports", {
    method: "POST",
    body: JSON.stringify({
      crop: crop || "",
      crop_id: cropId || undefined,
      disease_label: diseaseLabel || "",
      province: province || "",
      ward: ward || "",
      note: note || "",
      image_url: imageUrl || "",
    }),
    headers: await getAuthHeaders(),
  });
  invalidateCache(["/reports", "/home", "/notifications"]);
  if (json && !json.error && !json.errored) return json;
  const err = describeError(json, "network");
  return {
    ...(json && typeof json === "object" ? json : {}),
    ...err,
    ok: false,
    message:
      (json && (json.message || json.error)) ||
      "Không kết nối được máy chủ.",
  };
}

export async function fetchReports(province = "", days = 30, options = {}) {
  const params = new URLSearchParams();
  if (province) params.set("province", province);
  params.set("days", String(days));
  const json = await request(`/reports?${params.toString()}`, {
    method: "GET",
    ...options,
  });
  if (json && !json.error && !json.errored) return { reports: json.reports || [] };
  return failure({ reports: [] }, json);
}

export async function confirmReport(id) {
  const json = await request(`/reports/${encodeURIComponent(id)}/confirm`, {
    method: "POST",
    headers: await getAuthHeaders(),
  });
  invalidateCache(["/reports", "/home"]);
  if (json && !json.error && !json.errored) return json;
  return { ok: false, ...describeError(json, "network") };
}

/* ---- Thông báo trong app (GĐ4a) ---- */
export async function fetchNotifications(limit = 50, options = {}) {
  const json = await request(`/notifications?limit=${limit}`, {
    method: "GET",
    ...options,
  });
  if (json && Array.isArray(json.notifications)) return { notifications: json.notifications };
  return failure({ notifications: [] }, json);
}

export async function fetchUnreadCount(options = {}) {
  const json = await request("/notifications/unread-count", {
    method: "GET",
    ...options,
  });
  if (json && !json.error && !json.errored && Number.isFinite(Number(json.unread))) {
    return { unread: Number(json.unread) || 0 };
  }
  return failure({ unread: 0 }, json);
}

export async function markNotificationsRead(id = "") {
  const json = await request("/notifications/read", {
    method: "POST",
    body: JSON.stringify(id ? { id } : {}),
    headers: await getAuthHeaders(),
  });
  invalidateCache(["/notifications"]);
  if (json && !json.error && !json.errored) return json;
  return { ok: false, ...describeError(json, "network") };
}

export { normalizeImageUrl, clearApiCache };

export default {
  fetchHome,
  fetchScanSession,
  getResult,
  fetchResultReport,
  fetchHistory,
  fetchGuides,
  saveRecord,
  unsaveRecord,
  analyzeImage,
  chatWithAI,
  fetchChatHistory,
  clearChatHistory,
  fetchAlerts,
  fetchCropPreferences,
  saveCropPreference,
  fetchUserLocation,
  saveUserLocation,
  createReport,
  fetchReports,
  confirmReport,
  fetchNotifications,
  fetchUnreadCount,
  markNotificationsRead,
  isApiError,
  getApiError,
  clearApiCache,
};
