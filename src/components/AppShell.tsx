import React, { useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Bell, LogOut, Search, X } from 'lucide-react';
import type { NotificationItem } from '../../shared/domain';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { t } from '../lib/i18n';
import { BrandMark } from './BrandMark';

interface BreadcrumbItem {
  label: string;
  to?: string;
}

interface AppShellProps {
  breadcrumbs?: BreadcrumbItem[];
  primaryAction?: React.ReactNode;
  fullBleed?: boolean;
  children: React.ReactNode;
}

interface SearchHit {
  type: 'project' | 'idea' | 'asset' | 'source' | 'publishJob';
  id: string;
  title: string;
  subtitle: string;
  url: string;
}

const TOP_NAV = [
  { to: '/overview', labelKey: 'nav.overview', matchPrefixes: ['/overview'] },
  { to: '/content', labelKey: 'nav.content', matchPrefixes: ['/content'] },
  { to: '/publishing', labelKey: 'nav.publishing', matchPrefixes: ['/publishing'] },
  { to: '/analytics', labelKey: 'nav.analytics', matchPrefixes: ['/analytics', '/intelligence'] },
  {
    to: '/settings',
    labelKey: 'nav.settings',
    matchPrefixes: ['/settings', '/connections', '/channel-identity', '/assets', '/calendar', '/comments'],
  },
];

export function AppShell({ primaryAction, fullBleed = false, children }: AppShellProps) {
  const {
    user,
    workspaces,
    activeWorkspace,
    isDemoSession,
    locale,
    logout,
    selectWorkspace,
  } = useAuth();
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

  const isNavActive = (prefixes: string[]) =>
    prefixes.some((p) => location.pathname === p || location.pathname.startsWith(`${p}/`));

  return (
    <div className="min-h-screen bg-[#DDE3EA] text-[#111A24] flex flex-col">
      {isDemoSession && (
        <div
          role="status"
          className="bg-[#1B2736] border-b border-[#F2B729]/40 px-4 lg:px-8 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-100"
        >
          <span className="text-[#FDE68A] font-medium">{t(locale, 'demo.banner')}</span>
          <button
            type="button"
            onClick={handleSignOut}
            className="text-white underline hover:text-[#F2B729] whitespace-nowrap"
          >
            {t(locale, 'action.switchLive')}
          </button>
        </div>
      )}

      {/* Top Editorial Navy Navbar (Desktop + Mobile Header) */}
      <header className="sticky top-0 z-30 bg-[#111A24] text-white border-b border-slate-800/80">
        <div className="max-w-[1440px] mx-auto px-4 lg:px-8 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-6 lg:gap-8 min-w-0">
            <Link to="/overview" className="inline-flex items-center shrink-0">
              <BrandMark size={0} variant="on-dark" />
            </Link>

            <nav aria-label="Navigasi utama" className="hidden md:flex items-stretch h-14">
              {TOP_NAV.map((item) => {
                const active = isNavActive(item.matchPrefixes);
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    aria-current={active ? 'page' : undefined}
                    className={`inline-flex items-center px-4 text-sm font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-[#DDE3EA] text-[#111A24] font-semibold'
                        : 'text-slate-300 hover:text-white hover:bg-white/5'
                    }`}
                  >
                    {t(locale, item.labelKey)}
                  </NavLink>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {workspaces.length > 1 && (
              <select
                aria-label="Pilih workspace"
                value={activeWorkspace?.id || ''}
                onChange={(e) => selectWorkspace(e.target.value)}
                className="hidden sm:block bg-[#1B2736] border border-slate-700 rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-100 max-w-[160px]"
              >
                {workspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label="Cari di workspace"
              title="Cari (Ctrl+K)"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
            >
              <Search className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden lg:inline">Cari</span>
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setNotifOpen((prev) => !prev)}
                aria-label="Notifikasi workspace"
                className="relative p-2 rounded-md text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
              >
                <Bell className="w-4 h-4" aria-hidden="true" />
                {unreadCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full bg-[#2454D8] text-white text-[10px] font-bold flex items-center justify-center">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div
                  role="dialog"
                  aria-label="Notifikasi"
                  className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-lg bg-white text-[#111A24] border border-slate-200 shadow-xl overflow-hidden z-50"
                >
                  <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#111A24]">
                      {t(locale, 'notifications.title')} ({unreadCount})
                    </span>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={markAllRead}
                        className="text-xs text-[#2454D8] hover:underline font-medium"
                      >
                        {t(locale, 'notifications.markAll')}
                      </button>
                    )}
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                    {notifications.length === 0 ? (
                      <p className="p-4 text-xs text-slate-500">{t(locale, 'notifications.empty')}</p>
                    ) : (
                      notifications.map((n) => (
                        <div key={n.id} className={`p-3.5 text-xs ${n.readAt ? 'opacity-70' : ''}`}>
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[#111A24]">{n.title}</span>
                            <span className="text-[10px] font-mono text-slate-500">
                              {n.createdAt.slice(0, 10)}
                            </span>
                          </div>
                          <p className="mt-1 text-slate-600 leading-relaxed">{n.message}</p>
                          {n.actionUrl && (
                            <Link
                              to={n.actionUrl}
                              onClick={() => setNotifOpen(false)}
                              className="inline-block mt-1.5 text-xs font-medium text-[#2454D8] hover:underline"
                            >
                              Buka
                            </Link>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {primaryAction}

            <button
              type="button"
              onClick={handleSignOut}
              aria-label={t(locale, 'action.signOut')}
              title={`${t(locale, 'action.signOut')} (${user?.email || ''})`}
              className="p-2 rounded-md text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main
        className={`cos-editorial-root flex-1 w-full ${
          fullBleed ? '' : 'max-w-[1440px] mx-auto px-4 lg:px-8 py-6 lg:py-8'
        } pb-20 md:pb-10`}
      >
        {children}
      </main>

      {/* Global Search Palette Modal */}
      {searchOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Pencarian Workspace"
          className="fixed inset-0 z-50 flex items-start justify-center pt-16 px-4 bg-[#111A24]/60 backdrop-blur-[1px]"
          onClick={() => setSearchOpen(false)}
        >
          <div
            className="w-full max-w-xl rounded-lg bg-white text-[#111A24] border border-slate-200 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-200 flex items-center gap-3">
              <Search className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
              <input
                type="search"
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t(locale, 'action.searchPlaceholder')}
                className="flex-1 bg-transparent text-sm text-[#111A24] placeholder:text-slate-400 focus:outline-none"
              />
              <button
                type="button"
                aria-label="Tutup pencarian"
                onClick={() => setSearchOpen(false)}
                className="p-1 text-slate-400 hover:text-[#111A24]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
              {searching ? (
                <p className="p-4 text-xs text-slate-500">Mencari...</p>
              ) : searchQuery.trim() && searchResults.length === 0 ? (
                <p className="p-4 text-xs text-slate-500">{t(locale, 'search.noResults')}</p>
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
                    className="w-full text-left px-4 py-3 hover:bg-[#EDF1F5] transition-colors flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[#111A24] truncate">{hit.title}</p>
                      <p className="text-xs text-slate-500 truncate">{hit.subtitle}</p>
                    </div>
                    <span className="text-[10px] font-mono uppercase text-[#2454D8] shrink-0">
                      {hit.type}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Mobile Bottom 5-Menu Bar (matches Mockup Screen 2) */}
      <nav
        aria-label="Navigasi seluler"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-[#111A24] text-white border-t border-slate-800 grid grid-cols-5"
        style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
      >
        {TOP_NAV.map((item) => {
          const active = isNavActive(item.matchPrefixes);
          return (
            <NavLink
              key={item.to}
              to={item.to}
              aria-current={active ? 'page' : undefined}
              className={`min-h-[48px] flex items-center justify-center text-xs font-medium transition-colors ${
                active
                  ? 'bg-[#DDE3EA] text-[#111A24] font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              {t(locale, item.labelKey)}
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
}
