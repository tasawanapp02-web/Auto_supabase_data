import { useState, type FormEvent } from 'react';
import {
  Check,
  Copy,
  Database,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Mail,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Zap,
} from 'lucide-react';
import {
  formatScheduleLabel,
  formatThaiDateTime,
  STATUS_LABELS,
  TRIGGER_MODE_LABELS,
  type ProjectUsageMetrics,
  type SupabaseProject,
} from '../types';

interface DatabaseCardsProps {
  projects: SupabaseProject[];
  metricsMap: Record<string, ProjectUsageMetrics>;
  metricsLoading: boolean;
  triggeringId: string | null;
  onAddProject: () => void;
  onRefreshMetrics: () => Promise<void>;
  onTriggerNow: (id: string) => Promise<void>;
  onToggleActive: (project: SupabaseProject) => Promise<void>;
  onInspect: (project: SupabaseProject) => void;
  onEdit: (project: SupabaseProject) => void;
  onOpenSqlSetup: (projectId: string) => void;
  onUpdateSecretKey: (projectId: string, secretKey: string) => Promise<void>;
  onSaveMetricsConfig: (
    projectId: string,
    config: { metrics_rpc_name: string; database_limit_mb: number }
  ) => Promise<void>;
}

interface QuotaRowProps {
  label: string;
  valueText: string;
  percent: number | null;
  unavailableHint?: string;
}

function QuotaMiniRow({ label, valueText, percent, unavailableHint }: QuotaRowProps) {
  const clamped = percent !== null ? Math.min(Math.max(percent, 0), 100) : 0;
  const barColor =
    clamped >= 85 ? 'bg-rose-500' : clamped >= 65 ? 'bg-amber-500' : 'bg-emerald-500';

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-1 text-[11px]">
        <span className="text-slate-500 truncate">{label}</span>
        <span
          title={unavailableHint}
          className={`font-mono tabular-nums font-medium shrink-0 ${
            percent === null ? 'text-slate-400' : 'text-slate-800'
          }`}
        >
          {valueText}
        </span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
        {percent !== null && (
          <div
            className={`h-full rounded-full transition-all duration-300 ${barColor}`}
            style={{ width: `${Math.max(clamped, clamped > 0 ? 3 : 0)}%` }}
          />
        )}
      </div>
    </div>
  );
}

export function DatabaseCards({
  projects,
  metricsMap,
  metricsLoading,
  triggeringId,
  onAddProject,
  onRefreshMetrics,
  onTriggerNow,
  onToggleActive,
  onInspect,
  onEdit,
  onOpenSqlSetup,
  onUpdateSecretKey,
  onSaveMetricsConfig,
}: DatabaseCardsProps) {
  const [secretInputs, setSecretInputs] = useState<Record<string, string>>({});
  const [showSecrets, setShowSecrets] = useState<Record<string, boolean>>({});
  const [savingSecretId, setSavingSecretId] = useState<string | null>(null);
  const [secretErrors, setSecretErrors] = useState<Record<string, string>>({});
  const [expandedSecretForm, setExpandedSecretForm] = useState<Record<string, boolean>>({});

  const [expandedRpcForm, setExpandedRpcForm] = useState<Record<string, boolean>>({});
  const [rpcNameInputs, setRpcNameInputs] = useState<Record<string, string>>({});
  const [dbLimitInputs, setDbLimitInputs] = useState<Record<string, string>>({});
  const [savingRpcId, setSavingRpcId] = useState<string | null>(null);
  const [rpcErrors, setRpcErrors] = useState<Record<string, string>>({});
  const [copiedRpcId, setCopiedRpcId] = useState<string>('');

  function buildRpcSqlSnippet(rpcName: string): string {
    const clean = rpcName.trim() || 'supapulse_get_project_metrics';
    return `CREATE OR REPLACE FUNCTION public.${clean}()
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

REVOKE ALL ON FUNCTION public.${clean}() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.${clean}() TO service_role;`;
  }

  async function handleCopyRpcSql(projectId: string, rpcName: string) {
    await navigator.clipboard.writeText(buildRpcSqlSnippet(rpcName));
    setCopiedRpcId(projectId);
    setTimeout(() => setCopiedRpcId(''), 1800);
  }

  async function handleSaveRpcConfig(e: FormEvent, proj: SupabaseProject) {
    e.preventDefault();
    const rpcName =
      (rpcNameInputs[proj.id] ?? proj.metrics_rpc_name ?? 'supapulse_get_project_metrics').trim() ||
      'supapulse_get_project_metrics';
    const limitMb = Math.max(
      50,
      Number(dbLimitInputs[proj.id] ?? proj.database_limit_mb ?? 500) || 500
    );

    setRpcErrors((prev) => ({ ...prev, [proj.id]: '' }));
    if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(rpcName)) {
      setRpcErrors((prev) => ({
        ...prev,
        [proj.id]: 'ชื่อฟังก์ชัน SQL RPC ต้องเป็นตัวอักษรภาษาอังกฤษ ตัวเลข หรือ _ เท่านั้น',
      }));
      return;
    }

    setSavingRpcId(proj.id);
    try {
      await onSaveMetricsConfig(proj.id, {
        metrics_rpc_name: rpcName,
        database_limit_mb: limitMb,
      });
    } catch (err) {
      setRpcErrors((prev) => ({
        ...prev,
        [proj.id]: err instanceof Error ? err.message : 'บันทึกการตั้งค่า SQL RPC ไม่สำเร็จ',
      }));
    } finally {
      setSavingRpcId(null);
    }
  }

  async function handleSaveSecret(e: FormEvent, projectId: string) {
    e.preventDefault();
    const rawKey = (secretInputs[projectId] ?? '').trim();
    setSecretErrors((prev) => ({ ...prev, [projectId]: '' }));

    if (rawKey.length < 16) {
      setSecretErrors((prev) => ({
        ...prev,
        [projectId]: 'กรุณากรอก Secret Key ให้ครบถ้วน',
      }));
      return;
    }
    if (rawKey.startsWith('sb_publishable_')) {
      setSecretErrors((prev) => ({
        ...prev,
        [projectId]: 'คีย์นี้เป็น Publishable Key กรุณาใช้ Secret Key (sb_secret_... หรือ service_role)',
      }));
      return;
    }

    setSavingSecretId(projectId);
    try {
      await onUpdateSecretKey(projectId, rawKey);
      setSecretInputs((prev) => ({ ...prev, [projectId]: '' }));
      setExpandedSecretForm((prev) => ({ ...prev, [projectId]: false }));
    } catch (err) {
      setSecretErrors((prev) => ({
        ...prev,
        [projectId]: err instanceof Error ? err.message : 'บันทึก Secret Key ไม่สำเร็จ',
      }));
    } finally {
      setSavingSecretId(null);
    }
  }

  if (projects.length === 0) {
    return (
      <section className="bg-white border border-slate-200 rounded-2xl p-8 sm:p-12 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600">
          <Database className="h-6 w-6" />
        </div>
        <h3 className="mt-4 text-lg font-bold text-slate-900">
          เชื่อมต่อฐานข้อมูล Supabase แรกของคุณ
        </h3>
        <p className="mt-2 max-w-lg mx-auto text-sm text-slate-500">
          เพิ่มชื่อโปรเจค รายละเอียดการทำงาน อีเมลโปรเจค Supabase URL และ API Key ที่เข้ารหัสอย่างปลอดภัย เพื่อเริ่มกระตุ้นฐานข้อมูลอัตโนมัติผ่าน Edge Functions และรับแจ้งเตือนแบบเรียลไทม์
        </p>
        <div className="mt-6">
          <button
            type="button"
            onClick={onAddProject}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            เพิ่มฐานข้อมูล Supabase
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base sm:text-lg font-semibold text-slate-900">
            ฐานข้อมูล Supabase ที่เชื่อมต่อ ({projects.length})
          </h2>
          <p className="text-xs text-slate-500">
            แสดงโควต้าการใช้งาน Database size, MAU, File storage และสถานะการกระตุ้นแบบเรียลไทม์
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void onRefreshMetrics()}
            disabled={metricsLoading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-sky-600 ${metricsLoading ? 'animate-spin' : ''}`} />
            อัปเดตโควต้า
          </button>
          <button
            type="button"
            onClick={onAddProject}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5 text-emerald-600" />
            เพิ่มโปรเจคใหม่
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {projects.map((proj) => {
          const isRunning = triggeringId === proj.id;
          const successRate =
            proj.total_runs > 0
              ? Math.round((proj.success_runs / proj.total_runs) * 100)
              : null;
          const m = metricsMap[proj.id];

          const effectiveDbSizeMb =
            m?.database_size_mb !== null && m?.database_size_mb !== undefined
              ? m.database_size_mb
              : proj.last_db_size_mb;
          const effectiveDbLimitMb =
            m?.database_limit_mb ?? proj.database_limit_mb ?? 500;
          const dbSizeText =
            effectiveDbSizeMb !== null && effectiveDbSizeMb !== undefined
              ? `${effectiveDbSizeMb} / ${effectiveDbLimitMb} MB`
              : `— / ${effectiveDbLimitMb} MB`;
          const dbSizePct =
            effectiveDbSizeMb !== null && effectiveDbSizeMb !== undefined
              ? (effectiveDbSizeMb / effectiveDbLimitMb) * 100
              : null;

          const effectiveMau =
            m?.monthly_active_users !== null && m?.monthly_active_users !== undefined
              ? m.monthly_active_users
              : proj.last_mau_count;
          const mauText =
            effectiveMau !== null && effectiveMau !== undefined
              ? `${effectiveMau.toLocaleString()} / ${(m?.mau_limit ?? 50000).toLocaleString()}`
              : `— / 50,000`;
          const mauPct =
            effectiveMau !== null && effectiveMau !== undefined
              ? (effectiveMau / (m?.mau_limit ?? 50000)) * 100
              : null;

          const effectiveStorageGb =
            m?.file_storage_gb !== null && m?.file_storage_gb !== undefined
              ? m.file_storage_gb
              : proj.last_storage_mb !== null && proj.last_storage_mb !== undefined
                ? Math.round((proj.last_storage_mb / 1024) * 100) / 100
                : null;
          const storageText =
            effectiveStorageGb !== null && effectiveStorageGb !== undefined
              ? `${effectiveStorageGb.toFixed(2)} / ${m?.file_storage_limit_gb ?? 1} GB`
              : `— / 1 GB`;
          const storagePct =
            effectiveStorageGb !== null && effectiveStorageGb !== undefined
              ? (effectiveStorageGb / (m?.file_storage_limit_gb ?? 1)) * 100
              : null;

          const egressText =
            m?.egress_gb !== null && m?.egress_gb !== undefined
              ? `${m.egress_gb.toFixed(2)} / ${m.egress_limit_gb} GB`
              : `— / 5 GB`;
          const logIngestText =
            m?.log_ingestion_gb !== null && m?.log_ingestion_gb !== undefined
              ? `${m.log_ingestion_gb.toFixed(2)} / ${m.log_ingestion_limit_gb} GB`
              : `— / 1 GB`;
          const logQueryText =
            m?.log_query_gb !== null && m?.log_query_gb !== undefined
              ? `${m.log_query_gb.toFixed(2)} / ${m.log_query_limit_gb} GB`
              : `— / 100 GB`;

          const billingHint =
            'Supabase แสดงยอด Egress / Log Ingestion / Log Query เฉพาะในหน้า Organization Billing';

          const needsSecretKey = m && m.key_privilege !== 'secret';
          const showInlineSecretForm = Boolean(needsSecretKey || expandedSecretForm[proj.id]);
          const isSavingSecret = savingSecretId === proj.id;
          const isRevealed = Boolean(showSecrets[proj.id]);

          return (
            <article
              key={proj.id}
              className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col justify-between hover:border-slate-300 transition-colors"
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => onInspect(proj)}
                    className="text-left min-w-0 flex-1 group"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className="h-3 w-3 rounded-xs shrink-0"
                        style={{ backgroundColor: proj.color_tag }}
                      />
                      <h3 className="text-base font-bold text-slate-900 truncate group-hover:text-emerald-700 transition-colors">
                        {proj.project_name}
                      </h3>
                    </div>
                    <p className="mt-1 text-xs text-slate-600 line-clamp-2">
                      {proj.operation_desc}
                    </p>
                  </button>

                  <span
                    className={`text-xs font-semibold shrink-0 ${
                      !proj.is_active
                        ? 'text-slate-400'
                        : proj.last_status === 'error'
                          ? 'text-rose-600'
                          : proj.last_status === 'warning'
                            ? 'text-amber-600'
                            : 'text-emerald-700'
                    }`}
                  >
                    {!proj.is_active
                      ? 'หยุดชั่วคราว'
                      : proj.last_status
                        ? STATUS_LABELS[proj.last_status]
                        : 'พร้อมทำงาน'}
                  </span>
                </div>

                {/* Unboxed Clean Metadata */}
                <div className="mt-4 pt-3.5 border-t border-slate-100 space-y-2 text-xs text-slate-600">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-slate-400 shrink-0">
                      <Mail className="h-3.5 w-3.5" /> อีเมลโปรเจค
                    </span>
                    <span className="font-medium text-slate-800 truncate">
                      {proj.project_email}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-slate-400 shrink-0">
                      <Globe className="h-3.5 w-3.5" /> หน้าเพจระบบ
                    </span>
                    {proj.app_page_url ? (
                      <a
                        href={proj.app_page_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={proj.app_page_url}
                        className="inline-flex items-center gap-1 font-mono text-[11px] font-medium text-sky-600 hover:text-sky-700 hover:underline truncate max-w-[190px]"
                      >
                        <span className="truncate">
                          {proj.app_page_url.replace(/^https?:\/\//, '')}
                        </span>
                        <span className="shrink-0">↗</span>
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onEdit(proj)}
                        className="text-[11px] text-slate-400 hover:text-sky-700 whitespace-nowrap"
                      >
                        + เพิ่ม URL หน้าเพจ
                      </button>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-slate-400 shrink-0">
                      <ExternalLink className="h-3.5 w-3.5" /> Endpoint
                    </span>
                    <span className="font-mono text-[11px] text-slate-700 truncate">
                      {proj.supabase_url.replace(/^https:\/\//, '')}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-slate-400 shrink-0">
                      <KeyRound className="h-3.5 w-3.5" /> API Key
                    </span>
                    <span className="font-mono text-[11px] text-slate-700">
                      {proj.key_preview}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-400 shrink-0">การทำงาน</span>
                    <span className="text-slate-800 truncate">
                      {TRIGGER_MODE_LABELS[proj.trigger_mode]}
                    </span>
                  </div>
                </div>

                {/* 6-Quota Usage Overview */}
                <div className="mt-3.5 pt-3.5 border-t border-slate-100 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-700">
                      โควต้าการใช้งาน Supabase
                    </span>
                    <div className="flex items-center gap-2.5">
                      {m && !needsSecretKey && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedSecretForm((prev) => ({
                              ...prev,
                              [proj.id]: !prev[proj.id],
                            }))
                          }
                          className="text-[11px] font-medium text-slate-500 hover:text-slate-800 whitespace-nowrap"
                        >
                          เปลี่ยน Key
                        </button>
                      )}
                      {m?.project_ref && (
                        <a
                          href={`https://supabase.com/dashboard/project/${m.project_ref}/settings/billing/usage`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] font-medium text-sky-600 hover:text-sky-700 whitespace-nowrap"
                        >
                          Billing Usage ↗
                        </a>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-x-4 gap-y-2.5">
                    <QuotaMiniRow
                      label="Egress"
                      valueText={egressText}
                      percent={
                        m?.egress_gb !== null && m?.egress_gb !== undefined
                          ? (m.egress_gb / m.egress_limit_gb) * 100
                          : null
                      }
                      unavailableHint={billingHint}
                    />
                    <QuotaMiniRow
                      label="Database size"
                      valueText={dbSizeText}
                      percent={dbSizePct}
                      unavailableHint={
                        !m?.rpc_installed
                          ? 'ติดตั้งฟังก์ชัน supapulse_get_project_metrics ใน SQL เพื่ออ่านขนาดฐานข้อมูล'
                          : undefined
                      }
                    />
                    <QuotaMiniRow
                      label="Monthly active users"
                      valueText={mauText}
                      percent={mauPct}
                    />
                    <QuotaMiniRow
                      label="File storage"
                      valueText={storageText}
                      percent={storagePct}
                    />
                    <QuotaMiniRow
                      label="Log Ingestion"
                      valueText={logIngestText}
                      percent={
                        m?.log_ingestion_gb !== null && m?.log_ingestion_gb !== undefined
                          ? (m.log_ingestion_gb / m.log_ingestion_limit_gb) * 100
                          : null
                      }
                      unavailableHint={billingHint}
                    />
                    <QuotaMiniRow
                      label="Log Query"
                      valueText={logQueryText}
                      percent={
                        m?.log_query_gb !== null && m?.log_query_gb !== undefined
                          ? (m.log_query_gb / m.log_query_limit_gb) * 100
                          : null
                      }
                      unavailableHint={billingHint}
                    />
                  </div>

                  {/* Secret Key Input Box + SQL Link */}
                  {showInlineSecretForm && (
                    <form
                      onSubmit={(e) => void handleSaveSecret(e, proj.id)}
                      className="pt-2 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] text-amber-700">
                        <span className="truncate font-medium">
                          {needsSecretKey
                            ? 'ต้องใช้ Secret Key เพื่ออ่าน MAU/Storage และ Database size'
                            : 'อัปเดต Secret Key (sb_secret_ / service_role)'}
                        </span>
                        <button
                          type="button"
                          onClick={() => onOpenSqlSetup(proj.id)}
                          className="font-semibold text-sky-700 hover:text-sky-800 whitespace-nowrap shrink-0"
                        >
                          ดู SQL
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <div className="relative flex-1 min-w-0">
                          <input
                            type={isRevealed ? 'text' : 'password'}
                            value={secretInputs[proj.id] ?? ''}
                            onChange={(e) =>
                              setSecretInputs((prev) => ({
                                ...prev,
                                [proj.id]: e.target.value,
                              }))
                            }
                            placeholder="sb_secret_... หรือ service_role"
                            aria-label={`Secret Key สำหรับ ${proj.project_name}`}
                            className="w-full rounded-lg border border-slate-200 bg-slate-50 pl-2.5 pr-7 py-1.5 text-[11px] font-mono text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-emerald-500 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setShowSecrets((prev) => ({
                                ...prev,
                                [proj.id]: !prev[proj.id],
                              }))
                            }
                            aria-label={isRevealed ? 'ซ่อนคีย์' : 'แสดงคีย์'}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700"
                          >
                            {isRevealed ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                        <button
                          type="submit"
                          disabled={isSavingSecret}
                          className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          {isSavingSecret && <Loader2 className="h-3 w-3 animate-spin" />}
                          บันทึก
                        </button>
                      </div>

                      {secretErrors[proj.id] && (
                        <p className="text-[11px] text-rose-600">{secretErrors[proj.id]}</p>
                      )}
                    </form>
                  )}

                  {m && !needsSecretKey && (
                    <div className="pt-1 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span
                          className={`truncate ${
                            m.rpc_installed ? 'text-emerald-700 font-medium' : 'text-amber-700'
                          }`}
                        >
                          {m.rpc_installed
                            ? `RPC: ${m.metrics_rpc_name} (วัดขนาด DB จริงแล้ว)`
                            : 'รัน SQL RPC เพื่อแสดง Database size จริง'}
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedRpcForm((prev) => ({
                                ...prev,
                                [proj.id]: !prev[proj.id],
                              }))
                            }
                            className="font-semibold text-emerald-700 hover:text-emerald-800 whitespace-nowrap"
                          >
                            {expandedRpcForm[proj.id] ? 'ซ่อนช่อง RPC' : 'ตั้งค่า RPC'}
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenSqlSetup(proj.id)}
                            className="font-semibold text-sky-700 hover:text-sky-800 whitespace-nowrap"
                          >
                            ดู SQL
                          </button>
                        </div>
                      </div>

                      {expandedRpcForm[proj.id] && (
                        <form
                          onSubmit={(e) => void handleSaveRpcConfig(e, proj)}
                          className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 space-y-2"
                        >
                          <div className="text-[11px] text-slate-600 leading-relaxed">
                            ต้องใช้: <span className="font-semibold text-slate-800">1) Secret Key</span> +{' '}
                            <span className="font-semibold text-slate-800">2) ฟังก์ชัน SQL RPC</span> ใน Supabase SQL Editor
                          </div>
                          <div className="grid grid-cols-3 gap-1.5">
                            <div className="col-span-2">
                              <label className="block text-[10px] font-medium text-slate-500 mb-0.5">
                                ชื่อ SQL RPC Function
                              </label>
                              <input
                                type="text"
                                value={
                                  rpcNameInputs[proj.id] ??
                                  proj.metrics_rpc_name ??
                                  'supapulse_get_project_metrics'
                                }
                                onChange={(e) =>
                                  setRpcNameInputs((prev) => ({
                                    ...prev,
                                    [proj.id]: e.target.value,
                                  }))
                                }
                                placeholder="supapulse_get_project_metrics"
                                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-mono text-slate-900 focus:border-emerald-500 focus:outline-none"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-medium text-slate-500 mb-0.5">
                                โควต้า (MB)
                              </label>
                              <input
                                type="number"
                                min={50}
                                max={10000000}
                                value={
                                  dbLimitInputs[proj.id] ?? String(proj.database_limit_mb || 500)
                                }
                                onChange={(e) =>
                                  setDbLimitInputs((prev) => ({
                                    ...prev,
                                    [proj.id]: e.target.value,
                                  }))
                                }
                                className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
                              />
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 pt-0.5">
                            <button
                              type="button"
                              onClick={() =>
                                void handleCopyRpcSql(
                                  proj.id,
                                  rpcNameInputs[proj.id] ??
                                    proj.metrics_rpc_name ??
                                    'supapulse_get_project_metrics'
                                )
                              }
                              className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-700 hover:text-sky-800 whitespace-nowrap"
                            >
                              {copiedRpcId === proj.id ? (
                                <>
                                  <Check className="h-3 w-3 text-emerald-600" /> คัดลอก SQL แล้ว
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3 w-3" /> คัดลอก SQL RPC
                                </>
                              )}
                            </button>

                            <button
                              type="submit"
                              disabled={savingRpcId === proj.id}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                            >
                              {savingRpcId === proj.id && (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              )}
                              บันทึก &amp; รัน RPC
                            </button>
                          </div>

                          {m.rpc_error && !m.rpc_installed && (
                            <p className="text-[10px] text-amber-700 break-words">
                              สถานะ RPC: {m.rpc_error}
                            </p>
                          )}
                          {rpcErrors[proj.id] && (
                            <p className="text-[11px] text-rose-600">{rpcErrors[proj.id]}</p>
                          )}
                        </form>
                      )}
                    </div>
                  )}
                </div>

                <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 font-mono tabular-nums">
                  <span>
                    รอบ: {proj.is_active ? formatScheduleLabel(proj.schedule_minutes) : 'ปิด'}
                  </span>
                  <span>
                    {proj.total_runs} รอบ
                    {successRate !== null ? ` · ${successRate}%` : ''}
                    {proj.last_latency_ms !== null ? ` · ${proj.last_latency_ms}ms` : ''}
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-slate-400 font-mono tabular-nums">
                  ล่าสุด: {formatThaiDateTime(proj.last_triggered_at)}
                </div>
              </div>

              <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onTriggerNow(proj.id)}
                  disabled={isRunning}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Zap className="h-3.5 w-3.5" />
                  {isRunning ? 'กำลังกระตุ้น...' : 'กระตุ้นทันที'}
                </button>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onToggleActive(proj)}
                    title={proj.is_active ? 'หยุดชั่วคราว' : 'เปิดอัตโนมัติ'}
                    aria-label={proj.is_active ? 'หยุดชั่วคราว' : 'เปิดอัตโนมัติ'}
                    className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                  >
                    {proj.is_active ? (
                      <Pause className="h-3.5 w-3.5" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => onEdit(proj)}
                    title="แก้ไข"
                    aria-label="แก้ไข"
                    className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onInspect(proj)}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-sky-700 hover:bg-sky-50 whitespace-nowrap shrink-0"
                  >
                    รายละเอียด
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
