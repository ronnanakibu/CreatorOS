import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  GripVertical,
} from 'lucide-react';
import type { PlatformKey, PublishJob } from '../../shared/domain';
import { AppShell } from '../components/AppShell';
import { useAuth } from '../context/AuthContext';
import { apiRequest, ApiError } from '../lib/api';

type CalendarJob = PublishJob & { projectTitle: string };

const PLATFORM_LABELS: Record<PlatformKey, string> = {
  youtube: 'YouTube Shorts',
  instagram: 'Instagram Reels',
  tiktok: 'TikTok',
};

export function CalendarPage() {
  const { activeWorkspace } = useAuth();
  const [jobs, setJobs] = useState<CalendarJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'month' | 'week' | 'list'>('month');
  const [platformFilter, setPlatformFilter] = useState<'all' | PlatformKey>('all');
  const [selectedJob, setSelectedJob] = useState<CalendarJob | null>(null);

  // Drag-and-drop reschedule confirmation state
  const [draggingJobId, setDraggingJobId] = useState<string | null>(null);
  const [pendingReschedule, setPendingReschedule] = useState<{
    job: CalendarJob;
    targetDateStr: string;
  } | null>(null);
  const [rescheduling, setRescheduling] = useState(false);

  const [monthCursor, setMonthCursor] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });

  const loadJobs = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ jobs: CalendarJob[] }>(`/workspaces/${activeWorkspace.id}/publishing`);
      setJobs(res.jobs);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load calendar.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace?.id]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  const filteredJobs = useMemo(
    () => jobs.filter((j) => (platformFilter === 'all' ? true : j.platform === platformFilter)),
    [jobs, platformFilter]
  );

  const year = monthCursor.getFullYear();
  const month = monthCursor.getMonth();
  const firstDayOfWeek = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const itemsForDate = useCallback(
    (dateStr: string) =>
      filteredJobs.filter((j) => {
        const effective =
          (j.status === 'MANUALLY_PUBLISHED' || j.status === 'PUBLISHED_API') &&
          j.userProvidedPublishedAt
            ? j.userProvidedPublishedAt.slice(0, 10)
            : j.plannedDate
              ? j.plannedDate.slice(0, 10)
              : null;
        return effective === dateStr;
      }),
    [filteredJobs]
  );

  const calendarCells = useMemo(() => {
    const cells: Array<{ dateStr: string | null; dayNum: number | null; items: CalendarJob[] }> = [];
    for (let i = 0; i < firstDayOfWeek; i++) {
      cells.push({ dateStr: null, dayNum: null, items: [] });
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      cells.push({ dateStr, dayNum: day, items: itemsForDate(dateStr) });
    }
    return cells;
  }, [year, month, firstDayOfWeek, daysInMonth, itemsForDate]);

  const weekCells = useMemo(() => {
    const now = new Date();
    const startOfWeek = new Date(now);
    startOfWeek.setDate(now.getDate() - now.getDay());
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(startOfWeek);
      d.setDate(startOfWeek.getDate() + i);
      const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return {
        dateStr,
        label: d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }),
        items: itemsForDate(dateStr),
      };
    });
  }, [itemsForDate]);

  const monthLabel = monthCursor.toLocaleString('en-US', { month: 'long', year: 'numeric' });

  const handleDropOnDate = (dateStr: string) => {
    if (!draggingJobId) return;
    const job = jobs.find((j) => j.id === draggingJobId);
    setDraggingJobId(null);
    if (!job) return;
    if (job.status === 'MANUALLY_PUBLISHED' || job.status === 'PUBLISHED_API') {
      setError('Confirmed published posts cannot be dragged to a new planned date.');
      return;
    }
    setPendingReschedule({ job, targetDateStr: dateStr });
  };

  const confirmReschedule = async () => {
    if (!activeWorkspace || !pendingReschedule) return;
    setRescheduling(true);
    setError(null);
    setNotice(null);
    try {
      const iso = `${pendingReschedule.targetDateStr}T16:00:00.000Z`;
      await apiRequest(`/workspaces/${activeWorkspace.id}/publishing/${pendingReschedule.job.id}`, {
        method: 'PATCH',
        body: { plannedDate: iso },
      });
      setNotice(
        `Rescheduled "${pendingReschedule.job.projectTitle}" (${PLATFORM_LABELS[pendingReschedule.job.platform]}) to ${pendingReschedule.targetDateStr}.`
      );
      setPendingReschedule(null);
      await loadJobs();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to reschedule destination entry.');
    } finally {
      setRescheduling(false);
    }
  };

  const hasPlatformConflict = (items: CalendarJob[]) => {
    const seen = new Set<string>();
    for (const item of items) {
      if (seen.has(item.platform)) return true;
      seen.add(item.platform);
    }
    return false;
  };

  return (
    <AppShell breadcrumbs={[{ label: 'Editorial Calendar' }]}>
      <div className="space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl lg:text-[28px] font-semibold text-[#F3F5F7]">
              Editorial Calendar
            </h1>
            <p className="mt-1 text-sm text-[#A0AAB7]">
              Timezone:{' '}
              <span className="font-mono text-[#F3F5F7]">
                {activeWorkspace?.timezone || 'Asia/Jakarta'}
              </span>{' '}
              · Drag planned cards onto any date to reschedule (confirmation required). Manual Upload dates are reminders only.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center p-1 rounded-lg bg-[#151A22] border border-[#2A3340] gap-1">
              {(['all', 'youtube', 'instagram', 'tiktok'] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setPlatformFilter(key)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap ${
                    platformFilter === key ? 'bg-[#1B222D] text-[#F3F5F7]' : 'text-[#A0AAB7]'
                  }`}
                >
                  {key === 'all' ? 'All' : PLATFORM_LABELS[key].split(' ')[0]}
                </button>
              ))}
            </div>

            <div className="inline-flex items-center p-1 rounded-lg bg-[#151A22] border border-[#2A3340] gap-1">
              {(['month', 'week', 'list'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setViewMode(mode)}
                  className={`px-3 py-1 rounded-md text-xs font-medium capitalize ${
                    viewMode === mode ? 'bg-[#1B222D] text-[#F3F5F7]' : 'text-[#A0AAB7]'
                  }`}
                >
                  {mode === 'list' ? 'Schedule List' : mode}
                </button>
              ))}
            </div>
          </div>
        </div>

        {notice && (
          <div className="p-3.5 rounded-lg bg-[#14261D] border border-[#22C55E]/40 text-xs text-[#86EFAC]">
            {notice}
          </div>
        )}
        {error && (
          <div role="alert" className="p-3.5 rounded-lg bg-[#2A161A] border border-[#F87171]/40 text-xs text-[#FCA5A5]">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-8">
            {loading ? (
              <div className="h-80 rounded-xl bg-[#151A22] border border-[#2A3340] animate-pulse" />
            ) : viewMode === 'month' ? (
              <section className="bg-[#151A22] border border-[#2A3340] rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-[#2A3340] flex items-center justify-between">
                  <h2 className="font-display text-base font-semibold text-[#F3F5F7]">{monthLabel}</h2>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      aria-label="Previous month"
                      onClick={() => setMonthCursor(new Date(year, month - 1, 1))}
                      className="p-1.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-[#A0AAB7] hover:text-[#F3F5F7]"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      aria-label="Next month"
                      onClick={() => setMonthCursor(new Date(year, month + 1, 1))}
                      className="p-1.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-[#A0AAB7] hover:text-[#F3F5F7]"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-7 border-b border-[#2A3340] text-[11px] font-medium text-[#707C8C]">
                  {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                    <div key={d} className="px-2 py-2 text-center">
                      {d}
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-7 divide-x divide-y divide-[#2A3340]/70">
                  {calendarCells.map((cell, idx) => {
                    const conflict = hasPlatformConflict(cell.items);
                    return (
                      <div
                        key={idx}
                        onDragOver={(e) => {
                          if (cell.dateStr) e.preventDefault();
                        }}
                        onDrop={() => {
                          if (cell.dateStr) handleDropOnDate(cell.dateStr);
                        }}
                        className="min-h-[88px] sm:min-h-[104px] p-1.5 sm:p-2 bg-[#0D1015]/40"
                      >
                        {cell.dayNum !== null && (
                          <>
                            <div className="flex items-center justify-between">
                              <p className="text-[11px] font-mono tabular-nums text-[#707C8C]">
                                {cell.dayNum}
                              </p>
                              {conflict && (
                                <span title="Multiple posts for the same platform on this date">
                                  <AlertTriangle className="w-3 h-3 text-[#F59E0B]" />
                                </span>
                              )}
                            </div>
                            <div className="mt-1 space-y-1">
                              {cell.items.map((item) => {
                                const published =
                                  item.status === 'MANUALLY_PUBLISHED' ||
                                  item.status === 'PUBLISHED_API';
                                return (
                                  <button
                                    key={item.id}
                                    type="button"
                                    draggable={!published}
                                    onDragStart={() => setDraggingJobId(item.id)}
                                    onClick={() => setSelectedJob(item)}
                                    className={`w-full text-left px-1.5 py-1 rounded text-[11px] truncate border transition-colors flex items-center gap-1 ${
                                      published
                                        ? 'bg-[#14241B] border-[#4ADE80]/40 text-[#86EFAC]'
                                        : 'bg-[#1B222D] border-[#2A3340] text-[#F3F5F7] hover:border-[#8B7CFF] cursor-grab'
                                    }`}
                                  >
                                    {!published && <GripVertical className="w-2.5 h-2.5 shrink-0 opacity-60" />}
                                    <span className="truncate">
                                      {item.platform.slice(0, 2).toUpperCase()} · {item.projectTitle}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : viewMode === 'week' ? (
              <section className="grid grid-cols-1 sm:grid-cols-7 gap-2">
                {weekCells.map((day) => (
                  <div
                    key={day.dateStr}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => handleDropOnDate(day.dateStr)}
                    className="bg-[#151A22] border border-[#2A3340] rounded-xl p-3 min-h-[160px] space-y-2"
                  >
                    <p className="text-xs font-mono text-[#A0AAB7] border-b border-[#2A3340] pb-1.5">
                      {day.label}
                    </p>
                    {day.items.length === 0 ? (
                      <p className="text-[11px] text-[#707C8C]">Drop to schedule</p>
                    ) : (
                      day.items.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          draggable={item.status !== 'MANUALLY_PUBLISHED' && item.status !== 'PUBLISHED_API'}
                          onDragStart={() => setDraggingJobId(item.id)}
                          onClick={() => setSelectedJob(item)}
                          className="w-full text-left p-2 rounded-lg bg-[#0D1015] border border-[#2A3340] hover:border-[#8B7CFF] text-xs space-y-0.5"
                        >
                          <p className="font-medium text-[#F3F5F7] truncate">{item.projectTitle}</p>
                          <p className="text-[11px] text-[#A0AAB7]">{item.platform}</p>
                        </button>
                      ))
                    )}
                  </div>
                ))}
              </section>
            ) : (
              <section className="bg-[#151A22] border border-[#2A3340] rounded-xl divide-y divide-[#2A3340]">
                {filteredJobs.length === 0 ? (
                  <div className="p-8 text-center text-sm text-[#A0AAB7]">
                    No scheduled or published destination entries yet.
                  </div>
                ) : (
                  filteredJobs.map((job) => (
                    <button
                      key={job.id}
                      type="button"
                      onClick={() => setSelectedJob(job)}
                      className="w-full text-left px-5 py-4 hover:bg-[#1B222D]/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-[#F3F5F7] truncate">{job.projectTitle}</p>
                        <p className="text-xs text-[#A0AAB7] mt-0.5">
                          {PLATFORM_LABELS[job.platform]} · {job.deliveryMode} · {job.status.replace(/_/g, ' ')}
                        </p>
                      </div>
                      <div className="text-xs font-mono tabular-nums text-[#A0AAB7] shrink-0">
                        {(job.status === 'MANUALLY_PUBLISHED' || job.status === 'PUBLISHED_API') &&
                        job.userProvidedPublishedAt
                          ? `Confirmed: ${job.userProvidedPublishedAt.slice(0, 10)}`
                          : job.plannedDate
                            ? `Planned: ${job.plannedDate.slice(0, 10)}`
                            : 'Unscheduled'}
                      </div>
                    </button>
                  ))
                )}
              </section>
            )}
          </div>

          {/* Right Inspector Panel */}
          <aside className="lg:col-span-4 bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <CalendarIcon className="w-4 h-4 text-[#8B7CFF]" />
              <h2 className="font-display text-sm font-semibold text-[#F3F5F7]">
                Destination Schedule Inspector
              </h2>
            </div>

            {selectedJob ? (
              <div className="space-y-3 text-xs">
                <p className="text-sm font-semibold text-[#F3F5F7]">{selectedJob.projectTitle}</p>
                <div className="space-y-1.5 text-[#A0AAB7]">
                  <p>Platform: <span className="text-[#F3F5F7]">{PLATFORM_LABELS[selectedJob.platform]}</span></p>
                  <p>
                    Delivery Mode:{' '}
                    <span className="text-[#F3F5F7]">
                      {selectedJob.deliveryMode === 'MANUAL_UPLOAD'
                        ? 'Manual Upload (Reminder Only)'
                        : 'Official API'}
                    </span>
                  </p>
                  <p>Status: <span className="text-[#C8F36A]">{selectedJob.status.replace(/_/g, ' ')}</span></p>
                  <p>
                    Planned Date:{' '}
                    <span className="font-mono text-[#F3F5F7]">
                      {selectedJob.plannedDate ? `${selectedJob.plannedDate.slice(0, 10)} (${selectedJob.timezone})` : 'Not set'}
                    </span>
                  </p>
                  <p>
                    Confirmed Publish Date:{' '}
                    <span className="font-mono text-[#F3F5F7]">
                      {selectedJob.userProvidedPublishedAt || 'Not confirmed yet'}
                    </span>
                  </p>
                </div>

                {selectedJob.userProvidedPublicUrl && (
                  <a
                    href={selectedJob.userProvidedPublicUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[#8B7CFF] hover:underline break-all"
                  >
                    <span>Open Published URL</span>
                    <ExternalLink className="w-3 h-3 shrink-0" />
                  </a>
                )}

                <div className="pt-2 flex flex-wrap gap-2">
                  <Link
                    to={`/content/${selectedJob.projectId}`}
                    className="px-3 py-1.5 rounded-lg bg-[#1B222D] border border-[#2A3340] text-[#F3F5F7] hover:border-[#8B7CFF]"
                  >
                    Open Project
                  </Link>
                  <Link
                    to="/publishing"
                    className="px-3 py-1.5 rounded-lg bg-[#8B7CFF] text-[#0D1015] font-semibold"
                  >
                    Publishing Center
                  </Link>
                </div>
              </div>
            ) : (
              <p className="text-xs text-[#707C8C] leading-relaxed">
                Select any entry to inspect its planned date, confirmation timestamp, and delivery mode, or drag a planned entry onto another calendar day to reschedule.
              </p>
            )}
          </aside>
        </div>

        {/* Reschedule Confirmation Modal */}
        {pendingReschedule && (
          <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
            <div className="w-full max-w-md bg-[#151A22] border border-[#2A3340] rounded-xl p-6 space-y-4">
              <h3 className="font-display text-base font-semibold text-[#F3F5F7]">
                Confirm Reschedule
              </h3>
              <p className="text-xs text-[#A0AAB7] leading-relaxed">
                Move <strong className="text-[#F3F5F7]">{pendingReschedule.job.projectTitle}</strong> (
                {PLATFORM_LABELS[pendingReschedule.job.platform]}) to{' '}
                <span className="font-mono text-[#C8F36A]">{pendingReschedule.targetDateStr}</span>?
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPendingReschedule(null)}
                  className="px-3 py-1.5 rounded-lg text-xs text-[#A0AAB7]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={rescheduling}
                  onClick={confirmReschedule}
                  className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] disabled:opacity-50"
                >
                  {rescheduling ? 'Saving…' : 'Confirm New Date'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
