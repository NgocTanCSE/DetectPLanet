/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../api/client';

/**
 * Tải dữ liệu GET và tự huỷ kết quả cũ khi tham số đổi.
 * Trả về { data, loading, error, reload, setData }.
 */
export function useApi(path, query, { enabled = true } = {}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState(null);
  const seq = useRef(0);
  const abortRef = useRef(null);
  const mountedRef = useRef(true);
  const key = JSON.stringify(query || {});

  const load = useCallback(
    async (silent = false) => {
      if (!enabled || !mountedRef.current) return;
      if (abortRef.current) abortRef.current.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const id = ++seq.current;
      if (!silent && mountedRef.current) setLoading(true);
      if (mountedRef.current) setError(null);
      try {
        const result = await api.get(path, query, { signal: controller.signal });
        if (mountedRef.current && id === seq.current) setData(result);
      } catch (err) {
        if (err && err.cancelled) return;
        if (mountedRef.current && id === seq.current) {
          setError({ message: errorMessage(err), status: err.status });
        }
      } finally {
        if (mountedRef.current && id === seq.current) setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [path, key, enabled],
  );

  useEffect(() => {
    mountedRef.current = true;
    load();
    return () => {
      mountedRef.current = false;
      if (abortRef.current) abortRef.current.abort();
    };
  }, [load]);

  return { data, loading, error, reload: load, setData };
}

/** Giá trị trễ để tránh gọi API mỗi lần gõ phím. */
export function useDebounced(value, delay = 400) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

/** State kéo-để-làm-mới dùng chung, không xoá dữ liệu cũ. */
export function useRefresh(reload) {
  const [refreshing, setRefreshing] = useState(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const onRefresh = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    if (mountedRef.current) setRefreshing(true);
    try {
      await reload(true);
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setRefreshing(false);
    }
  }, [reload]);
  return { refreshing, onRefresh };
}
