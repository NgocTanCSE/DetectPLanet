/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Badge } from './UI';
import { colors, font } from '../theme';

const LEVEL_TONE = { info: 'blue', warning: 'amber', danger: 'red' };
const LEVEL_LABEL = { info: 'Thông tin', warning: 'Cảnh báo', danger: 'Nguy hiểm' };
const PRIORITY_TONE = { high: 'red', medium: 'amber', low: 'slate' };
const PRIORITY_LABEL = { high: 'Ưu tiên cao', medium: 'Ưu tiên vừa', low: 'Ưu tiên thấp' };

/**
 * Render danh sách highlights/actions của báo cáo AI.
 * Hỗ trợ cả object {title, detail, level|priority} (backend hiện tại)
 * lẫn string (dữ liệu cũ) để không lỗi khi hiển thị.
 */
export default function ReportItems({ items = [], kind = 'highlight', numbered = false }) {
  if (!Array.isArray(items) || items.length === 0) return null;
  return (
    <View style={styles.wrap}>
      {items.map((item, index) => {
        const isObject = item && typeof item === 'object';
        const title = isObject ? String(item.title || '') : String(item ?? '');
        const detail = isObject ? String(item.detail || '') : '';
        const rawValue = isObject
          ? kind === 'action'
            ? item.priority
            : item.level
          : null;
        const badgeLabel = isObject
          ? kind === 'action'
            ? PRIORITY_LABEL[rawValue]
            : LEVEL_LABEL[rawValue]
          : null;
        const badgeTone = isObject
          ? kind === 'action'
            ? PRIORITY_TONE[rawValue]
            : LEVEL_TONE[rawValue]
          : null;
        const accessibleLabel = [badgeLabel, title, detail].filter(Boolean).join('. ');
        return (
          <View
            key={`${kind}-${index}`}
            style={styles.row}
            accessible
            accessibilityRole="text"
            accessibilityLabel={accessibleLabel || `Mục ${index + 1}`}
          >
            {numbered ? (
              <Text style={styles.num}>{index + 1}.</Text>
            ) : (
              <View style={styles.bullet} />
            )}
            <View style={styles.content}>
              {!!title && <Text style={styles.title}>{title}</Text>}
              {!!detail && <Text style={styles.detail}>{detail}</Text>}
              {!!badgeLabel && !!badgeTone && (
                <Badge label={badgeLabel} tone={badgeTone} style={{ alignSelf: 'flex-start' }} />
              )}
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 8 },
  row: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  num: { width: 16, fontFamily: font.semibold, fontSize: 11.5, color: colors.primaryDark },
  bullet: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.primary,
    marginTop: 6,
  },
  content: { flex: 1, gap: 3 },
  title: {
    fontFamily: font.medium,
    fontSize: 12,
    lineHeight: 18,
    color: colors.text,
  },
  detail: {
    fontFamily: font.regular,
    fontSize: 12,
    lineHeight: 18,
    color: colors.textSecondary,
  },
});
