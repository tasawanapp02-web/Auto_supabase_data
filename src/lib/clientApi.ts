import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { scrypt } from 'scrypt-js';
import type {
  AnalyticsResponse,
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

export type ClientBackendMode = 'server' | 'remote_server' | 'direct_supabase';

const REMOTE_SERVER_STORAGE_KEY = 'supapulse_remote_server_url';
const SUPABASE_SESSION_KEY = 'supapulse_gh_supabase_conn';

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
    const stored = (localStorage.getItem(REMOTE_SERVER_STORAGE_KEY) || '').trim().replace(/\/+$/, '');
    if (stored) return stored;
  } catch {
    // ignore storage errors
  }
  const viteEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  return (viteEnv?.VITE_SUPAPULSE_SERVER_URL || '').trim().replace(/\/+$/, '');
}

export function setRemoteServerUrl(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  try {
    if (clean) {
      localStorage.setItem(REMOTE_SERVER_STORAGE_KEY, clean);
    } else {
      localStorage.removeItem(REMOTE_SERVER_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  detectedMode = null;
}

export async function testRemoteServerConnection(
  rawUrl: string
): Promise<
  | { ok: true; normalizedUrl: string; diagnostics: SupabaseSchemaDiagnostics }
  | { ok: false; error: string }
> {
  let normalizedUrl = '';
  try {
    const parsed = new URL(rawUrl.trim());
    const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
      return {
        ok: false,
        error: 'Backend Server URL ต้องขึ้นต้นด้วย https:// (ยกเว้น localhost)',
      };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, error: 'ไม่อนุญาตให้ระบุข้อมูลยืนยันตัวตนใน URL' };
    }
    normalizedUrl = `${parsed.protocol}//${parsed.host}`;
  } catch {
    return { ok: false, error: 'รูปแบบ Backend Server URL ไม่ถูกต้อง' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(`${normalizedUrl}/api/system/status`, {
      method: 'GET',
      signal: controller.signal,
    });
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      return {
        ok: false,
        error:
          'Server ตอบกลับไม่ใช่ JSON (อาจเป็น URL ส่วนตัวที่ติดหน้า Login ของ Google เช่น ais-dev-...) กรุณาใช้ Public/Shared Server URL หรือเชื่อมต่อ Supabase โดยตรงด้วย Legacy service_role JWT (eyJ...)',
      };
    }
    const data = (await res.json()) as SupabaseSchemaDiagnostics & { error?: string };
    if (!res.ok) {
      return {
        ok: false,
        error: data.error || `Backend Server ตอบกลับ HTTP ${res.status}`,
      };
    }
    return { ok: true, normalizedUrl, diagnostics: data };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error && err.name === 'AbortError'
          ? 'หมดเวลาเชื่อมต่อ Backend Server (Timeout 12 วินาที)'
          : 'ไม่สามารถเชื่อมต่อ Backend Server ได้ (อาจติด CORS, Server ปิดอยู่ หรือ URL ไม่เปิดสาธารณะ)',
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function isStaticHostMode(): boolean {
  return detectedMode === 'direct_supabase';
}

export function getActiveClientMode(): ClientBackendMode {
  return detectedMode ?? 'server';
}

export function resetStaticConnectionMode(): void {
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
    if (raw) {
      const parsed = JSON.parse(raw) as { url?: string; key?: string };
      if (parsed.url && parsed.key) {
        directSupabaseUrl = parsed.url.trim().replace(/\/+$/, '');
        directSupabaseKey = parsed.key.trim();
        return;
      }
    }
  } catch {
    // ignore
  }
  const viteEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const envUrl = (viteEnv?.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const envKey = (viteEnv?.VITE_SUPABASE_KEY || viteEnv?.VITE_SUPABASE_ANON_KEY || '').trim();
  if (envUrl && envKey) {
    directSupabaseUrl = envUrl;
    directSupabaseKey = envKey;
  }
}

function hasDirectSupabaseConfig(): boolean {
  loadSavedDirectSupabase();
  return Boolean(directSupabaseUrl && directSupabaseKey);
}

function getDirectSupabaseClient(): SupabaseClient {
  loadSavedDirectSupabase();
  if (!directSupabaseUrl || !directSupabaseKey) {
    throw new Error('ยังไม่ได้เชื่อมต่อฐานข้อมูล Supabase');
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

// Matches server/auth.ts crypto.scryptSync(password, salt, 64) parameters (N=16384, r=8, p=1, dkLen=64)
async function hashPasswordScryptBrowser(password: string): Promise<string> {
  const salt = randomHex(16);
  const enc = new TextEncoder();
  const derived = await scrypt(enc.encode(password), enc.encode(salt), 16384, 8, 1, 64);
  const hex = Array.from(derived, (b) => b.toString(16).padStart(2, '0')).join('');
  return `scrypt$${salt}$${hex}`;
}

async function verifyPasswordScryptBrowser(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex || expectedHex.length % 2 !== 0) return false;
  try {
    const enc = new TextEncoder();
    const derived = await scrypt(enc.encode(password), enc.encode(salt), 16384, 8, 1, 64);
    if (derived.length * 2 !== expectedHex.length) return false;
    let diff = 0;
    for (let i = 0; i < derived.length; i++) {
      const expectedByte = parseInt(expectedHex.slice(i * 2, i * 2 + 2), 16);
      diff |= derived[i] ^ expectedByte;
    }
    return diff === 0;
  } catch {
    return false;
  }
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

/* ---------------- Direct Supabase Mode ---------------- */

function detectDirectKeyPrivilege(apiKey: string): 'secret' | 'publishable' | 'unknown' {
  const trimmed = apiKey.trim();
  if (trimmed.startsWith('sb_secret_')) return 'secret';
  if (trimmed.startsWith('sb_publishable_')) return 'publishable';
  if (trimmed.startsWith('eyJ')) {
    const parts = trimmed.split('.');
    if (parts.length >= 2) {
      try {
        const json = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'));
        const payload = JSON.parse(json) as { role?: string };
        if (payload.role === 'service_role') return 'secret';
        if (payload.role === 'anon') return 'publishable';
      } catch {
        return 'unknown';
      }
    }
  }
  return 'unknown';
}

async function checkDirectSupabaseDiagnostics(): Promise<SupabaseSchemaDiagnostics> {
  loadSavedDirectSupabase();
  if (!directSupabaseUrl || !directSupabaseKey) {
    return {
      configured: false,
      envConfigured: false,
      keyPrivilege: 'unknown',
      supabaseUrl: null,
      ready: false,
      missingTables: [...REQUIRED_TABLES],
      permissionErrors: [],
      errorDetail: 'ยังไม่ได้เชื่อมต่อฐานข้อมูล Supabase (รหัสผ่านเข้าสู่ระบบอ่านจากฐานข้อมูล Supabase เท่านั้น)',
    };
  }

  const keyPrivilege = detectDirectKeyPrivilege(directSupabaseKey);
  const supabase = getDirectSupabaseClient();
  const missingTables: string[] = [];
  const permissionErrors: string[] = [];
  let errorDetail: string | null = null;
  let firstPermissionMsg: string | null = null;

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
          keyPrivilege,
          supabaseUrl: directSupabaseUrl,
          ready: false,
          missingTables: [],
          permissionErrors: [table],
          errorDetail:
            'Supabase บล็อกการใช้คีย์ sb_secret_ บนเบราว์เซอร์โดยตรง กรุณาใช้ Legacy service_role JWT (eyJ...) หรือเชื่อมต่อผ่าน Backend Server URL',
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
        if (!firstPermissionMsg && error.message) {
          firstPermissionMsg = error.message;
        }
      } else {
        errorDetail = `${table}: ${error.message || `HTTP ${status} ${statusText}`}`;
      }
    }

    if (permissionErrors.length > 0 && !errorDetail) {
      if (keyPrivilege === 'publishable') {
        errorDetail =
          'คีย์ที่เชื่อมต่ออยู่เป็น Publishable / Anon Key ไม่ใช่ service_role JWT จึงถูกปฏิเสธสิทธิ์ Error 42501 กรุณาเปลี่ยนมาใช้ Legacy service_role JWT (eyJ...)';
      } else if (firstPermissionMsg) {
        errorDetail = `สาเหตุจากฐานข้อมูล: ${firstPermissionMsg}`;
      }
    }

    let connectedProjectsCount: number | undefined;
    let activeProjectsCount: number | undefined;
    const isReady = missingTables.length === 0 && permissionErrors.length === 0 && !errorDetail;

    if (isReady) {
      try {
        const { data: existingProj } = await supabase
          .from('supapulse_projects')
          .select('id, is_active')
          .eq('supabase_url', directSupabaseUrl)
          .maybeSingle();

        if (!existingProj) {
          const nowIso = new Date().toISOString();
          await supabase.from('supapulse_projects').insert({
            id: makeUuid(),
            project_name: 'Primary Supabase Database',
            operation_desc: 'Supabase Primary Database Keep-Alive Heartbeat',
            project_email: 'devops@supabase-project.local',
            supabase_url: directSupabaseUrl,
            api_key_encrypted: `plain:${directSupabaseKey}`,
            key_preview: maskKey(directSupabaseKey),
            trigger_mode: 'rest_heartbeat',
            target_resource: '',
            schedule_minutes: 360,
            is_active: true,
            notify_on_success: true,
            notify_on_error: true,
            latency_threshold_ms: 2500,
            color_tag: '#10B981',
            webhook_secret: randomHex(24),
            next_run_at: computeNextRunIso(360),
            created_at: nowIso,
            updated_at: nowIso,
          });
        }

        const { data: projSummary } = await supabase
          .from('supapulse_projects')
          .select('id, is_active');
        if (projSummary) {
          connectedProjectsCount = projSummary.length;
          activeProjectsCount = projSummary.filter((p) => Boolean(p.is_active)).length;
        }
      } catch {
        // Non-fatal during initial schema bootstrap
      }
    }

    return {
      configured: true,
      envConfigured: false,
      keyPrivilege,
      supabaseUrl: directSupabaseUrl,
      ready: isReady,
      missingTables,
      permissionErrors,
      errorDetail,
      connectedProjectsCount,
      activeProjectsCount,
    };
  } catch (err) {
    return {
      configured: true,
      envConfigured: false,
      keyPrivilege,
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
      app_page_url: row.app_page_url ? String(row.app_page_url) : '',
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
      metrics_rpc_name: row.metrics_rpc_name
        ? String(row.metrics_rpc_name)
        : 'supapulse_get_project_metrics',
      database_limit_mb:
        row.database_limit_mb !== null && row.database_limit_mb !== undefined
          ? Number(row.database_limit_mb) || 500
          : 500,
      last_db_size_mb:
        row.last_db_size_mb !== null && row.last_db_size_mb !== undefined
          ? Number(row.last_db_size_mb)
          : null,
      last_mau_count:
        row.last_mau_count !== null && row.last_mau_count !== undefined
          ? Number(row.last_mau_count)
          : null,
      last_storage_mb:
        row.last_storage_mb !== null && row.last_storage_mb !== undefined
          ? Number(row.last_storage_mb)
          : null,
      metrics_rpc_installed: Boolean(row.metrics_rpc_installed),
      metrics_updated_at: row.metrics_updated_at ? String(row.metrics_updated_at) : null,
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

function resolveDirectRpcName(raw?: string | null): string {
  const trimmed = (raw ?? '').trim();
  return /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(trimmed)
    ? trimmed
    : 'supapulse_get_project_metrics';
}

async function buildMetricsFromDirect(
  project: SupabaseProject,
  fallbackKey?: string
): Promise<ProjectUsageMetrics> {
  const refMatch = (() => {
    try {
      const u = new URL(project.supabase_url);
      const m = u.hostname.match(/^([a-z0-9]{10,32})\.supabase\.(co|in|net)$/i);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  })();

  const rpcName = resolveDirectRpcName(project.metrics_rpc_name);
  const dbLimitMb =
    typeof project.database_limit_mb === 'number' && project.database_limit_mb >= 50
      ? project.database_limit_mb
      : 500;

  let activeKey = fallbackKey || '';
  try {
    const primaryClient = getDirectSupabaseClient();
    const { data: rec } = await primaryClient
      .from('supapulse_projects')
      .select('api_key_encrypted')
      .eq('id', project.id)
      .maybeSingle();
    const rawEnc = rec?.api_key_encrypted ? String(rec.api_key_encrypted) : '';
    if (rawEnc.startsWith('plain:') && rawEnc.slice(6).trim()) {
      activeKey = rawEnc.slice(6).trim();
    }
  } catch {
    // Use fallbackKey
  }

  const fetchedAt = new Date().toISOString();
  const base: ProjectUsageMetrics = {
    project_id: project.id,
    project_ref: refMatch,
    fetched_at: fetchedAt,
    key_privilege: activeKey.startsWith('eyJ') || activeKey.startsWith('sb_secret_') ? 'secret' : 'publishable',
    metrics_rpc_name: rpcName,
    rpc_installed: false,
    rpc_error: null,
    database_size_mb: null,
    database_limit_mb: dbLimitMb,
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

  if (!activeKey) return base;

  const client = createClient(project.supabase_url, activeKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const { data, error } = await client.rpc(rpcName);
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

      // Persist snapshot to supapulse_projects (ignore PGRST204 if new columns not yet added)
      try {
        const primaryClient = getDirectSupabaseClient();
        await primaryClient
          .from('supapulse_projects')
          .update({
            last_db_size_mb: base.database_size_mb,
            last_mau_count: base.monthly_active_users,
            last_storage_mb: base.file_storage_mb,
            metrics_rpc_installed: true,
            metrics_updated_at: fetchedAt,
          })
          .eq('id', project.id);
      } catch {
        // non-fatal
      }
    } else if (error) {
      base.rpc_error = error.message;
    }
  } catch (err) {
    base.rpc_error = err instanceof Error ? err.message : 'ไม่สามารถเรียกฟังก์ชัน SQL RPC ได้';
  }

  return base;
}

/* ---------------- Auto Scheduler for Static Direct Supabase Mode ---------------- */

export function startStaticAutoScheduler(): void {
  if (staticSchedulerTimer || !isStaticHostMode()) return;
  staticSchedulerTimer = setInterval(async () => {
    if (staticSchedulerBusy) return;
    staticSchedulerBusy = true;
    try {
      if (detectedMode === 'direct_supabase' && directSupabaseUrl && directSupabaseKey) {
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
    if (probe.ok && ct.includes('application/json')) {
      detectedMode = 'server';
      return detectedMode;
    }
  } catch {
    // static host without /api backend
  }

  loadSavedDirectSupabase();
  detectedMode = 'direct_supabase';
  return detectedMode;
}

export async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const mode = await detectModeIfNeeded();

  if (mode === 'server') {
    return fetch(path, init);
  }

  if (mode === 'remote_server') {
    const base = getRemoteServerUrl();
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    return fetch(`${base}${cleanPath}`, init);
  }

  // Static GitHub Pages Mode ('direct_supabase' — passwords and data read strictly from Supabase)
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
      const diag = await checkDirectSupabaseDiagnostics();
      return jsonResponse(diag);
    }

    if (pathname === '/api/system/connect-supabase' && method === 'POST') {
      const rawUrl = String(body.supabase_url || '').trim().replace(/\/+$/, '');
      const secretKey = String(body.secret_key || '').trim();
      if (!rawUrl || !secretKey) {
        return jsonResponse({ error: 'กรุณาระบุ SUPABASE_URL และ API Key ให้ครบถ้วน' }, 400);
      }

      let supabaseUrl = '';
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'https:') {
          return jsonResponse({ error: 'Supabase URL ต้องขึ้นต้นด้วย https://' }, 400);
        }
        supabaseUrl = `${parsed.protocol}//${parsed.host}`;
      } catch {
        return jsonResponse({ error: 'รูปแบบ SUPABASE_URL ไม่ถูกต้อง' }, 400);
      }

      if (secretKey.startsWith('sb_secret_')) {
        return jsonResponse(
          {
            error:
              'Supabase บล็อกคีย์ sb_secret_... เมื่อเรียกจากเบราว์เซอร์โดยตรง (GitHub Pages) กรุณาใช้ Legacy service_role JWT (ขึ้นต้นด้วย eyJ...) ในช่องนี้ หรือเชื่อมต่อผ่าน SupaPulse Backend Server URL แทน',
          },
          400
        );
      }
      if (detectDirectKeyPrivilege(secretKey) === 'publishable') {
        return jsonResponse(
          {
            error:
              'คีย์นี้เป็น Publishable / Anon Key จึงไม่สามารถอ่านตารางที่เปิด RLS ได้ (Error 42501) กรุณาใช้ Legacy service_role JWT (eyJ...) หรือเชื่อมต่อผ่าน Backend Server URL',
          },
          400
        );
      }
      directSupabaseUrl = supabaseUrl;
      directSupabaseKey = secretKey;
      directClient = null;
      sessionStorage.setItem(SUPABASE_SESSION_KEY, JSON.stringify({ url: supabaseUrl, key: secretKey }));
      detectedMode = 'direct_supabase';

      const diag = await checkDirectSupabaseDiagnostics();
      return jsonResponse(diag);
    }

    // 2. Auth Status / Bootstrap / Login (Strictly Supabase app_users)
    if (pathname === '/api/auth/status' && method === 'GET') {
      if (!hasDirectSupabaseConfig()) {
        return jsonResponse({
          authenticated: false,
          user: null,
          needsBootstrap: false,
          defaultAdminUsername: 'admin',
          supabaseReady: false,
        });
      }
      const supabase = getDirectSupabaseClient();
      const { count, error } = await supabase.from('app_users').select('id', { count: 'exact', head: true });
      if (error) {
        return jsonResponse({
          authenticated: false,
          user: null,
          needsBootstrap: false,
          defaultAdminUsername: 'admin',
          supabaseReady: false,
        });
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
      if (!hasDirectSupabaseConfig()) {
        return jsonResponse(
          { error: 'กรุณาเชื่อมต่อฐานข้อมูล Supabase ก่อน (บัญชีและรหัสผ่านอ่านจากฐานข้อมูล Supabase เท่านั้น)' },
          503
        );
      }
      const supabase = getDirectSupabaseClient();
      const { count, error: countErr } = await supabase
        .from('app_users')
        .select('id', { count: 'exact', head: true });
      if (countErr) {
        return jsonResponse({ error: countErr.message }, 503);
      }
      if (Number(count ?? 0) > 0) {
        return jsonResponse({ error: 'ระบบได้ตั้งค่าผู้ดูแลระบบใน Supabase แล้ว กรุณาเข้าสู่ระบบปกติ' }, 409);
      }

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
      const passwordHash = await hashPasswordScryptBrowser(password);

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
        detail: 'ตั้งค่าผู้ดูแลระบบเริ่มต้นบนฐานข้อมูล Supabase สำเร็จ',
        ip_address: 'github-pages',
        user_agent: navigator.userAgent.slice(0, 120),
        created_at: nowIso,
      });
      const user: AuthUser = { id: userId, username, role: 'admin' };
      return jsonResponse({ token: `gh-direct:${userId}`, user }, 201);
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      if (!hasDirectSupabaseConfig()) {
        return jsonResponse(
          { error: 'ยังไม่ได้เชื่อมต่อฐานข้อมูล Supabase กรุณากด "ตั้งค่า Supabase" ก่อนเข้าสู่ระบบ (รหัสผ่านอ่านจากฐานข้อมูล Supabase เท่านั้น)' },
          503
        );
      }
      const username = String(body.username || '').trim();
      const password = String(body.password || '');
      if (!username || !password) {
        return jsonResponse({ error: 'กรุณากรอกชื่อผู้ใช้และรหัสผ่าน' }, 400);
      }

      const nowIso = new Date().toISOString();
      const supabase = getDirectSupabaseClient();
      const escapedUsername = username.replace(/[\\%_]/g, '\\$&');
      const { data: userRows, error: userErr } = await supabase
        .from('app_users')
        .select('*')
        .ilike('username', escapedUsername)
        .limit(5);

      if (userErr) {
        const msg = (userErr.message || '').toLowerCase();
        if (msg.includes('forbidden use of secret api key in browser')) {
          return jsonResponse(
            {
              error:
                'Supabase บล็อกคีย์ sb_secret_ บนเบราว์เซอร์ กรุณากด "ตั้งค่า Supabase" แล้วใช้ Legacy service_role JWT (eyJ...) หรือเชื่อมต่อผ่าน Backend Server URL',
            },
            503
          );
        }
        return jsonResponse(
          { error: `ไม่สามารถอ่านตาราง app_users ใน Supabase ได้: ${userErr.message}` },
          503
        );
      }

      const dbUser = (userRows ?? []).find(
        (u) => String(u.username || '').trim().toLowerCase() === username.toLowerCase()
      );

      if (!dbUser || !(await verifyPasswordScryptBrowser(password, String(dbUser.password_hash)))) {
        await supabase.from('app_auth_logs').insert({
          id: makeUuid(),
          username,
          action: 'login_failed',
          status: 'error',
          detail: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง (ตรวจสอบจาก Supabase app_users)',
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
        detail: 'เข้าสู่ระบบสำเร็จ (ตรวจสอบจาก Supabase app_users)',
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
      const passwordHash = await hashPasswordScryptBrowser(password);

      const supabase = getDirectSupabaseClient();
      const { error } = await supabase.from('app_users').insert({
        id,
        username,
        password_hash: passwordHash,
        role,
        created_at: nowIso,
      });
      if (error) return jsonResponse({ error: error.message }, 400);
      await supabase.from('app_auth_logs').insert({
        id: makeUuid(),
        username,
        action: 'user_created',
        status: 'success',
        detail: `สร้างบัญชีผู้ใช้ ${username} (${role}) ลง Supabase`,
        ip_address: 'github-pages',
        user_agent: navigator.userAgent.slice(0, 120),
        created_at: nowIso,
      });
      return jsonResponse({ user: { id, username, role, supabase_synced: true, last_login_at: null, created_at: nowIso } }, 201);
    }

    if (pathname.startsWith('/api/auth/users/') && pathname.endsWith('/password') && method === 'PATCH') {
      const userId = pathname.split('/')[4];
      const password = String(body.password || '');
      if (password.length < 8) {
        return jsonResponse({ error: 'รหัสผ่านใหม่ต้องมีความยาวอย่างน้อย 8 ตัวอักษร' }, 400);
      }
      const passwordHash = await hashPasswordScryptBrowser(password);
      const supabase = getDirectSupabaseClient();
      const { error } = await supabase.from('app_users').update({ password_hash: passwordHash }).eq('id', userId);
      if (error) return jsonResponse({ error: error.message }, 400);
      return jsonResponse({ ok: true });
    }

    if (pathname === '/api/auth/logs' && method === 'GET') {
      const supabase = getDirectSupabaseClient();
      const { data } = await supabase
        .from('app_auth_logs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(120);
      return jsonResponse({ logs: data ?? [], supabaseStatus: await checkDirectSupabaseDiagnostics() });
    }

    if (pathname === '/api/auth/verify-supabase' && method === 'POST') {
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
      return jsonResponse({ projects: await listDirectProjects() });
    }

    if (pathname === '/api/projects' && method === 'POST') {
      const nowIso = new Date().toISOString();
      const id = makeUuid();
      const apiKey = String(body.api_key || '').trim();
      const scheduleMinutes = Math.max(0, Math.min(Number(body.schedule_minutes ?? 360) || 0, 10080));
      const isActive = body.is_active !== false;
      const triggerMode = (body.trigger_mode as TriggerMode) || 'rest_heartbeat';
      const rawPageUrl = typeof body.app_page_url === 'string' ? body.app_page_url.trim() : '';
      let cleanPageUrl = '';
      if (rawPageUrl) {
        try {
          const parsedPage = new URL(rawPageUrl);
          if (parsedPage.protocol !== 'https:' && parsedPage.protocol !== 'http:') {
            return jsonResponse({ error: 'URL หน้าเพจของระบบต้องขึ้นต้นด้วย https:// หรือ http://' }, 400);
          }
          cleanPageUrl = parsedPage.toString();
        } catch {
          return jsonResponse({ error: 'รูปแบบ URL หน้าเพจของระบบไม่ถูกต้อง' }, 400);
        }
      }

      const rawRpcName = typeof body.metrics_rpc_name === 'string' ? body.metrics_rpc_name.trim() : '';
      const cleanRpcName = rawRpcName || 'supapulse_get_project_metrics';
      if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(cleanRpcName)) {
        return jsonResponse(
          {
            error:
              'ชื่อฟังก์ชัน SQL RPC ต้องประกอบด้วยตัวอักษรภาษาอังกฤษ ตัวเลข หรือ _ เท่านั้น (ไม่เกิน 63 ตัวอักษร)',
          },
          400
        );
      }
      const rawLimitMb = Number(body.database_limit_mb ?? 500);
      const cleanLimitMb =
        Number.isFinite(rawLimitMb) && rawLimitMb > 0
          ? Math.max(50, Math.min(Math.round(rawLimitMb), 10_000_000))
          : 500;

      const supabase = getDirectSupabaseClient();
      const insertPayload: Record<string, unknown> = {
        id,
        project_name: String(body.project_name || '').trim(),
        operation_desc: String(body.operation_desc || '').trim(),
        project_email: String(body.project_email || '').trim(),
        app_page_url: cleanPageUrl,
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
        metrics_rpc_name: cleanRpcName,
        database_limit_mb: cleanLimitMb,
        next_run_at: isActive ? computeNextRunIso(scheduleMinutes) : null,
        created_at: nowIso,
        updated_at: nowIso,
      };
      let { error } = await supabase.from('supapulse_projects').insert(insertPayload);
      if (
        error &&
        (error.code === 'PGRST204' ||
          error.message.includes('app_page_url') ||
          error.message.includes('metrics_rpc_name') ||
          error.message.includes('database_limit_mb'))
      ) {
        const hasCustomExtended =
          Boolean(cleanPageUrl) ||
          cleanRpcName !== 'supapulse_get_project_metrics' ||
          cleanLimitMb !== 500;
        if (!hasCustomExtended) {
          const {
            app_page_url: _p,
            metrics_rpc_name: _r,
            database_limit_mb: _l,
            ...legacyPayload
          } = insertPayload;
          const retry = await supabase.from('supapulse_projects').insert(legacyPayload);
          error = retry.error;
        } else {
          return jsonResponse(
            {
              error:
                "ตาราง supapulse_projects ใน Supabase ยังไม่มีคอลัมน์ใหม่สำหรับเก็บข้อมูล กรุณารันคำสั่ง: ALTER TABLE public.supapulse_projects ADD COLUMN IF NOT EXISTS app_page_url TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS metrics_rpc_name TEXT NOT NULL DEFAULT 'supapulse_get_project_metrics', ADD COLUMN IF NOT EXISTS database_limit_mb INTEGER NOT NULL DEFAULT 500;",
            },
            400
          );
        }
      }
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
      const active = (await listDirectProjects()).filter((p) => p.is_active);
      const results = [];
      for (const p of active) {
        const r = await executeDirectProjectTrigger(p.id, 'manual');
        if (r) results.push(r);
      }
      return jsonResponse({ triggeredCount: results.length, results });
    }

    if (pathname === '/api/projects/metrics/all' && method === 'GET') {
      const list = await listDirectProjects();
      const metrics = await Promise.all(list.map((p) => buildMetricsFromDirect(p, directSupabaseKey)));
      return jsonResponse({ metrics });
    }

    if (pathname.startsWith('/api/projects/') && pathname.endsWith('/metrics') && method === 'GET') {
      const id = pathname.split('/')[3];
      const list = await listDirectProjects();
      const found = list.find((p) => p.id === id);
      if (!found) return jsonResponse({ error: 'ไม่พบฐานข้อมูล' }, 404);
      const metrics = await buildMetricsFromDirect(found, directSupabaseKey);
      const refreshedList = await listDirectProjects();
      return jsonResponse({
        metrics,
        project: refreshedList.find((p) => p.id === id) ?? found,
      });
    }

    if (pathname.startsWith('/api/projects/') && pathname.endsWith('/trigger') && method === 'POST') {
      const id = pathname.split('/')[3];
      const source = body.source === 'github_action' ? 'github_action' : 'manual';
      const result = await executeDirectProjectTrigger(id, source);
      if (!result) return jsonResponse({ error: 'ไม่พบฐานข้อมูล' }, 404);
      return jsonResponse(result);
    }

    if (pathname.startsWith('/api/projects/') && method === 'PATCH') {
      const id = pathname.split('/')[3];
      const supabase = getDirectSupabaseClient();
      const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (body.project_name !== undefined) updates.project_name = String(body.project_name).trim();
      if (body.operation_desc !== undefined) updates.operation_desc = String(body.operation_desc).trim();
      if (body.project_email !== undefined) updates.project_email = String(body.project_email).trim();
      if (body.app_page_url !== undefined) {
        const rawPageUrl = String(body.app_page_url).trim();
        if (!rawPageUrl) {
          updates.app_page_url = '';
        } else {
          try {
            const parsedPage = new URL(rawPageUrl);
            if (parsedPage.protocol !== 'https:' && parsedPage.protocol !== 'http:') {
              return jsonResponse({ error: 'URL หน้าเพจของระบบต้องขึ้นต้นด้วย https:// หรือ http://' }, 400);
            }
            updates.app_page_url = parsedPage.toString();
          } catch {
            return jsonResponse({ error: 'รูปแบบ URL หน้าเพจของระบบไม่ถูกต้อง' }, 400);
          }
        }
      }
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
      if (body.metrics_rpc_name !== undefined) {
        const rpcName = String(body.metrics_rpc_name || '').trim() || 'supapulse_get_project_metrics';
        if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(rpcName)) {
          return jsonResponse(
            {
              error:
                'ชื่อฟังก์ชัน SQL RPC ต้องประกอบด้วยตัวอักษรภาษาอังกฤษ ตัวเลข หรือ _ เท่านั้น (ไม่เกิน 63 ตัวอักษร)',
            },
            400
          );
        }
        updates.metrics_rpc_name = rpcName;
      }
      if (body.database_limit_mb !== undefined) {
        const limitNum = Number(body.database_limit_mb);
        updates.database_limit_mb =
          Number.isFinite(limitNum) && limitNum > 0
            ? Math.max(50, Math.min(Math.round(limitNum), 10_000_000))
            : 500;
      }
      let { error: updateErr } = await supabase.from('supapulse_projects').update(updates).eq('id', id);
      if (
        updateErr &&
        (updateErr.code === 'PGRST204' ||
          updateErr.message.includes('app_page_url') ||
          updateErr.message.includes('metrics_rpc_name') ||
          updateErr.message.includes('database_limit_mb'))
      ) {
        const hasCustomExtended =
          Boolean(updates.app_page_url) ||
          (updates.metrics_rpc_name !== undefined &&
            updates.metrics_rpc_name !== 'supapulse_get_project_metrics') ||
          (updates.database_limit_mb !== undefined && updates.database_limit_mb !== 500);
        if (!hasCustomExtended) {
          const {
            app_page_url: _p,
            metrics_rpc_name: _r,
            database_limit_mb: _l,
            ...legacyUpdates
          } = updates;
          const retry = await supabase.from('supapulse_projects').update(legacyUpdates).eq('id', id);
          updateErr = retry.error;
        } else {
          return jsonResponse(
            {
              error:
                "ตาราง supapulse_projects ใน Supabase ยังไม่มีคอลัมน์ใหม่สำหรับเก็บข้อมูล กรุณารันคำสั่ง: ALTER TABLE public.supapulse_projects ADD COLUMN IF NOT EXISTS app_page_url TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS metrics_rpc_name TEXT NOT NULL DEFAULT 'supapulse_get_project_metrics', ADD COLUMN IF NOT EXISTS database_limit_mb INTEGER NOT NULL DEFAULT 500;",
            },
            400
          );
        }
      }
      if (updateErr) return jsonResponse({ error: updateErr.message }, 500);
      const list = await listDirectProjects();
      return jsonResponse({ project: list.find((p) => p.id === id) ?? null });
    }

    if (pathname.startsWith('/api/projects/') && method === 'DELETE') {
      const id = pathname.split('/')[3];
      const supabase = getDirectSupabaseClient();
      await supabase.from('supapulse_projects').delete().eq('id', id);
      return jsonResponse({ ok: true });
    }

    // 5. Logs & Analytics
    if (pathname === '/api/logs' && method === 'GET') {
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
      const supabase = getDirectSupabaseClient();
      await supabase.from('supapulse_notifications').update({ is_read: true }).eq('id', id);
      return jsonResponse({ ok: true });
    }

    if (pathname === '/api/notifications/read-all' && method === 'POST') {
      const supabase = getDirectSupabaseClient();
      await supabase.from('supapulse_notifications').update({ is_read: true }).eq('is_read', false);
      return jsonResponse({ ok: true });
    }

    if (pathname === '/api/notifications' && method === 'DELETE') {
      const supabase = getDirectSupabaseClient();
      await supabase.from('supapulse_notifications').delete().neq('id', '');
      return jsonResponse({ ok: true });
    }

    if (pathname === '/api/notification-settings' && method === 'PATCH') {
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
      { error: err instanceof Error ? err.message : 'เกิดข้อผิดพลาดในการเชื่อมต่อ Supabase' },
      500
    );
  }
}
