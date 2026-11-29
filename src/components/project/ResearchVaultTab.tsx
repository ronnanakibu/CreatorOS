import React, { useState } from 'react';
import { CheckCircle2, ExternalLink, Plus, Trash2, AlertTriangle } from 'lucide-react';
import type {
  ClaimVerificationStatus,
  ResearchClaim,
  ResearchSource,
  SourceType,
} from '../../../shared/domain';
import { apiRequest, ApiError } from '../../lib/api';

interface ResearchVaultTabProps {
  workspaceId: string;
  projectId: string;
  sources: ResearchSource[];
  claims: ResearchClaim[];
  onRefresh: () => Promise<void>;
}

const SOURCE_TYPE_LABELS: Record<SourceType, string> = {
  PRIMARY_RESEARCH: 'Primary Research',
  OFFICIAL_DOCS: 'Official Documentation',
  REVIEW_ARTICLE: 'Review Article',
  NEWS_REPORT: 'News Reporting',
  EXPERT_COMMENTARY: 'Expert Commentary',
  GENERAL_WEB: 'General Web',
};

const CLAIM_STATUS_STYLE: Record<ClaimVerificationStatus, string> = {
  VERIFIED: 'text-[#4ADE80]',
  PRELIMINARY: 'text-[#FDE68A]',
  DISPUTED: 'text-[#FCA5A5]',
  UNVERIFIED: 'text-[#A0AAB7]',
};

export function ResearchVaultTab({
  workspaceId,
  projectId,
  sources,
  claims,
  onRefresh,
}: ResearchVaultTabProps) {
  const [error, setError] = useState<string | null>(null);

  // Source form
  const [srcTitle, setSrcTitle] = useState('');
  const [srcUrl, setSrcUrl] = useState('');
  const [srcPublisher, setSrcPublisher] = useState('');
  const [srcAuthor, setSrcAuthor] = useState('');
  const [srcDate, setSrcDate] = useState('');
  const [srcType, setSrcType] = useState<SourceType>('PRIMARY_RESEARCH');
  const [srcNotes, setSrcNotes] = useState('');
  const [savingSrc, setSavingSrc] = useState(false);

  // Claim form
  const [claimStmt, setClaimStmt] = useState('');
  const [claimStatus, setClaimStatus] = useState<ClaimVerificationStatus>('UNVERIFIED');
  const [claimSourceIds, setClaimSourceIds] = useState<string[]>([]);
  const [claimUncertainty, setClaimUncertainty] = useState('');
  const [claimContradictions, setClaimContradictions] = useState('');
  const [savingClaim, setSavingClaim] = useState(false);

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSrc(true);
    setError(null);
    try {
      await apiRequest(`/workspaces/${workspaceId}/projects/${projectId}/sources`, {
        method: 'POST',
        body: {
          title: srcTitle.trim(),
          url: srcUrl.trim(),
          publisher: srcPublisher.trim(),
          author: srcAuthor.trim(),
          publicationDate: srcDate.trim(),
          sourceType: srcType,
          extractedNotes: srcNotes.trim(),
        },
      });
      setSrcTitle('');
      setSrcUrl('');
      setSrcPublisher('');
      setSrcAuthor('');
      setSrcDate('');
      setSrcNotes('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save source.');
    } finally {
      setSavingSrc(false);
    }
  };

  const handleDeleteSource = async (sourceId: string) => {
    setError(null);
    try {
      await apiRequest(`/workspaces/${workspaceId}/projects/${projectId}/sources/${sourceId}`, {
        method: 'DELETE',
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete source.');
    }
  };

  const toggleClaimSource = (id: string) => {
    setClaimSourceIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleAddClaim = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingClaim(true);
    setError(null);
    try {
      await apiRequest(`/workspaces/${workspaceId}/projects/${projectId}/claims`, {
        method: 'POST',
        body: {
          statement: claimStmt.trim(),
          sourceIds: claimSourceIds,
          verificationStatus: claimStatus,
          uncertaintyNote: claimUncertainty.trim(),
          contradictions: claimContradictions.trim(),
        },
      });
      setClaimStmt('');
      setClaimSourceIds([]);
      setClaimStatus('UNVERIFIED');
      setClaimUncertainty('');
      setClaimContradictions('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save factual claim.');
    } finally {
      setSavingClaim(false);
    }
  };

  const handleUpdateClaimStatus = async (claim: ResearchClaim, nextStatus: ClaimVerificationStatus) => {
    setError(null);
    try {
      await apiRequest(`/workspaces/${workspaceId}/projects/${projectId}/claims/${claim.id}`, {
        method: 'PATCH',
        body: { verificationStatus: nextStatus },
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update verification status.');
    }
  };

  const handleDeleteClaim = async (claimId: string) => {
    setError(null);
    try {
      await apiRequest(`/workspaces/${workspaceId}/projects/${projectId}/claims/${claimId}`, {
        method: 'DELETE',
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete claim.');
    }
  };

  const sourceTitleMap = new Map(sources.map((s) => [s.id, s.title]));

  return (
    <div className="space-y-6">
      {error && (
        <div role="alert" className="p-3.5 rounded-lg bg-[#2A161A] border border-[#F87171]/40 text-sm text-[#FCA5A5]">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Manual Research Sources */}
        <section className="lg:col-span-6 bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-5">
          <div>
            <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
              Manual Research Sources ({sources.length})
            </h2>
            <p className="text-xs text-[#A0AAB7] mt-0.5">
              Log primary research, official documentation, and extracted evidence. Citations are never invented.
            </p>
          </div>

          <form onSubmit={handleAddSource} className="space-y-3 pb-5 border-b border-[#2A3340]">
            <div>
              <label htmlFor="src-title" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Source Title
              </label>
              <input
                id="src-title"
                type="text"
                required
                value={srcTitle}
                onChange={(e) => setSrcTitle(e.target.value)}
                placeholder="e.g., NASA Technical Paper on Pressurized Cabins"
                className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="src-url" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Source URL (http/https)
                </label>
                <input
                  id="src-url"
                  type="url"
                  value={srcUrl}
                  onChange={(e) => setSrcUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </div>
              <div>
                <label htmlFor="src-type" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Source Classification
                </label>
                <select
                  id="src-type"
                  value={srcType}
                  onChange={(e) => setSrcType(e.target.value as SourceType)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                >
                  {Object.entries(SOURCE_TYPE_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="src-pub" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Publisher / Institution
                </label>
                <input
                  id="src-pub"
                  type="text"
                  value={srcPublisher}
                  onChange={(e) => setSrcPublisher(e.target.value)}
                  placeholder="TeleGeography, IEEE, FAA..."
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </div>
              <div>
                <label htmlFor="src-date" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Publication Date (if known)
                </label>
                <input
                  id="src-date"
                  type="text"
                  value={srcDate}
                  onChange={(e) => setSrcDate(e.target.value)}
                  placeholder="YYYY-MM-DD"
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm font-mono text-[#F3F5F7]"
                />
              </div>
            </div>

            <div>
              <label htmlFor="src-notes" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Extracted Evidence & Notes
              </label>
              <textarea
                id="src-notes"
                rows={2}
                value={srcNotes}
                onChange={(e) => setSrcNotes(e.target.value)}
                placeholder="Key verified numbers, mechanisms, or quotes from this source..."
                className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              />
            </div>

            <button
              type="submit"
              disabled={savingSrc}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF] disabled:opacity-60"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{savingSrc ? 'Saving source...' : 'Add Research Source'}</span>
            </button>
          </form>

          {sources.length === 0 ? (
            <p className="text-xs text-[#707C8C]">
              No sources logged yet. Add at least one reference before marking factual claims Verified.
            </p>
          ) : (
            <ul className="divide-y divide-[#2A3340]">
              {sources.map((src) => (
                <li key={src.id} className="py-3.5 first:pt-0 space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[#F3F5F7]">{src.title}</p>
                      <p className="text-xs text-[#707C8C]">
                        {SOURCE_TYPE_LABELS[src.sourceType]}
                        {src.publisher ? ` · ${src.publisher}` : ''}
                        {src.publicationDate ? ` · ${src.publicationDate}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteSource(src.id)}
                      aria-label={`Delete source ${src.title}`}
                      className="p-1.5 rounded text-[#707C8C] hover:text-[#F87171]"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  {src.extractedNotes && (
                    <p className="text-xs text-[#A0AAB7] leading-relaxed">{src.extractedNotes}</p>
                  )}
                  {src.url && (
                    <a
                      href={src.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-[#8B7CFF] hover:underline break-all"
                    >
                      <span>{src.url}</span>
                      <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Right: Atomic Factual Claims & Verification */}
        <section className="lg:col-span-6 bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-5">
          <div>
            <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
              Atomic Factual Claims ({claims.length})
            </h2>
            <p className="text-xs text-[#A0AAB7] mt-0.5">
              Every claim marked Verified must link to at least one project source. Link claims to beats in Script Studio.
            </p>
          </div>

          <form onSubmit={handleAddClaim} className="space-y-3 pb-5 border-b border-[#2A3340]">
            <div>
              <label htmlFor="claim-stmt" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Factual Claim Statement
              </label>
              <textarea
                id="claim-stmt"
                rows={2}
                required
                value={claimStmt}
                onChange={(e) => setClaimStmt(e.target.value)}
                placeholder="State one specific, verifiable factual claim..."
                className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="claim-status" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Verification Status
                </label>
                <select
                  id="claim-status"
                  value={claimStatus}
                  onChange={(e) => setClaimStatus(e.target.value as ClaimVerificationStatus)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                >
                  <option value="UNVERIFIED">Unverified</option>
                  <option value="PRELIMINARY">Preliminary</option>
                  <option value="DISPUTED">Disputed</option>
                  <option value="VERIFIED">Verified (requires linked source)</option>
                </select>
              </div>
              <div>
                <label htmlFor="claim-unc" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Uncertainty / Scope Note
                </label>
                <input
                  id="claim-unc"
                  type="text"
                  value={claimUncertainty}
                  onChange={(e) => setClaimUncertainty(e.target.value)}
                  placeholder="Optional caveats or ranges..."
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </div>
            </div>

            {sources.length > 0 && (
              <div>
                <p className="text-xs font-medium text-[#A0AAB7] mb-1.5">Link Supporting Sources</p>
                <div className="space-y-1.5 max-h-32 overflow-y-auto p-2.5 rounded-lg bg-[#0D1015] border border-[#2A3340]">
                  {sources.map((src) => (
                    <label key={src.id} className="flex items-start gap-2 text-xs text-[#F3F5F7] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={claimSourceIds.includes(src.id)}
                        onChange={() => toggleClaimSource(src.id)}
                        className="mt-0.5 accent-[#8B7CFF]"
                      />
                      <span>{src.title}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={savingClaim}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF] disabled:opacity-60"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{savingClaim ? 'Saving claim...' : 'Add Factual Claim'}</span>
            </button>
          </form>

          {claims.length === 0 ? (
            <p className="text-xs text-[#707C8C]">
              No claims recorded yet. Document key facts before drafting your script.
            </p>
          ) : (
            <ul className="divide-y divide-[#2A3340]">
              {claims.map((claim) => (
                <li key={claim.id} className="py-3.5 first:pt-0 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm text-[#F3F5F7] leading-relaxed">{claim.statement}</p>
                    <button
                      type="button"
                      onClick={() => handleDeleteClaim(claim.id)}
                      aria-label="Delete claim"
                      className="p-1.5 rounded text-[#707C8C] hover:text-[#F87171] shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5">
                      {claim.verificationStatus === 'VERIFIED' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-[#4ADE80]" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B]" />
                      )}
                      <span className={`font-medium ${CLAIM_STATUS_STYLE[claim.verificationStatus]}`}>
                        {claim.verificationStatus}
                      </span>
                      <span className="text-[#707C8C]">
                        · {claim.sourceIds.length} linked source{claim.sourceIds.length === 1 ? '' : 's'}
                      </span>
                    </div>

                    <select
                      aria-label="Change claim verification status"
                      value={claim.verificationStatus}
                      onChange={(e) =>
                        handleUpdateClaimStatus(claim, e.target.value as ClaimVerificationStatus)
                      }
                      className="px-2 py-1 rounded bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7]"
                    >
                      <option value="UNVERIFIED">Unverified</option>
                      <option value="PRELIMINARY">Preliminary</option>
                      <option value="DISPUTED">Disputed</option>
                      <option value="VERIFIED">Verified</option>
                    </select>
                  </div>

                  {claim.sourceIds.length > 0 && (
                    <p className="text-xs text-[#707C8C]">
                      Sources: {claim.sourceIds.map((id) => sourceTitleMap.get(id) || id).join(' · ')}
                    </p>
                  )}
                  {claim.uncertaintyNote && (
                    <p className="text-xs text-[#A0AAB7]">Note: {claim.uncertaintyNote}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
