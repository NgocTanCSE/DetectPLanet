/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * ResultScreen — DetectPlanet Diagnosis Detail (Text-Only Redesign + Saved Reports)
 *
 * Clean, authoritative agricultural diagnostic report. All icons removed;
 * replaces them with text labels, green-dot marks, and numbered indicators.
 *
 * New feature: Saved Reports — the bookmark action now persists via the
 * backend API (POST /history/{id}/save). Save state flows from /history
 * and /result/{id} responses.
 *
 * Flat surfaces: no card shadows (shadowFlat everywhere), border-only style.
 */
import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  Share,
  ActivityIndicator,
  Animated,
} from 'react-native';
import { colors, typography, spacing, shadowFlat } from '../utils/theme';
import Icon from '../icons';
import ProgressCircle from '../components/layout/ProgressCircle';
import { getResult, isApiError } from '../services/api';
import { saveReport, unsaveReport } from '../services/storage';
import { Button, Badge, Card, SectionHeader, ScreenHeader } from '../components';
import {
  useCountUp,
  useReduceMotion,
  usePersistentAnimatedValue,
  duration as motionDuration,
  easing,
} from '../utils/motion';
import { FadeInView } from '../components/motion';

/** Vòng tròn độ tin cậy: đếm 0 → giá trị thật, chỉ component này re-render. */
const ConfidenceGauge = ({ value }) => {
  const animated = useCountUp(value, { duration: 750, delay: 120 });
  return (
    <ProgressCircle progress={animated} size={72} strokeWidth={5}>
      <Text
        numberOfLines={1}
        style={{ color: colors.primary, fontWeight: '700', fontFamily: 'Inter-Bold', fontSize: 16 }}>
        {value ? `${Math.round(animated)}%` : '-'}
      </Text>
    </ProgressCircle>
  );
};

const severityBanner = (sev) => {
  if (sev === 'warning') {
    return { label: 'Cần chú ý - Theo dõi vườn', severity: 'warning' };
  }
  if (sev === 'healthy') {
    return { label: 'Cây khỏe - Không phát hiện bệnh', severity: 'healthy' };
  }
  return { label: 'Nguy hiểm - Cần xử lý sớm', severity: 'danger' };
};

// Màu chấm trạng thái theo giá trị thực (không tô màu cố định).
const toneForValue = (value, kind) => {
  const s = String(value || '').toLowerCase();
  if (/cao|nặng|nghiêm trọng|nhanh|mạnh|lan rộng|khắp/.test(s)) return 'danger';
  if (/trung bình|vừa|chậm|theo dõi|cục bộ/.test(s)) return 'warning';
  if (kind === 'loss') return /thấp|nhẹ|ít|không/.test(s) ? 'healthy' : 'warning';
  return 'healthy';
};
const toneColor = (tone) => {
  if (tone === 'danger') return colors['status-danger-bright'];
  if (tone === 'warning') return colors['status-warning-bright'];
  return colors['status-healthy-bright'];
};

const ResultScreen = ({ navigation, route }) => {
  const scanId = navigation?.params?.scanId || route?.params?.scanId || '';
  const [isZoomed, setZoomed] = useState(false);
  const [isSaved, setSaved] = useState(false);
  const [open, setOpen] = useState(null);
  const [toast, setToast] = useState({ visible: false, message: '' });
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const toastTimer = useRef(null);
  const reduceMotion = useReduceMotion();
  const zoomAnim = usePersistentAnimatedValue(1);
  const zoomAnimationRef = useRef(null);

  useEffect(() => {
    if (zoomAnimationRef.current) {
      zoomAnimationRef.current.stop();
      zoomAnimationRef.current = null;
    }
    if (reduceMotion) {
      zoomAnim.setValue(isZoomed ? 1.4 : 1);
      return undefined;
    }
    const anim = Animated.timing(zoomAnim, {
      toValue: isZoomed ? 1.4 : 1,
      duration: motionDuration.fast,
      easing: easing.decelerate,
      useNativeDriver: true,
    });
    zoomAnimationRef.current = anim;
    anim.start(() => {
      if (zoomAnimationRef.current === anim) zoomAnimationRef.current = null;
    });
    return () => {
      anim.stop();
      if (zoomAnimationRef.current === anim) zoomAnimationRef.current = null;
    };
  }, [isZoomed, reduceMotion, zoomAnim]);

  // Dừng animation zoom khi unmount.
  useEffect(() => () => {
    if (zoomAnimationRef.current) {
      zoomAnimationRef.current.stop();
      zoomAnimationRef.current = null;
    }
  }, []);

  const showToast = (message, duration = 2400) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ visible: true, message });
    toastTimer.current = setTimeout(() => {
      setToast({ visible: false, message: '' });
      toastTimer.current = null;
    }, duration);
  };

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      setLoading(true);
      setError('');
      try {
        if (!scanId) throw new Error('missing-id');
        const r = await getResult(scanId, { force: reloadKey > 0 });
        if (!alive) return;
        if (isApiError(r) || !r || !r.id) {
          const type = r && r.type;
          setError(
            type === 'timeout' || type === 'aborted'
              ? 'Máy chủ phản hồi quá lâu. Vui lòng thử lại.'
              : 'Không thể kết nối máy chủ để tải kết quả chẩn đoán.'
          );
          setReport(null);
        } else {
          setReport(r);
          setImageFailed(false);
          setSaved(r.is_saved === 1 || r.is_saved === true);
        }
      } catch {
        if (alive) {
          setError('Không thể kết nối máy chủ để tải kết quả chẩn đoán.');
          setReport(null);
        }
      } finally {
        if (alive) setLoading(false);
      }
    };
    load();
    return () => { alive = false; };
  }, [scanId, reloadKey]);

  const retry = () => setReloadKey((k) => k + 1);

  const onBack = () => navigation?.navigate?.('home');
  const onScanAnother = () => navigation?.navigate?.('camera');

  const onSave = async () => {
    if (saving || !report) return;
    const reportId = report.id || '';
    setSaving(true);
    try {
      if (isSaved) {
        const result = await unsaveReport(reportId);
        if (result?.ok !== false) {
          setSaved(false);
          showToast('Đã hủy lưu khỏi sổ theo dõi.');
        } else {
          showToast(result?.type === 'network' || result?.type === 'timeout'
            ? 'Không kết nối được máy chủ. Vui lòng thử lại.'
            : 'Lỗi lưu báo cáo.');
        }
      } else {
        const result = await saveReport(report);
        if (result?.ok !== false) {
          setSaved(true);
          showToast(`Đã lưu mẫu #${reportId || '-'} vào sổ theo dõi!`);
        } else {
          showToast(result?.type === 'network' || result?.type === 'timeout'
            ? 'Không kết nối được máy chủ. Vui lòng thử lại.'
            : 'Lỗi lưu báo cáo.');
        }
      }
    } catch {
      showToast('Lỗi lưu báo cáo.');
    } finally {
      setSaving(false);
    }
  };

  const shareResult = async () => {
    if (!report) return;
    const text = `Báo cáo DetectPlanet #${report.id || '-'} | ${report.crop || 'Cây'}: ${report.disease || 'Chưa rõ'} (${report.confidence || '0'}%)`;
    try {
      await Share.share({ message: text });
    } catch {
      showToast('Không thể chia sẻ kết quả.');
    }
  };

  // Chuyển nguyên kết quả chẩn đoán sang màn Chat để hỏi đáp tiếp với AI.
  const askAI = () => {
    if (!report) return;
    navigation?.navigate?.('chat', {
      scanContext: {
        at: Date.now(),
        id: report.id,
        crop: report.crop,
        disease: report.disease,
        pathogen: report.pathogen,
        severity: report.severity,
        confidence: report.confidence,
        recommendation: report.recommendation,
      },
    });
  };

  // Báo dịch ngoài đồng — prefill cây + bệnh từ kết quả chẩn đoán.
  const reportDisease = () => {
    if (!report) return;
    navigation?.navigate?.('report', {
      crop: report.crop,
      diseaseLabel: report.disease,
      from: 'result',
      fromParams: { scanId },
    });
  };

  const sevInfo = severityBanner(report?.severity);

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <FadeInView translateY={6} duration={200}>
      <ScreenHeader
        title="Chi tiết chẩn đoán"
        onBack={onBack}
        right={
          <>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={isSaved ? 'Bỏ lưu báo cáo' : 'Lưu báo cáo'}
              accessibilityState={{ disabled: saving, selected: isSaved }}
              disabled={saving}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              onPress={onSave}
              style={{ padding: 6, opacity: saving ? 0.5 : 1 }}>
              <Icon
                name={isSaved ? 'bookmark' : 'bookmark_border'}
                size={18}
                color={isSaved ? colors.primary : colors.muted}
              />
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Chia sẻ kết quả"
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              onPress={shareResult}
              style={{ padding: 6 }}>
              <Icon name="share" size={18} color={colors.muted} />
            </TouchableOpacity>
          </>
        }
      />
      </FadeInView>

      <ScrollView
        contentContainerStyle={{
          paddingTop: spacing['space-lg'],
          paddingBottom: 130,
          paddingHorizontal: spacing.gutter,
          gap: 14,
        }}>
        {loading ? (
          <Card style={styles.card} padding={20}>
            <View style={{ alignItems: 'center', gap: 10, paddingVertical: 12 }}>
              <ActivityIndicator size="small" color={colors.primary} />
              <Text style={[typography.body.md, { color: colors.muted, textAlign: 'center' }]}>
                Đang tải kết quả chẩn đoán...
              </Text>
            </View>
          </Card>
        ) : error || !report ? (
          <Card style={styles.card} padding={16}>
            <Text style={[typography.headline.sm, { color: colors['on-surface'] }]}>
              Không thể tải kết quả
            </Text>
            <Text style={[typography.body.md, { color: colors.muted, marginTop: 6 }]}>
              {error || 'Không tìm thấy kết quả chẩn đoán cho mẫu này.'}
            </Text>
            <Button
              variant="primary"
              onPress={retry}
              style={{ marginTop: 12 }}
              accessibilityLabel="Thử lại tải kết quả">
              Thử lại
            </Button>
          </Card>
        ) : (
        <>
        {/* Leaf image viewport — only when the scan actually has a photo.
            A empty 4:3 box with floating confidence badges (độ chính xác theo
            vùng) is meaningless without pixels underneath, so we degrade to a
            single compact info row instead. */}
        {report.image && !imageFailed ? (
          <View style={[styles.leafWrap, isZoomed && { overflow: 'visible' }]}>
            <Animated.Image
              source={{ uri: report.image }}
              style={[styles.leafImg, { transform: [{ scale: zoomAnim }] }]}
              resizeMode="cover"
              onError={(e) => {
                console.warn('Result image load error:', e.nativeEvent?.error);
                setImageFailed(true);
              }}
            />

            {/* Detections — confidence badges with green border, no icons */}
            {(report.detections || []).map((d) => (
              <View key={d.id} style={[styles.detBox, {
                top: d.top, left: d.left,
                borderColor: colors.primary,
                backgroundColor: colors['primary-subtle'],
              }]}>
                <Text style={[typography.label.sm, {
                  color: colors['on-primary'],
                  backgroundColor: colors.primary,
                  paddingHorizontal: 5,
                  paddingVertical: 1,
                  borderRadius: 4,
                  fontWeight: '700',
                }]}>
                  {d.confidence}
                </Text>
              </View>
            ))}

            {/* Plant tag — green dot + text */}
            <View style={styles.leafBadge}>
              <View style={[styles.statusDot, { backgroundColor: colors.primary }]} />
              <Text style={[typography.body.sm, { color: colors['on-surface'], fontWeight: '700' }]} numberOfLines={1}>
                {report.crop || 'Cây trồng'}
              </Text>
            </View>

            {/* Zoom toggle — text only */}
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityState={{ expanded: isZoomed }}
              accessibilityLabel={isZoomed ? 'Thu nhỏ ảnh' : 'Phóng to ảnh'}
              activeOpacity={0.8}
              onPress={() => setZoomed((v) => !v)}
              style={styles.leafZoomBtn}>
              <Text style={[typography.body.sm, { color: colors['on-surface'], fontWeight: '600' }]}>
                {isZoomed ? 'Thu nhỏ' : 'Phóng to'}
              </Text>
            </TouchableOpacity>
          </View>
        ) : (
          <Card
            padding={12}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View style={[styles.noImageIcon, { backgroundColor: colors['surface-container-low'] }]}>
              <Icon name="document_scanner" size={18} color={colors.muted} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[typography.body.md, { color: colors['on-surface'], fontWeight: '600' }]} numberOfLines={1}>
                {report.crop || 'Cây trồng'} #{report.id || '-'}
              </Text>
              <Text style={[typography.body.sm, { color: colors.muted }]}>
                {report.image ? 'Không tải được ảnh lá của mẫu này' : 'Mẫu quét này không có ảnh lá.'}
              </Text>
            </View>
          </Card>
        )}

        {/* Primary Diagnosis Card — flat, border-only */}
        <Card style={styles.card} padding={16}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
            <View style={{ flex: 1 }}>
              <Badge severity={sevInfo.severity}>{sevInfo.label}</Badge>

              <Text style={[typography.headline.md, { color: colors['on-surface'], marginTop: 8 }]}>
                {report.crop || 'Cây trồng'} — {report.disease || 'Chưa xác định'}
              </Text>

              {report.pathogen && report.pathogen !== '—' && report.pathogen !== '-' ? (
                <Text style={[typography.body.sm, { color: colors.muted, fontStyle: 'italic', marginTop: 2 }]}>
                  Tên khoa học: {report.pathogen}
                </Text>
              ) : null}
            </View>

            {/* Confidence Gauge (ProgressCircle kept — data viz) */}
            <View style={{ alignItems: 'center' }}>
              <ConfidenceGauge value={Number(report.confidence) || 0} />
              <Text style={[typography.body.sm, { color: colors.muted, marginTop: 4 }]}>Độ tin cậy</Text>
            </View>
          </View>

          {/* Status Matrix — text + colored dot */}
          <View style={[styles.statusMatrix, { marginTop: 14 }]}>
            <View style={styles.statusCell}>
              <View style={[styles.statusCellDot, { backgroundColor: toneColor(toneForValue(report.status.spread, 'spread')) }]} />
              <Text style={[typography.body.sm, { color: colors.muted }]}>Mức độ lây lan</Text>
              <Text style={[typography.body.md, { color: colors['on-surface'], fontWeight: '700', marginTop: 2, textAlign: 'center' }]}>
                {report.status.spread || 'Theo dõi'}
              </Text>
            </View>
            <View style={styles.statusCell}>
              <View style={[styles.statusCellDot, { backgroundColor: toneColor(toneForValue(report.status.stage, 'stage')) }]} />
              <Text style={[typography.body.sm, { color: colors.muted }]}>Giai đoạn</Text>
              <Text style={[typography.body.md, { color: colors['on-surface'], fontWeight: '700', marginTop: 2, textAlign: 'center' }]}>
                {report.status.stage || 'Giai đoạn đầu'}
              </Text>
            </View>
            <View style={styles.statusCell}>
              <View style={[styles.statusCellDot, { backgroundColor: toneColor(toneForValue(report.status.loss, 'loss')) }]} />
              <Text style={[typography.body.sm, { color: colors.muted }]}>Thiệt hại ước tính</Text>
              <Text style={[typography.body.md, { color: colors['on-surface'], fontWeight: '700', marginTop: 2, textAlign: 'center' }]}>
                {report.status.loss || 'Thấp'}
              </Text>
            </View>
          </View>
        </Card>

        {/* Treatment Protocol Accordion — numbered indicators, no icons */}
        <View style={{ gap: 8 }}>
          <SectionHeader
            title={report.severity === 'healthy' ? 'Chăm sóc & phòng bệnh' : 'Phác đồ can thiệp'}
          />

          {report.accordion.length === 0 ? (
            <Card style={styles.accordionEmpty} padding={16}>
              <Text style={[typography.body.md, { color: colors.muted, textAlign: 'center' }]}>
                {report.severity === 'healthy'
                  ? 'Cây khỏe — không cần phác đồ điều trị, chỉ cần theo dõi tiếp.'
                  : 'Chưa có phác đồ điều trị chi tiết cho mẫu này.'}
              </Text>
            </Card>
          ) : (
            report.accordion.map((item, idx) => {
              const isOpen = open === item.id;
              return (
                <Card key={item.id} style={styles.accordionCard} padding={0}>
                  <TouchableOpacity
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: isOpen }}
                    accessibilityLabel={`${item.title}. ${item.subtitle || ''}`}
                    onPress={() => setOpen(isOpen ? null : item.id)}
                    style={styles.accordionHeader}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                      <View style={[styles.accordionIcon, { backgroundColor: isOpen ? colors['primary-subtle'] : colors['surface-container-low'] }]}>
                        <Text style={[typography.body.sm, {
                          color: isOpen ? colors.primary : colors.muted,
                          fontWeight: '700',
                        }]}>
                          {idx + 1}
                        </Text>
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={[typography.body.md, { color: colors['on-surface'], fontWeight: '600' }]} numberOfLines={1}>
                          {item.title}
                        </Text>
                        <Text style={[typography.body.sm, { color: colors.muted }]} numberOfLines={1}>
                          {item.subtitle}
                        </Text>
                      </View>
                    </View>
                    <View style={styles.chevronWrap}>
                      <View style={[styles.chevronIcon, { transform: [{ rotate: isOpen ? '135deg' : '-45deg' }] }]} />
                    </View>
                  </TouchableOpacity>

                  {isOpen ? (
                    <FadeInView style={styles.accordionContent} translateY={-6} duration={motionDuration.fast}>
                      {item.sections.map((s, i) => (
                        <View key={i} style={styles.accordionSection}>
                          {s.title ? (
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                              {s.badge ? (
                                <View style={styles.sectionBadge}>
                                  <Text style={[typography.body.sm, { color: colors.primary, fontWeight: '700' }]}>
                                    {s.badge}
                                  </Text>
                                </View>
                              ) : null}
                              <Text style={[typography.body.md, { color: colors['on-surface'], fontWeight: '600' }]}>
                                {s.title}
                              </Text>
                            </View>
                          ) : null}
                          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
                            <Text style={[typography.body.sm, { color: colors.primary, marginTop: 2 }]}>
                              •
                            </Text>
                            <Text style={[typography.body.md, { color: colors['on-surface-variant'], flex: 1, lineHeight: 20 }]}>
                              {s.body}
                            </Text>
                          </View>
                        </View>
                      ))}
                    </FadeInView>
                  ) : null}
                </Card>
              );
            })
          )}
        </View>

        {/* Consult card — chuyển kết quả sang trợ lý AI để hỏi đáp */}
        <Card style={styles.consultCard} padding={16}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={[styles.consultIconWrap, { backgroundColor: colors['primary-subtle'] }]}>
              <View style={[styles.statusDot, { backgroundColor: colors.primary }]} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[typography.headline.sm, { color: colors['on-surface'], fontWeight: '700' }]}>
                Tư vấn AI
              </Text>
              <Text style={[typography.body.sm, { color: colors.muted, marginTop: 2 }]}>
                Hỏi tiếp về cách xử lý và phòng bệnh cho mẫu lá này
              </Text>
            </View>
          </View>

          <Button
            variant="outline"
            onPress={askAI}
            style={styles.consultBtn}
            accessibilityLabel="Hỏi AI về kết quả chẩn đoán này">
            Hỏi AI về kết quả này
          </Button>
          <Button
            variant="text"
            onPress={reportDisease}
            iconName="send"
            style={{ marginTop: 4 }}
            accessibilityLabel="Báo dịch ngoài đồng cho cộng đồng">
            Báo dịch ngoài đồng
          </Button>
        </Card>
        </>
        )}
      </ScrollView>

      {/* Fixed bottom action bar — text only, no icon buttons.
          Save/bookmark action now lives in the inline title bar (avoid duplication). */}
      {!loading && !error && report ? (
      <View style={styles.quickBar}>
        <Button
          variant="primary"
          onPress={onScanAnother}
          style={styles.quickMainBtn}
          accessibilityLabel="Quét mẫu lá khác">
          Quét mẫu lá khác
        </Button>

        <Button
          variant="outline"
          onPress={shareResult}
          style={styles.quickSaveBtn}
          accessibilityLabel="Chia sẻ">
          Chia sẻ
        </Button>
      </View>
      ) : null}

      {/* Clean Toast — text only, no check_circle icon */}
      {toast.visible ? (
        <FadeInView style={[styles.toast, shadowFlat]} translateY={12} duration={motionDuration.fast}>
          <Text style={[typography.body.md, { color: colors.primary, fontWeight: '600' }]}>
            {toast.message}
          </Text>
        </FadeInView>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  noImageIcon: {
    width: 36,
    height: 36,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  leafWrap: {
    position: 'relative',
    width: '100%',
    aspectRatio: 4 / 3,
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: colors['surface-container-low'],
    borderWidth: 1,
    borderColor: colors.outline,
  },
  leafImg: { width: '100%', height: '100%' },
  detBox: {
    position: 'absolute',
    borderRadius: 6,
    borderWidth: 1.5,
    padding: 3,
    minWidth: 64,
  },
  leafBadge: {
    position: 'absolute',
    bottom: 10,
    left: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: colors['surface-overlay'],
    borderWidth: 1,
    borderColor: colors.outline,
  },
  leafZoomBtn: {
    position: 'absolute',
    bottom: 10,
    right: 10,
    minWidth: 72,
    height: 44,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: colors['surface-container-low'],
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.outline,
  },
  statusMatrix: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 14,
    backgroundColor: colors['surface-container-low'],
    borderRadius: 8,
    padding: 10,
    borderWidth: 1,
    borderColor: colors.outline,
  },
  statusCell: { flex: 1, alignItems: 'center', gap: 4 },
  statusCellDot: { width: 6, height: 6, borderRadius: 3 },
  accordionCard: {
    marginBottom: 8,
    overflow: 'hidden',
  },
  accordionEmpty: {
    marginBottom: 8,
  },
  accordionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 14,
  },
  accordionIcon: {
    width: 26,
    height: 26,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.outline,
  },
  chevronWrap: {
    padding: 4,
  },
  chevronIcon: {
    width: 18,
    height: 18,
    borderWidth: 1.5,
    borderColor: colors.muted,
    borderStyle: 'solid',
    borderTopWidth: 0,
    borderRightWidth: 0,
    transform: [{ rotate: '45deg' }],
  },
  accordionContent: {
    paddingHorizontal: 14,
    paddingBottom: 14,
    gap: 8,
  },
  accordionSection: {
    backgroundColor: colors['surface-container-low'],
    padding: 12,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.outline,
  },
  sectionBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: colors['primary-fixed'],
  },
  consultCard: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.outline,
  },
  consultIconWrap: {
    width: 36,
    height: 36,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.outline,
  },
  consultBtn: {
    backgroundColor: colors['primary-fixed'],
    borderRadius: 8,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 8,
  },
  quickBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    paddingHorizontal: spacing.gutter,
    paddingBottom: 20,
    paddingTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.outline,
  },
  quickMainBtn: {
    flex: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 8,
    paddingVertical: 12,
  },
  quickSaveBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    height: 42,
    paddingHorizontal: 12,
    borderRadius: 6,
  },
  toast: {
    position: 'absolute',
    bottom: 96,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 6,
    backgroundColor: colors['primary-fixed'],
  },
});

export default ResultScreen;
