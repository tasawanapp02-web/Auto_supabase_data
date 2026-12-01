import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  AnalyticsResponse,
  AppUserItem,
  AuthUsageLog,
  AuthUser,
  LogStatus,
  NotificationItem,
  NotificationSettings,
  ProjectUsageMetrics,
  SupabaseProject,
  SupabaseSchemaDiagnostics,
  TriggerLog,
  TriggerMode,
  TriggerSource,
} from '../types';

export type ClientBackendMode = 'server' | 'remote_server' | 'direct_supabase' | 'browser_local';

const REMOTE_SERVER_STORAGE_KEY = 'supapulse_remote_server_url';
const BROWSER_MODE_FLAG_KEY = 'supapulse_gh_browser_mode';
const SUPABASE_SESSION_KEY = 'supapulse_gh_supabase_conn';
const LOCAL_PROJECTS_KEY = 'supapulse_local_projects_v1';
const LOCAL_LOGS_KEY = 'supapulse_local_logs_v1';
const LOCAL_NOTIFS_KEY = 'supapulse_local_notifications_v1';
const LOCAL_SETTINGS_KEY = 'supapulse_local_settings_v1';
const LOCAL_USERS_KEY = 'supapulse_local_users_v1';
const LOCAL_AUTH_LOGS_KEY = 'supapulse_local_auth_logs_v1';

const REQUIRED_TABLES = [
  'supapulse_projects',
  'supapulse_trigger_logs',
  'supapulse_notifications',
  'supapulse_settings',
  'app_users',
  'app_auth_logs',
  'supapulse_heartbeats',
] as const;

type RealtimeListener = (event: { type: string; payload: unknown }) => void;

const staticListeners = new Set<RealtimeListener>();
let detectedMode: ClientBackendMode | null = null;
let directSupabaseUrl = '';
let directSupabaseKey = '';
let directClient: SupabaseClient | null = null;
let staticSchedulerTimer: ReturnType<typeof setInterval> | null = null;
let staticSchedulerBusy = false;

interface StoredProjectInternal extends SupabaseProject {
  api_key_raw?: string;
}

interface StoredLocalUser {
  id: string;
  username: string;
  password_hash: string;
  role: 'admin' | 'operator';
  last_login_at: string | null;
  created_at: string;
}

const DEFAULT_SETTINGS: NotificationSettings = {
  realtime_toast: true,
  sound_enabled: true,
  browser_push: false,
  email_alert_enabled: true,
  default_alert_email: '',
  webhook_forward_url: '',
  updated_at: new Date().toISOString(),
};

function emitStaticEvent(type: string, payload: unknown) {
  for (const listener of staticListeners) {
    try {
      listener({ type, payload });
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeStaticEvents(listener: RealtimeListener): () => void {
  staticListeners.add(listener);
  return () => {
    staticListeners.delete(listener);
  };
}

export function getRemoteServerUrl(): string {
  try {
    return (localStorage.getItem(REMOTE_SERVER_STORAGE_KEY) || '').trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function setRemoteServerUrl(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  if (clean) {
    localStorage.setItem(REMOTE_SERVER_STORAGE_KEY, clean);
  } else {
    localStorage.removeItem(REMOTE_SERVER_STORAGE_KEY);
  }
  detectedMode = null;
}

export function isStaticHostMode(): boolean {
  return detectedMode !== null && detectedMode !== 'server' && detectedMode !== 'remote_server';
}

export function getActiveClientMode(): ClientBackendMode {
  return detectedMode ?? 'server';
}

export function enableBrowserLocalWorkspace(): void {
  localStorage.setItem(BROWSER_MODE_FLAG_KEY, '1');
  detectedMode = 'browser_local';
}

export function resetStaticConnectionMode(): void {
  localStorage.removeItem(BROWSER_MODE_FLAG_KEY);
  sessionStorage.removeItem(SUPABASE_SESSION_KEY);
  directSupabaseUrl = '';
  directSupabaseKey = '';
  directClient = null;
  stopStaticAutoScheduler();
  detectedMode = null;
}

function loadSavedDirectSupabase(): void {
  if (directSupabaseUrl && directSupabaseKey) return;
  try {
    const raw = sessionStorage.getItem(SUPABASE_SESSION_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { url?: string; key?: string };
    if (parsed.url && parsed.key) {
      directSupabaseUrl = parsed.url;
      directSupabaseKey = parsed.key;
    }
  } catch {
    // ignore
  }
}

function getDirectSupabaseClient(): SupabaseClient {
  loadSavedDirectSupabase();
  if (!directSupabaseUrl || !directSupabaseKey) {
    throw new Error('ยังไม่ได้เชื่อมต่อ Supabase');
  }
  if (!directClient) {
    directClient = createClient(directSupabaseUrl, directSupabaseKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return directClient;
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function randomHex(bytes = 24): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

function maskKey(key: string): string {
  const clean = key.trim();
  if (clean.length <= 10) return '••••••••';
  return `${clean.slice(0, 6)}...${clean.slice(-4)}`;
}

function computeNextRunIso(scheduleMinutes: number, fromDate = new Date()): string | null {
  if (!scheduleMinutes || scheduleMinutes <= 0) return null;
  return new Date(fromDate.getTime() + scheduleMinutes * 60_000).toISOString();
}

async function hashBrowserPassword(password: string, existingSalt?: string): Promise<string> {
  const salt = existingSalt || randomHex(16);
  const enc = new TextEncoder().encode(`${salt}:${password}`);
  const digest = await crypto.subtle.digest('SHA-256', enc);
  const hashHex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return `websha256$${salt}$${hashHex}`;
}

async function verifyBrowserPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'websha256') return false;
  const candidate = await hashBrowserPassword(password, parts[1]);
  return candidate === storedHash;
}

function buildHeaders(apiKey: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: apiKey,
    ...extra,
  };
  if (apiKey.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

function sanitizeSlug(raw: string): string {
  return raw.trim().replace(/^\/+/, '').replace(/[^a-zA-Z0-9_.\-/]/g, '');
}

async function performDirectFetchTrigger(params: {
  supabaseUrl: string;
  apiKey: string;
  triggerMode: TriggerMode;
  targetResource: string;
  projectId: string;
  projectName: string;
  source: TriggerSource;
}): Promise<{
  ok: boolean;
  httpStatus: number | null;
  latencyMs: number;
  summary: string;
  errorMessage: string | null;
}> {
  let normalizedUrl = '';
  try {
    const parsed = new URL(params.supabaseUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('URL ต้องขึ้นต้นด้วย https:// หรือ http://');
    }
    normalizedUrl = `${parsed.protocol}//${parsed.host}`;
  } catch (err) {
    return {
      ok: false,
      httpStatus: null,
      latencyMs: 0,
      summary: 'รูปแบบ Supabase URL ไม่ถูกต้อง',
      errorMessage: err instanceof Error ? err.message : 'Invalid URL',
    };
  }

  const slug = sanitizeSlug(params.targetResource);
  const startMs = performance.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);

  try {
    if (params.triggerMode === 'edge_function' || params.triggerMode === 'edge_and_db') {
      const fnName = slug || 'auto-trigger-notify';
      const endpoint = `${normalizedUrl}/functions/v1/${fnName}`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: buildHeaders(params.apiKey, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          source: params.source,
          project_id: params.projectId,
          project_name: params.projectName,
          triggered_at: new Date().toISOString(),
        }),
        signal: controller.signal,
      });
      const bodyText = await res.text();
      let dbSummary = '';
      if (params.triggerMode === 'edge_and_db' && res.ok) {
        const restRes = await fetch(`${normalizedUrl}/rest/v1/`, {
          headers: buildHeaders(params.apiKey),
          signal: controller.signal,
        });
        dbSummary = ` · DB REST HTTP ${restRes.status}`;
      }
      const latencyMs = Math.round(performance.now() - startMs);
      const cleanBody = bodyText.slice(0, 400) || `HTTP ${res.status}`;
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
        summary: `เรียก Edge Function "${fnName}" สำเร็จ (${latencyMs}ms)${dbSummary} · ${cleanBody}`,
        errorMessage: null,
      };
    }

    if (params.triggerMode === 'rpc_function') {
      const rpcName = slug || 'supapulse_ping';
      const res = await fetch(`${normalizedUrl}/rest/v1/rpc/${rpcName}`, {
        method: 'POST',
        headers: buildHeaders(params.apiKey, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ triggered_by: 'supapulse', source: params.source }),
        signal: controller.signal,
      });
      const latencyMs = Math.round(performance.now() - startMs);
      const bodyText = (await res.text()).slice(0, 400);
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

    const endpoint = slug
      ? `${normalizedUrl}/rest/v1/${slug}?select=*&limit=1`
      : `${normalizedUrl}/rest/v1/`;
    let res = await fetch(endpoint, {
      method: 'GET',
      headers: buildHeaders(params.apiKey, { Accept: 'application/json' }),
      signal: controller.signal,
    });
    let usedAuthHealth = false;
    if (!slug && res.status === 401) {
      const healthRes = await fetch(`${normalizedUrl}/auth/v1/health`, {
        method: 'GET',
        headers: buildHeaders(params.apiKey),
        signal: controller.signal,
      });
      if (healthRes.ok) {
        res = healthRes;
        usedAuthHealth = true;
      }
    }
    const latencyMs = Math.round(performance.now() - startMs);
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
    const latencyMs = Math.round(performance.now() - startMs);
    return {
      ok: false,
      httpStatus: null,
      latencyMs,
      summary: 'ไม่สามารถเชื่อมต่อปลายทาง Supabase ได้',
      errorMessage:
        err instanceof Error
          ? err.name === 'AbortError'
            ? 'หมดเวลาการเชื่อมต่อ (Timeout 15 วินาที)'
            : err.message
          : 'เกิดข้อผิดพลาดระหว่างเชื่อมต่อ',
    };
  } finally {
    clearTimeout(timeout);
  }
}

/* ---------------- Browser Local Workspace Store ---------------- */

function readLocalJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeLocalJson<T>(key: string, value: T): void {
  localStorage.setItem(key, JSON.stringify(value));
}

function stripProjectKey(p: StoredProjectInternal): SupabaseProject {
  const { api_key_raw: _ignored, ...pub } = p;
  return pub;
}

function buildAnalyticsFromData(
  daysCount: number,
  projects: SupabaseProject[],
  logs: TriggerLog[],
  notifications: NotificationItem[]
): AnalyticsResponse {
  const safeDays = Math.min(Math.max(daysCount || 14, 3), 30);
  const now = new Date();
  const dateList: string[] = [];
  for (let i = safeDays - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setUTCDate(now.getUTCDate() - i);
    dateList.push(d.toISOString().slice(0, 10));
  }

  const dayMap = new Map<
    string,
    {
      total: number;
      success: number;
      warning: number;
      error: number;
      latencySum: number;
      projects: Map<
        string,
        { projectId: string; projectName: string; colorTag: string; count: number; errors: number }
      >;
    }
  >();

  for (const date of dateList) {
    dayMap.set(date, { total: 0, success: 0, warning: 0, error: 0, latencySum: 0, projects: new Map() });
  }

  for (const row of logs) {
    const day = row.triggered_at.slice(0, 10);
    const bucket = dayMap.get(day);
    if (!bucket) continue;
    bucket.total += 1;
    bucket.latencySum += row.latency_ms;
    if (row.status === 'success') bucket.success += 1;
    else if (row.status === 'warning') bucket.warning += 1;
    else bucket.error += 1;

    const existing = bucket.projects.get(row.project_id) ?? {
      projectId: row.project_id,
      projectName: row.project_name,
      colorTag: row.color_tag,
      count: 0,
      errors: 0,
    };
    existing.count += 1;
    if (row.status === 'error') existing.errors += 1;
    bucket.projects.set(row.project_id, existing);
  }

  const days = dateList.map((date) => {
    const b = dayMap.get(date)!;
    return {
      date,
      total: b.total,
      success: b.success,
      warning: b.warning,
      error: b.error,
      avgLatencyMs: b.total > 0 ? Math.round(b.latencySum / b.total) : 0,
      byProject: Array.from(b.projects.values()),
    };
  });

  const totalTriggers = logs.length;
  const okCount = logs.filter((l) => l.status === 'success' || l.status === 'warning').length;
  const latSum = logs.reduce((acc, l) => acc + l.latency_ms, 0);

  return {
    days,
    summary: {
      totalTriggers,
      successRate: totalTriggers > 0 ? Math.round((okCount / totalTriggers) * 1000) / 10 : 100,
      avgLatencyMs: totalTriggers > 0 ? Math.round(latSum / totalTriggers) : 0,
      activeProjects: projects.filter((p) => p.is_active).length,
      totalProjects: projects.length,
      unreadNotifications: notifications.filter((n) => !n.is_read).length,
    },
  };
}

function recordLocalAuthLog(username: string, action: string, status: 'success' | 'error', detail: string) {
  const logs = readLocalJson<AuthUsageLog[]>(LOCAL_AUTH_LOGS_KEY, []);
  logs.unshift({
    id: makeUuid(),
    username,
    action,
    status,
    detail,
    ip_address: 'github-pages-browser',
    user_agent: navigator.userAgent.slice(0, 120),
    created_at: new Date().toISOString(),
  });
  writeLocalJson(LOCAL_AUTH_LOGS_KEY, logs.slice(0, 150));
}

async function executeLocalProjectTrigger(projectId: string, source: TriggerSource) {
  const projects = readLocalJson<StoredProjectInternal[]>(LOCAL_PROJECTS_KEY, []);
  const idx = projects.findIndex((p) => p.id === projectId);
  if (idx === -1) return null;

  const proj = projects[idx];
  const nowIso = new Date().toISOString();
  const apiKey = proj.api_key_raw || '';

  let status: LogStatus = 'error';
  let httpStatus: number | null = null;
  let latencyMs = 0;
  let responseSummary = '';
  let errorMessage: string | null = null;

  if (!apiKey) {
    responseSummary = 'ไม่พบ API Key สำหรับเชื่อมต่อ';
    errorMessage = 'กรุณาระบุ API Key ในหน้าแก้ไขฐานข้อมูล';
  } else {
    const callRes = await performDirectFetchTrigger({
      supabaseUrl: proj.supabase_url,
      apiKey,
      triggerMode: proj.trigger_mode,
      targetResource: proj.target_resource,
      projectId: proj.id,
      projectName: proj.project_name,
      source,
    });
    httpStatus = callRes.httpStatus;
    latencyMs = callRes.latencyMs;
    responseSummary = callRes.summary;
    errorMessage = callRes.errorMessage;
    status = callRes.ok ? (latencyMs > proj.latency_threshold_ms ? 'warning' : 'success') : 'error';
  }

  const nextRunAt = proj.is_active ? computeNextRunIso(proj.schedule_minutes) : null;
  const newLog: TriggerLog = {
    id: makeUuid(),
    project_id: proj.id,
    project_name: proj.project_name,
    color_tag: proj.color_tag,
    trigger_source: source,
    trigger_mode: proj.trigger_mode,
    status,
    http_status: httpStatus,
    latency_ms: latencyMs,
    response_summary: responseSummary,
    error_message: errorMessage,
    triggered_at: nowIso,
  };

  const logs = readLocalJson<TriggerLog[]>(LOCAL_LOGS_KEY, []);
  logs.unshift(newLog);
  writeLocalJson(LOCAL_LOGS_KEY, logs.slice(0, 300));

  const projLogs = logs.filter((l) => l.project_id === proj.id);
  const okRuns = projLogs.filter((l) => l.status === 'success' || l.status === 'warning').length;
  const latAvg =
    projLogs.length > 0
      ? Math.round(projLogs.reduce((a, l) => a + l.latency_ms, 0) / projLogs.length)
      : 0;

  const updatedProj: StoredProjectInternal = {
    ...proj,
    last_triggered_at: nowIso,
    last_status: status,
    last_latency_ms: latencyMs,
    next_run_at: nextRunAt,
    updated_at: nowIso,
    total_runs: projLogs.length,
    success_runs: okRuns,
    avg_latency_ms: latAvg,
  };
  projects[idx] = updatedProj;
  writeLocalJson(LOCAL_PROJECTS_KEY, projects);

  emitStaticEvent('trigger:log', newLog);
  const publicProj = stripProjectKey(updatedProj);
  emitStaticEvent('project:updated', publicProj);

  let createdNotification: NotificationItem | null = null;
  const shouldNotify =
    (status === 'success' && proj.notify_on_success) ||
    (status === 'warning' && (proj.notify_on_success || proj.notify_on_error)) ||
    (status === 'error' && proj.notify_on_error);

  if (shouldNotify) {
    createdNotification = {
      id: makeUuid(),
      project_id: proj.id,
      project_name: proj.project_name,
      severity: status === 'success' ? 'success' : status === 'warning' ? 'warning' : 'error',
      title:
        status === 'success'
          ? `กระตุ้น ${proj.project_name} สำเร็จ`
          : status === 'warning'
            ? `${proj.project_name} ตอบสนองช้ากว่าเกณฑ์ (${latencyMs}ms)`
            : `กระตุ้น ${proj.project_name} ไม่สำเร็จ`,
      message:
        status === 'error'
          ? `${errorMessage ?? responseSummary} · แจ้งเตือนไปยัง ${proj.project_email}`
          : `${responseSummary} · ผู้รับ: ${proj.project_email}`,
      channel: 'realtime',
      is_read: false,
      created_at: nowIso,
    };
    const notifs = readLocalJson<NotificationItem[]>(LOCAL_NOTIFS_KEY, []);
    notifs.unshift(createdNotification);
    writeLocalJson(LOCAL_NOTIFS_KEY, notifs.slice(0, 100));
    emitStaticEvent('notification:new', createdNotification);
  }

  return { log: newLog, project: publicProj, notification: createdNotification };
}

/* ---------------- Direct Supabase Mode ---------------- */

async function checkDirectSupabaseDiagnostics(): Promise<SupabaseSchemaDiagnostics> {
  loadSavedDirectSupabase();
  if (!directSupabaseUrl || !directSupabaseKey) {
    return {
      configured: false,
      envConfigured: false,
      supabaseUrl: null,
      ready: false,
      missingTables: [...REQUIRED_TABLES],
      permissionErrors: [],
      errorDetail: 'ยังไม่ได้เชื่อมต่อฐานข้อมูล Supabase (โหมด GitHub Pages)',
    };
  }

  const supabase = getDirectSupabaseClient();
  const missingTables: string[] = [];
  const permissionErrors: string[] = [];
  let errorDetail: string | null = null;

  try {
    const results = await Promise.all(
      REQUIRED_TABLES.map(async (table) => {
        const { error, status, statusText } = await supabase.from(table).select('*').limit(1);
        return { table, error, status, statusText };
      })
    );

    for (const { table, error, status, statusText } of results) {
      if (!error) continue;
      const msg = (error.message || '').toLowerCase();
      if (msg.includes('forbidden use of secret api key in browser')) {
        return {
          configured: true,
          envConfigured: false,
          supabaseUrl: directSupabaseUrl,
          ready: false,
          missingTables: [],
          permissionErrors: [table],
          errorDetail:
            'Supabase บล็อกการใช้คีย์ sb_secret_ บนเบราว์เซอร์โดยตรง กรุณาใช้ Legacy service_role JWT (eyJ...) หรือ Anon Key พร้อมเปิดสิทธิ์ตาราง หรือสลับเป็นโหมดเบราว์เซอร์ทันที',
        };
      }
      if (error.code === 'PGRST205' || msg.includes('schema cache') || status === 404) {
        missingTables.push(table);
      } else if (
        error.code === '42501' ||
        msg.includes('permission denied') ||
        status === 401 ||
        status === 403
      ) {
        permissionErrors.push(table);
      } else {
        errorDetail = `${table}: ${error.message || `HTTP ${status} ${statusText}`}`;
      }
    }

    return {
      configured: true,
      envConfigured: false,
      supabaseUrl: directSupabaseUrl,
      ready: missingTables.length === 0 && permissionErrors.length === 0 && !errorDetail,
      missingTables,
      permissionErrors,
      errorDetail,
    };
  } catch (err) {
    return {
      configured: true,
      envConfigured: false,
      supabaseUrl: directSupabaseUrl,
      ready: false,
      missingTables,
      permissionErrors,
      errorDetail: err instanceof Error ? err.message : 'ไม่สามารถตรวจสอบ Supabase ได้',
    };
  }
}

async function listDirectProjects(): Promise<SupabaseProject[]> {
  const supabase = getDirectSupabaseClient();
  const [{ data: projRows, error: projErr }, { data: logRows }] = await Promise.all([
    supabase.from('supapulse_projects').select('*').order('created_at', { ascending: false }),
    supabase.from('supapulse_trigger_logs').select('project_id, status, latency_ms'),
  ]);
  if (projErr) throw new Error(projErr.message);

  const statsMap = new Map<string, { total: number; ok: number; latencySum: number }>();
  for (const row of logRows ?? []) {
    const pid = String(row.project_id);
    const cur = statsMap.get(pid) ?? { total: 0, ok: 0, latencySum: 0 };
    cur.total += 1;
    if (row.status === 'success' || row.status === 'warning') cur.ok += 1;
    cur.latencySum += Number(row.latency_ms ?? 0);
    statsMap.set(pid, cur);
  }

  return (projRows ?? []).map((row) => {
    const stats = statsMap.get(String(row.id)) ?? { total: 0, ok: 0, latencySum: 0 };
    return {
      id: String(row.id),
      project_name: String(row.project_name),
      operation_desc: String(row.operation_desc),
      project_email: String(row.project_email),
      supabase_url: String(row.supabase_url),
      key_preview: String(row.key_preview),
      trigger_mode: row.trigger_mode as TriggerMode,
      target_resource: String(row.target_resource ?? ''),
      schedule_minutes: Number(row.schedule_minutes),
      is_active: Boolean(row.is_active),
      notify_on_success: Boolean(row.notify_on_success),
      notify_on_error: Boolean(row.notify_on_error),
      latency_threshold_ms: Number(row.latency_threshold_ms),
      color_tag: String(row.color_tag),
      webhook_secret: String(row.webhook_secret),
      last_triggered_at: row.last_triggered_at ? String(row.last_triggered_at) : null,
      last_status: row.last_status ? (String(row.last_status) as LogStatus) : null,
      last_latency_ms:
        row.last_latency_ms !== null && row.last_latency_ms !== undefined
          ? Number(row.last_latency_ms)
          : null,
      next_run_at: row.next_run_at ? String(row.next_run_at) : null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
      total_runs: stats.total,
      success_runs: stats.ok,
      avg_latency_ms: stats.total > 0 ? Math.round(stats.latencySum / stats.total) : 0,
    };
  });
}

async function executeDirectProjectTrigger(projectId: string, source: TriggerSource) {
  const supabase = getDirectSupabaseClient();
  const { data: record } = await supabase
    .from('supapulse_projects')
    .select('*')
    .eq('id', projectId)
    .maybeSingle();
  if (!record) return null;

  const rawStored = String(record.api_key_encrypted || '');
  // In browser direct mode we store plain key with 'plain:' prefix or fallback to directSupabaseKey if matching host
  const apiKey = rawStored.startsWith('plain:')
    ? rawStored.slice(6)
    : record.supabase_url === directSupabaseUrl
      ? directSupabaseKey
      : '';

  const nowIso = new Date().toISOString();
  let status: LogStatus = 'error';
  let httpStatus: number | null = null;
  let latencyMs = 0;
  let responseSummary = '';
  let errorMessage: string | null = null;

  if (!apiKey) {
    responseSummary = 'API Key นี้ถูกเข้ารหัสจากฝั่งเซิร์ฟเวอร์ (AES-256-GCM)';
    errorMessage = 'หากต้องการกระตุ้นจากเบราว์เซอร์โดยตรง กรุณากรอก API Key ใหม่ในโปรเจคนี้';
  } else {
    const callRes = await performDirectFetchTrigger({
      supabaseUrl: String(record.supabase_url),
      apiKey,
      triggerMode: record.trigger_mode as TriggerMode,
      targetResource: String(record.target_resource ?? ''),
      projectId: String(record.id),
      projectName: String(record.project_name),
      source,
    });
    httpStatus = callRes.httpStatus;
    latencyMs = callRes.latencyMs;
    responseSummary = callRes.summary;
    errorMessage = callRes.errorMessage;
    status = callRes.ok
      ? latencyMs > Number(record.latency_threshold_ms)
        ? 'warning'
        : 'success'
      : 'error';
  }

  const nextRunAt = record.is_active ? computeNextRunIso(Number(record.schedule_minutes)) : null;
  await supabase
    .from('supapulse_projects')
    .update({
      last_triggered_at: nowIso,
      last_status: status,
      last_latency_ms: latencyMs,
      next_run_at: nextRunAt,
      updated_at: nowIso,
    })
    .eq('id', projectId);

  const newLog: TriggerLog = {
    id: makeUuid(),
    project_id: String(record.id),
    project_name: String(record.project_name),
    color_tag: String(record.color_tag),
    trigger_source: source,
    trigger_mode: record.trigger_mode as TriggerMode,
    status,
    http_status: httpStatus,
    latency_ms: latencyMs,
    response_summary: responseSummary,
    error_message: errorMessage,
    triggered_at: nowIso,
  };
  await supabase.from('supapulse_trigger_logs').insert(newLog);
  emitStaticEvent('trigger:log', newLog);

  const projects = await listDirectProjects();
  const updatedProject = projects.find((p) => p.id === projectId)!;
  emitStaticEvent('project:updated', updatedProject);

  let createdNotification: NotificationItem | null = null;
  const shouldNotify =
    (status === 'success' && Boolean(record.notify_on_success)) ||
    (status === 'warning' && (Boolean(record.notify_on_success) || Boolean(record.notify_on_error))) ||
    (status === 'error' && Boolean(record.notify_on_error));

  if (shouldNotify) {
    createdNotification = {
      id: makeUuid(),
      project_id: String(record.id),
      project_name: String(record.project_name),
      severity: status === 'success' ? 'success' : status === 'warning' ? 'warning' : 'error',
      title:
        status === 'success'
          ? `กระตุ้น ${record.project_name} สำเร็จ`
          : status === 'warning'
            ? `${record.project_name} ตอบสนองช้ากว่าเกณฑ์ (${latencyMs}ms)`
            : `กระตุ้น ${record.project_name} ไม่สำเร็จ`,
      message:
        status === 'error'
          ? `${errorMessage ?? responseSummary} · แจ้งเตือนไปยัง ${record.project_email}`
          : `${responseSummary} · ผู้รับ: ${record.project_email}`,
      channel: 'realtime',
      is_read: false,
      created_at: nowIso,
    };
    await supabase.from('supapulse_notifications').insert(createdNotification);
    emitStaticEvent('notification:new', createdNotification);
  }

  return { log: newLog, project: updatedProject, notification: createdNotification };
}

function buildMetricsFromDirect(project: SupabaseProject, apiKey?: string): Promise<ProjectUsageMetrics> {
  const refMatch = (() => {
    try {
      const u = new URL(project.supabase_url);
      const m = u.hostname.match(/^([a-z0-9]{10,32})\.supabase\.(co|in|net)$/i);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  })();

  const base: ProjectUsageMetrics = {
    project_id: project.id,
    project_ref: refMatch,
    fetched_at: new Date().toISOString(),
    key_privilege: apiKey?.startsWith('eyJ') ? 'secret' : 'publishable',
    rpc_installed: false,
    database_size_mb: null,
    database_limit_mb: 500,
    monthly_active_users: null,
    mau_limit: 50000,
    file_storage_gb: null,
    file_storage_mb: null,
    file_storage_limit_gb: 1,
    egress_gb: null,
    egress_limit_gb: 5,
    log_ingestion_gb: null,
    log_ingestion_limit_gb: 1,
    log_query_gb: null,
    log_query_limit_gb: 100,
    platform_billing_note:
      'Supabase เปิดให้อ่าน Database size, Monthly active users และ File storage ผ่านโปรเจคได้โดยตรง ส่วน Egress, Log Ingestion และ Log Query เป็นตัววัดระดับ Organization Billing บนหน้า Supabase Dashboard',
    error: null,
  };

  if (!apiKey) return Promise.resolve(base);

  const client = createClient(project.supabase_url, apiKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  return Promise.resolve(client.rpc('supapulse_get_project_metrics')).then(
    ({ data, error }) => {
      if (!error && data && typeof data === 'object') {
        const payload = data as {
          db_size_bytes?: number | string;
          monthly_active_users?: number | string;
          storage_bytes?: number | string;
        };
        const dbBytes = Number(payload.db_size_bytes ?? 0);
        const storageBytes = Number(payload.storage_bytes ?? 0);
        const mauCount = Number(payload.monthly_active_users ?? 0);
        base.rpc_installed = true;
        base.database_size_mb = Math.round((dbBytes / (1024 * 1024)) * 10) / 10;
        base.monthly_active_users = Number.isFinite(mauCount) ? mauCount : 0;
        base.file_storage_mb = Math.round((storageBytes / (1024 * 1024)) * 100) / 100;
        base.file_storage_gb = Math.round((storageBytes / (1024 * 1024 * 1024)) * 100) / 100;
      }
      return base;
    },
    () => base
  );
}

/* ---------------- Auto Scheduler for Static Mode ---------------- */

export function startStaticAutoScheduler(): void {
  if (staticSchedulerTimer || !isStaticHostMode()) return;
  staticSchedulerTimer = setInterval(async () => {
    if (staticSchedulerBusy) return;
    staticSchedulerBusy = true;
    try {
      const nowMs = Date.now();
      if (detectedMode === 'browser_local') {
        const projects = readLocalJson<StoredProjectInternal[]>(LOCAL_PROJECTS_KEY, []);
        for (const proj of projects) {
          if (proj.is_active && proj.schedule_minutes > 0) {
            const dueMs = proj.next_run_at ? Date.parse(proj.next_run_at) : 0;
            if (!proj.next_run_at || dueMs <= nowMs) {
              await executeLocalProjectTrigger(proj.id, 'auto_schedule');
            }
          }
        }
      } else if (detectedMode === 'direct_supabase' && directSupabaseUrl && directSupabaseKey) {
        const supabase = getDirectSupabaseClient();
        const { data } = await supabase
          .from('supapulse_projects')
          .select('id')
          .eq('is_active', true)
          .gt('schedule_minutes', 0)
          .or(`next_run_at.is.null,next_run_at.lte.${new Date().toISOString()}`);
        for (const row of data ?? []) {
          await executeDirectProjectTrigger(String(row.id), 'auto_schedule');
        }
      }
    } catch {
      // non-fatal
    } finally {
      staticSchedulerBusy = false;
    }
  }, 30_000);
}

export function stopStaticAutoScheduler(): void {
  if (staticSchedulerTimer) {
    clearInterval(staticSchedulerTimer);
    staticSchedulerTimer = null;
  }
}

/* ---------------- Unified Fetch Adapter ---------------- */

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function detectModeIfNeeded(): Promise<ClientBackendMode> {
  if (detectedMode) return detectedMode;

  const remoteBase = getRemoteServerUrl();
  if (remoteBase) {
    detectedMode = 'remote_server';
    return detectedMode;
  }

  try {
    const probe = await fetch('/api/system/status', { method: 'GET' });
    const ct = probe.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      detectedMode = 'server';
      return detectedMode;
    }
  } catch {
    // static host without /api backend
  }

  loadSavedDirectSupabase();
  if (directSupabaseUrl && directSupabaseKey) {
    detectedMode = 'direct_supabase';
    return detectedMode;
  }

  if (localStorage.getItem(BROWSER_MODE_FLAG_KEY) === '1') {
    detectedMode = 'browser_local';
    return detectedMode;
  }

  // On static hosting (e.g. GitHub Pages) default to browser_local so LoginView works immediately on first load
  detectedMode = 'browser_local';
  return detectedMode;
}

export async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const mode = await detectModeIfNeeded();

  if (mode === 'server') {
    return fetch(path, init);
  }

  if (mode === 'remote_server') {
    const base = getRemoteServerUrl();
    return fetch(`${base}${path}`, init);
  }

  // Static GitHub Pages Mode ('direct_supabase' or 'browser_local')
  const method = (init?.method || 'GET').toUpperCase();
  const parsedUrl = new URL(path, 'https://supapulse.local');
  const pathname = parsedUrl.pathname;
  const body =
    typeof init?.body === 'string' && init.body.length > 0
      ? (JSON.parse(init.body) as Record<string, unknown>)
      : {};

  try {
    // 1. System Status & Connect
    if (pathname === '/api/system/status' && method === 'GET') {
      if (mode === 'browser_local') {
        return jsonResponse({
          configured: true,
          envConfigured: false,
          supabaseUrl: 'browser-workspace://github-pages',
          ready: true,
          missingTables: [],
          permissionErrors: [],
          errorDetail: null,
        });
      }
      const diag = await checkDirectSupabaseDiagnostics();
      return jsonResponse(diag);
    }

    if (pathname === '/api/system/connect-supabase' && method === 'POST') {
      const supabaseUrl = String(body.supabase_url || '').trim().replace(/\/+$/, '');
      const secretKey = String(body.secret_key || '').trim();
      if (!supabaseUrl || !secretKey) {
        return jsonResponse({ error: 'กรุณาระบุ SUPABASE_URL และ API Key ให้ครบถ้วน' }, 400);
      }
      directSupabaseUrl = supabaseUrl;
      directSupabaseKey = secretKey;
      directClient = null;
      sessionStorage.setItem(SUPABASE_SESSION_KEY, JSON.stringify({ url: supabaseUrl, key: secretKey }));
      localStorage.removeItem(BROWSER_MODE_FLAG_KEY);
      detectedMode = 'direct_supabase';

      const diag = await checkDirectSupabaseDiagnostics();
      return jsonResponse(diag);
    }

    // 2. Auth Status / Bootstrap / Login
    if (pathname === '/api/auth/status' && method === 'GET') {
      if (mode === 'browser_local') {
        const localUsers = readLocalJson<StoredLocalUser[]>(LOCAL_USERS_KEY, []);
        return jsonResponse({
          authenticated: false,
          user: null,
          needsBootstrap: localUsers.length === 0,
          defaultAdminUsername: localUsers[0]?.username || 'admin',
          supabaseReady: true,
        });
      }

      const supabase = getDirectSupabaseClient();
      const { count, error } = await supabase.from('app_users').select('id', { count: 'exact', head: true });
      if (error) {
        return jsonResponse({ error: error.message, supabaseReady: false }, 503);
      }
      return jsonResponse({
        authenticated: false,
        user: null,
        needsBootstrap: Number(count ?? 0) === 0,
        defaultAdminUsername: 'admin',
        supabaseReady: true,
      });
    }

    if (pathname === '/api/auth/bootstrap' && method === 'POST') {
      const username = String(body.username || 'admin').trim();
      const password = String(body.password || '');
      if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(username)) {
        return jsonResponse({ error: 'ชื่อผู้ใช้ต้องมีความยาว 3-40 ตัวอักษร (a-z, 0-9, _, ., -)' }, 400);
      }
      if (password.length < 8) {
        return jsonResponse({ error: 'รหัสผ่านต้องมีความยาวอย่างน้อย 8 ตัวอักษร' }, 400);
      }
      const userId = makeUuid();
      const nowIso = new Date().toISOString();
      const passwordHash = await hashBrowserPassword(password);

      if (mode === 'browser_local') {
        const existing = readLocalJson<StoredLocalUser[]>(LOCAL_USERS_KEY, []);
        if (existing.length > 0) {
          return jsonResponse({ error: 'มีบัญชีผู้ดูแลระบบอยู่แล้ว กรุณาเข้าสู่ระบบปกติ' }, 409);
        }
        const newUser: StoredLocalUser = {
          id: userId,
          username,
          password_hash: passwordHash,
          role: 'admin',
          last_login_at: nowIso,
          created_at: nowIso,
        };
        writeLocalJson(LOCAL_USERS_KEY, [newUser]);
        enableBrowserLocalWorkspace();
        recordLocalAuthLog(username, 'bootstrap_admin', 'success', 'ตั้งค่าผู้ดูแลระบบเริ่มต้นบน GitHub Pages สำเร็จ');
        const user: AuthUser = { id: userId, username, role: 'admin' };
        return jsonResponse({ token: `gh-local:${userId}`, user }, 201);
      }

      const supabase = getDirectSupabaseClient();
      const { error } = await supabase.from('app_users').insert({
        id: userId,
        username,
        password_hash: passwordHash,
        role: 'admin',
        last_login_at: nowIso,
        created_at: nowIso,
      });
      if (error) return jsonResponse({ error: error.message }, 500);
      await supabase.from('app_auth_logs').insert({
        id: makeUuid(),
        username,
        action: 'bootstrap_admin',
        status: 'success',
        detail: 'ตั้งค่าผู้ดูแลระบบเริ่มต้นผ่าน GitHub Pages',
        ip_address: 'github-pages',
        user_agent: navigator.userAgent.slice(0, 120),
        created_at: nowIso,
      });
      const user: AuthUser = { id: userId, username, role: 'admin' };
      return jsonResponse({ token: `gh-direct:${userId}`, user }, 201);
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      const username = String(body.username || '').trim();
      const password = String(body.password || '');
      const nowIso = new Date().toISOString();

      if (mode === 'browser_local') {
        const localUsers = readLocalJson<StoredLocalUser[]>(LOCAL_USERS_KEY, []);
        const idx = localUsers.findIndex((u) => u.username.toLowerCase() === username.toLowerCase());
        const found = idx >= 0 ? localUsers[idx] : null;
        if (!found || !(await verifyBrowserPassword(password, found.password_hash))) {
          recordLocalAuthLog(username, 'login_failed', 'error', 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
          return jsonResponse({ error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' }, 401);
        }
        localUsers[idx] = { ...found, last_login_at: nowIso };
        writeLocalJson(LOCAL_USERS_KEY, localUsers);
        enableBrowserLocalWorkspace();
        recordLocalAuthLog(found.username, 'login_success', 'success', 'เข้าสู่ระบบสำเร็จ');
        const user: AuthUser = { id: found.id, username: found.username, role: found.role };
        return jsonResponse({ token: `gh-local:${found.id}`, user });
      }

      const supabase = getDirectSupabaseClient();
      const { data: dbUser } = await supabase
        .from('app_users')
        .select('*')
        .ilike('username', username)
        .maybeSingle();

      if (!dbUser || !(await verifyBrowserPassword(password, String(dbUser.password_hash)))) {
        await supabase.from('app_auth_logs').insert({
          id: makeUuid(),
          username,
          action: 'login_failed',
          status: 'error',
          detail: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง (หรือบัญชีถูกสร้างจาก Node.js scrypt)',
          ip_address: 'github-pages',
          user_agent: navigator.userAgent.slice(0, 120),
          created_at: nowIso,
        });
        return jsonResponse({ error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' }, 401);
      }

      await supabase.from('app_users').update({ last_login_at: nowIso }).eq('id', dbUser.id);
      await supabase.from('app_auth_logs').insert({
        id: makeUuid(),
        username: String(dbUser.username),
        action: 'login_success',
        status: 'success',
        detail: 'เข้าสู่ระบบสำเร็จผ่าน GitHub Pages',
        ip_address: 'github-pages',
        user_agent: navigator.userAgent.slice(0, 120),
        created_at: nowIso,
      });

      const user: AuthUser = {
        id: String(dbUser.id),
        username: String(dbUser.username),
        role: dbUser.role === 'operator' ? 'operator' : 'admin',
      };
      return jsonResponse({ token: `gh-direct:${user.id}`, user });
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      return jsonResponse({ ok: true });
    }

    if (pathname === '/api/auth/users' && method === 'GET') {
      if (mode === 'browser_local') {
        const localUsers = readLocalJson<StoredLocalUser[]>(LOCAL_USERS_KEY, []);
        const users: AppUserItem[] = localUsers.map((u) => ({
          id: u.id,
          username: u.username,
          role: u.role,
          supabase_synced: false,
          last_login_at: u.last_login_at,
          created_at: u.created_at,
        }));
        return jsonResponse({
          users,
          supabaseStatus: {
            configured: true,
            supabaseUrl: 'browser-workspace://github-pages',
            ready: true,
            missingTables: [],
            permissionErrors: [],
            errorDetail: null,
          },
        });
      }
      const supabase = getDirectSupabaseClient();
      const { data } = await supabase
        .from('app_users')
        .select('id, username, role, last_login_at, created_at')
        .order('created_at', { ascending: true });
      const users = (data ?? []).map((r) => ({
        id: String(r.id),
        username: String(r.username),
        role: r.role === 'operator' ? 'operator' : 'admin',
        supabase_synced: true,
        last_login_at: r.last_login_at ? String(r.last_login_at) : null,
        created_at: String(r.created_at),
      }));
      return jsonResponse({ users, supabaseStatus: await checkDirectSupabaseDiagnostics() });
    }

    if (pathname === '/api/auth/users' && method === 'POST') {
      const username = String(body.username || '').trim();
      const password = String(body.password || '');
      const role = body.role === 'operator' ? 'operator' : 'admin';
      if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(username)) {
        return jsonResponse({ error: 'ชื่อผู้ใช้ต้องมีความยาว 3-40 ตัวอักษร' }, 400);
      }
      if (password.length < 8) {
        return jsonResponse({ error: 'รหัสผ่านต้องมีความยาวอย่างน้อย 8 ตัวอักษร' }, 400);
      }
      const nowIso = new Date().toISOString();
      const id = makeUuid();
      const passwordHash = await hashBrowserPassword(password);

      if (mode === 'browser_local') {
        const localUsers = readLocalJson<StoredLocalUser[]>(LOCAL_USERS_KEY, []);
        if (localUsers.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
          return jsonResponse({ error: 'มีชื่อผู้ใช้นี้ในระบบแล้ว' }, 409);
        }
        const created: StoredLocalUser = {
          id,
          username,
          password_hash: passwordHash,
          role,
          last_login_at: null,
          created_at: nowIso,
        };
        localUsers.push(created);
        writeLocalJson(LOCAL_USERS_KEY, localUsers);
        recordLocalAuthLog(username, 'user_created', 'success', `สร้างบัญชีผู้ใช้ ${username} (${role})`);
        return jsonResponse(
          { user: { id, username, role, supabase_synced: false, last_login_at: null, created_at: nowIso } },
          201
        );
      }

      const supabase = getDirectSupabaseClient();
      const { error } = await supabase.from('app_users').insert({
        id,
        username,
        password_hash: passwordHash,
        role,
        created_at: nowIso,
      });
      if (error) return jsonResponse({ error: error.message }, 400);
      return jsonResponse({ user: { id, username, role, supabase_synced: true, last_login_at: null, created_at: nowIso } }, 201);
    }

    if (pathname.startsWith('/api/auth/users/') && pathname.endsWith('/password') && method === 'PATCH') {
      const userId = pathname.split('/')[4];
      const password = String(body.password || '');
      if (password.length < 8) {
        return jsonResponse({ error: 'รหัสผ่านใหม่ต้องมีความยาวอย่างน้อย 8 ตัวอักษร' }, 400);
      }
      const passwordHash = await hashBrowserPassword(password);
      if (mode === 'browser_local') {
        const localUsers = readLocalJson<StoredLocalUser[]>(LOCAL_USERS_KEY, []);
        const idx = localUsers.findIndex((u) => u.id === userId);
        if (idx === -1) return jsonResponse({ error: 'ไม่พบบัญชีผู้ใช้' }, 404);
        localUsers[idx] = { ...localUsers[idx], password_hash: passwordHash };
        writeLocalJson(LOCAL_USERS_KEY, localUsers);
        recordLocalAuthLog(localUsers[idx].username, 'password_updated', 'success', 'เปลี่ยนรหัสผ่านสำเร็จ');
        return jsonResponse({ ok: true });
      }
      const supabase = getDirectSupabaseClient();
      await supabase.from('app_users').update({ password_hash: passwordHash }).eq('id', userId);
      return jsonResponse({ ok: true });
    }

    if (pathname === '/api/auth/logs' && method === 'GET') {
      if (mode === 'browser_local') {
        const logs = readLocalJson<AuthUsageLog[]>(LOCAL_AUTH_LOGS_KEY, []);
        return jsonResponse({
          logs,
          supabaseStatus: {
            configured: true,
            supabaseUrl: 'browser-workspace://github-pages',
            ready: true,
            missingTables: [],
            permissionErrors: [],
            errorDetail: null,
          },
        });
      }
      const supabase = getDirectSupabaseClient();
      const { data } = await supabase
        .from('app_auth_logs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(120);
      return jsonResponse({ logs: data ?? [], supabaseStatus: await checkDirectSupabaseDiagnostics() });
    }

    if (pathname === '/api/auth/verify-supabase' && method === 'POST') {
      if (mode === 'browser_local') {
        return jsonResponse({
          ok: true,
          supabaseStatus: {
            configured: true,
            supabaseUrl: 'browser-workspace://github-pages',
            ready: true,
            missingTables: [],
            permissionErrors: [],
            errorDetail: null,
          },
        });
      }
      const supabaseStatus = await checkDirectSupabaseDiagnostics();
      return jsonResponse({ ok: supabaseStatus.ready, supabaseStatus });
    }

    // 3. Test Connection
    if (pathname === '/api/projects/test-connection' && method === 'POST') {
      const result = await performDirectFetchTrigger({
        supabaseUrl: String(body.supabase_url || ''),
        apiKey: String(body.api_key || ''),
        triggerMode: (body.trigger_mode as TriggerMode) || 'rest_heartbeat',
        targetResource: String(body.target_resource || ''),
        projectId: 'connection-test',
        projectName: 'Connection Test',
        source: 'manual',
      });
      return jsonResponse(result);
    }

    // 4. Projects CRUD & Triggers
    if (pathname === '/api/projects' && method === 'GET') {
      if (mode === 'browser_local') {
        const list = readLocalJson<StoredProjectInternal[]>(LOCAL_PROJECTS_KEY, []).map(stripProjectKey);
        return jsonResponse({ projects: list });
      }
      return jsonResponse({ projects: await listDirectProjects() });
    }

    if (pathname === '/api/projects' && method === 'POST') {
      const nowIso = new Date().toISOString();
      const id = makeUuid();
      const apiKey = String(body.api_key || '').trim();
      const scheduleMinutes = Math.max(0, Math.min(Number(body.schedule_minutes ?? 360) || 0, 10080));
      const isActive = body.is_active !== false;
      const triggerMode = (body.trigger_mode as TriggerMode) || 'rest_heartbeat';

      if (mode === 'browser_local') {
        const record: StoredProjectInternal = {
          id,
          project_name: String(body.project_name || '').trim(),
          operation_desc: String(body.operation_desc || '').trim(),
          project_email: String(body.project_email || '').trim(),
          supabase_url: String(body.supabase_url || '').trim().replace(/\/+$/, ''),
          api_key_raw: apiKey,
          key_preview: maskKey(apiKey),
          trigger_mode: triggerMode,
          target_resource: String(body.target_resource || '').trim(),
          schedule_minutes: scheduleMinutes,
          is_active: isActive,
          notify_on_success: body.notify_on_success !== false,
          notify_on_error: body.notify_on_error !== false,
          latency_threshold_ms: Math.max(200, Math.min(Number(body.latency_threshold_ms ?? 2500) || 2500, 30000)),
          color_tag: String(body.color_tag || '#10B981'),
          webhook_secret: randomHex(24),
          last_triggered_at: null,
          last_status: null,
          last_latency_ms: null,
          next_run_at: isActive ? computeNextRunIso(scheduleMinutes) : null,
          created_at: nowIso,
          updated_at: nowIso,
          total_runs: 0,
          success_runs: 0,
          avg_latency_ms: 0,
        };
        const list = readLocalJson<StoredProjectInternal[]>(LOCAL_PROJECTS_KEY, []);
        list.unshift(record);
        writeLocalJson(LOCAL_PROJECTS_KEY, list);
        recordLocalAuthLog('github-pages', 'project_created', 'success', `เพิ่มฐานข้อมูล ${record.project_name}`);
        let initialRun = null;
        if (body.trigger_immediately === true) {
          initialRun = await executeLocalProjectTrigger(id, 'manual');
        }
        return jsonResponse({ project: initialRun?.project ?? stripProjectKey(record), initialRun }, 201);
      }

      const supabase = getDirectSupabaseClient();
      const { error } = await supabase.from('supapulse_projects').insert({
        id,
        project_name: String(body.project_name || '').trim(),
        operation_desc: String(body.operation_desc || '').trim(),
        project_email: String(body.project_email || '').trim(),
        supabase_url: String(body.supabase_url || '').trim().replace(/\/+$/, ''),
        api_key_encrypted: `plain:${apiKey}`,
        key_preview: maskKey(apiKey),
        trigger_mode: triggerMode,
        target_resource: String(body.target_resource || '').trim(),
        schedule_minutes: scheduleMinutes,
        is_active: isActive,
        notify_on_success: body.notify_on_success !== false,
        notify_on_error: body.notify_on_error !== false,
        latency_threshold_ms: Math.max(200, Math.min(Number(body.latency_threshold_ms ?? 2500) || 2500, 30000)),
        color_tag: String(body.color_tag || '#10B981'),
        webhook_secret: randomHex(24),
        next_run_at: isActive ? computeNextRunIso(scheduleMinutes) : null,
        created_at: nowIso,
        updated_at: nowIso,
      });
      if (error) return jsonResponse({ error: error.message }, 500);
      let initialRun = null;
      if (body.trigger_immediately === true) {
        initialRun = await executeDirectProjectTrigger(id, 'manual');
      }
      const projects = await listDirectProjects();
      const created = projects.find((p) => p.id === id);
      return jsonResponse({ project: initialRun?.project ?? created, initialRun }, 201);
    }

    if (pathname === '/api/projects/trigger-all' && method === 'POST') {
      if (mode === 'browser_local') {
        const list = readLocalJson<StoredProjectInternal[]>(LOCAL_PROJECTS_KEY, []).filter((p) => p.is_active);
        const results = [];
        for (const p of list) {
          const r = await executeLocalProjectTrigger(p.id, 'manual');
          if (r) results.push(r);
        }
        return jsonResponse({ triggeredCount: results.length, results });
      }
      const active = (await listDirectProjects()).filter((p) => p.is_active);
      const results = [];
      for (const p of active) {
        const r = await executeDirectProjectTrigger(p.id, 'manual');
        if (r) results.push(r);
      }
      return jsonResponse({ triggeredCount: results.length, results });
    }

    if (pathname === '/api/projects/metrics/all' && method === 'GET') {
      if (mode === 'browser_local') {
        const list = readLocalJson<StoredProjectInternal[]>(LOCAL_PROJECTS_KEY, []);
        const metrics = await Promise.all(list.map((p) => buildMetricsFromDirect(p, p.api_key_raw)));
        return jsonResponse({ metrics });
      }
      const list = await listDirectProjects();
      const metrics = await Promise.all(list.map((p) => buildMetricsFromDirect(p, directSupabaseKey)));
      return jsonResponse({ metrics });
    }

    if (pathname.startsWith('/api/projects/') && pathname.endsWith('/metrics') && method === 'GET') {
      const id = pathname.split('/')[3];
      if (mode === 'browser_local') {
        const list = readLocalJson<StoredProjectInternal[]>(LOCAL_PROJECTS_KEY, []);
        const found = list.find((p) => p.id === id);
        if (!found) return jsonResponse({ error: 'ไม่พบฐานข้อมูล' }, 404);
        return jsonResponse({ metrics: await buildMetricsFromDirect(found, found.api_key_raw) });
      }
      const list = await listDirectProjects();
      const found = list.find((p) => p.id === id);
      if (!found) return jsonResponse({ error: 'ไม่พบฐานข้อมูล' }, 404);
      return jsonResponse({ metrics: await buildMetricsFromDirect(found, directSupabaseKey) });
    }

    if (pathname.startsWith('/api/projects/') && pathname.endsWith('/trigger') && method === 'POST') {
      const id = pathname.split('/')[3];
      const source = body.source === 'github_action' ? 'github_action' : 'manual';
      const result =
        mode === 'browser_local'
          ? await executeLocalProjectTrigger(id, source)
          : await executeDirectProjectTrigger(id, source);
      if (!result) return jsonResponse({ error: 'ไม่พบฐานข้อมูล' }, 404);
      return jsonResponse(result);
    }

    if (pathname.startsWith('/api/projects/') && method === 'PATCH') {
      const id = pathname.split('/')[3];
      if (mode === 'browser_local') {
        const list = readLocalJson<StoredProjectInternal[]>(LOCAL_PROJECTS_KEY, []);
        const idx = list.findIndex((p) => p.id === id);
        if (idx === -1) return jsonResponse({ error: 'ไม่พบฐานข้อมูล' }, 404);
        const cur = list[idx];
        const nextActive = body.is_active !== undefined ? Boolean(body.is_active) : cur.is_active;
        const nextSchedule =
          body.schedule_minutes !== undefined ? Number(body.schedule_minutes) : cur.schedule_minutes;
        const newKey = typeof body.api_key === 'string' && body.api_key.trim() ? body.api_key.trim() : undefined;
        const updated: StoredProjectInternal = {
          ...cur,
          project_name: body.project_name !== undefined ? String(body.project_name).trim() : cur.project_name,
          operation_desc: body.operation_desc !== undefined ? String(body.operation_desc).trim() : cur.operation_desc,
          project_email: body.project_email !== undefined ? String(body.project_email).trim() : cur.project_email,
          supabase_url:
            body.supabase_url !== undefined ? String(body.supabase_url).trim().replace(/\/+$/, '') : cur.supabase_url,
          api_key_raw: newKey ?? cur.api_key_raw,
          key_preview: newKey ? maskKey(newKey) : cur.key_preview,
          trigger_mode: (body.trigger_mode as TriggerMode) || cur.trigger_mode,
          target_resource: body.target_resource !== undefined ? String(body.target_resource).trim() : cur.target_resource,
          schedule_minutes: nextSchedule,
          is_active: nextActive,
          notify_on_success:
            body.notify_on_success !== undefined ? Boolean(body.notify_on_success) : cur.notify_on_success,
          notify_on_error:
            body.notify_on_error !== undefined ? Boolean(body.notify_on_error) : cur.notify_on_error,
          latency_threshold_ms:
            body.latency_threshold_ms !== undefined ? Number(body.latency_threshold_ms) : cur.latency_threshold_ms,
          color_tag: body.color_tag ? String(body.color_tag) : cur.color_tag,
          webhook_secret: body.regenerate_webhook_secret ? randomHex(24) : cur.webhook_secret,
          next_run_at: nextActive ? computeNextRunIso(nextSchedule) : null,
          updated_at: new Date().toISOString(),
        };
        list[idx] = updated;
        writeLocalJson(LOCAL_PROJECTS_KEY, list);
        return jsonResponse({ project: stripProjectKey(updated) });
      }

      const supabase = getDirectSupabaseClient();
      const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (body.project_name !== undefined) updates.project_name = String(body.project_name).trim();
      if (body.operation_desc !== undefined) updates.operation_desc = String(body.operation_desc).trim();
      if (body.project_email !== undefined) updates.project_email = String(body.project_email).trim();
      if (body.supabase_url !== undefined) updates.supabase_url = String(body.supabase_url).trim().replace(/\/+$/, '');
      if (typeof body.api_key === 'string' && body.api_key.trim()) {
        updates.api_key_encrypted = `plain:${body.api_key.trim()}`;
        updates.key_preview = maskKey(body.api_key.trim());
      }
      if (body.trigger_mode !== undefined) updates.trigger_mode = body.trigger_mode;
      if (body.target_resource !== undefined) updates.target_resource = String(body.target_resource).trim();
      if (body.schedule_minutes !== undefined) updates.schedule_minutes = Number(body.schedule_minutes);
      if (body.is_active !== undefined) updates.is_active = Boolean(body.is_active);
      if (body.notify_on_success !== undefined) updates.notify_on_success = Boolean(body.notify_on_success);
      if (body.notify_on_error !== undefined) updates.notify_on_error = Boolean(body.notify_on_error);
      if (body.latency_threshold_ms !== undefined) updates.latency_threshold_ms = Number(body.latency_threshold_ms);
      if (body.color_tag !== undefined) updates.color_tag = String(body.color_tag);
      if (body.regenerate_webhook_secret) updates.webhook_secret = randomHex(24);
      await supabase.from('supapulse_projects').update(updates).eq('id', id);
      const list = await listDirectProjects();
      return jsonResponse({ project: list.find((p) => p.id === id) ?? null });
    }

    if (pathname.startsWith('/api/projects/') && method === 'DELETE') {
      const id = pathname.split('/')[3];
      if (mode === 'browser_local') {
        const list = readLocalJson<StoredProjectInternal[]>(LOCAL_PROJECTS_KEY, []).filter((p) => p.id !== id);
        writeLocalJson(LOCAL_PROJECTS_KEY, list);
        const logs = readLocalJson<TriggerLog[]>(LOCAL_LOGS_KEY, []).filter((l) => l.project_id !== id);
        writeLocalJson(LOCAL_LOGS_KEY, logs);
        return jsonResponse({ ok: true });
      }
      const supabase = getDirectSupabaseClient();
      await supabase.from('supapulse_projects').delete().eq('id', id);
      return jsonResponse({ ok: true });
    }

    // 5. Logs & Analytics
    if (pathname === '/api/logs' && method === 'GET') {
      if (mode === 'browser_local') {
        const logs = readLocalJson<TriggerLog[]>(LOCAL_LOGS_KEY, []);
        return jsonResponse({ logs });
      }
      const supabase = getDirectSupabaseClient();
      const { data } = await supabase
        .from('supapulse_trigger_logs')
        .select('*')
        .order('triggered_at', { ascending: false })
        .limit(200);
      return jsonResponse({ logs: data ?? [] });
    }

    if (pathname === '/api/analytics' && method === 'GET') {
      const days = Number(parsedUrl.searchParams.get('days') || '14');
      if (mode === 'browser_local') {
        const projects = readLocalJson<StoredProjectInternal[]>(LOCAL_PROJECTS_KEY, []).map(stripProjectKey);
        const logs = readLocalJson<TriggerLog[]>(LOCAL_LOGS_KEY, []);
        const notifs = readLocalJson<NotificationItem[]>(LOCAL_NOTIFS_KEY, []);
        return jsonResponse(buildAnalyticsFromData(days, projects, logs, notifs));
      }
      const supabase = getDirectSupabaseClient();
      const [projects, { data: logsData }, { data: notifData }] = await Promise.all([
        listDirectProjects(),
        supabase.from('supapulse_trigger_logs').select('*').order('triggered_at', { ascending: false }).limit(500),
        supabase.from('supapulse_notifications').select('*').order('created_at', { ascending: false }).limit(100),
      ]);
      return jsonResponse(
        buildAnalyticsFromData(
          days,
          projects,
          (logsData ?? []) as TriggerLog[],
          (notifData ?? []) as NotificationItem[]
        )
      );
    }

    // 6. Notifications & Settings
    if (pathname === '/api/notifications' && method === 'GET') {
      if (mode === 'browser_local') {
        return jsonResponse({
          notifications: readLocalJson<NotificationItem[]>(LOCAL_NOTIFS_KEY, []),
          settings: readLocalJson<NotificationSettings>(LOCAL_SETTINGS_KEY, DEFAULT_SETTINGS),
        });
      }
      const supabase = getDirectSupabaseClient();
      const [{ data: notifs }, { data: settingsRow }] = await Promise.all([
        supabase.from('supapulse_notifications').select('*').order('created_at', { ascending: false }).limit(80),
        supabase.from('supapulse_settings').select('*').eq('id', 1).maybeSingle(),
      ]);
      return jsonResponse({
        notifications: notifs ?? [],
        settings: settingsRow ?? DEFAULT_SETTINGS,
      });
    }

    if (pathname.startsWith('/api/notifications/') && pathname.endsWith('/read') && method === 'POST') {
      const id = pathname.split('/')[3];
      if (mode === 'browser_local') {
        const list = readLocalJson<NotificationItem[]>(LOCAL_NOTIFS_KEY, []).map((n) =>
          n.id === id ? { ...n, is_read: true } : n
        );
        writeLocalJson(LOCAL_NOTIFS_KEY, list);
        return jsonResponse({ ok: true });
      }
      const supabase = getDirectSupabaseClient();
      await supabase.from('supapulse_notifications').update({ is_read: true }).eq('id', id);
      return jsonResponse({ ok: true });
    }

    if (pathname === '/api/notifications/read-all' && method === 'POST') {
      if (mode === 'browser_local') {
        const list = readLocalJson<NotificationItem[]>(LOCAL_NOTIFS_KEY, []).map((n) => ({ ...n, is_read: true }));
        writeLocalJson(LOCAL_NOTIFS_KEY, list);
        return jsonResponse({ ok: true });
      }
      const supabase = getDirectSupabaseClient();
      await supabase.from('supapulse_notifications').update({ is_read: true }).eq('is_read', false);
      return jsonResponse({ ok: true });
    }

    if (pathname === '/api/notifications' && method === 'DELETE') {
      if (mode === 'browser_local') {
        writeLocalJson(LOCAL_NOTIFS_KEY, []);
        return jsonResponse({ ok: true });
      }
      const supabase = getDirectSupabaseClient();
      await supabase.from('supapulse_notifications').delete().neq('id', '');
      return jsonResponse({ ok: true });
    }

    if (pathname === '/api/notification-settings' && method === 'PATCH') {
      if (mode === 'browser_local') {
        const cur = readLocalJson<NotificationSettings>(LOCAL_SETTINGS_KEY, DEFAULT_SETTINGS);
        const next: NotificationSettings = {
          ...cur,
          ...body,
          updated_at: new Date().toISOString(),
        };
        writeLocalJson(LOCAL_SETTINGS_KEY, next);
        return jsonResponse({ settings: next });
      }
      const supabase = getDirectSupabaseClient();
      const { data: cur } = await supabase.from('supapulse_settings').select('*').eq('id', 1).maybeSingle();
      const next = {
        id: 1,
        realtime_toast: body.realtime_toast ?? cur?.realtime_toast ?? true,
        sound_enabled: body.sound_enabled ?? cur?.sound_enabled ?? true,
        browser_push: body.browser_push ?? cur?.browser_push ?? false,
        email_alert_enabled: body.email_alert_enabled ?? cur?.email_alert_enabled ?? true,
        default_alert_email: body.default_alert_email ?? cur?.default_alert_email ?? '',
        webhook_forward_url: body.webhook_forward_url ?? cur?.webhook_forward_url ?? '',
        updated_at: new Date().toISOString(),
      };
      await supabase.from('supapulse_settings').upsert(next);
      return jsonResponse({ settings: next });
    }

    return jsonResponse({ error: `Unsupported route in static mode: ${method} ${pathname}` }, 404);
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : 'เกิดข้อผิดพลาดในการประมวลผลบนเบราว์เซอร์' },
      500
    );
  }
}
