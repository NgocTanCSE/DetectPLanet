/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * ReportScreen — Báo dịch cộng đồng (GĐ4)
 *
 * Người dùng báo bệnh/dịch hại thấy trên đồng ruộng. Báo cáo được ẩn danh
 * (không hiện tên người gửi), tối đa 3 báo cáo/ngày. Khi ≥3 người cùng tỉnh
 * báo cùng bệnh trong 7 ngày, job nền tạo cảnh báo `source='community'`.
 *
 * Vào từ màn Cảnh báo (nút "Báo dịch") hoặc Trang chủ; có thể prefill
 * cây trồng / tên bệnh / tỉnh qua navigation.params.
 */
import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  ScrollView,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  Alert,
  Modal,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { colors, typography, spacing } from '../utils/theme';
import { BOTTOM_NAV_HEIGHT } from '../components/layout/BottomNav';
import Icon from '../icons';
import { Card, Badge, Button, Input, SectionHeader, EmptyState, ScreenHeader } from '../components';
import { FadeInView } from '../components/motion';
import {
  createReport,
  fetchReports,
  confirmReport,
  fetchUserLocation,
  saveUserLocation,
  isApiError,
} from '../services/api';
import { CROP_OPTIONS } from '../utils/crops';
import { VN_PROVINCES } from '../utils/provinces';

const STATUS_META = {
  pending:  { label: 'Chờ kiểm chứng', color: colors['on-warning-bg'], bg: colors['warning-bg'] },
  verified: { label: 'Đã kiểm chứng',  color: colors.primary, bg: colors['primary-fixed'] },
  rejected: { label: 'Đã từ chối',     color: colors['on-surface-variant'], bg: colors['surface-container-high'] },
};

// Chuyển nhãn cây trồng ("Lúa", "Cà chua", ...) hoặc slug về slug hợp lệ.
function resolveCropSlug(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return '';
  const bySlug = CROP_OPTIONS.find((c) => c.slug === raw);
  if (bySlug) return bySlug.slug;
  const byLabel = CROP_OPTIONS.find((c) => c.label.toLowerCase() === raw);
  if (byLabel) return byLabel.slug;
  return '';
}

function formatDate(value) {
  if (!value) return '';
  return String(value).split('T')[0].split('-').reverse().join('/');
}

const ReportRow = React.memo(({ r, confirming, busy, onConfirm }) => {
  const meta = STATUS_META[r.status] || STATUS_META.pending;
  return (
    <Card padding={14} style={styles.card}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
        <Badge color={meta.color} bgColor={meta.bg}>{meta.label}</Badge>
        {r.mine ? <Badge color={colors.primary} bgColor={colors['primary-fixed']}>Của bạn</Badge> : null}
        <Badge color={colors['on-surface-variant']} bgColor={colors['surface-container-high']}>{r.cropLabel}</Badge>
      </View>
      <Text style={[typography.headline.md, { color: colors['on-surface'], fontWeight: '700', marginBottom: 2 }]}>
        {r.diseaseLabel}
      </Text>
      <Text style={[typography.body.sm, { color: colors.muted, marginBottom: 6 }]}>
        {r.province}{r.ward ? ` · ${r.ward}` : ''} · {formatDate(r.createdAt)}
      </Text>
      {r.note ? (
        <Text style={[typography.body.md, { color: colors['on-surface-variant'], lineHeight: 20 }]}>
          {r.note}
        </Text>
      ) : null}

      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 }}>
        <Text style={[typography.body.sm, { color: colors.muted }]}>
          {r.votes > 0 ? `${r.votes} người đã xác nhận` : 'Chưa có ai xác nhận'}
        </Text>
        {r.canConfirm ? (
          <Button
            variant="outline"
            onPress={() => onConfirm(r.id)}
            loading={confirming}
            disabled={busy}
            iconName="check_circle"
            accessibilityLabel="Xác nhận tôi cũng thấy bệnh này"
            style={{ paddingHorizontal: 12 }}>
            Tôi cũng thấy
          </Button>
        ) : null}
      </View>
    </Card>
  );
});

const ReportHeader = React.memo(({
  crop,
  setCrop,
  diseaseLabel,
  setDiseaseLabel,
  province,
  openProvincePicker,
  ward,
  setWard,
  note,
  setNote,
  error,
  submitting,
  onSubmit,
}) => (
<FadeInView style={{ gap: 12 }} translateY={8} duration={220}>
        <SectionHeader title="Báo cáo của bạn" subtitle="Thông tin được ẩn danh, tối đa 3 báo cáo/ngày" />

        <Card padding={14} style={styles.card}>
          <Text style={[typography.label.md, { color: colors.muted, marginBottom: 6 }]}>CÂY TRỒNG</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
            {CROP_OPTIONS.filter((c) => c.slug !== 'other').map((c) => {
              const active = crop === c.slug;
              return (
                <TouchableOpacity
                  key={c.slug}
                  accessibilityRole="button"
                  accessibilityLabel={`Chọn ${c.label}`}
                  accessibilityState={{ selected: active }}
                  onPress={() => setCrop(c.slug)}
                  style={[styles.chip, active && styles.chipActive]}>
                  <Text style={[typography.body.sm, { color: active ? colors.primary : colors['on-surface'], fontWeight: active ? '700' : '500' }]}>
                    {c.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={[typography.label.md, { color: colors.muted, marginBottom: 6 }]}>BỆNH / DỊCH HẠI</Text>
          <Input
            value={diseaseLabel}
            onChangeText={setDiseaseLabel}
            placeholder="Ví dụ: đạo ôn, mốc sương, rầy nâu…"
            maxLength={120}
            accessibilityLabel="Tên bệnh hoặc dịch hại"
            containerStyle={{ marginBottom: 14 }}
          />

          <Text style={[typography.label.md, { color: colors.muted, marginBottom: 6 }]}>KHU VỰC</Text>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Chọn tỉnh thành"
            onPress={openProvincePicker}
            style={[styles.selectRow, { marginBottom: 14 }]}>
            <Text style={[typography.body.md, { color: province ? colors['on-surface'] : colors.muted, flex: 1 }]}>
              {province || 'Chọn tỉnh/thành'}
            </Text>
            <Icon name="chevron_right" size={16} color={colors.muted} />
          </TouchableOpacity>

          <Text style={[typography.label.md, { color: colors.muted, marginBottom: 6 }]}>XÃ / PHƯỜNG (không bắt buộc)</Text>
          <Input
            value={ward}
            onChangeText={setWard}
            placeholder="Ví dụ: Diễn Châu"
            maxLength={80}
            accessibilityLabel="Xã hoặc phường"
            containerStyle={{ marginBottom: 14 }}
          />

          <Text style={[typography.label.md, { color: colors.muted, marginBottom: 6 }]}>GHI CHÚ (không bắt buộc)</Text>
          <Input
            value={note}
            onChangeText={setNote}
            placeholder="Mô tả triệu chứng, mức độ lây lan…"
            multiline
            numberOfLines={3}
            minHeight={80}
            maxLength={500}
            accessibilityLabel="Ghi chú về triệu chứng"
            containerStyle={{ marginBottom: 14 }}
          />

          {error ? (
            <Text style={[typography.body.sm, { color: colors['status-danger'], marginBottom: 10 }]}>{error}</Text>
          ) : null}

          <Button onPress={onSubmit} loading={submitting} disabled={submitting} iconName="send">
            Gửi báo cáo
          </Button>
        </Card>

              <SectionHeader
                title="Báo cáo gần đây"
                subtitle={province ? `Tại ${province} trong 30 ngày` : 'Chọn khu vực để xem báo cáo'}
              />
            </FadeInView>
));

const ReportScreen = ({ navigation }) => {
  const params = navigation?.params || {};
  const from = params.from || '';
  const fromParams = params.fromParams || {};

  // Kết quả quét có thể trả nhãn ("Lúa") hoặc slug ("rice") → map về slug hợp lệ.
  const initialCrop = resolveCropSlug(params.crop) || (params.crop ? 'other' : 'rice');
  const [crop, setCrop] = useState(initialCrop);
  const [diseaseLabel, setDiseaseLabel] = useState(params.diseaseLabel || '');
  const [province, setProvince] = useState(params.province || '');
  const [ward, setWard] = useState('');
  const [note, setNote] = useState('');

  const [reports, setReports] = useState([]);
  const [loadingReports, setLoadingReports] = useState(true);
  const [reportsError, setReportsError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [provinceQuery, setProvinceQuery] = useState('');
  const [error, setError] = useState('');
  const [confirmingId, setConfirmingId] = useState('');
  const confirmingRef = useRef('');
  const requestSeq = useRef(0);
  const reportsControllerRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => () => {
    mountedRef.current = false;
    if (reportsControllerRef.current) reportsControllerRef.current.abort();
  }, []);

  const loadReports = useCallback(async (prov, force = false) => {
    if (reportsControllerRef.current) reportsControllerRef.current.abort();
    const controller = new AbortController();
    reportsControllerRef.current = controller;
    const seq = ++requestSeq.current;
    setLoadingReports(true);
    setReportsError('');
    try {
      const data = await fetchReports(prov || '', 30, { force, signal: controller.signal });
      if (seq !== requestSeq.current || controller.signal.aborted) return; // bỏ phản hồi tỉnh cũ
      if (isApiError(data)) {
        if (data.type === 'aborted') return;
        setReports([]);
        setReportsError('Không thể tải báo cáo cộng đồng. Vui lòng kiểm tra kết nối.');
        return;
      }
      setReports(data.reports || []);
    } catch {
      if (seq !== requestSeq.current || controller.signal.aborted) return;
      setReports([]);
      setReportsError('Không thể tải báo cáo cộng đồng. Vui lòng kiểm tra kết nối.');
    } finally {
      if (seq === requestSeq.current && !controller.signal.aborted) setLoadingReports(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    (async () => {
      let prov = params.province || '';
      if (!prov) {
        try {
          const loc = await fetchUserLocation({ signal: controller.signal });
          if (!alive || controller.signal.aborted) return;
          prov = isApiError(loc) ? '' : (loc?.province || '');
        } catch {
          if (!alive || controller.signal.aborted) return;
          prov = '';
        }
      }
      if (!alive) return;
      setProvince(prov);
      loadReports(prov, false);
    })();
    return () => {
      alive = false;
      controller.abort();
    };
  }, []);

  const retryReports = useCallback(async () => {
    let prov = province;
    if (!prov && !params.province) {
      try {
        const loc = await fetchUserLocation({ force: true });
        if (!mountedRef.current) return;
        if (!isApiError(loc)) prov = loc?.province || '';
      } catch {
        prov = '';
      }
      if (!mountedRef.current) return;
      if (prov) setProvince(prov);
    }
    loadReports(prov, true);
  }, [province, params.province, loadReports]);

  const openProvincePicker = useCallback(() => setShowPicker(true), []);

  const goBack = () => {
    if (from === 'result' && fromParams.scanId) {
      navigation?.navigate?.('result', { scanId: fromParams.scanId });
    } else if (from === 'home') {
      navigation?.navigate?.('home');
    } else {
      navigation?.navigate?.('alerts');
    }
  };

  const chooseProvince = async (value) => {
    setShowPicker(false);
    setProvince(value);
    try {
      if (value) await saveUserLocation(value);
    } catch {
      /* không chặn báo cáo nếu lưu vị trí lỗi */
    }
    loadReports(value);
  };

  const submit = useCallback(async () => {
    if (diseaseLabel.trim().length < 3) {
      Alert.alert('Thiếu thông tin', 'Nhập tên bệnh hoặc mô tả ngắn (ít nhất 3 ký tự).');
      return;
    }
    if (!province) {
      Alert.alert('Thiếu khu vực', 'Chọn tỉnh/thành nơi bạn thấy bệnh.');
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const res = await createReport({
        crop,
        diseaseLabel: diseaseLabel.trim(),
        province,
        ward: ward.trim(),
        note: note.trim(),
      });

      if (res && res.ok) {
        Alert.alert(
          'Đã gửi báo cáo',
          'Cảm ơn bạn. Báo cáo sẽ được đối chiếu với những người cùng khu vực trước khi thành cảnh báo.'
        );
        setDiseaseLabel('');
        setWard('');
        setNote('');
        loadReports(province);
      } else {
        const message = (res && (res.message || res.error)) || 'Không gửi được báo cáo. Thử lại sau.';
        setError(message);
        Alert.alert('Không gửi được', message);
      }
    } catch {
      setError('Không kết nối được máy chủ.');
    } finally {
      setSubmitting(false);
    }
  }, [crop, diseaseLabel, province, ward, note, submitting, loadReports]);

  const confirm = useCallback(async (id) => {
    if (confirmingRef.current) return;
    confirmingRef.current = id;
    setConfirmingId(id);
    try {
      const res = await confirmReport(id);
      if (res && res.ok) {
        setReports((prev) =>
          prev.map((r) =>
            r.id === id ? { ...r, votes: res.votes, status: res.status, canConfirm: false } : r
          )
        );
      } else {
        Alert.alert('Không xác nhận được', (res && (res.message || res.error)) || 'Thử lại sau.');
      }
    } catch {
      Alert.alert('Lỗi', 'Không kết nối được máy chủ.');
    } finally {
      confirmingRef.current = '';
      setConfirmingId('');
    }
  }, []);

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <FadeInView translateY={6} duration={200}>
        <ScreenHeader
          title="Báo dịch cộng đồng"
          subtitle="Giúp bà con cùng khu vực phát hiện bệnh sớm"
          onBack={goBack}
        />
      </FadeInView>

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <FlatList
          data={loadingReports || reportsError ? [] : reports}
          keyExtractor={(r, i) => String(r.id != null ? r.id : i)}
          renderItem={({ item }) => (
            <ReportRow
              r={item}
              confirming={confirmingId === item.id}
              busy={!!confirmingId}
              onConfirm={confirm}
            />
          )}
          initialNumToRender={6}
          maxToRenderPerBatch={6}
          windowSize={7}
          removeClippedSubviews
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          ItemSeparatorComponent={() => <View style={{ height: 10 }} />}
          contentContainerStyle={{
            paddingTop: spacing['space-md'],
            paddingBottom: BOTTOM_NAV_HEIGHT + spacing['space-xl'],
            paddingHorizontal: spacing.gutter,
          }}
          ListHeaderComponent={(
            <ReportHeader
              crop={crop}
              setCrop={setCrop}
              diseaseLabel={diseaseLabel}
              setDiseaseLabel={setDiseaseLabel}
              province={province}
              openProvincePicker={openProvincePicker}
              ward={ward}
              setWard={setWard}
              note={note}
              setNote={setNote}
              error={error}
              submitting={submitting}
              onSubmit={submit}
            />
          )}
          ListEmptyComponent={(
            <View style={{ gap: 10 }}>
              {loadingReports ? (
                [0, 1].map((i) => (
                  <View key={i} style={styles.skeletonCard} />
                ))
              ) : reportsError ? (
                <View style={{ gap: 8 }}>
                  <EmptyState message={reportsError} />
                  <Button variant="outline" onPress={retryReports}>Thử lại</Button>
                </View>
              ) : (
                <EmptyState
                  message="Chưa có báo cáo nào."
                  subMessage="Báo cáo đầu tiên giúp cộng đồng phát hiện bệnh sớm hơn."
                />
              )}
            </View>
          )}
          ListFooterComponent={reports.length > 0 ? (
            <Text style={[typography.body.sm, { color: colors.muted, paddingHorizontal: 2, marginTop: 10 }]}>
              Báo cáo cộng đồng chỉ là tín hiệu tham khảo, không thay thế kết luận của cơ quan chuyên môn.
            </Text>
          ) : null}
        />
      </KeyboardAvoidingView>

      <Modal
        visible={showPicker}
        transparent
        animationType="fade"
        onRequestClose={() => { setShowPicker(false); setProvinceQuery(''); }}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={[typography.headline.sm, { color: colors['on-surface'], fontWeight: '700', marginBottom: 10 }]}>
              Chọn tỉnh/thành
            </Text>
            <Input
              value={provinceQuery}
              onChangeText={setProvinceQuery}
              placeholder="Tìm tỉnh/thành..."
              accessibilityLabel="Tìm tỉnh thành"
              containerStyle={{ marginBottom: 8 }}
            />
            <ScrollView style={{ maxHeight: 340 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator>
              {VN_PROVINCES.filter((n) => n.toLowerCase().includes(provinceQuery.trim().toLowerCase())).map((name) => (
                <TouchableOpacity
                  key={name}
                  accessibilityRole="button"
                  accessibilityLabel={name}
                  accessibilityState={{ selected: province === name }}
                  onPress={() => chooseProvince(name)}
                  style={[styles.provRow, province === name && styles.provRowActive]}>
                  <Text style={[typography.body.md, { color: colors['on-surface'] }]}>{name}</Text>
                  {province === name ? <Icon name="check_circle" size={16} color={colors.primary} /> : null}
                </TouchableOpacity>
              ))}
            </ScrollView>
            <Button variant="outline" onPress={() => { setShowPicker(false); setProvinceQuery(''); }} style={{ marginTop: 10 }}>
              Đóng
            </Button>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.outline,
  },
  skeletonCard: {
    height: 92,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.outline,
    backgroundColor: colors['surface-container-low'],
  },
  chip: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.outline,
    backgroundColor: colors['surface-container-low'],
  },
  chipActive: {
    borderColor: colors.primary,
    backgroundColor: colors['primary-fixed'],
  },
  selectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.outline,
    backgroundColor: colors['surface-container-low'],
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: colors.scrim,
    justifyContent: 'center',
    paddingHorizontal: spacing.gutter,
  },
  modalCard: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    padding: 16,
    maxHeight: '80%',
  },
  provRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderRadius: 8,
  },
  provRowActive: {
    backgroundColor: colors['primary-fixed'],
  },
});

export default ReportScreen;
