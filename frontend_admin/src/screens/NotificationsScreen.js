/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { memo, useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { api } from '../api/client';
import { useApi, useRefresh } from '../hooks/useApi';
import { useToast } from '../components/Toast';
import Icon from '../icons';
import { colors, font, radius } from '../theme';
import {
  Badge,
  Button,
  Card,
  Divider,
  Empty,
  ErrorBox,
  Input,
  InlineLoading,
  KeyValue,
  ListScreen,
  Loading,
  ModalSheet,
  Pagination,
  ProgressBar,
  Row,
  Select,
  StatCard,
} from '../components/UI';
import {
  fmtDateTime,
  fmtNumber,
  fmtPercent,
  notificationTypeLabel,
  targetLabel,
  timeAgo,
} from '../utils/format';

const TYPE_OPTIONS = [
  { value: 'info', label: 'Thông tin' },
  { value: 'warning', label: 'Cảnh báo' },
  { value: 'alert', label: 'Cảnh báo dịch' },
  { value: 'success', label: 'Thành công' },
  { value: 'error', label: 'Lỗi' },
];

const TARGET_OPTIONS = [
  { value: 'all', label: 'Tất cả người dùng' },
  { value: 'province', label: 'Theo tỉnh' },
  { value: 'crop', label: 'Theo cây trồng' },
  { value: 'user', label: 'Một người dùng' },
];

const EMPTY_CROPS = [];

export default function NotificationsScreen() {
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [composeOpen, setComposeOpen] = useState(false);
  const [detailId, setDetailId] = useState(null);

  const meta = useApi('/admin/alerts/meta');
  const { data, loading, error, reload } = useApi('/admin/notifications', {
    page,
    per_page: 20,
  });

  const { refreshing, onRefresh } = useRefresh(reload);
  const items = data?.items || [];
  const crops = meta.data?.crops || EMPTY_CROPS;

  const remove = useCallback(
    (item) => {
      Alert.alert('Xoá lần gửi?', 'Toàn bộ thông báo con của lần gửi này cũng bị xoá.', [
        { text: 'Huỷ', style: 'cancel' },
        {
          text: 'Xoá',
          style: 'destructive',
          onPress: async () => {
            try {
              await api.del(`/admin/notifications/${item.id}`);
              toast.success('Đã xoá lần gửi thông báo.');
              if (items.length === 1 && page > 1) setPage(page - 1);
              else await reload(true);
            } catch (err) {
              toast.error(err.message || 'Không xoá được.');
            }
          },
        },
      ]);
    },
    [toast, items.length, page, reload],
  );

  const keyExtractor = useCallback((item) => String(item.id), []);
  const renderItem = useCallback(
    ({ item }) => (
      <NotificationRow item={item} crops={crops} onOpen={setDetailId} onRemove={remove} />
    ),
    [crops, remove],
  );

  const header = (
    <View style={{ gap: 12 }}>
      <Row style={{ justifyContent: 'space-between' }}>
        <Text style={styles.count}>{fmtNumber(data?.total)} lần gửi</Text>
        <Button title="Gửi thông báo" icon="send" size="sm" onPress={() => setComposeOpen(true)} />
      </Row>
      {!!error && <ErrorBox error={error} onRetry={() => reload()} />}
      {loading && !!data ? <InlineLoading /> : null}
    </View>
  );

  const empty =
    loading && !data ? (
      <Loading rows={4} label="Đang tải thông báo…" />
    ) : !!data && items.length === 0 ? (
      <Card>
        <Empty
          icon="notifications"
          title="Chưa có lần gửi thông báo"
          message="Bấm “Gửi thông báo” để tạo đợt thông báo đầu tiên."
        />
      </Card>
    ) : null;

  const footer = data ? (
    <Pagination
      page={data.page}
      perPage={data.per_page}
      total={data.total}
      onPage={(next) => setPage(next)}
    />
  ) : null;

  return (
    <>
      <ListScreen
        data={items}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        header={header}
        footer={footer}
        empty={empty}
        refreshing={refreshing}
        onRefresh={onRefresh}
      />

      <ComposeModal
        visible={composeOpen}
        onClose={() => setComposeOpen(false)}
        onDone={() => reload(true)}
        provinces={meta.data?.provinces || []}
        crops={crops}
      />

      {!!detailId && (
        <NotificationDetail
          id={detailId}
          crops={crops}
          onClose={() => setDetailId(null)}
        />
      )}
    </>
  );
}

const NotificationRow = memo(function NotificationRow({ item, crops, onOpen, onRemove }) {
  return (
    <Card style={styles.card}>
      <Pressable
        onPress={() => onOpen(item.id)}
        accessibilityRole="button"
        accessibilityLabel={`Xem chi tiết thông báo ${item.title}`}
        style={({ pressed }) => [styles.cardMain, pressed && { opacity: 0.75 }]}
      >
        <View style={styles.iconBox}>
          <Icon name="notifications" size={18} color={colors.info} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Row gap={6}>
            <Text style={styles.title} numberOfLines={1}>
              {item.title}
            </Text>
            <Badge label={notificationTypeLabel(item.type)} tone="blue" />
          </Row>
          <Text style={styles.body} numberOfLines={2}>
            {item.body}
          </Text>
          <Text style={styles.meta} numberOfLines={1}>
            {targetLabel(item.target, item.targetValue, crops)} ·{' '}
            {fmtNumber(item.sent)} người nhận · {timeAgo(item.createdAt)}
          </Text>
          <View style={{ marginTop: 6 }}>
            <ProgressBar value={item.readRate} height={5} />
            <Text style={styles.rate}>
              Đã đọc {fmtNumber(item.read)}/{fmtNumber(item.sent)} ({fmtPercent(item.readRate)})
            </Text>
          </View>
        </View>
      </Pressable>
      <Pressable
        onPress={() => onRemove(item)}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={`Xoá lần gửi thông báo ${item.title}`}
        style={styles.trash}
      >
        <Icon name="trash" size={15} color={colors.textSecondary} />
      </Pressable>
    </Card>
  );
});

function ComposeModal({ visible, onClose, onDone, provinces, crops }) {
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [type, setType] = useState('info');
  const [target, setTarget] = useState('all');
  const [targetValue, setTargetValue] = useState('');
  const [preview, setPreview] = useState(null);
  const [checking, setChecking] = useState(false);
  const [sending, setSending] = useState(false);

  const provinceOptions = provinces.map((p) => ({ value: p, label: p }));
  const cropOptions = crops.map((c) => ({ value: c.slug, label: c.label }));

  const reset = () => {
    setTitle('');
    setBody('');
    setType('info');
    setTarget('all');
    setTargetValue('');
    setPreview(null);
  };

  // Đóng/huỷ modal thì xoá nháp để lần mở sau không dính nội dung cũ.
  useEffect(() => {
    if (!visible) reset();
  }, [visible]);

  const validateTarget = () => {
    const value = targetValue.trim();
    if (target !== 'all' && !value) {
      toast.error('Chọn đối tượng nhận thông báo.');
      return null;
    }
    if (target === 'user' && !/^[1-9]\d*$/.test(value)) {
      toast.error('Mã người dùng phải là số nguyên dương.');
      return null;
    }
    return value;
  };

  const describeError = (err, fallback) => {
    const field = err?.payload?.field;
    if (field === 'target_value') {
      if (target === 'user') return 'Mã người dùng phải là số nguyên dương.';
      if (target === 'crop') return 'Cây trồng không hợp lệ hoặc không còn tồn tại.';
      return err?.message || 'Đối tượng nhận không hợp lệ.';
    }
    if (field === 'title') return 'Tiêu đề phải từ 1 đến 255 ký tự.';
    if (field === 'body') return 'Nội dung phải từ 1 đến 5000 ký tự.';
    if (field === 'type') return 'Loại thông báo không hợp lệ.';
    if (field === 'target') return 'Đối tượng nhận không hợp lệ.';
    return err?.message || fallback;
  };

  const updateTargetValue = (value) => {
    setTargetValue(value);
    setPreview(null);
  };

  const check = async () => {
    const value = validateTarget();
    if (value === null) return;
    setChecking(true);
    setPreview(null);
    try {
      const result = await api.post('/admin/notifications/preview', {
        target,
        target_value: value,
      });
      setPreview(Number(result?.recipients) || 0);
    } catch (err) {
      toast.error(describeError(err, 'Không đếm được người nhận.'));
    } finally {
      setChecking(false);
    }
  };

  const doSend = async () => {
    setSending(true);
    try {
      const result = await api.post('/admin/notifications/broadcast', {
        title: title.trim(),
        body: body.trim(),
        type,
        target,
        target_value: targetValue.trim(),
      });
      toast.success(`Đã gửi cho ${fmtNumber(result.recipients)} người.`);
      onDone?.();
      onClose();
      reset();
    } catch (err) {
      const suffix = err?.status && !err?.payload?.field ? ` (${err.status})` : '';
      toast.error(`${describeError(err, 'Không gửi được thông báo.')}${suffix}`);
    } finally {
      setSending(false);
    }
  };

  const send = async () => {
    if (!title.trim() || !body.trim()) {
      toast.error('Nhập tiêu đề và nội dung.');
      return;
    }
    const value = validateTarget();
    if (value === null) return;
    let count = preview;
    if (count === null) {
      setChecking(true);
      try {
        const result = await api.post('/admin/notifications/preview', {
          target,
          target_value: value,
        });
        count = Number(result?.recipients) || 0;
        setPreview(count);
      } catch (err) {
        toast.error(describeError(err, 'Không đếm được người nhận.'));
        return;
      } finally {
        setChecking(false);
      }
    }
    if (!count) {
      toast.error('Không có người nhận phù hợp với đối tượng đã chọn.');
      return;
    }
    Alert.alert(
      'Gửi thông báo?',
      `Thông báo sẽ được gửi tới ${fmtNumber(count)} người nhận${
        target === 'all' ? ' (toàn bộ tài khoản đang hoạt động)' : ''
      }. Không thể hoàn tác.`,
      [
        { text: 'Huỷ', style: 'cancel' },
        { text: 'Gửi', style: 'destructive', onPress: () => doSend() },
      ],
    );
  };

  return (
    <ModalSheet
      visible={visible}
      title="Gửi thông báo"
      subtitle="Gửi tới người dùng đang hoạt động"
      onClose={onClose}
      maxHeight="92%"
      footer={
        <>
          <Button
            title="Huỷ"
            variant="secondary"
            onPress={onClose}
            disabled={sending || checking}
          />
          <Button
            title="Gửi"
            icon="send"
            loading={sending || checking}
            disabled={sending || checking}
            onPress={send}
          />
        </>
      }
    >
      <Input
        label="Tiêu đề *"
        value={title}
        onChangeText={setTitle}
        placeholder="Cảnh báo đạo ôn"
        maxLength={255}
      />
      <Input
        label="Nội dung *"
        value={body}
        onChangeText={setBody}
        multiline
        placeholder="Nội dung hiển thị trong ứng dụng…"
        maxLength={5000}
      />
      <Select label="Loại" value={type} options={TYPE_OPTIONS} onChange={setType} />
      <Select
        label="Đối tượng"
        value={target}
        options={TARGET_OPTIONS}
        onChange={(value) => {
          setTarget(value);
          setTargetValue('');
          setPreview(null);
        }}
      />

      {target === 'province' && (
        <Select
          label="Tỉnh/thành"
          value={targetValue}
          options={provinceOptions}
          onChange={updateTargetValue}
          placeholder="Chọn tỉnh"
        />
      )}
      {target === 'crop' && (
        <Select
          label="Cây trồng"
          value={targetValue}
          options={cropOptions}
          onChange={updateTargetValue}
          placeholder="Chọn cây trồng"
        />
      )}
      {target === 'user' && (
        <Input
          label="Mã người dùng"
          value={targetValue}
          onChangeText={updateTargetValue}
          keyboardType="number-pad"
          placeholder="Ví dụ 12"
          maxLength={120}
        />
      )}

      <Row gap={8}>
        <Button
          title="Kiểm tra người nhận"
          size="sm"
          variant="soft"
          icon="users"
          loading={checking}
          disabled={sending || checking}
          onPress={check}
          style={{ flex: 1 }}
        />
        {preview !== null && (
          <Badge label={`${fmtNumber(preview)} người`} tone={preview ? 'green' : 'red'} />
        )}
      </Row>

      <View style={styles.noteBox}>
        <Icon name="warning" size={15} color={colors.warningText} />
        <Text style={styles.noteText}>
          Chỉ gửi tới tài khoản đang hoạt động. Không có chế độ gửi thử; hãy kiểm tra kỹ đối
          tượng trước khi gửi.
        </Text>
      </View>
    </ModalSheet>
  );
}

function NotificationDetail({ id, crops, onClose }) {
  const { data, loading, error, reload } = useApi(`/admin/notifications/${id}`);
  const broadcast = data?.broadcast;
  const stats = data?.stats || {};
  const recipients = data?.recipients || [];

  return (
    <ModalSheet
      visible
      title={broadcast?.title || 'Chi tiết thông báo'}
      subtitle={broadcast ? fmtDateTime(broadcast.createdAt) : `Mã ${id}`}
      onClose={onClose}
      maxHeight="90%"
      footer={<Button title="Đóng" variant="secondary" onPress={onClose} />}
    >
      {loading && !data ? <Loading rows={3} /> : null}
      {!!error && <ErrorBox error={error} onRetry={() => reload()} />}

      {!!broadcast && (
        <>
          <Text style={styles.detailBody}>{broadcast.body}</Text>
          <Row gap={8}>
            <Badge label={notificationTypeLabel(broadcast.type)} tone="blue" />
            <Badge
              label={targetLabel(broadcast.target, broadcast.targetValue, crops)}
              tone="purple"
            />
          </Row>

          <Row gap={8}>
            <StatCard label="Đã gửi" value={fmtNumber(stats.sent)} icon="send" tone="blue" />
            <StatCard label="Đã đọc" value={fmtNumber(stats.read)} icon="eye" tone="green" />
          </Row>
          <View>
            <Row style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <Text style={styles.rateLabel}>Tỉ lệ đọc</Text>
              <Text style={styles.rateValue}>{fmtPercent(stats.readRate)}</Text>
            </Row>
            <ProgressBar value={stats.readRate} />
          </View>

          <KeyValue
            rows={[
              { label: 'Chưa đọc', value: fmtNumber(stats.unread) },
              { label: 'Người nhận', value: fmtNumber(broadcast.recipients) },
              { label: 'Mã', value: broadcast.id, mono: true },
            ]}
          />

          <Divider />
          <Text style={styles.blockTitle}>Người nhận ({recipients.length})</Text>
          {recipients.slice(0, 40).map((r) => (
            <View key={r.userId}>
              <Row style={{ paddingVertical: 7 }} gap={8}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.recipientName}>{r.name || r.email}</Text>
                  <Text style={styles.recipientEmail}>{r.email}</Text>
                </View>
                <Badge
                  label={r.isRead ? `Đã đọc ${timeAgo(r.readAt)}` : 'Chưa đọc'}
                  tone={r.isRead ? 'green' : 'slate'}
                />
              </Row>
              <Divider />
            </View>
          ))}
          {recipients.length > 40 && (
            <Text style={styles.more}>… và {recipients.length - 40} người khác</Text>
          )}
        </>
      )}
    </ModalSheet>
  );
}

const styles = StyleSheet.create({
  count: { fontFamily: font.medium, fontSize: 12, color: colors.textSecondary },
  card: { padding: 0, overflow: 'hidden' },
  cardMain: { flexDirection: 'row', gap: 10, padding: 13, paddingRight: 36 },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: 11,
    backgroundColor: colors.infoSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { flexShrink: 1, fontFamily: font.semibold, fontSize: 12.5, color: colors.text },
  body: { fontFamily: font.regular, fontSize: 11, lineHeight: 16, color: colors.textSecondary, marginTop: 3 },
  meta: { fontFamily: font.regular, fontSize: 9.5, color: colors.muted, marginTop: 4 },
  rate: { fontFamily: font.regular, fontSize: 9.5, color: colors.muted, marginTop: 3 },
  trash: { position: 'absolute', right: 6, top: 8, padding: 8 },
  noteBox: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'flex-start',
    backgroundColor: colors.warningSoft,
    borderRadius: radius.md,
    padding: 10,
  },
  noteText: { flex: 1, fontFamily: font.regular, fontSize: 10.5, lineHeight: 16, color: colors.warningText },
  detailBody: { fontFamily: font.regular, fontSize: 12.5, lineHeight: 19, color: colors.text },
  rateLabel: { fontFamily: font.medium, fontSize: 11, color: colors.textSecondary },
  rateValue: { fontFamily: font.bold, fontSize: 11.5, color: colors.text },
  blockTitle: {
    fontFamily: font.semibold,
    fontSize: 11,
    color: colors.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  recipientName: { fontFamily: font.medium, fontSize: 11.5, color: colors.text },
  recipientEmail: { fontFamily: font.regular, fontSize: 10, color: colors.muted, marginTop: 1 },
  more: { fontFamily: font.regular, fontSize: 10.5, color: colors.muted, marginTop: 6 },
});
