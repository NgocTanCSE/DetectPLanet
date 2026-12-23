/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Badge / Pill component
 *
 * Nhãn trạng thái nhỏ, màu theo mức độ (healthy/warning/danger) hoặc tùy chỉnh.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { colors, radius } from '../utils/theme';

export const Badge = ({
  severity,
  children,
  color,
  textColor,
  bgColor,
  style,
  textStyle,
}) => {
  const severityMap = {
    healthy: { bg: colors['primary-fixed'], text: colors.primary },
    warning: { bg: colors['warning-bg'], text: colors['on-warning-bg'] },
    danger: { bg: colors['error-container'], text: colors['on-error-container'] },
  };

  const resolved = severityMap[severity] || {};
  // `color` is the text colour, `bgColor` is the background. For backwards
  // compatibility an explicit `color` with no `bgColor` still tints the text.
  const backgroundColor = bgColor || resolved.bg || colors['surface-container-low'];
  const resolvedTextColor = textColor || color || resolved.text || colors.muted;

  return (
    <View
      style={[
        styles.container,
        { backgroundColor },
        style,
      ]}>
      <Text style={[styles.text, { color: resolvedTextColor }, textStyle]}>
        {children}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    borderRadius: radius.sm,
    paddingHorizontal: 8,
    paddingVertical: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: {
    fontSize: 11,
    fontWeight: '700',
    fontFamily: 'Inter-SemiBold',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
});

export default Badge;
