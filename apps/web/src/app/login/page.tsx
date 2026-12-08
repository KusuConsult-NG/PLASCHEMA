"use client";
import React, { useState } from 'react';
import { api } from '@/lib/api';
import { defaultHome } from '@/lib/roles';
import { Eye, EyeOff, Plus, ShieldCheck } from 'lucide-react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { AGENCY_FULL_NAME, AGENCY_SHORT_NAME, HELPLINE_NAME } from '@/lib/brand';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [step, setStep] = useState<'password' | 'code' | 'enrol' | 'recovery'>('password');
  const [mfaToken, setMfaToken] = useState('');
  const [code, setCode] = useState('');
  const [enrolment, setEnrolment] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [pendingSession, setPendingSession] = useState<any>(null);
  const router = useRouter();

  const startSession = (res: any) => {
    const token = res.accessToken || res.token;
    if (!token) {
      setError('Login failed: Token not returned from server');
      return;
    }
    localStorage.setItem('ace_token', token);
    if (res.refreshToken) localStorage.setItem('ace_refresh_token', res.refreshToken);
    if (res.user) localStorage.setItem('ace_user', JSON.stringify(res.user));
    router.push(defaultHome(res.user?.role));
  };

  const handleCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      if (step === 'code') {
        startSession(await api.auth.mfaVerify(mfaToken, code.trim()));
      } else {
        const res = await api.auth.mfaEnrolEnable(mfaToken, code.trim());
        setRecoveryCodes(res.recoveryCodes ?? []);
        setPendingSession(res);
        setStep('recovery');
      }
    } catch (err: any) {
      setError(err.message || 'That code did not work.');
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await api.auth.login(email, password);
      if (res.mfaRequired) {
        setMfaToken(res.mfaToken);
        setStep('code');
        return;
      }
      if (res.mfaSetupRequired) {
        setMfaToken(res.mfaToken);
        setEnrolment(await api.auth.mfaEnrolSetup(res.mfaToken));
        setStep('enrol');
        return;
      }
      const token = res.accessToken || res.token;
      if (token) {
        localStorage.setItem('ace_token', token);
        if (res.refreshToken) {
          localStorage.setItem('ace_refresh_token', res.refreshToken);
        }
        if (res.user) {
          localStorage.setItem('ace_user', JSON.stringify(res.user));
        }
        router.push(defaultHome(res.user?.role));
      } else {
        setError('Login failed: Token not returned from server');
      }
    } catch (err: any) {
      setError(err.message || 'Invalid credentials. Please check your email and password.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen w-full grid lg:grid-cols-2 bg-paper-100 dark:bg-surface-canvas">
      {/* Left Column: Clinical Deep-Teal Branding */}
      <div
        className="hidden lg:flex flex-col justify-between p-12 relative overflow-hidden bg-brand-950 text-[#dcebe8]"
        style={{
          backgroundImage:
            'radial-gradient(circle at 115% -5%, rgba(238,116,87,0.24), transparent 45%), radial-gradient(circle at -20% 110%, rgba(28,149,139,0.34), transparent 52%)',
        }}
      >
        <div className="relative z-10 flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-2xl flex items-center justify-center bg-coral-500 shadow-lg">
            <Plus className="w-6 h-6 text-white stroke-[2.8]" />
          </div>
          <div>
            <h1 className="font-semibold text-lg tracking-wide text-white leading-tight">
              {AGENCY_SHORT_NAME}
            </h1>
            <p className="text-xs text-[#99c2bc]">
              Helpline Console
            </p>
          </div>
        </div>

        <div className="relative z-10 max-w-md space-y-5">
          <h2 className="font-editorial text-5xl text-white leading-[1.1]">
            Every enrollee heard.
            <br />
            <span className="text-coral-400">Every call answered.</span>
          </h2>
          <p className="text-[#b9d3cf] text-sm leading-relaxed">
            The operations console for the {AGENCY_FULL_NAME}: calls, WhatsApp chats, complaints, and callbacks from all 17 LGAs in one place.
          </p>

          <div className="flex flex-wrap gap-2 pt-2">
            <span className="px-3 py-1 rounded-full text-xs font-medium bg-white/[0.08] text-[#dcebe8]">
              Voice · Hausa · Pidgin · English
            </span>
            <span className="px-3 py-1 rounded-full text-xs font-medium bg-white/[0.08] text-[#dcebe8]">
              WhatsApp
            </span>
            <span className="px-3 py-1 rounded-full text-xs font-medium bg-white/[0.08] text-[#dcebe8]">
              NDPA compliant
            </span>
          </div>
        </div>

        <div className="relative z-10 flex items-center justify-between text-xs text-[#99c2bc] border-t border-white/10 pt-5">
          <span className="flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-brand-300" />
            Authorised PLASCHEMA staff only
          </span>
          <span>© 2026 {AGENCY_SHORT_NAME}</span>
        </div>
      </div>

      {/* Right Column: Sign-in Form */}
      <div className="flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-sm space-y-7">
          {/* Mobile brand mark */}
          <div className="flex lg:hidden items-center gap-3">
            <div className="w-10 h-10 rounded-2xl flex items-center justify-center bg-coral-500 shadow-sm">
              <Plus className="w-5 h-5 text-white stroke-[2.8]" />
            </div>
            <div>
              <p className="font-semibold text-base text-[#0e2a2d] dark:text-white leading-tight">{AGENCY_SHORT_NAME}</p>
              <p className="text-xs text-[#556b6d] dark:text-[#94b3b0]">Helpline Console</p>
            </div>
          </div>

          <div>
            <p className="eyebrow">Staff sign-in</p>
            <h2 className="font-editorial text-[34px] leading-tight text-[#0e2a2d] dark:text-white mt-1.5">
              Welcome back
            </h2>
            <p className="text-sm text-[#556b6d] dark:text-[#94b3b0] mt-1">
              Sign in with your {AGENCY_SHORT_NAME} staff account.
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-red-50 dark:bg-red-500/15 border border-red-200 dark:border-red-500/30 text-red-700 dark:text-red-300 text-sm"
            >
              {error}
            </div>
          )}

          {step === 'recovery' && (
            <div className="space-y-4">
              <h3 className="text-base font-bold text-[#0e2a2d] dark:text-white">Save your recovery codes</h3>
              <p className="text-sm text-[#3e5759] dark:text-[#b9d3cf]">
                Each code signs you in once if you lose your phone. They are shown only now — write them down or store them safely.
              </p>
              <ul className="grid grid-cols-2 gap-2 font-mono text-sm" aria-label="Recovery codes">
                {recoveryCodes.map((c) => (
                  <li key={c} className="px-3 py-2 rounded-xl bg-white dark:bg-surface-card border border-paper-300 dark:border-surface-border">
                    {c}
                  </li>
                ))}
              </ul>
              <button
                type="button"
                onClick={() => startSession(pendingSession)}
                className="w-full py-3 px-4 rounded-xl text-white font-semibold bg-brand-600 hover:bg-brand-700 transition-colors"
              >
                I have saved them — continue
              </button>
            </div>
          )}

          {(step === 'code' || step === 'enrol') && (
            <form onSubmit={handleCode} className="space-y-5">
              {step === 'enrol' && enrolment && (
                <div className="space-y-2 text-sm text-[#3e5759] dark:text-[#b9d3cf]">
                  <p className="font-semibold text-[#0e2a2d] dark:text-white">
                    Your agency requires two-step sign-in for administrators.
                  </p>
                  <p>
                    In an authenticator app (Google Authenticator, Microsoft Authenticator, Authy), add an account with this
                    setup key, then enter the 6-digit code it shows.
                  </p>
                  <p className="font-mono text-base break-all px-3 py-2 rounded-xl bg-white dark:bg-surface-card border border-paper-300 dark:border-surface-border select-all" aria-label="Setup key">
                    {enrolment.secret}
                  </p>
                  <a href={enrolment.otpauthUrl} className="text-xs text-brand-700 dark:text-brand-300 underline font-semibold">
                    Open in an authenticator app on this device
                  </a>
                </div>
              )}
              {step === 'code' && (
                <p className="text-sm text-[#3e5759] dark:text-[#b9d3cf]">
                  Enter the 6-digit code from your authenticator app, or one of your recovery codes.
                </p>
              )}
              <div className="space-y-1.5">
                <label htmlFor="mfa-code" className="text-xs font-semibold text-[#3e5759] dark:text-[#b9d3cf]">
                  Verification code
                </label>
                <input
                  id="mfa-code"
                  autoFocus
                  required
                  autoComplete="one-time-code"
                  inputMode={step === 'enrol' ? 'numeric' : 'text'}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  className="input-base tracking-widest font-mono py-3"
                  placeholder="123456"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 px-4 rounded-xl text-white font-semibold bg-brand-600 hover:bg-brand-700 disabled:opacity-50 transition-colors"
              >
                {loading ? 'Checking…' : step === 'enrol' ? 'Turn on and sign in' : 'Verify and sign in'}
              </button>
              <button
                type="button"
                onClick={() => { setStep('password'); setCode(''); setMfaToken(''); }}
                className="w-full text-xs text-[#556b6d] dark:text-[#94b3b0] underline"
              >
                Start again
              </button>
            </form>
          )}

          {step === 'password' && (
            <form onSubmit={handleLogin} className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="login-email" className="text-xs font-semibold text-[#3e5759] dark:text-[#b9d3cf]">
                  Work email
                </label>
                <input
                  id="login-email"
                  type="email"
                  required
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  className="input-base py-3"
                  placeholder="name@plaschema.pl.gov.ng"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="login-password" className="text-xs font-semibold text-[#3e5759] dark:text-[#b9d3cf]">
                    Password
                  </label>
                  <Link href="/forgot-password" className="text-xs text-brand-700 dark:text-brand-300 font-semibold hover:underline">
                    Forgot?
                  </Link>
                </div>
                <div className="relative">
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    className="input-base py-3 pr-11"
                    placeholder="••••••••"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#556b6d] dark:text-[#94b3b0] hover:text-[#0e2a2d] dark:hover:text-white p-1 transition-colors"
                    title={showPassword ? 'Hide password' : 'Show password'}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 px-4 rounded-xl text-white font-semibold bg-brand-600 hover:bg-brand-700 shadow-sm transition-colors disabled:opacity-50 flex items-center justify-center gap-2 mt-2"
              >
                {loading ? (
                  <>
                    <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    Signing in…
                  </>
                ) : (
                  'Sign In'
                )}
              </button>
            </form>
          )}

          <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] leading-relaxed pt-2">
            Access is limited to {AGENCY_SHORT_NAME} staff. Activity on this console is recorded. Enrollee records are handled under the Nigeria Data Protection Act.
          </p>
        </div>
      </div>
    </div>
  );
}
