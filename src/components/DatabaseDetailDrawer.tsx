import { useEffect, useState, type FormEvent } from 'react';
import {
  Check,
  Code2,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  HardDrive,
  KeyRound,
  Loader2,
  Mail,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  Webhook,
  X,
  Zap,
} from 'lucide-react';
import {
  formatScheduleLabel,
  formatThaiDateTime,
  STATUS_LABELS,
  TRIGGER_MODE_LABELS,
  type ProjectUsageMetrics,
  type SupabaseProject,
  type TriggerLog,
} from '../types';

interface DatabaseDetailDrawerProps {
  project: SupabaseProject | null;
  metrics?: ProjectUsageMetrics | null;
  metricsLoading?: boolean;
  logs: TriggerLog[];
  triggeringId: string | null;
  onClose: () => void;
  onRefreshMetrics: (projectId: string) => Promise<void>;
  onUpdateSecretKey: (projectId: string, secretKey: string) => Promise<void>;
  onSaveMetricsConfig: (
    projectId: string,
    config: { metrics_rpc_name: string; database_limit_mb: number }
  ) => Promise<void>;
  onTriggerNow: (id: string) => Promise<void>;
  onToggleActive: (project: SupabaseProject) => Promise<void>;
  onEdit: (project: SupabaseProject) => void;
  onDelete: (project: SupabaseProject) => Promise<void>;
  onRegenerateWebhookSecret: (projectId: string) => Promise<void>;
  onOpenSetupCode: (projectId: string, codeTab?: 'edge' | 'sql' | 'github') => void;
}

function buildMetricsRpcSql(rpcName: string): string {
  const cleanName = rpcName.trim() || 'supapulse_get_project_metrics';
  return `CREATE OR REPLACE FUNCTION public.${cleanName}()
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

REVOKE ALL ON FUNCTION public.${cleanName}() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.${cleanName}() TO service_role;`;
}

function DrawerQuotaRow({
  label,
  valueText,
  percent,
  note,
}: {
  label: string;
  valueText: string;
  percent: number | null;
  note?: string;
}) {
  const clamped = percent !== null ? Math.min(Math.max(percent, 0), 100) : 0;
  const barColor =
    clamped >= 85 ? 'bg-rose-500' : clamped >= 65 ? 'bg-amber-500' : 'bg-emerald-500';

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-slate-700">{label}</span>
        <span
          className={`font-mono tabular-nums font-semibold ${
            percent === null ? 'text-slate-400' : 'text-slate-900'
          }`}
        >
          {valueText}
        </span>
      </div>
      <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
        {percent !== null && (
          <div
            className={`h-full rounded-full transition-all duration-300 ${barColor}`}
            style={{ width: `${Math.max(clamped, clamped > 0 ? 3 : 0)}%` }}
          />
        )}
      </div>
      {note && <p className="text-[11px] text-slate-400">{note}</p>}
    </div>
  );
}

export function DatabaseDetailDrawer({
  project,
  metrics,
  metricsLoading,
  logs,
  triggeringId,
  onClose,
  onRefreshMetrics,
  onUpdateSecretKey,
  onSaveMetricsConfig,
  onTriggerNow,
  onToggleActive,
  onEdit,
  onDelete,
  onRegenerateWebhookSecret,
  onOpenSetupCode,
}: DatabaseDetailDrawerProps) {
  const [copiedField, setCopiedField] = useState<string>('');
  const [secretInput, setSecretInput] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [savingSecret, setSavingSecret] = useState(false);
  const [secretError, setSecretError] = useState('');
  const [showSqlPreview, setShowSqlPreview] = useState(false);
  const [rpcNameInput, setRpcNameInput] = useState(
    project?.metrics_rpc_name || 'supapulse_get_project_metrics'
  );
  const [dbLimitInput, setDbLimitInput] = useState(String(project?.database_limit_mb || 500));
  const [savingRpc, setSavingRpc] = useState(false);
  const [rpcError, setRpcError] = useState('');

  useEffect(() => {
    if (!project) return;
    setRpcNameInput(project.metrics_rpc_name || 'supapulse_get_project_metrics');
    setDbLimitInput(String(project.database_limit_mb || 500));
    setRpcError('');
  }, [project]);

  if (!project) return null;

  const metricsRpcSql = buildMetricsRpcSql(rpcNameInput);
  const effectiveDbSizeMb =
    metrics?.database_size_mb !== null && metrics?.database_size_mb !== undefined
      ? metrics.database_size_mb
      : project.last_db_size_mb;
  const effectiveDbLimitMb = metrics?.database_limit_mb ?? project.database_limit_mb ?? 500;

  const projectLogs = logs.filter((l) => l.project_id === project.id).slice(0, 10);
  const webhookUrl = `${window.location.origin}/api/webhooks/supabase/${project.id}`;
  const successRate =
    project.total_runs > 0
      ? Math.round((project.success_runs / project.total_runs) * 1000) / 10
      : 100;

  async function handleCopy(label: string, value: string) {
    await navigator.clipboard.writeText(value);
    setCopiedField(label);
    setTimeout(() => setCopiedField(''), 1800);
  }

  async function handleSaveSecret(e: FormEvent) {
    e.preventDefault();
    if (!project) return;
    const rawKey = secretInput.trim();
    setSecretError('');

    if (rawKey.length < 16) {
      setSecretError('กรุณากรอก Secret Key ให้ครบถ้วน');
      return;
    }
    if (rawKey.startsWith('sb_publishable_')) {
      setSecretError('คีย์นี้เป็น Publishable Key กรุณาใช้ Secret Key (sb_secret_... หรือ service_role)');
      return;
    }

    setSavingSecret(true);
    try {
      await onUpdateSecretKey(project.id, rawKey);
      setSecretInput('');
    } catch (err) {
      setSecretError(err instanceof Error ? err.message : 'บันทึก Secret Key ไม่สำเร็จ');
    } finally {
      setSavingSecret(false);
    }
  }

  async function handleSaveRpcConfig(e: FormEvent) {
    e.preventDefault();
    if (!project) return;
    const cleanRpc = rpcNameInput.trim() || 'supapulse_get_project_metrics';
    const limitMb = Math.max(50, Number(dbLimitInput) || 500);
    setRpcError('');

    if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(cleanRpc)) {
      setRpcError('ชื่อฟังก์ชัน SQL RPC ต้องประกอบด้วยตัวอักษรภาษาอังกฤษ ตัวเลข หรือ _ เท่านั้น');
      return;
    }

    setSavingRpc(true);
    try {
      await onSaveMetricsConfig(project.id, {
        metrics_rpc_name: cleanRpc,
        database_limit_mb: limitMb,
      });
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : 'บันทึกการตั้งค่า SQL RPC ไม่สำเร็จ');
    } finally {
      setSavingRpc(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/35 backdrop-blur-[1px]">
      <div className="fixed inset-0" onClick={onClose} aria-hidden="true" />
      <aside
        aria-label="รายละเอียดฐานข้อมูล Supabase"
        className="relative z-10 w-full max-w-xl h-full overflow-y-auto bg-white border-l border-slate-200 shadow-2xl flex flex-col"
      >
        <div className="sticky top-0 z-10 bg-white border-b border-slate-100 px-5 sm:px-6 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <span
              className="h-3.5 w-3.5 rounded-sm shrink-0"
              style={{ backgroundColor: project.color_tag }}
            />
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-bold text-slate-900 truncate">
                {project.project_name}
              </h2>
              <p className="text-xs text-slate-500 truncate">{project.operation_desc}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="ปิดแผงรายละเอียด"
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 sm:p-6 space-y-6 flex-1">
          {/* Action bar */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onTriggerNow(project.id)}
              disabled={triggeringId === project.id}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Zap className="h-4 w-4" />
              {triggeringId === project.id ? 'กำลังกระตุ้น...' : 'กระตุ้นทันที'}
            </button>

            <button
              type="button"
              onClick={() => onToggleActive(project)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              {project.is_active ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              {project.is_active ? 'หยุดชั่วคราว' : 'เปิดอัตโนมัติ'}
            </button>

            <button
              type="button"
              onClick={() => onEdit(project)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Edit3 className="h-4 w-4" />
              แก้ไข
            </button>

            <button
              type="button"
              onClick={() => onOpenSetupCode(project.id, 'edge')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2 text-sm font-medium text-sky-800 hover:bg-sky-100 whitespace-nowrap shrink-0"
            >
              <Code2 className="h-4 w-4" />
              โค้ด Edge & SQL
            </button>
          </div>

          {/* Key metrics strip */}
          <div className="grid grid-cols-3 gap-3 border-y border-slate-100 py-4">
            <div>
              <div className="text-xs text-slate-500">รอบทำงานทั้งหมด</div>
              <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
                {project.total_runs}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">อัตราความสำเร็จ</div>
              <div className="mt-1 text-xl font-bold font-mono tabular-nums text-emerald-700">
                {project.total_runs > 0 ? `${successRate}%` : '—'}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">ความหน่วงเฉลี่ย</div>
              <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
                {project.avg_latency_ms > 0 ? `${project.avg_latency_ms}ms` : '—'}
              </div>
            </div>
          </div>

          {/* 6-Quota Usage Breakdown */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5">
                <HardDrive className="h-3.5 w-3.5 text-emerald-600" />
                โควต้าทรัพยากร Supabase (Quotas)
              </h3>
              <div className="flex items-center gap-3">
                {metrics?.project_ref && (
                  <a
                    href={`https://supabase.com/dashboard/project/${metrics.project_ref}/settings/billing/usage`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-medium text-sky-600 hover:text-sky-700 whitespace-nowrap"
                  >
                    หน้า Billing Usage ↗
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => void onRefreshMetrics(project.id)}
                  disabled={metricsLoading}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${metricsLoading ? 'animate-spin' : ''}`} />
                  รีเฟรช
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 p-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <DrawerQuotaRow
                  label="Egress"
                  valueText={
                    metrics?.egress_gb !== null && metrics?.egress_gb !== undefined
                      ? `${metrics.egress_gb.toFixed(2)} / ${metrics.egress_limit_gb} GB`
                      : '— / 5 GB'
                  }
                  percent={
                    metrics?.egress_gb !== null && metrics?.egress_gb !== undefined
                      ? (metrics.egress_gb / metrics.egress_limit_gb) * 100
                      : null
                  }
                  note="ตัวนับระดับ Organization Billing"
                />
                <DrawerQuotaRow
                  label="Database size"
                  valueText={
                    effectiveDbSizeMb !== null && effectiveDbSizeMb !== undefined
                      ? `${effectiveDbSizeMb} / ${effectiveDbLimitMb} MB`
                      : `— / ${effectiveDbLimitMb} MB`
                  }
                  percent={
                    effectiveDbSizeMb !== null && effectiveDbSizeMb !== undefined
                      ? (effectiveDbSizeMb / effectiveDbLimitMb) * 100
                      : null
                  }
                  note={
                    metrics?.rpc_installed
                      ? `วัดจริงจาก ${metrics.metrics_rpc_name}()`
                      : project.metrics_updated_at && effectiveDbSizeMb !== null
                        ? `บันทึกล่าสุด ${formatThaiDateTime(project.metrics_updated_at)}`
                        : `รัน SQL RPC ${project.metrics_rpc_name || 'supapulse_get_project_metrics'} เพื่อวัดขนาดจริง`
                  }
                />
                <DrawerQuotaRow
                  label="Monthly active users"
                  valueText={
                    metrics?.monthly_active_users !== null && metrics?.monthly_active_users !== undefined
                      ? `${metrics.monthly_active_users.toLocaleString()} / ${metrics.mau_limit.toLocaleString()}`
                      : '— / 50,000'
                  }
                  percent={
                    metrics?.monthly_active_users !== null && metrics?.monthly_active_users !== undefined
                      ? (metrics.monthly_active_users / metrics.mau_limit) * 100
                      : null
                  }
                  note="นับจาก auth.users ที่เข้าใช้เดือนนี้"
                />
                <DrawerQuotaRow
                  label="File storage"
                  valueText={
                    metrics?.file_storage_gb !== null && metrics?.file_storage_gb !== undefined
                      ? `${metrics.file_storage_gb.toFixed(2)} / ${metrics.file_storage_limit_gb} GB`
                      : '— / 1 GB'
                  }
                  percent={
                    metrics?.file_storage_gb !== null && metrics?.file_storage_gb !== undefined
                      ? (metrics.file_storage_gb / metrics.file_storage_limit_gb) * 100
                      : null
                  }
                  note={
                    metrics?.file_storage_mb !== null && metrics?.file_storage_mb !== undefined
                      ? `ใช้จริง ${metrics.file_storage_mb} MB`
                      : undefined
                  }
                />
                <DrawerQuotaRow
                  label="Log Ingestion"
                  valueText={
                    metrics?.log_ingestion_gb !== null && metrics?.log_ingestion_gb !== undefined
                      ? `${metrics.log_ingestion_gb.toFixed(2)} / ${metrics.log_ingestion_limit_gb} GB`
                      : '— / 1 GB'
                  }
                  percent={
                    metrics?.log_ingestion_gb !== null && metrics?.log_ingestion_gb !== undefined
                      ? (metrics.log_ingestion_gb / metrics.log_ingestion_limit_gb) * 100
                      : null
                  }
                  note="ตัวนับระดับ Organization Billing"
                />
                <DrawerQuotaRow
                  label="Log Query"
                  valueText={
                    metrics?.log_query_gb !== null && metrics?.log_query_gb !== undefined
                      ? `${metrics.log_query_gb.toFixed(2)} / ${metrics.log_query_limit_gb} GB`
                      : '— / 100 GB'
                  }
                  percent={
                    metrics?.log_query_gb !== null && metrics?.log_query_gb !== undefined
                      ? (metrics.log_query_gb / metrics.log_query_limit_gb) * 100
                      : null
                  }
                  note="ตัวนับระดับ Organization Billing"
                />
              </div>

              {/* Secret Key Input & SQL Helper */}
              <form
                onSubmit={(e) => void handleSaveSecret(e)}
                className="pt-3 border-t border-slate-100 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-700">
                    {metrics?.key_privilege !== 'secret'
                      ? 'ระบุ Secret Key (sb_secret_ / service_role) เพื่ออ่าน MAU, Storage และดู SQL'
                      : 'อัปเดต Secret Key หรือดูคำสั่ง SQL RPC'}
                  </span>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setShowSqlPreview((v) => !v)}
                      className="font-semibold text-sky-700 hover:text-sky-800 whitespace-nowrap"
                    >
                      {showSqlPreview ? 'ซ่อน SQL' : 'ดู SQL'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenSetupCode(project.id, 'sql')}
                      className="font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
                    >
                      หน้า SQL เต็ม ↗
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <div className="relative flex-1 min-w-0">
                    <input
                      type={showSecret ? 'text' : 'password'}
                      value={secretInput}
                      onChange={(e) => setSecretInput(e.target.value)}
                      placeholder="sb_secret_... หรือ service_role JWT"
                      aria-label="Supabase Secret Key"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-3 pr-9 py-2 text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-emerald-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSecret((v) => !v)}
                      aria-label={showSecret ? 'ซ่อน Secret Key' : 'แสดง Secret Key'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700"
                    >
                      {showSecret ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                  <button
                    type="submit"
                    disabled={savingSecret}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {savingSecret && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    บันทึก Key
                  </button>
                </div>

                {secretError && <p className="text-xs text-rose-600">{secretError}</p>}

                {showSqlPreview && (
                  <div className="pt-2 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600">
                      <span>รัน SQL นี้ใน Supabase SQL Editor เพื่อดึง Database size จริง</span>
                      <button
                        type="button"
                        onClick={() => void handleCopy('metrics_sql', metricsRpcSql)}
                        className="inline-flex items-center gap-1 font-semibold text-emerald-700 hover:text-emerald-800"
                      >
                        {copiedField === 'metrics_sql' ? (
                          <>
                            <Check className="h-3 w-3" /> คัดลอกแล้ว
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" /> คัดลอก SQL
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="max-h-48 overflow-auto rounded-xl bg-slate-950 text-slate-100 p-3 text-[11px] font-mono leading-relaxed">
                      <code>{metricsRpcSql}</code>
                    </pre>
                  </div>
                )}
              </form>

              {/* SQL RPC Name & Database Size Quota Storage Form */}
              <form
                onSubmit={(e) => void handleSaveRpcConfig(e)}
                className="pt-3 border-t border-slate-100 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-700">
                    ช่องเก็บข้อมูล SQL RPC และโควต้า Database size
                  </span>
                  {project.metrics_updated_at && (
                    <span className="text-[11px] text-slate-400 font-mono">
                      อัปเดต: {formatThaiDateTime(project.metrics_updated_at)}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-slate-500 mb-1">
                      ชื่อฟังก์ชัน SQL RPC
                    </label>
                    <input
                      type="text"
                      value={rpcNameInput}
                      onChange={(e) => setRpcNameInput(e.target.value)}
                      placeholder="supapulse_get_project_metrics"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-mono text-slate-900 focus:bg-white focus:border-emerald-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">
                      โควต้าสูงสุด (MB)
                    </label>
                    <input
                      type="number"
                      min={50}
                      max={10000000}
                      step={50}
                      value={dbLimitInput}
                      onChange={(e) => setDbLimitInput(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-mono tabular-nums text-slate-900 focus:bg-white focus:border-emerald-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-500">
                    ต้องใช้: 1) Secret Key (service_role) + 2) รัน SQL RPC ใน SQL Editor
                  </span>
                  <button
                    type="submit"
                    disabled={savingRpc}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {savingRpc && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    บันทึกและรัน SQL RPC
                  </button>
                </div>

                {metrics?.rpc_error && !metrics.rpc_installed && (
                  <p className="text-[11px] text-amber-700 break-words">
                    สถานะ RPC: {metrics.rpc_error}
                  </p>
                )}
                {rpcError && <p className="text-xs text-rose-600">{rpcError}</p>}
              </form>

              {metrics?.platform_billing_note && (
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  {metrics.platform_billing_note}
                </p>
              )}
            </div>
          </div>

          {/* Connection Metadata */}
          <div className="space-y-3 text-sm">
            <h3 className="text-xs font-semibold text-slate-500">ข้อมูลการเชื่อมต่อฐานข้อมูล</h3>

            <div className="space-y-2.5 rounded-xl border border-slate-200 p-4">
              <div className="flex items-center justify-between gap-3">
                <span className="text-slate-500 inline-flex items-center gap-1.5 shrink-0">
                  <Globe className="h-3.5 w-3.5" /> หน้าเพจระบบ
                </span>
                {project.app_page_url ? (
                  <a
                    href={project.app_page_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono text-xs font-medium text-sky-600 hover:text-sky-700 hover:underline truncate"
                  >
                    {project.app_page_url} ↗
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() => onEdit(project)}
                    className="text-xs text-slate-400 hover:text-sky-700 whitespace-nowrap"
                  >
                    + เพิ่ม URL หน้าเพจ
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-slate-500 inline-flex items-center gap-1.5">
                  <ExternalLink className="h-3.5 w-3.5" /> URL
                </span>
                <span className="font-mono text-xs text-slate-900 truncate">
                  {project.supabase_url}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-slate-500 inline-flex items-center gap-1.5">
                  <Mail className="h-3.5 w-3.5" /> อีเมลโปรเจค
                </span>
                <span className="text-slate-900 font-medium truncate">{project.project_email}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-slate-500 inline-flex items-center gap-1.5">
                  <KeyRound className="h-3.5 w-3.5" /> API Key (เข้ารหัสแล้ว)
                </span>
                <span className="font-mono text-xs text-slate-700">{project.key_preview}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-slate-500">โหมดกระตุ้น</span>
                <span className="text-slate-900 font-medium">
                  {TRIGGER_MODE_LABELS[project.trigger_mode]}
                  {project.target_resource ? ` (${project.target_resource})` : ''}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-slate-500">รอบอัตโนมัติ</span>
                <span className="text-slate-900 font-medium">
                  {project.is_active ? formatScheduleLabel(project.schedule_minutes) : 'ปิดชั่วคราว'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-slate-500">กระตุ้นล่าสุด</span>
                <span className="font-mono tabular-nums text-xs text-slate-700">
                  {formatThaiDateTime(project.last_triggered_at)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-slate-500">รอบถัดไป</span>
                <span className="font-mono tabular-nums text-xs text-slate-700">
                  {project.is_active ? formatThaiDateTime(project.next_run_at) : '—'}
                </span>
              </div>
            </div>
          </div>

          {/* Inbound Webhook Configuration */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-500 inline-flex items-center gap-1.5">
                <Webhook className="h-3.5 w-3.5 text-sky-600" />
                Inbound Webhook สำหรับ Supabase Edge Function / DB Trigger
              </h3>
              <button
                type="button"
                onClick={() => onRegenerateWebhookSecret(project.id)}
                className="inline-flex items-center gap-1 text-xs font-medium text-sky-600 hover:text-sky-700"
              >
                <RefreshCw className="h-3 w-3" />
                สร้าง Secret ใหม่
              </button>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2.5 text-xs">
              <div>
                <div className="text-slate-500 mb-1">Webhook Endpoint (POST)</div>
                <div className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5">
                  <code className="font-mono text-slate-800 truncate">{webhookUrl}</code>
                  <button
                    type="button"
                    onClick={() => handleCopy('url', webhookUrl)}
                    className="p-1 text-slate-500 hover:text-slate-900 shrink-0"
                    aria-label="คัดลอก Webhook URL"
                  >
                    {copiedField === 'url' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <div className="text-slate-500 mb-1">Header: x-supapulse-secret</div>
                <div className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5">
                  <code className="font-mono text-slate-800 truncate">{project.webhook_secret}</code>
                  <button
                    type="button"
                    onClick={() => handleCopy('secret', project.webhook_secret)}
                    className="p-1 text-slate-500 hover:text-slate-900 shrink-0"
                    aria-label="คัดลอก Webhook Secret"
                  >
                    {copiedField === 'secret' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Recent Logs for this Project */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-semibold text-slate-500">ประวัติการกระตุ้นล่าสุด</h3>
            {projectLogs.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 py-6 text-center text-xs text-slate-500">
                ยังไม่มีประวัติการทำงาน กดปุ่ม &ldquo;กระตุ้นทันที&rdquo; เพื่อทดสอบ
              </div>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                {projectLogs.map((log) => (
                  <div key={log.id} className="p-3 text-xs bg-white hover:bg-slate-50/60">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-semibold ${
                          log.status === 'success'
                            ? 'text-emerald-700'
                            : log.status === 'warning'
                              ? 'text-amber-700'
                              : 'text-rose-700'
                        }`}
                      >
                        {STATUS_LABELS[log.status]}
                        {log.http_status ? ` · HTTP ${log.http_status}` : ''}
                      </span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {log.latency_ms}ms · {formatThaiDateTime(log.triggered_at)}
                      </span>
                    </div>
                    <p className="mt-1 text-slate-600 break-words">{log.response_summary}</p>
                    {log.error_message && (
                      <p className="mt-1 font-mono text-[11px] text-rose-600 break-words">
                        {log.error_message}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Danger Delete */}
          <div className="pt-4 border-t border-slate-100 flex justify-end">
            <button
              type="button"
              onClick={() => onDelete(project)}
              className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              ลบฐานข้อมูลนี้ออกจากระบบ
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
