import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { decryptSecret, validateSupabaseUrl } from './crypto.ts';
import {
  getDueScheduledProjects,
  getNotificationSettings,
  getPrimarySupabaseConfig,
  getProjectPublicById,
  getProjectRecordById,
  insertNotification,
  insertTriggerLog,
  updateProjectExecutionStatus,
  type LogStatus,
  type NotificationRecord,
  type ProjectPublic,
  type ProjectRecord,
  type TriggerLogRecord,
  type TriggerMode,
  type TriggerSource,
} from './db.ts';

export type RealtimeEvent =
  | { type: 'trigger:log'; payload: TriggerLogRecord }
  | { type: 'notification:new'; payload: NotificationRecord }
  | { type: 'project:updated'; payload: ProjectPublic }
  | { type: 'project:deleted'; payload: { id: string } }
  | { type: 'connected'; payload: { serverTime: string } };

type Broadcaster = (event: RealtimeEvent) => void;

let broadcastFn: Broadcaster = () => {};
let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let isSchedulerTickRunning = false;

export function setRealtimeBroadcaster(fn: Broadcaster): void {
  broadcastFn = fn;
}

export function broadcastEvent(event: RealtimeEvent): void {
  broadcastFn(event);
}

export function computeNextRunIso(scheduleMinutes: number, fromDate = new Date()): string | null {
  if (!scheduleMinutes || scheduleMinutes <= 0) return null;
  const next = new Date(fromDate.getTime() + scheduleMinutes * 60_000);
  return next.toISOString();
}

function sanitizeResourceSlug(raw: string): string {
  return raw.trim().replace(/^\/+/, '').replace(/[^a-zA-Z0-9_.\-/]/g, '');
}

function buildSupabaseHeaders(apiKey: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: apiKey,
    ...extra,
  };
  // Legacy anon/service_role JWT keys require Authorization Bearer; modern sb_publishable_/sb_secret_ keys use apikey header
  if (apiKey.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

async function performSupabaseCall(params: {
  supabaseUrl: string;
  apiKey: string;
  triggerMode: TriggerMode;
  targetResource: string;
  projectId: string;
  projectName: string;
  source: TriggerSource;
  appUrl?: string;
}): Promise<{
  ok: boolean;
  httpStatus: number | null;
  latencyMs: number;
  summary: string;
  errorMessage: string | null;
}> {
  const urlCheck = await validateSupabaseUrl(params.supabaseUrl);
  if (!urlCheck.ok) {
    return {
      ok: false,
      httpStatus: null,
      latencyMs: 0,
      summary: 'การตรวจสอบความปลอดภัยของ URL ไม่ผ่าน',
      errorMessage: urlCheck.error,
    };
  }

  const baseUrl = urlCheck.normalizedUrl;
  const slug = sanitizeResourceSlug(params.targetResource);
  const startMs = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);

  try {
    if (params.triggerMode === 'edge_function' || params.triggerMode === 'edge_and_db') {
      const fnName = slug || 'auto-trigger-notify';
      const endpoint = `${baseUrl}/functions/v1/${fnName}`;
      const callbackUrl = params.appUrl
        ? `${params.appUrl.replace(/\/+$/, '')}/api/webhooks/supabase/${params.projectId}`
        : undefined;

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: buildSupabaseHeaders(params.apiKey, {
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({
          source: params.source,
          project_id: params.projectId,
          project_name: params.projectName,
          triggered_at: new Date().toISOString(),
          callback_url: callbackUrl,
        }),
        signal: controller.signal,
      });

      const bodyText = await res.text();
      let dbPingSummary = '';

      if (params.triggerMode === 'edge_and_db' && res.ok) {
        const supabase = createClient(baseUrl, params.apiKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const { error: restErr } = await supabase.rpc('version').maybeSingle();
        if (restErr && !restErr.message.includes('Could not find the function')) {
          dbPingSummary = ` · REST Check: ${restErr.message}`;
        } else {
          const restRes = await fetch(`${baseUrl}/rest/v1/`, {
            method: 'GET',
            headers: buildSupabaseHeaders(params.apiKey),
            signal: controller.signal,
          });
          dbPingSummary = ` · DB REST HTTP ${restRes.status}`;
        }
      }

      const latencyMs = Date.now() - startMs;
      const cleanBody = bodyText.slice(0, 500) || `HTTP ${res.status}`;
      if (!res.ok) {
        return {
          ok: false,
          httpStatus: res.status,
          latencyMs,
          summary: `Edge Function "${fnName}" ตอบกลับ HTTP ${res.status}`,
          errorMessage: cleanBody,
        };
      }

      return {
        ok: true,
        httpStatus: res.status,
        latencyMs,
        summary: `เรียก Edge Function "${fnName}" สำเร็จ (${latencyMs}ms)${dbPingSummary} · ${cleanBody}`,
        errorMessage: null,
      };
    }

    if (params.triggerMode === 'rpc_function') {
      const rpcName = slug || 'supapulse_ping';
      const endpoint = `${baseUrl}/rest/v1/rpc/${rpcName}`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: buildSupabaseHeaders(params.apiKey, {
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({
          triggered_by: 'supapulse',
          source: params.source,
        }),
        signal: controller.signal,
      });

      const latencyMs = Date.now() - startMs;
      const bodyText = (await res.text()).slice(0, 500);
      if (!res.ok) {
        return {
          ok: false,
          httpStatus: res.status,
          latencyMs,
          summary: `RPC "${rpcName}" ตอบกลับ HTTP ${res.status}`,
          errorMessage: bodyText || `HTTP ${res.status}`,
        };
      }

      return {
        ok: true,
        httpStatus: res.status,
        latencyMs,
        summary: `กระตุ้น RPC "${rpcName}" สำเร็จ (${latencyMs}ms) · ${bodyText || 'OK'}`,
        errorMessage: null,
      };
    }

    // Default: rest_heartbeat
    const endpoint = slug
      ? `${baseUrl}/rest/v1/${slug}?select=*&limit=1`
      : `${baseUrl}/rest/v1/`;

    let res = await fetch(endpoint, {
      method: 'GET',
      headers: buildSupabaseHeaders(params.apiKey, {
        Accept: 'application/json',
      }),
      signal: controller.signal,
    });

    let usedAuthHealth = false;
    if (!slug && res.status === 401) {
      // Modern sb_publishable_ keys cannot list root OpenAPI schema (/rest/v1/); verify via /auth/v1/health
      const healthRes = await fetch(`${baseUrl}/auth/v1/health`, {
        method: 'GET',
        headers: buildSupabaseHeaders(params.apiKey),
        signal: controller.signal,
      });
      if (healthRes.ok) {
        res = healthRes;
        usedAuthHealth = true;
      }
    }

    const latencyMs = Date.now() - startMs;
    const bodyText = (await res.text()).slice(0, 400);

    if (!res.ok) {
      return {
        ok: false,
        httpStatus: res.status,
        latencyMs,
        summary: `REST Heartbeat ตอบกลับ HTTP ${res.status}`,
        errorMessage: bodyText || `HTTP ${res.status}`,
      };
    }

    return {
      ok: true,
      httpStatus: res.status,
      latencyMs,
      summary: slug
        ? `Query ตาราง "${slug}" สำเร็จ (${latencyMs}ms) · HTTP ${res.status}`
        : usedAuthHealth
          ? `เชื่อมต่อ Supabase Auth & Project Health สำเร็จ (${latencyMs}ms) · HTTP ${res.status}`
          : `เชื่อมต่อ Supabase REST API สำเร็จ (${latencyMs}ms) · HTTP ${res.status}`,
      errorMessage: null,
    };
  } catch (err) {
    const latencyMs = Date.now() - startMs;
    const message =
      err instanceof Error
        ? err.name === 'AbortError'
          ? 'หมดเวลาการเชื่อมต่อ (Timeout 15 วินาที)'
          : err.message
        : 'เกิดข้อผิดพลาดระหว่างเชื่อมต่อ Supabase';

    return {
      ok: false,
      httpStatus: null,
      latencyMs,
      summary: 'ไม่สามารถเชื่อมต่อปลายทาง Supabase ได้',
      errorMessage: message,
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function forwardExternalNotification(notification: NotificationRecord): Promise<void> {
  try {
    const settings = await getNotificationSettings();
    const target = settings.webhook_forward_url.trim();
    if (!target) return;

    const urlCheck = await validateSupabaseUrl(target);
    if (!urlCheck.ok) return;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      await fetch(urlCheck.normalizedUrl + new URL(target).pathname + new URL(target).search, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'supapulse.notification',
          notification,
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Non-fatal forwarding failure
  }
}

export async function testSupabaseConnection(input: {
  supabaseUrl: string;
  apiKey: string;
  triggerMode: TriggerMode;
  targetResource: string;
}) {
  return performSupabaseCall({
    supabaseUrl: input.supabaseUrl,
    apiKey: input.apiKey,
    triggerMode: input.triggerMode,
    targetResource: input.targetResource,
    projectId: 'connection-test',
    projectName: 'Connection Test',
    source: 'manual',
  });
}

export async function executeProjectTrigger(
  projectId: string,
  source: TriggerSource,
  appUrl?: string
): Promise<{
  log: TriggerLogRecord;
  project: ProjectPublic;
  notification: NotificationRecord | null;
} | null> {
  const record: ProjectRecord | null = await getProjectRecordById(projectId);
  if (!record) return null;

  const nowIso = new Date().toISOString();
  const apiKey = decryptSecret(record.api_key_encrypted);

  let status: LogStatus = 'error';
  let httpStatus: number | null = null;
  let latencyMs = 0;
  let responseSummary = '';
  let errorMessage: string | null = null;

  if (!apiKey) {
    status = 'error';
    responseSummary = 'ไม่สามารถถอดรหัส API Key ได้';
    errorMessage =
      'API Key ไม่สามารถถอดรหัสได้ (หากรีสตาร์ทเซิร์ฟเวอร์โดยไม่ได้ตั้งค่า CREDENTIAL_ENCRYPTION_KEY กรุณาอัปเดต API Key ใหม่)';
  } else {
    const callRes = await performSupabaseCall({
      supabaseUrl: record.supabase_url,
      apiKey,
      triggerMode: record.trigger_mode,
      targetResource: record.target_resource,
      projectId: record.id,
      projectName: record.project_name,
      source,
      appUrl,
    });

    httpStatus = callRes.httpStatus;
    latencyMs = callRes.latencyMs;
    responseSummary = callRes.summary;
    errorMessage = callRes.errorMessage;

    if (callRes.ok) {
      status = latencyMs > record.latency_threshold_ms ? 'warning' : 'success';
    } else {
      status = 'error';
    }
  }

  const nextRunAt = record.is_active ? computeNextRunIso(record.schedule_minutes, new Date()) : null;
  await updateProjectExecutionStatus(record.id, status, latencyMs, nowIso, nextRunAt);

  const log = await insertTriggerLog({
    id: crypto.randomUUID(),
    project_id: record.id,
    project_name: record.project_name,
    color_tag: record.color_tag,
    trigger_source: source,
    trigger_mode: record.trigger_mode,
    status,
    http_status: httpStatus,
    latency_ms: latencyMs,
    response_summary: responseSummary,
    error_message: errorMessage,
    triggered_at: nowIso,
  });

  broadcastEvent({ type: 'trigger:log', payload: log });

  const updatedProject = (await getProjectPublicById(record.id))!;
  broadcastEvent({ type: 'project:updated', payload: updatedProject });

  let createdNotification: NotificationRecord | null = null;
  const shouldNotify =
    (status === 'success' && Boolean(record.notify_on_success)) ||
    (status === 'warning' && (Boolean(record.notify_on_success) || Boolean(record.notify_on_error))) ||
    (status === 'error' && Boolean(record.notify_on_error));

  if (shouldNotify) {
    const severity = status === 'success' ? 'success' : status === 'warning' ? 'warning' : 'error';
    const title =
      status === 'success'
        ? `กระตุ้น ${record.project_name} สำเร็จ`
        : status === 'warning'
          ? `${record.project_name} ตอบสนองช้ากว่าเกณฑ์ (${latencyMs}ms)`
          : `กระตุ้น ${record.project_name} ไม่สำเร็จ`;

    const message =
      status === 'error'
        ? `${errorMessage ?? responseSummary} · แจ้งเตือนไปยัง ${record.project_email}`
        : `${responseSummary} · ผู้รับ: ${record.project_email}`;

    createdNotification = await insertNotification({
      id: crypto.randomUUID(),
      project_id: record.id,
      project_name: record.project_name,
      severity,
      title,
      message,
      channel: source === 'edge_webhook' ? 'edge_trigger' : 'realtime',
      created_at: nowIso,
    });

    broadcastEvent({ type: 'notification:new', payload: createdNotification });
    void forwardExternalNotification(createdNotification);
  }

  return { log, project: updatedProject, notification: createdNotification };
}

export function startAutoScheduler(getAppUrl: () => string): void {
  if (schedulerTimer) return;

  schedulerTimer = setInterval(async () => {
    if (isSchedulerTickRunning) return;
    if (!getPrimarySupabaseConfig()) return;
    isSchedulerTickRunning = true;
    try {
      const dueProjects = await getDueScheduledProjects(new Date().toISOString());
      for (const proj of dueProjects) {
        await executeProjectTrigger(proj.id, 'auto_schedule', getAppUrl());
      }
    } catch {
      // Skip tick if tables are not yet provisioned in Supabase
    } finally {
      isSchedulerTickRunning = false;
    }
  }, 30_000);
}

export function stopAutoScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}
