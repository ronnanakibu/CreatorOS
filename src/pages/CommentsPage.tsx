import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Lock, MessageSquare, Send } from 'lucide-react';
import type {
  CommentRecord,
  PlatformIntegrationSnapshot,
  PlatformKey,
} from '../../shared/domain';
import { AppShell } from '../components/AppShell';
import { useAuth } from '../context/AuthContext';
import { apiRequest, ApiError } from '../lib/api';

interface CommentsResponse {
  isDemo: boolean;
  comments: CommentRecord[];
  platforms: PlatformIntegrationSnapshot[];
}

export function CommentsPage() {
  const { activeWorkspace } = useAuth();
  const [data, setData] = useState<CommentsResponse | null>(null);
  const [platformFilter, setPlatformFilter] = useState<'all' | PlatformKey>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'UNANSWERED' | 'REPLIED'>('all');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadComments = useCallback(async () => {
    if (!activeWorkspace) return;
    setError(null);
    try {
      const res = await apiRequest<CommentsResponse>(
        `/workspaces/${activeWorkspace.id}/comments?platform=${platformFilter}&status=${statusFilter}`
      );
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load comments.');
    }
  }, [activeWorkspace?.id, platformFilter, statusFilter]);

  useEffect(() => {
    void loadComments();
  }, [loadComments]);

  async function handleReply(comment: CommentRecord) {
    if (!activeWorkspace) return;
    const replyText = (replyDrafts[comment.id] || '').trim();
    if (!replyText) return;
    setSubmittingId(comment.id);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ comment: CommentRecord; note?: string }>(
        `/workspaces/${activeWorkspace.id}/comments/${comment.id}/reply`,
        {
          method: 'POST',
          body: {
            replyText,
            userConfirmedReply: true,
          },
        }
      );
      setNotice(res.note || `Confirmed reply saved for ${comment.platform} comment.`);
      setReplyDrafts((prev) => ({ ...prev, [comment.id]: '' }));
      await loadComments();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to submit comment reply.');
    } finally {
      setSubmittingId(null);
    }
  }

  return (
    <AppShell breadcrumbs={[{ label: 'Comments Inbox' }]}>
      <div className="space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl lg:text-[28px] font-semibold text-[#F3F5F7]">
              Unified Comments Inbox
            </h1>
            <p className="mt-1 text-sm text-[#A0AAB7]">
              Capability-aware audience inbox. Unsupported platform comment APIs (such as TikTok public creator APIs) are disclosed explicitly without scraping.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter comments by platform"
              value={platformFilter}
              onChange={(e) => setPlatformFilter(e.target.value as 'all' | PlatformKey)}
              className="px-3 py-1.5 rounded-lg bg-[#151A22] border border-[#2A3340] text-xs text-[#F3F5F7]"
            >
              <option value="all">All Platforms</option>
              <option value="youtube">YouTube Shorts</option>
              <option value="instagram">Instagram Reels</option>
              <option value="tiktok">TikTok (Unsupported)</option>
            </select>
            <select
              aria-label="Filter comments by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | 'UNANSWERED' | 'REPLIED')}
              className="px-3 py-1.5 rounded-lg bg-[#151A22] border border-[#2A3340] text-xs text-[#F3F5F7]"
            >
              <option value="all">All Statuses</option>
              <option value="UNANSWERED">Unanswered</option>
              <option value="REPLIED">Replied</option>
            </select>
          </div>
        </div>

        {notice && (
          <div className="p-3.5 rounded-lg bg-[#14261D] border border-[#22C55E]/40 text-xs text-[#86EFAC] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{notice}</span>
          </div>
        )}
        {error && (
          <div role="alert" className="p-3.5 rounded-lg bg-[#2A161A] border border-[#F87171]/40 text-xs text-[#FCA5A5] flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Per-Platform Comment Capability Matrix */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {(data?.platforms || []).map((p) => {
            const readCap = p.capabilities.find((c) => c.key === 'commentsRead');
            const replyCap = p.capabilities.find((c) => c.key === 'commentsReply');
            const unsupported = readCap?.state === 'unsupported';
            return (
              <div key={p.platform} className="p-4 rounded-xl bg-[#151A22] border border-[#2A3340] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium text-[#F3F5F7]">{p.displayName}</p>
                  <span
                    className={`text-[11px] font-mono ${
                      unsupported
                        ? 'text-[#F87171]'
                        : readCap?.state === 'supported'
                          ? 'text-[#C8F36A]'
                          : 'text-[#F59E0B]'
                    }`}
                  >
                    {readCap?.state || 'not_configured'}
                  </span>
                </div>
                <p className="text-xs text-[#A0AAB7] leading-relaxed">
                  {readCap?.explanation || 'Official API connection required.'}
                </p>
                <p className="text-[11px] text-[#707C8C]">
                  Reply API: <span className="font-mono">{replyCap?.state || 'not_configured'}</span> · Fallback:{' '}
                  {readCap?.fallbackAction || 'Respond directly in native creator studio.'}
                </p>
              </div>
            );
          })}
        </section>

        {/* Comments Feed */}
        <section className="bg-[#151A22] border border-[#2A3340] rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[#2A3340] flex items-center justify-between">
            <div>
              <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                {data?.isDemo ? 'Isolated DEMO Comments Feed' : 'Synced Platform Comments'} ({data?.comments.length || 0})
              </h2>
              <p className="text-xs text-[#707C8C]">
                All replies require explicit user confirmation before submission.
              </p>
            </div>
            <Link
              to="/connections"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#8B7CFF] hover:text-[#A598FF]"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>Manage Connections</span>
            </Link>
          </div>

          {!data || data.comments.length === 0 ? (
            <div className="p-8 space-y-3">
              <div className="flex items-start gap-3">
                <Lock className="w-5 h-5 text-[#8B7CFF] mt-0.5 shrink-0" />
                <div className="space-y-1">
                  <p className="text-sm font-medium text-[#F3F5F7]">No synced comments for this filter</p>
                  <p className="text-xs text-[#A0AAB7] max-w-xl leading-relaxed">
                    Connect official YouTube or Instagram Professional accounts with comment moderation scopes in Connected Accounts to ingest live audience comments. You can also draft pinned comments manually per destination in Content Studio.
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <ul className="divide-y divide-[#2A3340]">
              {data.comments.map((comment) => (
                <li key={comment.id} className="p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[#F3F5F7]">{comment.authorDisplay}</span>
                      <span className="font-mono text-[#8B7CFF] uppercase">{comment.platform}</span>
                      <span className="text-[#707C8C]">· Post {comment.externalPostId}</span>
                    </div>
                    <div className="flex items-center gap-2 font-mono text-[11px]">
                      <span className="text-[#A0AAB7]">{comment.provenance}</span>
                      <span className={comment.status === 'REPLIED' ? 'text-[#C8F36A]' : 'text-[#F59E0B]'}>
                        {comment.status}
                      </span>
                    </div>
                  </div>

                  <p className="text-sm text-[#F3F5F7] leading-relaxed">{comment.content}</p>

                  {comment.replyDraft && (
                    <div className="p-3 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs space-y-1">
                      <p className="text-[#C8F36A] font-medium">Confirmed Reply:</p>
                      <p className="text-[#A0AAB7]">{comment.replyDraft}</p>
                    </div>
                  )}

                  {comment.platform === 'tiktok' ? (
                    <p className="text-xs text-[#F87171]">
                      TikTok comment reply is unsupported by public creator APIs — respond natively in TikTok Studio.
                    </p>
                  ) : (
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        value={replyDrafts[comment.id] || ''}
                        onChange={(e) =>
                          setReplyDrafts((prev) => ({ ...prev, [comment.id]: e.target.value }))
                        }
                        placeholder="Write a reply (requires explicit confirmation)..."
                        className="flex-1 px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7]"
                      />
                      <button
                        type="button"
                        disabled={submittingId === comment.id || !(replyDrafts[comment.id] || '').trim()}
                        onClick={() => handleReply(comment)}
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] disabled:opacity-40 whitespace-nowrap"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>{submittingId === comment.id ? 'Sending…' : 'Confirm & Reply'}</span>
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </AppShell>
  );
}
