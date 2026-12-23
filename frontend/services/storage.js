/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Report Storage Adapter (API-backed)
 *
 * Delegates to the backend API so saved/unsaved state is account-scoped:
 *   - getSavedReports()   →  GET /history  (returns saved subset)
 *   - saveReport(id)      →  POST /history/{id}/save    (api.saveRecord)
 *   - unsaveReport(id)    →  POST /history/{id}/unsave  (api.unsaveRecord)
 *   - isReportSaved(id)   →  async check against cached /history response
 *
 * A small in-memory cache (short TTL + in-flight dedupe) of the most recent
 * /history pages is kept so Home + isReportSaved() share requests instead of
 * hammering the endpoint. Invalidated on save/unsave and on any auth change.
 */
import { fetchHistory, saveRecord, unsaveRecord } from './api';
import { onAuthStateChanged, getSessionToken, hydrateToken } from './auth';

// Cache of the most recent history response (saved subset only).
let _historyCache = null;
let _cacheAt = 0;
let _cacheIdentity = null;
let _cacheStartedAt = 0;
let _cacheGeneration = 0;
let _inflight = null;
const CACHE_TTL_MS = 15000;
// /history backend default limit=100, max limit=200. Page through until
// has_more=false (safe cap) so saved records outside the first page are found.
const SAVED_HISTORY_PAGE_LIMIT = 200;
const SAVED_HISTORY_MAX_PAGES = 5;

function currentIdentity() {
  return getSessionToken() || 'guest';
}

function cachedForCurrentUser() {
  return _historyCache && _cacheIdentity === currentIdentity() ? _historyCache : null;
}

/**
 * Clear the module cache (called on auth change, save/unsave).
 */
export function clearHistoryCache() {
  _historyCache = null;
  _cacheAt = 0;
  _cacheIdentity = null;
  _cacheStartedAt = 0;
  _cacheGeneration += 1;
  _inflight = null;
}

// Drop cached data on ANY auth change (guest→user, user→guest, account switch)
// so saved reports can never leak between identities.
onAuthStateChanged(() => {
  clearHistoryCache();
});

/**
 * Fetch the user's saved reports from the backend.
 * Uses a short-lived cache (per token identity) / in-flight dedupe unless
 * `force` is true.
 * @param {{force?: boolean, signal?: AbortSignal}} [options]
 * @returns {Promise<SavedReportRef[]>}
 */
export async function getSavedReports({ force = false, signal } = {}) {
  try { await hydrateToken(); } catch { /* ignore */ }
  const identity = currentIdentity();
  const cached = cachedForCurrentUser();
  if (signal && signal.aborted) return cached || [];
  if (!force && cached && Date.now() - _cacheAt < CACHE_TTL_MS) {
    return cached;
  }
  if (!force && _inflight) return _inflight;

  const generation = _cacheGeneration;
  const startedAt = Date.now();
  const run = (async () => {
    try {
      const saved = [];
      let offset = 0;
      let failed = false;
      let firstPageError = false;

      for (let page = 0; page < SAVED_HISTORY_MAX_PAGES; page++) {
        const data = await fetchHistory({
          limit: SAVED_HISTORY_PAGE_LIMIT,
          offset,
          force,
          signal,
        });
        if (data && (data.errored || data.type === 'aborted')) {
          failed = true;
          if (page === 0) firstPageError = true;
          break;
        }
        const records = (data && Array.isArray(data.records)) ? data.records : [];
        for (const r of records) {
          if (r && r.is_saved) saved.push(r);
        }
        const hasMore =
          data && (data.has_more === true ||
            (typeof data.total === 'number' && data.total > offset + records.length));
        if (!hasMore || records.length === 0) break;
        offset += records.length;
      }

      if (failed) {
        // First-page failure keeps the previous cache; later-page failure
        // returns the partial list without caching it (next call retries).
        return firstPageError ? (cachedForCurrentUser() || []) : saved;
      }

      if (
        generation === _cacheGeneration &&
        identity === currentIdentity() &&
        startedAt >= _cacheStartedAt
      ) {
        _historyCache = saved;
        _cacheAt = Date.now();
        _cacheIdentity = identity;
        _cacheStartedAt = startedAt;
      }
      return saved;
    } catch {
      return cachedForCurrentUser() || [];
    }
  })();

  let tracked;
  tracked = run.then(
    (value) => {
      if (_inflight === tracked) _inflight = null;
      return value;
    },
    (err) => {
      if (_inflight === tracked) _inflight = null;
      throw err;
    },
  );
  if (!force) _inflight = tracked;
  return tracked;
}

/**
 * Save a report to the backend (POST /history/{id}/save).
 * @param {string|Object} report
 * @returns {Promise<{ok?: boolean, error?: string}>}
 */
export async function saveReport(report) {
  const id = typeof report === 'string' ? report : report && report.id;
  if (!id) return { ok: false, error: 'missing id' };
  try {
    const result = await saveRecord(id);
    clearHistoryCache();
    return result;
  } catch (e) {
    return { ok: false, error: e?.message || 'network' };
  }
}

/**
 * Remove a saved report from the backend (POST /history/{id}/unsave).
 * @param {string} reportId
 * @returns {Promise<{ok?: boolean, error?: string}>}
 */
export async function unsaveReport(reportId) {
  try {
    const result = await unsaveRecord(reportId);
    clearHistoryCache();
    return result;
  } catch (e) {
    return { ok: false, error: e?.message || 'network' };
  }
}

/**
 * Check whether a report is currently saved, using the in-memory cache when
 * available to avoid an extra network round-trip. Always returns a Promise.
 * @param {string} reportId
 * @returns {Promise<boolean>}
 */
export async function isReportSaved(reportId) {
  const cached = cachedForCurrentUser();
  if (cached && Date.now() - _cacheAt < CACHE_TTL_MS) {
    return cached.some((r) => r && r.id === reportId);
  }
  if (!_inflight) await getSavedReports();
  else await _inflight;
  return (cachedForCurrentUser() || []).some((r) => r && r.id === reportId);
}

export default {
  getSavedReports,
  saveReport,
  unsaveReport,
  isReportSaved,
  clearHistoryCache,
};
