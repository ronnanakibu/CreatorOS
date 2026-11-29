import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Lightbulb, Lock, Plus, Sparkles } from 'lucide-react';
import type {
  AIProviderStatusSnapshot,
  IntelligenceRecommendation,
} from '../../shared/domain';
import { AppShell } from '../components/AppShell';
import { DualModeSwitch } from '../components/ModeToggle';
import { useAuth } from '../context/AuthContext';
import { apiRequest, ApiError } from '../lib/api';

interface IntelligenceResponse {
  isDemo: boolean;
  aiProvider: AIProviderStatusSnapshot;
  recommendations: IntelligenceRecommendation[];
}

export function IntelligencePage() {
  const { activeWorkspace } = useAuth();
  const [data, setData] = useState<IntelligenceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [creatingId, setCreatingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadIntelligence = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<IntelligenceResponse>(
        `/workspaces/${activeWorkspace.id}/intelligence`
      );
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load intelligence.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace?.id]);

  useEffect(() => {
    void loadIntelligence();
  }, [loadIntelligence]);

  async function handleCreateFollowUpIdea(rec: IntelligenceRecommendation) {
    if (!activeWorkspace) return;
    setCreatingId(rec.id);
    setError(null);
    setNotice(null);
    try {
      const title = rec.suggestedIdeaTitle || `Follow-up: ${rec.title}`;
      await apiRequest(`/workspaces/${activeWorkspace.id}/ideas`, {
        method: 'POST',
        body: {
          title,
          premise: `${rec.summary} Evidence: ${rec.evidence}`,
          category: 'Knowledge Explainer',
          priority: 'HIGH',
          tags: [rec.category.toLowerCase(), 'evidence-based'],
          notes: `Generated from deterministic recommendation (${rec.basis}, confidence: ${rec.confidence}, sample size: ${rec.sampleSize}).`,
        },
      });
      setNotice(`Added follow-up idea "${title}" to your Content Studio Idea Inbox.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create idea from recommendation.');
    } finally {
      setCreatingId(null);
    }
  }

  const aiEnabled = Boolean(
    data?.aiProvider.configuredOnServer &&
      data.aiProvider.enabled &&
      !data.aiProvider.workspaceKillSwitchEnabled
  );

  return (
    <AppShell breadcrumbs={[{ label: 'Intelligence' }]}>
      <div className="space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl lg:text-[28px] font-semibold text-[#F3F5F7]">
              Evidence-Based Creator Intelligence
            </h1>
            <p className="mt-1 text-sm text-[#A0AAB7]">
              Deterministic editorial and performance diagnostics grounded strictly in your persisted workspace records, imported metrics, and synced comments.
            </p>
          </div>
          <DualModeSwitch
            label="Analysis Engine"
            manualLabel="Deterministic Rules"
            futureLabel="Optional AI Synthesis"
            futureDisabledReason={
              data?.aiProvider.explanation ||
              'Optional AI provider is not configured on the server. Deterministic rules remain active.'
            }
            activeValue="MANUAL"
            futureAvailable={aiEnabled}
          />
        </div>

        {notice && (
          <div className="p-3.5 rounded-lg bg-[#14261D] border border-[#22C55E]/40 text-xs text-[#86EFAC] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{notice}</span>
          </div>
        )}
        {error && (
          <div role="alert" className="p-3.5 rounded-lg bg-[#2A161A] border border-[#F87171]/40 text-xs text-[#FCA5A5]">
            {error}
          </div>
        )}

        {loading || !data ? (
          <div className="h-44 rounded-xl bg-[#151A22] border border-[#2A3340] animate-pulse" />
        ) : data.recommendations.length === 0 ? (
          <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-8 space-y-4">
            <div className="flex items-start gap-3">
              <Lightbulb className="w-5 h-5 text-[#8B7CFF] mt-0.5 shrink-0" />
              <div className="space-y-1.5 max-w-2xl">
                <h2 className="font-display text-lg font-semibold text-[#F3F5F7]">
                  No Evidence-Backed Recommendations Yet
                </h2>
                <p className="text-sm text-[#A0AAB7] leading-relaxed">
                  Creator OS never invents generic tips or synthetic virality scores. Create projects, log research claims, record confirmed publications, or import CSV/JSON analytics snapshots to unlock deterministic evidence-based recommendations.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-3">
              <Link
                to="/content/new"
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015]"
              >
                Create Project in Studio
              </Link>
              <Link
                to="/analytics"
                className="px-4 py-2 rounded-lg text-xs font-medium bg-[#1B222D] border border-[#2A3340] text-[#F3F5F7]"
              >
                Import CSV/JSON Analytics
              </Link>
            </div>
          </section>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {data.recommendations.map((rec) => (
              <article
                key={rec.id}
                className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                    <span className="text-[#8B7CFF]">{rec.category} · {rec.basis}</span>
                    <span
                      className={
                        rec.confidence === 'HIGH'
                          ? 'text-[#C8F36A]'
                          : rec.confidence === 'MEDIUM'
                            ? 'text-[#F59E0B]'
                            : 'text-[#A0AAB7]'
                      }
                    >
                      Confidence: {rec.confidence} (n={rec.sampleSize})
                    </span>
                  </div>

                  <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                    {rec.title}
                  </h2>
                  <p className="text-xs text-[#A0AAB7] leading-relaxed">{rec.summary}</p>

                  <div className="p-3 rounded-lg bg-[#0D1015] border border-[#2A3340] space-y-1 text-xs">
                    <p className="text-[#F3F5F7]">
                      <span className="text-[#707C8C]">Evidence: </span>
                      {rec.evidence}
                    </p>
                    <p className="text-[#707C8C]">
                      Period: {rec.period} · {rec.uncertaintyNote}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#2A3340]">
                  <button
                    type="button"
                    disabled={creatingId === rec.id}
                    onClick={() => handleCreateFollowUpIdea(rec)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF] disabled:opacity-50"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{creatingId === rec.id ? 'Creating…' : 'Create Follow-up Idea'}</span>
                  </button>
                  {rec.sourceProjectId && (
                    <Link
                      to={`/content/${rec.sourceProjectId}`}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1B222D] border border-[#2A3340] text-[#F3F5F7]"
                    >
                      Inspect Project
                    </Link>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}

        {/* Optional AI Synthesis Boundary Card */}
        <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            {aiEnabled ? (
              <Sparkles className="w-5 h-5 text-[#C8F36A] mt-0.5 shrink-0" />
            ) : (
              <Lock className="w-5 h-5 text-[#707C8C] mt-0.5 shrink-0" />
            )}
            <div className="space-y-1">
              <p className="text-sm font-medium text-[#F3F5F7]">
                Optional AI Pattern Synthesis: <span className="font-mono text-xs text-[#F59E0B]">{data?.aiProvider.status || 'NOT_CONFIGURED'}</span>
              </p>
              <p className="text-xs text-[#A0AAB7]">
                {data?.aiProvider.explanation || 'Configure AI_PROVIDER_ENABLED and server credentials to enable optional AI-assisted review.'}
              </p>
            </div>
          </div>
          <Link
            to="/settings"
            className="px-3.5 py-2 rounded-lg text-xs font-medium bg-[#1B222D] border border-[#2A3340] text-[#F3F5F7] whitespace-nowrap"
          >
            Operating Modes & AI Boundary
          </Link>
        </section>
      </div>
    </AppShell>
  );
}
