import { useCallback, useEffect, useState } from 'react';
import { BRAND_LOGO_URL } from '../data/catalog';
import { useStore } from '../context/StoreContext';
import { getBrowserPasskeyAssertion, isWebAuthnSupported } from '../lib/adminWebAuthn';
import { ResilientImage } from './ResilientImage';

interface AdminAuthStatusPayload {
  identityAuthorized: boolean;
  identitySource: 'custom_claim' | 'verified_email' | 'denied';
  customClaimPresent: boolean;
  freshGoogleAuth: boolean;
  pinConfigured: boolean;
  pinLockout: { locked: boolean; retryAfterSeconds: number; failedAttempts: number };
  totpEnabled: boolean;
  recoveryCodesRemaining: number;
  passkeyCount: number;
  mfaEnrolled: boolean;
  trustedDeviceActive: boolean;
  trustedDeviceLabel: string | null;
  mfaRequiredForThisLogin: boolean;
  sessionVerified: boolean;
  sessionId: string | null;
  sessionExpiresAt: string | null;
  csrfToken: string | null;
  stepUpFresh: boolean;
}

type Stage = 'loading' | 'google_signin' | 'denied' | 'pin_setup' | 'pin_unlock' | 'pin_reset' | 'error';

export function AdminLoginView() {
  const {
    navigate,
    user,
    authReady,
    getIdToken,
    signInWithGoogle,
    signOutUser,
    setAdminSessionState,
    showToast,
  } = useStore();

  const [stage, setStage] = useState<Stage>('loading');
  const [statusData, setStatusData] = useState<AdminAuthStatusPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lockoutSec, setLockoutSec] = useState(0);

  // PIN Setup / Unlock / Reset inputs (never persisted client-side)
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [secondFactorCode, setSecondFactorCode] = useState('');
  const [needsMfaStep, setNeedsMfaStep] = useState(false);
  const [trustDevice, setTrustDevice] = useState(true);
  const [deviceLabel, setDeviceLabel] = useState('');

  useEffect(() => {
    if (lockoutSec <= 0) return;
    const t = window.setTimeout(() => setLockoutSec((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [lockoutSec]);

  const loadAuthStatus = useCallback(async () => {
    if (!authReady) return;
    if (!user) {
      setStatusData(null);
      setAdminSessionState(false, null);
      setStage('google_signin');
      return;
    }

    let token: string | null = null;
    try {
      token = await user.getIdToken(true);
    } catch {
      token = await getIdToken();
    }
    if (!token) {
      setStage('denied');
      setErrorMsg('Unable to obtain a valid Firebase ID token.');
      return;
    }

    try {
      const res = await fetch('/api/admin/auth/status', {
        credentials: 'include',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Requested-With': 'OGSMarket',
        },
      });
      const contentType = res.headers.get('content-type') || '';
      const rawText = await res.text();
      let parsedBody: Record<string, unknown> | null = null;
      if (contentType.includes('application/json') || rawText.trim().startsWith('{')) {
        try {
          parsedBody = JSON.parse(rawText) as Record<string, unknown>;
        } catch {
          parsedBody = null;
        }
      }

      if (res.status === 401 || res.status === 403) {
        setStatusData(null);
        setAdminSessionState(false, null);
        const serverCode = typeof parsedBody?.code === 'string' ? parsedBody.code : `HTTP_${res.status}`;
        const serverMsg =
          (typeof parsedBody?.message === 'string' && parsedBody.message) ||
          (typeof parsedBody?.error === 'string' && parsedBody.error) ||
          `The signed-in account (${user.email || 'Customer'}) is not authorised for Super Administrator access.`;
        setStage('denied');
        setErrorMsg(`HTTP ${res.status} (${serverCode}): ${serverMsg}`);
        return;
      }
      if (!res.ok || !parsedBody) {
        const serverCode = typeof parsedBody?.code === 'string' ? parsedBody.code : `HTTP_${res.status}`;
        const serverMsg =
          (typeof parsedBody?.message === 'string' && parsedBody.message) ||
          (typeof parsedBody?.error === 'string' && parsedBody.error) ||
          (typeof parsedBody?.reason === 'string' && parsedBody.reason) ||
          (rawText ? rawText.slice(0, 240) : 'Empty response received from server.');
        setStage('error');
        setErrorMsg(`HTTP ${res.status} (${serverCode}): ${serverMsg}`);
        return;
      }

      const data = parsedBody as unknown as AdminAuthStatusPayload;
      setStatusData(data);
      setLockoutSec(data.pinLockout?.locked ? data.pinLockout.retryAfterSeconds : 0);
      setNeedsMfaStep(Boolean(data.mfaRequiredForThisLogin));

      if (data.sessionVerified) {
        setAdminSessionState(true, data.csrfToken);
        navigate('admin');
        return;
      }

      setAdminSessionState(false, null);
      setStage(data.pinConfigured ? 'pin_unlock' : 'pin_setup');
      setErrorMsg(null);
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : 'Network or JSON parsing failure.';
      setStage('error');
      setErrorMsg(`Verification request failed: ${detail}`);
    }
  }, [authReady, user, getIdToken, navigate, setAdminSessionState]);

  useEffect(() => {
    loadAuthStatus();
  }, [loadAuthStatus]);

  async function handleGoogleReauthOrSignIn() {
    setBusy(true);
    setErrorMsg(null);
    try {
      const ok = await signInWithGoogle(true);
      if (ok) {
        await loadAuthStatus();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSetupPin(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setErrorMsg(null);
    setBusy(true);
    try {
      const token = await getIdToken();
      if (!token) {
        setErrorMsg('Fresh Google authentication required.');
        return;
      }
      const res = await fetch('/api/admin/auth/pin/setup', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Requested-With': 'OGSMarket',
        },
        body: JSON.stringify({
          pin,
          confirmPin,
          trustDevice,
          deviceLabel: deviceLabel.trim() || undefined,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        code?: string;
        error?: string;
        csrfToken?: string | null;
      };
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error || 'Could not create Super Admin PIN.');
        if (data.code === 'REAUTH_REQUIRED') {
          await loadAuthStatus();
        }
        return;
      }
      setPin('');
      setConfirmPin('');
      setAdminSessionState(true, data.csrfToken || null);
      showToast('4-digit Super Admin PIN created and dashboard unlocked.');
      navigate('admin');
    } finally {
      setBusy(false);
    }
  }

  async function submitPinVerify(extraPayload?: Record<string, unknown>) {
    setErrorMsg(null);
    setBusy(true);
    try {
      const token = await getIdToken();
      if (!token) {
        setErrorMsg('Please sign in with Google first.');
        return;
      }
      const res = await fetch('/api/admin/auth/pin/verify', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Requested-With': 'OGSMarket',
        },
        body: JSON.stringify({
          pin,
          secondFactorCode: secondFactorCode.trim() || undefined,
          trustDevice,
          deviceLabel: deviceLabel.trim() || undefined,
          ...extraPayload,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        code?: string;
        error?: string;
        message?: string;
        retryAfterSeconds?: number;
        csrfToken?: string | null;
      };
      if (!res.ok || !data.ok) {
        if (data.retryAfterSeconds && data.retryAfterSeconds > 0) {
          setLockoutSec(data.retryAfterSeconds);
        }
        if (data.code === 'MFA_REQUIRED') {
          setNeedsMfaStep(true);
        }
        setErrorMsg(data.error || data.message || 'Verification failed.');
        return;
      }
      setPin('');
      setSecondFactorCode('');
      setAdminSessionState(true, data.csrfToken || null);
      showToast('Super Admin dashboard unlocked.');
      navigate('admin');
    } finally {
      setBusy(false);
    }
  }

  async function handlePasskeyVerify(isReset = false) {
    setErrorMsg(null);
    setBusy(true);
    try {
      const token = await getIdToken();
      if (!token) return;
      const optRes = await fetch('/api/admin/auth/passkey/auth-options', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Requested-With': 'OGSMarket',
        },
        body: JSON.stringify({ purpose: 'auth' }),
      });
      const optData = await optRes.json();
      if (!optRes.ok || !optData.options) {
        setErrorMsg(optData.error || 'Could not start passkey challenge.');
        return;
      }
      const assertion = await getBrowserPasskeyAssertion(optData.options);
      if (isReset) {
        await submitPinReset({
          passkeyChallengeId: optData.challengeId,
          passkeyAssertion: assertion,
        });
      } else {
        await submitPinVerify({
          passkeyChallengeId: optData.challengeId,
          passkeyAssertion: assertion,
        });
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Passkey verification failed.');
    } finally {
      setBusy(false);
    }
  }

  async function submitPinReset(extraPayload?: Record<string, unknown>) {
    setErrorMsg(null);
    setBusy(true);
    try {
      const token = await getIdToken();
      if (!token) {
        setErrorMsg('Fresh Google authentication required.');
        return;
      }
      const res = await fetch('/api/admin/auth/pin/reset', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Requested-With': 'OGSMarket',
        },
        body: JSON.stringify({
          newPin: pin,
          confirmPin,
          secondFactorCode: secondFactorCode.trim() || undefined,
          ...extraPayload,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        code?: string;
        csrfToken?: string | null;
      };
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error || 'Could not reset Super Admin PIN.');
        return;
      }
      setPin('');
      setConfirmPin('');
      setSecondFactorCode('');
      setAdminSessionState(true, data.csrfToken || null);
      showToast('Super Admin PIN reset cleanly. Previous sessions revoked.');
      navigate('admin');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col justify-between bg-light-surface-container-low">
      <header className="w-full max-w-[1360px] mx-auto px-gutter-md lg:px-gutter-xl py-gutter-md flex items-center justify-between gap-gutter-md">
        <button
          type="button"
          onClick={() => navigate('home')}
          className="flex items-center gap-gutter-sm cursor-pointer text-left"
        >
          <ResilientImage
            src={BRAND_LOGO_URL}
            alt="OGS Market monogram logo"
            className="w-10 h-10 rounded object-cover border border-light-outline-variant"
            fallbackIcon="storefront"
          />
          <div className="flex flex-col">
            <span className="font-headline text-title-lg text-light-on-surface tracking-tight">
              OGS Market
            </span>
            <span className="font-label text-label-sm text-light-on-surface-variant">
              Protected Super Admin Gateway
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate('home')}
          className="inline-flex items-center gap-gutter-xs px-3 py-2 rounded border border-light-outline-variant bg-light-surface text-light-on-surface hover:border-light-primary font-label text-label-md transition-colors cursor-pointer"
        >
          <span className="material-symbols-outlined text-title-md" aria-hidden="true">
            arrow_back
          </span>
          <span>Back to Storefront</span>
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center px-gutter-md py-gutter-lg">
        <div className="w-full max-w-md rounded-xl border border-light-outline-variant bg-light-surface shadow-sm p-gutter-lg sm:p-gutter-xl space-y-gutter-md">
          <div className="flex flex-col items-center text-center space-y-gutter-xs">
            <div className="w-12 h-12 rounded-full bg-light-surface-container text-light-primary flex items-center justify-center">
              <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
                {stage === 'pin_setup' ? 'pin' : stage === 'pin_reset' ? 'lock_reset' : 'shield_lock'}
              </span>
            </div>
            <h1 className="font-headline text-headline-md text-light-on-surface">
              {stage === 'pin_setup'
                ? 'Create Super Admin PIN'
                : stage === 'pin_unlock'
                  ? 'Enter Super Admin PIN'
                  : stage === 'pin_reset'
                    ? 'Reset Super Admin PIN'
                    : 'Administrator Sign In'}
            </h1>
            <p className="font-body text-body-sm text-light-on-surface-variant text-balance">
              {stage === 'pin_setup'
                ? 'Set a private 4-digit PIN to pair with your verified Google account. It is stored solely as a salted, peppered server hash.'
                : stage === 'pin_unlock'
                  ? 'Your Google identity is verified. Enter your private 4-digit PIN to unlock the administrator console.'
                  : stage === 'pin_reset'
                    ? 'Requires fresh Google authentication completed within the last 5 minutes and your second factor if enabled.'
                    : 'Protected by Google Sign-In, a private 4-digit PIN, and optional Authenticator App / Passkey MFA.'}
            </p>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-md bg-light-error-container text-light-on-error-container px-3 py-2.5 font-body text-body-sm"
            >
              {errorMsg}
            </div>
          )}

          {stage === 'loading' && (
            <div className="rounded-md bg-light-surface-container-low border border-light-outline-variant p-gutter-md text-center space-y-1">
              <p className="font-label text-label-md text-light-primary">
                Checking Administrator Security State...
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Validating Firebase ID token and server session cookie.
              </p>
            </div>
          )}

          {stage === 'google_signin' && (
            <div className="space-y-gutter-md">
              <button
                type="button"
                disabled={busy}
                onClick={handleGoogleReauthOrSignIn}
                className="w-full inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-3 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container transition-colors cursor-pointer disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                  admin_panel_settings
                </span>
                <span className="font-label text-label-lg">
                  {busy ? 'Authenticating...' : 'Sign In with Google'}
                </span>
              </button>
              <p className="font-body text-body-sm text-light-on-surface-variant text-center">
                Only the authorised Super Administrator Google account can proceed to the PIN and MFA step.
              </p>
            </div>
          )}

          {(stage === 'denied' || stage === 'error') && (
            <div className="space-y-gutter-sm">
              <button
                type="button"
                disabled={busy}
                onClick={handleGoogleReauthOrSignIn}
                className="w-full py-2.5 px-gutter-lg rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container cursor-pointer disabled:opacity-50"
              >
                Switch to Authorised Google Account
              </button>
              <button
                type="button"
                onClick={() => navigate('account')}
                className="w-full py-2.5 px-gutter-lg rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-label text-label-md hover:bg-light-surface-container-low cursor-pointer"
              >
                Open Customer Account
              </button>
              {user && (
                <button
                  type="button"
                  onClick={signOutUser}
                  className="w-full py-2 text-light-on-surface-variant hover:text-light-primary font-label text-label-md cursor-pointer"
                >
                  Sign Out
                </button>
              )}
            </div>
          )}

          {stage === 'pin_setup' && statusData && (
            <form onSubmit={handleSetupPin} className="space-y-3">
              <div className="rounded-md bg-light-surface-container-low border border-light-outline-variant px-3 py-2 flex items-center justify-between gap-2 text-body-sm font-body">
                <span className="truncate text-light-on-surface">{user?.email}</span>
                <span className="px-2 py-0.5 rounded-full bg-success-container text-on-success-container font-label text-label-sm shrink-0">
                  {statusData.identitySource === 'custom_claim' ? 'Claim Verified' : 'Google Verified'}
                </span>
              </div>

              {!statusData.freshGoogleAuth && (
                <div className="rounded-md bg-warning-container text-on-warning-container px-3 py-2.5 space-y-2 text-body-sm font-body">
                  <p>For your security, please re-confirm your Google sign-in (must be within the last 5 minutes) before setting your PIN.</p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleGoogleReauthOrSignIn}
                    className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
                  >
                    Re-confirm with Google
                  </button>
                </div>
              )}

              <div>
                <label htmlFor="admin-pin-new" className="block font-label text-label-sm mb-1">
                  New 4-Digit PIN
                </label>
                <input
                  id="admin-pin-new"
                  type="password"
                  inputMode="numeric"
                  pattern="\d{4}"
                  maxLength={4}
                  autoComplete="new-password"
                  required
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="••••"
                  className="w-full text-center tracking-[0.6em] font-mono text-headline-sm rounded border border-light-outline-variant bg-light-surface px-3 py-2.5 focus:border-light-primary focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="admin-pin-confirm" className="block font-label text-label-sm mb-1">
                  Confirm 4-Digit PIN
                </label>
                <input
                  id="admin-pin-confirm"
                  type="password"
                  inputMode="numeric"
                  pattern="\d{4}"
                  maxLength={4}
                  autoComplete="new-password"
                  required
                  value={confirmPin}
                  onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="••••"
                  className="w-full text-center tracking-[0.6em] font-mono text-headline-sm rounded border border-light-outline-variant bg-light-surface px-3 py-2.5 focus:border-light-primary focus:outline-none"
                />
              </div>

              <label className="flex items-center gap-2 font-body text-body-sm text-light-on-surface cursor-pointer">
                <input
                  type="checkbox"
                  checked={trustDevice}
                  onChange={(e) => setTrustDevice(e.target.checked)}
                />
                <span>Trust this device for 30 days (skip MFA on future unlocks)</span>
              </label>

              <button
                type="submit"
                disabled={busy || !statusData.freshGoogleAuth || pin.length !== 4 || confirmPin.length !== 4}
                className="w-full py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container disabled:opacity-50 cursor-pointer"
              >
                {busy ? 'Securing PIN...' : 'Save PIN & Open Dashboard'}
              </button>
              <button
                type="button"
                onClick={signOutUser}
                className="w-full py-1.5 text-light-on-surface-variant hover:text-light-primary font-label text-label-sm cursor-pointer"
              >
                Sign Out
              </button>
            </form>
          )}

          {stage === 'pin_unlock' && statusData && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitPinVerify();
              }}
              className="space-y-3"
            >
              <div className="rounded-md bg-light-surface-container-low border border-light-outline-variant px-3 py-2 flex items-center justify-between gap-2 text-body-sm font-body">
                <span className="truncate text-light-on-surface">{user?.email}</span>
                <span className="px-2 py-0.5 rounded-full bg-light-surface-container text-light-primary font-label text-label-sm shrink-0">
                  {statusData.trustedDeviceActive ? 'Trusted Device' : 'Step 2 of 2'}
                </span>
              </div>

              <div>
                <label htmlFor="admin-pin-verify" className="block font-label text-label-sm mb-1">
                  4-Digit Super Admin PIN
                </label>
                <input
                  id="admin-pin-verify"
                  type="password"
                  inputMode="numeric"
                  pattern="\d{4}"
                  maxLength={4}
                  autoComplete="current-password"
                  required
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="••••"
                  className="w-full text-center tracking-[0.6em] font-mono text-headline-sm rounded border border-light-outline-variant bg-light-surface px-3 py-2.5 focus:border-light-primary focus:outline-none"
                />
              </div>

              {needsMfaStep && (
                <div className="p-3 rounded border border-light-primary/30 bg-light-surface-container-low space-y-2">
                  <p className="font-label text-label-sm text-light-primary">
                    New / Unrecognised Device — Second Factor Required
                  </p>
                  <input
                    type="text"
                    value={secondFactorCode}
                    onChange={(e) => setSecondFactorCode(e.target.value.trim())}
                    placeholder="6-digit Authenticator code or Recovery code"
                    className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-mono text-body-sm"
                  />
                  {statusData.passkeyCount > 0 && isWebAuthnSupported() && (
                    <button
                      type="button"
                      disabled={busy || pin.length !== 4 || lockoutSec > 0}
                      onClick={() => handlePasskeyVerify(false)}
                      className="w-full py-2 rounded border border-light-primary text-light-primary font-label text-label-sm hover:bg-light-surface cursor-pointer disabled:opacity-50"
                    >
                      Verify Using Enrolled Passkey Instead
                    </button>
                  )}
                </div>
              )}

              {!statusData.trustedDeviceActive && (
                <div className="space-y-1.5">
                  <label className="flex items-center gap-2 font-body text-body-sm text-light-on-surface cursor-pointer">
                    <input
                      type="checkbox"
                      checked={trustDevice}
                      onChange={(e) => setTrustDevice(e.target.checked)}
                    />
                    <span>Trust this device for 30 days</span>
                  </label>
                  {trustDevice && (
                    <input
                      type="text"
                      value={deviceLabel}
                      onChange={(e) => setDeviceLabel(e.target.value)}
                      placeholder="Optional device label (e.g., Daniel's Laptop)"
                      className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-1.5 font-body text-body-sm"
                    />
                  )}
                </div>
              )}

              <button
                type="submit"
                disabled={busy || lockoutSec > 0 || pin.length !== 4}
                className="w-full py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container disabled:opacity-50 cursor-pointer"
              >
                {lockoutSec > 0
                  ? `Locked (${lockoutSec}s)`
                  : busy
                    ? 'Verifying...'
                    : 'Unlock Admin Dashboard'}
              </button>

              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setPin('');
                    setConfirmPin('');
                    setStage('pin_reset');
                  }}
                  className="font-label text-label-sm text-light-primary hover:underline cursor-pointer"
                >
                  Forgot / Reset PIN?
                </button>
                <button
                  type="button"
                  onClick={signOutUser}
                  className="font-label text-label-sm text-light-on-surface-variant hover:text-light-primary cursor-pointer"
                >
                  Sign Out
                </button>
              </div>
            </form>
          )}

          {stage === 'pin_reset' && statusData && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitPinReset();
              }}
              className="space-y-3"
            >
              {!statusData.freshGoogleAuth && (
                <div className="rounded-md bg-warning-container text-on-warning-container px-3 py-2.5 space-y-2 text-body-sm font-body">
                  <p>Fresh Google sign-in (within 5 minutes) is required before resetting your PIN.</p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleGoogleReauthOrSignIn}
                    className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
                  >
                    Re-authenticate with Google
                  </button>
                </div>
              )}

              <div>
                <label className="block font-label text-label-sm mb-1">New 4-Digit PIN</label>
                <input
                  type="password"
                  inputMode="numeric"
                  pattern="\d{4}"
                  maxLength={4}
                  autoComplete="new-password"
                  required
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="••••"
                  className="w-full text-center tracking-[0.6em] font-mono text-headline-sm rounded border border-light-outline-variant bg-light-surface px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-label text-label-sm mb-1">Confirm New PIN</label>
                <input
                  type="password"
                  inputMode="numeric"
                  pattern="\d{4}"
                  maxLength={4}
                  autoComplete="new-password"
                  required
                  value={confirmPin}
                  onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="••••"
                  className="w-full text-center tracking-[0.6em] font-mono text-headline-sm rounded border border-light-outline-variant bg-light-surface px-3 py-2"
                />
              </div>

              {statusData.mfaEnrolled && (
                <div className="space-y-2">
                  <label className="block font-label text-label-sm">
                    Authenticator App Code or Recovery Code
                  </label>
                  <input
                    type="text"
                    value={secondFactorCode}
                    onChange={(e) => setSecondFactorCode(e.target.value.trim())}
                    placeholder="6-digit code or XXXX-XXXX"
                    className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-mono text-body-sm"
                  />
                  {statusData.passkeyCount > 0 && isWebAuthnSupported() && (
                    <button
                      type="button"
                      disabled={busy || !statusData.freshGoogleAuth || pin.length !== 4 || pin !== confirmPin}
                      onClick={() => handlePasskeyVerify(true)}
                      className="w-full py-2 rounded border border-light-primary text-light-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
                    >
                      Confirm Reset with Passkey
                    </button>
                  )}
                </div>
              )}

              <button
                type="submit"
                disabled={busy || !statusData.freshGoogleAuth || pin.length !== 4 || pin !== confirmPin}
                className="w-full py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg disabled:opacity-50 cursor-pointer"
              >
                {busy ? 'Resetting PIN...' : 'Reset PIN & Revoke Old Sessions'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setStage('pin_unlock');
                }}
                className="w-full py-1.5 text-light-on-surface-variant hover:text-light-primary font-label text-label-sm cursor-pointer"
              >
                Cancel &amp; Return to PIN Entry
              </button>
            </form>
          )}
        </div>
      </main>

      <footer className="w-full max-w-[1360px] mx-auto px-gutter-md lg:px-gutter-xl py-gutter-md flex flex-wrap items-center justify-between gap-gutter-sm font-body text-body-sm text-light-on-surface-variant">
        <span>© 2026 OGS Market. Multi-layer server-enforced administrator security.</span>
        <div className="flex items-center gap-gutter-md">
          <button type="button" onClick={() => navigate('home')} className="hover:text-light-primary cursor-pointer">
            Marketplace
          </button>
          <button type="button" onClick={() => navigate('auth')} className="hover:text-light-primary cursor-pointer">
            Customer Sign In
          </button>
        </div>
      </footer>
    </div>
  );
}
