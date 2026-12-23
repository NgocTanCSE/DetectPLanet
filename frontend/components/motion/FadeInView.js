/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * FadeInView — phần tử xuất hiện mượt khi mount / khi dữ liệu sẵn sàng.
 *
 * Chỉ animate opacity + transform (native driver), nên không gây layout lại.
 * Không animate thoáng qua nếu OS đang bật "giảm chuyển động": component đợi
 * đọc xong preference (`ready`) rồi mới bắt đầu animation (hoặc hiện ngay).
 */
import React, { useEffect } from 'react';
import { Animated } from 'react-native';
import {
  duration as durations,
  easing,
  nativeDriver,
  usePersistentAnimatedValue,
  useReduceMotionState,
} from '../../utils/motion';

const FadeInView = ({
  children,
  delay = 0,
  duration = durations.base,
  translateY = 10,
  translateX = 0,
  scaleFrom = 1,
  style,
  ...rest
}) => {
  const { reduceMotion, ready } = useReduceMotionState();
  // If reduce-motion is already known at mount, start fully visible.
  const progress = usePersistentAnimatedValue(reduceMotion ? 1 : 0);

  useEffect(() => {
    if (!ready) return undefined;
    if (reduceMotion) {
      progress.setValue(1);
      return undefined;
    }

    const animation = Animated.timing(progress, {
      toValue: 1,
      duration,
      delay,
      easing: easing.decelerate,
      useNativeDriver: nativeDriver,
    });

    animation.start();
    return () => animation.stop();
  }, [progress, delay, duration, reduceMotion, ready]);

  const transform = [];
  if (translateY) {
    transform.push({
      translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [translateY, 0] }),
    });
  }
  if (translateX) {
    transform.push({
      translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [translateX, 0] }),
    });
  }
  if (scaleFrom !== 1) {
    transform.push({
      scale: progress.interpolate({ inputRange: [0, 1], outputRange: [scaleFrom, 1] }),
    });
  }

  return (
    <Animated.View
      style={[style, { opacity: progress, ...(transform.length ? { transform } : {}) }]}
      {...rest}>
      {children}
    </Animated.View>
  );
};

export default FadeInView;
