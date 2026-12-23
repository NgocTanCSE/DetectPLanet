/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Authentication client (Google OAuth via Linking).
 *
 * Flow:
 *   1. openGoogleLogin()  → opens Google consent screen in system browser
 *   2. App receives redirect via Linking → auth/redirect handler
 *   3. finishGoogleLogin()→ { token } already exchanged by API, or legacy { code } → sendAuthCode()
 *   4. verifySession()    → GET /auth/me (checks token validity)
 *   5. logout()           → removes session token (device + server)
 *
 * Session token + last known user are persisted with react-native-encrypted-storage
 * on native (encrypted Keychain/Keystore) and localStorage on web.
 *
 * Error policy:
 *   - 401/403 from /auth/me → session really expired → clear token + user.
 *   - 5xx / 429 / network error / timeout → keep token + cached user (offline-friendly),
 *     never wipe a valid session because of a transient server problem.
 */
import { Platform, Linking } from 'react-native';
import Config from 'react-native-config';

// Secure persistence: EncryptedStorage on native, localStorage on web.
let SecureStore = null;
if (Platform.OS === 'web') {
  try {
    SecureStore = {
      getItemAsync: async (k) => globalThis.localStorage?.getItem(k) ?? null,
      setItemAsync: async (k, v) => globalThis.localStorage?.setItem(k, v),
      deleteItemAsync: async (k) => globalThis.localStorage?.removeItem(k),
    };
  } catch { /* in-memory fallback below */ }
} else {
  try {
    SecureStore = require('react-native-encrypted-storage');
  } catch { /* in-memory fallback below */ }
}

const TOKEN_KEY = 'agriscan_session_token';
const USER_KEY = 'agriscan_session_user';
const DEEP_LINK = 'com.agriscan.ai://auth';
const AUTH_TIMEOUT_MS = 15000;

// Session state (persisted via SecureStore when available)
let sessionToken = null;
let currentUser = null;
const listeners = new Set();

// Single-flight hydration so the very first API calls wait for the persisted
// token/user to be read from EncryptedStorage instead of racing it.
let hydratePromise = null;

export function hydrateToken() {
  if (!hydratePromise) {
    hydratePromise = (async () => {
      if (!SecureStore) return sessionToken;
      try {
        const storedToken = await SecureStore.getItemAsync(TOKEN_KEY);
        if (!sessionToken && storedToken) sessionToken = storedToken;
      } catch { /* ignore storage errors */ }
      try {
        const storedUser = await SecureStore.getItemAsync(USER_KEY);
        if (!currentUser && storedUser) {
          const parsed = JSON.parse(storedUser);
          if (parsed && typeof parsed === 'object') currentUser = parsed;
        }
      } catch { /* ignore malformed user blob */ }
      return sessionToken;
    })();
  }
  return hydratePromise;
}

function persistUser(user) {
  if (!user) return;
  try {
    const p = SecureStore?.setItemAsync(USER_KEY, JSON.stringify(user));
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch { /* non-fatal */ }
}

function persistToken(token) {
  try {
    const p = SecureStore?.setItemAsync(TOKEN_KEY, token);
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch { /* non-fatal */ }
}

async function clearSession() {
  sessionToken = null;
  currentUser = null;
  // Notify immediately so App/UI + API cache drop the old identity without
  // waiting for secure-storage deletes (which can be slow on some devices).
  notifyListeners();
  // If a new login started while the async deletes were pending, never wipe
  // the new session's storage keys.
  try {
    if (!sessionToken && !currentUser) await SecureStore?.deleteItemAsync(TOKEN_KEY);
  } catch { /* ignore */ }
  try {
    if (!sessionToken && !currentUser) await SecureStore?.deleteItemAsync(USER_KEY);
  } catch { /* ignore */ }
}

/**
 * Called by services/api.js on HTTP 401 so every screen sees one consistent
 * "session expired" transition instead of each caller handling it separately.
 */
export async function handleUnauthorized() {
  if (!sessionToken && !currentUser) return;
  await clearSession();
}

/** Fetch JSON with a hard timeout; never throws (returns networkError flag). */
async function authFetchJson(url, options = {}, timeoutMs = AUTH_TIMEOUT_MS) {
  const controller =
    typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort?.(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      ...(controller ? { signal: controller.signal } : {}),
    });
    const data = await res.json().catch(() => null);
    return { res, data, networkError: false };
  } catch (error) {
    return { res: null, data: null, networkError: true, error };
  } finally {
    clearTimeout(timer);
  }
}

/** Parse `scheme://host/path?k=v` without relying on URL. */
function parseQueryString(url) {
  const out = {};
  const qIndex = url.indexOf('?');
  if (qIndex === -1) return out;
  url.slice(qIndex + 1).split('&').forEach((pair) => {
    if (!pair) return;
    const eq = pair.indexOf('=');
    const rawKey = eq === -1 ? pair : pair.slice(0, eq);
    const rawVal = eq === -1 ? '' : pair.slice(eq + 1);
    try {
      out[decodeURIComponent(rawKey)] = decodeURIComponent(rawVal.replace(/\+/g, ' '));
    } catch { /* skip malformed pair */ }
  });
  return out;
}

function parseAuthResult(url) {
  if (!url || typeof url !== 'string' || !url.startsWith(DEEP_LINK)) return null;
  const params = parseQueryString(url);
  const { token, code, error } = params;
  if (error) return { error: params.error_description || error };
  if (token) return { token };
  if (code) return { code };
  return { error: 'Không nhận được thông tin đăng nhập từ Google.' };
}

// In-flight guard: tapping "Đăng nhập" multiple times reuses the same promise
// and never installs duplicate Linking listeners / timeouts.
let loginInFlight = null;
// Initial URL consumed once (cold start deep link).
let handledInitialUrl = null;

/**
 * Open Google OAuth consent screen in the system browser.
 * Resolves with { token } or { code } (or rejects on error/cancel/timeout).
 */
export function openGoogleLogin() {
  if (loginInFlight) return loginInFlight;

  const run = async () => {
    // Cold start: the OS launched the app with our callback URL after the
    // browser round-trip killed the previous process.
    let initial = null;
    try { initial = await Linking.getInitialURL?.(); } catch { initial = null; }
    const parsed = parseAuthResult(initial);
    if (parsed && initial !== handledInitialUrl) {
      handledInitialUrl = initial;
      if (parsed.error) throw new Error(parsed.error);
      return parsed;
    }

    return new Promise((resolve, reject) => {
      const startUrl = googleStartUrl();

      // RN 0.86: Linking.addEventListener returns a subscription object.
      // Linking.removeEventListener was REMOVED — always call sub.remove().
      let subscription = null;
      let timeout = null;
      const cleanup = () => {
        if (subscription) { try { subscription.remove(); } catch { /* already removed */ } subscription = null; }
        if (timeout) { clearTimeout(timeout); timeout = null; }
      };

      const handler = (event) => {
        const result = parseAuthResult(event?.url);
        if (!result) return;
        cleanup();
        if (result.error) reject(new Error(result.error));
        else resolve(result);
      };

      subscription = Linking.addEventListener('url', handler);
      // Safety timeout: abandon the flow after 5 minutes.
      timeout = setTimeout(() => {
        cleanup();
        reject(new Error('Phiên đăng nhập đã hết thời gian chờ.'));
      }, 5 * 60 * 1000);
      Linking.openURL(startUrl).catch((e) => {
        cleanup();
        reject(e);
      });
    });
  };

  const promise = run();
  loginInFlight = promise;
  const clear = () => { if (loginInFlight === promise) loginInFlight = null; };
  promise.then(clear, clear);
  return promise;
}

/**
 * Cold-start helper called once by App.js: if the app was launched from the
 * OAuth callback deep link, finish the login and return the user.
 */
export async function handleInitialAuthUrl() {
  try {
    const initial = await Linking.getInitialURL?.();
    const parsed = parseAuthResult(initial);
    if (!parsed || initial === handledInitialUrl) return null;
    handledInitialUrl = initial;
    if (parsed.error) return null;
    const data = await finishGoogleLogin(parsed);
    return (data && data.user) || getCurrentUser();
  } catch {
    return null;
  }
}

/**
 * Finish a Google login started by openGoogleLogin().
 * - { token } → the API already exchanged the code; store the session.
 * - { code }  → legacy path: exchange it here.
 */
export async function finishGoogleLogin(result) {
  if (result && result.token) {
    sessionToken = result.token;
    persistToken(result.token);
    let user = null;
    try { user = await verifySession(); } catch { /* keep token */ }
    if (!user) notifyListeners();
    return { token: result.token, user };
  }
  if (result && result.code) {
    return sendAuthCode(result.code);
  }
  throw new Error('Không nhận được thông tin đăng nhập từ Google.');
}

/**
 * POST the auth code to the backend /auth/google endpoint.
 * Backend exchanges code → Google tokens → verifies → creates session.
 */
export async function sendAuthCode(code) {
  const { res, data, networkError } = await authFetchJson(
    getApiBase() + '/auth/google',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ code }),
    },
  );

  if (networkError || !res) {
    throw new Error('Không kết nối được máy chủ. Vui lòng thử lại.');
  }
  if (!res.ok || !data || !data.token) {
    throw new Error(data?.message || data?.error || 'Authentication failed');
  }

  sessionToken = data.token;
  currentUser = data.user || null;
  persistToken(data.token);
  persistUser(currentUser);
  notifyListeners();
  return data;
}

/**
 * GET /auth/me — verify the current session token.
 * On startup this rehydrates token + cached user from storage.
 * - 401/403: clear expired session.
 * - network/5xx/429: keep token + cached user (offline-friendly).
 */
export async function verifySession() {
  await hydrateToken();
  if (!sessionToken) return null;

  const { res, data, networkError } = await authFetchJson(
    getApiBase() + '/auth/me',
    {
      headers: {
        Authorization: 'Bearer ' + sessionToken,
        Accept: 'application/json',
      },
    },
  );

  if (networkError || !res) {
    // Offline / timeout: keep token and last known user.
    return currentUser;
  }

  if (res.ok && data && data.authenticated) {
    currentUser = data.user || currentUser;
    persistUser(currentUser);
    notifyListeners();
    return currentUser;
  }

  if (res.status === 401 || res.status === 403) {
    await clearSession();
    return null;
  }

  // 5xx / 429 / unexpected payload: do not wipe a possibly valid session.
  return currentUser;
}

/** Log out: clear session token (memory + storage) + notify listeners. */
export async function logout() {
  const token = sessionToken;
  await clearSession();
  // Best-effort server-side session revocation (fire and forget, with timeout).
  if (token) {
    authFetchJson(getApiBase() + '/auth/logout', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
    }, 5000).catch(() => {});
  }
}

/** @returns {{email: string, name: string, avatar: string}|null} current user */
export function getCurrentUser() {
  return currentUser;
}

/** @returns {string|null} session token */
export function getSessionToken() {
  return sessionToken;
}

/** @returns {boolean} */
export function isAuthenticated() {
  return sessionToken !== null && currentUser !== null;
}

/**
 * Subscribe to auth state changes.
 * @returns {() => void} unsubscribe function
 */
export function onAuthStateChanged(callback) {
  const listener = { fn: callback };
  listeners.add(listener);
  callback(currentUser);
  return () => listeners.delete(listener);
}

function notifyListeners() {
  listeners.forEach((l) => { try { l.fn(currentUser); } catch { /* ignore listener error */ } });
}

function isPrivateHost(host) {
  const h = String(host || '').toLowerCase();
  if (h === 'localhost' || h === '0.0.0.0' || h === '[::1]' || h === '::1') return true;
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(h);
}

function googleStartUrl() {
  let base = getApiBase();
  if (Config && Config.GOOGLE_OAUTH_BASE) {
    return String(Config.GOOGLE_OAUTH_BASE).replace(/\/+$/, '') + '/auth/google/start';
  }

  // 1887 is the second published port (docker-compose) — ports below 1024
  // cannot be reversed with `adb reverse`, hence 887 → 1887. Google only
  // accepts the exact registered redirect URI, so EVERY dev host (localhost,
  // 127.x, 10.0.2.2, LAN IP) must start the flow on the registered host:port.
  const match = /^https?:\/\/(\[[^\]]+\]|[^/:]+)(?::(\d+))?/.exec(base);
  if (match && isPrivateHost(match[1])) {
    base = 'http://localhost:1887';
  }
  return base + '/auth/google/start';
}

/**
 * Friendly extra hint for the most common Google setup failure.
 */
export function googleErrorHint(err) {
  const msg = (err && err.message) || '';
  if (/hết thời gian/i.test(msg) || /timed? ?out/i.test(msg)) {
    return 'Kiểm tra Google Cloud Console → Credentials → OAuth client → Authorized redirect URIs, '
      + 'phải có http://localhost:1887/auth/google/callback (emulator) hoặc '
      + 'https://<domain>/auth/google/callback (production).';
  }
  return '';
}

function getApiBase() {
  if (Config && Config.API_URL) {
    return String(Config.API_URL).replace(/\/+$/, '');
  }
  // The PHP API is served at the root of port 887 (no /detectplanet_api prefix);
  // API_URL (in .env / gradle.properties) overrides this for production / real devices.
  const host = Platform.OS === 'android' ? '10.0.2.2' : 'localhost';
  return `http://${host}:887`;
}

export default {
  openGoogleLogin,
  handleInitialAuthUrl,
  sendAuthCode,
  finishGoogleLogin,
  verifySession,
  hydrateToken,
  handleUnauthorized,
  logout,
  getCurrentUser,
  getSessionToken,
  isAuthenticated,
  onAuthStateChanged,
};
