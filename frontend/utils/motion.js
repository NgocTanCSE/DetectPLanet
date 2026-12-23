/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Motion tokens
 *
 * Toàn bộ chuyển động dùng `Animated` có sẵn của React Native (không cần
 * Reanimated / Gesture Handler, nên không phải build lại APK).
 *
 * Nguyên tắc:
 *  - Ngắn: 160–300ms.
 *  - Chỉ animate `opacity` + `transform` để chạy trên native driver.
 *  - Tôn trọng "Reduce motion" của hệ điều hành — dùng MỘT subscription
 *    dùng chung (module-level) thay vì mỗi component tự đăng ký listener.
 */
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform } from 'react-native';

/** Thời lượng (ms) theo ngữ cảnh sử dụng. */
export const duration = {
  fast: 160, // phản hồi chạm
  base: 240, // phần tử xuất hiện
  slow: 360, // khối lớn / trang
};

/** Đường cong easing dùng chung. */
export const easing = {
  decelerate: Easing.out(Easing.cubic),
  standard: Easing.bezier(0.2, 0, 0, 1),
};

/** Cấu hình lò xo cho phản hồi chạm. */
export const spring = { damping: 18, stiffness: 220, mass: 0.9 };

/**
 * `useNativeDriver` chỉ bật trên native. Trên web, Animated buộc phải chạy
 * bằng JS driver nên truyền `true` sẽ chỉ sinh warning.
 */
export const nativeDriver = Platform.OS !== 'web';

/**
 * Độ trễ so le cho danh sách: item thứ `index` vào sau item trước `step` ms.
 * Giới hạn `max` để danh sách dài không phải chờ quá lâu.
 */
export function staggerDelay(index, step = 45, max = 8) {
  return Math.min(Math.max(index, 0), max) * step;
}

/**
 * Tạo một Animated.Value ổn định (khởi tạo lazy 1 lần) — tránh việc
 * `useRef(new Animated.Value(...)).current` vẫn evaluate `new Animated.Value`
 * mỗi lần render rồi bỏ đi.
 */
export function usePersistentAnimatedValue(initialValue = 0) {
  const ref = useRef(null);
  if (ref.current === null) ref.current = new Animated.Value(initialValue);
  return ref.current;
}

// ── Shared reduce-motion store ──────────────────────────────────────────
let reduceMotionValue = false;
let reduceMotionKnown = false;
let subscription = null;
let initStarted = false;
const motionListeners = new Set();

function notifyMotionListeners() {
  motionListeners.forEach((fn) => {
    try { fn(reduceMotionValue); } catch { /* ignore listener error */ }
  });
}

function updateReduceMotion(value) {
  const next = !!value;
  if (reduceMotionKnown && reduceMotionValue === next) return;
  reduceMotionValue = next;
  reduceMotionKnown = true;
  notifyMotionListeners();
}

function ensureMotionSubscription() {
  if (initStarted) return;
  initStarted = true;
  try {
    const result = AccessibilityInfo.isReduceMotionEnabled?.();
    if (result && typeof result.then === 'function') {
      result
        .then((value) => updateReduceMotion(value))
        .catch(() => { updateReduceMotion(false); });
    } else if (typeof result === 'boolean') {
      updateReduceMotion(result);
    } else {
      reduceMotionKnown = true;
    }
  } catch {
    reduceMotionKnown = true;
  }
  try {
    subscription = AccessibilityInfo.addEventListener?.(
      'reduceMotionChanged',
      (value) => updateReduceMotion(value),
    );
  } catch {
    subscription = null;
  }
}

/** Snapshot for non-React code. */
export function getReduceMotion() {
  ensureMotionSubscription();
  return reduceMotionValue;
}

/**
 * Hook trả về trạng thái reduce-motion + `ready` (đã đọc xong preference).
 * FadeInView dùng `ready` để không animate thoáng qua trước khi biết OS setting.
 */
export function useReduceMotionState() {
  const [state, setState] = useState({
    reduceMotion: reduceMotionValue,
    ready: reduceMotionKnown,
  });

  useEffect(() => {
    ensureMotionSubscription();
    const listener = (value) => setState({ reduceMotion: value, ready: true });
    motionListeners.add(listener);
    // Sync in case the OS value resolved between render and effect.
    if (reduceMotionKnown) {
      setState((prev) =>
        prev.ready && prev.reduceMotion === reduceMotionValue
          ? prev
          : { reduceMotion: reduceMotionValue, ready: true },
      );
    }
    return () => { motionListeners.delete(listener); };
  }, []);

  return state;
}

/**
 * Theo dõi cài đặt "giảm chuyển động" của hệ điều hành (dùng chung 1 listener).
 * Khi bật, mọi component motion sẽ hiện ngay lập tức thay vì animate.
 */
export function useReduceMotion() {
  return useReduceMotionState().reduceMotion;
}

/**
 * Đếm số từ 0 → `target` trong `duration` ms (dùng cho điểm tin cậy).
 * Chạy bằng requestAnimationFrame (JS thread) và throttle setState còn ~30fps
 * (vẫn trả về number, luôn set đúng `target` ở frame cuối) để giảm re-render.
 */
export function useCountUp(target, { duration = 700, delay = 0 } = {}) {
  const { reduceMotion, ready } = useReduceMotionState();
  const [value, setValue] = useState(reduceMotion ? target : 0);

  useEffect(() => {
    if (!ready) return undefined;
    if (reduceMotion) {
      setValue(target);
      return undefined;
    }

    let frame = null;
    let startTime = null;
    let lastEmit = -1;
    let cancelled = false;
    const FRAME_BUDGET_MS = 32; // ~30fps instead of forcing a render every frame

    const tick = (now) => {
      if (cancelled) return;
      if (startTime === null) startTime = now;
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / duration);
      const eased = 1 - Math.pow(1 - progress, 3); // easeOutCubic
      if (progress >= 1) {
        setValue(target);
        return;
      }
      if (lastEmit < 0 || elapsed - lastEmit >= FRAME_BUDGET_MS) {
        lastEmit = elapsed;
        setValue(target * eased);
      }
      frame = requestAnimationFrame(tick);
    };

    const timer = setTimeout(() => {
      frame = requestAnimationFrame(tick);
    }, delay);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [target, duration, delay, reduceMotion, ready]);

  return value;
}

export default {
  duration,
  easing,
  spring,
  nativeDriver,
  staggerDelay,
  usePersistentAnimatedValue,
  useReduceMotion,
  useReduceMotionState,
  useCountUp,
};
