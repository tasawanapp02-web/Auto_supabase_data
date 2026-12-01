import { useState, type FormEvent } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Database,
  GitBranch,
  KeyRound,
  Loader2,
  RefreshCw,
  Server,
  ShieldAlert,
} from 'lucide-react';
import {
  apiFetch,
  getActiveClientMode,
  getRemoteServerUrl,
  isStaticHostMode,
  setRemoteServerUrl,
  testRemoteServerConnection,
} from '../lib/clientApi';
import type { SupabaseSchemaDiagnostics } from '../types';

interface SupabaseSetupGateProps {
  diagnostics: SupabaseSchemaDiagnostics;
  authToken?: string;
  onDiagnosticsUpdated: (next: SupabaseSchemaDiagnostics) => void;
  onRecheck: () => Promise<void>;
  onBackToLogin?: () => void;
  backButtonLabel?: string;
}

export const COMPLETE_SUPABASE_SCHEMA_SQL = `-- SupaPulse Complete Schema + Grants + pg_net Triggers for Supabase
-- รันสคริปต์นี้ทั้งหมดใน Supabase Dashboard -> SQL Editor

CREATE EXTENSION IF NOT EXISTS pg_net;

CREATE TABLE IF NOT EXISTS public.supapulse_projects (
  id TEXT PRIMARY KEY,
  project_name TEXT NOT NULL,
  operation_desc TEXT NOT NULL,
  project_email TEXT NOT NULL,
  app_page_url TEXT NOT NULL DEFAULT '',
  supabase_url TEXT NOT NULL,
  api_key_encrypted TEXT NOT NULL,
  key_preview TEXT NOT NULL,
  trigger_mode TEXT NOT NULL DEFAULT 'rest_heartbeat',
  target_resource TEXT NOT NULL DEFAULT '',
  schedule_minutes INTEGER NOT NULL DEFAULT 360,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  notify_on_success BOOLEAN NOT NULL DEFAULT TRUE,
  notify_on_error BOOLEAN NOT NULL DEFAULT TRUE,
  latency_threshold_ms INTEGER NOT NULL DEFAULT 2500,
  color_tag TEXT NOT NULL DEFAULT '#10B981',
  webhook_secret TEXT NOT NULL,
  metrics_rpc_name TEXT NOT NULL DEFAULT 'supapulse_get_project_metrics',
  database_limit_mb INTEGER NOT NULL DEFAULT 500,
  last_db_size_mb DOUBLE PRECISION,
  last_mau_count INTEGER,
  last_storage_mb DOUBLE PRECISION,
  metrics_rpc_installed BOOLEAN NOT NULL DEFAULT FALSE,
  metrics_updated_at TIMESTAMPTZ,
  last_triggered_at TIMESTAMPTZ,
  last_status TEXT,
  last_latency_ms INTEGER,
  next_run_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.supapulse_projects
  ADD COLUMN IF NOT EXISTS app_page_url TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS metrics_rpc_name TEXT NOT NULL DEFAULT 'supapulse_get_project_metrics',
  ADD COLUMN IF NOT EXISTS database_limit_mb INTEGER NOT NULL DEFAULT 500,
  ADD COLUMN IF NOT EXISTS last_db_size_mb DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS last_mau_count INTEGER,
  ADD COLUMN IF NOT EXISTS last_storage_mb DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS metrics_rpc_installed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS metrics_updated_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.supapulse_trigger_logs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES public.supapulse_projects(id) ON DELETE CASCADE,
  project_name TEXT NOT NULL,
  color_tag TEXT NOT NULL DEFAULT '#10B981',
  trigger_source TEXT NOT NULL,
  trigger_mode TEXT NOT NULL,
  status TEXT NOT NULL,
  http_status INTEGER,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  response_summary TEXT NOT NULL DEFAULT '',
  error_message TEXT,
  triggered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_supapulse_logs_triggered ON public.supapulse_trigger_logs(triggered_at DESC);
CREATE INDEX IF NOT EXISTS idx_supapulse_logs_project ON public.supapulse_trigger_logs(project_id);

CREATE TABLE IF NOT EXISTS public.supapulse_notifications (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  project_name TEXT NOT NULL,
  severity TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'realtime',
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_supapulse_notif_created ON public.supapulse_notifications(created_at DESC);

CREATE TABLE IF NOT EXISTS public.supapulse_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  realtime_toast BOOLEAN NOT NULL DEFAULT TRUE,
  sound_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  browser_push BOOLEAN NOT NULL DEFAULT FALSE,
  email_alert_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  default_alert_email TEXT NOT NULL DEFAULT '',
  webhook_forward_url TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.supapulse_heartbeats (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_name TEXT NOT NULL DEFAULT 'Primary Supabase',
  source TEXT NOT NULL DEFAULT 'auto_schedule',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  triggered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.app_users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.app_auth_logs (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  action TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_app_auth_logs_created ON public.app_auth_logs(created_at DESC);

-- มอบสิทธิ์ให้ service_role และ postgres เข้าถึงทุกตารางใน schema public (แก้ error 42501)
GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO postgres, service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO postgres, service_role;
GRANT ALL PRIVILEGES ON ALL ROUTINES IN SCHEMA public TO postgres, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO postgres, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres, service_role;
GRANT SELECT, INSERT, UPDATE ON public.supapulse_heartbeats TO anon, authenticated;

ALTER TABLE public.supapulse_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supapulse_trigger_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supapulse_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supapulse_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supapulse_heartbeats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_auth_logs ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'supapulse_heartbeats' AND policyname = 'Allow service and anon heartbeat') THEN
    CREATE POLICY "Allow service and anon heartbeat" ON public.supapulse_heartbeats FOR ALL USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'supapulse_projects' AND policyname = 'Service role full access projects') THEN
    CREATE POLICY "Service role full access projects" ON public.supapulse_projects FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'supapulse_trigger_logs' AND policyname = 'Service role full access logs') THEN
    CREATE POLICY "Service role full access logs" ON public.supapulse_trigger_logs FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'supapulse_notifications' AND policyname = 'Service role full access notifications') THEN
    CREATE POLICY "Service role full access notifications" ON public.supapulse_notifications FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'supapulse_settings' AND policyname = 'Service role full access settings') THEN
    CREATE POLICY "Service role full access settings" ON public.supapulse_settings FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'app_users' AND policyname = 'Service role full access app_users') THEN
    CREATE POLICY "Service role full access app_users" ON public.app_users FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'app_auth_logs' AND policyname = 'Service role full access app_auth_logs') THEN
    CREATE POLICY "Service role full access app_auth_logs" ON public.app_auth_logs FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.supapulse_get_project_metrics()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, storage
AS $$
DECLARE
  db_bytes BIGINT := 0;
  mau_count BIGINT := 0;
  storage_bytes BIGINT := 0;
BEGIN
  SELECT COALESCE(pg_database_size(current_database()), 0) INTO db_bytes;
  BEGIN
    SELECT COUNT(*) INTO mau_count FROM auth.users WHERE last_sign_in_at >= date_trunc('month', NOW());
  EXCEPTION WHEN OTHERS THEN
    mau_count := 0;
  END;
  BEGIN
    SELECT COALESCE(SUM((metadata->>'size')::bigint), 0) INTO storage_bytes FROM storage.objects;
  EXCEPTION WHEN OTHERS THEN
    storage_bytes := 0;
  END;
  RETURN jsonb_build_object(
    'db_size_bytes', db_bytes,
    'monthly_active_users', mau_count,
    'storage_bytes', storage_bytes,
    'collected_at', NOW()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.supapulse_get_project_metrics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.supapulse_get_project_metrics() TO service_role;
NOTIFY pgrst, 'reload schema';`;

export const FIX_PERMISSION_42501_SQL = `-- แก้ไข Error 42501: ให้สิทธิ์ postgres และ service_role อ่าน/เขียนตารางทั้งหมดของ SupaPulse
GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO postgres, service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO postgres, service_role;
GRANT ALL PRIVILEGES ON ALL ROUTINES IN SCHEMA public TO postgres, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO postgres, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres, service_role;
GRANT SELECT, INSERT, UPDATE ON public.supapulse_heartbeats TO anon, authenticated;

DO $$
DECLARE
  t TEXT;
  tables TEXT[] := ARRAY[
    'supapulse_projects',
    'supapulse_trigger_logs',
    'supapulse_notifications',
    'supapulse_settings',
    'app_users',
    'app_auth_logs',
    'supapulse_heartbeats'
  ];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('DROP POLICY IF EXISTS "Service role full access %s" ON public.%I', t, t);
      EXECUTE format('CREATE POLICY "Service role full access %s" ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)', t, t);
    END IF;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';`;

export function SupabaseSetupGate({
  diagnostics,
  authToken,
  onDiagnosticsUpdated,
  onRecheck,
  onBackToLogin,
  backButtonLabel,
}: SupabaseSetupGateProps) {
  const [supabaseUrl, setSupabaseUrl] = useState(diagnostics.supabaseUrl ?? '');
  const [secretKey, setSecretKey] = useState('');
  const [editingConnection, setEditingConnection] = useState(!diagnostics.configured);
  const [submitting, setSubmitting] = useState(false);
  const [testingRemote, setTestingRemote] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [copiedSql, setCopiedSql] = useState<'full' | '42501' | ''>('');
  const [sqlViewMode, setSqlViewMode] = useState<'auto' | 'full' | '42501'>('auto');
  const [remoteUrlInput, setRemoteUrlInput] = useState(() => getRemoteServerUrl());
  const activeMode = getActiveClientMode();
  const staticHost = isStaticHostMode();
  const isRemoteOrStatic = staticHost || activeMode === 'remote_server' || Boolean(remoteUrlInput);
  const [showRemoteBox, setShowRemoteBox] = useState(() => staticHost || activeMode === 'remote_server');

  const preferFix42501 =
    sqlViewMode === '42501' ||
    (sqlViewMode === 'auto' &&
      diagnostics.missingTables.length === 0 &&
      diagnostics.permissionErrors.length > 0);
  const activeSqlText = preferFix42501 ? FIX_PERMISSION_42501_SQL : COMPLETE_SUPABASE_SCHEMA_SQL;

  async function handleConnectRemoteServer(e: FormEvent) {
    e.preventDefault();
    setErrorMsg('');
    const trimmed = remoteUrlInput.trim();
    if (!trimmed) {
      setRemoteServerUrl('');
      await handleRecheckClick();
      return;
    }

    setTestingRemote(true);
    try {
      const check = await testRemoteServerConnection(trimmed);
      if (!check.ok) {
        setErrorMsg(check.error);
        return;
      }
      setRemoteServerUrl(check.normalizedUrl);
      setRemoteUrlInput(check.normalizedUrl);
      onDiagnosticsUpdated(check.diagnostics);
      await onRecheck();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'ไม่สามารถเชื่อมต่อ SupaPulse Backend Server ได้'
      );
    } finally {
      setTestingRemote(false);
    }
  }

  async function handleClearRemoteServer() {
    setErrorMsg('');
    setRemoteServerUrl('');
    setRemoteUrlInput('');
    await handleRecheckClick();
  }

  async function handleConnect(e: FormEvent) {
    e.preventDefault();
    setErrorMsg('');
    setSubmitting(true);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }
      const res = await apiFetch('/api/system/connect-supabase', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          supabase_url: supabaseUrl.trim(),
          secret_key: secretKey.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'ไม่สามารถเชื่อมต่อ Supabase ได้');
        return;
      }
      setEditingConnection(false);
      onDiagnosticsUpdated(data as SupabaseSchemaDiagnostics);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'ไม่สามารถติดต่อเซิร์ฟเวอร์ได้');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRecheckClick() {
    setRechecking(true);
    setErrorMsg('');
    try {
      await onRecheck();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'ไม่สามารถตรวจสอบการเชื่อมต่อได้');
    } finally {
      setRechecking(false);
    }
  }

  async function handleCopySql(kind: 'full' | '42501') {
    await navigator.clipboard.writeText(
      kind === '42501' ? FIX_PERMISSION_42501_SQL : COMPLETE_SUPABASE_SCHEMA_SQL
    );
    setCopiedSql(kind);
    setTimeout(() => setCopiedSql(''), 1800);
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center items-center px-4 py-10">
      <div className="w-full max-w-3xl bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-5 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-xs shrink-0">
              <Activity className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-900">
                SupaPulse · เชื่อมต่อฐานข้อมูล Supabase 100%
              </h1>
              <p className="text-xs text-slate-500">
                ระบบใช้ฐานข้อมูลบน Supabase เท่านั้นในการเก็บโปรเจค, Log, ผู้ใช้งาน และแจ้งเตือน
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onBackToLogin && (
              <button
                type="button"
                onClick={onBackToLogin}
                className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                {backButtonLabel || 'กลับหน้า Login'}
              </button>
            )}
            {diagnostics.configured && !diagnostics.envConfigured && (
              <button
                type="button"
                onClick={() => setEditingConnection((v) => !v)}
                className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                {editingConnection ? 'ซ่อนฟอร์มตั้งค่า Key' : 'เปลี่ยน URL / Secret Key'}
              </button>
            )}
          </div>
        </div>

        {errorMsg && (
          <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
            <span>{errorMsg}</span>
          </div>
        )}

        {isRemoteOrStatic && (
          <div className="rounded-2xl border border-slate-200 bg-slate-50/80 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 font-semibold text-slate-800">
                <Server className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>
                  วิธีที่ 1 (แนะนำสำหรับ GitHub Pages): เชื่อมต่อผ่าน SupaPulse Backend Server URL
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowRemoteBox((v) => !v)}
                className="font-medium text-sky-700 hover:text-sky-800"
              >
                {showRemoteBox ? 'ซ่อน' : 'ตั้งค่า Server URL'}
              </button>
            </div>

            {showRemoteBox && (
              <div className="space-y-2.5 pt-1">
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  ระบุ URL ของเซิร์ฟเวอร์ SupaPulse ที่เปิดสาธารณะ (เช่น Cloud Run URL) เพื่อให้ GitHub Pages
                  ใช้บัญชีผู้ใช้และการเชื่อมต่อ Supabase เดียวกันโดยไม่ต้องใส่ Secret Key บนเบราว์เซอร์
                </p>
                <form onSubmit={(e) => void handleConnectRemoteServer(e)} className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="url"
                    value={remoteUrlInput}
                    onChange={(e) => setRemoteUrlInput(e.target.value)}
                    placeholder="https://your-supapulse-server.run.app"
                    className="flex-1 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={testingRemote}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {testingRemote && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    เชื่อมต่อ Server
                  </button>
                  {activeMode === 'remote_server' && (
                    <button
                      type="button"
                      onClick={() => void handleClearRemoteServer()}
                      className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
                    >
                      สลับไปเชื่อมต่อตรง
                    </button>
                  )}
                </form>
              </div>
            )}
          </div>
        )}

        {(!diagnostics.configured || editingConnection) && (
          <form onSubmit={handleConnect} className="space-y-4">
            <div className="rounded-xl border border-sky-200 bg-sky-50/70 px-4 py-3 text-xs text-sky-900 leading-relaxed">
              {staticHost ? (
                <>
                  <span className="font-semibold">วิธีที่ 2: เชื่อมต่อ Supabase โดยตรงจากเบราว์เซอร์</span>{' '}
                  ต้องใช้ <code className="font-mono font-semibold">SUPABASE_URL</code> และ{' '}
                  <code className="font-mono font-semibold">Legacy service_role JWT (eyJ...)</code>{' '}
                  (คีย์ <code className="font-mono">sb_secret_</code> จะถูก Supabase บล็อกเมื่อเรียกจากเบราว์เซอร์
                  และคีย์ <code className="font-mono">anon</code> ไม่สามารถอ่านตารางผู้ใช้ที่เปิด RLS ได้)
                </>
              ) : (
                <>
                  ระบุ URL และ Secret Key (<code className="font-mono">sb_secret_...</code> หรือ{' '}
                  <code className="font-mono">service_role</code>) ของโปรเจค Supabase หลัก
                  และแนะนำให้เพิ่มค่า <code className="font-mono">SUPABASE_URL</code> กับ{' '}
                  <code className="font-mono">SUPABASE_SECRET_KEY</code> ใน{' '}
                  <span className="font-semibold">Settings → Secrets</span> เพื่อให้คงอยู่ถาวรหลังรีสตาร์ท
                </>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Supabase Project URL (SUPABASE_URL)
                </label>
                <div className="relative">
                  <Database className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="url"
                    required
                    value={supabaseUrl}
                    onChange={(e) => setSupabaseUrl(e.target.value)}
                    placeholder="https://your-project.supabase.co"
                    className="w-full rounded-xl border border-slate-200 pl-10 pr-3.5 py-2.5 text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  {staticHost
                    ? 'Supabase Legacy service_role JWT (eyJ...)'
                    : 'Supabase Secret Key (SUPABASE_SECRET_KEY)'}
                </label>
                <div className="relative">
                  <KeyRound className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    required
                    value={secretKey}
                    onChange={(e) => setSecretKey(e.target.value)}
                    placeholder={
                      staticHost
                        ? 'eyJhbGciOi... (Legacy service_role JWT)'
                        : 'sb_secret_... หรือ eyJ... (service_role)'
                    }
                    className="w-full rounded-xl border border-slate-200 pl-10 pr-3.5 py-2.5 text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              เชื่อมต่อและตรวจสอบตารางบน Supabase
            </button>
          </form>
        )}

        {diagnostics.configured && !diagnostics.ready && (
          <div className="space-y-4">
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-bold text-amber-900">
                <ShieldAlert className="h-4 w-4 text-amber-700 shrink-0" />
                <span>
                  เชื่อมต่อ {diagnostics.supabaseUrl} ได้แล้ว แต่โครงสร้างหรือสิทธิ์ตารางยังไม่ครบ
                </span>
              </div>

              {diagnostics.missingTables.length > 0 && (
                <div className="text-xs text-amber-900">
                  <span className="font-semibold">ยังไม่มีตารางใน Supabase:</span>{' '}
                  <span className="font-mono">{diagnostics.missingTables.join(', ')}</span>
                </div>
              )}

              {diagnostics.permissionErrors.length > 0 && (
                <div className="space-y-1.5 text-xs text-rose-800">
                  <div>
                    <span className="font-semibold">
                      ยังไม่ได้ให้สิทธิ์ service_role อ่าน/เขียนตาราง (Error 42501):
                    </span>{' '}
                    <span className="font-mono">{diagnostics.permissionErrors.join(', ')}</span>
                  </div>
                  <p className="text-[11px] text-rose-700 leading-relaxed">
                    ตรวจสอบให้แน่ใจว่า: 1) คีย์ที่ใช้คือ{' '}
                    <span className="font-semibold">Secret Key (sb_secret_... หรือ service_role JWT)</span>{' '}
                    ไม่ใช่ anon/publishable key และ 2) รันคำสั่ง <code className="font-mono">GRANT</code>{' '}
                    ด้านล่างใน Supabase SQL Editor แล้ว
                  </p>
                </div>
              )}

              {diagnostics.errorDetail && (
                <div className="text-xs text-rose-800 font-mono break-words">{diagnostics.errorDetail}</div>
              )}
            </div>

            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-xs font-semibold text-slate-800">
                    {preferFix42501
                      ? 'คำสั่ง SQL แก้สิทธิ์ Error 42501 (รันใน Supabase SQL Editor)'
                      : 'คัดลอกคำสั่ง SQL ด้านล่างไปรันใน Supabase Dashboard → SQL Editor แล้วกดปุ่มตรวจสอบอีกครั้ง'}
                  </p>
                  {diagnostics.permissionErrors.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSqlViewMode(preferFix42501 ? 'full' : '42501')}
                      className="text-[11px] font-semibold text-sky-700 hover:text-sky-800 underline"
                    >
                      {preferFix42501 ? 'ดู SQL สร้างตารางทั้งหมด' : 'ดูเฉพาะ SQL แก้ Error 42501'}
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {diagnostics.permissionErrors.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleCopySql('42501')}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap"
                    >
                      {copiedSql === '42501' ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                          คัดลอก SQL แก้ 42501 แล้ว
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          คัดลอก SQL แก้ 42501
                        </>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleCopySql('full')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    {copiedSql === 'full' ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                        คัดลอก SQL แล้ว
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        คัดลอก SQL ทั้งหมด
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleRecheckClick}
                    disabled={rechecking}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap"
                  >
                    {rechecking ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    ตรวจสอบการเชื่อมต่ออีกครั้ง
                  </button>
                </div>
              </div>

              <pre className="max-h-72 overflow-auto rounded-2xl bg-slate-950 text-slate-100 p-4 text-[11px] font-mono leading-relaxed">
                <code>{activeSqlText}</code>
              </pre>
            </div>
          </div>
        )}

        {diagnostics.configured && diagnostics.ready && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-bold text-emerald-950">
                      เชื่อมต่อฐานข้อมูล Supabase เรียบร้อยแล้ว
                    </div>
                    <div className="mt-0.5 text-xs font-mono text-emerald-800 break-all">
                      {diagnostics.supabaseUrl}
                    </div>
                  </div>
                </div>
                <span className="rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-emerald-800">
                  พบฐานข้อมูลที่เชื่อมต่อ {diagnostics.connectedProjectsCount ?? 1} โปรเจค
                  {typeof diagnostics.activeProjectsCount === 'number'
                    ? ` (เปิดอัตโนมัติ ${diagnostics.activeProjectsCount})`
                    : ''}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1 text-xs">
                <div className="rounded-xl border border-emerald-200/80 bg-white p-3">
                  <div className="font-semibold text-slate-900">1. ตาราง Supabase ครบ 7/7</div>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    พร้อมเก็บโปรเจค, Log, ผู้ใช้งาน และแจ้งเตือนเรียลไทม์
                  </p>
                </div>
                <div className="rounded-xl border border-emerald-200/80 bg-white p-3">
                  <div className="font-semibold text-slate-900">2. ป้องกัน Secret ก่อนขึ้น GitHub</div>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    ไฟล์ <code className="font-mono">.gitignore</code> ซ่อนไฟล์ <code className="font-mono">.env*</code> อัตโนมัติแล้ว
                  </p>
                </div>
                <div className="rounded-xl border border-emerald-200/80 bg-white p-3">
                  <div className="font-semibold text-slate-900 inline-flex items-center gap-1">
                    <GitBranch className="h-3.5 w-3.5 text-sky-600" />
                    3. GitHub Workflows พร้อมแล้ว
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    เพิ่ม <code className="font-mono">SUPABASE_URL</code> และ <code className="font-mono">SUPABASE_ANON_KEY</code> ใน GitHub Secrets
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={handleRecheckClick}
                disabled={rechecking}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {rechecking ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                ตรวจสอบสถานะอีกครั้ง
              </button>

              {onBackToLogin && (
                <button
                  type="button"
                  onClick={onBackToLogin}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
                >
                  <span>{backButtonLabel || 'ดำเนินการต่อ → เข้าสู่ระบบและดูฐานข้อมูล'}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
