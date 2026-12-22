import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import {
  confirmPasswordReset,
  signInWithEmailAndPassword,
  signOut,
  verifyPasswordResetCode,
} from 'firebase/auth';
import { auth } from '../lib/firebase';
import { useStore } from '../context/StoreContext';

type ResetPhase = 'verifying' | 'ready' | 'invalid' | 'done';

function passwordScore(pw: string): number {
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (/[A-Z]/.test(pw)) score += 1;
  if (/[a-z]/.test(pw)) score += 1;
  if (/\d/.test(pw)) score += 1;
  if (/[^A-Za-z0-9]/.test(pw)) score += 1;
  return score;
}

export function ResetPasswordView() {
  const { navigate, clearCustomerSessionState, showToast } = useStore();
  const [phase, setPhase] = useState<ResetPhase>('verifying');
  const [oobCode, setOobCode] = useState('');
  const [accountEmail, setAccountEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revokedOldSessions, setRevokedOldSessions] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = (params.get('oobCode') || '').trim();
    const mode = (params.get('mode') || '').trim();
    if (!code || (mode && mode !== 'resetPassword')) {
      setPhase('invalid');
      setError('This password reset link is missing or malformed. Please request a new reset link.');
      return;
    }
    setOobCode(code);
    verifyPasswordResetCode(auth, code)
      .then((email) => {
        setAccountEmail(email);
        setPhase('ready');
      })
      .catch(() => {
        setPhase('invalid');
        setError('This password reset link has expired or has already been used. Please request a new link from Sign In.');
      });
  }, []);

  const score = passwordScore(newPassword);
  const strengthLabel =
    newPassword.length === 0
      ? ''
      : score <= 2
        ? 'Weak'
        : score === 3
          ? 'Fair'
          : score === 4
            ? 'Strong'
            : 'Very Strong';

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 8) {
      setError('Choose a password with at least 8 characters.');
      return;
    }
    if (score < 3) {
      setError('Use a stronger password combining uppercase letters, lowercase letters, and numbers.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setBusy(true);
    try {
      await confirmPasswordReset(auth, oobCode, newPassword);

      // Briefly obtain a verified Firebase ID token using the new password so the backend
      // can safely revoke every older session and refresh token without unauthenticated DoS risk.
      try {
        if (accountEmail) {
          const cred = await signInWithEmailAndPassword(auth, accountEmail, newPassword);
          const idToken = await cred.user.getIdToken(true);
          const revRes = await fetch('/api/customer/auth/password-reset-completed', {
            method: 'POST',
            credentials: 'include',
            headers: {
              Authorization: `Bearer ${idToken}`,
              'X-Requested-With': 'OGSMarket',
            },
          });
          if (revRes.ok) {
            setRevokedOldSessions(true);
          }
          await signOut(auth);
        }
      } catch {
        // Password itself is already reset; customer can sign in directly
        await signOut(auth).catch(() => undefined);
      }

      clearCustomerSessionState();
      // Remove oobCode from the address bar so it cannot be re-read or leaked in referrers
      try {
        window.history.replaceState({}, document.title, `${window.location.pathname}#/auth`);
      } catch {
        // ignore
      }
      setPhase('done');
      showToast('Password updated successfully');
    } catch {
      setError('This reset link expired or could not be used. Please request a fresh password reset link.');
      setPhase('invalid');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-light-surface-container-low flex items-center justify-center px-gutter-md py-gutter-xl">
      <div className="w-full max-w-md bg-light-surface-container-lowest rounded-xl shadow-sm p-gutter-xl border border-light-outline-variant/40">
        <div className="flex items-center gap-gutter-sm mb-gutter-lg">
          <div className="w-10 h-10 rounded-lg bg-light-primary text-light-on-primary flex items-center justify-center">
            <span className="material-symbols-outlined text-title-lg" aria-hidden="true">
              lock_reset
            </span>
          </div>
          <div>
            <p className="font-label text-label-sm uppercase tracking-wider text-light-primary">
              OGS Market Security
            </p>
            <h1 className="font-display text-headline-sm text-light-on-surface">
              Reset Your Password
            </h1>
          </div>
        </div>

        {phase === 'verifying' && (
          <div className="py-gutter-lg text-center">
            <span
              className="material-symbols-outlined text-display-sm text-light-primary animate-spin"
              aria-hidden="true"
            >
              progress_activity
            </span>
            <p className="font-body text-body-md text-light-on-surface-variant mt-gutter-sm">
              Checking your password reset link...
            </p>
          </div>
        )}

        {phase === 'invalid' && (
          <div className="space-y-gutter-md">
            <div className="rounded-lg bg-light-error-container text-light-on-error-container px-gutter-md py-gutter-sm font-body text-body-sm">
              {error || 'This password reset link is invalid or expired.'}
            </div>
            <button
              type="button"
              onClick={() => {
                try {
                  window.history.replaceState({}, document.title, `${window.location.pathname}#/auth`);
                } catch {
                  // ignore
                }
                navigate('auth');
              }}
              className="w-full py-3 rounded-lg bg-light-primary text-light-on-primary font-label text-label-lg hover:opacity-95 transition"
            >
              Return to Sign In
            </button>
          </div>
        )}

        {phase === 'ready' && (
          <form onSubmit={handleSubmit} className="space-y-gutter-md">
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Setting a new password for{' '}
              <span className="font-label text-light-on-surface">{accountEmail}</span>.
            </p>

            {error && (
              <div className="rounded-lg bg-light-error-container text-light-on-error-container px-gutter-md py-gutter-sm font-body text-body-sm">
                {error}
              </div>
            )}

            <div>
              <label className="block font-label text-label-md text-light-on-surface mb-1">
                New Password
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  placeholder="Minimum 8 characters"
                  className="w-full px-3.5 py-2.5 pr-11 rounded-lg bg-light-surface-container-low border border-light-outline-variant text-light-on-surface font-body text-body-md focus:outline-none focus:ring-2 focus:ring-light-primary"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-light-on-surface-variant"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                    {showPassword ? 'visibility_off' : 'visibility'}
                  </span>
                </button>
              </div>
              {strengthLabel && (
                <div className="mt-2">
                  <div className="h-1.5 w-full rounded-full bg-light-surface-container-high overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        score <= 2
                          ? 'bg-red-500 w-1/3'
                          : score === 3
                            ? 'bg-amber-500 w-2/3'
                            : 'bg-light-primary w-full'
                      }`}
                    />
                  </div>
                  <p className="font-label text-label-sm text-light-on-surface-variant mt-1">
                    Password strength: {strengthLabel}
                  </p>
                </div>
              )}
            </div>

            <div>
              <label className="block font-label text-label-md text-light-on-surface mb-1">
                Confirm New Password
              </label>
              <input
                type={showPassword ? 'text' : 'password'}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                autoComplete="new-password"
                placeholder="Re-enter your new password"
                className="w-full px-3.5 py-2.5 rounded-lg bg-light-surface-container-low border border-light-outline-variant text-light-on-surface font-body text-body-md focus:outline-none focus:ring-2 focus:ring-light-primary"
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full py-3 rounded-lg bg-light-primary text-light-on-primary font-label text-label-lg hover:opacity-95 disabled:opacity-60 transition"
            >
              {busy ? 'Updating password...' : 'Save New Password'}
            </button>
          </form>
        )}

        {phase === 'done' && (
          <div className="space-y-gutter-md text-center">
            <span
              className="material-symbols-outlined text-display-sm text-light-primary"
              aria-hidden="true"
            >
              verified_user
            </span>
            <h2 className="font-display text-title-lg text-light-on-surface">
              Password Updated
            </h2>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              {revokedOldSessions
                ? 'Your new password is saved and all previous active sessions have been signed out for safety.'
                : 'Your new password is saved. Please sign in again on your devices to stay secure.'}
            </p>
            <button
              type="button"
              onClick={() => navigate('auth')}
              className="w-full py-3 rounded-lg bg-light-primary text-light-on-primary font-label text-label-lg hover:opacity-95 transition"
            >
              Sign In With New Password
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
