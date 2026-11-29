import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Clapperboard,
  Lightbulb,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import type { ContentProject, Idea, IdeaPriority, IdeaStatus } from '../../shared/domain';
import { AppShell } from '../components/AppShell';
import { DualModeSwitch } from '../components/ModeToggle';
import { useAuth } from '../context/AuthContext';
import { apiRequest, ApiError } from '../lib/api';

type ProjectListItem = ContentProject & {
  sourcesCount: number;
  claimsCount: number;
  scriptVersionsCount: number;
  scenesCount: number;
  assetsCount: number;
  publishJobsCount: number;
};

export function ContentStudioPage({ defaultCreateOpen = false }: { defaultCreateOpen?: boolean }) {
  const { activeWorkspace } = useAuth();
  const navigate = useNavigate();

  const [tab, setTab] = useState<'projects' | 'ideas'>(defaultCreateOpen ? 'projects' : 'projects');
  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const [ideas, setIdeas] = useState<Idea[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [ideaStatusFilter, setIdeaStatusFilter] = useState<'ALL' | IdeaStatus>('ALL');

  // New Project Drawer/Form
  const [showNewProject, setShowNewProject] = useState(defaultCreateOpen);
  const [projTitle, setProjTitle] = useState('');
  const [projSummary, setProjSummary] = useState('');
  const [projCategory, setProjCategory] = useState('Science & Systems');
  const [projDuration, setProjDuration] = useState(55);
  const [creatingProj, setCreatingProj] = useState(false);

  // New Idea Form
  const [showNewIdea, setShowNewIdea] = useState(false);
  const [ideaTitle, setIdeaTitle] = useState('');
  const [ideaPremise, setIdeaPremise] = useState('');
  const [ideaCategory, setIdeaCategory] = useState('Infrastructure');
  const [ideaTags, setIdeaTags] = useState('');
  const [ideaPriority, setIdeaPriority] = useState<IdeaPriority>('MEDIUM');
  const [ideaDuration, setIdeaDuration] = useState(55);
  const [creatingIdea, setCreatingIdea] = useState(false);
  const [duplicateNotice, setDuplicateNotice] = useState<string | null>(null);

  // Reject Idea Modal state
  const [rejectingIdea, setRejectingIdea] = useState<Idea | null>(null);
  const [rejectNote, setRejectNote] = useState('');

  const loadData = async () => {
    if (!activeWorkspace) return;
    setLoading(true);
    setError(null);
    try {
      const [projRes, ideaRes] = await Promise.all([
        apiRequest<{ projects: ProjectListItem[] }>(`/workspaces/${activeWorkspace.id}/projects`),
        apiRequest<{ ideas: Idea[] }>(`/workspaces/${activeWorkspace.id}/ideas`),
      ]);
      setProjects(projRes.projects);
      setIdeas(ideaRes.ideas);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load Content Studio.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [activeWorkspace?.id]);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace) return;
    setCreatingProj(true);
    setError(null);
    try {
      const res = await apiRequest<{ project: ContentProject }>(
        `/workspaces/${activeWorkspace.id}/projects`,
        {
          method: 'POST',
          body: {
            title: projTitle.trim(),
            summary: projSummary.trim(),
            category: projCategory.trim(),
            targetDurationSec: Number(projDuration) || 55,
          },
        }
      );
      setProjTitle('');
      setProjSummary('');
      setShowNewProject(false);
      navigate(`/content/${res.project.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create project.');
    } finally {
      setCreatingProj(false);
    }
  };

  const handleCreateIdea = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace) return;
    setCreatingIdea(true);
    setError(null);
    setDuplicateNotice(null);
    try {
      const tags = ideaTags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await apiRequest<{
        idea: Idea;
        nearDuplicates: Array<{ id: string; title: string; similarity: number }>;
      }>(`/workspaces/${activeWorkspace.id}/ideas`, {
        method: 'POST',
        body: {
          title: ideaTitle.trim(),
          premise: ideaPremise.trim(),
          category: ideaCategory.trim(),
          tags,
          priority: ideaPriority,
          estimatedDurationSec: Number(ideaDuration) || 55,
        },
      });
      setIdeas((prev) => [res.idea, ...prev]);
      setIdeaTitle('');
      setIdeaPremise('');
      setIdeaTags('');
      setShowNewIdea(false);
      if (res.nearDuplicates.length > 0) {
        setDuplicateNotice(
          `Saved without merging. Near-duplicate detected with "${res.nearDuplicates[0].title}".`
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save idea.');
    } finally {
      setCreatingIdea(false);
    }
  };

  const handleConvertIdea = async (idea: Idea) => {
    if (!activeWorkspace) return;
    try {
      const res = await apiRequest<{ project: ContentProject }>(
        `/workspaces/${activeWorkspace.id}/ideas/${idea.id}/convert`,
        { method: 'POST' }
      );
      navigate(`/content/${res.project.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to convert idea to project.');
    }
  };

  const handleRejectIdea = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace || !rejectingIdea) return;
    try {
      const res = await apiRequest<{ idea: Idea }>(
        `/workspaces/${activeWorkspace.id}/ideas/${rejectingIdea.id}`,
        {
          method: 'PATCH',
          body: { status: 'REJECTED', rejectionNotes: rejectNote.trim() },
        }
      );
      setIdeas((prev) => prev.map((item) => (item.id === res.idea.id ? res.idea : item)));
      setRejectingIdea(null);
      setRejectNote('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to reject idea.');
    }
  };

  const handleDeleteIdea = async (ideaId: string) => {
    if (!activeWorkspace) return;
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/ideas/${ideaId}`, { method: 'DELETE' });
      setIdeas((prev) => prev.filter((i) => i.id !== ideaId));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete idea.');
    }
  };

  const query = searchQuery.trim().toLowerCase();
  const filteredProjects = projects.filter(
    (p) =>
      !query ||
      p.title.toLowerCase().includes(query) ||
      p.category.toLowerCase().includes(query) ||
      p.summary.toLowerCase().includes(query)
  );
  const filteredIdeas = ideas
    .filter((i) => (ideaStatusFilter === 'ALL' ? true : i.status === ideaStatusFilter))
    .filter(
      (i) =>
        !query ||
        i.title.toLowerCase().includes(query) ||
        i.premise.toLowerCase().includes(query) ||
        i.category.toLowerCase().includes(query) ||
        i.tags.some((t) => t.toLowerCase().includes(query))
    );

  return (
    <AppShell
      breadcrumbs={[{ label: 'Content Studio' }]}
      primaryAction={
        <button
          type="button"
          onClick={() => {
            if (tab === 'ideas') {
              setShowNewIdea(true);
            } else {
              setShowNewProject(true);
            }
          }}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF] transition-colors whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{tab === 'ideas' ? 'Add Idea' : 'New Project'}</span>
        </button>
      }
    >
      <div className="space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl lg:text-[28px] font-semibold text-[#F3F5F7]">
              Content Studio
            </h1>
            <p className="mt-1 text-sm text-[#A0AAB7]">
              Manage your Idea Inbox and develop Knowledge Storytelling projects manually from research to platform variants.
            </p>
          </div>

          <DualModeSwitch
            label="Content Assistance Mode"
            manualLabel="Manual"
            futureLabel="AI API / Gateway"
            futureDisabledReason="AI API/Gateway mode is not configured in this manual-first build."
            activeValue="MANUAL"
            futureAvailable={false}
          />
        </div>

        {/* Navigation Tabs & Search */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#2A3340] pb-4">
          <div role="tablist" aria-label="Content Studio views" className="inline-flex items-center p-1 rounded-lg bg-[#151A22] border border-[#2A3340] gap-1 self-start">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'projects'}
              onClick={() => setTab('projects')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                tab === 'projects' ? 'bg-[#1B222D] text-[#F3F5F7]' : 'text-[#A0AAB7] hover:text-[#F3F5F7]'
              }`}
            >
              Content Projects ({projects.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'ideas'}
              onClick={() => setTab('ideas')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                tab === 'ideas' ? 'bg-[#1B222D] text-[#F3F5F7]' : 'text-[#A0AAB7] hover:text-[#F3F5F7]'
              }`}
            >
              Idea Inbox ({ideas.length})
            </button>
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-[#707C8C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={tab === 'projects' ? 'Search projects...' : 'Search ideas, tags...'}
              aria-label="Search Content Studio"
              className="w-full pl-9 pr-3 py-2 rounded-lg bg-[#151A22] border border-[#2A3340] text-sm text-[#F3F5F7] placeholder:text-[#707C8C]"
            />
          </div>
        </div>

        {error && (
          <div role="alert" className="p-3.5 rounded-lg bg-[#2A161A] border border-[#F87171]/40 text-sm text-[#FCA5A5]">
            {error}
          </div>
        )}

        {duplicateNotice && (
          <div role="status" className="p-3.5 rounded-lg bg-[#261E11] border border-[#F59E0B]/40 text-sm text-[#FDE68A] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{duplicateNotice}</span>
          </div>
        )}

        {/* Inline New Project Form */}
        {showNewProject && (
          <form
            onSubmit={handleCreateProject}
            className="bg-[#151A22] border border-[#8B7CFF]/40 rounded-xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                New Content Project (Manual Mode)
              </h2>
              <button
                type="button"
                onClick={() => setShowNewProject(false)}
                className="text-xs text-[#A0AAB7] hover:text-[#F3F5F7]"
              >
                Cancel
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-2">
                <label htmlFor="new-proj-title" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Project Title
                </label>
                <input
                  id="new-proj-title"
                  type="text"
                  required
                  value={projTitle}
                  onChange={(e) => setProjTitle(e.target.value)}
                  placeholder="Why airplane windows are rounded instead of square"
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </div>
              <div>
                <label htmlFor="new-proj-cat" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Category
                </label>
                <input
                  id="new-proj-cat"
                  type="text"
                  value={projCategory}
                  onChange={(e) => setProjCategory(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </div>
              <div className="md:col-span-2">
                <label htmlFor="new-proj-summary" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Editorial Premise / Summary
                </label>
                <input
                  id="new-proj-summary"
                  type="text"
                  value={projSummary}
                  onChange={(e) => setProjSummary(e.target.value)}
                  placeholder="Core question and mechanism to explain..."
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </div>
              <div>
                <label htmlFor="new-proj-dur" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Target Duration (sec)
                </label>
                <input
                  id="new-proj-dur"
                  type="number"
                  min={10}
                  max={600}
                  value={projDuration}
                  onChange={(e) => setProjDuration(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm font-mono tabular-nums text-[#F3F5F7]"
                />
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={creatingProj}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF] disabled:opacity-60"
              >
                {creatingProj ? 'Creating...' : 'Create Project & Open Editor'}
              </button>
            </div>
          </form>
        )}

        {/* Inline New Idea Form */}
        {showNewIdea && (
          <form
            onSubmit={handleCreateIdea}
            className="bg-[#151A22] border border-[#8B7CFF]/40 rounded-xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                Log New Idea in Inbox
              </h2>
              <button
                type="button"
                onClick={() => setShowNewIdea(false)}
                className="text-xs text-[#A0AAB7] hover:text-[#F3F5F7]"
              >
                Cancel
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-2">
                <label htmlFor="idea-title" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Idea Title / Hook Question
                </label>
                <input
                  id="idea-title"
                  type="text"
                  required
                  value={ideaTitle}
                  onChange={(e) => setIdeaTitle(e.target.value)}
                  placeholder="Why suspension bridges sway on purpose"
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </div>
              <div>
                <label htmlFor="idea-priority" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Priority
                </label>
                <select
                  id="idea-priority"
                  value={ideaPriority}
                  onChange={(e) => setIdeaPriority(e.target.value as IdeaPriority)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                >
                  <option value="HIGH">High</option>
                  <option value="MEDIUM">Medium</option>
                  <option value="LOW">Low</option>
                </select>
              </div>
              <div className="md:col-span-3">
                <label htmlFor="idea-premise" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Premise & Angle
                </label>
                <textarea
                  id="idea-premise"
                  rows={2}
                  value={ideaPremise}
                  onChange={(e) => setIdeaPremise(e.target.value)}
                  placeholder="What makes this mechanism surprising or worth explaining visually?"
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </div>
              <div>
                <label htmlFor="idea-category" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Category
                </label>
                <input
                  id="idea-category"
                  type="text"
                  value={ideaCategory}
                  onChange={(e) => setIdeaCategory(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </div>
              <div>
                <label htmlFor="idea-tags" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Topic Tags (comma-separated)
                </label>
                <input
                  id="idea-tags"
                  type="text"
                  value={ideaTags}
                  onChange={(e) => setIdeaTags(e.target.value)}
                  placeholder="engineering, physics, bridges"
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </div>
              <div>
                <label htmlFor="idea-dur" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Est. Duration (sec)
                </label>
                <input
                  id="idea-dur"
                  type="number"
                  min={10}
                  max={600}
                  value={ideaDuration}
                  onChange={(e) => setIdeaDuration(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm font-mono tabular-nums text-[#F3F5F7]"
                />
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={creatingIdea}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF] disabled:opacity-60"
              >
                {creatingIdea ? 'Saving...' : 'Save Idea to Inbox'}
              </button>
            </div>
          </form>
        )}

        {/* Content Body */}
        {loading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-20 rounded-xl bg-[#151A22] border border-[#2A3340] animate-pulse" />
            ))}
          </div>
        ) : tab === 'projects' ? (
          filteredProjects.length === 0 ? (
            <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-10 text-center space-y-3">
              <Clapperboard className="w-8 h-8 text-[#707C8C] mx-auto" />
              <p className="text-base font-medium text-[#F3F5F7]">No content projects found</p>
              <p className="text-sm text-[#A0AAB7] max-w-md mx-auto">
                Create a project manually or convert a shortlisted topic from your Idea Inbox.
              </p>
              <button
                type="button"
                onClick={() => setShowNewProject(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015]"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Create Project</span>
              </button>
            </div>
          ) : (
            <div className="bg-[#151A22] border border-[#2A3340] rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#2A3340] text-xs text-[#707C8C]">
                      <th className="py-3 px-5 font-medium">Project</th>
                      <th className="py-3 px-4 font-medium">Lifecycle</th>
                      <th className="py-3 px-4 font-medium">Research / Script / Scenes</th>
                      <th className="py-3 px-4 font-medium">Assets</th>
                      <th className="py-3 px-5 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#2A3340] text-sm">
                    {filteredProjects.map((proj) => (
                      <tr key={proj.id} className="hover:bg-[#1B222D]/60 transition-colors">
                        <td className="py-4 px-5 max-w-md">
                          <Link
                            to={`/content/${proj.id}`}
                            className="font-medium text-[#F3F5F7] hover:text-[#8B7CFF] block truncate"
                          >
                            {proj.title}
                          </Link>
                          <p className="mt-0.5 text-xs text-[#A0AAB7] truncate">
                            {proj.category} · Target <span className="font-mono tabular-nums">{proj.targetDurationSec}s</span> · Manual
                          </p>
                        </td>
                        <td className="py-4 px-4 whitespace-nowrap text-xs text-[#F3F5F7]">
                          {proj.status.replace(/_/g, ' ')}
                        </td>
                        <td className="py-4 px-4 whitespace-nowrap text-xs font-mono tabular-nums text-[#A0AAB7]">
                          {proj.sourcesCount} src · {proj.claimsCount} clm · v{proj.scriptVersionsCount} · {proj.scenesCount} sc
                        </td>
                        <td className="py-4 px-4 whitespace-nowrap text-xs font-mono tabular-nums text-[#A0AAB7]">
                          {proj.assetsCount} files
                        </td>
                        <td className="py-4 px-5 text-right whitespace-nowrap">
                          <Link
                            to={`/content/${proj.id}`}
                            className="inline-flex items-center gap-1 text-xs font-medium text-[#8B7CFF] hover:text-[#A598FF]"
                          >
                            <span>Open</span>
                            <ArrowUpRight className="w-3.5 h-3.5" />
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )
        ) : (
          /* IDEA INBOX VIEW */
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex items-center p-1 rounded-lg bg-[#151A22] border border-[#2A3340] gap-1">
                {(['ALL', 'INBOX', 'SHORTLISTED', 'CONVERTED', 'REJECTED'] as const).map((status) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() => setIdeaStatusFilter(status)}
                    className={`px-3 py-1 rounded-md text-xs font-medium whitespace-nowrap ${
                      ideaStatusFilter === status
                        ? 'bg-[#1B222D] text-[#F3F5F7]'
                        : 'text-[#A0AAB7] hover:text-[#F3F5F7]'
                    }`}
                  >
                    {status === 'ALL' ? 'All' : status}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setShowNewIdea(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1B222D] border border-[#2A3340] text-[#F3F5F7] hover:border-[#8B7CFF]"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Log Manual Idea</span>
              </button>
            </div>

            {filteredIdeas.length === 0 ? (
              <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-10 text-center space-y-3">
                <Lightbulb className="w-8 h-8 text-[#707C8C] mx-auto" />
                <p className="text-base font-medium text-[#F3F5F7]">Idea Inbox is empty</p>
                <p className="text-sm text-[#A0AAB7]">
                  Capture topic hooks, premises, and audience angles manually—then convert winners into Content Projects.
                </p>
              </div>
            ) : (
              <div className="bg-[#151A22] border border-[#2A3340] rounded-xl divide-y divide-[#2A3340]">
                {filteredIdeas.map((idea) => (
                  <div key={idea.id} className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="min-w-0 space-y-1">
                      <p className="text-sm font-medium text-[#F3F5F7]">{idea.title}</p>
                      {idea.premise && <p className="text-xs text-[#A0AAB7] max-w-2xl">{idea.premise}</p>}
                      <p className="text-xs text-[#707C8C]">
                        {idea.category} · Priority: {idea.priority} · Status: {idea.status} · Est.{' '}
                        <span className="font-mono tabular-nums">{idea.estimatedDurationSec}s</span>
                        {idea.tags.length > 0 ? ` · ${idea.tags.join(', ')}` : ''}
                      </p>
                      {idea.status === 'REJECTED' && idea.rejectionNotes && (
                        <p className="text-xs text-[#FCA5A5]">Rejection note: {idea.rejectionNotes}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {idea.convertedProjectId ? (
                        <Link
                          to={`/content/${idea.convertedProjectId}`}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1B222D] border border-[#2A3340] text-[#C8F36A]"
                        >
                          <span>Open Project</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </Link>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => handleConvertIdea(idea)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF]"
                          >
                            <span>Convert to Project</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                          {idea.status !== 'REJECTED' && (
                            <button
                              type="button"
                              onClick={() => {
                                setRejectingIdea(idea);
                                setRejectNote(idea.rejectionNotes || '');
                              }}
                              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1B222D] border border-[#2A3340] text-[#A0AAB7] hover:text-[#F3F5F7]"
                            >
                              Reject
                            </button>
                          )}
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDeleteIdea(idea.id)}
                        aria-label={`Delete idea ${idea.title}`}
                        className="p-2 rounded-lg text-[#707C8C] hover:text-[#F87171] hover:bg-[#1B222D]"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Reject Idea Dialog */}
            {rejectingIdea && (
              <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
                <form
                  onSubmit={handleRejectIdea}
                  className="w-full max-w-md bg-[#151A22] border border-[#2A3340] rounded-xl p-6 space-y-4"
                >
                  <h3 className="font-display text-base font-semibold text-[#F3F5F7]">
                    Reject Idea & Preserve Note
                  </h3>
                  <p className="text-xs text-[#A0AAB7]">{rejectingIdea.title}</p>
                  <div>
                    <label htmlFor="reject-note" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                      Reason for rejection (saved for future reference)
                    </label>
                    <textarea
                      id="reject-note"
                      rows={3}
                      required
                      value={rejectNote}
                      onChange={(e) => setRejectNote(e.target.value)}
                      placeholder="e.g., Insufficient primary sources available right now."
                      className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setRejectingIdea(null)}
                      className="px-3.5 py-2 rounded-lg text-xs text-[#A0AAB7] hover:text-[#F3F5F7]"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#F87171] text-[#0D1015]"
                    >
                      Mark Rejected
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>
        )}
      </div>
    </AppShell>
  );
}
