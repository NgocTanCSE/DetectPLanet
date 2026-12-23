/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * ScanScreen — DetectPlanet Realtime Diagnostic Scan
 *
 * Clean, farmer-focused diagnostic interface. Eliminates sci-fi cyber
 * decorations and tech jargon with professional agricultural status.
 * Text-only status indicators, numbered pipeline steps, no corner brackets.
 */
import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  Image,
  ScrollView,
  StyleSheet,
} from 'react-native';
import { colors, typography, spacing } from '../utils/theme';
import ProgressCircle from '../components/layout/ProgressCircle';
import { emptyScanSession } from '../utils/dto';
import { fetchScanSession, analyzeImage, isApiError } from '../services/api';
import { Card, Button, EmptyState, ScreenHeader } from '../components';
import { FadeInView } from '../components/motion';

const ScanScreen = ({ navigation, route }) => {
  const passedImageUri = navigation?.params?.imageUri || route?.params?.imageUri || '';
  const passedBase64 = navigation?.params?.base64 || route?.params?.base64 || '';
  const passedCrop = navigation?.params?.crop || route?.params?.crop || '';
  const passedCropLabel = navigation?.params?.cropLabel || route?.params?.cropLabel || '';

  const [progress, setProgress] = useState(8);
  const [session, setSession] = useState(emptyScanSession());
  const [analysisDone, setAnalysisDone] = useState(false);
  const [displayDone, setDisplayDone] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const controllerRef = useRef(null);

  useEffect(() => () => {
    if (controllerRef.current) controllerRef.current.abort();
  }, []);

  // Call AI diagnosis API (có AbortController để huỷ khi unmount / người dùng huỷ)
  useEffect(() => {
    let isMounted = true;
    const controller = new AbortController();
    controllerRef.current = controller;
    setSession(emptyScanSession());
    setAnalysisDone(false);
    setDisplayDone(false);
    setErrorMsg('');
    setProgress(8);

    const isAborted = () => !isMounted || controller.signal.aborted;

    const runAnalysis = async () => {
      try {
        if (passedImageUri || passedBase64) {
          const res = await analyzeImage(
            passedImageUri,
            passedBase64,
            passedCrop,
            passedCropLabel,
            { signal: controller.signal },
          );
          if (isAborted()) return;
          if (res && res.id && !isApiError(res)) {
            setSession(res);
            setAnalysisDone(true);
          } else if (isApiError(res)) {
            const type = res.type;
            if (type === 'aborted') return; // người dùng huỷ → không báo lỗi mạng
            setErrorMsg(
              type === 'timeout'
                ? 'Máy chủ phân tích phản hồi quá lâu. Vui lòng thử lại.'
                : (res.message || res.error || 'Không thể kết nối tới máy chủ phân tích.')
            );
          } else {
            setErrorMsg('Không thể kết nối tới máy chủ phân tích.');
          }
        } else {
          const s = await fetchScanSession({ signal: controller.signal });
          if (isAborted()) return;
          if (isApiError(s)) {
            if (s.type === 'aborted') return;
            setErrorMsg('Không thể tải phiên phân tích. Vui lòng thử lại.');
          } else {
            setSession(s);
            setAnalysisDone(true);
          }
        }
      } catch (err) {
        if (isAborted() || err?.name === 'AbortError') return;
        setErrorMsg('Lỗi kết nối máy chủ phân tích.');
      }
    };
    runAnalysis();
    return () => {
      isMounted = false;
      controller.abort();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [passedImageUri, passedBase64, passedCrop, passedCropLabel, reloadKey]);

  // Progress while waiting for API: tăng dần tới ~90%, không đứng im.
  useEffect(() => {
    if (analysisDone || errorMsg) return undefined;
    const timer = setInterval(() => {
      setProgress((p) => {
        if (p >= 90) return 90;
        const step = Math.max(1, Math.round((90 - p) * 0.08));
        return Math.min(90, p + step);
      });
    }, 300);
    return () => clearInterval(timer);
  }, [analysisDone, errorMsg]);

  // Khi API xong: hoàn tất nhanh 90% → 100%, sau đó mới báo "Đã hoàn tất".
  useEffect(() => {
    if (!analysisDone) return undefined;
    const timer = setInterval(() => {
      setProgress((p) => {
        if (p >= 100) {
          clearInterval(timer);
          setDisplayDone(true);
          return 100;
        }
        return Math.min(100, p + 10);
      });
    }, 60);
    return () => clearInterval(timer);
  }, [analysisDone]);

  const abortCurrent = () => {
    if (controllerRef.current) {
      controllerRef.current.abort();
      controllerRef.current = null;
    }
  };
  const leaveToCamera = () => {
    abortCurrent();
    navigation?.navigate?.('camera');
  };
  const onBack = leaveToCamera;
  const onCancel = leaveToCamera;
  const onRetry = () => {
    abortCurrent();
    setProgress(8);
    setDisplayDone(false);
    setErrorMsg('');
    setReloadKey((k) => k + 1);
  };
  const onContinue = () => {
    if (!session.id) return;
    navigation?.navigate?.('result', { scanId: session.id });
  };

  const pending = !displayDone && !errorMsg;
  const statusText = errorMsg
    ? 'Phân tích chưa hoàn tất'
    : displayDone
      ? 'Đã hoàn tất phân tích'
      : 'Đang đối chiếu dữ liệu';

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <FadeInView translateY={6} duration={200}>
        <ScreenHeader
          title="Đang phân tích"
          subtitle={errorMsg ? 'Cần thử lại' : displayDone ? 'Đã hoàn tất' : 'AI đang đối chiếu dữ liệu'}
          onBack={onBack}
        />
      </FadeInView>

      <ScrollView
        contentContainerStyle={{
          paddingTop: spacing['space-lg'],
          paddingBottom: 96,
          paddingHorizontal: spacing.gutter,
          gap: spacing['space-md'],
        }}>
        {/* Status header — text only, no eco icon */}
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <View style={styles.statusPill}>
            <View style={[styles.statusDot, {
              backgroundColor: errorMsg ? colors['status-danger'] : colors.primary,
            }]} />
            <Text style={[typography.body.sm, {
              color: errorMsg ? colors['status-danger'] : colors.primary,
              fontWeight: '600',
            }]}>
              {statusText}
            </Text>
          </View>
          {/* Model label — green dot + text, no eco icon */}
          <View style={styles.modelPill}>
            <View style={[styles.statusDot, { backgroundColor: colors.primary }]} />
            <Text style={[typography.body.sm, { color: colors.muted, fontWeight: '500' }]}>
              Nhận diện bệnh hại
            </Text>
          </View>
        </View>

        {/* Error message banner */}
        {errorMsg ? (
          <FadeInView>
          <Card style={styles.errorBanner}>
            <Text style={[typography.body.md, { color: colors['on-danger-bg'], fontWeight: '700' }]}>
              Thông báo phân tích
            </Text>
            <Text style={[typography.body.sm, { color: colors['on-surface'] }]}>{errorMsg}</Text>
            <View style={styles.errorActions}>
              <Button variant="primary" onPress={onRetry} style={styles.errorBtn} accessibilityLabel="Thử phân tích lại">
                Thử lại
              </Button>
              <Button variant="outline" onPress={onCancel} style={styles.errorBtn} accessibilityLabel="Chụp lại ảnh khác">
                Chụp lại ảnh khác
              </Button>
            </View>
          </Card>
          </FadeInView>
        ) : null}

        {/* Clean viewport — no corner brackets */}
        <View style={styles.viewport}>
          {passedImageUri || session.image ? (
            <Image
              source={{ uri: passedImageUri || session.image }}
              style={styles.viewportImg}
              resizeMode="cover"
              onError={(e) => console.warn('Scan viewport image error:', e.nativeEvent?.error)}
            />
          ) : (
            <View style={[styles.viewportImg, { backgroundColor: colors['surface-container-low'] }]} />
          )}

          {/* Data-driven detection boxes */}
          {(session.detections || []).map((d) => {
            const c = colors.primary;
            return (
              <View key={d.id} style={[styles.bBox, {
                top: d.top, left: d.left,
                borderColor: c,
                backgroundColor: colors['primary-subtle'],
              }]}>
                <Text style={[typography.label.sm, {
                  fontSize: 11,
                  color: colors['on-primary'],
                  backgroundColor: c,
                  paddingHorizontal: 5,
                  paddingVertical: 1,
                  borderRadius: 4,
                  fontWeight: '700',
                }]}>
                  {d.confidence}
                </Text>
              </View>
            );
          })}

          {/* Detection tag — green dot + text */}
          <View style={styles.detectTag}>
            <View style={[styles.statusDot, { backgroundColor: colors.primary }]} />
            <Text style={[typography.body.sm, { color: colors['on-surface'], fontWeight: '600', flex: 1 }]} numberOfLines={2}>
              {session.disease
                ? `${session.disease} (${session.confidence}%)`
                : errorMsg
                  ? 'Chưa có kết quả phân tích'
                  : 'Đang trích xuất triệu chứng trên lá...'}
            </Text>
          </View>
        </View>

        {/* Progress Card — flat, no shadow */}
        {!errorMsg ? (
          <FadeInView key={displayDone ? 'done' : 'pending'} translateY={6} duration={200}>
          <Card style={styles.progressCard}>
            <View style={{ flex: 1, paddingRight: 12 }}>
              <Text style={[typography.label.sm, { color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.5 }]}>
                Tiến trình chẩn đoán
              </Text>
              <Text style={[typography.headline.md, { color: colors['on-surface'], marginTop: 2 }]}>
                {displayDone ? 'Đã tìm thấy kết quả' : 'Đang xử lý mẫu...'}
              </Text>
              <Text style={[typography.body.sm, { color: colors.muted, marginTop: 4 }]}>
                {displayDone
                  ? 'Kết quả chẩn đoán đã sẵn sàng.'
                  : 'Hệ thống đang so khớp đốm lá với dữ liệu bệnh cây trồng.'}
              </Text>
            </View>
            <ProgressCircle progress={progress} size={70} strokeWidth={6}>
              <Text style={[typography.label.lg, { color: colors.primary, fontWeight: '700' }]}>
                {progress}%
              </Text>
            </ProgressCircle>
          </Card>
          </FadeInView>
        ) : null}

        {/* Diagnostic pipeline — numbered dots instead of icons */}
        {!errorMsg ? (
          <Card style={styles.stepper}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Text style={[typography.body.md, { color: colors['on-surface'], fontWeight: '600' }]}>
                Quy trình xử lý mẫu
              </Text>
              <Text style={[typography.body.sm, { color: colors.primary, fontWeight: '700' }]}>
                {session.pipeline && session.pipeline.length > 0
                  ? `${session.pipeline.filter((s) => s.active).length} / ${session.pipeline.length} bước`
                  : 'Đang chuẩn bị'}
              </Text>
            </View>
            <View style={{ gap: 12 }}>
              {session.pipeline.length === 0 ? (
                <EmptyState message="Đang khởi tạo quy trình..." />
              ) : (
                session.pipeline.map((step, idx) => (
                  <View key={step.id} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                    <View style={[
                      styles.stepNumber,
                      { backgroundColor: step.active ? colors['primary-subtle'] : colors['surface-container-low'] },
                    ]}>
                      <Text style={[typography.body.sm, {
                        color: step.active ? colors.primary : colors.muted,
                        fontWeight: '700',
                      }]}>
                        {idx + 1}
                      </Text>
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                        <Text style={[typography.body.md, {
                          color: step.active ? colors['on-surface'] : colors.muted,
                          fontWeight: step.active ? '600' : '400',
                          flex: 1,
                        }]} numberOfLines={1}>
                          {step.title}
                        </Text>
                        <Text style={[typography.body.sm, { color: step.active ? colors.primary : colors.muted }]}>
                          {step.status}
                        </Text>
                      </View>
                      <Text style={[typography.body.sm, { color: step.active ? colors['on-surface-variant'] : colors.muted }]} numberOfLines={1}>
                        {step.desc}
                      </Text>
                    </View>
                  </View>
                ))
              )}
            </View>
          </Card>
        ) : null}

        {/* Action button — tiếp tục khi xong, hủy khi đang xử lý */}
        <FadeInView key={displayDone ? 'continue' : errorMsg ? 'err' : 'cancel'} style={{ alignItems: 'center', marginTop: 4 }}>
          {displayDone ? (
            <Button variant="primary" onPress={onContinue} style={styles.continueBtn} accessibilityLabel="Tiếp tục xem kết quả">
              Tiếp tục xem kết quả
            </Button>
          ) : errorMsg ? null : (
            <Button variant="outline" onPress={onCancel} style={styles.cancelBtn} accessibilityLabel="Hủy bỏ phân tích">
              Hủy bỏ phân tích
            </Button>
          )}
        </FadeInView>

        {/* Footer */}
        {!errorMsg && (
          <View style={styles.telemetryFooter}>
            <Text style={[typography.body.sm, { color: colors.muted, textAlign: 'center' }]}>
              {pending ? 'Thời gian phân tích tùy thuộc chất lượng ảnh và kết nối mạng.' : 'Bạn có thể hỏi thêm AI về kết quả sau khi xem xong.'}
            </Text>
          </View>
        )}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 8,
  },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  modelPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors['surface-container-low'],
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  errorBanner: {
    borderRadius: 8,
    padding: spacing['space-md'],
    gap: 8,
    backgroundColor: colors['error-container'],
  },
  errorActions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 4,
  },
  errorBtn: {
    flex: 1,
  },
  viewport: {
    position: 'relative',
    width: '100%',
    aspectRatio: 4 / 3.4,
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: colors['surface-container-low'],
    borderWidth: 1,
    borderColor: colors.outline,
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewportImg: { width: '100%', height: '100%' },
  bBox: {
    position: 'absolute',
    borderRadius: 6,
    borderWidth: 1.5,
    padding: 3,
    minWidth: 64,
  },
  detectTag: {
    position: 'absolute',
    bottom: 12,
    left: 12,
    right: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.outline,
  },
  progressCard: {
    width: '100%',
    borderRadius: 8,
    padding: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderColor: colors.outline,
  },
  stepper: {
    width: '100%',
    borderRadius: 8,
    padding: 16,
    borderWidth: 1,
    borderColor: colors.outline,
  },
  stepNumber: {
    width: 26,
    height: 26,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
    borderWidth: 1,
    borderColor: colors.outline,
  },
  telemetryFooter: {
    width: '100%',
    backgroundColor: colors['surface-container-low'],
    borderRadius: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.outline,
  },
  cancelBtn: {
    minWidth: 150,
  },
  continueBtn: {
    minWidth: 150,
  },
});

export default ScanScreen;
