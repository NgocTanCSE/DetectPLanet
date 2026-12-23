/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { memo, useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useApi, useRefresh } from '../hooks/useApi';
import Icon from '../icons';
import { colors, font, radius } from '../theme';
import {
  Badge,
  Button,
  Card,
  Divider,
  ErrorBox,
  InlineLoading,
  KeyValue,
  ListScreen,
  Loading,
  ModalSheet,
  Pagination,
  Row,
  Tabs,
} from '../components/UI';
import {
  fmtDateTime,
  timeAgo,
} from '../utils/format';

const ACTION_TABS = [
  { key: 'all', label: 'Tất cả' },
  { key: 'admin.user.update', label: 'Sửa người dùng' },
  { key: 'admin.user.suspend', label: 'Khoá người dùng' },
  { key: 'admin.user.unsuspend', label: 'Mở khoá người dùng' },
  { key: 'admin.user.delete', label: 'Xoá người dùng' },
  { key: 'admin.user.restore', label: 'Khôi phục người dùng' },
  { key: 'admin.scan.delete', label: 'Xoá quét' },
  { key: 'admin.scan.restore', label: 'Khôi phục quét' },
  { key: 'admin.guide.create', label: 'Tạo cẩm nang' },
  { key: 'admin.guide.update', label: 'Sửa cẩm nang' },
  { key: 'admin.guide.delete', label: 'Xoá cẩm nang' },
  { key: 'admin.guide.section.create', label: 'Thêm mục cẩm nang' },
  { key: 'admin.guide.section.update', label: 'Sửa mục cẩm nang' },
  { key: 'admin.guide.section.delete', label: 'Xoá mục cẩm nang' },
  { key: 'admin.guide.section.reorder', label: 'Sắp xếp mục cẩm nang' },
  { key: 'admin.alert.create', label: 'Tạo cảnh báo' },
  { key: 'admin.alert.update', label: 'Sửa cảnh báo' },
  { key: 'admin.alert.toggle', label: 'Bật/tắt cảnh báo' },
  { key: 'admin.alert.delete', label: 'Xoá cảnh báo' },
  { key: 'admin.report.verify', label: 'Xác minh báo cáo' },
  { key: 'admin.report.reject', label: 'Từ chối báo cáo' },
  { key: 'admin.ingest.approve', label: 'Duyệt tin chính thức' },
  { key: 'admin.ingest.reject', label: 'Từ chối tin chính thức' },
  { key: 'admin.ingest.fetch', label: 'Nhập từ đường dẫn' },
  { key: 'admin.ingest.manual', label: 'Nhập tay tin chính thức' },
  { key: 'admin.broadcast.create', label: 'Gửi thông báo hàng loạt' },
  { key: 'admin.report.ai_create', label: 'Tạo báo cáo AI' },
  { key: 'admin.report.ai_save', label: 'Lưu báo cáo AI' },
];

const TABLE_TABS = [
  { key: 'all', label: 'Tất cả bảng' },
  { key: 'users', label: 'Người dùng' },
  { key: 'scans', label: 'Lượt quét' },
  { key: 'guides', label: 'Cẩm nang' },
  { key: 'guide_sections', label: 'Mục cẩm nang' },
  { key: 'crop_disease_alerts', label: 'Cảnh báo dịch bệnh' },
  { key: 'disease_reports', label: 'Báo cáo cộng đồng' },
  { key: 'official_ingest', label: 'Tin chính thức' },
  { key: 'notifications', label: 'Thông báo' },
  { key: 'admin_reports', label: 'Báo cáo AI' },
  { key: 'notification_broadcasts', label: 'Lần gửi thông báo' },
];

// Nhóm hành động hay dùng hiển thị dạng tab; các hành động còn lại chọn trong “Khác…”.
const PRIMARY_ACTION_KEYS = [
  'all',
  'admin.user.update',
  'admin.user.suspend',
  'admin.user.delete',
  'admin.scan.delete',
  'admin.guide.update',
  'admin.alert.update',
  'admin.broadcast.create',
  'admin.report.ai_save',
];
const PRIMARY_ACTION_TABS = PRIMARY_ACTION_KEYS.map((key) =>
  ACTION_TABS.find((t) => t.key === key),
);
const actionLabelOf = (key) => ACTION_TABS.find((t) => t.key === key)?.label || key;
const tableLabelOf = (key) => TABLE_TABS.find((t) => t.key === key)?.label || key;

export default function AuditScreen() {
  const [action, setAction] = useState('all');
  const [table, setTable] = useState('all');
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState(null);
  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => {
    setPage(1);
  }, [action, table]);

  const { data, loading, error, reload } = useApi('/admin/audit', {
    action: action === 'all' ? undefined : action,
    table: table === 'all' ? undefined : table,
    page,
    per_page: 30,
  });

  const { refreshing, onRefresh } = useRefresh(reload);
  const items = data?.items || [];

  const actionTabs = PRIMARY_ACTION_TABS.some((t) => t.key === action)
    ? PRIMARY_ACTION_TABS
    : [...PRIMARY_ACTION_TABS, { key: action, label: actionLabelOf(action) }];

  const keyExtractor = useCallback((item) => String(item.id), []);
  const renderItem = useCallback(({ item }) => <AuditRow item={item} onOpen={setDetail} />, []);

  const header = (
    <View style={{ gap: 10 }}>
      <Tabs tabs={actionTabs} value={action} onChange={setAction} />
      <Button
        title="Chọn hành động khác…"
        size="sm"
        variant="soft"
        icon="filter"
        onPress={() => setMoreOpen(true)}
        style={{ alignSelf: 'flex-start' }}
      />
      <Tabs tabs={TABLE_TABS} value={table} onChange={setTable} />
      {!!error && <ErrorBox error={error} onRetry={() => reload()} />}
      {loading && !!data ? <InlineLoading /> : null}
    </View>
  );

  const empty =
    loading && !data ? (
      <Loading rows={4} label="Đang tải lịch sử thao tác…" />
    ) : !!data && items.length === 0 ? (
      <Card>
        <View style={styles.empty}>
          <Icon name="schedule" size={24} color={colors.muted} />
          <Text style={styles.emptyTitle}>Không có hoạt động</Text>
          <Text style={styles.emptyText}>Không khớp với bộ lọc hiện tại.</Text>
        </View>
      </Card>
    ) : null;

  const footer = data ? (
    <Pagination
      page={data.page}
      perPage={data.per_page}
      total={data.total}
      onPage={(next) => setPage(next)}
    />
  ) : null;

  return (
    <>
      <ListScreen
        data={items}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        header={header}
        footer={footer}
        empty={empty}
        refreshing={refreshing}
        onRefresh={onRefresh}
      />

      <ModalSheet
        visible={moreOpen}
        title="Chọn hành động"
        subtitle="Lọc lịch sử thao tác theo hành động"
        onClose={() => setMoreOpen(false)}
        maxHeight="80%"
      >
        {ACTION_TABS.map((tab) => {
          const active = tab.key === action;
          return (
            <Pressable
              key={tab.key}
              onPress={() => {
                setAction(tab.key);
                setMoreOpen(false);
              }}
              accessibilityRole="button"
              accessibilityLabel={tab.label}
              accessibilityState={{ selected: active }}
              style={[styles.option, active && { backgroundColor: colors.primarySoft }]}
            >
              <Text style={[styles.optionText, active && { color: colors.primaryDark, fontFamily: font.semibold }]}>
                {tab.label}
              </Text>
              {active ? <Icon name="check" size={16} color={colors.primaryDark} /> : null}
            </Pressable>
          );
        })}
      </ModalSheet>

      {!!detail && (
        <AuditDetail
          item={detail}
          onClose={() => setDetail(null)}
        />
      )}
    </>
  );
}

const AuditRow = memo(function AuditRow({ item, onOpen }) {
  const actionLabel = actionLabelOf(item.action);
  const tableLabel = tableLabelOf(item.targetTable);
  return (
    <Card style={styles.card}>
      <Pressable
        onPress={() => onOpen(item)}
        accessibilityRole="button"
        accessibilityLabel={`Xem chi tiết ${actionLabel} trên ${tableLabel}`}
        style={({ pressed }) => [styles.cardMain, pressed && { opacity: 0.75 }]}
      >
        <View style={styles.iconBox}>
          <Icon name="schedule" size={17} color={colors.info} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Row gap={6}>
            <Text style={styles.action} numberOfLines={1}>
              {actionLabel}
            </Text>
            <Badge label={tableLabel} tone="blue" />
          </Row>
          <Row gap={8} style={{ marginTop: 2 }}>
            <Text style={styles.target} numberOfLines={1}>
              #{item.targetId || '—'}
            </Text>
            <Text style={styles.time} numberOfLines={1}>
              {timeAgo(item.createdAt)}
            </Text>
          </Row>
        </View>
      </Pressable>
      <Pressable
        onPress={() => onOpen(item)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Xem chi tiết hoạt động"
        style={styles.chevron}
      >
        <Icon name="chevron_right" size={16} color={colors.muted} />
      </Pressable>
    </Card>
  );
});

function AuditDetail({ item, onClose }) {
  const actionLabel = actionLabelOf(item.action);
  const tableLabel = tableLabelOf(item.targetTable);
  return (
    <ModalSheet
      visible
      title="Chi tiết hoạt động"
      subtitle={`${actionLabel} · ${tableLabel} #${item.targetId || '—'}`}
      onClose={onClose}
      maxHeight="85%"
      footer={<Button title="Đóng" variant="secondary" onPress={onClose} />}
    >
      <KeyValue
        rows={[
          { label: 'Hành động', value: `${actionLabel} (${item.action})` },
          { label: 'Bảng dữ liệu', value: `${tableLabel} (${item.targetTable})` },
          { label: 'Mã đối tượng', value: String(item.targetId || '—'), mono: true },
          { label: 'Người thực hiện', value: item.userId ? `#${item.userId}` : 'Hệ thống (admin)' },
          { label: 'Thời điểm', value: fmtDateTime(item.createdAt) },
        ]}
      />
      {item.oldValues && (
        <>
          <Divider />
          <Text style={styles.blockTitle}>Giá trị cũ</Text>
          <Text style={styles.jsonText}>{JSON.stringify(item.oldValues, null, 2)}</Text>
        </>
      )}
      {item.newValues && (
        <>
          <Divider />
          <Text style={styles.blockTitle}>Giá trị mới</Text>
          <Text style={styles.jsonText}>{JSON.stringify(item.newValues, null, 2)}</Text>
        </>
      )}
    </ModalSheet>
  );
}

const styles = StyleSheet.create({
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: radius.md,
  },
  optionText: { fontFamily: font.regular, fontSize: 13.5, color: colors.text },
  card: { padding: 0, overflow: 'hidden' },
  cardMain: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 13, paddingRight: 36 },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: 11,
    backgroundColor: colors.infoSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  action: { flexShrink: 1, fontFamily: font.medium, fontSize: 11.5, color: colors.text },
  target: { fontFamily: 'monospace', fontSize: 10, color: colors.textSecondary },
  time: { flex: 1, fontFamily: font.regular, fontSize: 9.5, color: colors.muted },
  chevron: { position: 'absolute', right: 6, top: 8, padding: 8 },
  empty: { alignItems: 'center', paddingVertical: 28, gap: 6 },
  emptyTitle: { fontFamily: font.semibold, fontSize: 13, color: colors.text },
  emptyText: { fontFamily: font.regular, fontSize: 11, color: colors.muted },
  blockTitle: {
    fontFamily: font.semibold,
    fontSize: 11,
    color: colors.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  jsonText: { fontFamily: 'monospace', fontSize: 9.5, lineHeight: 15, color: colors.textSecondary },
});