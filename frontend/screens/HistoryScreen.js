/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * HistoryScreen — DetectPlanet Scan History (Field Log + Scan Stats)
 *
 * Clean field-log style list. Search input has no icon prefix.
 * Filter pills are text-only. The health summary banner is replaced
 * with a plain text-based statistics block (Scan Stats feature)
 * instead of the old segmented SVG bar.
 */
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { View, Text, Image, TouchableOpacity, ScrollView, FlatList, StyleSheet, Linking, RefreshControl, ActivityIndicator } from 'react-native';
import { colors, typography, spacing } from '../utils/theme';
import Icon from '../icons';
import { BOTTOM_NAV_HEIGHT } from '../components/layout/BottomNav';
import { fetchHistory, isApiError } from '../services/api';
import { Pill, Badge, EmptyState, Card, Input, ScreenHeader, Button } from '../components';
import { FadeInView } from '../components/motion';

const PAGE_SIZE = 100;

function mergeUniqueRecords(prev, incoming) {
  const seen = new Set(
    prev.map((r, i) => (r && r.id != null ? String(r.id) : `idx-${i}`)),
  );
  const next = [...prev];
  let changed = false;
  (incoming || []).forEach((r) => {
    const key = r && r.id != null ? String(r.id) : null;
    if (key) {
      if (seen.has(key)) return;
      seen.add(key);
    }
    next.push(r);
    changed = true;
  });
  return changed ? next : prev;
}

const severityMap = {
  danger: { label: 'Nguy hiểm', severity: 'danger' },
  warning: { label: 'Cần chú ý', severity: 'warning' },
  healthy: { label: 'Cây khỏe', severity: 'healthy' },
};

const HistoryRecord = React.memo(({ record, onPress }) => {
  const sev = severityMap[record.severity] || severityMap.healthy;
  return (
    <View style={styles.recordWrapper}>
      <TouchableOpacity
        activeOpacity={0.9}
        accessibilityRole="button"
        accessibilityLabel={`${record.cropLabel || 'Mẫu lá'} — ${record.title || 'Chưa rõ bệnh'}, ${sev.label}, độ tin cậy ${record.confidence}%`}
        onPress={onPress}
        style={styles.record}>
        <View style={styles.recordImgWrap}>
          {record.image ? (
            <Image
              source={{ uri: record.image }}
              style={styles.recordImg}
              resizeMode="cover"
              onError={(e) => console.warn('History image error:', e.nativeEvent?.error)}
            />
          ) : (
            <View style={[styles.recordImg, styles.recordImgEmpty]}>
              <Icon name="document_scanner" size={18} color={colors.muted} />
            </View>
          )}
        </View>
        <View style={{ flex: 1, minWidth: 0, paddingLeft: 10 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 }}>
            <Badge severity={sev.severity}>{sev.label}</Badge>
            <Text style={[typography.body.md, { color: colors.primary, fontWeight: '700' }]}>
              {record.confidence != null ? `${record.confidence}%` : ''}
            </Text>
          </View>
          <Text
            style={[typography.body.md, { color: colors['on-surface'], fontWeight: '600' }]}
            numberOfLines={1}>
            {record.cropLabel || 'Mẫu lá'} — {record.title || 'Chưa rõ bệnh'}
          </Text>
          <Text style={[typography.body.sm, { color: colors.muted, marginTop: 2 }]}>
            {record.time || ''}
          </Text>
        </View>
      </TouchableOpacity>
    </View>
  );
});

const HistoryScreen = ({ navigation }) => {
  const [search, setSearch] = useState('');
  const [activeFilter, setActiveFilter] = useState('all');
  const [records, setRecords] = useState([]);
  const [filters, setFilters] = useState([{ key: 'all', label: 'Tất cả' }]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const mountedRef = useRef(true);
  const nextOffsetRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const moreControllerRef = useRef(null);

  useEffect(() => () => {
    mountedRef.current = false;
    if (moreControllerRef.current) moreControllerRef.current.abort();
  }, []);

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    // Huỷ load-more (nếu đang chạy) và reset về trang 0.
    if (moreControllerRef.current) moreControllerRef.current.abort();
    loadingMoreRef.current = false;
    setLoadingMore(false);
    setLoadMoreError('');
    nextOffsetRef.current = 0;

    const load = async () => {
      setLoading(true);
      setError('');
      try {
        const d = await fetchHistory({
          limit: PAGE_SIZE,
          offset: 0,
          force: reloadKey > 0,
          signal: controller.signal,
        });
        if (!alive || controller.signal.aborted) return;
        if (isApiError(d)) {
          if (d.type === 'aborted') return;
          setRecords([]);
          setTotal(0);
          setHasMore(false);
          setError('Không thể tải lịch sử quét. Vui lòng kiểm tra kết nối.');
          return;
        }
        const list = Array.isArray(d.records) ? d.records : [];
        setRecords(list);
        // Trang đầu offset 0 → con trỏ kế tiếp = số bản ghi đã nhận.
        nextOffsetRef.current = list.length;
        setTotal(Number.isFinite(Number(d.total)) ? Number(d.total) : list.length);
        setHasMore(d.has_more === true && list.length > 0);
        if (Array.isArray(d.filters) && d.filters.length > 0) {
          // API có thể trả về nhiều filter cùng key (mỗi bản ghi một dòng) —
          // lọc trùng để React không cảnh báo "two children with the same key".
          const seen = new Set();
          const unique = [];
          d.filters.forEach((f) => {
            if (!f || !f.key || seen.has(f.key)) return;
            seen.add(f.key);
            unique.push({ key: f.key, label: f.label });
          });
          setFilters(unique);
        }
      } catch {
        if (alive && !controller.signal.aborted) {
          setRecords([]);
          setTotal(0);
          setHasMore(false);
          setError('Không thể tải lịch sử quét. Vui lòng kiểm tra kết nối.');
        }
      } finally {
        if (alive && !controller.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    };
    load();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [reloadKey]);

  const loadMore = useCallback(async () => {
    if (loading || loadingMoreRef.current || error || refreshing || !hasMore) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setLoadMoreError('');
    const controller = new AbortController();
    moreControllerRef.current = controller;
    try {
      const d = await fetchHistory({
        limit: PAGE_SIZE,
        offset: nextOffsetRef.current,
        force: true, // trang mới: tránh cache 20s trả dữ liệu cũ
        signal: controller.signal,
      });
      if (!mountedRef.current || controller.signal.aborted) return;
      if (isApiError(d)) {
        if (d.type === 'aborted') return;
        setLoadMoreError('Không tải thêm được lịch sử. Vui lòng thử lại.');
        return;
      }
      const list = Array.isArray(d.records) ? d.records : [];
      // Tăng theo số bản ghi thực nhận (an toàn cả khi server trả lại trang cũ).
      nextOffsetRef.current += list.length;
      setRecords((prev) => mergeUniqueRecords(prev, list));
      setTotal((prevTotal) => (Number.isFinite(Number(d.total)) ? Number(d.total) : prevTotal));
      setHasMore(d.has_more === true && list.length > 0);
    } catch {
      if (!mountedRef.current || controller.signal.aborted) return;
      setLoadMoreError('Không tải thêm được lịch sử. Vui lòng thử lại.');
    } finally {
      if (moreControllerRef.current === controller) moreControllerRef.current = null;
      loadingMoreRef.current = false;
      if (mountedRef.current) setLoadingMore(false);
    }
  }, [loading, error, refreshing, hasMore]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    setReloadKey((k) => k + 1);
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return records.filter((r) => {
      const haystack = [r.cropLabel, r.title, r.time, r.crop]
        .filter((v) => v != null)
        .map((v) => String(v).toLowerCase());
      const matchesSearch = !q || haystack.some((v) => v.includes(q));
      if (!matchesSearch) return false;
      if (activeFilter === 'all') return true;
      if (activeFilter === 'danger') return r.severity === 'danger';
      return r.crop === activeFilter;
    });
  }, [search, activeFilter, records]);

  const hasLocalFilter = !!search.trim() || activeFilter !== 'all';
  const activeFilterLabel = useMemo(() => {
    const f = filters.find((x) => x.key === activeFilter);
    return f ? f.label : '';
  }, [filters, activeFilter]);

  const autoLoadMore = useCallback(() => {
    // Chỉ tự tải thêm khi đang xem toàn bộ danh sách; lúc search/filter,
    // người dùng chủ động bấm "Tải thêm" để tránh loop tải hết các trang.
    if (hasLocalFilter) return;
    loadMore();
  }, [hasLocalFilter, loadMore]);

  const healthSummary = useMemo(() => {
    const healthy = records.filter((r) => r.severity === 'healthy').length;
    const warning = records.filter((r) => r.severity === 'warning').length;
    const danger = records.filter((r) => r.severity === 'danger').length;
    const total = healthy + warning + danger;
    if (total === 0) {
      return { healthy: 0, warning: 0, danger: 0, total: 0 };
    }
    return { healthy, warning, danger, total };
  }, [records]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <FadeInView translateY={6} duration={200}>
        <ScreenHeader
          title="Lịch sử quét"
          subtitle={loading ? 'Đang tải...' : error ? 'Không tải được dữ liệu' : `${total > 0 ? total : records.length} mẫu lá đã quét`}
          onBack={() => navigation?.navigate?.('home')}
          right={
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Mở cài đặt hệ thống của thiết bị"
              accessibilityHint="Mở cài đặt quyền ứng dụng và hệ thống"
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              onPress={() => Linking.openSettings()}
              style={{ padding: 6 }}>
              <Icon name="settings" size={18} color={colors.muted} />
            </TouchableOpacity>
          }
        />
      </FadeInView>

      <FlatList
        data={loading || error ? [] : filtered}
        keyExtractor={(r, i) => String(r.id != null ? r.id : i)}
        renderItem={({ item }) => (
          <HistoryRecord
            record={item}
            onPress={() => navigation?.navigate?.('result', { scanId: item.id })}
          />
        )}
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={9}
        onEndReached={autoLoadMore}
        onEndReachedThreshold={0.3}
        removeClippedSubviews
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.primary}
          />
        }
        contentContainerStyle={{
          paddingTop: spacing['space-md'],
          paddingBottom: BOTTOM_NAV_HEIGHT + spacing['space-xl'],
          paddingHorizontal: spacing.gutter,
        }}
        ListHeaderComponent={(
          <FadeInView style={{ gap: 12 }} translateY={8} duration={220}>
            {/* Search input — no search icon prefix */}
            <Input
              placeholder="Tìm theo cây trồng, tên bệnh hoặc ngày..."
              placeholderTextColor={colors.muted}
              value={search}
              onChangeText={setSearch}
              accessibilityLabel="Tìm kiếm lịch sử quét"
              style={styles.searchInput}
            />

            {/* Filter pills — text only, no icons */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 8, paddingVertical: 2 }}>
              {filters.map((p) => {
                const active = activeFilter === p.key;
                return (
                  <Pill
                    key={p.key}
                    label={p.label}
                    active={active}
                    onPress={() => setActiveFilter(p.key)}
                    style={styles.pill}
                  />
                );
              })}
            </ScrollView>

            {/* Summary info banner */}
            {!loading && !error ? (
              <View style={styles.logSummaryRow}>
                <Text style={[typography.body.sm, { color: colors.muted }]}>
                  Hiển thị {filtered.length} trong {records.length} mẫu đã tải{total > records.length ? ` / tổng ${total}` : ''}
                </Text>
                {hasLocalFilter ? (
                  <Text style={[typography.body.sm, { color: colors['on-surface-variant'], marginTop: 2 }]}>
                    Đang lọc: {activeFilter !== 'all' ? activeFilterLabel || activeFilter : 'tất cả cây trồng'}
                    {search.trim() ? ` · từ khoá “${search.trim()}”` : ''} (trên {records.length} mẫu đã tải)
                  </Text>
                ) : null}
              </View>
            ) : null}

            {/* Scan Stats Summary — plain text, no segmented bar */}
            {!loading && !error && records.length > 0 ? (
              <Card style={styles.statsSummary} padding={14}>
                <Text style={[typography.body.md, { color: colors['on-surface'], fontWeight: '600', marginBottom: hasMore ? 2 : 8 }]}>
                  Thống kê tổng quan
                </Text>
                {hasMore && total > records.length ? (
                  <Text style={[typography.body.sm, { color: colors.muted, marginBottom: 8 }]}>
                    Tính trên {records.length}/{total} mẫu đã tải
                  </Text>
                ) : null}
                <View style={{ gap: 6 }}>
                  <View style={styles.statRow}>
                    <Text style={[typography.body.sm, { color: colors.muted }]}>Tổng số mẫu</Text>
                    <Text style={[typography.body.md, { color: colors['on-surface'], fontWeight: '700' }]}>
                      {healthSummary.total}
                    </Text>
                  </View>
                  <View style={styles.statRow}>
                    <Text style={[typography.body.sm, { color: colors.muted }]}>Cây khỏe</Text>
                    <Text style={[typography.body.md, { color: colors['status-healthy'], fontWeight: '700' }]}>
                      {healthSummary.healthy}
                    </Text>
                  </View>
                  <View style={styles.statRow}>
                    <Text style={[typography.body.sm, { color: colors.muted }]}>Cần chú ý</Text>
                    <Text style={[typography.body.md, { color: colors['status-warning'], fontWeight: '700' }]}>
                      {healthSummary.warning}
                    </Text>
                  </View>
                  <View style={styles.statRow}>
                    <Text style={[typography.body.sm, { color: colors.muted }]}>Nguy hiểm</Text>
                    <Text style={[typography.body.md, { color: colors['status-danger'], fontWeight: '700' }]}>
                      {healthSummary.danger}
                    </Text>
                  </View>
                </View>
              </Card>
            ) : null}
          </FadeInView>
        )}
        ListEmptyComponent={(
          <View style={{ gap: 10 }}>
            {loading ? (
              [0, 1, 2].map((i) => (
                <View key={i} style={styles.skeletonRow} />
              ))
            ) : error ? (
              <View style={{ gap: 8 }}>
                <EmptyState message={error} />
                <Button variant="outline" onPress={() => setReloadKey((k) => k + 1)}>Thử lại</Button>
              </View>
            ) : (
              <EmptyState
                message={search.trim() || activeFilter !== 'all' ? 'Không tìm thấy mẫu quét phù hợp.' : 'Chưa có mẫu quét nào.'}
                subMessage={!search.trim() && activeFilter === 'all' ? 'Quét mẫu lá đầu tiên để bắt đầu lịch sử.' : undefined}
              />
            )}
          </View>
        )}
        ListFooterComponent={!loading && !error && records.length > 0 ? (
          <View style={styles.footerBox}>
            {loadingMore ? (
              <View style={styles.footerRow}>
                <ActivityIndicator size="small" color={colors.primary} />
                <Text style={[typography.body.sm, { color: colors.muted }]}>Đang tải thêm...</Text>
              </View>
            ) : loadMoreError ? (
              <View style={{ gap: 8, alignItems: 'center' }}>
                <Text style={[typography.body.sm, { color: colors['status-danger'], textAlign: 'center' }]}>
                  {loadMoreError}
                </Text>
                <Button variant="outline" onPress={loadMore} accessibilityLabel="Thử tải thêm lịch sử">
                  Thử lại
                </Button>
              </View>
            ) : hasMore ? (
              <Button variant="outline" onPress={loadMore} accessibilityLabel="Tải thêm mẫu quét">
                Tải thêm
              </Button>
            ) : (
              <Text style={[typography.body.sm, { color: colors.muted, textAlign: 'center' }]}>
                Đã hiển thị tất cả {total > 0 ? total : records.length} mẫu
              </Text>
            )}
          </View>
        ) : null}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  searchInput: {
    marginBottom: 8,
  },
  pill: {
    minHeight: 44,
  },
  skeletonRow: {
    height: 92,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.outline,
    backgroundColor: colors['surface-container-low'],
  },
  logSummaryRow: {
    paddingHorizontal: 2,
  },
  statsSummary: {
    marginBottom: 4,
  },
  statRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 5,
  },
  recordWrapper: {
    marginBottom: 10,
  },
  record: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors['surface-container-low'],
    borderRadius: 8,
    padding: 10,
    gap: 10,
  },
  recordImgWrap: {
    position: 'relative',
    width: 72,
    height: 72,
    borderRadius: 6,
    overflow: 'hidden',
    backgroundColor: colors['surface-container-low'],
    flexShrink: 0,
  },
  recordImg: { width: '100%', height: '100%' },
  recordImgEmpty: { alignItems: 'center', justifyContent: 'center' },
  footerBox: {
    paddingTop: 6,
    paddingBottom: 4,
    alignItems: 'center',
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
});

export default HistoryScreen;
