/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — App entry point (React Native shell)
 *
 * Navigation shell routes screens from frontend/screens/ and shared
 * components from frontend/components/. Utilities live in frontend/utils/,
 * hooks in frontend/hooks/, services in frontend/services/.
 * App.js is the single entry point that wires them together.
 */
import React, { useState, Component, useEffect, useCallback, useMemo, useRef } from "react";
import {
  StatusBar,
  View,
  Text,
  BackHandler,
  ActivityIndicator,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { colors, typography } from "./utils/theme";
import BottomNav from "./components/layout/BottomNav";
import { verifySession, onAuthStateChanged, handleInitialAuthUrl } from "./services/auth";
import Config from "react-native-config";
import LoginScreen from "./screens/LoginScreen";
import ScreenTransition from "./components/motion/ScreenTransition";

// Splash screen is handled natively via the SplashTheme (android
// windowBackground drawable + delayed background clear in MainActivity.onCreate).
// No JS splash-screen package is needed — this avoids the old Android Support
// Library conflict that react-native-splash-screen v3 introduced.

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch(error, info) {
    console.error("App ErrorBoundary caught:", error, info);
  }
  render() {
    if (this.state.hasError) {
      // NOTE: this fallback is rendered by ErrorBoundary, which sits OUTSIDE
      // <SafeAreaProvider> in App.js. Do NOT use <SafeAreaView> here (it calls
      // useSafeAreaInsets and would re-throw "No safe area value available",
      // wiping the whole React tree on web). A plain <View> fallback keeps the
      // boundary robust and guarantees we always see the *real* error instead
      // of a masked secondary crash.
      return (
        <View
          style={{
            flex: 1,
            backgroundColor: colors.paper,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text
            style={[typography.headline.sm, { color: colors["on-surface"] }]}
          >
            Đã xảy ra lỗi
          </Text>
          <Text
            style={[typography.body.sm, { color: colors.muted, marginTop: 8 }]}
          >
            Vui lòng khởi động lại ứng dụng.
          </Text>
        </View>
      );
    }
    return this.props.children;
  }
}

// Converted screens (each is the RN port of its HTML `code.html`)
import HomeScreen from "./screens/HomeScreen";
import CameraScreen from "./screens/CameraScreen";
import ScanScreen from "./screens/ScanScreen";
import ResultScreen from "./screens/ResultScreen";
import HistoryScreen from "./screens/HistoryScreen";
import ChatScreen from "./screens/ChatScreen";
import AlertScreen from "./screens/AlertScreen";
import ReportScreen from "./screens/ReportScreen";
import NotificationsScreen from "./screens/NotificationsScreen";

  // Maps a screen key -> the bottom-tab that should appear "active".
  // The 4 tabs are home / scan / chat / settings. Lịch sử (history),
  // Cảnh báo (alerts) và Cẩm nang (guides) are sub-screens reached from
  // Trang chủ + Cài đặt, so they keep "home" highlighted on the nav bar.
  const SCREEN_TO_TAB = {
    home: "home",
    camera: "scan",
    scan: "scan",
    result: "scan",
    guides: "home",
    chat: "chat",
    settings: "settings",
    alerts: "home",
    history: "home",
    report: "home",
    notifications: "home",
  };

  // Real screens for the remaining nav tabs (were placeholders before)
import GuidesScreen from "./screens/GuidesScreen";
import SettingsScreen from "./screens/SettingsScreen";

// Static screen map — avoids re-creating switch logic and keeps ActiveScreen
// identity stable across renders.
const SCREEN_COMPONENTS = {
  home: HomeScreen,
  camera: CameraScreen,
  scan: ScanScreen,
  result: ResultScreen,
  history: HistoryScreen,
  guides: GuidesScreen,
  settings: SettingsScreen,
  chat: ChatScreen,
  alerts: AlertScreen,
  report: ReportScreen,
  notifications: NotificationsScreen,
};

// ── Chuyển trang ─────────────────────────────────────────────────────────
// Mỗi màn thuộc một "cột" tab; so sánh chỉ số để biết nên trượt sang phải
// (đi sâu) hay sang trái (quay lại). Màn không có trong bảng (Lịch sử, Cảnh
// báo, Cẩm nang, Báo dịch, Thông báo) được coi là màn con.
const SCREEN_TAB_INDEX = {
  home: 0,
  scan: 1,
  camera: 1,
  result: 1,
  chat: 2,
  settings: 3,
};

function getTransitionDirection(from, to) {
  if (from === to) return "tab";
  // Report is a child of Cảnh báo: returning from it to its parent stack
  // (alerts/home/result) is always a back transition, not a forward one.
  if (from === "report" && (to === "alerts" || to === "home" || to === "result")) {
    return "back";
  }
  const fromIdx = SCREEN_TAB_INDEX[from];
  const toIdx = SCREEN_TAB_INDEX[to];
  // Tab -> màn con, hoặc màn con -> màn con khác: đi sâu.
  if (toIdx === undefined) return "forward";
  // Màn con -> tab: quay lại.
  if (fromIdx === undefined) return "back";
  // Đổi tab: theo thứ tự trái -> phải.
  return toIdx > fromIdx ? "forward" : "back";
}

// ── Auth gate ───────────────────────────────────────────────────────────
// Mặc định app mở thẳng Trang chủ và cho phép dùng như khách; người dùng tự
// đăng nhập Google trong Cài đặt khi muốn đồng bộ nhật ký / gửi báo dịch.
//
// Đặt REQUIRE_LOGIN=true trong .env nếu muốn chặn ngay ở màn Login (dùng khi
// cần buộc định danh, ví dụ chạy thử nghiệm báo cáo cộng đồng). JS đọc biến
// này lúc chạy nên chỉ cần reload Metro, không phải build lại APK.
function isAuthRequired() {
  if (Config && Config.REQUIRE_LOGIN === 'true') return true;
  return false;
}
const REQUIRE_LOGIN = isAuthRequired();

export default function App() {
  const [screen, setScreen] = useState("home");
  const [params, setParams] = useState({});
  const [user, setUser] = useState(null);
  // Always wait for auth/token hydration before rendering any screen, so the
  // first API calls from Home carry the persisted bearer token.
  const [authReady, setAuthReady] = useState(false);
  // Hướng chuyển trang: 'forward' (đi sâu), 'back' (quay lại), 'tab' (đổi tab).
  // Dùng cho <ScreenTransition> để trượt đúng chiều.
  const [transitionDir, setTransitionDir] = useState("tab");

  // Always-fresh params ref for the hardware-back callback without re-binding
  // the BackHandler listener every time params changes.
  const paramsRef = useRef(params);
  paramsRef.current = params;

  const goTo = useCallback((nextScreen, nextParams = {}) => {
    setTransitionDir(getTransitionDirection(screen, nextScreen));
    setParams(nextParams);
    setScreen(nextScreen);
  }, [screen]);

  // BottomNav is hidden on the full-screen camera flow and on the result
  // screen (result has its own quick action bar). It stays available on all
  // other tabbed routes including scan so the user can navigate away after
  // analysis.
  // Only the full-screen task flows (đang phân tích / kết quả) hide the nav.
  // The camera screen is a form (not a live viewfinder), so the 4 tabs stay
  // reachable there instead of leaving the user with a single back arrow.
  const hideBottomNav = screen === "scan" || screen === "result";
  // ── Android hardware back handler ─────────────────────────────────────
  const handleBack = useCallback(() => {
    if (screen === "home") return false;

    let target = "home";
    let nextParams = {};

    if (screen === "report") {
      // ReportScreen supports being opened from result (with scanId), home,
      // or alerts via params.from / params.fromParams. Mirror its back target.
      const currentParams = paramsRef.current;
      const from = currentParams?.from;
      const fromScanId = currentParams?.fromParams?.scanId || currentParams?.scanId;
      if (from === "result" && fromScanId) {
        target = "result";
        nextParams = { scanId: fromScanId };
      } else if (from === "home") {
        target = "home";
      } else {
        target = "alerts";
      }
    } else {
      const prevMap = {
        camera: "home",
        scan: "home",
        result: "home",
        history: "home",
        guides: "home",
        chat: "home",
        settings: "home",
        alerts: "home",
        notifications: "home",
      };
      target = prevMap[screen] || "home";
    }

    setParams(nextParams);
    // Hardware back is always a "back" gesture (including report → alerts,
    // which are both sub-screens in SCREEN_TAB_INDEX).
    setTransitionDir("back");
    setScreen(target);
    return true;
  }, [screen]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", handleBack);
    return () => subscription.remove();
  }, [handleBack]);

  // Khôi phục phiên đã lưu (nếu có) sau khi hydrate token từ EncryptedStorage
  // và xử lý deep link đăng nhập khi app vừa được mở từ trình duyệt (cold start).
  useEffect(() => {
    let alive = true;
    (async () => {
      try { await handleInitialAuthUrl(); } catch { /* ignore */ }
      let restored = null;
      try { restored = await verifySession(); } catch { restored = null; }
      if (!alive) return;
      setUser(restored || null);
      setAuthReady(true);
    })();
    return () => { alive = false; };
  }, []);

  // Đồng bộ trạng thái đăng nhập giữa các màn hình (đăng nhập / đăng xuất / 401).
  useEffect(() => {
    const unsub = onAuthStateChanged((u) => {
      setUser(u);
      // With REQUIRE_LOGIN, losing the session (logout/401) must drop any
      // protected params and land back on a clean Login screen immediately.
      // In guest mode keep the current screen untouched.
      if (REQUIRE_LOGIN && !u) {
        setParams({});
        setScreen("home");
      }
    });
    return unsub;
  }, []);

  // Passed to every screen so they can navigate and pass data without external router.
  const navigation = useMemo(
    () => ({
      screen,
      params,
      navigate: goTo,
    }),
    [screen, params, goTo],
  );

  const handleTabPress = useCallback((tab) => {
    goTo(tab);
  }, [goTo]);

  const ActiveScreen = SCREEN_COMPONENTS[screen] || HomeScreen;
  const route = useMemo(() => ({ params }), [params]);

  // Wait for token hydration + session verification before rendering screens.
  if (!authReady) {
    return (
      <SafeAreaProvider>
        <ErrorBoundary>
          <View
            style={{
              flex: 1,
              backgroundColor: colors.paper,
              alignItems: "center",
              justifyContent: "center",
            }}>
            <StatusBar barStyle="dark-content" backgroundColor={colors.paper} />
            <ActivityIndicator size="small" color={colors.primary} />
          </View>
        </ErrorBoundary>
      </SafeAreaProvider>
    );
  }

  // Auth gate: only when REQUIRE_LOGIN is enabled AND there is no verified user.
  if (REQUIRE_LOGIN && !user) {
    const loginNav = {
      navigate: (nextScreen, nextParams = {}) => {
        setParams(nextParams);
        setScreen(nextScreen);
      },
      screen: "login",
      params: {},
    };
    return (
      <SafeAreaProvider>
        <ErrorBoundary>
          <SafeAreaView style={{ flex: 1, backgroundColor: colors.paper }}>
            <StatusBar barStyle="dark-content" backgroundColor={colors.paper} />
            <LoginScreen navigation={loginNav} />
          </SafeAreaView>
        </ErrorBoundary>
      </SafeAreaProvider>
    );
  }

  return (
    <ErrorBoundary>
      <SafeAreaProvider>
        {/* Top inset is owned by each screen (ScreenHeader/Home via
            useTopInset → useSafeAreaInsets); bottom is kept here for
            non-nav screens' action bars, while BottomNav pads itself by
            insets.bottom so its icons never sit under the home indicator. */}
        <SafeAreaView edges={["left", "right", "bottom"]} style={{ flex: 1, backgroundColor: colors.background }}>
          <StatusBar barStyle="dark-content" backgroundColor={colors.paper} />
          <ScreenTransition key={screen} direction={transitionDir}>
            <ActiveScreen navigation={navigation} route={route} />
          </ScreenTransition>
          {/* BottomNav is hidden on the full-screen task flows (camera / scan) so it
              cannot overlap the camera shutter and the analysis preview sheet's
              "Phân tích ngay" button. It stays available on ALL tabbed routes
              including chat — previously chat hid the nav bar which caused users
              to lose navigation context. The chat input row's zIndex (21) is now
              higher than the BottomNav's (20) so taps are never intercepted. */}
          {hideBottomNav ? null : (
            <BottomNav
              activeTab={SCREEN_TO_TAB[screen] || "home"}
              onTabPress={handleTabPress}
            />
          )}
        </SafeAreaView>
      </SafeAreaProvider>
    </ErrorBoundary>
  );
}
