/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Card component
 *
 * Bề mặt trắng, viền duy nhất, không đổ bóng (tuân thủ thiết kế "flat, border-only").
 * Màu trắng trên nền đen, viền xám nhẹ.
 *
 * Card có `onPress` sẽ nhún nhẹ khi chạm (spring scale) để phản hồi thao tác.
 */
import React, { useEffect, useRef, useState } from 'react';
import { View, TouchableOpacity, Animated, StyleSheet, Platform } from 'react-native';
import { colors, radius, spacing, interactive } from '../utils/theme';
import { spring, nativeDriver, usePersistentAnimatedValue, useReduceMotionState } from '../utils/motion';

const isWeb = Platform.OS === 'web';
const AnimatedTouchable = Animated.createAnimatedComponent(TouchableOpacity);

/**
 * `onPress` makes the whole card tappable (rendered as TouchableOpacity).
 * Without it the card stays a static View.
 */
export const Card = ({
  children,
  style,
  padding = spacing.gutter,
  borderColor,
  hover = false,
  onPress,
  activeOpacity = 0.85,
  ...rest
}) => {
  const [hovered, setHovered] = useState(false);
  const scale = usePersistentAnimatedValue(1);
  const animRef = useRef(null);
  const { reduceMotion, ready } = useReduceMotionState();

  useEffect(() => () => {
    animRef.current?.stop?.();
    animRef.current = null;
  }, []);

  const handleMouseEnter = isWeb ? () => setHovered(true) : undefined;
  const handleMouseLeave = isWeb ? () => setHovered(false) : undefined;

  const animateScale = (toValue) => {
    if (!ready || reduceMotion) {
      animRef.current?.stop?.();
      scale.setValue(1);
      return;
    }
    animRef.current?.stop?.();
    const anim = Animated.spring(scale, {
      toValue,
      useNativeDriver: nativeDriver,
      ...spring,
    });
    animRef.current = anim;
    anim.start();
  };

  const containerStyle = [
    styles.container,
    { padding, borderColor: borderColor || colors.outline },
    hover && hovered && isWeb && interactive.hover.card,
    style,
  ];

  if (!onPress) {
    return (
      <View
        style={containerStyle}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        {...rest}>
        {children}
      </View>
    );
  }

  return (
    <AnimatedTouchable
      accessible={true}
      accessibilityRole="button"
      onPress={onPress}
      activeOpacity={activeOpacity}
      onPressIn={() => animateScale(0.975)}
      onPressOut={() => animateScale(1)}
      style={[...containerStyle, { transform: [{ scale }] }]}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      {...rest}>
      {children}
    </AnimatedTouchable>
  );
};

const styles = StyleSheet.create({
  container: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.outline,
  },
});

export default Card;
