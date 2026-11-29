import React, { useState } from 'react';
import { ArrowDown, ArrowUp, Download, Plus, Trash2 } from 'lucide-react';
import type {
  Asset,
  SceneProductionStatus,
  ScriptBeat,
  StoryboardScene,
} from '../../../shared/domain';
import { apiRequest, ApiError } from '../../lib/api';

interface StoryboardStudioTabProps {
  workspaceId: string;
  projectId: string;
  projectTitle: string;
  scenes: StoryboardScene[];
  beats: ScriptBeat[];
  assets: Asset[];
  onRefresh: () => Promise<void>;
}

export function StoryboardStudioTab({
  workspaceId,
  projectId,
  projectTitle,
  scenes,
  beats,
  assets,
  onRefresh,
}: StoryboardStudioTabProps) {
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  // Quick Add Scene form
  const [durationSec, setDurationSec] = useState(8);
  const [linkedBeatId, setLinkedBeatId] = useState('');
  const [narrationExcerpt, setNarrationExcerpt] = useState('');
  const [visualConcept, setVisualConcept] = useState('');
  const [motionDirection, setMotionDirection] = useState('');
  const [transitionType, setTransitionType] = useState('Hard cut');
  const [soundMusicCue, setSoundMusicCue] = useState('');
  const [subtitleText, setSubtitleText] = useState('');

  const totalDurationSec = scenes.reduce((sum, s) => sum + s.durationSec, 0);

  const handleAddScene = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdding(true);
    setError(null);
    try {
      await apiRequest(`/workspaces/${workspaceId}/projects/${projectId}/scenes`, {
        method: 'POST',
        body: {
          durationSec: Number(durationSec) || 6,
          linkedBeatId: linkedBeatId || null,
          narrationExcerpt: narrationExcerpt.trim(),
          visualConcept: visualConcept.trim(),
          motionDirection: motionDirection.trim(),
          transitionType: transitionType.trim() || 'Hard cut',
          soundMusicCue: soundMusicCue.trim(),
          subtitleText: subtitleText.trim(),
          productionStatus: 'PLANNED',
        },
      });
      setNarrationExcerpt('');
      setVisualConcept('');
      setMotionDirection('');
      setSoundMusicCue('');
      setSubtitleText('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to add storyboard scene.');
    } finally {
      setAdding(false);
    }
  };

  const handleMove = async (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= scenes.length) return;
    const ids = scenes.map((s) => s.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved);
    setError(null);
    try {
      await apiRequest(`/workspaces/${workspaceId}/projects/${projectId}/scenes/reorder`, {
        method: 'POST',
        body: { orderedIds: ids },
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to reorder scenes.');
    }
  };

  const handleUpdateScene = async (sceneId: string, patch: Partial<StoryboardScene>) => {
    setError(null);
    try {
      await apiRequest(`/workspaces/${workspaceId}/projects/${projectId}/scenes/${sceneId}`, {
        method: 'PATCH',
        body: patch,
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update scene.');
    }
  };

  const handleDeleteScene = async (sceneId: string) => {
    setError(null);
    try {
      await apiRequest(`/workspaces/${workspaceId}/projects/${projectId}/scenes/${sceneId}`, {
        method: 'DELETE',
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete scene.');
    }
  };

  const handleExportMarkdown = () => {
    const lines = [
      `# Storyboard — ${projectTitle}`,
      `Total Planned Runtime: ${totalDurationSec}s (${scenes.length} scenes)`,
      ``,
      ...scenes.flatMap((s) => [
        `## Scene ${s.sceneNumber} (${s.durationSec}s · ${s.productionStatus})`,
        `- **Narration:** ${s.narrationExcerpt || '_None_'}`,
        `- **Visual Concept:** ${s.visualConcept || '_None_'}`,
        `- **Motion:** ${s.motionDirection || '_None_'}`,
        `- **Transition:** ${s.transitionType || '_None_'}`,
        `- **Sound / Music:** ${s.soundMusicCue || '_None_'}`,
        `- **On-Screen Subtitles:** ${s.subtitleText || '_None_'}`,
        ``,
      ]),
    ].join('\n');
    const blob = new Blob([lines], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `storyboard-${projectId}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  const beatMap = new Map(beats.map((b) => [b.id, b]));

  return (
    <div className="space-y-6">
      <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
            Storyboard Sequence ({scenes.length} scenes ·{' '}
            <span className="font-mono tabular-nums text-[#C8F36A]">{totalDurationSec}s total</span>)
          </h2>
          <p className="text-xs text-[#A0AAB7] mt-0.5">
            Pre-production scene sheet linking narration beats, visual direction, motion, sound cues, and subtitles.
          </p>
        </div>

        <button
          type="button"
          onClick={handleExportMarkdown}
          disabled={scenes.length === 0}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-[#1B222D] border border-[#2A3340] text-[#F3F5F7] hover:border-[#8B7CFF] disabled:opacity-50 whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Export Storyboard (.md)</span>
        </button>
      </div>

      {error && (
        <div role="alert" className="p-3.5 rounded-lg bg-[#2A161A] border border-[#F87171]/40 text-sm text-[#FCA5A5]">
          {error}
        </div>
      )}

      {/* Add New Scene Form */}
      <form
        onSubmit={handleAddScene}
        className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-4"
      >
        <h3 className="font-display text-sm font-semibold text-[#F3F5F7]">Add Storyboard Scene</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label htmlFor="sc-dur" className="block text-xs text-[#A0AAB7] mb-1">
              Duration (seconds)
            </label>
            <input
              id="sc-dur"
              type="number"
              min={1}
              max={600}
              required
              value={durationSec}
              onChange={(e) => setDurationSec(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm font-mono tabular-nums text-[#F3F5F7]"
            />
          </div>
          <div>
            <label htmlFor="sc-beat" className="block text-xs text-[#A0AAB7] mb-1">
              Linked Script Beat
            </label>
            <select
              id="sc-beat"
              value={linkedBeatId}
              onChange={(e) => {
                setLinkedBeatId(e.target.value);
                const found = beatMap.get(e.target.value);
                if (found && !narrationExcerpt) {
                  setNarrationExcerpt(found.narration);
                }
              }}
              className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
            >
              <option value="">Unlinked</option>
              {beats.map((b) => (
                <option key={b.id} value={b.id}>
                  Beat {b.order}: {b.type}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="sc-trans" className="block text-xs text-[#A0AAB7] mb-1">
              Transition
            </label>
            <input
              id="sc-trans"
              type="text"
              value={transitionType}
              onChange={(e) => setTransitionType(e.target.value)}
              placeholder="Hard cut, match cut, wipe..."
              className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
            />
          </div>

          <div className="md:col-span-3">
            <label htmlFor="sc-vis" className="block text-xs text-[#A0AAB7] mb-1">
              Visual Direction & Composition
            </label>
            <textarea
              id="sc-vis"
              rows={2}
              required
              value={visualConcept}
              onChange={(e) => setVisualConcept(e.target.value)}
              placeholder="Describe the frame, diagram, visual metaphor, and layout..."
              className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
            />
          </div>

          <div>
            <label htmlFor="sc-motion" className="block text-xs text-[#A0AAB7] mb-1">
              Motion / Camera Direction
            </label>
            <input
              id="sc-motion"
              type="text"
              value={motionDirection}
              onChange={(e) => setMotionDirection(e.target.value)}
              placeholder="Slow push-in, pan down..."
              className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
            />
          </div>
          <div>
            <label htmlFor="sc-sound" className="block text-xs text-[#A0AAB7] mb-1">
              Sound / Music Cue
            </label>
            <input
              id="sc-sound"
              type="text"
              value={soundMusicCue}
              onChange={(e) => setSoundMusicCue(e.target.value)}
              placeholder="Ambient pulse, click SFX..."
              className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
            />
          </div>
          <div>
            <label htmlFor="sc-sub" className="block text-xs text-[#A0AAB7] mb-1">
              On-Screen Subtitle Text
            </label>
            <input
              id="sc-sub"
              type="text"
              value={subtitleText}
              onChange={(e) => setSubtitleText(e.target.value)}
              placeholder="Concise caption line..."
              className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
            />
          </div>

          <div className="md:col-span-3">
            <label htmlFor="sc-narr" className="block text-xs text-[#A0AAB7] mb-1">
              Narration Excerpt
            </label>
            <input
              id="sc-narr"
              type="text"
              value={narrationExcerpt}
              onChange={(e) => setNarrationExcerpt(e.target.value)}
              placeholder="Voice-over lines spoken during this scene..."
              className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={adding}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF] disabled:opacity-60"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{adding ? 'Adding scene...' : 'Add Scene to Sequence'}</span>
        </button>
      </form>

      {/* Ordered Scenes List */}
      {scenes.length === 0 ? (
        <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-8 text-center text-sm text-[#A0AAB7]">
          No scenes created yet. Add your first storyboard scene above.
        </div>
      ) : (
        <div className="space-y-3">
          {scenes.map((scene, idx) => (
            <article
              key={scene.id}
              className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span className="font-mono tabular-nums text-xs font-semibold text-[#8B7CFF]">
                    Scene {String(scene.sceneNumber).padStart(2, '0')}
                  </span>
                  <span className="text-xs font-mono tabular-nums text-[#F3F5F7]">
                    {scene.durationSec}s
                  </span>
                  {scene.linkedBeatId && beatMap.get(scene.linkedBeatId) && (
                    <span className="text-xs text-[#A0AAB7]">
                      · Beat: {beatMap.get(scene.linkedBeatId)!.type}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <select
                    aria-label={`Scene ${scene.sceneNumber} status`}
                    value={scene.productionStatus}
                    onChange={(e) =>
                      handleUpdateScene(scene.id, {
                        productionStatus: e.target.value as SceneProductionStatus,
                      })
                    }
                    className="px-2.5 py-1 rounded bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7]"
                  >
                    <option value="PLANNED">Planned</option>
                    <option value="IN_PROGRESS">In Progress</option>
                    <option value="READY">Ready</option>
                  </select>
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => handleMove(idx, -1)}
                    aria-label={`Move scene ${scene.sceneNumber} up`}
                    className="p-1.5 rounded bg-[#0D1015] border border-[#2A3340] text-[#A0AAB7] hover:text-[#F3F5F7] disabled:opacity-40"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === scenes.length - 1}
                    onClick={() => handleMove(idx, 1)}
                    aria-label={`Move scene ${scene.sceneNumber} down`}
                    className="p-1.5 rounded bg-[#0D1015] border border-[#2A3340] text-[#A0AAB7] hover:text-[#F3F5F7] disabled:opacity-40"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteScene(scene.id)}
                    aria-label={`Delete scene ${scene.sceneNumber}`}
                    className="p-1.5 rounded text-[#707C8C] hover:text-[#F87171]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div className="space-y-1">
                  <p className="text-[#707C8C]">Visual Direction</p>
                  <p className="text-[#F3F5F7] leading-relaxed">{scene.visualConcept || 'Missing visual direction'}</p>
                </div>
                <div className="space-y-1">
                  <p className="text-[#707C8C]">Narration Excerpt</p>
                  <p className="text-[#A0AAB7] leading-relaxed">{scene.narrationExcerpt || 'No narration excerpt linked'}</p>
                </div>
              </div>

              <div className="pt-2 border-t border-[#2A3340]/70 flex flex-wrap gap-x-5 gap-y-1 text-xs text-[#A0AAB7]">
                <span>Motion: {scene.motionDirection || 'Static'}</span>
                <span>Transition: {scene.transitionType || 'Hard cut'}</span>
                <span>Sound: {scene.soundMusicCue || 'None'}</span>
                {scene.subtitleText && <span>Subtitle: “{scene.subtitleText}”</span>}
                {assets.length > 0 && (
                  <label className="inline-flex items-center gap-1.5">
                    <span>Asset:</span>
                    <select
                      aria-label={`Scene ${scene.sceneNumber} linked asset`}
                      value={scene.assetId || ''}
                      onChange={(e) => handleUpdateScene(scene.id, { assetId: e.target.value || null })}
                      className="px-2 py-0.5 rounded bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7]"
                    >
                      <option value="">None</option>
                      {assets.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.originalName}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
