import { useMemo, useState } from 'react';
import { BarChart3, Clock3 } from 'lucide-react';
import {
  formatShortDate,
  type DailyAnalyticsPoint,
  type SupabaseProject,
} from '../types';

interface AnalyticsChartsProps {
  days: DailyAnalyticsPoint[];
  projects: SupabaseProject[];
  selectedDays: number;
  onChangeDays: (days: number) => void;
  selectedDateFilter: string;
  onSelectDateFilter: (date: string) => void;
  onSelectProject: (project: SupabaseProject) => void;
}

export function AnalyticsCharts({
  days,
  projects,
  selectedDays,
  onChangeDays,
  selectedDateFilter,
  onSelectDateFilter,
  onSelectProject,
}: AnalyticsChartsProps) {
  const [hoveredDay, setHoveredDay] = useState<DailyAnalyticsPoint | null>(null);
  const [filterProjectId, setFilterProjectId] = useState<string>('all');

  const filteredDays = useMemo(() => {
    if (filterProjectId === 'all') return days;
    return days.map((d) => {
      const match = d.byProject.find((p) => p.projectId === filterProjectId);
      const count = match?.count ?? 0;
      const errors = match?.errors ?? 0;
      return {
        ...d,
        total: count,
        error: errors,
        success: Math.max(0, count - errors),
        byProject: match ? [match] : [],
      };
    });
  }, [days, filterProjectId]);

  const maxTotal = useMemo(() => {
    const m = Math.max(...filteredDays.map((d) => d.total), 0);
    return m > 0 ? m : 4;
  }, [filteredDays]);

  const maxLatency = useMemo(() => {
    const m = Math.max(...projects.map((p) => p.avg_latency_ms || 0), 0);
    return m > 0 ? m : 500;
  }, [projects]);

  const activeProjectsInPeriod = useMemo(() => {
    const map = new Map<string, { projectId: string; projectName: string; colorTag: string; total: number }>();
    for (const p of projects) {
      map.set(p.id, {
        projectId: p.id,
        projectName: p.project_name,
        colorTag: p.color_tag,
        total: 0,
      });
    }
    for (const d of filteredDays) {
      for (const item of d.byProject) {
        const cur = map.get(item.projectId) ?? {
          projectId: item.projectId,
          projectName: item.projectName,
          colorTag: item.colorTag,
          total: 0,
        };
        cur.total += item.count;
        map.set(item.projectId, cur);
      }
    }
    return Array.from(map.values());
  }, [filteredDays, projects]);

  const totalInWindow = useMemo(
    () => filteredDays.reduce((acc, d) => acc + d.total, 0),
    [filteredDays]
  );

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
      {/* Stacked Daily Trigger Activity by Database */}
      <section className="xl:col-span-8 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-5 border-b border-slate-100">
          <div>
            <div className="flex items-center gap-2 text-slate-900">
              <BarChart3 className="h-5 w-5 text-emerald-600 shrink-0" />
              <h2 className="text-base sm:text-lg font-semibold tracking-tight">
                สถิติการกระตุ้นฐานข้อมูลรายวัน
              </h2>
            </div>
            <p className="mt-1 text-xs sm:text-sm text-slate-500">
              แสดงจำนวนครั้งที่กระตุ้นแยกตามวันและฐานข้อมูล · รวม{' '}
              <span className="font-mono tabular-nums font-medium text-slate-800">
                {totalInWindow}
              </span>{' '}
              ครั้ง ใน {selectedDays} วันล่าสุด (คลิกแท่งกราฟเพื่อกรอง Log)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="กรองตามฐานข้อมูล"
              value={filterProjectId}
              onChange={(e) => setFilterProjectId(e.target.value)}
              className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 focus:border-emerald-500 focus:outline-none"
            >
              <option value="all">ทุกฐานข้อมูล ({projects.length})</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.project_name}
                </option>
              ))}
            </select>

            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {[7, 14, 30].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => onChangeDays(d)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    selectedDays === d
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {d} วัน
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Chart Area */}
        <div className="relative pt-6">
          {/* Hover summary strip */}
          <div className="min-h-[32px] mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 bg-slate-50 rounded-xl px-3.5 py-2 border border-slate-100">
            {hoveredDay ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-slate-900">
                    {formatShortDate(hoveredDay.date)} ({hoveredDay.date})
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-emerald-700">
                    รวม {hoveredDay.total} ครั้ง
                  </span>
                  {hoveredDay.error > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-rose-600">
                        ผิดพลาด {hoveredDay.error}
                      </span>
                    </>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {hoveredDay.byProject.length === 0 ? (
                    <span className="text-slate-400">ไม่มีการกระตุ้นในวันนี้</span>
                  ) : (
                    hoveredDay.byProject.map((bp) => (
                      <span key={bp.projectId} className="inline-flex items-center gap-1.5">
                        <span
                          className="h-2 w-2 rounded-xs shrink-0"
                          style={{ backgroundColor: bp.colorTag }}
                        />
                        <span>{bp.projectName}:</span>
                        <span className="font-mono tabular-nums font-semibold text-slate-900">
                          {bp.count}
                        </span>
                      </span>
                    ))
                  )}
                </div>
              </>
            ) : (
              <div className="flex w-full items-center justify-between">
                <span>วางเมาส์เหนือแท่งกราฟเพื่อดูรายชื่อฐานข้อมูลที่ถูกกระตุ้นในวันนั้น</span>
                {selectedDateFilter && (
                  <button
                    type="button"
                    onClick={() => onSelectDateFilter('')}
                    className="text-sky-600 hover:text-sky-700 font-medium whitespace-nowrap shrink-0"
                  >
                    ล้างตัวกรองวันที่ ({selectedDateFilter})
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="overflow-x-auto pb-2">
            <div className="min-w-[480px]">
              {/* Grid lines + Bars */}
              <div className="relative h-56 flex items-end gap-1.5 sm:gap-2 pt-4 pb-1 border-b border-slate-200">
                {/* Horizontal guide lines */}
                <div className="pointer-events-none absolute inset-0 flex flex-col justify-between pb-1">
                  {[1, 0.75, 0.5, 0.25, 0].map((ratio) => (
                    <div key={ratio} className="flex items-center w-full">
                      <span className="w-7 text-[10px] font-mono tabular-nums text-slate-400 text-right pr-1.5">
                        {Math.round(maxTotal * ratio)}
                      </span>
                      <div className="flex-1 border-t border-dashed border-slate-100" />
                    </div>
                  ))}
                </div>

                <div className="relative z-10 flex-1 h-full flex items-end gap-1.5 sm:gap-2 pl-8">
                  {filteredDays.map((day) => {
                    const isSelected = selectedDateFilter === day.date;
                    const heightPct = Math.max(
                      day.total > 0 ? 6 : 0,
                      Math.round((day.total / maxTotal) * 100)
                    );
                    return (
                      <button
                        key={day.date}
                        type="button"
                        onMouseEnter={() => setHoveredDay(day)}
                        onMouseLeave={() => setHoveredDay(null)}
                        onClick={() =>
                          onSelectDateFilter(selectedDateFilter === day.date ? '' : day.date)
                        }
                        aria-label={`${day.date}: กระตุ้น ${day.total} ครั้ง`}
                        className={`group flex-1 h-full flex flex-col justify-end items-center rounded-t-md transition-colors focus:outline-none ${
                          isSelected ? 'bg-sky-50/70' : 'hover:bg-slate-50/80'
                        }`}
                      >
                        <div
                          className="w-full max-w-[30px] flex flex-col-reverse overflow-hidden rounded-t-md transition-all duration-200"
                          style={{ height: `${heightPct}%` }}
                        >
                          {day.byProject.map((proj) => {
                            const segPct = day.total > 0 ? (proj.count / day.total) * 100 : 0;
                            return (
                              <div
                                key={proj.projectId}
                                style={{
                                  height: `${segPct}%`,
                                  backgroundColor: proj.colorTag,
                                }}
                                className="w-full border-t border-white/40 first:border-t-0 transition-opacity group-hover:opacity-90"
                              />
                            );
                          })}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* X-axis Labels */}
              <div className="flex items-center gap-1.5 sm:gap-2 pl-8 pt-2">
                {filteredDays.map((day, idx) => {
                  const showLabel =
                    filteredDays.length <= 14 || idx % 2 === 0 || idx === filteredDays.length - 1;
                  const isSelected = selectedDateFilter === day.date;
                  return (
                    <div key={day.date} className="flex-1 text-center">
                      {showLabel ? (
                        <span
                          className={`text-[10px] sm:text-[11px] font-mono tabular-nums ${
                            isSelected ? 'font-bold text-sky-600' : 'text-slate-500'
                          }`}
                        >
                          {day.date.slice(5)}
                        </span>
                      ) : (
                        <span className="text-[10px] text-transparent">.</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Database Color Legend */}
          {activeProjectsInPeriod.length > 0 && (
            <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-600">
              {activeProjectsInPeriod.map((item) => (
                <button
                  key={item.projectId}
                  type="button"
                  onClick={() =>
                    setFilterProjectId((prev) =>
                      prev === item.projectId ? 'all' : item.projectId
                    )
                  }
                  className={`inline-flex items-center gap-1.5 hover:text-slate-900 transition-colors ${
                    filterProjectId === item.projectId ? 'font-semibold text-slate-900 underline underline-offset-4' : ''
                  }`}
                >
                  <span
                    className="h-2.5 w-2.5 rounded-xs shrink-0"
                    style={{ backgroundColor: item.colorTag }}
                  />
                  <span>{item.projectName}</span>
                  <span className="font-mono tabular-nums text-slate-400">
                    ({item.total})
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Per-Database Performance & Latency Summary */}
      <section className="xl:col-span-4 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 flex flex-col">
        <div className="pb-4 border-b border-slate-100">
          <div className="flex items-center gap-2 text-slate-900">
            <Clock3 className="h-5 w-5 text-sky-600 shrink-0" />
            <h2 className="text-base sm:text-lg font-semibold tracking-tight">
              ประสิทธิภาพรายฐานข้อมูล
            </h2>
          </div>
          <p className="mt-1 text-xs sm:text-sm text-slate-500">
            อัตราความสำเร็จและความหน่วงเฉลี่ย (ms)
          </p>
        </div>

        <div className="flex-1 pt-4 space-y-4">
          {projects.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500">
              ยังไม่มีฐานข้อมูลที่เชื่อมต่อ เพิ่มโปรเจคเพื่อดูสถิติรายตัว
            </div>
          ) : (
            projects.map((proj) => {
              const rate =
                proj.total_runs > 0
                  ? Math.round((proj.success_runs / proj.total_runs) * 100)
                  : 100;
              const latencyWidth = Math.min(
                100,
                Math.max(8, Math.round(((proj.avg_latency_ms || 0) / maxLatency) * 100))
              );
              return (
                <button
                  key={proj.id}
                  type="button"
                  onClick={() => onSelectProject(proj)}
                  className="w-full text-left group rounded-xl p-3 border border-slate-100 hover:border-slate-300 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="h-2.5 w-2.5 rounded-xs shrink-0"
                        style={{ backgroundColor: proj.color_tag }}
                      />
                      <span className="text-sm font-semibold text-slate-900 truncate">
                        {proj.project_name}
                      </span>
                    </div>
                    <span className="text-xs font-mono tabular-nums font-medium text-emerald-700 shrink-0">
                      {proj.total_runs > 0 ? `${rate}% สำเร็จ` : 'พร้อมทำงาน'}
                    </span>
                  </div>

                  <div className="mt-1.5 flex items-center justify-between text-xs text-slate-500">
                    <span className="truncate">{proj.project_email}</span>
                    <span className="font-mono tabular-nums shrink-0">
                      {proj.avg_latency_ms > 0 ? `${proj.avg_latency_ms} ms` : '— ms'} ·{' '}
                      {proj.total_runs} รอบ
                    </span>
                  </div>

                  <div className="mt-2 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${proj.avg_latency_ms > 0 ? latencyWidth : 0}%`,
                        backgroundColor: proj.color_tag,
                      }}
                    />
                  </div>
                </button>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
