/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * ChatScreen — AI chat for plant disease Q&A (Minimalist Redesign)
 *
 * Uses Cloudflare Workers AI (chat model) via PHP API proxy.
 * Single method of interaction: text chat with the AI assistant.
 * White canvas, light chat bubbles, green accent for user messages and CTAs.
 *
 * Minimalist redesign: the psychology avatar icon is replaced with a
 * green-dot mark. The send button uses "Gửi" text on a green pill.
 * The refresh action is a text-only button in the inline title bar.
 */
import React, { useState, useRef, useEffect } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  FlatList,
  TextInput,
  ActivityIndicator,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  Alert,
} from 'react-native';
import { colors, spacing, typography, interactive } from '../utils/theme';
import Icon from '../icons';
import { chatWithAI, fetchChatHistory, clearChatHistory, isApiError } from '../services/api';
import { BOTTOM_NAV_HEIGHT } from '../components/layout/BottomNav';
import { Button, ScreenHeader } from '../components';
import { FadeInView } from '../components/motion';

const isWeb = Platform.OS === 'web';

/** Light markdown cleanup for Cloudflare AI replies (###, **bold**, "- " lists). */
function cleanMarkdown(text) {
  return String(text || '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s*[-*]\s+/gm, '• ');
}

/** Bold segments for **...** without pulling in a markdown renderer. */
function renderInline(text, baseStyle) {
  return cleanMarkdown(text)
    .split(/(\*\*[^*]+\*\*)/g)
    .filter(Boolean)
    .map((part, i) => {
      if (part.startsWith('**') && part.endsWith('**')) {
        return (
          <Text key={i} style={[baseStyle, { fontWeight: '700', fontFamily: 'Inter-SemiBold' }]}>
            {part.slice(2, -2)}
          </Text>
        );
      }
      return (
        <Text key={i} style={baseStyle}>
          {part}
        </Text>
      );
    });
}

const SYSTEM_PROMPT = 'Bạn là trợ lý AI DetectPlanet, chuyên về nông nghiệp và trồng trọt. Trả lời ngắn gọn, thực tế, bằng tiếng Việt.';

/** @returns {Array<{role: 'system'|'user'|'assistant', content: string}>} */
const initialMessages = [
  { role: 'system', content: SYSTEM_PROMPT, timestamp: 'init-0' },
  {
    role: 'assistant',
    content: 'Xin chào! Tôi là trợ lý DetectPlanet. Tôi có thể giúp bạn tư vấn về bệnh thực vật, chăm sóc cây trồng, và phòng tránh bệnh hại. Bạn cần hỗ trợ gì hôm nay?',
    timestamp: 'init-1',
  },
];

const SEVERITY_LABEL = {
  healthy: 'Lá khỏe',
  warning: 'Cần chú ý',
  danger: 'Nguy hiểm',
};

/**
 * Build the first message sent to the assistant when the user taps
 * "Hỏi AI về kết quả này" on the result screen.
 */
function buildContextPrompt(ctx) {
  const lines = ['Kết quả chẩn đoán từ mẫu lá tôi vừa quét:'];
  if (ctx.crop) lines.push(`- Cây trồng: ${ctx.crop}`);
  if (ctx.disease) lines.push(`- Bệnh: ${ctx.disease}`);
  if (ctx.pathogen) lines.push(`- Tác nhân: ${ctx.pathogen}`);
  if (ctx.severity) lines.push(`- Mức độ: ${SEVERITY_LABEL[ctx.severity] || ctx.severity}`);
  if (ctx.confidence) {
    const conf = String(ctx.confidence).replace(/\.0+$/, '');
    lines.push(`- Độ tin cậy: ${conf.includes('%') ? conf : `${conf}%`}`);
  }
  if (ctx.recommendation) lines.push(`- Gợi ý ban đầu: ${ctx.recommendation}`);
  lines.push('');
  lines.push(
    'Hãy tư vấn cách xử lý ngay và cách phòng bệnh cho vụ sau: ưu tiên biện pháp canh tác, sinh học; '
    + 'nếu cần thuốc bảo vệ thực vật thì nêu hoạt chất và lưu ý thời gian cách ly.',
  );
  return lines.join('\n');
}

const MessageRow = React.memo(({ msg, loading, onRetry }) => {
  const isUser = msg.role === 'user';
  const align = isUser ? 'flex-end' : 'flex-start';
  const bg = isUser ? colors.primary : colors['surface-container-low'];
  const color = isUser ? colors['on-primary'] : colors['on-surface'];
  return (
    <View
      style={[
        styles.msgContainer,
        { alignSelf: align, backgroundColor: bg },
        isUser
          ? { borderBottomRightRadius: 4, borderBottomLeftRadius: 16 }
          : { borderBottomRightRadius: 16, borderBottomLeftRadius: 4 },
      ]}>
      {!isUser && (
        <View style={[styles.avatar, { backgroundColor: colors['primary-subtle'] }]}>
          <View style={[styles.avatarDot, { backgroundColor: colors.primary }]} />
        </View>
      )}
      <View style={{ flexShrink: 1 }}>
        <Text style={[styles.msgText, { color }]}>
          {renderInline(msg.content, { color })}
        </Text>
        {msg.isError ? (
          <Button
            variant="text"
            onPress={onRetry}
            disabled={loading}
            accessibilityLabel="Thử lại tin nhắn"
            style={styles.retryBtn}>
            Thử lại
          </Button>
        ) : null}
      </View>
    </View>
  );
});

export default function ChatScreen({ navigation, route }) {
  const scanContext = navigation?.params?.scanContext || route?.params?.scanContext || null;
  const [messages, setMessages] = useState(initialMessages);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [sendHovered, setSendHovered] = useState(false);
  const flatListRef = useRef(null);
  const seededRef = useRef('');
  const userTouchedRef = useRef(false);
  const requestSeqRef = useRef(0);
  const streamControllerRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => () => {
    mountedRef.current = false;
    requestSeqRef.current += 1;
    if (streamControllerRef.current) streamControllerRef.current.abort();
  }, []);

  useEffect(() => {
    // Scroll to bottom on new messages
    const timer = setTimeout(() => {
      flatListRef.current?.scrollToEnd({ animated: true });
    }, 100);
    return () => clearTimeout(timer);
  }, [messages]);

  const runChat = async (baseMessages, text) => {
    userTouchedRef.current = true;
    if (streamControllerRef.current) streamControllerRef.current.abort();
    const controller = new AbortController();
    streamControllerRef.current = controller;
    const seq = ++requestSeqRef.current;
    const stale = () => !mountedRef.current || controller.signal.aborted || seq !== requestSeqRef.current;

    const userMsg = { role: 'user', content: text, timestamp: Date.now() };
    const newMessages = [...baseMessages, userMsg];
    setMessages(newMessages);
    setInput('');
    setLoading(true);

    try {
      // Send conversation history to backend → Cloudflare Workers AI
      // (options.signal được chatWithAI chuyển tiếp xuống request()).
      const response = await chatWithAI(newMessages, { signal: controller.signal });
      if (stale()) return;
      const content = (response && response.content) || '';
      // Service hiện trả cờ errored/error (isApiError); giữ regex fallback cho
      // trường hợp bản service cũ chỉ trả câu thông báo.
      const failed = isApiError(response)
        || response?.errored === true
        || /^Xin lỗi, tôi không thể trả lời ngay lúc này\./.test(content);
      const assistantMsg = {
        role: 'assistant',
        content,
        timestamp: Date.now(),
        ...(failed ? { isError: true } : {}),
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      if (stale() || err?.name === 'AbortError') return;
      const errorMsg = {
        role: 'assistant',
        content: 'Xin lỗi, có lỗi xảy ra. Vui lòng thử lại.',
        timestamp: Date.now(),
        isError: true,
      };
      setMessages((prev) => [...prev, errorMsg]);
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
      if (streamControllerRef.current === controller) streamControllerRef.current = null;
    }
  };

  const retryLast = () => {
    if (loading || streamControllerRef.current) return;
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    if (!lastUser) return;
    const base = messages.filter((m) => !m.isError);
    // Bỏ tin user cuối để runChat thêm lại đúng một lần (không gửi trùng).
    const lastIdx = base.map((m) => m.role).lastIndexOf('user');
    const withoutLast = lastIdx >= 0 ? base.slice(0, lastIdx) : base;
    runChat(withoutLast, lastUser.content);
  };

  const handleSend = () => {
    if (!input.trim() || loading) return;
    runChat(messages, input.trim());
  };

  // Nạp lịch sử chat đã lưu của tài khoản này (nếu có).
  useEffect(() => {
    if (scanContext) return; // mở từ kết quả quét → bắt đầu luồng mới
    let alive = true;
    (async () => {
      try {
        const res = await fetchChatHistory();
        if (isApiError(res)) return; // giữ lời chào mặc định khi lỗi
        const items = (res.messages || [])
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && m.content)
          .map((m, i) => ({
            role: m.role,
            content: m.content,
            timestamp: m.createdAt || `history-${i}`,
          }));
        if (alive && items.length && !userTouchedRef.current) {
          setMessages([{ role: 'system', content: SYSTEM_PROMPT, timestamp: 'init-0' }, ...items]);
        }
      } catch {
        /* không có mạng / chưa đăng nhập → giữ lời chào mặc định */
      }
    })();
    return () => { alive = false; };
  }, []);

  // "Cuộc trò chuyện mới": xoá cả trên máy chủ để không hiện lại khi mở app.
  const startNewConversation = () => {
    const doReset = async () => {
      userTouchedRef.current = true;
      requestSeqRef.current += 1;
      if (streamControllerRef.current) {
        streamControllerRef.current.abort();
        streamControllerRef.current = null;
      }
      setLoading(false);
      setMessages(initialMessages);
      try {
        await clearChatHistory();
      } catch {
        /* xoá thất bại thì vẫn reset giao diện */
      }
    };
    Alert.alert(
      'Cuộc trò chuyện mới',
      'Xoá toàn bộ nội dung trò chuyện hiện tại?',
      [
        { text: 'Hủy', style: 'cancel' },
        { text: 'Xoá', style: 'destructive', onPress: doReset },
      ],
      { cancelable: true }
    );
  };

  // Opened from "Hỏi AI về kết quả này" → seed the chat with the diagnosis
  // and let the assistant answer right away (only once per mount).
  const contextKey = scanContext
    ? `${scanContext.at || ''}|${scanContext.id || ''}|${scanContext.disease || ''}`
    : '';

  useEffect(() => {
    if (!scanContext || !contextKey) return;
    if (seededRef.current === contextKey) return;
    seededRef.current = contextKey;
    // Bắt đầu luồng mới cho ca bệnh này để lịch sử hiển thị khớp với máy chủ.
    clearChatHistory().catch(() => {});
    runChat(initialMessages, buildContextPrompt(scanContext));
  }, [contextKey]);

  const visibleMessages = messages.filter((m) => m && m.role !== 'system');

  return (
    <View style={styles.container}>
      <FadeInView translateY={6} duration={200}>
        <ScreenHeader
          title="Trợ lý AI"
          subtitle="Tư vấn bệnh cây trồng"
          onBack={() => navigation?.navigate?.('home')}
          right={
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Bắt đầu cuộc trò chuyện mới"
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              onPress={startNewConversation}
              style={{ padding: 6 }}>
              <Icon name="refresh" size={18} color={colors.muted} />
            </TouchableOpacity>
          }
        />
      </FadeInView>

      {scanContext ? (
        <View style={styles.contextBar}>
          <Text
            style={[typography.body.sm, { color: colors['on-surface'], fontWeight: '600' }]}
            numberOfLines={1}>
            {scanContext.crop || 'Mẫu lá'} · {scanContext.disease || 'Chưa rõ bệnh'}
          </Text>
          <Text style={[typography.body.sm, { color: colors.muted }]} numberOfLines={1}>
            Tư vấn theo kết quả quét
          </Text>
        </View>
      ) : null}

      <FlatList
        ref={flatListRef}
        data={visibleMessages}
        keyExtractor={(m, i) => String(m.timestamp != null ? m.timestamp : i)}
        renderItem={({ item }) => (
          <MessageRow msg={item} loading={loading} onRetry={retryLast} />
        )}
        style={styles.messages}
        contentContainerStyle={{
          paddingBottom: 24,
          paddingTop: spacing['space-md'],
        }}
        ItemSeparatorComponent={() => <View style={{ height: 12 }} />}
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        windowSize={9}
        removeClippedSubviews
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        ListFooterComponent={loading ? (
          <View
            style={[
              styles.msgContainer,
              { alignSelf: 'flex-start', backgroundColor: colors.surface, marginTop: 12 },
            ]}>
            <View style={[styles.avatar, { backgroundColor: colors['primary-subtle'] }]}>
              <View style={[styles.avatarDot, { backgroundColor: colors.primary }]} />
            </View>
            <ActivityIndicator size="small" color={colors.primary} />
          </View>
        ) : null}
      />

      <KeyboardAvoidingView
        style={styles.inputRow}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <TextInput
          style={styles.input}
          value={input}
          onChangeText={setInput}
          placeholder="Nhập câu hỏi về bệnh cây..."
          placeholderTextColor={colors.muted}
          onSubmitEditing={handleSend}
          returnKeyType="send"
          editable={!loading}
        />
        <Button
          variant="primary"
          onPress={handleSend}
          disabled={!input.trim() || loading}
          loading={loading}
          style={[styles.sendBtn, sendHovered && isWeb && interactive.hover.primary]}
          accessibilityLabel="Gửi tin nhắn"
          onMouseEnter={() => isWeb && setSendHovered(true)}
          onMouseLeave={() => isWeb && setSendHovered(false)}>
          {loading ? null : 'Gửi'}
        </Button>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  messages: { flex: 1 },
  contextBar: {
    marginHorizontal: spacing.gutter,
    marginTop: spacing['space-sm'],
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: colors['surface-container-low'],
    gap: 2,
  },
  msgContainer: {
    maxWidth: '85%',
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 10,
    marginHorizontal: spacing.gutter,
  },
  avatar: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarDot: {
    width: 7,
    height: 7,
    borderRadius: 3,
  },
  msgText: {
    fontSize: 15,
    lineHeight: 21,
    flexShrink: 1,
    fontFamily: 'Inter-Regular',
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: spacing.gutter,
    paddingBottom: 16,
    paddingHorizontal: 16,
    borderTopWidth: 1,
    borderTopColor: colors.outline,
    backgroundColor: colors.paper,
    marginBottom: BOTTOM_NAV_HEIGHT,
  },
  retryBtn: {
    marginTop: 4,
    alignSelf: 'flex-start',
    paddingHorizontal: 0,
  },
  input: {
    flex: 1,
    backgroundColor: colors['surface-container-low'],
    borderRadius: 10,
    paddingHorizontal: 18,
    paddingVertical: 11,
    fontSize: 15,
    color: colors['on-surface'],
    minHeight: 44,
    maxHeight: 100,
    fontFamily: 'Inter-Regular',
  },
  sendBtn: {
    width: 48,
    height: 44,
    borderRadius: 10,
    paddingHorizontal: 4,
  },
});
