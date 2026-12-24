import { useCallback, useEffect, useState } from 'react';
import { BRAND_LOGO_URL } from '../data/catalog';
import { useStore } from '../context/StoreContext';
import { ResilientImage } from './ResilientImage';

interface AdminGoogleSessionPayload {
  ok?: boolean;
  authMode?: string;
  sessionVerified?: boolean;
  sessionId?: string | null;
  csrfToken?: string | null;
  code?: string;
  error?: string;
  message?: string;
  reason?: string;
}

type Stage = 'loading' | 'google_signin' | 'denied' | 'error';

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
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const establishGoogleAdminSession = useCallback(async () => {
    if (!authReady) return;
    if (!user) {
      setAdminSessionState(false, null);
      setErrorMsg(null);
      setStage('google_signin');
      return;
    }

    setStage('loading');
    setErrorMsg(null);

    let token: string | null = null;
    try {
      token = await user.getIdToken(true);
    } catch {
      token = await getIdToken();
    }
    if (!token) {
      setAdminSessionState(false, null);
      setStage('denied');
      setErrorMsg('Unable to obtain a valid Google Firebase ID token.');
      return;
    }

    try {
      const res = await fetch('/api/admin/auth/google/session', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Requested-With': 'OGSMarket',
        },
        body: '{}',
      });

      const contentType = res.headers.get('content-type') || '';
      const rawText = await res.text();
      let data: AdminGoogleSessionPayload | null = null;
      if (contentType.includes('application/json') || rawText.trim().startsWith('{')) {
        try {
          data = JSON.parse(rawText) as AdminGoogleSessionPayload;
        } catch {
          data = null;
        }
      }

      if (res.status === 403 || data?.code === 'FORBIDDEN_ADMIN_IDENTITY') {
        setAdminSessionState(false, null);
        setStage('denied');
        setErrorMsg(
          data?.message ||
            data?.error ||
            'This Google account is not authorised to access the OGS Market Super Admin Console.',
        );
        return;
      }

      if (!res.ok || !data?.ok || !data?.sessionVerified) {
        setAdminSessionState(false, null);
        setStage('error');
        setErrorMsg(
          data?.error ||
            data?.message ||
            data?.reason ||
            'Server-side administrator verification could not be completed. Please try again.',
        );
        return;
      }

      setAdminSessionState(true, data.csrfToken || null);
      showToast('Super Admin Google session verified.');
      navigate('admin');
    } catch {
      setAdminSessionState(false, null);
      setStage('error');
      setErrorMsg('Network error verifying administrator identity. Please try again.');
    }
  }, [authReady, user, getIdToken, navigate, setAdminSessionState, showToast]);

  useEffect(() => {
    void establishGoogleAdminSession();
  }, [establishGoogleAdminSession]);

  async function handleGoogleSignIn() {
    setBusy(true);
    setErrorMsg(null);
    try {
      const result = await signInWithGoogle(true);
      if (!result.ok) {
        setErrorMsg(result.error || 'Google sign-in was cancelled or failed.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSwitchAccount() {
    setBusy(true);
    setErrorMsg(null);
    try {
      await signOutUser();
      setAdminSessionState(false, null);
      setStage('google_signin');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-[calc(100vh-80px)] flex items-center justify-center bg-light-surface-container-low px-gutter-md py-gutter-xl">
      <div className="w-full max-w-md rounded-xl border border-light-outline-variant bg-light-surface p-gutter-xl shadow-lg space-y-gutter-lg">
        <div className="flex flex-col items-center text-center space-y-3">
          <div className="h-12 w-12 rounded-xl overflow-hidden border border-light-outline-variant bg-light-surface-container-low flex items-center justify-center">
            <ResilientImage
              src={BRAND_LOGO_URL}
              alt="OGS Market"
              className="h-full w-full object-contain"
            />
          </div>
          <div className="space-y-1">
            <p className="font-label text-label-sm uppercase tracking-widest text-light-primary">
              Super Admin Access
            </p>
            <h1 className="font-headline text-headline-md text-light-on-surface">
              {stage === 'denied'
                ? 'Access Denied'
                : stage === 'loading'
                  ? 'Verifying Google Identity'
                  : 'Administrator Sign In'}
            </h1>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Protected by server-side Google identity verification, authorised email restriction, and secure HttpOnly sessions.
            </p>
          </div>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border border-light-error/30 bg-light-error-container/60 px-gutter-md py-gutter-sm font-body text-body-sm text-light-on-error-container"
          >
            {errorMsg}
          </div>
        )}

        {stage === 'loading' && (
          <div className="py-6 flex flex-col items-center gap-3 text-light-on-surface-variant">
            <div className="h-7 w-7 rounded-full border-2 border-light-primary border-t-transparent animate-spin" />
            <p className="font-body text-body-sm">
              Confirming your authorised Google account with the server...
            </p>
          </div>
        )}

        {stage === 'google_signin' && (
          <div className="space-y-gutter-md">
            <button
              type="button"
              disabled={busy}
              onClick={handleGoogleSignIn}
              className="w-full h-11 rounded-lg bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container hover:text-light-on-primary-container transition-colors disabled:opacity-60 cursor-pointer"
            >
              {busy ? 'Opening Google Sign-In...' : 'Sign in with Google'}
            </button>
            <button
              type="button"
              onClick={() => navigate('home')}
              className="w-full h-10 rounded-lg border border-light-outline-variant text-light-on-surface-variant font-label text-label-sm hover:border-light-primary hover:text-light-on-surface cursor-pointer"
            >
              Return to Marketplace
            </button>
          </div>
        )}

        {stage === 'denied' && (
          <div className="space-y-3">
            {user?.email && (
              <p className="text-center font-body text-body-sm text-light-on-surface-variant">
                Signed in as <strong className="text-light-on-surface">{user.email}</strong>
              </p>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={handleSwitchAccount}
              className="w-full h-11 rounded-lg bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container cursor-pointer"
            >
              Switch Google Account
            </button>
            <button
              type="button"
              onClick={() => navigate('home')}
              className="w-full h-10 rounded-lg border border-light-outline-variant text-light-on-surface-variant font-label text-label-sm cursor-pointer"
            >
              Return to Marketplace
            </button>
          </div>
        )}

        {stage === 'error' && (
          <div className="space-y-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => void establishGoogleAdminSession()}
              className="w-full h-11 rounded-lg bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container cursor-pointer"
            >
              Retry Verification
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleSwitchAccount}
              className="w-full h-10 rounded-lg border border-light-outline-variant text-light-on-surface font-label text-label-sm cursor-pointer"
            >
              Sign Out &amp; Switch Account
            </button>
          </div>
        )}
      </div>
    </main>
  );
}
