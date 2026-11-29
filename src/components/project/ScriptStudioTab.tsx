import React, { useEffect, useState } from 'react';
import { AlertTriangle, History, Plus, Save } from 'lucide-react';
import type {
  ResearchClaim,
  ScriptBeat,
  ScriptBeatType,
  ScriptReviewState,
  ScriptVersion,
} from '../../../shared/domain';
import { apiRequest, ApiError } from '../../lib/api';

const BEAT_LABELS: Record<ScriptBeatType, string> = {
  HOOK: '01. Hook',
  CURIOSITY_GAP: '02. Curiosity Gap',
  SETUP: '03. Setup',
  ESCALATION: '04. Escalation',
  EXPLANATION: '05. Explanation',
  REVELATION: '06. Revelation',
  PAYOFF: '07. Payoff',
  ENDING_CTA: '08. Ending / CTA',
};

function estimateSecClient(text: string, wpm: number): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  if (!words) return 0;
  return Math.max(1, Math.round((words / Math.max(80, wpm || 155)) * 60));
}

interface ScriptStudioTabProps {
  workspaceId: string;
  projectId: string;
  wordsPerMinute: number;
  targetDurationSec: number;
  scriptVersions: ScriptVersion[];
  claims: ResearchClaim[];
  onRefresh: () => Promise<void>;
}

export function ScriptStudioTab({
  workspaceId,
  projectId,
  wordsPerMinute,
  targetDurationSec,
  scriptVersions,
  claims,
  onRefresh,
}: ScriptStudioTabProps) {
  const latest = scriptVersions[0];
  const [selectedVersionId, setSelectedVersionId] = useState<string>(latest?.id || '');
  const [beats, setBeats] = useState<ScriptBeat[]>(latest?.beats || []);
  const [hookAlternatives, setHookAlternatives] = useState<string[]>(latest?.hookAlternatives || []);
  const [newHookAlt, setNewHookAlt] = useState('');
  const [revisionLabel, setRevisionLabel] = useState('');
  const [revisionNote, setRevisionNote] = useState('');
  const [reviewState, setReviewState] = useState<ScriptReviewState>(latest?.reviewState || 'DRAFT');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState<string | null>(null);

  useEffect(() => {
    const active = scriptVersions.find((v) => v.id === selectedVersionId) || scriptVersions[0];
    if (active) {
      setSelectedVersionId(active.id);
      setBeats(active.beats.map((b) => ({ ...b })));
      setHookAlternatives([...active.hookAlternatives]);
      setReviewState(active.reviewState);
    }
  }, [scriptVersions, selectedVersionId]);

  const totalEstimatedSec = beats.reduce(
    (sum, b) => sum + estimateSecClient(b.narration, wordsPerMinute),
    0
  );

  const unreferencedClaimsCount = claims.filter(
    (c) => !beats.some((b) => b.claimIds.includes(c.id))
  ).length;

  const updateBeat = (id: string, patch: Partial<ScriptBeat>) => {
    setBeats((prev) => prev.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  };

  const toggleBeatClaim = (beatId: string, claimId: string) => {
    setBeats((prev) =>
      prev.map((b) => {
        if (b.id !== beatId) return b;
        const exists = b.claimIds.includes(claimId);
        return {
          ...b,
          claimIds: exists ? b.claimIds.filter((c) => c !== claimId) : [...b.claimIds, claimId],
        };
      })
    );
  };

  const handleAddHookAlt = () => {
    const trimmed = newHookAlt.trim();
    if (!trimmed) return;
    setHookAlternatives((prev) => [...prev, trimmed]);
    setNewHookAlt('');
  };

  const handleSaveRevision = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedBanner(null);
    try {
      const nextNum = (scriptVersions[0]?.versionNumber || 0) + 1;
      const res = await apiRequest<{ scriptVersion: ScriptVersion }>(
        `/workspaces/${workspaceId}/projects/${projectId}/scripts`,
        {
          method: 'POST',
          body: {
            label: revisionLabel.trim() || `Manual Revision v${nextNum}`,
            reviewState,
            hookAlternatives,
            beats,
            note: revisionNote.trim(),
          },
        }
      );
      setRevisionLabel('');
      setRevisionNote('');
      setSelectedVersionId(res.scriptVersion.id);
      setSavedBanner(`Saved Revision v${res.scriptVersion.versionNumber} (${res.scriptVersion.estimatedTotalDurationSec}s est.).`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save script revision.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSaveRevision} className="space-y-6">
      {/* Top Toolbar */}
      <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
              Knowledge Storytelling Script (8 Beats · Manual Mode)
            </h2>
            <span className="text-xs font-mono tabular-nums text-[#C8F36A]">
              Est. {totalEstimatedSec}s / Target {targetDurationSec}s ({wordsPerMinute} WPM)
            </span>
          </div>
          <p className="text-xs text-[#A0AAB7]">
            Estimated duration is calculated from narration word count at {wordsPerMinute} WPM. Saving creates an immutable revision.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Inspect script revision"
            value={selectedVersionId}
            onChange={(e) => setSelectedVersionId(e.target.value)}
            className="px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7]"
          >
            {scriptVersions.map((v) => (
              <option key={v.id} value={v.id}>
                v{v.versionNumber} — {v.label} ({v.reviewState})
              </option>
            ))}
          </select>

          <select
            aria-label="Review state"
            value={reviewState}
            onChange={(e) => setReviewState(e.target.value as ScriptReviewState)}
            className="px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7]"
          >
            <option value="DRAFT">Draft</option>
            <option value="IN_REVIEW">In Review</option>
            <option value="APPROVED">Approved</option>
          </select>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF] disabled:opacity-60 whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving...' : 'Save New Revision'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="p-3.5 rounded-lg bg-[#2A161A] border border-[#F87171]/40 text-sm text-[#FCA5A5]">
          {error}
        </div>
      )}

      {savedBanner && (
        <div role="status" className="p-3.5 rounded-lg bg-[#14241B] border border-[#4ADE80]/40 text-sm text-[#86EFAC]">
          {savedBanner}
        </div>
      )}

      {claims.length > 0 && unreferencedClaimsCount > 0 && (
        <div className="p-3.5 rounded-lg bg-[#261E11] border border-[#F59E0B]/40 text-xs text-[#FDE68A] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>
            Fact-check reminder: {unreferencedClaimsCount} research claim{unreferencedClaimsCount === 1 ? '' : 's'} in the Research Vault {unreferencedClaimsCount === 1 ? 'is' : 'are'} not yet linked to a script beat.
          </span>
        </div>
      )}

      {/* Revision Note & Hook Alternatives */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 space-y-4">
          {beats.map((beat) => {
            const est = estimateSecClient(beat.narration, wordsPerMinute);
            return (
              <section
                key={beat.id}
                className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-[#F3F5F7]">
                      {BEAT_LABELS[beat.type] || beat.type}
                    </h3>
                    <p className="text-xs text-[#707C8C]">{beat.purpose}</p>
                  </div>
                  <span className="text-xs font-mono tabular-nums text-[#A0AAB7]">
                    ~{est}s est.
                  </span>
                </div>

                <div>
                  <label htmlFor={`narration-${beat.id}`} className="sr-only">
                    {BEAT_LABELS[beat.type]} narration
                  </label>
                  <textarea
                    id={`narration-${beat.id}`}
                    rows={3}
                    value={beat.narration}
                    onChange={(e) => updateBeat(beat.id, { narration: e.target.value })}
                    placeholder={`Write voice-over narration for ${BEAT_LABELS[beat.type]}...`}
                    className="w-full px-3.5 py-2.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7] leading-relaxed"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor={`visual-${beat.id}`} className="block text-[11px] text-[#707C8C] mb-1">
                      Visual Cue
                    </label>
                    <input
                      id={`visual-${beat.id}`}
                      type="text"
                      value={beat.visualCue}
                      onChange={(e) => updateBeat(beat.id, { visualCue: e.target.value })}
                      placeholder="Diagram, diagram cut, kinetic label..."
                      className="w-full px-3 py-1.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7]"
                    />
                  </div>
                  <div>
                    <label htmlFor={`sound-${beat.id}`} className="block text-[11px] text-[#707C8C] mb-1">
                      Sound / Pacing Cue
                    </label>
                    <input
                      id={`sound-${beat.id}`}
                      type="text"
                      value={beat.soundCue}
                      onChange={(e) => updateBeat(beat.id, { soundCue: e.target.value })}
                      placeholder="Brief beat pause, low riser..."
                      className="w-full px-3 py-1.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7]"
                    />
                  </div>
                </div>

                {claims.length > 0 && (
                  <div className="pt-2 border-t border-[#2A3340]/70">
                    <p className="text-[11px] text-[#707C8C] mb-1.5">Linked Research Claims</p>
                    <div className="flex flex-wrap gap-2">
                      {claims.map((c) => {
                        const checked = beat.claimIds.includes(c.id);
                        return (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => toggleBeatClaim(beat.id, c.id)}
                            className={`text-left px-2.5 py-1 rounded-md text-xs border transition-colors ${
                              checked
                                ? 'bg-[#1B222D] border-[#8B7CFF] text-[#F3F5F7]'
                                : 'bg-[#0D1015] border-[#2A3340] text-[#A0AAB7] hover:text-[#F3F5F7]'
                            }`}
                          >
                            {checked ? 'Linked · ' : '+ '}
                            {c.statement.slice(0, 55)}
                            {c.statement.length > 55 ? '...' : ''}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>
            );
          })}
        </div>

        {/* Right Inspector: Hook Alternatives & Revision History */}
        <aside className="lg:col-span-4 space-y-5">
          <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-3">
            <h3 className="font-display text-sm font-semibold text-[#F3F5F7]">
              Save Revision Metadata
            </h3>
            <div>
              <label htmlFor="rev-label" className="block text-xs text-[#A0AAB7] mb-1">
                Revision Label
              </label>
              <input
                id="rev-label"
                type="text"
                value={revisionLabel}
                onChange={(e) => setRevisionLabel(e.target.value)}
                placeholder="e.g., Tightened hook & explanation"
                className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7]"
              />
            </div>
            <div>
              <label htmlFor="rev-note" className="block text-xs text-[#A0AAB7] mb-1">
                Editorial Change Note
              </label>
              <textarea
                id="rev-note"
                rows={2}
                value={revisionNote}
                onChange={(e) => setRevisionNote(e.target.value)}
                placeholder="What changed in this pass?"
                className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7]"
              />
            </div>
          </section>

          <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-3">
            <h3 className="font-display text-sm font-semibold text-[#F3F5F7]">
              Manual Hook Alternatives ({hookAlternatives.length})
            </h3>
            <p className="text-xs text-[#707C8C]">
              Draft alternate opening hooks to compare clarity and curiosity gap manually.
            </p>
            <div className="flex gap-2">
              <input
                type="text"
                value={newHookAlt}
                onChange={(e) => setNewHookAlt(e.target.value)}
                placeholder="Draft alternate hook..."
                aria-label="New alternate hook"
                className="flex-1 px-3 py-1.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7]"
              />
              <button
                type="button"
                onClick={handleAddHookAlt}
                className="px-2.5 py-1.5 rounded-lg bg-[#1B222D] border border-[#2A3340] text-xs text-[#F3F5F7]"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
            {hookAlternatives.length > 0 && (
              <ul className="space-y-2 pt-1">
                {hookAlternatives.map((hook, idx) => (
                  <li
                    key={`${hook}-${idx}`}
                    className="p-2.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs text-[#A0AAB7] flex items-start justify-between gap-2"
                  >
                    <span>{hook}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setHookAlternatives((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="text-[#707C8C] hover:text-[#F87171] shrink-0"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-3">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-[#8B7CFF]" />
              <h3 className="font-display text-sm font-semibold text-[#F3F5F7]">
                Revision History ({scriptVersions.length})
              </h3>
            </div>
            <ul className="divide-y divide-[#2A3340]">
              {scriptVersions.map((ver) => (
                <li key={ver.id} className="py-2.5 first:pt-0 text-xs">
                  <button
                    type="button"
                    onClick={() => setSelectedVersionId(ver.id)}
                    className="w-full text-left hover:text-[#8B7CFF]"
                  >
                    <p className="font-medium text-[#F3F5F7]">
                      v{ver.versionNumber} · {ver.label}
                    </p>
                    <p className="text-[#707C8C] font-mono tabular-nums mt-0.5">
                      {ver.reviewState} · ~{ver.estimatedTotalDurationSec}s ·{' '}
                      {ver.createdAt.replace('T', ' ').slice(0, 16)}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </aside>
      </div>
    </form>
  );
}
