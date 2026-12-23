/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Minimalist Design System (Green / White)
 *
 * 2 màu chủ đạo:
 *   - Trắng #ffffff — canvas / nền chính
 *   - Xanh lá #22c55e — accent / CTA / primary
 *
 * Single source of truth for colors, typography, spacing, radius,
 * and interactive (hover / focus / pressed) tokens.
 */

// ---------------------------------------------------------------------------
// 1. COLOR ROLES — green / white palette
// ---------------------------------------------------------------------------
export const colors = {
  // Canvas — pure white
  background: '#ffffff',
  paper: '#ffffff',

  // Surfaces — white cards on white canvas
  surface: '#ffffff',
  'surface-container': '#ffffff',
  'surface-container-low': '#f8fafc',
  'surface-container-high': '#f1f5f9',
  'surface-container-highest': '#e2e8f0',

  // Text — dark on light
  // WCAG AA verified on white / surface-low / surface-high / surface-highest / tinted bg:
  // muted #5b6678 ≈ 5.8:1, on-surface-variant #475569 ≈ 7.6:1 on white.
  'on-surface': '#1e293b',
  'on-surface-variant': '#475569',
  muted: '#5b6678',

  // Borders & dividers (subtle on white)
  outline: '#e2e8f0',
  'whisper-border': '#f1f5f9',

  // Primary — accessible green accent.
  // #147539 gives 5.78:1 with white text and ≥4.69:1 as text on all surfaces
  // (white, surface-low/high/highest, primary-fixed, warning/error tint).
  // #22c55e stays available via accentGreen / status-*-bright for dots/icons only.
  primary: '#147539',
  'primary-gradient': ['#22c55e', '#147539'],
  'on-primary': '#ffffff',
  'primary-subtle': 'rgba(20, 117, 57, 0.10)',
  'primary-glow': 'rgba(20, 117, 57, 0.28)',

  // Accent
  accentGreen: '#22c55e',
  accentWhite: '#ffffff',
  accentBlack: '#1e293b',

  // Status (all pass AA as text on white + low/high/highest surfaces and tints;
  // bright variants only for dots/icons, never for small text)
  'status-healthy': '#147539',
  'status-healthy-bright': '#22c55e',
  'status-warning': '#9a4607',
  'status-warning-bright': '#f59e0b',
  'status-danger': '#c81e1e',
  'status-danger-bright': '#ef4444',
  danger: '#c81e1e',
  'on-danger': '#ffffff',
  'danger-bg': 'rgba(220, 38, 38, 0.12)',
  'on-danger-bg': '#991c1c',
  warning: '#9a4607',
  'on-warning': '#ffffff',
  'warning-bg': 'rgba(245, 158, 11, 0.15)',
  'on-warning-bg': '#92400e',

  // Backward-compatible aliases
  'primary-fixed': 'rgba(20, 117, 57, 0.10)',
  'primary-fixed-dim': 'rgba(20, 117, 57, 0.05)',
  'on-primary-fixed': '#147539',
  'on-primary-fixed-variant': '#147539',
  'primary-container': '#147539',
  'on-primary-container': '#ffffff',
  'secondary-container': '#f8fafc',
  'on-secondary-container': '#1e293b',
  'error-container': 'rgba(220, 38, 38, 0.12)',
  'on-error-container': '#b91c1c',
  'tertiary-container': 'rgba(20, 117, 57, 0.10)',
  'on-tertiary-container': '#147539',
  'surface-tint': '#147539',
  'surface-variant': '#ffffff',
  'inverse-on-surface': '#1e293b',
  'inverse-primary': '#22c55e',
  'on-secondary': '#1e293b',
  'on-tertiary': '#1e293b',
  secondary: '#147539',
  tertiary: '#147539',
  'on-background': '#1e293b',
  'on-paper': '#000000',

  // Overlays
  scrim: 'rgba(15, 23, 42, 0.45)',
  'surface-overlay': 'rgba(255, 255, 255, 0.94)',
};

// ---------------------------------------------------------------------------
// 2. INTERACTIVE — hover / focus / pressed states (web + native feedback)
// ---------------------------------------------------------------------------
export const interactive = {
  hover: {
    primary: { backgroundColor: '#0f5c2c' },        // darker green on hover (AA)
    surface: { backgroundColor: '#f1f5f9' },
    card: { borderWidth: 1, borderColor: '#22c55e' },
  },
  focus: {
    primary: { borderWidth: 2, borderColor: '#147539' },
    outline: { borderWidth: 2, borderColor: '#147539' },
  },
  pressed: {
    primary: { opacity: 0.88 },
    surface: { opacity: 0.92 },
  },
};

// ---------------------------------------------------------------------------
// 3. TYPOGRAPHY — Inter headings + Inter body (clean sans-serif)
// ---------------------------------------------------------------------------
export const typography = {
  headline: {
    xl: { fontSize: 30, lineHeight: 36, fontWeight: '700', fontFamily: 'Inter-Bold' },
    lg: { fontSize: 24, lineHeight: 30, fontWeight: '700', fontFamily: 'Inter-Bold' },
    md: { fontSize: 19, lineHeight: 25, fontWeight: '600', fontFamily: 'Inter-SemiBold' },
    sm: { fontSize: 16, lineHeight: 22, fontWeight: '600', fontFamily: 'Inter-SemiBold' },
  },
  body: {
    lg: { fontSize: 15, lineHeight: 21, fontWeight: '400', fontFamily: 'Inter-Regular' },
    md: { fontSize: 14, lineHeight: 20, fontWeight: '400', fontFamily: 'Inter-Regular' },
    sm: { fontSize: 12, lineHeight: 17, fontWeight: '400', fontFamily: 'Inter-Regular' },
  },
  label: {
    lg: { fontSize: 13, lineHeight: 18, fontWeight: '600', fontFamily: 'Inter-SemiBold' },
    md: { fontSize: 12, lineHeight: 16, fontWeight: '600', fontFamily: 'Inter-SemiBold' },
    sm: { fontSize: 11, lineHeight: 15, fontWeight: '600', fontFamily: 'Inter-SemiBold' },
  },
  'metric-confidence': {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: '700',
    fontFamily: 'Inter-Bold',
    fontVariant: ['tabular-nums'],
  },
};

// Z-index scale
export const z = {
  base: 0,
  card: 1,
  header: 10,
  overlay: 10,
  badge: 11,
  nav: 20,
  toast: 30,
};

// ---------------------------------------------------------------------------
// 4. SPACING — 8px grid (more generous, breathing room)
// ---------------------------------------------------------------------------
const rems = (n) => Math.round(n * 16);
export const spacing = {
  gutter: rems(1),          // 16 — page margins
  margin: rems(1),          // 16
  'space-xs': rems(0.125),  // 2
  'space-sm': rems(0.5),    // 8
  'space-md': rems(0.75),   // 12
  'space-lg': rems(1),      // 16
  'space-xl': rems(1.5),    // 24
  'space-2xl': rems(2),     // 32
  'space-3xl': rems(3),     // 48
};

// ---------------------------------------------------------------------------
// 5. BORDER RADIUS — clean rounded cards
// ---------------------------------------------------------------------------
export const radius = {
  sm: 4,
  DEFAULT: 8,
  md: 10,
  lg: 12,
  xl: 16,
  '2xl': 20,
  '3xl': 24,
  full: 9999,
};

// Icon size tokens — consistent across the app (slightly larger than before)
export const iconSize = {
  xs: 14,
  sm: 18,
  md: 22,
  lg: 26,
  xl: 32,
};

// ---------------------------------------------------------------------------
// 6. SHARED STYLES — white canvas, dark surfaces
// ---------------------------------------------------------------------------
export const surfaceBg = { backgroundColor: colors.paper };
export const textOnSurface = { color: colors['on-surface'] };
export const textMuted = { color: colors.muted };

// Flat shadow — zero elevation, border-only surfaces
export const shadowFlat = {
  elevation: 0,
  shadowColor: 'transparent',
  shadowOffset: { width: 0, height: 0 },
  shadowOpacity: 0,
  shadowRadius: 0,
};

// Backwards-compatible aliases
export const shadowPaper = shadowFlat;
export const shadowCard = shadowFlat;
export const shadowStrong = shadowFlat;
export const shadowElevated = shadowFlat;

// Surface container aliases (subtle white tints)
export const surfaceContainerLowest = { backgroundColor: colors['surface-container-low'] };

// Web hover helper — returns a style object only on web, empty on native
export function hoverStyle(styleObj) {
  if (typeof document !== 'undefined') {
    return styleObj;
  }
  return {};
}

export default {
  colors,
  typography,
  spacing,
  radius,
  iconSize,
  interactive,
  shadowFlat,
  shadowPaper,
  shadowCard,
  shadowStrong,
  shadowElevated,
  z,
  hoverStyle,
};
