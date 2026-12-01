import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, Check, Plus, X } from 'lucide-react';
import type {
  AIProviderStatusSnapshot,
  ContentProject,
  Idea,
  PlatformIntegrationSnapshot,
  PublishJob,
  Workspace,
} from '../../shared/domain';
import { AppShell } from '../components/AppShell';
import { useAuth } from '../context/AuthContext';
import { apiRequest, ApiError } from '../lib/api';

type ProjectWithCounts = ContentProject & {
  claimsCount?: number;
  claimsVerifiedCount?: number;
};

interface OverviewResponse {
  workspace: Workspace;
  upcomingJobs: Array<PublishJob & { projectTitle: string }>;
  recentProjects: ContentProject[];
  aiProvider: AIProviderStatusSnapshot;
  platforms: PlatformIntegrationSnapshot[];
}

interface TodayTaskItem {
  id: string;
  title: string;
  subtitle: string;
  ctaLabel: string;
  ctaTo: string;
}

interface DailyCompanionPlan {
  dateKey: string;
  generatedAt: string;
  source: 'OPENROUTER' | 'RULE_BASED' | 'RULE_BASED_FALLBACK';
  model: string | null;
  cached: boolean;
  dailyAttemptsUsed: number;
  dailyAttemptsCap: number;
  headline: string;
  todaySummary: string;
  todayTasks: TodayTaskItem[];
  tomorrowDrafts: string[];
  attentionNote: string;
  attentionHref: string;
}

function formatIndonesianDate(date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('id-ID', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function OverviewPage() {
  const { activeWorkspace } = useAuth();
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [projects, setProjects] = useState<ProjectWithCounts[]>([]);
  const [ideas, setIdeas] = useState<Idea[]>([]);
  const [companion, setCompanion] = useState<DailyCompanionPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [completedTaskIds, setCompletedTaskIds] = useState<Record<string, boolean>>({});
  const [showAddIdea, setShowAddIdea] = useState(false);
  const [newIdeaTitle, setNewIdeaTitle] = useState('');
  const [newIdeaPremise, setNewIdeaPremise] = useState('');
  const [creatingIdea, setCreatingIdea] = useState(false);

  const todayKey = new Date().toISOString().slice(0, 10);
  const storageKey = activeWorkspace ? `creator_os_today_${activeWorkspace.id}_${todayKey}` : null;

  useEffect(() => {
    if (!storageKey) return;
    try {
      const saved = localStorage.getItem(storageKey);
      setCompletedTaskIds(saved ? (JSON.parse(saved) as Record<string, boolean>) : {});
    } catch {
      setCompletedTaskIds({});
    }
  }, [storageKey]);

  const toggleTaskDone = (taskId: string) => {
    setCompletedTaskIds((prev) => {
      const next = { ...prev, [taskId]: !prev[taskId] };
      if (storageKey) {
        try {
          localStorage.setItem(storageKey, JSON.stringify(next));
        } catch {
          // ignore storage quota
        }
      }
      return next;
    });
  };

  const loadData = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoading(true);
    setError(null);
    try {
      const [ovRes, projRes, ideaRes, compRes] = await Promise.all([
        apiRequest<OverviewResponse>(`/workspaces/${activeWorkspace.id}/overview`),
        apiRequest<{ projects: ProjectWithCounts[] }>(`/workspaces/${activeWorkspace.id}/projects`),
        apiRequest<{ ideas: Idea[] }>(`/workspaces/${activeWorkspace.id}/ideas`),
        apiRequest<{ companion: DailyCompanionPlan }>(
          `/workspaces/${activeWorkspace.id}/companion/today`
        ).catch(() => null),
      ]);
      setOverview(ovRes);
      setProjects(projRes.projects);
      setIdeas(ideaRes.ideas);
      setCompanion(compRes?.companion ?? null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal memuat Beranda.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace?.id]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleAddIdea = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace || !newIdeaTitle.trim()) return;
    setCreatingIdea(true);
    setError(null);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/ideas`, {
        method: 'POST',
        body: {
          title: newIdeaTitle.trim(),
          premise: newIdeaPremise.trim(),
          category: 'Knowledge Explained',
          priority: 'MEDIUM',
        },
      });
      setNewIdeaTitle('');
      setNewIdeaPremise('');
      setShowAddIdea(false);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal menambahkan ide.');
    } finally {
      setCreatingIdea(false);
    }
  };

  const pipelineColumns = useMemo(() => {
    const activeIdeas = ideas.filter((i) => i.status === 'INBOX' || i.status === 'SHORTLISTED');
    const riset = projects.filter((p) => p.status === 'IDEA' || p.status === 'RESEARCH');
    const naskah = projects.filter(
      (p) => p.status === 'SCRIPTING' || p.status === 'STORYBOARDING' || p.status === 'PRODUCTION' || p.status === 'METADATA'
    );
    const siap = projects.filter((p) => p.status === 'READY_TO_PUBLISH');
    const terbitAll = projects.filter((p) => p.status === 'PUBLISHED');

    return { activeIdeas, riset, naskah, siap, terbitAll };
  }, [ideas, projects]);

  const todayTasks = useMemo<TodayTaskItem[]>(() => {
    const list: TodayTaskItem[] = [];
    for (const p of pipelineColumns.siap) {
      const total = p.claimsCount || 0;
      const verified = p.claimsVerifiedCount || 0;
      if (total > 0 && verified < total) {
        list.push({
          id: `claim_${p.id}`,
          title: `Cek ${total - verified} klaim di “${p.title}”`,
          subtitle: 'Naskah tertahan Fact Ledger sebelum publish.',
          ctaLabel: 'Buka klaim',
          ctaTo: `/content/${p.id}?tab=research`,
        });
      } else {
        list.push({
          id: `pub_${p.id}`,
          title: `Publish “${p.title}”`,
          subtitle: total > 0 ? 'Semua klaim sudah dicek.' : 'Video siap masuk halaman Publish.',
          ctaLabel: 'Buka Publish',
          ctaTo: `/publishing?projectId=${p.id}`,
        });
      }
    }

    for (const p of pipelineColumns.riset) {
      const total = p.claimsCount || 0;
      const verified = p.claimsVerifiedCount || 0;
      if (total > 0 && verified < total) {
        list.push({
          id: `claim_r_${p.id}`,
          title: `Cek ${total - verified} klaim di “${p.title}”`,
          subtitle: 'Naskah belum bisa masuk tahap Siap.',
          ctaLabel: 'Buka klaim',
          ctaTo: `/content/${p.id}?tab=research`,
        });
      }
    }

    for (const p of pipelineColumns.naskah) {
      list.push({
        id: `script_${p.id}`,
        title: `Tulis hook & naskah untuk “${p.title}”`,
        subtitle: 'Bahan rekaman untuk jadwal berikutnya.',
        ctaLabel: 'Buka naskah',
        ctaTo: `/content/${p.id}?tab=script`,
      });
    }

    if (list.length === 0 && pipelineColumns.activeIdeas[0]) {
      list.push({
        id: `idea_${pipelineColumns.activeIdeas[0].id}`,
        title: `Kembangkan ide “${pipelineColumns.activeIdeas[0].title}”`,
        subtitle: 'Mulai riset dan sumber awal di Studio Konten.',
        ctaLabel: 'Buka Konten',
        ctaTo: '/content',
      });
    }

    return list.slice(0, 4);
  }, [pipelineColumns]);

  const effectiveTasks =
    companion && companion.todayTasks.length > 0 ? companion.todayTasks : todayTasks;
  const completedCount = effectiveTasks.filter((task) => completedTaskIds[task.id]).length;
  const readyCount = pipelineColumns.siap.length;
  const fallbackHeadline =
    readyCount === 1
      ? 'Satu video siap terbit.'
      : readyCount > 1
        ? `${readyCount} video siap terbit.`
        : projects.length > 0
          ? `${projects.length} proyek aktif di pipeline.`
          : 'Mulai ide video pertamamu.';
  const headline = companion?.headline || fallbackHeadline;

  const fallbackTomorrowDrafts = useMemo(() => {
    const items: string[] = [];
    if (pipelineColumns.naskah[0]) {
      items.push(`Rekam suara naskah “${pipelineColumns.naskah[0].title}”.`);
    }
    if (pipelineColumns.siap[0] || pipelineColumns.terbitAll[0]) {
      items.push('Cek komentar video yang terbit.');
    }
    if (items.length === 0) {
      items.push('Tinjau ulang 1 ide dari inbox untuk masuk tahap riset.');
    }
    return items;
  }, [pipelineColumns]);
  const tomorrowDrafts =
    companion && companion.tomorrowDrafts.length > 0
      ? companion.tomorrowDrafts
      : fallbackTomorrowDrafts;

  const todaySummary =
    companion?.todaySummary ||
    (readyCount > 0
      ? 'Video yang sudah lengkap klaimnya didahulukan ke Publish. Setelah itu, bereskan klaim atau naskah yang menahan antrean.'
      : 'Fokus bereskan verifikasi klaim di Fact Ledger dan lanjutkan penulisan naskah.');

  const attentionNote =
    companion?.attentionNote ||
    'Pantau di adegan mana penonton mulai turun pada 28 hari terakhir supaya struktur Hook dan Konflik video berikutnya makin tajam.';
  const attentionHref = companion?.attentionHref || '/analytics';

  const companionSourceLabel = overview?.workspace.isDemo
    ? 'Data contoh DEMO · disusun aturan'
    : companion?.source === 'OPENROUTER'
      ? `Usulan AI (${companion.model || 'OpenRouter'}) · maks 1x/hari`
      : companion?.source === 'RULE_BASED_FALLBACK'
        ? 'Disusun aturan pipeline (OpenRouter dialihkan)'
        : 'Disusun otomatis dari aturan pipeline';

  return (
    <AppShell>
      <div className="space-y-8">
        {/* Top Hero Row */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
          <h1 className="font-display text-3xl lg:text-4xl font-bold text-[#111A24] tracking-tight">
            {headline}
          </h1>
          <div className="md:text-right text-xs text-slate-600">
            <p className="font-semibold text-[#111A24]">{formatIndonesianDate()}</p>
            <p>{companionSourceLabel}</p>
          </div>
        </div>

        {error && (
          <div role="alert" className="rounded-xl bg-[#FEF2F2] border border-[#FECACA] p-3.5 text-sm text-[#B91C1C] flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Main 2-Column Editorial Board (Mockup Screen 3) */}
        <div className="grid grid-cols-1 lg:grid-cols-[1.75fr_1fr] gap-6 items-start">
          {/* Dark Navy Today Card */}
          <section
            aria-label="Fokus hari ini"
            className="cos-navy-card bg-[#111A24] text-[#F8FAFC] rounded-xl p-6 space-y-4 shadow-sm"
          >
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="font-display text-base font-bold text-[#F8FAFC]">Hari ini</h2>
              <span className="text-xs font-mono text-slate-400">
                {completedCount} dari {effectiveTasks.length} selesai
              </span>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">{todaySummary}</p>

            {loading ? (
              <div className="space-y-3 pt-2">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-14 rounded-lg bg-white/5 animate-pulse" />
                ))}
              </div>
            ) : (
              <div className="divide-y divide-slate-700/70 pt-1">
                {effectiveTasks.map((task) => {
                  const done = Boolean(completedTaskIds[task.id]);
                  return (
                    <div
                      key={task.id}
                      className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className={`min-w-0 ${done ? 'opacity-50 line-through' : ''}`}>
                        <p className="text-sm font-bold text-[#F8FAFC]">{task.title}</p>
                        <p className="text-xs text-slate-400 mt-0.5">{task.subtitle}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Link
                          to={task.ctaTo}
                          className="px-3.5 py-2 rounded-lg bg-[#F2B729] hover:bg-[#E5A91D] text-[#111A24] text-xs font-bold whitespace-nowrap transition-colors"
                        >
                          {task.ctaLabel}
                        </Link>
                        <button
                          type="button"
                          onClick={() => toggleTaskDone(task.id)}
                          aria-pressed={done}
                          className={`inline-flex items-center gap-1 px-3 py-2 rounded-lg border text-xs font-medium whitespace-nowrap transition-colors ${
                            done
                              ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                              : 'border-slate-600 text-slate-200 hover:bg-white/5'
                          }`}
                        >
                          {done && <Check className="w-3.5 h-3.5" />}
                          <span>{done ? 'Selesai' : 'Tandai selesai'}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Right Column: Besok + Yang diperhatikan */}
          <div className="space-y-6">
            <section aria-label="Draf besok" className="px-1 space-y-2.5">
              <h2 className="font-display text-sm font-bold text-[#111A24]">Besok, masih draf</h2>
              <div className="divide-y divide-slate-300 border-t border-b border-slate-300">
                {tomorrowDrafts.map((line, i) => (
                  <p key={i} className="py-2.5 text-xs text-slate-700">
                    {line}
                  </p>
                ))}
              </div>
              <p className="text-[11px] text-slate-500">
                Pendamping hanya memberi usulan prioritas, tidak mempublish atau menghapus konten.
              </p>
            </section>

            <section
              aria-label="Yang diperhatikan"
              className="bg-white rounded-xl border border-slate-200 p-5 space-y-2.5 shadow-xs"
            >
              <h2 className="font-display text-sm font-bold text-[#111A24]">Yang diperhatikan</h2>
              <p className="text-xs text-slate-600 leading-relaxed">{attentionNote}</p>
              <Link
                to={attentionHref}
                className="inline-block text-xs font-bold text-[#2454D8] hover:underline"
              >
                Lihat kurvanya
              </Link>
            </section>
          </div>
        </div>

        {/* Bottom Pipeline Section */}
        <section aria-label="Pipeline konten" className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-display text-base font-bold text-[#111A24]">Pipeline</h2>
            <button
              type="button"
              onClick={() => setShowAddIdea(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#2454D8] hover:bg-[#1D46B8] text-white text-xs font-bold transition-colors"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Tambah ide</span>
            </button>
          </div>

          <div className="border-t border-slate-400 pt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-300">
            {/* Ide */}
            <div className="py-2 sm:py-0 sm:pr-4 space-y-2.5">
              <div className="flex items-baseline justify-between">
                <h3 className="text-xs font-bold text-[#111A24]">Ide</h3>
                <span className="text-xs font-mono text-slate-500">{pipelineColumns.activeIdeas.length}</span>
              </div>
              <div className="space-y-2">
                {pipelineColumns.activeIdeas.length === 0 ? (
                  <p className="text-xs text-slate-500">Kosong</p>
                ) : (
                  pipelineColumns.activeIdeas.slice(0, 5).map((idea) => (
                    <Link
                      key={idea.id}
                      to="/content"
                      className="block text-xs text-slate-800 hover:text-[#2454D8] leading-snug"
                    >
                      {idea.title}
                    </Link>
                  ))
                )}
              </div>
            </div>

            {/* Riset */}
            <div className="py-2 sm:py-0 sm:px-4 space-y-2.5">
              <div className="flex items-baseline justify-between">
                <h3 className="text-xs font-bold text-[#111A24]">Riset</h3>
                <span className="text-xs font-mono text-slate-500">{pipelineColumns.riset.length}</span>
              </div>
              <div className="space-y-2">
                {pipelineColumns.riset.length === 0 ? (
                  <p className="text-xs text-slate-500">Kosong</p>
                ) : (
                  pipelineColumns.riset.slice(0, 5).map((p) => (
                    <Link
                      key={p.id}
                      to={`/content/${p.id}?tab=research`}
                      className="block text-xs text-slate-800 hover:text-[#2454D8] leading-snug"
                    >
                      {p.title}
                    </Link>
                  ))
                )}
              </div>
            </div>

            {/* Naskah */}
            <div className="py-2 sm:py-0 sm:px-4 space-y-2.5">
              <div className="flex items-baseline justify-between">
                <h3 className="text-xs font-bold text-[#111A24]">Naskah</h3>
                <span className="text-xs font-mono text-slate-500">{pipelineColumns.naskah.length}</span>
              </div>
              <div className="space-y-2">
                {pipelineColumns.naskah.length === 0 ? (
                  <p className="text-xs text-slate-500">Kosong</p>
                ) : (
                  pipelineColumns.naskah.slice(0, 5).map((p) => (
                    <Link
                      key={p.id}
                      to={`/content/${p.id}`}
                      className="block text-xs text-slate-800 hover:text-[#2454D8] leading-snug"
                    >
                      {p.title}
                    </Link>
                  ))
                )}
              </div>
            </div>

            {/* Siap */}
            <div className="py-2 sm:py-0 sm:px-4 space-y-2.5">
              <div className="flex items-baseline justify-between">
                <h3 className="text-xs font-bold text-[#111A24]">Siap</h3>
                <span className="text-xs font-mono text-slate-500">{pipelineColumns.siap.length}</span>
              </div>
              <div className="space-y-2">
                {pipelineColumns.siap.length === 0 ? (
                  <p className="text-xs text-slate-500">Kosong</p>
                ) : (
                  pipelineColumns.siap.slice(0, 5).map((p) => (
                    <Link
                      key={p.id}
                      to={`/publishing?projectId=${p.id}`}
                      className="block text-xs font-medium text-[#111A24] hover:text-[#2454D8] leading-snug"
                    >
                      {p.title}
                    </Link>
                  ))
                )}
              </div>
            </div>

            {/* Terbit (capped at 5) */}
            <div className="py-2 sm:py-0 sm:pl-4 space-y-2.5">
              <div className="flex items-baseline justify-between">
                <h3 className="text-xs font-bold text-[#111A24]">Terbit</h3>
                <span className="text-xs font-mono text-slate-500">{pipelineColumns.terbitAll.length}</span>
              </div>
              <div className="space-y-2">
                {pipelineColumns.terbitAll.length === 0 ? (
                  <p className="text-xs text-slate-500">Belum ada</p>
                ) : (
                  <>
                    {pipelineColumns.terbitAll.slice(0, 5).map((p) => (
                      <Link
                        key={p.id}
                        to={`/content/${p.id}`}
                        className="block text-xs text-slate-800 hover:text-[#2454D8] leading-snug"
                      >
                        {p.title}
                      </Link>
                    ))}
                    {pipelineColumns.terbitAll.length > 5 && (
                      <Link to="/content" className="inline-block text-[11px] font-semibold text-[#2454D8] hover:underline">
                        Lihat semua →
                      </Link>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Quick Tambah Ide Modal */}
      {showAddIdea && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Tambah ide konten"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111A24]/60"
          onClick={() => setShowAddIdea(false)}
        >
          <form
            onSubmit={handleAddIdea}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-xl bg-white border border-slate-200 p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-[#111A24]">Tambah ide baru</h2>
              <button
                type="button"
                aria-label="Tutup"
                onClick={() => setShowAddIdea(false)}
                className="p-1 text-slate-400 hover:text-[#111A24]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label htmlFor="beranda-idea-title" className="block text-xs font-semibold text-[#111A24] mb-1">
                Judul / pertanyaan video
              </label>
              <input
                id="beranda-idea-title"
                type="text"
                required
                autoFocus
                value={newIdeaTitle}
                onChange={(e) => setNewIdeaTitle(e.target.value)}
                placeholder="Contoh: Gimana GPS tahu posisi kamu?"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm text-[#111A24]"
              />
            </div>
            <div>
              <label htmlFor="beranda-idea-premise" className="block text-xs font-semibold text-[#111A24] mb-1">
                Premis singkat (opsional)
              </label>
              <textarea
                id="beranda-idea-premise"
                rows={3}
                value={newIdeaPremise}
                onChange={(e) => setNewIdeaPremise(e.target.value)}
                placeholder="Sudut pandang storytelling atau fakta utama..."
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm text-[#111A24]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddIdea(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-[#111A24]"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={creatingIdea}
                className="px-4 py-2 rounded-lg bg-[#2454D8] hover:bg-[#1D46B8] text-white text-xs font-semibold disabled:opacity-50"
              >
                {creatingIdea ? 'Menyimpan...' : 'Simpan ide'}
              </button>
            </div>
          </form>
        </div>
      )}
    </AppShell>
  );
}
