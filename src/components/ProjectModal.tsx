import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, Eye, EyeOff, Globe, Loader2, ShieldCheck, X, AlertCircle } from 'lucide-react';
import { apiFetch } from '../lib/clientApi';
import {
  COLOR_OPTIONS,
  SCHEDULE_OPTIONS,
  TRIGGER_MODE_LABELS,
  type SupabaseProject,
  type TriggerMode,
} from '../types';

export interface ProjectFormValues {
  project_name: string;
  operation_desc: string;
  project_email: string;
  app_page_url: string;
  supabase_url: string;
  api_key: string;
  trigger_mode: TriggerMode;
  target_resource: string;
  schedule_minutes: number;
  is_active: boolean;
  notify_on_success: boolean;
  notify_on_error: boolean;
  latency_threshold_ms: number;
  color_tag: string;
  metrics_rpc_name: string;
  database_limit_mb: number;
  trigger_immediately: boolean;
}

interface ProjectModalProps {
  open: boolean;
  authToken: string;
  editingProject: SupabaseProject | null;
  onClose: () => void;
  onSave: (values: ProjectFormValues, projectId?: string) => Promise<void>;
}

export function ProjectModal({
  open,
  authToken,
  editingProject,
  onClose,
  onSave,
}: ProjectModalProps) {
  const [projectName, setProjectName] = useState('');
  const [operationDesc, setOperationDesc] = useState('');
  const [projectEmail, setProjectEmail] = useState('');
  const [appPageUrl, setAppPageUrl] = useState('');
  const [supabaseUrl, setSupabaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [triggerMode, setTriggerMode] = useState<TriggerMode>('edge_and_db');
  const [targetResource, setTargetResource] = useState('auto-trigger-notify');
  const [scheduleMinutes, setScheduleMinutes] = useState(360);
  const [isActive, setIsActive] = useState(true);
  const [notifyOnSuccess, setNotifyOnSuccess] = useState(true);
  const [notifyOnError, setNotifyOnError] = useState(true);
  const [latencyThresholdMs, setLatencyThresholdMs] = useState(2500);
  const [colorTag, setColorTag] = useState(COLOR_OPTIONS[0]);
  const [metricsRpcName, setMetricsRpcName] = useState('supapulse_get_project_metrics');
  const [databaseLimitMb, setDatabaseLimitMb] = useState(500);
  const [triggerImmediately, setTriggerImmediately] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    summary: string;
    errorMessage: string | null;
    latencyMs: number;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!open) return;
    setErrorMsg('');
    setTestResult(null);
    setShowKey(false);

    if (editingProject) {
      setProjectName(editingProject.project_name);
      setOperationDesc(editingProject.operation_desc);
      setProjectEmail(editingProject.project_email);
      setAppPageUrl(editingProject.app_page_url ?? '');
      setSupabaseUrl(editingProject.supabase_url);
      setApiKey('');
      setTriggerMode(editingProject.trigger_mode);
      setTargetResource(editingProject.target_resource);
      setScheduleMinutes(editingProject.schedule_minutes);
      setIsActive(editingProject.is_active);
      setNotifyOnSuccess(editingProject.notify_on_success);
      setNotifyOnError(editingProject.notify_on_error);
      setLatencyThresholdMs(editingProject.latency_threshold_ms);
      setColorTag(editingProject.color_tag);
      setMetricsRpcName(editingProject.metrics_rpc_name || 'supapulse_get_project_metrics');
      setDatabaseLimitMb(editingProject.database_limit_mb || 500);
      setTriggerImmediately(false);
    } else {
      setProjectName('');
      setOperationDesc('กระตุ้นฐานข้อมูลอัตโนมัติ & ส่งการแจ้งเตือนผ่าน Edge Function');
      setProjectEmail('');
      setAppPageUrl('');
      setSupabaseUrl('');
      setApiKey('');
      setTriggerMode('rest_heartbeat');
      setTargetResource('');
      setScheduleMinutes(360);
      setIsActive(true);
      setNotifyOnSuccess(true);
      setNotifyOnError(true);
      setLatencyThresholdMs(2500);
      setColorTag(COLOR_OPTIONS[Math.floor(Math.random() * COLOR_OPTIONS.length)]);
      setMetricsRpcName('supapulse_get_project_metrics');
      setDatabaseLimitMb(500);
      setTriggerImmediately(true);
    }
  }, [open, editingProject]);

  if (!open) return null;

  async function handleTestConnection() {
    setErrorMsg('');
    setTestResult(null);
    if (!supabaseUrl.trim() || !apiKey.trim()) {
      setErrorMsg('กรุณากรอก Supabase URL และ API Key ก่อนทดสอบการเชื่อมต่อ');
      return;
    }

    setTesting(true);
    try {
      const res = await apiFetch('/api/projects/test-connection', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          supabase_url: supabaseUrl.trim(),
          api_key: apiKey.trim(),
          trigger_mode: triggerMode,
          target_resource: targetResource.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'การทดสอบเชื่อมต่อล้มเหลว');
      } else {
        setTestResult(data);
      }
    } catch {
      setErrorMsg('ไม่สามารถติดต่อเซิร์ฟเวอร์เพื่อทดสอบการเชื่อมต่อได้');
    } finally {
      setTesting(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMsg('');

    if (!editingProject && !apiKey.trim()) {
      setErrorMsg('กรุณากรอก Supabase API Key');
      return;
    }

    setSubmitting(true);
    try {
      await onSave(
        {
          project_name: projectName.trim(),
          operation_desc: operationDesc.trim(),
          project_email: projectEmail.trim(),
          app_page_url: appPageUrl.trim(),
          supabase_url: supabaseUrl.trim(),
          api_key: apiKey.trim(),
          trigger_mode: triggerMode,
          target_resource: targetResource.trim(),
          schedule_minutes: scheduleMinutes,
          is_active: isActive,
          notify_on_success: notifyOnSuccess,
          notify_on_error: notifyOnError,
          latency_threshold_ms: latencyThresholdMs,
          color_tag: colorTag,
          metrics_rpc_name: metricsRpcName.trim() || 'supapulse_get_project_metrics',
          database_limit_mb: Math.max(50, Number(databaseLimitMb) || 500),
          trigger_immediately: triggerImmediately,
        },
        editingProject?.id
      );
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'บันทึกข้อมูลไม่สำเร็จ');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/40 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="project-modal-title"
    >
      <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto bg-white border border-slate-200 rounded-2xl shadow-xl">
        <div className="sticky top-0 z-10 flex items-center justify-between px-5 sm:px-6 py-4 bg-white border-b border-slate-100">
          <div>
            <h2 id="project-modal-title" className="text-lg font-bold text-slate-900">
              {editingProject ? 'แก้ไขฐานข้อมูล Supabase' : 'เพิ่มฐานข้อมูล Supabase ใหม่'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              API Key จะถูกเข้ารหัสแบบ AES-256-GCM บนเซิร์ฟเวอร์โดยไม่ส่งกลับมายังเบราว์เซอร์
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="ปิดหน้าต่าง"
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 sm:p-6 space-y-5">
          {errorMsg && (
            <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
              <span>{errorMsg}</span>
            </div>
          )}

          {testResult && (
            <div
              className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-sm ${
                testResult.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-rose-200 bg-rose-50 text-rose-900'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
              )}
              <div className="min-w-0">
                <div className="font-medium">
                  {testResult.summary}{' '}
                  <span className="font-mono tabular-nums">({testResult.latencyMs}ms)</span>
                </div>
                {testResult.errorMessage && (
                  <div className="text-xs mt-0.5 opacity-90 break-words">
                    {testResult.errorMessage}
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                ชื่อโปรเจค (Project Name) *
              </label>
              <input
                type="text"
                required
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="เช่น Production E-Commerce DB"
                className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                อีเมลโปรเจค (Project Email) *
              </label>
              <input
                type="email"
                required
                value={projectEmail}
                onChange={(e) => setProjectEmail(e.target.value)}
                placeholder="devops@company.com"
                className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              รายละเอียดการทำงาน (Operation Description) *
            </label>
            <input
              type="text"
              required
              value={operationDesc}
              onChange={(e) => setOperationDesc(e.target.value)}
              placeholder="เช่น Keep-Alive ป้องกัน Pause และส่งแจ้งเตือนออเดอร์ใหม่"
              className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              URL หน้าเพจของระบบ (System Page URL)
            </label>
            <div className="relative">
              <Globe className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="url"
                value={appPageUrl}
                onChange={(e) => setAppPageUrl(e.target.value)}
                placeholder="https://your-app.com หรือ https://username.github.io/project"
                className="w-full rounded-xl border border-slate-200 pl-10 pr-3.5 py-2.5 text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
              />
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              ลิงก์หน้าเว็บหรือแอปพลิเคชันที่ใช้ฐานข้อมูลนี้ เพื่อเปิดดูได้ทันทีจากการ์ดฐานข้อมูลที่เชื่อมต่อ (ไม่บังคับ)
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Supabase Project URL *
              </label>
              <input
                type="url"
                required
                value={supabaseUrl}
                onChange={(e) => setSupabaseUrl(e.target.value)}
                placeholder="https://your-project.supabase.co"
                className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Supabase Secret Key / API Key {editingProject ? '(เว้นว่างหากใช้คีย์เดิม)' : '*'}
              </label>
              <div className="relative">
                <input
                  type={showKey ? 'text' : 'password'}
                  required={!editingProject}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={
                    editingProject
                      ? `คีย์ปัจจุบัน: ${editingProject.key_preview}`
                      : 'sb_secret_... หรือ service_role (แนะนำเพื่ออ่านโควต้า DB/MAU/Storage)'
                  }
                  className="w-full rounded-xl border border-slate-200 pl-3.5 pr-10 py-2.5 text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  aria-label={showKey ? 'ซ่อน API Key' : 'แสดง API Key'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
                >
                  {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                โหมดการกระตุ้น (Trigger Mode)
              </label>
              <select
                value={triggerMode}
                onChange={(e) => {
                  const next = e.target.value as TriggerMode;
                  setTriggerMode(next);
                  if ((next === 'edge_function' || next === 'edge_and_db') && !targetResource) {
                    setTargetResource('auto-trigger-notify');
                  }
                }}
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
              >
                {(Object.keys(TRIGGER_MODE_LABELS) as TriggerMode[]).map((mode) => (
                  <option key={mode} value={mode}>
                    {TRIGGER_MODE_LABELS[mode]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                {triggerMode === 'rest_heartbeat'
                  ? 'ชื่อตารางเป้าหมาย (ไม่ระบุ = REST Health Check)'
                  : triggerMode === 'rpc_function'
                    ? 'ชื่อ PostgreSQL RPC Function'
                    : 'ชื่อ Supabase Edge Function Slug'}
              </label>
              <input
                type="text"
                value={targetResource}
                onChange={(e) => setTargetResource(e.target.value)}
                placeholder={
                  triggerMode === 'rest_heartbeat'
                    ? 'supapulse_heartbeats (หรือเว้นว่าง)'
                    : triggerMode === 'rpc_function'
                      ? 'supapulse_ping'
                      : 'auto-trigger-notify'
                }
                className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                ความถี่การกระตุ้นอัตโนมัติ
              </label>
              <select
                value={scheduleMinutes}
                onChange={(e) => setScheduleMinutes(Number(e.target.value))}
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
              >
                {SCHEDULE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                เกณฑ์เตือนความหน่วง (ms)
              </label>
              <input
                type="number"
                min={200}
                max={30000}
                step={100}
                value={latencyThresholdMs}
                onChange={(e) => setLatencyThresholdMs(Number(e.target.value) || 2500)}
                className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                สีประจำฐานข้อมูลบนกราฟ
              </label>
              <div className="flex items-center gap-2 pt-1.5">
                {COLOR_OPTIONS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => setColorTag(hex)}
                    aria-label={`เลือกสี ${hex}`}
                    className={`h-7 w-7 rounded-lg transition-transform ${
                      colorTag === hex ? 'ring-2 ring-offset-2 ring-slate-900 scale-105' : 'opacity-80 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-xl border border-slate-200/90 bg-slate-50/70 p-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                ชื่อ SQL RPC Function วัด Database size จริง
              </label>
              <input
                type="text"
                value={metricsRpcName}
                onChange={(e) => setMetricsRpcName(e.target.value)}
                placeholder="supapulse_get_project_metrics"
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                ต้องรันสร้างฟังก์ชันนี้ใน SQL Editor และใช้คู่กับ Secret Key (service_role)
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                โควต้า Database Size สูงสุด (MB)
              </label>
              <input
                type="number"
                min={50}
                max={10000000}
                step={50}
                value={databaseLimitMb}
                onChange={(e) => setDatabaseLimitMb(Number(e.target.value) || 500)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                แผน Free = 500 MB, แผน Pro = 8000 MB ขึ้นไป
              </p>
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-4 space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
              <span>การตั้งค่าการทำงานและการแจ้งเตือนเรียลไทม์</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-sm text-slate-700">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span>เปิดใช้งานระบบกระตุ้นอัตโนมัติ</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={notifyOnSuccess}
                  onChange={(e) => setNotifyOnSuccess(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span>แจ้งเตือนเมื่อกระตุ้นสำเร็จ</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={notifyOnError}
                  onChange={(e) => setNotifyOnError(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span>แจ้งเตือนทันทีเมื่อเกิดข้อผิดพลาด</span>
              </label>
              {!editingProject && (
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={triggerImmediately}
                    onChange={(e) => setTriggerImmediately(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>ทดสอบกระตุ้นการทำงานทันทีหลังบันทึก</span>
                </label>
              )}
            </div>
          </div>

          <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={handleTestConnection}
              disabled={testing || submitting}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {testing && <Loader2 className="h-4 w-4 animate-spin" />}
              ทดสอบการเชื่อมต่อ Supabase
            </button>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl px-4 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-100 whitespace-nowrap shrink-0"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                {editingProject ? 'บันทึกการแก้ไข' : 'บันทึกและเชื่อมต่อฐานข้อมูล'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
