import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Download,
  Eye,
  FileText,
  Film,
  Image as ImageIcon,
  Music,
  Pencil,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { Asset, AssetType, ContentProject, PlatformKey } from '../../shared/domain';
import { AppShell } from '../components/AppShell';
import { useAuth } from '../context/AuthContext';
import { apiRequest, ApiError, resolveApiUrl, uploadAssetWithProgress } from '../lib/api';

type AssetRow = Asset & { projectTitle: string | null };

const ASSET_TYPE_LABELS: Record<AssetType, string> = {
  MASTER_VIDEO: 'Master Video',
  PLATFORM_VIDEO: 'Platform Render',
  THUMBNAIL: 'Thumbnail / Cover',
  SCENE_IMAGE: 'Scene Still / Illustration',
  VOICEOVER_AUDIO: 'Voice-Over Audio',
  MUSIC_SFX: 'Music / SFX',
  SUBTITLE_TRANSCRIPT: 'Subtitles / Transcript',
  RESEARCH_DOC: 'Research Document',
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function AssetsPage() {
  const { activeWorkspace } = useAuth();
  const [searchParams] = useSearchParams();
  const initialProjectId = searchParams.get('projectId') || '';

  const [assets, setAssets] = useState<AssetRow[]>([]);
  const [projects, setProjects] = useState<ContentProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<'ALL' | AssetType>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  // Upload form
  const [file, setFile] = useState<File | null>(null);
  const [assetType, setAssetType] = useState<AssetType>('MASTER_VIDEO');
  const [platformTarget, setPlatformTarget] = useState<'all' | PlatformKey>('all');
  const [projectId, setProjectId] = useState(initialProjectId);
  const [notes, setNotes] = useState('');
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const abortRef = useRef<AbortController | null>(null);

  // Edit metadata modal
  const [editingAsset, setEditingAsset] = useState<AssetRow | null>(null);
  const [editName, setEditName] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editProjectId, setEditProjectId] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Private Authorized Preview modal
  const [previewAsset, setPreviewAsset] = useState<{ asset: AssetRow; url: string } | null>(null);

  const loadLibrary = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoading(true);
    setError(null);
    try {
      const [assetRes, projRes] = await Promise.all([
        apiRequest<{ assets: AssetRow[] }>(`/workspaces/${activeWorkspace.id}/assets`),
        apiRequest<{ projects: ContentProject[] }>(`/workspaces/${activeWorkspace.id}/projects`),
      ]);
      setAssets(assetRes.assets);
      setProjects(projRes.projects);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load Asset Library.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace?.id]);

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace || !file) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setUploading(true);
    setProgress(0);
    setError(null);
    setNotice(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('assetType', assetType);
      fd.append('platformTarget', platformTarget);
      if (projectId) fd.append('projectId', projectId);
      fd.append('notes', notes.trim());

      const res = await uploadAssetWithProgress<{ asset: Asset }>(
        activeWorkspace.id,
        fd,
        (pct) => setProgress(pct),
        controller.signal
      );
      setFile(null);
      setNotes('');
      const inputEl = document.getElementById('asset-file-input') as HTMLInputElement | null;
      if (inputEl) inputEl.value = '';
      setNotice(
        `Uploaded "${res.asset.originalName}" privately (${res.asset.detectedMimeType}, ${formatBytes(res.asset.sizeBytes)}, SHA-256 ${res.asset.checksumSha256.slice(0, 12)}). Original file preserved unmodified.`
      );
      await loadLibrary();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'File upload failed.');
    } finally {
      abortRef.current = null;
      setUploading(false);
    }
  };

  const handleCancelUpload = () => {
    abortRef.current?.abort();
  };

  const openEditModal = (asset: AssetRow) => {
    setEditingAsset(asset);
    setEditName(asset.originalName);
    setEditNotes(asset.notes || '');
    setEditTags((asset.tags || []).join(', '));
    setEditProjectId(asset.projectId || '');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace || !editingAsset) return;
    setSavingEdit(true);
    setError(null);
    try {
      const parsedTags = editTags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      await apiRequest(`/workspaces/${activeWorkspace.id}/assets/${editingAsset.id}`, {
        method: 'PATCH',
        body: {
          originalName: editName.trim(),
          notes: editNotes.trim(),
          tags: parsedTags,
          projectId: editProjectId || null,
        },
      });
      setEditingAsset(null);
      setNotice('Asset metadata updated.');
      await loadLibrary();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update asset metadata.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handlePreview = async (asset: AssetRow) => {
    if (!activeWorkspace) return;
    setError(null);
    try {
      const res = await apiRequest<{ url: string }>(
        `/workspaces/${activeWorkspace.id}/assets/${asset.id}/access-url`
      );
      setPreviewAsset({ asset, url: resolveApiUrl(res.url) });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not authorize asset preview.');
    }
  };

  const handleDownload = async (asset: AssetRow) => {
    if (!activeWorkspace) return;
    setError(null);
    try {
      const res = await apiRequest<{ url: string }>(
        `/workspaces/${activeWorkspace.id}/assets/${asset.id}/access-url?download=1`
      );
      const a = document.createElement('a');
      a.href = resolveApiUrl(res.url);
      a.download = asset.originalName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not authorize asset download.');
    }
  };

  const handleDelete = async (asset: AssetRow) => {
    if (!activeWorkspace) return;
    setError(null);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/assets/${asset.id}`, {
        method: 'DELETE',
      });
      await loadLibrary();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete asset.');
    }
  };

  const q = searchQuery.trim().toLowerCase();
  const filteredAssets = assets.filter((a) => {
    if (typeFilter !== 'ALL' && a.assetType !== typeFilter) return false;
    if (!q) return true;
    return (
      a.originalName.toLowerCase().includes(q) ||
      (a.notes || '').toLowerCase().includes(q) ||
      (a.tags || []).some((t) => t.toLowerCase().includes(q))
    );
  });

  const renderIcon = (mime: string) => {
    if (mime.startsWith('video/')) return <Film className="w-4 h-4 text-[#8B7CFF]" />;
    if (mime.startsWith('image/')) return <ImageIcon className="w-4 h-4 text-[#C8F36A]" />;
    if (mime.startsWith('audio/')) return <Music className="w-4 h-4 text-[#F59E0B]" />;
    return <FileText className="w-4 h-4 text-[#A0AAB7]" />;
  };

  return (
    <AppShell breadcrumbs={[{ label: 'Asset Library' }]}>
      <div className="space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl lg:text-[28px] font-semibold text-[#F3F5F7]">
              Private Asset Library
            </h1>
            <p className="mt-1 text-sm text-[#A0AAB7]">
              Manual media intake: upload finished master videos, platform renders, thumbnails, audio, subtitles, and research PDFs without AI or social OAuth.
            </p>
          </div>
          <div className="inline-flex items-center gap-2 text-xs text-[#A0AAB7]">
            <ShieldCheck className="w-4 h-4 text-[#4ADE80]" />
            <span>Private storage · Short-lived signed access · Original files unaltered</span>
          </div>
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

        {/* Upload Panel */}
        <form
          onSubmit={handleUpload}
          className="bg-[#151A22] border border-[#2A3340] rounded-xl p-6 space-y-4"
        >
          <div>
            <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
              Manual Video & Media Upload
            </h2>
            <p className="text-xs text-[#707C8C]">
              Accepted: MP4, MOV, WebM, PNG, JPG, WebP, MP3, WAV, M4A, OGG, SRT, VTT, TXT, MD, PDF (up to 250 MB). Validated via server magic-byte inspection.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="md:col-span-2">
              <label htmlFor="asset-file-input" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Select Media File
              </label>
              <input
                id="asset-file-input"
                type="file"
                required
                accept=".mp4,.mov,.webm,.m4v,.png,.jpg,.jpeg,.webp,.mp3,.wav,.m4a,.ogg,.srt,.vtt,.txt,.md,.pdf"
                onChange={(e) => setFile(e.target.files?.[0] || null)}
                className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7] file:mr-3 file:px-3 file:py-1 file:rounded file:border-0 file:bg-[#1B222D] file:text-xs file:font-medium file:text-[#F3F5F7]"
              />
            </div>

            <div>
              <label htmlFor="asset-type" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Asset Category
              </label>
              <select
                id="asset-type"
                value={assetType}
                onChange={(e) => setAssetType(e.target.value as AssetType)}
                className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              >
                {Object.entries(ASSET_TYPE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="asset-platform" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Target Platform
              </label>
              <select
                id="asset-platform"
                value={platformTarget}
                onChange={(e) => setPlatformTarget(e.target.value as 'all' | PlatformKey)}
                className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              >
                <option value="all">All Platforms (Master)</option>
                <option value="youtube">YouTube Shorts</option>
                <option value="instagram">Instagram Reels</option>
                <option value="tiktok">TikTok</option>
              </select>
            </div>

            <div className="md:col-span-2">
              <label htmlFor="asset-project" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Link to Content Project
              </label>
              <select
                id="asset-project"
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              >
                <option value="">Workspace-level (unlinked)</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-2">
              <label htmlFor="asset-notes" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Render / Asset Notes
              </label>
              <input
                id="asset-notes"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g., 1080x1920 60fps master export, captions baked"
                className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              />
            </div>
          </div>

          {uploading && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-mono tabular-nums text-[#A0AAB7]">
                <span>Uploading privately...</span>
                <span>{progress}%</span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[#0D1015] overflow-hidden">
                <div
                  className="h-full bg-[#8B7CFF] transition-all duration-150"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2">
            {uploading && (
              <button
                type="button"
                onClick={handleCancelUpload}
                className="px-3.5 py-2 rounded-lg text-xs font-medium bg-[#2A161A] border border-[#F87171]/40 text-[#FCA5A5]"
              >
                Cancel Upload
              </button>
            )}
            <button
              type="submit"
              disabled={uploading || !file}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF] disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{uploading ? `Uploading (${progress}%)` : 'Upload to Private Library'}</span>
            </button>
          </div>
        </form>

        {/* Search & Filter Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative sm:w-72">
            <Search className="w-3.5 h-3.5 text-[#707C8C] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search filenames, notes, tags..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#151A22] border border-[#2A3340] text-xs text-[#F3F5F7]"
            />
          </div>
          <div className="flex items-center gap-1 overflow-x-auto pb-1">
            {(['ALL', ...Object.keys(ASSET_TYPE_LABELS)] as Array<'ALL' | AssetType>).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setTypeFilter(key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap border transition-colors ${
                  typeFilter === key
                    ? 'bg-[#1B222D] border-[#384354] text-[#F3F5F7]'
                    : 'bg-[#151A22] border-[#2A3340] text-[#A0AAB7] hover:text-[#F3F5F7]'
                }`}
              >
                {key === 'ALL' ? `All (${assets.length})` : ASSET_TYPE_LABELS[key]}
              </button>
            ))}
          </div>
        </div>

        {/* Asset Inventory Table */}
        {loading ? (
          <div className="h-44 rounded-xl bg-[#151A22] border border-[#2A3340] animate-pulse" />
        ) : filteredAssets.length === 0 ? (
          <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-10 text-center space-y-2">
            <Film className="w-8 h-8 text-[#707C8C] mx-auto" />
            <p className="text-base font-medium text-[#F3F5F7]">No assets in this view yet</p>
            <p className="text-xs text-[#A0AAB7]">
              Upload your finished MP4/WebM video, thumbnail, or script document above to prepare publishing handoffs.
            </p>
          </div>
        ) : (
          <div className="bg-[#151A22] border border-[#2A3340] rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#2A3340] text-xs text-[#707C8C]">
                    <th className="py-3 px-5 font-medium">File & Checksum</th>
                    <th className="py-3 px-4 font-medium">Type & Target</th>
                    <th className="py-3 px-4 font-medium">Linked Project</th>
                    <th className="py-3 px-4 font-medium text-right">Size</th>
                    <th className="py-3 px-5 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2A3340] text-sm">
                  {filteredAssets.map((asset) => (
                    <tr key={asset.id} className="hover:bg-[#1B222D]/60">
                      <td className="py-3.5 px-5 max-w-md">
                        <div className="flex items-start gap-2.5">
                          <span className="mt-0.5 shrink-0">{renderIcon(asset.detectedMimeType)}</span>
                          <div className="min-w-0">
                            <p className="font-medium text-[#F3F5F7] truncate">{asset.originalName}</p>
                            <p className="text-xs font-mono text-[#707C8C] truncate">
                              {asset.detectedMimeType} · sha256:{asset.checksumSha256.slice(0, 12)}
                            </p>
                            {asset.notes && (
                              <p className="text-xs text-[#A0AAB7] mt-0.5 truncate">{asset.notes}</p>
                            )}
                            {asset.tags && asset.tags.length > 0 && (
                              <p className="text-[11px] font-mono text-[#8B7CFF] mt-0.5 truncate">
                                {asset.tags.map((t) => `#${t}`).join(' ')}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-[#A0AAB7] whitespace-nowrap">
                        <p className="text-[#F3F5F7]">{ASSET_TYPE_LABELS[asset.assetType]}</p>
                        <p className="text-[#707C8C]">{asset.platformTarget}</p>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-[#A0AAB7] max-w-[200px] truncate">
                        {asset.projectTitle || 'Workspace-level'}
                      </td>
                      <td className="py-3.5 px-4 text-xs font-mono tabular-nums text-[#F3F5F7] text-right whitespace-nowrap">
                        {formatBytes(asset.sizeBytes)}
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handlePreview(asset)}
                            aria-label={`Preview ${asset.originalName}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7] hover:border-[#8B7CFF]"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Preview</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(asset)}
                            aria-label={`Edit ${asset.originalName}`}
                            className="p-1.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-[#A0AAB7] hover:text-[#F3F5F7]"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDownload(asset)}
                            aria-label={`Download ${asset.originalName}`}
                            className="p-1.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-[#A0AAB7] hover:text-[#F3F5F7]"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(asset)}
                            aria-label={`Delete ${asset.originalName}`}
                            className="p-1.5 rounded-lg text-[#707C8C] hover:text-[#F87171]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Edit Asset Metadata Modal */}
        {editingAsset && (
          <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
            <form
              onSubmit={handleSaveEdit}
              className="w-full max-w-md bg-[#151A22] border border-[#2A3340] rounded-xl p-6 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-display text-base font-semibold text-[#F3F5F7]">
                  Edit Asset Metadata
                </h3>
                <button type="button" onClick={() => setEditingAsset(null)} className="text-[#A0AAB7]">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <label className="block space-y-1 text-xs">
                <span className="text-[#A0AAB7]">Display Filename</span>
                <input
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </label>
              <label className="block space-y-1 text-xs">
                <span className="text-[#A0AAB7]">Linked Project</span>
                <select
                  value={editProjectId}
                  onChange={(e) => setEditProjectId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                >
                  <option value="">Workspace-level (unlinked)</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1 text-xs">
                <span className="text-[#A0AAB7]">Tags (comma-separated)</span>
                <input
                  value={editTags}
                  onChange={(e) => setEditTags(e.target.value)}
                  placeholder="master, 9x16, captions-baked"
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </label>
              <label className="block space-y-1 text-xs">
                <span className="text-[#A0AAB7]">Notes</span>
                <input
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </label>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingAsset(null)}
                  className="px-3 py-1.5 rounded-lg text-xs text-[#A0AAB7]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015]"
                >
                  {savingEdit ? 'Saving…' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Private Signed Preview Modal */}
        {previewAsset && (
          <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
            <div className="w-full max-w-2xl bg-[#151A22] border border-[#2A3340] rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[#2A3340] flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <h3 className="font-display text-sm font-semibold text-[#F3F5F7] truncate">
                    {previewAsset.asset.originalName}
                  </h3>
                  <p className="text-xs font-mono text-[#707C8C]">
                    Authorized private stream · {previewAsset.asset.detectedMimeType} · {formatBytes(previewAsset.asset.sizeBytes)}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close preview"
                  onClick={() => setPreviewAsset(null)}
                  className="p-1.5 rounded-lg text-[#A0AAB7] hover:text-[#F3F5F7]"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="p-6 bg-[#0D1015] flex flex-col items-center justify-center min-h-[260px]">
                {previewAsset.asset.detectedMimeType.startsWith('video/') ? (
                  <video
                    controls
                    src={previewAsset.url}
                    className="max-h-[60vh] w-full rounded-lg bg-black"
                  />
                ) : previewAsset.asset.detectedMimeType.startsWith('image/') ? (
                  <img
                    src={previewAsset.url}
                    alt={previewAsset.asset.originalName}
                    referrerPolicy="no-referrer"
                    className="max-h-[60vh] rounded-lg object-contain"
                  />
                ) : previewAsset.asset.detectedMimeType.startsWith('audio/') ? (
                  <audio controls src={previewAsset.url} className="w-full" />
                ) : (
                  <div className="text-center space-y-3">
                    <FileText className="w-10 h-10 text-[#A0AAB7] mx-auto" />
                    <p className="text-sm text-[#A0AAB7]">
                      Inline preview is unavailable for {previewAsset.asset.detectedMimeType}. Download the original file safely below.
                    </p>
                  </div>
                )}
              </div>
              <div className="px-5 py-3.5 border-t border-[#2A3340] flex items-center justify-between gap-3 text-xs">
                <span className="font-mono text-[#707C8C] truncate">
                  SHA-256: {previewAsset.asset.checksumSha256}
                </span>
                <button
                  type="button"
                  onClick={() => handleDownload(previewAsset.asset)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg font-semibold bg-[#8B7CFF] text-[#0D1015] whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Original</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
