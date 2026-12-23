/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Chuẩn hoá payload lưu báo cáo AI đúng allowlist của
 * AdminAiController::save (report/summary/highlights/actions + metrics).
 * Không gửi key lạ hoặc metrics vượt giới hạn.
 */
const LEVELS = ['info', 'warning', 'danger'];
const PRIORITIES = ['high', 'medium', 'low'];
const METRIC_KEYS = ['period', 'users', 'scans', 'alerts', 'community', 'official', 'notifications'];
const MAX_METRICS_BYTES = 250000;

function cleanItem(item, kind) {
  const isAction = kind === 'action';
  if (typeof item === 'string') {
    return isAction
      ? { title: item.slice(0, 200), detail: '', priority: 'medium' }
      : { title: item.slice(0, 200), detail: '', level: 'info' };
  }
  const obj = item && typeof item === 'object' ? item : {};
  const title = String(obj.title || '').slice(0, 200);
  const detail = String(obj.detail || '').slice(0, 800);
  if (isAction) {
    const priority = PRIORITIES.includes(obj.priority) ? obj.priority : 'medium';
    return { title, detail, priority };
  }
  const level = LEVELS.includes(obj.level) ? obj.level : 'info';
  return { title, detail, level };
}

export function cleanReportForSave(report) {
  const src = report && typeof report === 'object' ? report : {};
  const highlights = Array.isArray(src.highlights) ? src.highlights : [];
  const actions = Array.isArray(src.actions) ? src.actions : [];
  return {
    summary: String(src.summary || '').slice(0, 4000),
    highlights: highlights.slice(0, 10).map((item) => cleanItem(item, 'highlight')),
    actions: actions.slice(0, 10).map((item) => cleanItem(item, 'action')),
  };
}

export function cleanMetricsForSave(metrics) {
  if (!metrics || typeof metrics !== 'object') return {};
  const out = {};
  METRIC_KEYS.forEach((key) => {
    if (metrics[key] !== undefined) out[key] = metrics[key];
  });
  try {
    if (JSON.stringify(out).length > MAX_METRICS_BYTES) return {};
  } catch {
    return {};
  }
  return out;
}

export function buildReportSavePayload(ai) {
  return {
    from: String(ai?.from || '').slice(0, 10),
    to: String(ai?.to || '').slice(0, 10),
    report: cleanReportForSave(ai?.report),
    metrics: cleanMetricsForSave(ai?.metrics),
    model: String(ai?.model || '').slice(0, 128),
  };
}
