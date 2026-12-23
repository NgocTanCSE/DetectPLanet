/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * HomeScreen — DetectPlanet Home (Minimalist Layout + Saved Reports)
 *
 * Clean white-canvas layout: green accent, white cards, green-dot brand mark.
 * Hero CTA, stat cards without icons, recent scan carousel, and a
 * saved-reports preview section fed by the backend API.
 *
 * Saved reports are fetched from GET /history (filtered by is_saved),
 * and saved/unsaved via POST /history/{id}/save + /history/{id}/unsave.
 */
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  Image,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  Linking,
  Alert,
  Platform,
  ActivityIndicator,
  RefreshControl,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, spacing, typography, interactive, radius } from '../utils/theme';
import { useTopInset } from '../components/layout/AppHeader';
import { BOTTOM_NAV_HEIGHT } from '../components/layout/BottomNav';
import Icon from '../icons';
import { fetchHome, fetchUnreadCount } from '../services/api';
import { getSavedReports } from '../services/storage';
import { getCurrentUser, onAuthStateChanged } from '../services/auth';
import { Badge, Button, Card, SectionHeader, EmptyState } from '../components';
import { FadeInView } from '../components/motion';
import { staggerDelay } from '../utils/motion';

const isWeb = Platform.OS === 'web';
const DESKTOP_BREAKPOINT = 768;
const CONTAINER_MAX = 1024;
const EMPTY_STAT = [{ label: 'Chưa có dữ liệu', value: '—', color: 'primary' }];
const ARTICLE_ACTION_LABELS = { learn: 'Đọc thêm', read: 'Đọc bài', watch: 'Xem video' };

const ScanCard = React.memo(function ScanCard({ scan, onPress, style }) {
  const [hovered, setHovered] = useState(false);

  return (
    <TouchableOpacity
      activeOpacity={0.9}
      accessibilityRole="button"
      accessibilityLabel={`${scan.plant || 'Mẫu lá'} ${scan.disease || ''} ${scan.confidence != null ? `${scan.confidence}%` : ''}`.trim()}
      onPress={() => onPress?.(scan.id)}
      style={[styles.scanCard, style, hovered && isWeb && interactive.hover.card]}
      onMouseEnter={() => isWeb && setHovered(true)}
      onMouseLeave={() => isWeb && setHovered(false)}>
      <View style={styles.scanImgWrap}>
        {scan.image ? (
          <Image source={{ uri: scan.image }} style={styles.scanImg} resizeMode="cover" />
        ) : (
          <View style={[styles.scanImg, styles.scanImgEmpty]}>
            <Icon name="document_scanner" size={22} color={colors.muted} />
          </View>
        )}
        <Badge severity={scan.severity} style={styles.scanBadge}>
          {scan.label || 'Chưa rõ'}
        </Badge>
      </View>
      <View style={styles.scanBody}>
        <Text style={[typography.body.sm, { color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.5 }]}>
          {scan.plant}
        </Text>
        <Text style={[typography.body.md, { color: colors['on-surface'], fontWeight: '600' }]} numberOfLines={1}>
          {scan.disease}
        </Text>
        <View style={styles.scanMeta}>
          <Text style={[typography.body.sm, { color: colors.muted }]} numberOfLines={1}>
            {scan.time}
          </Text>
          <Text style={[typography.body.sm, { color: colors.primary, fontWeight: '700' }]}>
            {scan.confidence}%
          </Text>
        </View>
      </View>
    </TouchableOpacity>
  );
});

const ArticleCard = React.memo(function ArticleCard({ article, onPress }) {
  const [hovered, setHovered] = useState(false);

  return (
    <Card
      padding={0}
      onPress={() => onPress?.(article.url)}
      style={[styles.articleCard, hovered && isWeb && interactive.hover.card]}
      onMouseEnter={() => isWeb && setHovered(true)}
      onMouseLeave={() => isWeb && setHovered(false)}>
      {article.image ? (
        <Image
          source={{ uri: article.image }}
          style={styles.articleImg}
          resizeMode="cover"
        />
      ) : null}
      <View style={styles.articleBody}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
          <View style={[styles.articleTag, { backgroundColor: colors['surface-container-low'] }]}>
            <Text style={[typography.body.sm, { color: colors.primary, fontWeight: '600' }]}>
              {article.label}
            </Text>
          </View>
          <Text style={[typography.body.sm, { color: colors.muted }]}>{article.time}</Text>
        </View>
        <Text style={[typography.body.md, { color: colors['on-surface'], fontWeight: '600', marginBottom: 8 }]} numberOfLines={2}>
          {article.title}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={[typography.body.md, { color: colors.primary, fontWeight: '600' }]}>
            {ARTICLE_ACTION_LABELS[article.action] || 'Đọc thêm'}
          </Text>
          <Text style={[typography.body.sm, { color: colors.primary }]}>›</Text>
        </View>
      </View>
    </Card>
  );
});

const QuickChip = React.memo(function QuickChip({ icon, label, onPress }) {
  const [hovered, setHovered] = useState(false);

  return (
    <TouchableOpacity
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={[styles.quickChip, hovered && isWeb && interactive.hover.surface]}
      onMouseEnter={() => isWeb && setHovered(true)}
      onMouseLeave={() => isWeb && setHovered(false)}>
      <Icon name={icon} size={16} color={colors.primary} />
      <Text style={[typography.label.md, { color: colors['on-surface'] }]}>{label}</Text>
    </TouchableOpacity>
  );
});

const SavedReportRow = React.memo(function SavedReportRow({ report, onPress }) {
  const [hovered, setHovered] = useState(false);
  const cropName = report.cropLabel || report.crop || 'Cây trồng';
  const disease = report.title || report.disease;

  return (
    <Card
      onPress={() => onPress?.(report.id)}
      style={[styles.savedRow, hovered && isWeb && interactive.hover.card]}
      onMouseEnter={() => isWeb && setHovered(true)}
      onMouseLeave={() => isWeb && setHovered(false)}
      padding={10}>
      {report.image ? (
        <Image
          source={{ uri: report.image }}
          style={styles.savedThumb}
          resizeMode="cover"
        />
      ) : (
        <View style={[styles.savedThumb, styles.savedThumbEmpty]}>
          <Icon name="document_scanner" size={18} color={colors.muted} />
        </View>
      )}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[typography.body.md, { color: colors['on-surface'], fontWeight: '600' }]} numberOfLines={1}>
          {disease ? `${cropName} — ${disease}` : cropName}
        </Text>
        <Text style={[typography.body.sm, { color: colors.muted }]} numberOfLines={1}>
          {report.time || report.id || ''}
        </Text>
      </View>
      <Text style={[typography.body.sm, { color: colors.primary, fontWeight: '700' }]}>
        {report.confidence ? `${report.confidence}%` : ''}
      </Text>
    </Card>
  );
});

const HomeScreen = ({ navigation }) => {
  const topInset = useTopInset();
  const insets = useSafeAreaInsets();
  const [stats, setStats] = useState([]);
  const [recentScans, setRecentScans] = useState([]);
  const [articles, setArticles] = useState([]);
  const [savedReports, setSavedReports] = useState([]);
  const [user, setUser] = useState(getCurrentUser());
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const { width } = useWindowDimensions();
  const isDesktop = width >= DESKTOP_BREAKPOINT;
  const bottomInset = insets?.bottom || 0;
  const navigate = navigation?.navigate;

  useEffect(() => {
    let alive = true;
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;
    const force = reloadToken > 0;

    const load = async () => {
      setLoading(true);
      setError('');
      try {
        // Parallel + cache/dedupe in services; retry/refresh bypasses cache
        // and aborts any previous in-flight request on unmount/reload.
        const [homeRes, savedRes] = await Promise.all([
          fetchHome({ signal: controller?.signal, force }),
          getSavedReports({ signal: controller?.signal, force }),
        ]);
        if (!alive) return;
        if (!homeRes || homeRes.errored || homeRes.error) {
          setError(
            (homeRes && (homeRes.error || homeRes.message)) ||
            'Không thể tải dữ liệu. Kiểm tra kết nối mạng.',
          );
        } else {
          setStats(homeRes.stats || []);
          setRecentScans((homeRes.recent || []).slice(0, 3));
          setArticles((homeRes.articles || []).slice(0, 3));
        }
        setSavedReports((savedRes || []).slice(0, 3));
      } catch {
        if (alive) setError('Không thể tải dữ liệu. Kiểm tra kết nối mạng.');
      } finally {
        if (alive) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    };
    load();
    return () => {
      alive = false;
      try { controller?.abort?.(); } catch { /* ignore */ }
    };
  }, [reloadToken]);

  const reload = useCallback(() => {
    setRefreshing(true);
    setReloadToken((n) => n + 1);
  }, []);

  // Badge thông báo: hỏi ngay khi mở Trang chủ + mỗi 60s khi app còn mở.
  // Poll định kỳ dùng skipCache để luôn lấy số mới nhất (không bị TTL 20s).
  useEffect(() => {
    let alive = true;
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;
    const tick = async (force = false) => {
      try {
        const d = await fetchUnreadCount({
          signal: controller?.signal,
          ...(force ? { skipCache: true } : {}),
        });
        if (alive && d && !d.errored) setUnread(d.unread || 0);
      } catch {
        /* offline — giữ badge cũ */
      }
    };
    tick();
    const timer = setInterval(() => { tick(true); }, 60000);
    return () => {
      alive = false;
      clearInterval(timer);
      try { controller?.abort?.(); } catch { /* ignore */ }
    };
  }, []);

  // Subscribe to auth state changes (user name greeting updates live).
  useEffect(() => {
    const unsub = onAuthStateChanged((u) => {
      setUser(u);
      // Logout/401 → drop the previous account's unread badge immediately.
      if (!u) setUnread(0);
    });
    return unsub;
  }, []);

  const goScan = useCallback(() => navigate?.('camera'), [navigate]);
  const goHistory = useCallback(() => navigate?.('history'), [navigate]);
  const goAlerts = useCallback(() => navigate?.('alerts'), [navigate]);
  const goGuides = useCallback(() => navigate?.('guides'), [navigate]);
  const goReport = useCallback(() => navigate?.('report', { from: 'home' }), [navigate]);
  const goNotifications = useCallback(() => navigate?.('notifications'), [navigate]);
  const openResult = useCallback((scanId) => navigate?.('result', { scanId }), [navigate]);
  const goArticle = useCallback((url) => {
    const target = url || 'https://agriscan.ai';
    Linking.canOpenURL(target)
      .then((supported) => {
        if (supported) {
          return Linking.openURL(target);
        }
        Alert.alert('Không thể mở', 'Liên kết bài viết không khả dụng.');
        return null;
      })
      .catch(() => {
        Alert.alert('Không thể mở', 'Liên kết bài viết không khả dụng.');
      });
  }, []);
  const contentContainerStyle = useMemo(() => ({
    paddingTop: topInset + spacing['space-lg'],
    paddingBottom: BOTTOM_NAV_HEIGHT + bottomInset + spacing['space-2xl'],
    paddingHorizontal: isDesktop ? spacing['space-xl'] : spacing.gutter,
    gap: spacing['space-lg'],
    ...(isDesktop
      ? { alignSelf: 'center', width: CONTAINER_MAX, marginHorizontal: 'auto' }
      : {}),
  }), [topInset, bottomInset, isDesktop]);
  if (
    loading &&
    stats.length === 0 &&
    recentScans.length === 0 &&
    articles.length === 0 &&
    savedReports.length === 0
  ) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: colors.background,
          alignItems: 'center',
          justifyContent: 'center',
          paddingTop: topInset,
          gap: 10,
        }}>
        <ActivityIndicator size="small" color={colors.primary} />
        <Text style={[typography.body.sm, { color: colors.muted }]}>
          Đang tải dữ liệu...
        </Text>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScrollView
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={reload}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
        contentContainerStyle={contentContainerStyle}>
        {/* Farmer greeting + inline actions — text only, no header */}
        <FadeInView delay={0} translateY={8} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[typography.headline.lg, { color: colors['on-surface'] }]}>
              {user ? `Chào ${user.name || user.email || 'Bạn'}` : 'Chào bạn'}
            </Text>
            <Text style={[typography.body.md, { color: colors.muted, marginTop: 4 }]}>
              Theo dõi sức khỏe đồng ruộng hôm nay
            </Text>
          </View>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={unread > 0 ? `Thông báo, ${unread} chưa đọc` : 'Thông báo'}
            onPress={goNotifications}
            style={styles.bellButton}>
            <Icon name="notifications" size={22} color={colors['on-surface']} />
            {unread > 0 ? (
              <View style={styles.bellBadge}>
                <Text style={styles.bellBadgeText}>{unread > 9 ? '9+' : String(unread)}</Text>
              </View>
            ) : null}
          </TouchableOpacity>
        </FadeInView>

        {error ? (
          <Card padding={14} style={styles.errorCard}>
            <Text style={[typography.body.md, { color: colors['on-surface'], fontWeight: '600' }]}>
              Không thể tải dữ liệu
            </Text>
            <Text style={[typography.body.sm, { color: colors.muted, marginTop: 4 }]}>
              {error}
            </Text>
            <Button
              variant="outline"
              onPress={reload}
              style={{ marginTop: 10, alignSelf: 'flex-start' }}
              accessibilityLabel="Thử tải lại dữ liệu">
              Thử lại
            </Button>
          </Card>
        ) : null}

        {/* Quick shortcuts — 3 màn con, không phải tab */}
        <FadeInView delay={staggerDelay(1, 55)} translateY={8} style={styles.quickRow}>
          <QuickChip icon="history" label="Lịch sử" onPress={goHistory} />
          <QuickChip icon="warning" label="Cảnh báo" onPress={goAlerts} />
          <QuickChip icon="send" label="Báo dịch" onPress={goReport} />
          <QuickChip icon="menu_book" label="Cẩm nang" onPress={goGuides} />
        </FadeInView>

        {/* Số liệu hôm nay */}
        <FadeInView delay={staggerDelay(2, 55)} translateY={10}>
          <SectionHeader title="Hôm nay" subtitle="Cập nhật mới nhất" />
          <View style={{ flexDirection: 'row', flexWrap: isDesktop ? 'wrap' : 'nowrap', gap: spacing['space-sm'] }}>
            {(stats.length > 0 ? stats : EMPTY_STAT).map((s) => {
              return (
                <Card key={s.label} style={[styles.statCard, isDesktop && styles.statCardDesktop]} padding={12}>
                  <Text style={[typography.headline.md, { color: colors['on-surface'] }]}>{s.value}</Text>
                  <Text style={[typography.body.sm, { color: colors.muted, textAlign: 'center' }]} numberOfLines={1}>
                    {s.label === 'Tổng quan hôm nay' ? 'Tổng quan' : s.label}
                  </Text>
                </Card>
              );
            })}
          </View>
        </FadeInView>

        {/* Mẫu quét gần đây */}
        <FadeInView delay={staggerDelay(3, 55)} translateY={10}>
          <SectionHeader title="Mẫu quét gần đây" actionLabel="Xem tất cả" onAction={goHistory} />
          {recentScans.length === 0 ? (
            <TouchableOpacity
              activeOpacity={0.9}
              accessibilityRole="button"
              accessibilityLabel="Chưa có mẫu quét — chụp mẫu lá đầu tiên"
              onPress={goScan}
              style={styles.emptyRow}>
              <Icon name="photo_camera" size={18} color={colors.primary} />
              <Text style={[typography.body.md, { color: colors['on-surface'], flex: 1 }]}>
                Chưa có mẫu nào — quét mẫu lá đầu tiên
              </Text>
              <Icon name="chevron_right" size={16} color={colors.muted} />
            </TouchableOpacity>
          ) : isDesktop ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
              {recentScans.map((s) => (
                <ScanCard key={s.id} scan={s} onPress={openResult} style={styles.scanCardDesktop} />
              ))}
            </View>
          ) : (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10, paddingVertical: 4, paddingRight: spacing.gutter }}>
              {recentScans.map((s) => (
                <ScanCard key={s.id} scan={s} onPress={openResult} />
              ))}
            </ScrollView>
          )}
        </FadeInView>

        {/* Báo cáo đã lưu */}
        {savedReports.length > 0 ? (
          <FadeInView delay={staggerDelay(4, 55)} translateY={10}>
            <SectionHeader title="Báo cáo đã lưu" actionLabel="Xem tất cả" onAction={goHistory} />
            <View style={{ gap: 8 }}>
              {savedReports.map((r) => (
                <SavedReportRow
                  key={r.id || r.time}
                  report={r}
                  onPress={openResult}
                />
              ))}
            </View>
          </FadeInView>
        ) : null}

        {/* Mẹo canh tác */}
        <FadeInView delay={staggerDelay(5, 55)} translateY={10}>
          <SectionHeader title="Mẹo canh tác" actionLabel="Cẩm nang" onAction={goGuides} />
          <View style={{ gap: 10 }}>
            {articles.length === 0 ? (
              <EmptyState message="Chưa có bài viết nào." />
            ) : (
              articles.map((a) => (
                <ArticleCard key={a.id} article={a} onPress={goArticle} />
              ))
            )}
          </View>
        </FadeInView>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  bellButton: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors['surface-container-low'],
    borderWidth: 1,
    borderColor: colors.outline,
  },
  bellBadge: {
    position: 'absolute',
    top: 4,
    right: 4,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 3,
    borderRadius: 8,
    backgroundColor: colors['status-danger'],
    alignItems: 'center',
    justifyContent: 'center',
  },
  bellBadgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
    lineHeight: 12,
  },
  quickRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing['space-sm'],
  },
  quickChip: {
    flexGrow: 1,
    flexBasis: '46%',
    minWidth: 132,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: radius.full,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.outline,
  },
  errorCard: {
    borderRadius: 10,
    borderColor: colors['status-danger'],
  },
  emptyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.outline,
    backgroundColor: colors['surface-container-low'],
  },
  statCard: {
    flex: 1,
    borderRadius: 10,
    backgroundColor: colors.surface,
    alignItems: 'center',
    gap: 4,
    paddingVertical: 14,
    borderWidth: 1,
    borderColor: colors.outline,
  },
  statCardDesktop: {
    minWidth: 180,
    flex: '1 1 180',
  },
  scanCard: {
    width: 196,
    borderRadius: 10,
    backgroundColor: colors.surface,
    padding: 12,
    gap: 10,
    borderWidth: 1,
    borderColor: colors.outline,
  },
  scanCardDesktop: {
    flex: '1 1 200',
  },
  scanImgWrap: {
    width: '100%',
    height: 104,
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: colors['surface-container-low'],
  },
  scanImg: { width: '100%', height: '100%' },
  scanImgEmpty: { alignItems: 'center', justifyContent: 'center' },
  scanBadge: {
    position: 'absolute',
    top: 10,
    right: 10,
  },
  scanBody: { gap: 3 },
  scanMeta: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 6 },
  articleCard: {
    flexDirection: 'row',
    gap: 14,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.outline,
    overflow: 'hidden',
  },
  articleImg: { width: 90, height: 90, borderRadius: 8 },
  articleBody: { flex: 1, minWidth: 0, justifyContent: 'center', padding: 14 },
  articleTag: {
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    marginBottom: 4,
  },
  savedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.outline,
    overflow: 'hidden',
  },
  savedThumb: { width: 44, height: 44, borderRadius: 8 },
  savedThumbEmpty: {
    backgroundColor: colors['surface-container-low'],
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default HomeScreen;
