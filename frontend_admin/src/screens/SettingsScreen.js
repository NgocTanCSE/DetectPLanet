/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { getAdminToken, getApiBase, saveConfig, testConnection } from '../api/client';
import { useRefresh } from '../hooks/useApi';
import { DEFAULT_ADMIN_TOKEN, DEFAULT_API_BASE } from '../config';
import { useToast } from '../components/Toast';
import Icon from '../icons';
import { colors, font } from '../theme';
import {
  Badge,
  Button,
  Divider,
  Input,
  KeyValue,
  Row,
  Screen,
  Section,
} from '../components/UI';

export default function SettingsScreen() {
  const toast = useToast();
  const [base, setBase] = useState(getApiBase());
  const [token, setToken] = useState(getAdminToken());
  const [savedBase, setSavedBase] = useState(getApiBase());
  const [savedToken, setSavedToken] = useState(getAdminToken());
  const [showToken, setShowToken] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [health, setHealth] = useState(null);

  const busy = saving || testing;
  const dirty = base.trim() !== savedBase || token.trim() !== savedToken;

  const syncSaved = useCallback(async () => {
    // Kéo làm mới chỉ đồng bộ lại cấu hình đã lưu + xoá kết quả test cũ,
    // không ghi đè giá trị người dùng đang nhập dở.
    setSavedBase(getApiBase());
    setSavedToken(getAdminToken());
    setHealth(null);
  }, []);
  const { refreshing, onRefresh } = useRefresh(syncSaved);

  const onSave = async () => {
    setSaving(true);
    try {
      await saveConfig({ base, token });
      const nextBase = base.trim().replace(/\/$/, '');
      const nextToken = token.trim();
      setBase(nextBase);
      setToken(nextToken);
      setSavedBase(nextBase);
      setSavedToken(nextToken);
      toast.success('Đã lưu cấu hình kết nối.');
    } catch (err) {
      toast.error(err.message || 'Không lưu được cấu hình.');
    } finally {
      setSaving(false);
    }
  };

  const onTest = async () => {
    setTesting(true);
    setHealth(null);
    try {
      // Chỉ kiểm tra bằng giá trị đang nhập, KHÔNG ghi đè cấu hình đã lưu.
      const result = await testConnection({ base, token });
      setHealth(result);
      toast.success('Kết nối API thành công (chưa lưu cấu hình).');
    } catch (err) {
      toast.error(err.message || 'Không kết nối được API.');
    } finally {
      setTesting(false);
    }
  };

  const useBuildDefaults = () => {
    setBase(DEFAULT_API_BASE);
    setToken(DEFAULT_ADMIN_TOKEN);
    toast.info('Đã điền lại giá trị mặc định đã nhúng (chưa lưu).');
  };

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh}>
      <Section
        title="Kết nối API"
        subtitle="Địa chỉ máy chủ API và mã quản trị"
      >
        <View style={{ gap: 12 }}>
          <Input
            label="Địa chỉ API (URL)"
            value={base}
            onChangeText={setBase}
            placeholder="http://10.0.2.2:887"
            keyboardType="url"
            hint="Trình giả lập Android dùng 10.0.2.2; máy thật dùng địa chỉ IP LAN của máy chủ."
          />
          <View>
            <Input
              label="Mã quản trị (admin token)"
              value={token}
              onChangeText={setToken}
              placeholder="X-Admin-Token"
              secureTextEntry={!showToken}
              autoCapitalize="none"
              hint={`${token ? token.length : 0} ký tự · gửi qua tiêu đề X-Admin-Token`}
            />
            <Button
              title={showToken ? 'Ẩn mã quản trị' : 'Hiện mã quản trị'}
              variant="ghost"
              size="sm"
              icon={showToken ? 'eye' : 'shield'}
              accessibilityLabel={showToken ? 'Ẩn mã quản trị' : 'Hiện mã quản trị'}
              onPress={() => setShowToken((v) => !v)}
              style={{ alignSelf: 'flex-start', marginTop: 4 }}
            />
          </View>
        </View>

        <Row gap={8} style={{ marginTop: 14 }}>
          <Button
            title="Lưu cấu hình"
            icon="check"
            onPress={onSave}
            loading={saving}
            disabled={testing}
            style={{ flex: 1 }}
          />
          <Button
            title="Kiểm tra"
            icon="sync"
            variant="soft"
            onPress={onTest}
            loading={testing}
            disabled={saving}
            style={{ flex: 1 }}
          />
        </Row>
        <Text style={styles.testHint}>
          “Kiểm tra” gọi thử /admin/system bằng giá trị đang nhập và không lưu vào thiết bị.
          {dirty ? ' Có thay đổi chưa lưu.' : ''}
        </Text>
        <Button
          title="Dùng giá trị mặc định đã nhúng"
          variant="ghost"
          size="sm"
          onPress={useBuildDefaults}
          disabled={busy}
          style={{ alignSelf: 'flex-start', marginTop: 8 }}
        />
      </Section>

      <Section title="Trạng thái đang áp dụng" subtitle="Cấu hình đã lưu trên thiết bị">
        <Row gap={8} style={{ flexWrap: 'wrap' }}>
          <Badge
            label={savedToken ? `Đã lưu mã quản trị (${savedToken.length} ký tự)` : 'Chưa có mã quản trị'}
            tone={savedToken ? 'green' : 'red'}
          />
          <Badge
            label={/^https?:\/\//i.test(savedBase) ? 'Địa chỉ API hợp lệ' : 'Địa chỉ API chưa hợp lệ'}
            tone={/^https?:\/\//i.test(savedBase) ? 'green' : 'red'}
          />
          {dirty ? <Badge label="Đang sửa (chưa lưu)" tone="amber" /> : null}
        </Row>
        <KeyValue
          rows={[
            { label: 'Địa chỉ API', value: savedBase, mono: true },
            { label: 'Mã quản trị', value: savedToken ? `${savedToken.slice(0, 4)}…${savedToken.slice(-2)}` : 'Chưa cấu hình', mono: true },
          ]}
        />
      </Section>

      {!!health && (
        <Section title="Kết quả kiểm tra" subtitle="Phản hồi từ /admin/system (giá trị nháp)">
          <Row gap={8} style={{ flexWrap: 'wrap', marginBottom: 12 }}>
            <Badge
              label={health.db?.connected ? 'Cơ sở dữ liệu: đã kết nối' : 'Cơ sở dữ liệu: lỗi kết nối'}
              tone={health.db?.connected ? 'green' : 'red'}
            />
            <Badge
              label={health.ai?.configured ? 'AI Cloudflare: sẵn sàng' : 'AI Cloudflare: chưa cấu hình'}
              tone={health.ai?.configured ? 'green' : 'amber'}
            />
            <Badge label={`${(health.jobs || []).length} tác vụ nền`} tone="blue" />
            <Badge
              label={
                health.auth?.admin_token
                  ? 'Mã quản trị máy chủ: đã cấu hình'
                  : 'Mã quản trị máy chủ: chưa cấu hình'
              }
              tone={health.auth?.admin_token ? 'green' : 'red'}
            />
          </Row>
          <KeyValue
            rows={[
              { label: 'Mô hình chat', value: health.ai?.chat_model },
              { label: 'Mô hình phân tích ảnh', value: health.ai?.vision_model },
              { label: 'Thời gian chờ AI', value: `${health.ai?.timeout || 0} giây` },
              { label: 'Bắt buộc xác thực', value: health.auth?.require_auth ? 'Có' : 'Không' },
              { label: 'Bắt buộc đăng nhập', value: health.auth?.require_login ? 'Có' : 'Không' },
            ]}
          />
        </Section>
      )}

      <Section title="Quyền truy cập" subtitle="Ứng dụng nội bộ, không có màn đăng nhập">
        <View style={styles.noteRow}>
          <View style={styles.noteIcon}>
            <Icon name="shield" size={16} color={colors.primaryDark} />
          </View>
          <Text style={styles.noteText}>
            Mọi yêu cầu gửi kèm tiêu đề X-Admin-Token. Mã quản trị được lưu trong
            EncryptedStorage của thiết bị và không hiển thị cho người dùng cuối.
            Không chia sẻ APK quản trị ra bên ngoài.
          </Text>
        </View>
        <Divider style={{ marginVertical: 12 }} />
        <KeyValue
          rows={[
            { label: 'Gói ứng dụng', value: 'com.agriscan.admin', mono: true },
            { label: 'Phiên bản', value: '1.0.0' },
            { label: 'Nền tảng', value: 'React Native CLI' },
            { label: 'Máy chủ API', value: 'DetectPlanet API v1' },
          ]}
        />
      </Section>
    </Screen>
  );
}

const styles = StyleSheet.create({
  testHint: {
    fontFamily: font.regular,
    fontSize: 10.5,
    lineHeight: 15,
    color: colors.muted,
    marginTop: 8,
  },
  noteRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  noteIcon: {
    width: 30,
    height: 30,
    borderRadius: 9,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  noteText: {
    flex: 1,
    fontFamily: font.regular,
    fontSize: 11.5,
    lineHeight: 18,
    color: colors.textSecondary,
  },
});
