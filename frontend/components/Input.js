/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Input component
 *
 * Ô nhập liệu có viền, placeholder màu nhạt, tập trung vào tính đọc được.
 * Hỗ trợ multiline, maxLength, autoFocus, accessibilityLabel; viền focus
 * hiển thị trên cả mobile lẫn web.
 */
import React, { useState } from 'react';
import { View, TextInput, StyleSheet, Platform } from 'react-native';
import { colors, radius, interactive } from '../utils/theme';

const isWeb = Platform.OS === 'web';

export const Input = ({
  value,
  onChangeText,
  placeholder,
  placeholderTextColor,
  editable = true,
  secureTextEntry = false,
  keyboardType,
  returnKeyType,
  onSubmitEditing,
  multiline = false,
  numberOfLines,
  maxLength,
  autoFocus = false,
  autoCapitalize,
  autoCorrect,
  accessibilityLabel,
  accessibilityHint,
  maxHeight,
  minHeight,
  style,
  containerStyle,
  ...rest
}) => {
  const [focused, setFocused] = useState(false);

  return (
    <View
      style={[
        styles.wrapper,
        focused && styles.wrapperFocused,
        containerStyle,
      ]}>
      <TextInput
        style={[
          styles.input,
          multiline && styles.inputMultiline,
          style,
          focused && isWeb && interactive.focus.outline,
        ]}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={placeholderTextColor || colors.muted}
        editable={editable}
        secureTextEntry={secureTextEntry}
        keyboardType={keyboardType}
        returnKeyType={returnKeyType}
        onSubmitEditing={onSubmitEditing}
        multiline={multiline}
        numberOfLines={numberOfLines}
        maxLength={maxLength}
        autoFocus={autoFocus}
        autoCapitalize={autoCapitalize}
        autoCorrect={autoCorrect}
        accessibilityLabel={accessibilityLabel || placeholder}
        accessibilityHint={accessibilityHint}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        maxHeight={maxHeight}
        minHeight={minHeight}
        selectionColor={colors.primary}
        textAlignVertical={multiline ? 'top' : 'center'}
        {...rest}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  wrapper: {
    backgroundColor: colors['surface-container-low'],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.outline,
  },
  wrapperFocused: {
    borderColor: colors.primary,
    backgroundColor: colors.paper,
  },
  input: {
    color: colors['on-surface'],
    fontSize: 15,
    lineHeight: 20,
    fontFamily: 'Inter-Regular',
    paddingHorizontal: 16,
    paddingVertical: 12,
    minHeight: 44,
    flex: 1,
  },
  inputMultiline: {
    minHeight: 80,
    paddingTop: 12,
    paddingBottom: 12,
  },
});

export default Input;
