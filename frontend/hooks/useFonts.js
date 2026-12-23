/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Font loading hook.
 *
 * Fonts are packaged as native .ttf assets in android/app/src/main/assets/fonts/
 * and are available immediately at launch — no async loading is required.
 * Keep the hook API stable ({ loaded, error }) but avoid useless state/effect
 * re-renders: the values are constant.
 */
export function useFonts() {
  return { loaded: true, error: null };
}

// Keep named default-compatible import shape for existing callers/tests.
export default useFonts;
