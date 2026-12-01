import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { AssetsPage } from './pages/AssetsPage';
import { CalendarPage } from './pages/CalendarPage';
import { ChannelIdentityPage } from './pages/ChannelIdentityPage';
import { CommentsPage } from './pages/CommentsPage';
import { ConnectionsPage } from './pages/ConnectionsPage';
import { ContentStudioPage } from './pages/ContentStudioPage';
import { IntelligencePage } from './pages/IntelligencePage';
import { LoginPage } from './pages/LoginPage';
import { OnboardingPage } from './pages/OnboardingPage';
import { OverviewPage } from './pages/OverviewPage';
import { ProjectDetailPage } from './pages/ProjectDetailPage';
import { PublishingPage } from './pages/PublishingPage';
import { SettingsPage } from './pages/SettingsPage';

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, activeWorkspace, initializing } = useAuth();
  if (initializing) {
    return (
      <div className="min-h-screen bg-[#DDE3EA] text-[#475569] flex items-center justify-center text-sm font-medium">
        Memuat CreatorOS...
      </div>
    );
  }
  if (!user || !activeWorkspace) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

function PublicOnlyLogin() {
  const { user, activeWorkspace, initializing } = useAuth();
  if (initializing) {
    return (
      <div className="min-h-screen bg-[#DDE3EA] text-[#475569] flex items-center justify-center text-sm font-medium">
        Memeriksa sesi CreatorOS...
      </div>
    );
  }
  if (user && activeWorkspace) {
    return <Navigate to="/overview" replace />;
  }
  return <LoginPage />;
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<PublicOnlyLogin />} />
          <Route
            path="/onboarding"
            element={
              <RequireAuth>
                <OnboardingPage />
              </RequireAuth>
            }
          />
          <Route
            path="/overview"
            element={
              <RequireAuth>
                <OverviewPage />
              </RequireAuth>
            }
          />
          <Route
            path="/content"
            element={
              <RequireAuth>
                <ContentStudioPage />
              </RequireAuth>
            }
          />
          <Route
            path="/content/new"
            element={
              <RequireAuth>
                <ContentStudioPage defaultCreateOpen />
              </RequireAuth>
            }
          />
          <Route
            path="/content/:projectId"
            element={
              <RequireAuth>
                <ProjectDetailPage />
              </RequireAuth>
            }
          />
          <Route
            path="/calendar"
            element={
              <RequireAuth>
                <CalendarPage />
              </RequireAuth>
            }
          />
          <Route
            path="/publishing"
            element={
              <RequireAuth>
                <PublishingPage />
              </RequireAuth>
            }
          />
          <Route
            path="/analytics"
            element={
              <RequireAuth>
                <AnalyticsPage />
              </RequireAuth>
            }
          />
          <Route
            path="/analytics/:platform"
            element={
              <RequireAuth>
                <AnalyticsPage />
              </RequireAuth>
            }
          />
          <Route
            path="/comments"
            element={
              <RequireAuth>
                <CommentsPage />
              </RequireAuth>
            }
          />
          <Route
            path="/intelligence"
            element={
              <RequireAuth>
                <IntelligencePage />
              </RequireAuth>
            }
          />
          <Route
            path="/assets"
            element={
              <RequireAuth>
                <AssetsPage />
              </RequireAuth>
            }
          />
          <Route
            path="/channel-identity"
            element={
              <RequireAuth>
                <ChannelIdentityPage />
              </RequireAuth>
            }
          />
          <Route
            path="/connections"
            element={
              <RequireAuth>
                <ConnectionsPage />
              </RequireAuth>
            }
          />
          <Route
            path="/settings"
            element={
              <RequireAuth>
                <SettingsPage />
              </RequireAuth>
            }
          />
          <Route
            path="/settings/connections"
            element={
              <RequireAuth>
                <ConnectionsPage />
              </RequireAuth>
            }
          />
          <Route
            path="/settings/channel-identity"
            element={
              <RequireAuth>
                <ChannelIdentityPage />
              </RequireAuth>
            }
          />
          <Route
            path="/settings/workspace"
            element={
              <RequireAuth>
                <SettingsPage />
              </RequireAuth>
            }
          />
          <Route path="*" element={<Navigate to="/overview" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
