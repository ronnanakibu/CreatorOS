import React, { useEffect, useState } from 'react';
import { Palette, Save } from 'lucide-react';
import type { ChannelProfile, PlatformKey } from '../../shared/domain';
import { AppShell } from '../components/AppShell';
import { useAuth } from '../context/AuthContext';
import { apiRequest, ApiError } from '../lib/api';

const EMPTY_FORM = {
  name: '',
  handle: '',
  primaryPlatform: 'youtube' as PlatformKey,
  niche: '',
  targetAudience: '',
  language: 'English',
  region: 'Global',
  toneOfVoice: '',
  vocabularyRules: '',
  visualPalette: '',
  typographyStyle: '',
  subtitleStyle: '',
  thumbnailStyle: '',
  storytellingPreferences: '',
  bannedCliches: '',
  ctaStyle: '',
  publishingCadence: '',
  defaultMetadataNotes: '',
};

export function ChannelIdentityPage() {
  const { activeWorkspace } = useAuth();
  const [channelId, setChannelId] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!activeWorkspace) return;
    let active = true;
    setLoading(true);
    apiRequest<{ channels: ChannelProfile[] }>(`/workspaces/${activeWorkspace.id}/channels`)
      .then((res) => {
        if (!active) return;
        const primary = res.channels[0];
        if (primary) {
          setChannelId(primary.id);
          setForm({
            name: primary.name,
            handle: primary.handle,
            primaryPlatform: primary.primaryPlatform,
            niche: primary.niche,
            targetAudience: primary.targetAudience,
            language: primary.language,
            region: primary.region,
            toneOfVoice: primary.toneOfVoice,
            vocabularyRules: primary.vocabularyRules,
            visualPalette: primary.visualPalette,
            typographyStyle: primary.typographyStyle,
            subtitleStyle: primary.subtitleStyle,
            thumbnailStyle: primary.thumbnailStyle,
            storytellingPreferences: primary.storytellingPreferences,
            bannedCliches: primary.bannedCliches,
            ctaStyle: primary.ctaStyle,
            publishingCadence: primary.publishingCadence,
            defaultMetadataNotes: primary.defaultMetadataNotes,
          });
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof ApiError ? err.message : 'Unable to load channel profile.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeWorkspace]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      if (channelId) {
        await apiRequest(`/workspaces/${activeWorkspace.id}/channels/${channelId}`, {
          method: 'PATCH',
          body: form,
        });
      } else {
        const created = await apiRequest<{ channel: ChannelProfile }>(
          `/workspaces/${activeWorkspace.id}/channels`,
          { method: 'POST', body: form }
        );
        setChannelId(created.channel.id);
      }
      setNotice('Channel Identity saved. Applied as editorial guidance without overwriting existing projects.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save Channel Identity.');
    } finally {
      setSaving(false);
    }
  };

  const setField = (key: keyof typeof EMPTY_FORM, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  return (
    <AppShell breadcrumbs={[{ label: 'Channel Identity' }]}>
      <div className="space-y-6 max-w-5xl">
        <div>
          <h1 className="font-display text-2xl lg:text-[28px] font-semibold text-[#F3F5F7]">
            Channel Identity
          </h1>
          <p className="mt-1 text-sm text-[#A0AAB7]">
            Define editorial positioning, storytelling rules, visual style, banned clichés, and CTA voice for your knowledge channel. Used as guidance—never silently mutates existing scripts.
          </p>
        </div>

        {error && (
          <div role="alert" className="p-3.5 rounded-lg bg-[#2A161A] border border-[#F87171]/40 text-sm text-[#FCA5A5]">
            {error}
          </div>
        )}
        {notice && (
          <div role="status" className="p-3.5 rounded-lg bg-[#14241B] border border-[#4ADE80]/40 text-sm text-[#86EFAC]">
            {notice}
          </div>
        )}

        {loading ? (
          <div className="h-96 rounded-xl bg-[#151A22] border border-[#2A3340] animate-pulse" />
        ) : (
          <form onSubmit={handleSave} className="space-y-6">
            <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-6 space-y-4">
              <div className="flex items-center gap-2">
                <Palette className="w-4 h-4 text-[#8B7CFF]" />
                <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                  Core Positioning & Audience
                </h2>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label htmlFor="ch-name" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Channel Name
                  </label>
                  <input
                    id="ch-name"
                    type="text"
                    required
                    value={form.name}
                    onChange={(e) => setField('name', e.target.value)}
                    placeholder="e.g., Atlas Explained"
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>
                <div>
                  <label htmlFor="ch-handle" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Primary Handle
                  </label>
                  <input
                    id="ch-handle"
                    type="text"
                    value={form.handle}
                    onChange={(e) => setField('handle', e.target.value)}
                    placeholder="@channelhandle"
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>
                <div>
                  <label htmlFor="ch-platform" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Primary Platform
                  </label>
                  <select
                    id="ch-platform"
                    value={form.primaryPlatform}
                    onChange={(e) => setField('primaryPlatform', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  >
                    <option value="youtube">YouTube Shorts</option>
                    <option value="instagram">Instagram Reels</option>
                    <option value="tiktok">TikTok</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="ch-niche" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Knowledge Niche & Promise
                  </label>
                  <textarea
                    id="ch-niche"
                    rows={2}
                    value={form.niche}
                    onChange={(e) => setField('niche', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>
                <div>
                  <label htmlFor="ch-audience" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Target Audience
                  </label>
                  <textarea
                    id="ch-audience"
                    rows={2}
                    value={form.targetAudience}
                    onChange={(e) => setField('targetAudience', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>
              </div>
            </section>

            <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-6 space-y-4">
              <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                Voice, Vocabulary & Storytelling Rules
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="ch-tone" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Tone of Voice
                  </label>
                  <textarea
                    id="ch-tone"
                    rows={2}
                    value={form.toneOfVoice}
                    onChange={(e) => setField('toneOfVoice', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>
                <div>
                  <label htmlFor="ch-vocab" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Vocabulary Rules
                  </label>
                  <textarea
                    id="ch-vocab"
                    rows={2}
                    value={form.vocabularyRules}
                    onChange={(e) => setField('vocabularyRules', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>
                <div>
                  <label htmlFor="ch-story" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Storytelling Preferences
                  </label>
                  <textarea
                    id="ch-story"
                    rows={2}
                    value={form.storytellingPreferences}
                    onChange={(e) => setField('storytellingPreferences', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>
                <div>
                  <label htmlFor="ch-cliches" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Banned Clichés & Content Boundaries
                  </label>
                  <textarea
                    id="ch-cliches"
                    rows={2}
                    value={form.bannedCliches}
                    onChange={(e) => setField('bannedCliches', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>
              </div>
            </section>

            <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-6 space-y-4">
              <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                Visual Direction, Subtitles & Publishing Cadence
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="ch-palette" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Visual Palette & References
                  </label>
                  <input
                    id="ch-palette"
                    type="text"
                    value={form.visualPalette}
                    onChange={(e) => setField('visualPalette', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>
                <div>
                  <label htmlFor="ch-font" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Typography Guidance
                  </label>
                  <input
                    id="ch-font"
                    type="text"
                    value={form.typographyStyle}
                    onChange={(e) => setField('typographyStyle', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>
                <div>
                  <label htmlFor="ch-subs" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Subtitle Style
                  </label>
                  <input
                    id="ch-subs"
                    type="text"
                    value={form.subtitleStyle}
                    onChange={(e) => setField('subtitleStyle', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>
                <div>
                  <label htmlFor="ch-thumb" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Thumbnail / Cover Direction
                  </label>
                  <input
                    id="ch-thumb"
                    type="text"
                    value={form.thumbnailStyle}
                    onChange={(e) => setField('thumbnailStyle', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>
                <div>
                  <label htmlFor="ch-cta" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    CTA Rules
                  </label>
                  <input
                    id="ch-cta"
                    type="text"
                    value={form.ctaStyle}
                    onChange={(e) => setField('ctaStyle', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>
                <div>
                  <label htmlFor="ch-cadence" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Preferred Publishing Cadence (User-Configured)
                  </label>
                  <input
                    id="ch-cadence"
                    type="text"
                    value={form.publishingCadence}
                    onChange={(e) => setField('publishingCadence', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="ch-meta-notes" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Default Citation & Metadata Notes
                </label>
                <textarea
                  id="ch-meta-notes"
                  rows={2}
                  value={form.defaultMetadataNotes}
                  onChange={(e) => setField('defaultMetadataNotes', e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </div>
            </section>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF] disabled:opacity-50"
              >
                <Save className="w-4 h-4" />
                <span>{saving ? 'Saving...' : 'Save Channel Identity'}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </AppShell>
  );
}
