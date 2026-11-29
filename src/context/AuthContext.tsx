import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { AppLocale, AppTheme, PublicUser, UserPreferences, Workspace } from '../../shared/domain';
import { apiRequest, setAccessToken, setCsrfToken } from '../lib/api';

interface AuthContextValue {
  user: PublicUser | null;
  workspaces: Workspace[];
  activeWorkspace: Workspace | null;
  isDemoSession: boolean;
  initializing: boolean;
  locale: AppLocale;
  theme: AppTheme;
  login: (email: string, password: string) => Promise<Workspace>;
  register: (payload: {
    email: string;
    password: string;
    displayName: string;
    workspaceName?: string;
  }) => Promise<Workspace>;
  enterDemo: () => Promise<Workspace>;
  logout: () => Promise<void>;
  selectWorkspace: (workspaceId: string) => void;
  updateActiveWorkspaceState: (ws: Workspace) => void;
  updatePreferences: (patch: Partial<UserPreferences>) => Promise<void>;
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [isDemoSession, setIsDemoSession] = useState(false);
  const [initializing, setInitializing] = useState(true);
  const [locale, setLocale] = useState<AppLocale>('en');
  const [theme, setTheme] = useState<AppTheme>('dark');

  const activeWorkspace =
    workspaces.find((w) => w.id === activeWorkspaceId) || workspaces[0] || null;

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.lang = locale;
  }, [theme, locale]);

  const applyUserPreferences = useCallback((u: PublicUser | null) => {
    if (!u?.preferences) return;
    setLocale(u.preferences.locale === 'id' ? 'id' : 'en');
    setTheme(u.preferences.theme === 'light' ? 'light' : 'dark');
  }, []);

  const applyAuthPayload = useCallback(
    (
      payload: { token: string; csrfToken?: string | null; user: PublicUser; workspaces: Workspace[] },
      demo: boolean
    ) => {
      setAccessToken(payload.token);
      if (payload.csrfToken) {
        setCsrfToken(payload.csrfToken);
      }
      setUser(payload.user);
      applyUserPreferences(payload.user);
      setWorkspaces(payload.workspaces);
      setActiveWorkspaceId(payload.workspaces[0]?.id || null);
      setIsDemoSession(demo);
    },
    [applyUserPreferences]
  );

  const enterDemo = useCallback(async () => {
    const res = await apiRequest<{
      token: string;
      csrfToken?: string;
      user: PublicUser;
      workspaces: Workspace[];
    }>('/auth/demo', { method: 'POST', token: null });
    applyAuthPayload(res, true);
    return res.workspaces[0];
  }, [applyAuthPayload]);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await apiRequest<{
        token: string;
        csrfToken?: string;
        user: PublicUser;
        workspaces: Workspace[];
      }>('/auth/login', { method: 'POST', body: { email, password }, token: null });
      applyAuthPayload(res, false);
      return res.workspaces[0];
    },
    [applyAuthPayload]
  );

  const register = useCallback(
    async (payload: {
      email: string;
      password: string;
      displayName: string;
      workspaceName?: string;
    }) => {
      const res = await apiRequest<{
        token: string;
        csrfToken?: string;
        user: PublicUser;
        workspaces: Workspace[];
      }>('/auth/register', { method: 'POST', body: payload, token: null });
      applyAuthPayload(res, false);
      return res.workspaces[0];
    },
    [applyAuthPayload]
  );

  const logout = useCallback(async () => {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } catch {
      // Ignore network errors during sign-out cleanup
    }
    setAccessToken(null);
    setCsrfToken(null);
    setUser(null);
    setWorkspaces([]);
    setActiveWorkspaceId(null);
    setIsDemoSession(false);
  }, []);

  const selectWorkspace = useCallback((workspaceId: string) => {
    setActiveWorkspaceId(workspaceId);
  }, []);

  const updateActiveWorkspaceState = useCallback((ws: Workspace) => {
    setWorkspaces((prev) => prev.map((item) => (item.id === ws.id ? ws : item)));
  }, []);

  const updatePreferences = useCallback(
    async (patch: Partial<UserPreferences>) => {
      if (patch.locale) setLocale(patch.locale);
      if (patch.theme) setTheme(patch.theme);
      if (!user) return;
      try {
        const res = await apiRequest<{ user: PublicUser }>('/auth/preferences', {
          method: 'PATCH',
          body: patch,
        });
        setUser(res.user);
        applyUserPreferences(res.user);
      } catch {
        // Keep optimistic UI preference if offline
      }
    },
    [user, applyUserPreferences]
  );

  const refreshSession = useCallback(async () => {
    const res = await apiRequest<{
      user: PublicUser;
      isDemoSession: boolean;
      workspaces: Workspace[];
    }>('/auth/me');
    setUser(res.user);
    applyUserPreferences(res.user);
    setWorkspaces(res.workspaces);
    setActiveWorkspaceId((prev) =>
      prev && res.workspaces.some((w) => w.id === prev) ? prev : res.workspaces[0]?.id || null
    );
    setIsDemoSession(res.isDemoSession);
  }, [applyUserPreferences]);

  // Restore durable HttpOnly cookie session automatically on full page reload!
  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const wantsDemoAutostart = params.get('autostart') === '1';

    (async () => {
      try {
        const res = await apiRequest<{
          authenticated: boolean;
          csrfToken?: string | null;
          user: PublicUser | null;
          isDemoSession: boolean;
          workspaces: Workspace[];
        }>('/auth/session', { token: null });
        if (!active) return;
        if (res.authenticated && res.user) {
          if (res.csrfToken) {
            setCsrfToken(res.csrfToken);
          }
          setUser(res.user);
          applyUserPreferences(res.user);
          setWorkspaces(res.workspaces);
          setActiveWorkspaceId(res.workspaces[0]?.id || null);
          setIsDemoSession(res.isDemoSession);
        } else if (wantsDemoAutostart) {
          try {
            await enterDemo();
          } catch {
            // fall back to login
          }
        }
      } catch {
        if (!active) return;
        if (wantsDemoAutostart) {
          try {
            await enterDemo();
          } catch {
            // fall back to login
          }
        }
      } finally {
        if (active) setInitializing(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [enterDemo, applyUserPreferences]);

  return (
    <AuthContext.Provider
      value={{
        user,
        workspaces,
        activeWorkspace,
        isDemoSession,
        initializing,
        locale,
        theme,
        login,
        register,
        enterDemo,
        logout,
        selectWorkspace,
        updateActiveWorkspaceState,
        updatePreferences,
        refreshSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
