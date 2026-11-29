import { useMemo, useState } from 'react';
import { Download, Search, X } from 'lucide-react';
import {
  formatThaiDateTime,
  STATUS_LABELS,
  TRIGGER_MODE_LABELS,
  TRIGGER_SOURCE_LABELS,
  type LogStatus,
  type SupabaseProject,
  type TriggerLog,
  type TriggerSource,
} from '../types';

interface LogsViewProps {
  logs: TriggerLog[];
  projects: SupabaseProject[];
  dateFilter: string;
  onChangeDateFilter: (date: string) => void;
}

export function LogsView({
  logs,
  projects,
  dateFilter,
  onChangeDateFilter,
}: LogsViewProps) {
  const [projectFilter, setProjectFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | LogStatus>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | TriggerSource>('all');
  const [search, setSearch] = useState('');
  const [inspectedLog, setInspectedLog] = useState<TriggerLog | null>(null);

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((log) => {
      if (projectFilter !== 'all' && log.project_id !== projectFilter) return false;
      if (statusFilter !== 'all' && log.status !== statusFilter) return false;
      if (sourceFilter !== 'all' && log.trigger_source !== sourceFilter) return false;
      if (dateFilter && log.triggered_at.slice(0, 10) !== dateFilter) return false;
      if (q) {
        const hay = `${log.project_name} ${log.response_summary} ${log.error_message ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [logs, projectFilter, statusFilter, sourceFilter, dateFilter, search]);

  function handleExportCsv() {
    const headers = [
      'triggered_at',
      'project_name',
      'status',
      'http_status',
      'latency_ms',
      'trigger_source',
      'trigger_mode',
      'response_summary',
      'error_message',
    ];
    const escapeCell = (val: unknown) => {
      const str = String(val ?? '').replace(/"/g, '""');
      return `"${str}"`;
    };
    const rows = filteredLogs.map((l) =>
      [
        l.triggered_at,
        l.project_name,
        l.status,
        l.http_status ?? '',
        l.latency_ms,
        l.trigger_source,
        l.trigger_mode,
        l.response_summary,
        l.error_message ?? '',
      ]
        .map(escapeCell)
        .join(',')
    );
    const csv = '\uFEFF' + [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `supapulse-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-5 border-b border-slate-100">
        <div>
          <h2 className="text-base sm:text-lg font-semibold text-slate-900">
            บันทึก Log สถานะการทำงาน
          </h2>
          <p className="mt-0.5 text-xs sm:text-sm text-slate-500">
            แสดงผล{' '}
            <span className="font-mono tabular-nums font-medium text-slate-800">
              {filteredLogs.length}
            </span>{' '}
            รายการ (คลิกที่แถวเพื่อดูรายละเอียดการตอบกลับ)
          </p>
        </div>

        <button
          type="button"
          onClick={handleExportCsv}
          disabled={filteredLogs.length === 0}
          className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <Download className="h-3.5 w-3.5" />
          ส่งออก CSV
        </button>
      </div>

      {/* Filters Toolbar */}
      <div className="py-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
        <div className="relative lg:col-span-2">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ค้นหาชื่อโปรเจค ข้อความตอบกลับ หรือข้อผิดพลาด..."
            className="w-full rounded-xl border border-slate-200 pl-9 pr-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
          />
        </div>

        <select
          aria-label="กรองตามฐานข้อมูล"
          value={projectFilter}
          onChange={(e) => setProjectFilter(e.target.value)}
          className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 focus:border-emerald-500 focus:outline-none"
        >
          <option value="all">ทุกฐานข้อมูล</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.project_name}
            </option>
          ))}
        </select>

        <select
          aria-label="กรองตามสถานะ"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | LogStatus)}
          className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 focus:border-emerald-500 focus:outline-none"
        >
          <option value="all">ทุกสถานะ</option>
          <option value="success">สำเร็จ</option>
          <option value="warning">ช้ากว่าเกณฑ์</option>
          <option value="error">ล้มเหลว</option>
        </select>

        <div className="flex items-center gap-2">
          <input
            type="date"
            aria-label="กรองตามวันที่"
            value={dateFilter}
            onChange={(e) => onChangeDateFilter(e.target.value)}
            className="flex-1 rounded-xl border border-slate-200 px-3 py-2 text-xs font-mono text-slate-700 focus:border-emerald-500 focus:outline-none"
          />
          {dateFilter && (
            <button
              type="button"
              onClick={() => onChangeDateFilter('')}
              aria-label="ล้างตัวกรองวันที่"
              className="p-2 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Desktop Table */}
      {filteredLogs.length === 0 ? (
        <div className="py-14 text-center border border-dashed border-slate-200 rounded-xl text-sm text-slate-500">
          ยังไม่มีข้อมูล Log ที่ตรงกับเงื่อนไข
        </div>
      ) : (
        <>
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  <th className="py-2.5 pr-4">เวลา</th>
                  <th className="py-2.5 pr-4">ฐานข้อมูล</th>
                  <th className="py-2.5 pr-4">แหล่งกระตุ้น</th>
                  <th className="py-2.5 pr-4">สถานะ</th>
                  <th className="py-2.5 pr-4 text-right">ความหน่วง</th>
                  <th className="py-2.5">สรุปผลลัพธ์</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredLogs.map((log) => (
                  <tr
                    key={log.id}
                    onClick={() => setInspectedLog(log)}
                    className="cursor-pointer hover:bg-slate-50/80 transition-colors"
                  >
                    <td className="py-3 pr-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {formatThaiDateTime(log.triggered_at)}
                    </td>
                    <td className="py-3 pr-4 font-medium text-slate-900 whitespace-nowrap">
                      <span className="inline-flex items-center gap-2">
                        <span
                          className="h-2 w-2 rounded-xs shrink-0"
                          style={{ backgroundColor: log.color_tag }}
                        />
                        {log.project_name}
                      </span>
                    </td>
                    <td className="py-3 pr-4 text-slate-600 whitespace-nowrap">
                      {TRIGGER_SOURCE_LABELS[log.trigger_source]}
                    </td>
                    <td className="py-3 pr-4 whitespace-nowrap">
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
                        {log.http_status ? ` · ${log.http_status}` : ''}
                      </span>
                    </td>
                    <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {log.latency_ms} ms
                    </td>
                    <td className="py-3 text-slate-600 max-w-md truncate">
                      {log.response_summary}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile Responsive Cards */}
          <div className="md:hidden space-y-2.5">
            {filteredLogs.map((log) => (
              <button
                key={log.id}
                type="button"
                onClick={() => setInspectedLog(log)}
                className="w-full text-left rounded-xl border border-slate-200 p-3.5 hover:bg-slate-50"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-sm font-semibold text-slate-900 truncate">
                    <span
                      className="h-2.5 w-2.5 rounded-xs shrink-0"
                      style={{ backgroundColor: log.color_tag }}
                    />
                    {log.project_name}
                  </span>
                  <span
                    className={`text-xs font-semibold shrink-0 ${
                      log.status === 'success'
                        ? 'text-emerald-700'
                        : log.status === 'warning'
                          ? 'text-amber-700'
                          : 'text-rose-700'
                    }`}
                  >
                    {STATUS_LABELS[log.status]}
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                  {formatThaiDateTime(log.triggered_at)} · {log.latency_ms} ms ·{' '}
                  {TRIGGER_SOURCE_LABELS[log.trigger_source]}
                </div>
                <p className="mt-1.5 text-xs text-slate-600 line-clamp-2">
                  {log.response_summary}
                </p>
              </button>
            ))}
          </div>
        </>
      )}

      {/* Source filter quick selector at bottom */}
      <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2 text-xs">
        <span className="text-slate-500">แหล่งที่มา:</span>
        {(['all', 'auto_schedule', 'manual', 'edge_webhook', 'github_action'] as const).map(
          (src) => (
            <button
              key={src}
              type="button"
              onClick={() => setSourceFilter(src)}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap shrink-0 ${
                sourceFilter === src
                  ? 'bg-emerald-50 text-emerald-800'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {src === 'all' ? 'ทั้งหมด' : TRIGGER_SOURCE_LABELS[src]}
            </button>
          )
        )}
      </div>

      {/* Log Payload Inspector Modal */}
      {inspectedLog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-[1px]">
          <div className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-xl p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">รายละเอียด Log การทำงาน</h3>
              <button
                type="button"
                onClick={() => setInspectedLog(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2 text-xs border-y border-slate-100 py-3">
              <div className="flex justify-between">
                <span className="text-slate-500">ฐานข้อมูล</span>
                <span className="font-semibold text-slate-900">{inspectedLog.project_name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">เวลา</span>
                <span className="font-mono tabular-nums text-slate-800">
                  {formatThaiDateTime(inspectedLog.triggered_at)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">โหมด</span>
                <span className="text-slate-800">
                  {TRIGGER_MODE_LABELS[inspectedLog.trigger_mode]}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">HTTP Status / ความหน่วง</span>
                <span className="font-mono tabular-nums text-slate-800">
                  {inspectedLog.http_status ?? '—'} · {inspectedLog.latency_ms} ms
                </span>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-700">ผลการตอบกลับจาก Supabase</div>
              <pre className="rounded-xl bg-slate-950 text-slate-100 p-3.5 text-xs font-mono overflow-x-auto whitespace-pre-wrap break-words">
                {inspectedLog.response_summary}
                {inspectedLog.error_message ? `\n\nError:\n${inspectedLog.error_message}` : ''}
              </pre>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
