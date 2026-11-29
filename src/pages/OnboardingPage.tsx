import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import type { PlatformKey, Workspace } from '../../shared/domain';
import { useAuth } from '../context/AuthContext';
import { apiRequest, ApiError } from '../lib/api';

const TIMEZONES = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Jakarta',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
];

export function OnboardingPage() {
  const { activeWorkspace, updateActiveWorkspaceState } = useAuth();
  const navigate = useNavigate();

  const [workspaceName, setWorkspaceName] = useState(activeWorkspace?.name || '');
  const [timezone, setTimezone] = useState(activeWorkspace?.timezone || 'UTC');
  const [language, setLanguage] = useState(activeWorkspace?.language || 'en');
  const [channelName, setChannelName] = useState('');
  const [handle, setHandle] = useState('');
  const [primaryPlatform, setPrimaryPlatform] = useState<PlatformKey>('youtube');
  const [niche, setNiche] = useState('');
  const [toneOfVoice, setToneOfVoice] = useState('Clear, evidence-backed, calm editorial tone');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!activeWorkspace) return null;

  const handleComplete = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const wsRes = await apiRequest<{ workspace: Workspace }>(
        `/workspaces/${activeWorkspace.id}`,
        {
          method: 'PATCH',
          body: {
            name: workspaceName.trim() || activeWorkspace.name,
            timezone,
            language,
            onboardingCompleted: true,
          },
        }
      );
      updateActiveWorkspaceState(wsRes.workspace);

      if (channelName.trim()) {
        await apiRequest(`/workspaces/${activeWorkspace.id}/channels`, {
          method: 'POST',
          body: {
            name: channelName.trim(),
            handle: handle.trim(),
            primaryPlatform,
            niche: niche.trim(),
            toneOfVoice: toneOfVoice.trim(),
          },
        });
      }
      navigate('/overview');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save onboarding settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleSkip = async () => {
    try {
      const wsRes = await apiRequest<{ workspace: Workspace }>(
        `/workspaces/${activeWorkspace.id}`,
        { method: 'PATCH', body: { onboardingCompleted: true } }
      );
      updateActiveWorkspaceState(wsRes.workspace);
    } catch {
      // navigate anyway
    }
    navigate('/overview');
  };

  return (
    <div className="min-h-screen bg-[#0D1015] text-[#F3F5F7] flex items-center justify-center p-6">
      <div className="w-full max-w-2xl bg-[#151A22] border border-[#2A3340] rounded-xl p-6 lg:p-8 space-y-6">
        <div className="flex items-start justify-between gap-4 border-b border-[#2A3340] pb-5">
          <div>
            <p className="text-xs font-medium text-[#8B7CFF]">First-Run Studio Setup</p>
            <h1 className="mt-1 font-display text-2xl font-semibold text-[#F3F5F7]">
              Configure your Creator OS workspace
            </h1>
            <p className="mt-1.5 text-sm text-[#A0AAB7]">
              Set your timezone and first channel identity. Operating modes start in Manual-First mode with no external APIs required.
            </p>
          </div>
          <button
            type="button"
            onClick={handleSkip}
            className="text-xs text-[#A0AAB7] hover:text-[#F3F5F7] underline whitespace-nowrap"
          >
            Skip for now
          </button>
        </div>

        {error && (
          <div role="alert" className="p-3 rounded-lg bg-[#2A161A] border border-[#F87171]/40 text-sm text-[#FCA5A5]">
            {error}
          </div>
        )}

        <form onSubmit={handleComplete} className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label htmlFor="ob-ws-name" className="block text-xs font-medium text-[#A0AAB7] mb-1.5">
                Workspace Name
              </label>
              <input
                id="ob-ws-name"
                type="text"
                required
                value={workspaceName}
                onChange={(e) => setWorkspaceName(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              />
            </div>

            <div>
              <label htmlFor="ob-tz" className="block text-xs font-medium text-[#A0AAB7] mb-1.5">
                Editorial Calendar Timezone
              </label>
              <select
                id="ob-tz"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              >
                {TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="ob-lang" className="block text-xs font-medium text-[#A0AAB7] mb-1.5">
                Primary Language
              </label>
              <input
                id="ob-lang"
                type="text"
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                placeholder="en"
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              />
            </div>
          </div>

          <div className="border-t border-[#2A3340] pt-5 space-y-4">
            <div>
              <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                Initial Channel Identity (Optional)
              </h2>
              <p className="text-xs text-[#A0AAB7] mt-0.5">
                Define your editorial voice and niche so scripts and platform metadata stay consistent.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="ob-ch-name" className="block text-xs font-medium text-[#A0AAB7] mb-1.5">
                  Channel Name
                </label>
                <input
                  id="ob-ch-name"
                  type="text"
                  value={channelName}
                  onChange={(e) => setChannelName(e.target.value)}
                  placeholder="e.g., Systems Unpacked"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </div>

              <div>
                <label htmlFor="ob-ch-handle" className="block text-xs font-medium text-[#A0AAB7] mb-1.5">
                  Handle
                </label>
                <input
                  id="ob-ch-handle"
                  type="text"
                  value={handle}
                  onChange={(e) => setHandle(e.target.value)}
                  placeholder="@systemsunpacked"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </div>

              <div>
                <label htmlFor="ob-ch-platform" className="block text-xs font-medium text-[#A0AAB7] mb-1.5">
                  Primary Channel
                </label>
                <select
                  id="ob-ch-platform"
                  value={primaryPlatform}
                  onChange={(e) => setPrimaryPlatform(e.target.value as PlatformKey)}
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                >
                  <option value="youtube">YouTube Shorts</option>
                  <option value="instagram">Instagram Reels</option>
                  <option value="tiktok">TikTok</option>
                </select>
              </div>

              <div>
                <label htmlFor="ob-ch-niche" className="block text-xs font-medium text-[#A0AAB7] mb-1.5">
                  Knowledge Niche
                </label>
                <input
                  id="ob-ch-niche"
                  type="text"
                  value={niche}
                  onChange={(e) => setNiche(e.target.value)}
                  placeholder="Infrastructure, science, history"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="ob-ch-tone" className="block text-xs font-medium text-[#A0AAB7] mb-1.5">
                  Editorial Tone of Voice
                </label>
                <input
                  id="ob-ch-tone"
                  type="text"
                  value={toneOfVoice}
                  onChange={(e) => setToneOfVoice(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF] disabled:opacity-60 transition-colors"
            >
              <span>{saving ? 'Saving workspace...' : 'Enter Creator OS'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
