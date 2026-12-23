/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet Admin — design tokens.
 * Dùng cùng palette với app người dùng nhưng mật độ dày hơn cho bảng/biểu mẫu.
 * Các màu chữ/nền đã được cân chỉnh để đạt tương phản WCAG AA (≥4.5:1 cho chữ thường).
 */
export const colors = {
  background: '#f6f8fb',
  paper: '#ffffff',
  surface: '#ffffff',
  surfaceLow: '#f8fafc',
  surfaceHigh: '#f1f5f9',

  text: '#0f172a',
  textSecondary: '#475569',
  // slate-500 trên nền trắng ≈ 4.76:1 (đạt AA cho chữ nhỏ)
  muted: '#64748b',

  border: '#e2e8f0',
  borderStrong: '#cbd5e1',

  primary: '#22c55e',
  primaryDark: '#15803d',
  // Dùng cho nền nút/chữ trắng: #15803d + trắng ≈ 5.0:1
  primaryStrong: '#15803d',
  primarySoft: 'rgba(34, 197, 94, 0.12)',
  primaryBorder: 'rgba(34, 197, 94, 0.25)',

  danger: '#ef4444',
  // Dùng cho nền nút nguy hiểm + chữ trắng (≈6.4:1)
  dangerStrong: '#b91c1c',
  dangerText: '#991c1c',
  dangerBorder: 'rgba(239, 68, 68, 0.25)',
  dangerSoft: 'rgba(239, 68, 68, 0.12)',

  warning: '#f59e0b',
  warningText: '#92400e',
  warningSoft: 'rgba(245, 158, 11, 0.14)',

  info: '#3b82f6',
  infoText: '#1d4ed8',
  infoSoft: 'rgba(59, 130, 246, 0.12)',

  purple: '#8b5cf6',
  purpleText: '#6d28d9',
  purpleSoft: 'rgba(139, 92, 246, 0.12)',

  healthy: '#22c55e',
  white: '#ffffff',
  overlay: 'rgba(15, 23, 42, 0.45)',

  // Toast (nền tối, chữ sáng, tương phản cao)
  toastSuccessBg: '#0f2e1c',
  toastSuccessFg: '#bbf7d0',
  toastErrorBg: '#3b0d0d',
  toastErrorFg: '#fecaca',
  toastInfoBg: '#0f172a',
  toastInfoFg: '#e2e8f0',
};

export const font = {
  regular: 'Inter-Regular',
  medium: 'Inter-SemiBold',
  semibold: 'Inter-SemiBold',
  bold: 'Inter-Bold',
};

export const radius = {
  sm: 8,
  md: 10,
  lg: 14,
  xl: 18,
  full: 999,
};

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 28,
};

export const shadow = {
  card: {
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 3,
    elevation: 1,
  },
  modal: {
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.12,
    shadowRadius: 18,
    elevation: 12,
  },
};
