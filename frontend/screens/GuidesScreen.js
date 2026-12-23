/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * GuidesScreen — DetectPlanet Cẩm nang (disease guide accordion)
 *
 * Text-only reference list. Uses FlatList virtualization, skeleton loading,
 * error + retry state. Accordion uses numbered indicators (no icon circles)
 * and a text chevron. Sections use bullet characters (•).
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { View, Text, FlatList, TouchableOpacity, StyleSheet, RefreshControl } from 'react-native';
import { colors, typography, spacing } from '../utils/theme';
import { BOTTOM_NAV_HEIGHT } from '../components/layout/BottomNav';
import { fetchGuides, isApiError } from '../services/api';
import { EmptyState, Card, ScreenHeader, Button } from '../components';
import { FadeInView } from '../components/motion';

const GuideItem = React.memo(({ item, index, isOpen, onToggle }) => (
  <Card style={styles.accordionCard} padding={0}>
    <TouchableOpacity
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityState={{ expanded: isOpen }}
      accessibilityLabel={`${item.title}. ${item.subtitle || ''}`}
      onPress={() => onToggle(item.id)}
      style={styles.accordionHeader}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
        <View style={[styles.accordionIcon, { backgroundColor: isOpen ? colors['primary-subtle'] : colors['surface-container-low'] }]}>
          <Text style={[typography.body.sm, {
            color: isOpen ? colors.primary : colors.muted,
            fontWeight: '700',
          }]}>
            {index + 1}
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
        {/* -45deg turns the left+bottom border corner into a downward chevron;
            open state adds 180deg (-> 135deg). */}
        <View style={[styles.chevronIcon, { transform: [{ rotate: isOpen ? '135deg' : '-45deg' }] }]} />
      </View>
    </TouchableOpacity>

    {isOpen ? (
      <FadeInView style={styles.accordionContent} translateY={-6} duration={180}>
        {(item.sections || []).map((s, i) => (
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
));

const GuidesScreen = ({ navigation }) => {
  const [guides, setGuides] = useState([]);
  const [open, setOpen] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const controllerRef = useRef(null);

  const load = async (force = false) => {
    if (controllerRef.current) controllerRef.current.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      setError('');
      const data = await fetchGuides({ force, signal: controller.signal });
      if (controller.signal.aborted) return;
      if (isApiError(data)) {
        if (data.type === 'aborted') return;
        setGuides([]);
        setError('Không thể tải cẩm nang. Vui lòng thử lại sau.');
        return;
      }
      setGuides(Array.isArray(data) ? data : []);
    } catch {
      if (controller.signal.aborted) return;
      setGuides([]);
      setError('Không thể tải cẩm nang. Vui lòng thử lại sau.');
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  };

  useEffect(() => {
    setLoading(true);
    load(reloadKey > 0);
    return () => {
      if (controllerRef.current) controllerRef.current.abort();
    };
  }, [reloadKey]);

  const onToggle = useCallback((id) => {
    setOpen((cur) => (cur === id ? null : id));
  }, []);

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <FadeInView translateY={6} duration={200}>
        <ScreenHeader
          title="Cẩm nang"
          subtitle="Hướng dẫn nhận biết & xử lý bệnh"
          onBack={() => navigation?.navigate?.('home')}
        />
      </FadeInView>
      <FlatList
        data={loading || error ? [] : guides}
        keyExtractor={(item, i) => String(item.id != null ? item.id : i)}
        renderItem={({ item, index }) => (
          <GuideItem item={item} index={index} isOpen={open === item.id} onToggle={onToggle} />
        )}
        initialNumToRender={6}
        maxToRenderPerBatch={6}
        windowSize={7}
        removeClippedSubviews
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
        ListEmptyComponent={(
          <View style={{ gap: 10 }}>
            {loading ? (
              [0, 1, 2, 3].map((i) => (
                <View key={i} style={styles.skeletonCard} />
              ))
            ) : error ? (
              <View style={{ gap: 8 }}>
                <EmptyState message={error} />
                <Button variant="outline" onPress={() => { setLoading(true); setReloadKey((k) => k + 1); }}>Thử lại</Button>
              </View>
            ) : (
              <EmptyState
                message="Chưa có cẩm nang nào."
                subMessage="Kéo xuống để tải lại hoặc quay lại sau."
              />
            )}
          </View>
        )}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  accordionCard: {
    marginBottom: 10,
    overflow: 'hidden',
  },
  accordionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 14,
    minHeight: 56,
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
  skeletonCard: {
    height: 72,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.outline,
    backgroundColor: colors['surface-container-low'],
  },
});

export default GuidesScreen;
