import React, { useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Bell,
  Calendar,
  Clapperboard,
  FolderOpen,
  Globe,
  LayoutGrid,
  Lightbulb,
  Link2,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  Palette,
  Plus,
  Search,
  Send,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import type { NotificationItem } from '../../shared/domain';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { t } from '../lib/i18n';

interface BreadcrumbItem {
  label: string;
  to?: string;
}

interface AppShellProps {
  breadcrumbs: BreadcrumbItem[];
  primaryAction?: React.ReactNode;
  children: React.ReactNode;
}

interface SearchHit {
  type: 'project' | 'idea' | 'asset' | 'source' | 'publishJob';
  id: string;
  title: string;
  subtitle: string;
  url: string;
}

const PRIMARY_NAV = [
  { to: '/overview', key: 'nav.overview', icon: LayoutGrid },
  { to: '/content', key: 'nav.content', icon: Clapperboard },
  { to: '/assets', key: 'nav.assets', icon: FolderOpen },
  { to: '/publishing', key: 'nav.publishing', icon: Send },
  { to: '/calendar', key: 'nav.calendar', icon: Calendar },
  { to: '/analytics', key: 'nav.analytics', icon: BarChart3 },
  { to: '/comments', key: 'nav.comments', icon: MessageSquare },
  { to: '/intelligence', key: 'nav.intelligence', icon: Lightbulb },
  { to: '/channel-identity', key: 'nav.channelIdentity', icon: Palette },
  { to: '/connections', key: 'nav.connections', icon: Link2 },
  { to: '/settings', key: 'nav.settings', icon: Settings },
];

const MOBILE_BOTTOM_NAV = [
  { to: '/overview', label: 'Overview', icon: LayoutGrid },
  { to: '/content', label: 'Studio', icon: Clapperboard },
  { to: '/assets', label: 'Assets', icon: FolderOpen },
  { to: '/publishing', label: 'Publish', icon: Send },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export function AppShell({ breadcrumbs, primaryAction, children }: AppShellProps) {
  const {
    user,
    workspaces,
    activeWorkspace,
    isDemoSession,
    locale,
    theme,
    logout,
    selectWorkspace,
    updatePreferences,
  } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);

  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  const location = useLocation();
  const navigate = useNavigate();

  const handleSignOut = async () => {
    await logout();
    navigate('/login');
  };

  // Global Cmd/Ctrl+K shortcut for workspace search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      } else if (e.key === 'Escape') {
        setSearchOpen(false);
        setNotifOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Load workspace notifications
  useEffect(() => {
    if (!activeWorkspace) return;
    let mounted = true;
    apiRequest<{ notifications: NotificationItem[]; unreadCount: number }>(
      `/workspaces/${activeWorkspace.id}/notifications`
    )
      .then((res) => {
        if (!mounted) return;
        setNotifications(res.notifications);
        setUnreadCount(res.unreadCount);
      })
      .catch(() => {
        // ignore transient polling error
      });
    return () => {
      mounted = false;
    };
  }, [activeWorkspace, location.pathname]);

  // Debounced live search query
  useEffect(() => {
    if (!searchOpen || !activeWorkspace) return;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResults([]);
      return;
    }
    const timer = setTimeout(() => {
      setSearching(true);
      apiRequest<{ results: SearchHit[] }>(
        `/workspaces/${activeWorkspace.id}/search?q=${encodeURIComponent(trimmed)}`
      )
        .then((res) => setSearchResults(res.results))
        .catch(() => setSearchResults([]))
        .finally(() => setSearching(false));
    }, 180);
    return () => clearTimeout(timer);
  }, [searchQuery, searchOpen, activeWorkspace]);

  const markAllRead = async () => {
    if (!activeWorkspace) return;
    await apiRequest(`/workspaces/${activeWorkspace.id}/notifications/read-all`, { method: 'POST' }).catch(
      () => undefined
    );
    setNotifications((prev) => prev.map((n) => ({ ...n, readAt: n.readAt || new Date().toISOString() })));
    setUnreadCount(0);
  };

  const toggleLocale = () => {
    void updatePreferences({ locale: locale === 'en' ? 'id' : 'en' });
  };

  const toggleTheme = () => {
    void updatePreferences({ theme: theme === 'dark' ? 'light' : 'dark' });
  };

  return (
    <div className="min-h-screen bg-[#0D1015] text-[#F3F5F7] flex">
      {/* Desktop Persistent Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-[232px] lg:fixed lg:inset-y-0 bg-[#11151C] border-r border-[#2A3340] z-30">
        <div className="h-16 px-5 flex items-center justify-between border-b border-[#2A3340]">
          <Link to="/overview" className="font-display font-semibold tracking-tight text-base text-[#F3F5F7]">
            Creator OS
          </Link>
          <span className="text-[10px] font-mono text-[#707C8C]">v2.2</span>
        </div>

        {/* Workspace Context / Switcher */}
        <div className="px-4 py-3 border-b border-[#2A3340]">
          <p className="text-[11px] uppercase tracking-wider text-[#707C8C] font-medium">
            {t(locale, 'workspace.label')}
          </p>
          {workspaces.length > 1 ? (
            <select
              aria-label="Select active workspace"
              value={activeWorkspace?.id || ''}
              onChange={(e) => selectWorkspace(e.target.value)}
              className="mt-1 w-full bg-[#151A22] border border-[#2A3340] rounded-md px-2 py-1 text-xs font-medium text-[#F3F5F7]"
            >
              {workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name}
                </option>
              ))}
            </select>
          ) : (
            <p className="mt-0.5 text-sm font-medium text-[#F3F5F7] truncate">
              {activeWorkspace?.name || 'Workspace'}
            </p>
          )}
          <p className="text-xs text-[#707C8C] mt-0.5">
            {isDemoSession ? t(locale, 'workspace.demoIsolated') : t(locale, 'workspace.liveManual')}
          </p>
        </div>

        <nav aria-label="Primary navigation" className="flex-1 overflow-y-auto px-3 py-3 space-y-0.5">
          {PRIMARY_NAV.map((item) => {
            const Icon = item.icon;
            const active =
              location.pathname === item.to ||
              (item.to !== '/overview' && location.pathname.startsWith(`${item.to}/`));
            return (
              <NavLink
                key={item.to}
                to={item.to}
                className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                  active
                    ? 'bg-[#1B222D] text-[#F3F5F7]'
                    : 'text-[#A0AAB7] hover:text-[#F3F5F7] hover:bg-[#151A22]'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#8B7CFF]' : 'text-[#707C8C]'}`} />
                <span className="truncate">{t(locale, item.key)}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="p-4 border-t border-[#2A3340] flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs font-medium text-[#F3F5F7] truncate">{user?.displayName}</p>
            <p className="text-[11px] text-[#707C8C] truncate">{user?.email}</p>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            aria-label={t(locale, 'action.signOut')}
            title={t(locale, 'action.signOut')}
            className="p-2 rounded-lg text-[#A0AAB7] hover:text-[#F3F5F7] hover:bg-[#1B222D] transition-colors shrink-0"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </aside>

      {/* Mobile Slide-Over Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/70"
            aria-hidden="true"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-72 max-w-[85vw] bg-[#11151C] border-r border-[#2A3340] flex flex-col z-10">
            <div className="h-14 px-4 flex items-center justify-between border-b border-[#2A3340]">
              <span className="font-display font-semibold text-base">Creator OS</span>
              <button
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 rounded-lg text-[#A0AAB7] hover:text-[#F3F5F7]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav aria-label="Mobile drawer navigation" className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
              {PRIMARY_NAV.map((item) => {
                const Icon = item.icon;
                const active =
                  location.pathname === item.to ||
                  (item.to !== '/overview' && location.pathname.startsWith(`${item.to}/`));
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    onClick={() => setMobileMenuOpen(false)}
                    className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium ${
                      active ? 'bg-[#1B222D] text-[#F3F5F7]' : 'text-[#A0AAB7] hover:text-[#F3F5F7]'
                    }`}
                  >
                    <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#8B7CFF]' : 'text-[#707C8C]'}`} />
                    <span>{t(locale, item.key)}</span>
                  </NavLink>
                );
              })}
            </nav>
            <div className="p-4 border-t border-[#2A3340] space-y-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={toggleLocale}
                  className="flex-1 px-3 py-2 rounded-lg text-xs font-medium bg-[#151A22] border border-[#2A3340] text-[#F3F5F7]"
                >
                  {locale === 'en' ? 'Language: EN' : 'Bahasa: ID'}
                </button>
                <button
                  type="button"
                  onClick={toggleTheme}
                  className="flex-1 px-3 py-2 rounded-lg text-xs font-medium bg-[#151A22] border border-[#2A3340] text-[#F3F5F7]"
                >
                  {theme === 'dark' ? 'Theme: Dark' : 'Theme: Light'}
                </button>
              </div>
              <button
                type="button"
                onClick={handleSignOut}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-sm font-medium bg-[#1B222D] text-[#F3F5F7] border border-[#2A3340]"
              >
                <LogOut className="w-4 h-4" />
                <span>{t(locale, 'action.signOut')}</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 lg:pl-[232px] flex flex-col min-w-0">
        {isDemoSession && (
          <div
            role="status"
            className="bg-[#1B222D] border-b border-[#F59E0B]/40 px-4 lg:px-8 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
          >
            <span className="text-[#FDE68A] font-medium">{t(locale, 'demo.banner')}</span>
            <button
              type="button"
              onClick={handleSignOut}
              className="text-[#F3F5F7] underline hover:text-[#C8F36A] whitespace-nowrap"
            >
              {t(locale, 'action.switchLive')}
            </button>
          </div>
        )}

        {/* Contextual Top Header */}
        <header className="h-14 lg:h-16 sticky top-0 z-30 bg-[#0D1015]/95 backdrop-blur-sm border-b border-[#2A3340] px-3 sm:px-4 lg:px-8 flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-1 rounded-lg text-[#A0AAB7] hover:text-[#F3F5F7] hover:bg-[#151A22] shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>

            <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm min-w-0 truncate">
              {breadcrumbs.map((crumb, idx) => (
                <React.Fragment key={`${crumb.label}-${idx}`}>
                  {idx > 0 && <span className="text-[#707C8C]" aria-hidden="true">/</span>}
                  {crumb.to ? (
                    <Link
                      to={crumb.to}
                      className="text-[#A0AAB7] hover:text-[#F3F5F7] transition-colors truncate"
                    >
                      {crumb.label}
                    </Link>
                  ) : (
                    <span className="text-[#F3F5F7] font-medium truncate">{crumb.label}</span>
                  )}
                </React.Fragment>
              ))}
            </nav>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Global Search Trigger */}
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label="Search workspace"
              title="Search workspace (Ctrl+K)"
              className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-[#A0AAB7] bg-[#151A22] border border-[#2A3340] hover:text-[#F3F5F7] transition-colors"
            >
              <Search className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden md:inline">Search</span>
              <kbd className="hidden xl:inline text-[10px] font-mono text-[#707C8C] px-1 rounded bg-[#0D1015] border border-[#2A3340]">
                ⌘K
              </kbd>
            </button>

            {/* Locale Toggle (EN / ID) */}
            <button
              type="button"
              onClick={toggleLocale}
              aria-label="Switch language"
              title="Switch English / Indonesian"
              className="hidden sm:inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-mono text-[#A0AAB7] bg-[#151A22] border border-[#2A3340] hover:text-[#F3F5F7]"
            >
              <Globe className="w-3.5 h-3.5" />
              <span>{locale.toUpperCase()}</span>
            </button>

            {/* Theme Toggle (Dark / Light) */}
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle color theme"
              title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              className="hidden sm:inline-flex items-center justify-center p-2 rounded-lg text-[#A0AAB7] bg-[#151A22] border border-[#2A3340] hover:text-[#F3F5F7]"
            >
              {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>

            {/* Notifications Bell */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setNotifOpen((prev) => !prev)}
                aria-label="Workspace notifications"
                className="relative p-2 rounded-lg text-[#A0AAB7] bg-[#151A22] border border-[#2A3340] hover:text-[#F3F5F7]"
              >
                <Bell className="w-3.5 h-3.5" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-[#8B7CFF] text-[#0D1015] text-[10px] font-bold flex items-center justify-center">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div
                  role="dialog"
                  aria-label="Notifications"
                  className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl bg-[#151A22] border border-[#2A3340] shadow-2xl overflow-hidden z-50"
                >
                  <div className="px-4 py-3 border-b border-[#2A3340] flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#F3F5F7]">
                      {t(locale, 'notifications.title')} ({unreadCount})
                    </span>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={markAllRead}
                        className="text-[11px] text-[#8B7CFF] hover:underline"
                      >
                        {t(locale, 'notifications.markAll')}
                      </button>
                    )}
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-[#2A3340]">
                    {notifications.length === 0 ? (
                      <p className="p-4 text-xs text-[#707C8C]">{t(locale, 'notifications.empty')}</p>
                    ) : (
                      notifications.map((n) => (
                        <div key={n.id} className={`p-3.5 text-xs ${n.readAt ? 'opacity-70' : ''}`}>
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[#F3F5F7]">{n.title}</span>
                            <span className="text-[10px] font-mono text-[#707C8C]">
                              {n.createdAt.slice(0, 10)}
                            </span>
                          </div>
                          <p className="mt-1 text-[#A0AAB7] leading-relaxed">{n.message}</p>
                          {n.actionUrl && (
                            <Link
                              to={n.actionUrl}
                              onClick={() => setNotifOpen(false)}
                              className="inline-block mt-1.5 text-[11px] text-[#8B7CFF] hover:underline"
                            >
                              Open
                            </Link>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {primaryAction || (
              <Link
                to="/content/new"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF] transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{t(locale, 'action.newProject')}</span>
                <span className="sm:hidden">New</span>
              </Link>
            )}
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 lg:px-8 py-6 pb-20 lg:pb-10">
          {children}
        </main>
      </div>

      {/* Global Search Palette Modal */}
      {searchOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Global Workspace Search"
          className="fixed inset-0 z-50 flex items-start justify-center pt-16 px-4 bg-black/70"
          onClick={() => setSearchOpen(false)}
        >
          <div
            className="w-full max-w-xl rounded-xl bg-[#151A22] border border-[#2A3340] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[#2A3340] flex items-center gap-3">
              <Search className="w-4 h-4 text-[#707C8C] shrink-0" />
              <input
                type="search"
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t(locale, 'action.searchPlaceholder')}
                className="flex-1 bg-transparent text-sm text-[#F3F5F7] placeholder:text-[#707C8C] focus:outline-none"
              />
              <button
                type="button"
                aria-label="Close search"
                onClick={() => setSearchOpen(false)}
                className="p-1 text-[#707C8C] hover:text-[#F3F5F7]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-80 overflow-y-auto divide-y divide-[#2A3340]">
              {searching ? (
                <p className="p-4 text-xs text-[#707C8C]">Searching...</p>
              ) : searchQuery.trim() && searchResults.length === 0 ? (
                <p className="p-4 text-xs text-[#707C8C]">{t(locale, 'search.noResults')}</p>
              ) : (
                searchResults.map((hit) => (
                  <button
                    key={`${hit.type}-${hit.id}`}
                    type="button"
                    onClick={() => {
                      setSearchOpen(false);
                      setSearchQuery('');
                      navigate(hit.url);
                    }}
                    className="w-full text-left px-4 py-3 hover:bg-[#1B222D] transition-colors flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[#F3F5F7] truncate">{hit.title}</p>
                      <p className="text-xs text-[#707C8C] truncate">{hit.subtitle}</p>
                    </div>
                    <span className="text-[10px] font-mono uppercase text-[#8B7CFF] shrink-0">
                      {hit.type}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Compact Mobile Bottom Bar */}
      <nav
        aria-label="Mobile quick navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-14 bg-[#11151C] border-t border-[#2A3340] grid grid-cols-5"
      >
        {MOBILE_BOTTOM_NAV.map((item) => {
          const Icon = item.icon;
          const active =
            location.pathname === item.to ||
            (item.to !== '/overview' && location.pathname.startsWith(`${item.to}/`));
          return (
            <NavLink
              key={item.to}
              to={item.to}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
                active ? 'text-[#8B7CFF]' : 'text-[#707C8C]'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{item.label}</span>
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
}
