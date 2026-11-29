import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ApiError, buildApiUrl } from '../lib/api';

interface AuthConfig {
  registrationEnabled: boolean;
  demoEnabled: boolean;
  deploymentMode?: string;
}

export function LoginPage() {
  const { login, register, enterDemo } = useAuth();
  const navigate = useNavigate();

  const [authConfig, setAuthConfig] = useState<AuthConfig>({
    registrationEnabled: true,
    demoEnabled: true,
  });
  const [mode, setMode] = useState<'login' | 'register'>('register');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [workspaceName, setWorkspaceName] = useState('');
  const [busy, setBusy] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch(buildApiUrl('/api/v1/auth/config'), { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: AuthConfig | null) => {
        if (!active || !data) return;
        const regEnabled = Boolean(data.registrationEnabled);
        const demoEnabled = Boolean(data.demoEnabled);
        setAuthConfig({
          registrationEnabled: regEnabled,
          demoEnabled,
          deploymentMode: data.deploymentMode,
        });
        if (!regEnabled) {
          setMode('login');
        }
      })
      .catch(() => {
        // Keep safe defaults if config probe fails during dev startup
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === 'register' && authConfig.registrationEnabled) {
        const ws = await register({
          email: email.trim(),
          password,
          displayName: displayName.trim(),
          workspaceName: workspaceName.trim() || undefined,
        });
        navigate(ws.onboardingCompleted ? '/overview' : '/onboarding');
      } else {
        const ws = await login(email.trim(), password);
        navigate(ws.onboardingCompleted ? '/overview' : '/onboarding');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to authenticate right now.');
    } finally {
      setBusy(false);
    }
  };

  const handleEnterDemo = async () => {
    setError(null);
    setDemoBusy(true);
    try {
      await enterDemo();
      navigate('/overview');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to open Demo workspace.');
    } finally {
      setDemoBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0D1015] text-[#F3F5F7] flex flex-col lg:flex-row">
      {/* Left Editorial Brief Column */}
      <div className="lg:w-[46%] xl:w-[44%] border-b lg:border-b-0 lg:border-r border-[#2A3340] bg-[#11151C] p-8 lg:p-14 flex flex-col justify-between">
        <div>
          <p className="font-display text-lg font-semibold tracking-tight text-[#F3F5F7]">
            Creator OS
          </p>
          <h1 className="mt-10 font-display text-3xl lg:text-4xl font-semibold leading-tight text-[#F3F5F7] max-w-md">
            Editorial production workspace for knowledge creators.
          </h1>
          <p className="mt-4 text-sm lg:text-base text-[#A0AAB7] leading-relaxed max-w-md">
            Take every short-form explainer from raw idea and cited research through beat-based scripts,
            storyboards, private video uploads, platform-specific metadata, and manual publishing handoffs.
          </p>

          <div className="mt-10 space-y-4 border-t border-[#2A3340] pt-8 max-w-md">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-4 h-4 text-[#C8F36A] mt-0.5 shrink-0" />
              <p className="text-sm text-[#A0AAB7]">
                <span className="text-[#F3F5F7] font-medium">Manual-First workflow active:</span>{' '}
                Full ideation, research vault, 8-beat scripting, storyboard timing, private MP4 upload,
                and ZIP handoff export work immediately with zero API keys.
              </p>
            </div>
            <div className="flex items-start gap-3">
              <Lock className="w-4 h-4 text-[#8B7CFF] mt-0.5 shrink-0" />
              <p className="text-sm text-[#A0AAB7]">
                <span className="text-[#F3F5F7] font-medium">AI Gateway & Official Social APIs locked:</span>{' '}
                Explicitly disabled until configured on the server in later phases. Zero outbound model or social calls.
              </p>
            </div>
            <div className="flex items-start gap-3">
              <ShieldCheck className="w-4 h-4 text-[#A0AAB7] mt-0.5 shrink-0" />
              <p className="text-sm text-[#A0AAB7]">
                <span className="text-[#F3F5F7] font-medium">Strict workspace isolation:</span>{' '}
                Server-verified accounts, private signed media URLs, and durable local persistence.
              </p>
            </div>
          </div>
        </div>

        <div className="mt-10 pt-6 border-t border-[#2A3340] text-xs text-[#707C8C]">
          Initial Channels: YouTube Shorts · Instagram Reels · TikTok
        </div>
      </div>

      {/* Right Authentication Column */}
      <div className="flex-1 flex items-center justify-center p-6 sm:p-10 lg:p-14">
        <div className="w-full max-w-md space-y-6">
          <div className="flex items-center justify-between gap-4">
            <h2 className="font-display text-2xl font-semibold text-[#F3F5F7]">
              {mode === 'register' && authConfig.registrationEnabled
                ? 'Create Live Workspace'
                : 'Sign in to Live Workspace'}
            </h2>
          </div>

          {authConfig.registrationEnabled ? (
            <div
              role="tablist"
              aria-label="Authentication mode"
              className="grid grid-cols-2 p-1 rounded-lg bg-[#151A22] border border-[#2A3340]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'register'}
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
                className={`py-2 text-xs font-medium rounded-md transition-colors ${
                  mode === 'register'
                    ? 'bg-[#1B222D] text-[#F3F5F7]'
                    : 'text-[#A0AAB7] hover:text-[#F3F5F7]'
                }`}
              >
                Create Account
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'login'}
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className={`py-2 text-xs font-medium rounded-md transition-colors ${
                  mode === 'login'
                    ? 'bg-[#1B222D] text-[#F3F5F7]'
                    : 'text-[#A0AAB7] hover:text-[#F3F5F7]'
                }`}
              >
                Sign In
              </button>
            </div>
          ) : (
            <div className="p-3 rounded-lg bg-[#151A22] border border-[#2A3340] text-xs text-[#A0AAB7] leading-relaxed">
              Private single-owner instance. Public registration is disabled; sign in with your
              owner credentials provisioned via the server CLI.
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="p-3.5 rounded-lg bg-[#2A161A] border border-[#F87171]/40 text-sm text-[#FCA5A5]"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && authConfig.registrationEnabled && (
              <>
                <div>
                  <label htmlFor="displayName" className="block text-xs font-medium text-[#A0AAB7] mb-1.5">
                    Your Name
                  </label>
                  <input
                    id="displayName"
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Alex Rivera"
                    className="w-full px-3.5 py-2.5 rounded-lg bg-[#151A22] border border-[#2A3340] text-sm text-[#F3F5F7] placeholder:text-[#707C8C]"
                  />
                </div>
                <div>
                  <label htmlFor="workspaceName" className="block text-xs font-medium text-[#A0AAB7] mb-1.5">
                    Studio / Workspace Name
                  </label>
                  <input
                    id="workspaceName"
                    type="text"
                    value={workspaceName}
                    onChange={(e) => setWorkspaceName(e.target.value)}
                    placeholder="Signal & Systems Studio"
                    className="w-full px-3.5 py-2.5 rounded-lg bg-[#151A22] border border-[#2A3340] text-sm text-[#F3F5F7] placeholder:text-[#707C8C]"
                  />
                </div>
              </>
            )}

            <div>
              <label htmlFor="email" className="block text-xs font-medium text-[#A0AAB7] mb-1.5">
                Email Address
              </label>
              <input
                id="email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="creator@studio.com"
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#151A22] border border-[#2A3340] text-sm text-[#F3F5F7] placeholder:text-[#707C8C]"
              />
            </div>

            <div>
              <label htmlFor="password" className="block text-xs font-medium text-[#A0AAB7] mb-1.5">
                Password
              </label>
              <div className="relative">
                <input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={mode === 'register' && authConfig.registrationEnabled ? 8 : 1}
                  autoComplete={
                    mode === 'register' && authConfig.registrationEnabled
                      ? 'new-password'
                      : 'current-password'
                  }
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    mode === 'register' && authConfig.registrationEnabled
                      ? 'Minimum 8 characters'
                      : 'Enter password'
                  }
                  className="w-full px-3.5 py-2.5 pr-10 rounded-lg bg-[#151A22] border border-[#2A3340] text-sm text-[#F3F5F7] placeholder:text-[#707C8C]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute inset-y-0 right-0 flex items-center px-3 text-[#8E99A8] hover:text-[#F3F5F7] focus:outline-none"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF] disabled:opacity-60 transition-colors"
            >
              <span>
                {busy
                  ? 'Authenticating...'
                  : mode === 'register' && authConfig.registrationEnabled
                    ? 'Create Live Owner Workspace'
                    : 'Sign In to Workspace'}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

          {authConfig.demoEnabled && (
            <div className="pt-6 border-t border-[#2A3340] space-y-3">
              <div className="flex items-center justify-between text-xs text-[#A0AAB7]">
                <span>Want to inspect a populated sample workspace first?</span>
              </div>
              <button
                type="button"
                onClick={handleEnterDemo}
                disabled={demoBusy}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium bg-[#151A22] border border-[#2A3340] text-[#F3F5F7] hover:bg-[#1B222D] disabled:opacity-60 transition-colors"
              >
                <span>{demoBusy ? 'Loading Demo Workspace...' : 'Open Isolated Demo Workspace (DEMO)'}</span>
              </button>
              <p className="text-xs text-[#707C8C] leading-relaxed">
                Demo mode runs inside a strictly separated workspace with clearly labeled DEMO records and sample MP4 assets.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
