/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { api } from '../api/client';
import { useApi, useRefresh } from '../hooks/useApi';
import { useToast } from '../components/Toast';
import { colors, font, radius } from '../theme';
import {
  Badge,
  Button,
  Card,
  ErrorBox,
  KeyValue,
  Loading,
  Row,
  Screen,
  Section,
  StatCard,
} from '../components/UI';
import {
  fmtDateTime,
  fmtNumber,
  timeAgo,
} from '../utils/format';

const JOB_STATUS_META = {
  ok: { label: 'Thành công', tone: 'green' },
  error: { label: 'Lỗi', tone: 'red' },
  running: { label: 'Đang chạy', tone: 'amber' },
  skipped: { label: 'Đã bỏ qua', tone: 'slate' },
  degraded: { label: 'Cảnh báo', tone: 'amber' },
  locked: { label: 'Đang bận', tone: 'amber' },
  never: { label: 'Chưa chạy', tone: 'slate' },
  idle: { label: 'Chưa chạy', tone: 'slate' },
  not_run: { label: 'Chưa chạy', tone: 'slate' },
  pending: { label: 'Chưa chạy', tone: 'slate' },
};

export default function SystemScreen() {
  const toast = useToast();
  const [runningJob, setRunningJob] = useState(null);

  const { data, loading, error, reload } = useApi('/admin/system');
  const { refreshing, onRefresh } = useRefresh(reload);

  const runJob = async (jobName) => {
    if (runningJob) return;
    setRunningJob(jobName);
    try {
      const result = await api.post('/admin/jobs/run', { job: jobName });
      if (result && result.ok === false) {
        toast.error(result.message || `Không chạy được tác vụ ${jobName}.`);
      } else {
        const msg = result?.message ? `: ${result.message}` : '';
        toast.success(`Đã chạy tác vụ ${jobName}${msg}`);
      }
      await reload(true);
    } catch (err) {
      const status = err?.status ? ` (${err.status})` : '';
      const detail = err?.message || 'Lỗi không xác định';
      toast.error(`Không chạy được tác vụ ${jobName}: ${detail}${status}`);
    } finally {
      setRunningJob(null);
    }
  };

  if (loading && !data) {
    return (
      <Screen refreshing={refreshing} onRefresh={onRefresh}>
        <Loading rows={4} label="Đang tải trạng thái hệ thống…" />
      </Screen>
    );
  }

  if (error && !data) {
    return (
      <Screen refreshing={refreshing} onRefresh={onRefresh}>
        <ErrorBox error={error} onRetry={() => reload()} />
      </Screen>
    );
  }

  const jobs = data?.jobs || [];
  const counts = data?.counts || {};
  const auth = data?.auth || {};

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh}>
      <Section title="Sức khoẻ dịch vụ">
        <Row gap={8} style={{ flexWrap: 'wrap' }}>
          <Badge
            label={data?.db?.connected ? 'Cơ sở dữ liệu: đã kết nối' : 'Cơ sở dữ liệu: lỗi kết nối'}
            tone={data?.db?.connected ? 'green' : 'red'}
          />
          <Badge
            label={data?.ai?.configured ? 'AI Cloudflare: sẵn sàng' : 'AI Cloudflare: chưa cấu hình'}
            tone={data?.ai?.configured ? 'green' : 'amber'}
          />
          <Badge
            label={`Mã quản trị: ${auth.admin_token ? 'đã cấu hình' : 'chưa cấu hình'}`}
            tone={auth.admin_token ? 'green' : 'red'}
          />
        </Row>
        <KeyValue
          rows={[
            { label: 'Mô hình chat', value: data?.ai?.chat_model },
            { label: 'Mô hình phân tích ảnh', value: data?.ai?.vision_model },
            { label: 'Thời gian chờ AI', value: `${data?.ai?.timeout || 0} giây` },
            { label: 'Bắt buộc xác thực', value: auth.require_auth ? 'Có' : 'Không' },
            { label: 'Bắt buộc đăng nhập', value: auth.require_login ? 'Có' : 'Không' },
            { label: 'Thời gian máy chủ', value: data?.time ? fmtDateTime(data.time) : '—' },
          ]}
        />
      </Section>

      <Section title="Tác vụ định kỳ" subtitle={`${jobs.length} tác vụ đã đăng ký`}>
        <View style={{ gap: 8 }}>
          {jobs.map((job) => {
            const rawStatus = job.status ?? job.lastStatus;
            const jobStatus =
              rawStatus === null || rawStatus === undefined
                ? 'never'
                : String(rawStatus).trim().toLowerCase() || 'never';
            const jobMessage = String(job.message ?? job.lastMessage ?? '').trim();
            const jobDuration = job.durationMs ?? job.lastDurationMs;
            const jobRunAt = job.lastRunAt ?? job.runAt ?? null;
            let effectiveStatus = jobStatus === '' ? 'never' : jobStatus;
            if (effectiveStatus === 'error' && /^\[RUNNING\]/i.test(jobMessage)) {
              effectiveStatus = 'running';
            } else if (effectiveStatus === 'error' && /^\[DEGRADED\]/i.test(jobMessage)) {
              effectiveStatus = 'degraded';
            }
            const statusMeta = JOB_STATUS_META[effectiveStatus] || {
              label: jobRunAt ? 'Chưa rõ' : 'Chưa chạy',
              tone: 'slate',
            };
            return (
              <Card key={job.name} style={styles.jobCard}>
                <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <View style={{ flex: 1 }}>
                    <Row gap={6}>
                      <Text style={styles.jobName} numberOfLines={1}>{job.name}</Text>
                      <Badge label={statusMeta.label} tone={statusMeta.tone} />
                    </Row>
                    <Text style={styles.jobMeta} numberOfLines={1}>
                      Lần chạy gần nhất: {jobRunAt ? timeAgo(jobRunAt) : 'chưa chạy lần nào'}
                      {!!jobDuration && ` · ${Math.round(Number(jobDuration) / 1000)} giây`}
                    </Text>
                    {!!jobMessage && (
                      <Text style={styles.jobMsg} numberOfLines={3}>
                        {jobMessage}
                      </Text>
                    )}
                  </View>
                  <Button
                    title="Chạy"
                    size="sm"
                    icon="play_arrow"
                    variant={runningJob === job.name ? 'soft' : 'secondary'}
                    loading={runningJob === job.name}
                    disabled={!!runningJob && runningJob !== job.name}
                    accessibilityLabel={`Chạy tác vụ ${job.name}`}
                    onPress={() => runJob(job.name)}
                  />
                </Row>
              </Card>
            );
          })}
        </View>
      </Section>

      <Section title="Số lượng bản ghi">
        <Row gap={12}>
          <StatCard label="Người dùng" value={fmtNumber(counts.users)} icon="users" tone="blue" />
          <StatCard label="Lượt quét" value={fmtNumber(counts.scans)} icon="camera" tone="green" />
        </Row>
        <Row gap={12}>
          <StatCard label="Cẩm nang" value={fmtNumber(counts.guides)} icon="menu_book" tone="purple" />
          <StatCard label="Cảnh báo" value={fmtNumber(counts.crop_disease_alerts)} icon="warning" tone="amber" />
        </Row>
        <Row gap={12}>
          <StatCard label="Báo cáo cộng đồng" value={fmtNumber(counts.disease_reports)} icon="flag" tone="red" />
          <StatCard label="Thông báo" value={fmtNumber(counts.notifications)} icon="notifications" tone="blue" />
        </Row>
        <Row gap={12}>
          <StatCard label="Báo cáo AI" value={fmtNumber(counts.admin_reports)} icon="auto_awesome" tone="purple" />
        </Row>
      </Section>
    </Screen>
  );
}

const styles = StyleSheet.create({
  jobCard: { padding: 12, gap: 6 },
  jobName: { flexShrink: 1, fontFamily: font.semibold, fontSize: 12.5, color: colors.text },
  jobMeta: { fontFamily: font.regular, fontSize: 10, color: colors.muted, marginTop: 2 },
  jobMsg: {
    fontFamily: 'monospace',
    fontSize: 9.5,
    lineHeight: 14,
    color: colors.textSecondary,
    marginTop: 4,
    backgroundColor: colors.surfaceLow,
    borderRadius: radius.sm,
    padding: 8,
  },
});