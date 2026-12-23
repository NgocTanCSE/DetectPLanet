/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * NotificationsScreen — Thông báo trong app (GĐ4a)
 *
 * Không dùng push/FCM: màn này + badge ở Trang chủ là đủ cho bản 4a.
 * Người dùng bấm vào thông báo → đánh dấu đã đọc và mở màn Cảnh báo.
 * Danh sách dùng FlatList để tối ưu hiệu năng.
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  RefreshControl,
} from 'react-native';
import { colors, typography, spacing } from '../utils/theme';
import { BOTTOM_NAV_HEIGHT } from '../components/layout/BottomNav';
import Icon from '../icons';
import { Card, Badge, Button, EmptyState, ScreenHeader } from '../components';
import { FadeInView } from '../components/motion';
import { fetchNotifications, markNotificationsRead, isApiError } from '../services/api';

function formatDateTime(value) {
  if (!value) return '';
  const d = new Date(String(value).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return String(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const TYPE_META = {
  alert:   { icon: 'warning', color: colors['on-warning-bg'], bg: colors['warning-bg'] },
  warning: { icon: 'warning', color: colors['on-warning-bg'], bg: colors['warning-bg'] },
  success: { icon: 'check_circle', color: colors.primary, bg: colors['primary-fixed'] },
  error:   { icon: 'error', color: colors['on-error-container'], bg: colors['error-container'] },
  info:    { icon: 'notifications', color: colors['on-surface-variant'], bg: colors['surface-container-high'] },
};

const NotificationRow = React.memo(({ item: n, onOpen }) => {
  const meta = TYPE_META[n.type] || TYPE_META.info;
  return (
    <Card
      padding={14}
      onPress={() => onOpen(n)}
      accessibilityRole="button"
      accessibilityLabel={`${n.isRead ? '' : 'Chưa đọc. '}${n.title || 'Thông báo'}`}
      style={[styles.card, !n.isRead && styles.unread]}>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <View style={[styles.iconWrap, { backgroundColor: meta.bg }]}>
          <Icon name={meta.icon} size={18} color={meta.color} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 3 }}>
            <Text
              style={[typography.body.md, { color: colors['on-surface'], fontWeight: '700', flex: 1 }]}
              numberOfLines={2}>
              {n.title}
            </Text>
            {!n.isRead ? <Badge color={colors.primary} bgColor={colors['primary-fixed']}>Mới</Badge> : null}
          </View>
          <Text style={[typography.body.md, { color: colors['on-surface-variant'], lineHeight: 20 }]}>
            {n.body}
          </Text>
          <Text style={[typography.body.sm, { color: colors.muted, marginTop: 6 }]}>
            {formatDateTime(n.createdAt)}
          </Text>
        </View>
      </View>
    </Card>
  );
});

const NotificationsScreen = ({ navigation }) => {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const controllerRef = useRef(null);

  const load = async (force = false) => {
    if (controllerRef.current) controllerRef.current.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      setError('');
      const data = await fetchNotifications(50, { force, signal: controller.signal });
      if (controller.signal.aborted) return;
      if (isApiError(data)) {
        if (data.type === 'aborted') return;
        setItems([]);
        setError(
          data.status === 401
            ? 'Vui lòng đăng nhập để xem thông báo.'
            : 'Không thể tải thông báo. Vui lòng kiểm tra kết nối.'
        );
        return;
      }
      setItems(data.notifications || []);
    } catch {
      if (controller.signal.aborted) return;
      setError('Không thể tải thông báo. Vui lòng kiểm tra kết nối.');
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  };

  useEffect(() => {
    load(false);
    return () => {
      if (controllerRef.current) controllerRef.current.abort();
    };
  }, []);

  const open = useCallback((item) => {
    if (!item.isRead) {
      setItems((prev) => prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n)));
      markNotificationsRead(item.id).catch(() => {});
    }
    navigation?.navigate?.('alerts');
  }, [navigation]);

  const readAll = async () => {
    setItems((prev) => prev.map((n) => ({ ...n, isRead: true })));
    try {
      await markNotificationsRead();
    } catch {
      /* im lặng — badge sẽ tự cập nhật lần sau */
    }
  };

  const unread = items.filter((n) => !n.isRead).length;

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <FadeInView translateY={6} duration={200}>
        <ScreenHeader
          title="Thông báo"
          subtitle={unread > 0 ? `${unread} thông báo chưa đọc` : 'Bạn đã xem hết thông báo'}
          onBack={() => navigation?.navigate?.('home')}
        />
      </FadeInView>

      <FlatList
        data={loading || error ? [] : items}
        keyExtractor={(n, i) => String(n.id != null ? n.id : i)}
        renderItem={({ item }) => <NotificationRow item={item} onOpen={open} />}
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={9}
        removeClippedSubviews
        ItemSeparatorComponent={() => <View style={{ height: 10 }} />}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => { setRefreshing(true); load(true); }}
            tintColor={colors.primary}
          />
        }
        contentContainerStyle={{
          paddingTop: spacing['space-md'],
          paddingBottom: BOTTOM_NAV_HEIGHT + spacing['space-xl'],
          paddingHorizontal: spacing.gutter,
        }}
        ListHeaderComponent={unread > 0 ? (
          <FadeInView translateY={6} duration={200} style={{ alignSelf: 'flex-start', marginBottom: 10 }}>
            <Button
              variant="outline"
              onPress={readAll}
              iconName="check_circle">
              Đọc tất cả
            </Button>
          </FadeInView>
        ) : null}
        ListEmptyComponent={(
          <View style={{ gap: 10 }}>
            {loading ? (
              [0, 1, 2].map((i) => (
                <View key={i} style={styles.skeletonCard} />
              ))
            ) : error ? (
              <View style={{ gap: 8 }}>
                <EmptyState message={error} />
                <Button variant="outline" onPress={() => { setLoading(true); load(true); }}>Thử lại</Button>
              </View>
            ) : (
              <EmptyState
                message="Chưa có thông báo nào."
                subMessage="Khi có cảnh báo cộng đồng tại khu vực bạn theo dõi, thông báo sẽ xuất hiện ở đây."
              />
            )}
          </View>
        )}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.outline,
  },
  unread: {
    borderColor: colors.primary,
    backgroundColor: colors['primary-fixed'],
  },
  iconWrap: {
    width: 36,
    height: 36,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  skeletonCard: {
    height: 96,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.outline,
    backgroundColor: colors['surface-container-low'],
  },
});

export default NotificationsScreen;
