import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, Save } from 'lucide-react';
import type {
  Asset,
  MetadataValidationIssue,
  PlatformKey,
  PlatformMetadataFields,
  PlatformVariant,
} from '../../../shared/domain';
import { DualModeSwitch } from '../ModeToggle';
import { apiRequest, ApiError } from '../../lib/api';

interface PlatformMetadataTabProps {
  workspaceId: string;
  projectId: string;
  variants: PlatformVariant[];
  validations: Record<PlatformKey, MetadataValidationIssue[]>;
  assets: Asset[];
  onRefresh: () => Promise<void>;
}

const PLATFORM_META: Record<
  PlatformKey,
  {
    name: string;
    titleLabel: string;
    captionLabel: string;
    supportsPinnedComment: boolean;
    supportsMadeForKids: boolean;
  }
> = {
  youtube: {
    name: 'YouTube Shorts',
    titleLabel: 'Video Title (max 100 chars)',
    captionLabel: 'Description (max 5,000 chars)',
    supportsPinnedComment: true,
    supportsMadeForKids: true,
  },
  instagram: {
    name: 'Instagram Reels',
    titleLabel: 'Internal Headline / Cover Title',
    captionLabel: 'Reels Caption (max 2,200 chars)',
    supportsPinnedComment: true,
    supportsMadeForKids: false,
  },
  tiktok: {
    name: 'TikTok',
    titleLabel: 'Cover / Hook Label',
    captionLabel: 'Caption / Description',
    supportsPinnedComment: false,
    supportsMadeForKids: false,
  },
};

export function PlatformMetadataTab({
  workspaceId,
  projectId,
  variants,
  validations,
  assets,
  onRefresh,
}: PlatformMetadataTabProps) {
  const [selectedPlatform, setSelectedPlatform] = useState<PlatformKey>('youtube');
  const activeVariant = variants.find((v) => v.platform === selectedPlatform) || variants[0];

  const [form, setForm] = useState<PlatformMetadataFields>(activeVariant.manual);
  const [hashtagsText, setHashtagsText] = useState(activeVariant.manual.hashtags.join(' '));
  const [keywordsText, setKeywordsText] = useState(activeVariant.manual.keywordsTags.join(', '));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const found = variants.find((v) => v.platform === selectedPlatform);
    if (found) {
      setForm(found.manual);
      setHashtagsText(found.manual.hashtags.join(' '));
      setKeywordsText(found.manual.keywordsTags.join(', '));
      setNotice(null);
      setError(null);
    }
  }, [selectedPlatform, variants]);

  const metaConfig = PLATFORM_META[selectedPlatform];
  const currentIssues = validations[selectedPlatform] || [];
  const imageAssets = assets.filter(
    (a) => a.assetType === 'THUMBNAIL' || a.assetType === 'SCENE_IMAGE' || a.detectedMimeType.startsWith('image/')
  );

  const buildPayload = (): PlatformMetadataFields => ({
    ...form,
    hashtags: hashtagsText
      .split(/[\s,]+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .map((t) => (t.startsWith('#') ? t : `#${t}`)),
    keywordsTags: keywordsText
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean),
  });

  const handleSave = async (e: React.FormEvent, approveAfterSave = false) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const payload = buildPayload();
      const res = await apiRequest<{
        variant: PlatformVariant;
        approvalInvalidated: boolean;
      }>(`/workspaces/${workspaceId}/projects/${projectId}/variants/${selectedPlatform}`, {
        method: 'PATCH',
        body: {
          manual: payload,
          ...(approveAfterSave ? { approvalState: 'APPROVED' } : {}),
        },
      });
      await onRefresh();
      setNotice(
        res.approvalInvalidated
          ? `Saved ${metaConfig.name} metadata v${res.variant.version}. Previous approval was cleared because fields changed.`
          : approveAfterSave
            ? `Saved and approved ${metaConfig.name} metadata v${res.variant.version}.`
            : `Saved ${metaConfig.name} manual metadata revision v${res.variant.version}.`
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save metadata.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Platform Selector Tabs */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-[#2A3340] pb-4">
        <div role="tablist" aria-label="Destination platform variants" className="inline-flex items-center p-1 rounded-lg bg-[#151A22] border border-[#2A3340] gap-1 self-start max-w-full overflow-x-auto">
          {(['youtube', 'instagram', 'tiktok'] as PlatformKey[]).map((key) => {
            const v = variants.find((item) => item.platform === key);
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={selectedPlatform === key}
                onClick={() => setSelectedPlatform(key)}
                className={`px-3.5 py-2 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                  selectedPlatform === key
                    ? 'bg-[#1B222D] text-[#F3F5F7]'
                    : 'text-[#A0AAB7] hover:text-[#F3F5F7]'
                }`}
              >
                {PLATFORM_META[key].name} · v{v?.version ?? 1}
              </button>
            );
          })}
        </div>

        <DualModeSwitch
          label={`${metaConfig.name} Metadata Authoring Mode`}
          manualLabel="Manual"
          futureLabel="AI-assisted"
          futureDisabledReason="AI-assisted metadata requires a configured AI provider. Switching modes never overwrites manual edits."
          activeValue="MANUAL"
          futureAvailable={false}
        />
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

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <form onSubmit={(e) => handleSave(e, false)} className="lg:col-span-8 bg-[#151A22] border border-[#2A3340] rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#2A3340]">
            <div>
              <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                {metaConfig.name} — Manual Metadata
              </h2>
              <p className="text-xs text-[#707C8C]">
                Independent per-destination fields · Mode: {activeVariant.authoringMode} · Approval: {activeVariant.approvalState}
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-[#A0AAB7]">
              Revision v{activeVariant.version}
            </span>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="meta-title" className="text-xs font-medium text-[#A0AAB7]">
                {metaConfig.titleLabel}
              </label>
              <span className="text-xs font-mono tabular-nums text-[#707C8C]">
                {form.title.length} chars
              </span>
            </div>
            <input
              id="meta-title"
              type="text"
              value={form.title}
              onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
              placeholder={`Enter ${metaConfig.name} title...`}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="meta-caption" className="text-xs font-medium text-[#A0AAB7]">
                {metaConfig.captionLabel}
              </label>
              <span className="text-xs font-mono tabular-nums text-[#707C8C]">
                {form.captionDescription.length} chars
              </span>
            </div>
            <textarea
              id="meta-caption"
              rows={5}
              value={form.captionDescription}
              onChange={(e) => setForm((f) => ({ ...f, captionDescription: e.target.value }))}
              placeholder={`Write platform-native ${metaConfig.name} caption/description...`}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7] leading-relaxed"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="meta-hashtags" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Hashtags (space-separated)
              </label>
              <input
                id="meta-hashtags"
                type="text"
                value={hashtagsText}
                onChange={(e) => setHashtagsText(e.target.value)}
                placeholder="#engineering #science #shorts"
                className="w-full px-3.5 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              />
            </div>

            <div>
              <label htmlFor="meta-keywords" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Keywords / Search Tags (comma-separated)
              </label>
              <input
                id="meta-keywords"
                type="text"
                value={keywordsText}
                onChange={(e) => setKeywordsText(e.target.value)}
                placeholder="submarine cables, engineering explained"
                className="w-full px-3.5 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              />
            </div>

            <div>
              <label htmlFor="meta-cta" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Call to Action (CTA)
              </label>
              <input
                id="meta-cta"
                type="text"
                value={form.ctaText}
                onChange={(e) => setForm((f) => ({ ...f, ctaText: e.target.value }))}
                placeholder="What hidden system should we explain next?"
                className="w-full px-3.5 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              />
            </div>

            <div>
              <label htmlFor="meta-cat" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Category / Audience Focus
              </label>
              <input
                id="meta-cat"
                type="text"
                value={form.categoryOrAudience}
                onChange={(e) => setForm((f) => ({ ...f, categoryOrAudience: e.target.value }))}
                className="w-full px-3.5 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              />
            </div>
          </div>

          {metaConfig.supportsPinnedComment && (
            <div>
              <label htmlFor="meta-pinned" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Pinned Comment Draft
              </label>
              <textarea
                id="meta-pinned"
                rows={2}
                value={form.pinnedCommentDraft}
                onChange={(e) => setForm((f) => ({ ...f, pinnedCommentDraft: e.target.value }))}
                placeholder="Primary research links or follow-up prompt to pin after manual upload..."
                className="w-full px-3.5 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-[#2A3340]">
            <div>
              <label htmlFor="meta-vis" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Publishing Visibility
              </label>
              <select
                id="meta-vis"
                value={form.visibility}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    visibility: e.target.value as 'PUBLIC' | 'UNLISTED' | 'PRIVATE',
                  }))
                }
                className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              >
                <option value="PUBLIC">Public</option>
                <option value="UNLISTED">Unlisted</option>
                <option value="PRIVATE">Private</option>
              </select>
            </div>

            <div>
              <label htmlFor="meta-cover" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Cover / Thumbnail Asset
              </label>
              <select
                id="meta-cover"
                value={form.coverAssetId || ''}
                onChange={(e) => setForm((f) => ({ ...f, coverAssetId: e.target.value || null }))}
                className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              >
                <option value="">None selected</option>
                {imageAssets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.originalName}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="meta-alt" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Cover Alt Text
              </label>
              <input
                id="meta-alt"
                type="text"
                value={form.coverAltText}
                onChange={(e) => setForm((f) => ({ ...f, coverAltText: e.target.value }))}
                placeholder="Accessible description..."
                className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              />
            </div>
          </div>

          {metaConfig.supportsMadeForKids && (
            <label className="flex items-center gap-2 text-xs text-[#A0AAB7] cursor-pointer">
              <input
                type="checkbox"
                checked={form.madeForKids}
                onChange={(e) => setForm((f) => ({ ...f, madeForKids: e.target.checked }))}
                className="accent-[#8B7CFF]"
              />
              <span>Made for Kids (YouTube audience disclosure)</span>
            </label>
          )}

          <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF] disabled:opacity-60"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving...' : 'Save Manual Draft'}</span>
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={(e) => handleSave(e, true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[#1B222D] border border-[#C8F36A]/50 text-[#C8F36A] hover:bg-[#232C3A] disabled:opacity-60"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Save & Approve Snapshot</span>
            </button>
          </div>
        </form>

        {/* Right Inspector: Validation & Revisions */}
        <aside className="lg:col-span-4 space-y-5">
          <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-3">
            <h3 className="font-display text-sm font-semibold text-[#F3F5F7]">
              Platform Validation Checks
            </h3>
            {currentIssues.length === 0 ? (
              <div className="flex items-center gap-2 text-xs text-[#4ADE80]">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>All verified {metaConfig.name} limits look good.</span>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {currentIssues.map((issue, i) => (
                  <li key={`${issue.field}-${i}`} className="flex items-start gap-2 text-xs">
                    {issue.severity === 'error' ? (
                      <AlertCircle className="w-4 h-4 text-[#F87171] shrink-0 mt-0.5" />
                    ) : issue.severity === 'warning' ? (
                      <AlertCircle className="w-4 h-4 text-[#F59E0B] shrink-0 mt-0.5" />
                    ) : (
                      <Info className="w-4 h-4 text-[#A0AAB7] shrink-0 mt-0.5" />
                    )}
                    <span className="text-[#A0AAB7] leading-relaxed">{issue.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-2">
            <h3 className="font-display text-sm font-semibold text-[#F3F5F7]">
              Mode Isolation Guarantee
            </h3>
            <p className="text-xs text-[#A0AAB7] leading-relaxed">
              Manual metadata and future AI-assisted suggestions are stored in separate fields.
              Enabling or switching metadata mode in a future phase will never silently overwrite your manual edits, and your Publishing Delivery mode (Manual Upload vs Official API) remains completely independent.
            </p>
          </section>

          <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-3">
            <h3 className="font-display text-sm font-semibold text-[#F3F5F7]">
              {metaConfig.name} Revisions ({activeVariant.revisions.length})
            </h3>
            <ul className="divide-y divide-[#2A3340]">
              {[...activeVariant.revisions].reverse().slice(0, 8).map((rev) => (
                <li key={rev.version} className="py-2 first:pt-0 text-xs">
                  <p className="text-[#F3F5F7] font-medium truncate">
                    v{rev.version} · {rev.manualSnapshot.title || '(Untitled draft)'}
                  </p>
                  <p className="text-[#707C8C] font-mono tabular-nums mt-0.5">
                    {rev.authoringMode} · {rev.savedAt.replace('T', ' ').slice(0, 16)}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        </aside>
      </div>
    </div>
  );
}
