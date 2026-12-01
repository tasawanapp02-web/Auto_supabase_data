import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { validateSupabaseUrl } from './crypto.ts';

export type TriggerMode = 'rest_heartbeat' | 'edge_function' | 'rpc_function' | 'edge_and_db';
export type TriggerSource = 'auto_schedule' | 'manual' | 'edge_webhook' | 'github_action';
export type LogStatus = 'success' | 'warning' | 'error';
export type NotificationSeverity = 'info' | 'success' | 'warning' | 'error';

export interface ProjectRecord {
  id: string;
  project_name: string;
  operation_desc: string;
  project_email: string;
  app_page_url?: string;
  supabase_url: string;
  api_key_encrypted: string;
  key_preview: string;
  trigger_mode: TriggerMode;
  target_resource: string;
  schedule_minutes: number;
  is_active: boolean;
  notify_on_success: boolean;
  notify_on_error: boolean;
  latency_threshold_ms: number;
  color_tag: string;
  webhook_secret: string;
  metrics_rpc_name?: string;
  database_limit_mb?: number;
  last_db_size_mb?: number | null;
  last_mau_count?: number | null;
  last_storage_mb?: number | null;
  metrics_rpc_installed?: boolean;
  metrics_updated_at?: string | null;
  last_triggered_at: string | null;
  last_status: LogStatus | null;
  last_latency_ms: number | null;
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProjectPublic {
  id: string;
  project_name: string;
  operation_desc: string;
  project_email: string;
  app_page_url: string;
  supabase_url: string;
  key_preview: string;
  trigger_mode: TriggerMode;
  target_resource: string;
  schedule_minutes: number;
  is_active: boolean;
  notify_on_success: boolean;
  notify_on_error: boolean;
  latency_threshold_ms: number;
  color_tag: string;
  webhook_secret: string;
  metrics_rpc_name: string;
  database_limit_mb: number;
  last_db_size_mb: number | null;
  last_mau_count: number | null;
  last_storage_mb: number | null;
  metrics_rpc_installed: boolean;
  metrics_updated_at: string | null;
  last_triggered_at: string | null;
  last_status: LogStatus | null;
  last_latency_ms: number | null;
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
  total_runs: number;
  success_runs: number;
  avg_latency_ms: number;
}

export interface TriggerLogRecord {
  id: string;
  project_id: string;
  project_name: string;
  color_tag: string;
  trigger_source: TriggerSource;
  trigger_mode: TriggerMode;
  status: LogStatus;
  http_status: number | null;
  latency_ms: number;
  response_summary: string;
  error_message: string | null;
  triggered_at: string;
}

export interface NotificationRecord {
  id: string;
  project_id: string | null;
  project_name: string;
  severity: NotificationSeverity;
  title: string;
  message: string;
  channel: string;
  is_read: boolean;
  created_at: string;
}

export interface NotificationSettings {
  realtime_toast: boolean;
  sound_enabled: boolean;
  browser_push: boolean;
  email_alert_enabled: boolean;
  default_alert_email: string;
  webhook_forward_url: string;
  updated_at: string;
}

export interface AppUserRecord {
  id: string;
  username: string;
  password_hash: string;
  role: 'admin' | 'operator';
  last_login_at: string | null;
  created_at: string;
}

export interface AppUserPublic {
  id: string;
  username: string;
  role: 'admin' | 'operator';
  supabase_synced: boolean;
  last_login_at: string | null;
  created_at: string;
}

export interface AuthLogRecord {
  id: string;
  username: string;
  action: string;
  status: 'success' | 'error';
  detail: string;
  ip_address: string;
  user_agent: string;
  created_at: string;
}

export interface SupabaseSchemaDiagnostics {
  configured: boolean;
  keyPrivilege?: 'secret' | 'publishable' | 'unknown';
  supabaseUrl: string | null;
  ready: boolean;
  missingTables: string[];
  permissionErrors: string[];
  errorDetail: string | null;
  connectedProjectsCount?: number;
  activeProjectsCount?: number;
}

function detectSupabaseKeyPrivilege(apiKey: string): 'secret' | 'publishable' | 'unknown' {
  const trimmed = apiKey.trim();
  if (trimmed.startsWith('sb_secret_')) return 'secret';
  if (trimmed.startsWith('sb_publishable_')) return 'publishable';
  if (trimmed.startsWith('eyJ')) {
    const parts = trimmed.split('.');
    if (parts.length >= 2) {
      try {
        const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
          role?: string;
        };
        if (payload.role === 'service_role') return 'secret';
        if (payload.role === 'anon') return 'publishable';
      } catch {
        return 'unknown';
      }
    }
  }
  return 'unknown';
}

let runtimeSupabaseUrl = '';
let runtimeSupabaseKey = '';
let cachedClient: SupabaseClient | null = null;
let cachedSignature = '';

const REQUIRED_TABLES = [
  'supapulse_projects',
  'supapulse_trigger_logs',
  'supapulse_notifications',
  'supapulse_settings',
  'app_users',
  'app_auth_logs',
  'supapulse_heartbeats',
] as const;

export function getPrimarySupabaseConfig(): { url: string; key: string } | null {
  const envUrl = (process.env.SUPABASE_URL || process.env.DEFAULT_SUPABASE_URL || '').trim();
  const envKey = (process.env.SUPABASE_SECRET_KEY || process.env.DEFAULT_SUPABASE_API_KEY || '').trim();
  if (envUrl && envKey) {
    return { url: envUrl.replace(/\/+$/, ''), key: envKey };
  }
  if (runtimeSupabaseUrl && runtimeSupabaseKey) {
    return { url: runtimeSupabaseUrl.replace(/\/+$/, ''), key: runtimeSupabaseKey };
  }
  return null;
}

export function isEnvSupabaseConfigured(): boolean {
  const envUrl = (process.env.SUPABASE_URL || process.env.DEFAULT_SUPABASE_URL || '').trim();
  const envKey = (process.env.SUPABASE_SECRET_KEY || process.env.DEFAULT_SUPABASE_API_KEY || '').trim();
  return Boolean(envUrl && envKey);
}

export async function setRuntimeSupabaseConnection(
  url: string,
  secretKey: string
): Promise<{ ok: true; diagnostics: SupabaseSchemaDiagnostics } | { ok: false; error: string }> {
  const urlCheck = await validateSupabaseUrl(url);
  if (!urlCheck.ok) {
    return { ok: false, error: urlCheck.error };
  }
  const cleanKey = secretKey.trim();
  if (cleanKey.length < 16) {
    return { ok: false, error: 'กรุณาระบุ Supabase Secret Key (sb_secret_ หรือ service_role) ที่ถูกต้อง' };
  }
  if (detectSupabaseKeyPrivilege(cleanKey) === 'publishable') {
    return {
      ok: false,
      error:
        'คีย์ที่คุณกรอกเป็น Publishable / Anon Key ไม่ใช่ Secret Key จึงไม่มีสิทธิ์อ่าน/เขียนตาราง (Error 42501) กรุณาใช้ sb_secret_... หรือ service_role JWT',
    };
  }

  runtimeSupabaseUrl = urlCheck.normalizedUrl;
  runtimeSupabaseKey = cleanKey;
  cachedClient = null;
  cachedSignature = '';

  const diagnostics = await checkSupabaseSchemaDiagnostics();
  return { ok: true, diagnostics };
}

function getClient(): SupabaseClient {
  const cfg = getPrimarySupabaseConfig();
  if (!cfg) {
    throw new Error('ยังไม่ได้ตั้งค่าการเชื่อมต่อฐานข้อมูลหลัก Supabase (SUPABASE_URL / SUPABASE_SECRET_KEY)');
  }
  const sig = `${cfg.url}|${cfg.key}`;
  if (!cachedClient || cachedSignature !== sig) {
    cachedClient = createClient(cfg.url, cfg.key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    cachedSignature = sig;
  }
  return cachedClient;
}

export async function checkSupabaseSchemaDiagnostics(): Promise<SupabaseSchemaDiagnostics> {
  const cfg = getPrimarySupabaseConfig();
  if (!cfg) {
    return {
      configured: false,
      keyPrivilege: 'unknown',
      supabaseUrl: null,
      ready: false,
      missingTables: [...REQUIRED_TABLES],
      permissionErrors: [],
      errorDetail: 'ยังไม่ได้ตั้งค่า SUPABASE_URL และ SUPABASE_SECRET_KEY',
    };
  }

  const keyPrivilege = detectSupabaseKeyPrivilege(cfg.key);
  const missingTables: string[] = [];
  const permissionErrors: string[] = [];
  let errorDetail: string | null = null;
  let firstPermissionMsg: string | null = null;

  try {
    const supabase = getClient();
    const results = await Promise.all(
      REQUIRED_TABLES.map(async (table) => {
        const { error, status, statusText } = await supabase.from(table).select('*').limit(1);
        return { table, error, status, statusText };
      })
    );

    for (const { table, error, status, statusText } of results) {
      if (!error) continue;
      const msg = (error.message || '').toLowerCase();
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
        errorDetail = `${table}: ${error.message || `${error.code || ''} HTTP ${status} ${statusText}`.trim()}`;
      }
    }

    if (permissionErrors.length > 0 && !errorDetail) {
      if (keyPrivilege === 'publishable') {
        errorDetail =
          'คีย์ที่เชื่อมต่ออยู่เป็น Publishable / Anon Key ไม่ใช่ Secret Key (sb_secret_ หรือ service_role) จึงถูกปฏิเสธสิทธิ์ Error 42501 กรุณาเปลี่ยนมาใช้ Secret Key';
      } else if (firstPermissionMsg) {
        errorDetail = `สาเหตุจากฐานข้อมูล: ${firstPermissionMsg}`;
      }
    }

    let connectedProjectsCount: number | undefined;
    let activeProjectsCount: number | undefined;

    if (missingTables.length === 0 && permissionErrors.length === 0 && !errorDetail) {
      await ensureDefaultSettingsRow();
      const { data: projSummary } = await supabase
        .from('supapulse_projects')
        .select('id, is_active');
      if (projSummary) {
        connectedProjectsCount = projSummary.length;
        activeProjectsCount = projSummary.filter((p) => Boolean(p.is_active)).length;
      }
    }

    return {
      configured: true,
      keyPrivilege,
      supabaseUrl: cfg.url,
      ready: missingTables.length === 0 && permissionErrors.length === 0 && !errorDetail,
      missingTables,
      permissionErrors,
      errorDetail,
      connectedProjectsCount,
      activeProjectsCount,
    };
  } catch (err) {
    return {
      configured: true,
      keyPrivilege,
      supabaseUrl: cfg.url,
      ready: false,
      missingTables,
      permissionErrors,
      errorDetail: err instanceof Error ? err.message : 'ไม่สามารถตรวจสอบ Supabase ได้',
    };
  }
}

async function ensureDefaultSettingsRow(): Promise<void> {
  const supabase = getClient();
  const { data } = await supabase.from('supapulse_settings').select('id').eq('id', 1).maybeSingle();
  if (!data) {
    await supabase.from('supapulse_settings').upsert({
      id: 1,
      realtime_toast: true,
      sound_enabled: true,
      browser_push: false,
      email_alert_enabled: true,
      default_alert_email: '',
      webhook_forward_url: '',
      updated_at: new Date().toISOString(),
    });
  }
}

export async function listProjectsPublic(): Promise<ProjectPublic[]> {
  const supabase = getClient();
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

export async function getProjectRecordById(id: string): Promise<ProjectRecord | null> {
  const supabase = getClient();
  const { data, error } = await supabase
    .from('supapulse_projects')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (error || !data) return null;
  return data as ProjectRecord;
}

export async function listAllProjectRecords(): Promise<ProjectRecord[]> {
  const supabase = getClient();
  const { data, error } = await supabase
    .from('supapulse_projects')
    .select('*')
    .order('created_at', { ascending: false });
  if (error || !data) return [];
  return data as ProjectRecord[];
}

export async function getProjectPublicById(id: string): Promise<ProjectPublic | null> {
  const all = await listProjectsPublic();
  return all.find((p) => p.id === id) ?? null;
}

export async function findProjectByUrl(supabaseUrl: string): Promise<ProjectRecord | null> {
  const supabase = getClient();
  const { data } = await supabase
    .from('supapulse_projects')
    .select('*')
    .eq('supabase_url', supabaseUrl)
    .maybeSingle();
  return (data as ProjectRecord | null) ?? null;
}

const EXTENDED_PROJECT_SCHEMA_SQL =
  "ALTER TABLE public.supapulse_projects ADD COLUMN IF NOT EXISTS app_page_url TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS metrics_rpc_name TEXT NOT NULL DEFAULT 'supapulse_get_project_metrics', ADD COLUMN IF NOT EXISTS database_limit_mb INTEGER NOT NULL DEFAULT 500, ADD COLUMN IF NOT EXISTS last_db_size_mb DOUBLE PRECISION, ADD COLUMN IF NOT EXISTS last_mau_count INTEGER, ADD COLUMN IF NOT EXISTS last_storage_mb DOUBLE PRECISION, ADD COLUMN IF NOT EXISTS metrics_rpc_installed BOOLEAN NOT NULL DEFAULT FALSE, ADD COLUMN IF NOT EXISTS metrics_updated_at TIMESTAMPTZ;";

function isMissingExtendedProjectColumn(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const msg = error.message ?? '';
  return (
    error.code === 'PGRST204' ||
    msg.includes('app_page_url') ||
    msg.includes('metrics_rpc_name') ||
    msg.includes('database_limit_mb') ||
    msg.includes('last_db_size_mb')
  );
}

export async function createProjectRecord(input: {
  id: string;
  project_name: string;
  operation_desc: string;
  project_email: string;
  app_page_url?: string;
  supabase_url: string;
  api_key_encrypted: string;
  key_preview: string;
  trigger_mode: TriggerMode;
  target_resource: string;
  schedule_minutes: number;
  is_active: boolean;
  notify_on_success: boolean;
  notify_on_error: boolean;
  latency_threshold_ms: number;
  color_tag: string;
  webhook_secret: string;
  metrics_rpc_name?: string;
  database_limit_mb?: number;
  next_run_at: string | null;
}): Promise<ProjectPublic> {
  const supabase = getClient();
  const now = new Date().toISOString();
  const payload = {
    ...input,
    app_page_url: input.app_page_url ?? '',
    metrics_rpc_name: input.metrics_rpc_name ?? 'supapulse_get_project_metrics',
    database_limit_mb: input.database_limit_mb ?? 500,
    created_at: now,
    updated_at: now,
  };
  let { error } = await supabase.from('supapulse_projects').insert(payload);
  if (isMissingExtendedProjectColumn(error)) {
    const hasCustomExtended =
      Boolean(payload.app_page_url) ||
      payload.metrics_rpc_name !== 'supapulse_get_project_metrics' ||
      payload.database_limit_mb !== 500;
    if (!hasCustomExtended) {
      const {
        app_page_url: _p,
        metrics_rpc_name: _r,
        database_limit_mb: _l,
        ...legacyPayload
      } = payload;
      const retry = await supabase.from('supapulse_projects').insert(legacyPayload);
      error = retry.error;
    } else {
      throw new Error(
        `ตาราง supapulse_projects ใน Supabase ยังไม่มีคอลัมน์ใหม่สำหรับเก็บข้อมูล กรุณารันคำสั่ง SQL: ${EXTENDED_PROJECT_SCHEMA_SQL}`
      );
    }
  }
  if (error) throw new Error(error.message);
  return (await getProjectPublicById(input.id))!;
}

export async function updateProjectRecord(
  id: string,
  updates: Partial<{
    project_name: string;
    operation_desc: string;
    project_email: string;
    app_page_url: string;
    supabase_url: string;
    api_key_encrypted: string;
    key_preview: string;
    trigger_mode: TriggerMode;
    target_resource: string;
    schedule_minutes: number;
    is_active: boolean;
    notify_on_success: boolean;
    notify_on_error: boolean;
    latency_threshold_ms: number;
    color_tag: string;
    webhook_secret: string;
    metrics_rpc_name: string;
    database_limit_mb: number;
    next_run_at: string | null;
  }>
): Promise<ProjectPublic | null> {
  const supabase = getClient();
  let { error } = await supabase
    .from('supapulse_projects')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id);
  if (isMissingExtendedProjectColumn(error)) {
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
      const retry = await supabase
        .from('supapulse_projects')
        .update({ ...legacyUpdates, updated_at: new Date().toISOString() })
        .eq('id', id);
      error = retry.error;
    } else {
      throw new Error(
        `ตาราง supapulse_projects ใน Supabase ยังไม่มีคอลัมน์ใหม่สำหรับเก็บข้อมูล กรุณารันคำสั่ง SQL: ${EXTENDED_PROJECT_SCHEMA_SQL}`
      );
    }
  }
  if (error) throw new Error(error.message);
  return getProjectPublicById(id);
}

export async function updateProjectMetricsSnapshot(
  id: string,
  snapshot: {
    database_size_mb: number | null;
    monthly_active_users: number | null;
    file_storage_mb: number | null;
    rpc_installed: boolean;
    fetched_at: string;
  }
): Promise<void> {
  const supabase = getClient();
  const payload: Record<string, unknown> = {
    last_mau_count: snapshot.monthly_active_users,
    last_storage_mb: snapshot.file_storage_mb,
    metrics_rpc_installed: snapshot.rpc_installed,
    metrics_updated_at: snapshot.fetched_at,
  };
  if (snapshot.database_size_mb !== null) {
    payload.last_db_size_mb = snapshot.database_size_mb;
  }
  await supabase.from('supapulse_projects').update(payload).eq('id', id);
}

export async function updateProjectExecutionStatus(
  id: string,
  status: LogStatus,
  latencyMs: number,
  triggeredAt: string,
  nextRunAt: string | null
): Promise<void> {
  const supabase = getClient();
  await supabase
    .from('supapulse_projects')
    .update({
      last_triggered_at: triggeredAt,
      last_status: status,
      last_latency_ms: latencyMs,
      next_run_at: nextRunAt,
      updated_at: triggeredAt,
    })
    .eq('id', id);
}

export async function deleteProjectRecord(id: string): Promise<boolean> {
  const supabase = getClient();
  const { error } = await supabase.from('supapulse_projects').delete().eq('id', id);
  return !error;
}

export async function getDueScheduledProjects(nowIso: string): Promise<ProjectRecord[]> {
  const supabase = getClient();
  const { data } = await supabase
    .from('supapulse_projects')
    .select('*')
    .eq('is_active', true)
    .gt('schedule_minutes', 0)
    .or(`next_run_at.is.null,next_run_at.lte.${nowIso}`);
  return (data as ProjectRecord[]) ?? [];
}

export async function insertTriggerLog(log: TriggerLogRecord): Promise<TriggerLogRecord> {
  const supabase = getClient();
  const { error } = await supabase.from('supapulse_trigger_logs').insert(log);
  if (error) throw new Error(error.message);
  return log;
}

export async function listTriggerLogs(filters: {
  projectId?: string;
  status?: string;
  source?: string;
  date?: string;
  search?: string;
  limit?: number;
}): Promise<TriggerLogRecord[]> {
  const supabase = getClient();
  let query = supabase
    .from('supapulse_trigger_logs')
    .select('*')
    .order('triggered_at', { ascending: false })
    .limit(Math.min(Math.max(Number(filters.limit ?? 150), 1), 500));

  if (filters.projectId && filters.projectId !== 'all') {
    query = query.eq('project_id', filters.projectId);
  }
  if (filters.status && filters.status !== 'all') {
    query = query.eq('status', filters.status);
  }
  if (filters.source && filters.source !== 'all') {
    query = query.eq('trigger_source', filters.source);
  }
  if (filters.date) {
    query = query
      .gte('triggered_at', `${filters.date}T00:00:00.000Z`)
      .lte('triggered_at', `${filters.date}T23:59:59.999Z`);
  }

  const { data, error } = await query;
  if (error) throw new Error(error.message);

  let rows = (data ?? []).map((r) => ({
    id: String(r.id),
    project_id: String(r.project_id),
    project_name: String(r.project_name),
    color_tag: String(r.color_tag),
    trigger_source: r.trigger_source as TriggerSource,
    trigger_mode: r.trigger_mode as TriggerMode,
    status: r.status as LogStatus,
    http_status: r.http_status !== null && r.http_status !== undefined ? Number(r.http_status) : null,
    latency_ms: Number(r.latency_ms),
    response_summary: String(r.response_summary ?? ''),
    error_message: r.error_message ? String(r.error_message) : null,
    triggered_at: String(r.triggered_at),
  }));

  if (filters.search && filters.search.trim()) {
    const q = filters.search.trim().toLowerCase();
    rows = rows.filter((l) =>
      `${l.project_name} ${l.response_summary} ${l.error_message ?? ''}`.toLowerCase().includes(q)
    );
  }

  return rows;
}

export async function getAnalyticsDaily(days: number): Promise<{
  days: Array<{
    date: string;
    total: number;
    success: number;
    warning: number;
    error: number;
    avgLatencyMs: number;
    byProject: Array<{
      projectId: string;
      projectName: string;
      colorTag: string;
      count: number;
      errors: number;
    }>;
  }>;
  summary: {
    totalTriggers: number;
    successRate: number;
    avgLatencyMs: number;
    activeProjects: number;
    totalProjects: number;
    unreadNotifications: number;
  };
}> {
  const supabase = getClient();
  const safeDays = Math.min(Math.max(days, 3), 30);
  const now = new Date();
  const dateList: string[] = [];
  for (let i = safeDays - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setUTCDate(now.getUTCDate() - i);
    dateList.push(d.toISOString().slice(0, 10));
  }
  const startIso = `${dateList[0]}T00:00:00.000Z`;

  const [
    { data: windowLogs },
    { data: allLogs },
    { data: allProjects },
    { count: unreadCount },
  ] = await Promise.all([
    supabase
      .from('supapulse_trigger_logs')
      .select('triggered_at, project_id, project_name, color_tag, status, latency_ms')
      .gte('triggered_at', startIso)
      .order('triggered_at', { ascending: true }),
    supabase.from('supapulse_trigger_logs').select('status, latency_ms'),
    supabase.from('supapulse_projects').select('id, is_active'),
    supabase
      .from('supapulse_notifications')
      .select('id', { count: 'exact', head: true })
      .eq('is_read', false),
  ]);

  const dayMap = new Map<
    string,
    {
      total: number;
      success: number;
      warning: number;
      error: number;
      latencySum: number;
      projects: Map<string, { projectId: string; projectName: string; colorTag: string; count: number; errors: number }>;
    }
  >();

  for (const date of dateList) {
    dayMap.set(date, {
      total: 0,
      success: 0,
      warning: 0,
      error: 0,
      latencySum: 0,
      projects: new Map(),
    });
  }

  for (const row of windowLogs ?? []) {
    const day = String(row.triggered_at).slice(0, 10);
    const bucket = dayMap.get(day);
    if (!bucket) continue;
    const status = String(row.status) as LogStatus;
    const latency = Number(row.latency_ms ?? 0);
    const pid = String(row.project_id);
    const pname = String(row.project_name);
    const pcolor = String(row.color_tag);

    bucket.total += 1;
    bucket.latencySum += latency;
    if (status === 'success') bucket.success += 1;
    else if (status === 'warning') bucket.warning += 1;
    else bucket.error += 1;

    const existingProj = bucket.projects.get(pid) ?? {
      projectId: pid,
      projectName: pname,
      colorTag: pcolor,
      count: 0,
      errors: 0,
    };
    existingProj.count += 1;
    if (status === 'error') existingProj.errors += 1;
    bucket.projects.set(pid, existingProj);
  }

  const daysResult = dateList.map((date) => {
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

  const allLogsList = allLogs ?? [];
  const totalTriggers = allLogsList.length;
  const okCount = allLogsList.filter((l) => l.status === 'success' || l.status === 'warning').length;
  const latSum = allLogsList.reduce((acc, l) => acc + Number(l.latency_ms ?? 0), 0);

  const projList = allProjects ?? [];
  const activeProjects = projList.filter((p) => Boolean(p.is_active)).length;

  return {
    days: daysResult,
    summary: {
      totalTriggers,
      successRate: totalTriggers > 0 ? Math.round((okCount / totalTriggers) * 1000) / 10 : 100,
      avgLatencyMs: totalTriggers > 0 ? Math.round(latSum / totalTriggers) : 0,
      activeProjects,
      totalProjects: projList.length,
      unreadNotifications: Number(unreadCount ?? 0),
    },
  };
}

export async function insertNotification(
  item: Omit<NotificationRecord, 'is_read'> & { is_read?: boolean }
): Promise<NotificationRecord> {
  const supabase = getClient();
  const row = {
    ...item,
    is_read: Boolean(item.is_read),
  };
  await supabase.from('supapulse_notifications').insert(row);
  return row;
}

export async function listNotifications(limit = 80): Promise<NotificationRecord[]> {
  const supabase = getClient();
  const { data } = await supabase
    .from('supapulse_notifications')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 200));

  return (data ?? []).map((r) => ({
    id: String(r.id),
    project_id: r.project_id ? String(r.project_id) : null,
    project_name: String(r.project_name),
    severity: r.severity as NotificationSeverity,
    title: String(r.title),
    message: String(r.message),
    channel: String(r.channel),
    is_read: Boolean(r.is_read),
    created_at: String(r.created_at),
  }));
}

export async function markNotificationRead(id: string): Promise<void> {
  const supabase = getClient();
  await supabase.from('supapulse_notifications').update({ is_read: true }).eq('id', id);
}

export async function markAllNotificationsRead(): Promise<void> {
  const supabase = getClient();
  await supabase.from('supapulse_notifications').update({ is_read: true }).eq('is_read', false);
}

export async function clearOldNotifications(): Promise<void> {
  const supabase = getClient();
  await supabase.from('supapulse_notifications').delete().neq('id', '');
}

export async function getNotificationSettings(): Promise<NotificationSettings> {
  const supabase = getClient();
  await ensureDefaultSettingsRow();
  const { data } = await supabase.from('supapulse_settings').select('*').eq('id', 1).maybeSingle();
  return {
    realtime_toast: data ? Boolean(data.realtime_toast) : true,
    sound_enabled: data ? Boolean(data.sound_enabled) : true,
    browser_push: data ? Boolean(data.browser_push) : false,
    email_alert_enabled: data ? Boolean(data.email_alert_enabled) : true,
    default_alert_email: data ? String(data.default_alert_email ?? '') : '',
    webhook_forward_url: data ? String(data.webhook_forward_url ?? '') : '',
    updated_at: data ? String(data.updated_at) : new Date().toISOString(),
  };
}

export async function updateNotificationSettings(
  updates: Partial<NotificationSettings>
): Promise<NotificationSettings> {
  const current = await getNotificationSettings();
  const now = new Date().toISOString();
  const next: NotificationSettings = {
    realtime_toast: updates.realtime_toast ?? current.realtime_toast,
    sound_enabled: updates.sound_enabled ?? current.sound_enabled,
    browser_push: updates.browser_push ?? current.browser_push,
    email_alert_enabled: updates.email_alert_enabled ?? current.email_alert_enabled,
    default_alert_email: updates.default_alert_email ?? current.default_alert_email,
    webhook_forward_url: updates.webhook_forward_url ?? current.webhook_forward_url,
    updated_at: now,
  };
  const supabase = getClient();
  await supabase.from('supapulse_settings').upsert({ id: 1, ...next });
  return next;
}

export async function countUsers(): Promise<number> {
  const supabase = getClient();
  const { count, error } = await supabase
    .from('app_users')
    .select('id', { count: 'exact', head: true });
  if (error) throw new Error(error.message);
  return Number(count ?? 0);
}

export async function getUserByUsername(username: string): Promise<AppUserRecord | null> {
  const clean = username.trim();
  if (!clean) return null;
  const escaped = clean.replace(/[\\%_]/g, '\\$&');
  const supabase = getClient();
  const { data, error } = await supabase
    .from('app_users')
    .select('*')
    .ilike('username', escaped)
    .limit(5);
  if (error || !data || data.length === 0) return null;
  const exact = (data as AppUserRecord[]).find(
    (u) => u.username.trim().toLowerCase() === clean.toLowerCase()
  );
  return exact ?? null;
}

export async function listUsersPublic(): Promise<AppUserPublic[]> {
  const supabase = getClient();
  const { data, error } = await supabase
    .from('app_users')
    .select('id, username, role, last_login_at, created_at')
    .order('created_at', { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({
    id: String(r.id),
    username: String(r.username),
    role: r.role === 'operator' ? 'operator' : 'admin',
    supabase_synced: true,
    last_login_at: r.last_login_at ? String(r.last_login_at) : null,
    created_at: String(r.created_at),
  }));
}

export async function createUserRecord(input: {
  id: string;
  username: string;
  password_hash: string;
  role: 'admin' | 'operator';
}): Promise<AppUserRecord> {
  const supabase = getClient();
  const now = new Date().toISOString();
  const { error } = await supabase.from('app_users').insert({
    id: input.id,
    username: input.username.trim(),
    password_hash: input.password_hash,
    role: input.role,
    last_login_at: null,
    created_at: now,
  });
  if (error) throw new Error(error.message);
  return (await getUserByUsername(input.username))!;
}

export async function updateUserPasswordHash(
  userId: string,
  newPasswordHash: string
): Promise<AppUserRecord | null> {
  const supabase = getClient();
  const { error } = await supabase
    .from('app_users')
    .update({ password_hash: newPasswordHash })
    .eq('id', userId);
  if (error) throw new Error(error.message);
  const { data } = await supabase.from('app_users').select('*').eq('id', userId).maybeSingle();
  return (data as AppUserRecord | null) ?? null;
}

export async function updateUserLastLogin(userId: string, timestamp: string): Promise<void> {
  const supabase = getClient();
  await supabase.from('app_users').update({ last_login_at: timestamp }).eq('id', userId);
}

export async function insertAuthLog(log: AuthLogRecord): Promise<AuthLogRecord> {
  const supabase = getClient();
  await supabase.from('app_auth_logs').insert(log);
  return log;
}

export async function listAuthLogs(limit = 120): Promise<AuthLogRecord[]> {
  const supabase = getClient();
  const { data, error } = await supabase
    .from('app_auth_logs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 300));
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({
    id: String(r.id),
    username: String(r.username),
    action: String(r.action),
    status: r.status === 'error' ? 'error' : 'success',
    detail: String(r.detail ?? ''),
    ip_address: String(r.ip_address ?? ''),
    user_agent: String(r.user_agent ?? ''),
    created_at: String(r.created_at),
  }));
}
