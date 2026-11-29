import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCheck,
  CheckCircle2,
  Info,
  Loader2,
  SlidersHorizontal,
  Trash2,
  Volume2,
  XCircle,
} from 'lucide-react';
import {
  formatThaiDateTime,
  type NotificationItem,
  type NotificationSettings,
  type NotificationSeverity,
} from '../types';
import { playNotificationChime } from '../utils/sound';

interface NotificationCenterProps {
  notifications: NotificationItem[];
  settings: NotificationSettings;
  onMarkRead: (id: string) => Promise<void>;
  onMarkAllRead: () => Promise<void>;
  onClearAll: () => Promise<void>;
  onUpdateSettings: (updates: Partial<NotificationSettings>) => Promise<void>;
}

export function NotificationCenter({
  notifications,
  settings,
  onMarkRead,
  onMarkAllRead,
  onClearAll,
  onUpdateSettings,
}: NotificationCenterProps) {
  const [severityFilter, setSeverityFilter] = useState<'all' | NotificationSeverity>('all');
  const [defaultEmail, setDefaultEmail] = useState(settings.default_alert_email);
  const [webhookUrl, setWebhookUrl] = useState(settings.webhook_forward_url);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    setDefaultEmail(settings.default_alert_email);
    setWebhookUrl(settings.webhook_forward_url);
  }, [settings]);

  const filtered = notifications.filter((n) =>
    severityFilter === 'all' ? true : n.severity === severityFilter
  );

  async function handleToggleBrowserPush(enabled: boolean) {
    if (enabled && 'Notification' in window) {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        setSaveError('เบราว์เซอร์ไม่อนุญาตการแจ้งเตือน กรุณาเปิดสิทธิ์ Notification ที่แถบที่อยู่');
        return;
      }
    }
    setSaveError('');
    await onUpdateSettings({ browser_push: enabled });
  }

  async function handleSavePreferences(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveMessage('');
    setSaveError('');
    try {
      await onUpdateSettings({
        default_alert_email: defaultEmail.trim(),
        webhook_forward_url: webhookUrl.trim(),
      });
      setSaveMessage('บันทึกการตั้งค่าการแจ้งเตือนเรียบร้อยแล้ว');
      setTimeout(() => setSaveMessage(''), 2500);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'ไม่สามารถบันทึกการตั้งค่าได้');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Live Notification Feed */}
      <section className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <div className="flex items-center gap-2 text-slate-900">
              <Bell className="h-5 w-5 text-emerald-600 shrink-0" />
              <h2 className="text-base sm:text-lg font-semibold">การแจ้งเตือนแบบเรียลไทม์</h2>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              อัปเดตอัตโนมัติผ่าน WebSocket เมื่อมีการกระตุ้นหรือรับ Webhook จาก Supabase
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onMarkAllRead}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              อ่านทั้งหมด
            </button>
            <button
              type="button"
              onClick={onClearAll}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 whitespace-nowrap shrink-0"
            >
              <Trash2 className="h-3.5 w-3.5" />
              ล้างทั้งหมด
            </button>
          </div>
        </div>

        <div className="pt-4 pb-3 flex flex-wrap items-center gap-1.5">
          {(['all', 'success', 'warning', 'error', 'info'] as const).map((sev) => (
            <button
              key={sev}
              type="button"
              onClick={() => setSeverityFilter(sev)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                severityFilter === sev
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-600 hover:text-slate-900'
              }`}
            >
              {sev === 'all'
                ? 'ทั้งหมด'
                : sev === 'success'
                  ? 'สำเร็จ'
                  : sev === 'warning'
                    ? 'คำเตือน'
                    : sev === 'error'
                      ? 'ข้อผิดพลาด'
                      : 'Trigger เรียลไทม์'}
            </button>
          ))}
        </div>

        <div className="space-y-2.5 max-h-[560px] overflow-y-auto pr-1">
          {filtered.length === 0 ? (
            <div className="py-12 text-center border border-dashed border-slate-200 rounded-xl text-sm text-slate-500">
              ยังไม่มีการแจ้งเตือนในหมวดหมู่นี้
            </div>
          ) : (
            filtered.map((item) => {
              const Icon =
                item.severity === 'success'
                  ? CheckCircle2
                  : item.severity === 'warning'
                    ? AlertTriangle
                    : item.severity === 'error'
                      ? XCircle
                      : Info;
              const iconColor =
                item.severity === 'success'
                  ? 'text-emerald-600'
                  : item.severity === 'warning'
                    ? 'text-amber-600'
                    : item.severity === 'error'
                      ? 'text-rose-600'
                      : 'text-sky-600';

              return (
                <div
                  key={item.id}
                  onClick={() => {
                    if (!item.is_read) void onMarkRead(item.id);
                  }}
                  className={`cursor-pointer rounded-xl border p-3.5 transition-colors ${
                    item.is_read
                      ? 'border-slate-100 bg-white hover:bg-slate-50/70'
                      : 'border-emerald-200 bg-emerald-50/40 hover:bg-emerald-50/70'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <Icon className={`h-4 w-4 shrink-0 mt-0.5 ${iconColor}`} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900 truncate">
                          {item.title}
                        </span>
                        {!item.is_read && (
                          <span className="text-[11px] font-semibold text-emerald-700 whitespace-nowrap shrink-0">
                            ใหม่
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-slate-600 break-words">{item.message}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-400 font-mono tabular-nums">
                        <span>{item.project_name}</span>
                        <span aria-hidden="true">·</span>
                        <span>{item.channel}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatThaiDateTime(item.created_at)}</span>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Customizable Notification Preferences */}
      <section className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 h-fit">
        <div className="pb-4 border-b border-slate-100">
          <div className="flex items-center gap-2 text-slate-900">
            <SlidersHorizontal className="h-5 w-5 text-sky-600 shrink-0" />
            <h2 className="text-base sm:text-lg font-semibold">ปรับแต่งการแจ้งเตือน</h2>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            กำหนดช่องทางและพฤติกรรมการแจ้งเตือนสำหรับผู้ใช้แบบเรียลไทม์
          </p>
        </div>

        <div className="pt-4 space-y-4">
          <div className="space-y-3">
            <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 p-3.5 cursor-pointer hover:bg-slate-50/70">
              <div>
                <div className="text-sm font-medium text-slate-900">แสดง Toast เรียลไทม์บนหน้าเว็บ</div>
                <div className="text-xs text-slate-500">ป๊อปอัปมุมขวาบนทันทีที่ฐานข้อมูลถูกกระตุ้น</div>
              </div>
              <input
                type="checkbox"
                checked={settings.realtime_toast}
                onChange={(e) => void onUpdateSettings({ realtime_toast: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
            </label>

            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 p-3.5">
              <label className="flex-1 cursor-pointer">
                <div className="text-sm font-medium text-slate-900">เสียงแจ้งเตือน (Audio Chime)</div>
                <div className="text-xs text-slate-500">เล่นเสียงเตือนนุ่มนวลเมื่อมีเหตุการณ์ใหม่</div>
              </label>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => playNotificationChime('success')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
                >
                  <Volume2 className="h-3.5 w-3.5" /> ทดสอบเสียง
                </button>
                <input
                  type="checkbox"
                  checked={settings.sound_enabled}
                  onChange={(e) => void onUpdateSettings({ sound_enabled: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
              </div>
            </div>

            <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 p-3.5 cursor-pointer hover:bg-slate-50/70">
              <div>
                <div className="text-sm font-medium text-slate-900">การแจ้งเตือนบนเดสก์ท็อป (Browser Push)</div>
                <div className="text-xs text-slate-500">แจ้งเตือนแม้พับหน้าต่างเบราว์เซอร์อยู่</div>
              </div>
              <input
                type="checkbox"
                checked={settings.browser_push}
                onChange={(e) => void handleToggleBrowserPush(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
            </label>

            <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 p-3.5 cursor-pointer hover:bg-slate-50/70">
              <div>
                <div className="text-sm font-medium text-slate-900">ระบุอีเมลผู้รับผิดชอบในแจ้งเตือน</div>
                <div className="text-xs text-slate-500">แนบอีเมลโปรเจคในรายการแจ้งเตือนและ Webhook</div>
              </div>
              <input
                type="checkbox"
                checked={settings.email_alert_enabled}
                onChange={(e) => void onUpdateSettings({ email_alert_enabled: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
            </label>
          </div>

          <form onSubmit={handleSavePreferences} className="space-y-3 pt-2 border-t border-slate-100">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                อีเมลหลักสำหรับรับสรุปแจ้งเตือน (Default Alert Email)
              </label>
              <input
                type="email"
                value={defaultEmail}
                onChange={(e) => setDefaultEmail(e.target.value)}
                placeholder="alerts@yourdomain.com"
                className="w-full rounded-xl border border-slate-200 px-3.5 py-2 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Outbound Webhook Forward URL (Discord / Slack / Relay)
              </label>
              <input
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://hooks.slack.com/services/..."
                className="w-full rounded-xl border border-slate-200 px-3.5 py-2 text-sm font-mono text-slate-900 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            {saveError && <p className="text-xs text-rose-600">{saveError}</p>}
            {saveMessage && <p className="text-xs text-emerald-700 font-medium">{saveMessage}</p>}

            <button
              type="submit"
              disabled={saving}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              บันทึกการตั้งค่าช่องทางแจ้งเตือน
            </button>
          </form>
        </div>
      </section>
    </div>
  );
}
