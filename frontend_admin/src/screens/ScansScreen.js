/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { memo, useCallback, useEffect, useState } from 'react';
import { Alert, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { api, getApiBase } from '../api/client';
import { useApi, useDebounced, useRefresh } from '../hooks/useApi';
import { useToast } from '../components/Toast';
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
  SearchBar,
  Select,
  Tabs,
} from '../components/UI';
import {
  absoluteUrl,
  fmtDateTime,
  fmtPercent,
  severityLabel,
  statusLabel,
  timeAgo,
} from '../utils/format';

const SEVERITY_TABS = [
  { key: 'all', label: 'Tất cả' },
  { key: 'healthy', label: 'Khỏe' },
  { key: 'warning', label: 'Cảnh báo' },
  { key: 'danger', label: 'Nguy hiểm' },
];

export default function ScansScreen() {
  const [q, setQ] = useState('');
  const debouncedQ = useDebounced(q, 450);
  const [severity, setSeverity] = useState('all');
  const [crop, setCrop] = useState('');
  const [includeDeleted, setIncludeDeleted] = useState(false);
  const [page, setPage] = useState(1);
  const [detailId, setDetailId] = useState(null);

  const meta = useApi('/admin/alerts/meta');
  const cropOptions = [
    { value: '', label: 'Tất cả cây trồng' },
    ...((meta.data?.crops || []).map((c) => ({ value: c.slug, label: c.label }))),
  ];

  useEffect(() => {
    setPage(1);
  }, [debouncedQ, severity, crop, includeDeleted]);

  const { data, loading, error, reload } = useApi('/admin/scans', {
    q: debouncedQ || undefined,
    severity: severity === 'all' ? undefined : severity,
    crop: crop || undefined,
    page,
    per_page: 25,
    include_deleted: includeDeleted ? 1 : undefined,
  });

  const { refreshing, onRefresh } = useRefresh(reload);
  const items = data?.items || [];

  const keyExtractor = useCallback((item) => String(item.id), []);
  const renderItem = useCallback(({ item }) => <ScanRow item={item} onOpen={setDetailId} />, []);

  const header = (
    <View style={{ gap: 12 }}>
      <SearchBar value={q} onChangeText={setQ} placeholder="Tìm bệnh, cây trồng, mã quét, email…" />
      <Tabs tabs={SEVERITY_TABS} value={severity} onChange={setSeverity} />
      <Row gap={8}>
        <Select
          value={crop}
          options={cropOptions}
          onChange={setCrop}
          style={{ flex: 1 }}
          placeholder="Tất cả cây trồng"
        />
        <Button
          title={includeDeleted ? 'Ẩn mục đã xoá' : 'Hiện mục đã xoá'}
          size="sm"
          variant={includeDeleted ? 'soft' : 'secondary'}
          icon="trash"
          onPress={() => setIncludeDeleted((v) => !v)}
          style={{ height: 42 }}
        />
      </Row>
      {!!error && <ErrorBox error={error} onRetry={() => reload()} />}
      {loading && !!data ? <InlineLoading /> : null}
    </View>
  );

  const empty =
    loading && !data ? (
      <Loading rows={4} label="Đang tải nhật ký quét…" />
    ) : !!data && items.length === 0 ? (
      <Card>
        <View style={styles.empty}>
          <Icon name="camera" size={22} color={colors.muted} />
          <Text style={styles.emptyTitle}>Không có lượt quét phù hợp</Text>
          <Text style={styles.emptyText}>Thử đổi bộ lọc hoặc từ khoá.</Text>
        </View>
      </Card>
    ) : null;

  const footer = data ? (
    <Card style={{ padding: 0, overflow: 'hidden' }}>
      <Pagination
        page={data.page}
        perPage={data.per_page}
        total={data.total}
        onPage={(next) => setPage(next)}
      />
    </Card>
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

      {!!detailId && (
        <ScanDetailModal
          scanId={detailId}
          onClose={() => setDetailId(null)}
          onChanged={() => reload(true)}
        />
      )}
    </>
  );
}

const ScanRow = memo(function ScanRow({ item, onOpen }) {
  return (
    <Card>
      <Pressable
        onPress={() => onOpen(item.id)}
        accessibilityRole="button"
        accessibilityLabel={`Xem chi tiết lượt quét ${item.cropLabel || item.crop} ${item.disease || ''}`}
        style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}
      >
        <ScanThumb image={item.image} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Row gap={6}>
            <Text style={styles.title} numberOfLines={1}>
              {item.cropLabel || item.crop} — {item.disease || 'Chưa rõ'}
            </Text>
            <Badge
              label={severityLabel(item.severity)}
              tone={
                item.severity === 'danger'
                  ? 'red'
                  : item.severity === 'warning'
                  ? 'amber'
                  : 'green'
              }
            />
          </Row>
          <Text style={styles.meta} numberOfLines={1}>
            {fmtPercent(item.confidence)} · {item.userName || item.userEmail || 'Khách'}
          </Text>
          <Text style={styles.time} numberOfLines={1}>
            {timeAgo(item.createdAt)}
            {item.deletedAt ? ' · đã xoá mềm' : ''}
          </Text>
        </View>
        <Icon name="chevron_right" size={16} color={colors.muted} />
      </Pressable>
    </Card>
  );
});

function ScanThumb({ image, size = 44 }) {
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(!!image);

  useEffect(() => {
    setFailed(false);
    setLoading(!!image);
  }, [image]);

  if (image && !failed) {
    return (
      <View
        style={[styles.thumb, { width: size, height: size, overflow: 'hidden' }]}
        accessible
        accessibilityRole="image"
        accessibilityLabel="Ảnh lượt quét"
      >
        <Image
          source={{ uri: absoluteUrl(getApiBase(), image) }}
          style={{ width: '100%', height: '100%', backgroundColor: colors.surfaceHigh }}
          resizeMode="cover"
          onError={() => setFailed(true)}
          onLoadEnd={() => setLoading(false)}
          accessibilityLabel="Ảnh lượt quét"
        />
        {loading ? (
          <View style={styles.thumbLoading} pointerEvents="none">
            <Icon name="camera" size={16} color={colors.muted} />
          </View>
        ) : null}
      </View>
    );
  }
  return (
    <View
      style={[styles.thumb, { width: size, height: size }]}
      accessible
      accessibilityRole="image"
      accessibilityLabel={failed ? 'Không tải được ảnh lượt quét' : 'Không có ảnh lượt quét'}
    >
      <Icon name="camera" size={18} color={colors.muted} />
    </View>
  );
}

function ScanDetailModal({ scanId, onClose, onChanged }) {
  const toast = useToast();
  const { data, loading, error, reload } = useApi(`/admin/scans/${scanId}`);
  const [busy, setBusy] = useState(false);
  const [heroFailed, setHeroFailed] = useState(false);

  useEffect(() => {
    setHeroFailed(false);
  }, [scanId]);

  const run = async (action, message) => {
    setBusy(true);
    try {
      await action();
      toast.success(message);
      await reload(true);
      onChanged?.();
    } catch (err) {
      toast.error(err.message || 'Thao tác thất bại.');
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = () => {
    Alert.alert('Xoá mềm lượt quét?', 'Dữ liệu sẽ bị ẩn nhưng có thể khôi phục.', [
      { text: 'Huỷ', style: 'cancel' },
      {
        text: 'Xoá',
        style: 'destructive',
        onPress: () => run(() => api.del(`/admin/scans/${scanId}`), 'Đã xoá mềm lượt quét.'),
      },
    ]);
  };

  const scan = data?.scan;
  const detections = data?.detections || [];
  const pipeline = data?.pipeline || [];

  return (
    <ModalSheet
      visible
      title={scan ? `${scan.cropLabel || scan.crop} — ${scan.disease || 'Chưa rõ'}` : 'Lượt quét'}
      subtitle={`Mã ${scanId}`}
      onClose={onClose}
      maxHeight="92%"
      footer={<Button title="Đóng" variant="secondary" onPress={onClose} />}
    >
      {loading && !data ? <Loading rows={3} /> : null}
      {!!error && <ErrorBox error={error} onRetry={() => reload()} />}

      {!!scan && (
        <>
          {scan.image && !heroFailed ? (
            <Image
              source={{ uri: absoluteUrl(getApiBase(), scan.image) }}
              style={styles.hero}
              resizeMode="cover"
              onError={() => setHeroFailed(true)}
              accessibilityLabel="Ảnh lượt quét"
            />
          ) : (
            <View style={[styles.hero, styles.heroPlaceholder]}>
              <Icon name="camera" size={28} color={colors.muted} />
              <Text style={styles.emptyText}>
                {scan.image ? 'Không tải được ảnh' : 'Không có ảnh đính kèm'}
              </Text>
            </View>
          )}

          <Row gap={8}>
            <Badge
              label={severityLabel(scan.severity)}
              tone={
                scan.severity === 'danger' ? 'red' : scan.severity === 'warning' ? 'amber' : 'green'
              }
            />
            <Badge label={statusLabel(scan.status)} tone={scan.status === 'failed' ? 'red' : 'blue'} />
            <Badge label={`${fmtPercent(scan.confidence)} tin cậy`} tone="slate" />
          </Row>

          <KeyValue
            rows={[
              { label: 'Cây trồng', value: scan.cropLabel || scan.crop },
              { label: 'Bệnh', value: scan.disease },
              { label: 'Người quét', value: scan.userName || scan.userEmail || 'Khách' },
              { label: 'Email', value: scan.userEmail },
              { label: 'Thời điểm', value: fmtDateTime(scan.createdAt) },
              { label: 'Cập nhật', value: fmtDateTime(scan.updatedAt) },
              { label: 'Xoá mềm', value: fmtDateTime(scan.deletedAt) },
            ]}
          />

          {!!scan.pathogen && (
            <View>
              <Text style={styles.blockTitle}>Tác nhân</Text>
              <Text style={styles.bodyText}>{scan.pathogen}</Text>
            </View>
          )}
          {!!scan.recommendation && (
            <View>
              <Text style={styles.blockTitle}>Khuyến nghị</Text>
              <Text style={styles.bodyText}>{scan.recommendation}</Text>
            </View>
          )}

          {(!!scan.statusSpread || !!scan.statusStage || !!scan.statusLoss) && (
            <View>
              <Text style={styles.blockTitle}>Tình trạng</Text>
              <Row gap={6} style={{ flexWrap: 'wrap' }}>
                {!!scan.statusSpread && <Badge label={`Lan: ${scan.statusSpread}`} tone="amber" />}
                {!!scan.statusStage && <Badge label={`Giai đoạn: ${scan.statusStage}`} tone="blue" />}
                {!!scan.statusLoss && <Badge label={`Thiệt hại: ${scan.statusLoss}`} tone="red" />}
              </Row>
            </View>
          )}

          <View>
            <Text style={styles.blockTitle}>Vùng phát hiện ({detections.length})</Text>
            {detections.length === 0 ? (
              <Text style={styles.emptyText}>Không có vùng phát hiện.</Text>
            ) : (
              detections.map((d, index) => (
                <View key={d.id}>
                  <Row style={{ paddingVertical: 7 }} gap={8}>
                    <Text style={styles.detIndex}>#{index + 1}</Text>
                    <Text style={styles.detText} numberOfLines={1}>
                      trên {Math.round(Number(d.top) || 0)} · trái{' '}
                      {Math.round(Number(d.left) || 0)}
                    </Text>
                    <Badge
                      label={severityLabel(d.severity)}
                      tone={d.severity === 'danger' ? 'red' : d.severity === 'warning' ? 'amber' : 'green'}
                    />
                    <Text style={styles.detConf}>{fmtPercent(d.confidence)}</Text>
                  </Row>
                  {index < detections.length - 1 && <Divider />}
                </View>
              ))
            )}
          </View>

          <View>
            <Text style={styles.blockTitle}>Quy trình xử lý</Text>
            {pipeline.length === 0 ? (
              <Text style={styles.emptyText}>Không có bước xử lý.</Text>
            ) : (
              pipeline.map((step, index) => (
                <View key={step.id}>
                  <Row style={{ paddingVertical: 8 }} gap={9}>
                    <View style={styles.pipeIcon}>
                      <Icon
                        name={step.isActive ? 'check_circle' : 'schedule'}
                        size={15}
                        color={step.isActive ? colors.primary : colors.muted}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.pipeTitle}>{step.title}</Text>
                      {!!step.descr && <Text style={styles.pipeDesc}>{step.descr}</Text>}
                    </View>
                    <Badge
                      label={step.status || (step.isActive ? 'Xong' : 'Chờ')}
                      tone={step.isActive ? 'green' : 'slate'}
                    />
                  </Row>
                  {index < pipeline.length - 1 && <Divider />}
                </View>
              ))
            )}
          </View>

          <Divider />
          <Row gap={8}>
            {scan.deletedAt ? (
              <Button
                title="Khôi phục lượt quét"
                variant="soft"
                icon="refresh"
                loading={busy}
                onPress={() => run(() => api.post(`/admin/scans/${scanId}/restore`), 'Đã khôi phục.')}
              />
            ) : (
              <Button
                title="Xoá mềm"
                variant="danger"
                icon="trash"
                onPress={confirmDelete}
              />
            )}
          </Row>
        </>
      )}
    </ModalSheet>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  thumb: {
    borderRadius: 10,
    backgroundColor: colors.surfaceLow,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
  },
  thumbLoading: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceHigh,
  },
  title: { flexShrink: 1, fontFamily: font.semibold, fontSize: 12, color: colors.text },
  meta: { fontFamily: font.regular, fontSize: 10.5, color: colors.textSecondary, marginTop: 2 },
  time: { fontFamily: font.regular, fontSize: 9.5, color: colors.muted, marginTop: 2 },
  empty: { alignItems: 'center', paddingVertical: 28, gap: 6 },
  emptyTitle: { fontFamily: font.semibold, fontSize: 13, color: colors.text },
  emptyText: { fontFamily: font.regular, fontSize: 11, color: colors.muted },

  hero: {
    width: '100%',
    height: 180,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceHigh,
  },
  heroPlaceholder: { alignItems: 'center', justifyContent: 'center', gap: 6 },
  blockTitle: {
    fontFamily: font.semibold,
    fontSize: 11,
    color: colors.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    marginBottom: 5,
  },
  bodyText: { fontFamily: font.regular, fontSize: 12, lineHeight: 18, color: colors.textSecondary },
  detIndex: { width: 26, fontFamily: font.semibold, fontSize: 10.5, color: colors.muted },
  detText: { flex: 1, fontFamily: font.regular, fontSize: 11, color: colors.textSecondary },
  detConf: { fontFamily: font.medium, fontSize: 10.5, color: colors.text },
  pipeIcon: {
    width: 26,
    height: 26,
    borderRadius: 8,
    backgroundColor: colors.surfaceLow,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pipeTitle: { fontFamily: font.medium, fontSize: 11.5, color: colors.text },
  pipeDesc: { fontFamily: font.regular, fontSize: 10.5, color: colors.muted, marginTop: 1 },
});
