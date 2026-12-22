import { useState } from 'react';
import type { FormEvent } from 'react';
import { useStore } from '../context/StoreContext';

export function CustomerSecuritySection() {
  const {
    user,
    profilePhone,
    customerSecurity,
    customerFetch,
    refreshCustomerSecurity,
    resendVerificationEmail,
    refreshAuthSession,
    sendPasswordReset,
    signOutUser,
    showToast,
  } = useStore();

  const [pinMode, setPinMode] = useState<'none' | 'create' | 'verify' | 'reset'>('none');
  const [pinInput, setPinInput] = useState('');
  const [confirmPinInput, setConfirmPinInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [showRecoveryForm, setShowRecoveryForm] = useState(false);
  const [recoveryType, setRecoveryType] = useState<'lost_phone' | 'device_replacement' | 'compromise'>('lost_phone');
  const [recoveryNote, setRecoveryNote] = useState('');

  const handlePinSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    setBusy(true);
    try {
      let endpoint = '/api/customer/auth/pin/verify';
      let payload: Record<string, string> = { pin: pinInput };
      if (pinMode === 'create') {
        endpoint = '/api/customer/auth/pin/setup';
        payload = { pin: pinInput, confirmPin: confirmPinInput };
      } else if (pinMode === 'reset') {
        endpoint = '/api/customer/auth/pin/reset';
        payload = { newPin: pinInput, confirmPin: confirmPinInput };
      }
      const res = await customerFetch(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      if (!res.ok) {
        setStatusMsg({
          kind: 'err',
          text:
            data.code === 'REAUTH_REQUIRED'
              ? 'For your security, please sign out and sign in again (within 5 minutes) before setting or resetting your PIN.'
              : data.error || 'Could not update your security PIN.',
        });
        await refreshCustomerSecurity();
        return;
      }
      setPinInput('');
      setConfirmPinInput('');
      setPinMode('none');
      setStatusMsg({
        kind: 'ok',
        text:
          pinMode === 'create'
            ? 'Your 4-digit customer security PIN is now active.'
            : pinMode === 'reset'
              ? 'Your 4-digit customer security PIN has been reset.'
              : 'PIN verified for this session.',
      });
      await refreshCustomerSecurity();
    } catch {
      setStatusMsg({ kind: 'err', text: 'Network error communicating with security service.' });
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeOthers = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await customerFetch('/api/customer/auth/session/revoke-others', {
        method: 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as { revokedCount?: number; error?: string };
      if (!res.ok) {
        setStatusMsg({ kind: 'err', text: data.error || 'Could not revoke other sessions.' });
      } else {
        setStatusMsg({
          kind: 'ok',
          text: `Signed out ${data.revokedCount ?? 0} other active session(s).`,
        });
        await refreshCustomerSecurity();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeAll = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await customerFetch('/api/customer/auth/session/revoke-all', {
        method: 'POST',
      });
      if (!res.ok) {
        setStatusMsg({ kind: 'err', text: 'Could not revoke sessions right now.' });
        return;
      }
      showToast('All devices signed out. Please sign in again.');
      await signOutUser();
    } finally {
      setBusy(false);
    }
  };

  const handlePasswordReset = async () => {
    if (!user?.email) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const result = await sendPasswordReset(user.email);
      if (result.ok) {
        setStatusMsg({
          kind: 'ok',
          text: result.message || 'If an account exists for that email, a reset link has been sent.',
        });
      } else {
        setStatusMsg({ kind: 'err', text: result.error || 'Could not send reset email.' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRecoverySubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user?.email) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await customerFetch('/api/customer/auth/recovery-request', {
        method: 'POST',
        body: JSON.stringify({
          type: recoveryType,
          email: user.email,
          note: recoveryNote,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        referenceId?: string;
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        setStatusMsg({ kind: 'err', text: data.error || 'Could not submit recovery request.' });
        return;
      }
      setRecoveryNote('');
      setShowRecoveryForm(false);
      setStatusMsg({
        kind: 'ok',
        text: `${data.message || 'Recovery request submitted.'} Reference: ${data.referenceId || 'Logged'}`,
      });
    } finally {
      setBusy(false);
    }
  };

  const emailVerified = Boolean(user?.emailVerified);
  const phoneVerified = customerSecurity.phoneVerified;

  return (
    <div className="space-y-gutter-md">
      {statusMsg && (
        <div
          className={`rounded-lg px-gutter-md py-gutter-sm font-body text-body-sm ${
            statusMsg.kind === 'ok'
              ? 'bg-light-primary-container/50 text-light-on-primary-container'
              : 'bg-light-error-container text-light-on-error-container'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      {/* Email & Phone Verification Status (Truthful Live State) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
        <div className="p-gutter-md rounded-xl bg-light-surface-container-low border border-light-outline-variant/40">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="font-label text-label-md text-light-on-surface">Email Verification</p>
              <p className="font-body text-body-sm text-light-on-surface-variant mt-0.5 break-all">
                {user?.email || 'Not signed in'}
              </p>
            </div>
            <span
              className={`font-label text-label-sm px-2.5 py-0.5 rounded-full whitespace-nowrap ${
                emailVerified
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-amber-100 text-amber-900'
              }`}
            >
              {emailVerified ? 'Verified' : 'Unverified'}
            </span>
          </div>
          {!emailVerified && (
            <div className="mt-gutter-sm flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => resendVerificationEmail()}
                className="px-3 py-1.5 rounded-md bg-light-primary text-light-on-primary font-label text-label-sm"
              >
                Resend Verification Email
              </button>
              <button
                type="button"
                onClick={() => refreshAuthSession()}
                className="px-3 py-1.5 rounded-md border border-light-outline-variant font-label text-label-sm text-light-on-surface"
              >
                I Verified My Email
              </button>
            </div>
          )}
        </div>

        <div className="p-gutter-md rounded-xl bg-light-surface-container-low border border-light-outline-variant/40">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="font-label text-label-md text-light-on-surface">Phone Verification</p>
              <p className="font-body text-body-sm text-light-on-surface-variant mt-0.5">
                {profilePhone || customerSecurity.phoneMasked || 'No phone number saved'}
              </p>
            </div>
            <span
              className={`font-label text-label-sm px-2.5 py-0.5 rounded-full whitespace-nowrap ${
                phoneVerified
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-amber-100 text-amber-900'
              }`}
            >
              {phoneVerified ? 'SMS Verified' : 'Not Verified'}
            </span>
          </div>
          {!phoneVerified && (
            <p className="font-body text-label-sm text-light-on-surface-variant mt-2">
              Phone numbers are not treated as verified proof of ownership until SMS verification (Firebase Phone Auth) is enabled and completed.
            </p>
          )}
        </div>
      </div>

      {/* Customer 4-Digit Security PIN (Secondary Factor) */}
      <div className="p-gutter-md rounded-xl bg-light-surface-container-low border border-light-outline-variant/40 space-y-gutter-sm">
        <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
          <div>
            <p className="font-label text-label-md text-light-on-surface flex items-center gap-2">
              <span className="material-symbols-outlined text-title-md text-light-primary" aria-hidden="true">
                pin
              </span>
              4-Digit Customer Security PIN
            </p>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Optional secondary protection stored as a salted server-side hash (never in your browser). Separate from administrator security.
            </p>
          </div>
          <span
            className={`font-label text-label-sm px-2.5 py-0.5 rounded-full ${
              customerSecurity.pinConfigured
                ? customerSecurity.pinVerified
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-blue-100 text-blue-900'
                : 'bg-light-surface-container-high text-light-on-surface-variant'
            }`}
          >
            {customerSecurity.pinConfigured
              ? customerSecurity.pinVerified
                ? 'Active & Unlocked'
                : 'Configured (Locked)'
              : 'Not Set Up'}
          </span>
        </div>

        {customerSecurity.pinLockout.locked && (
          <div className="rounded-md bg-light-error-container text-light-on-error-container px-3 py-2 font-body text-body-sm">
            PIN entry temporarily locked after repeated failed attempts. Retry in{' '}
            {customerSecurity.pinLockout.retryAfterSeconds}s.
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {!customerSecurity.pinConfigured ? (
            <button
              type="button"
              onClick={() => {
                setPinMode(pinMode === 'create' ? 'none' : 'create');
                setPinInput('');
                setConfirmPinInput('');
                setStatusMsg(null);
              }}
              className="px-3.5 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-label-sm"
            >
              Create 4-Digit PIN
            </button>
          ) : (
            <>
              {!customerSecurity.pinVerified && (
                <button
                  type="button"
                  onClick={() => {
                    setPinMode(pinMode === 'verify' ? 'none' : 'verify');
                    setPinInput('');
                    setStatusMsg(null);
                  }}
                  className="px-3.5 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-label-sm"
                >
                  Unlock With PIN
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setPinMode(pinMode === 'reset' ? 'none' : 'reset');
                  setPinInput('');
                  setConfirmPinInput('');
                  setStatusMsg(null);
                }}
                className="px-3.5 py-2 rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface"
              >
                Reset PIN (Fresh Sign-In Required)
              </button>
            </>
          )}
        </div>

        {pinMode !== 'none' && (
          <form onSubmit={handlePinSubmit} className="pt-2 flex flex-wrap items-end gap-3">
            <div>
              <label className="block font-label text-label-sm text-light-on-surface mb-1">
                {pinMode === 'verify' ? 'Enter 4-Digit PIN' : 'New 4-Digit PIN'}
              </label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={4}
                pattern="\d{4}"
                required
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="••••"
                className="w-28 px-3 py-2 rounded-lg bg-light-surface-container-lowest border border-light-outline-variant text-center tracking-[0.4em] font-label text-title-md focus:outline-none focus:ring-2 focus:ring-light-primary"
              />
            </div>
            {(pinMode === 'create' || pinMode === 'reset') && (
              <div>
                <label className="block font-label text-label-sm text-light-on-surface mb-1">
                  Confirm PIN
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  pattern="\d{4}"
                  required
                  value={confirmPinInput}
                  onChange={(e) => setConfirmPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="••••"
                  className="w-28 px-3 py-2 rounded-lg bg-light-surface-container-lowest border border-light-outline-variant text-center tracking-[0.4em] font-label text-title-md focus:outline-none focus:ring-2 focus:ring-light-primary"
                />
              </div>
            )}
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-label-sm disabled:opacity-60"
            >
              {busy ? 'Saving...' : pinMode === 'verify' ? 'Verify' : 'Save PIN'}
            </button>
            <button
              type="button"
              onClick={() => setPinMode('none')}
              className="px-3 py-2 rounded-lg font-label text-label-sm text-light-on-surface-variant"
            >
              Cancel
            </button>
          </form>
        )}
      </div>

      {/* Trusted Device & Session Security */}
      <div className="p-gutter-md rounded-xl bg-light-surface-container-low border border-light-outline-variant/40 space-y-gutter-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="font-label text-label-md text-light-on-surface flex items-center gap-2">
              <span className="material-symbols-outlined text-title-md text-light-primary" aria-hidden="true">
                devices
              </span>
              Trusted Device &amp; Active Session
            </p>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              By default, one trusted device session is active per account (4h idle / 24h max).
            </p>
          </div>
          <span
            className={`font-label text-label-sm px-2.5 py-0.5 rounded-full ${
              customerSecurity.sessionActive
                ? 'bg-emerald-100 text-emerald-800'
                : 'bg-amber-100 text-amber-900'
            }`}
          >
            {customerSecurity.sessionActive ? 'Session Protected' : 'Not Registered'}
          </span>
        </div>

        {customerSecurity.activeDevice && (
          <div className="rounded-lg bg-light-surface-container-lowest p-3 border border-light-outline-variant/40 text-body-sm font-body text-light-on-surface-variant">
            <p className="font-label text-light-on-surface">
              Current Device: {customerSecurity.activeDevice.label}
            </p>
            <p className="mt-0.5">
              {customerSecurity.activeDevice.userAgentSummary} · IP {customerSecurity.activeDevice.ipMasked}
            </p>
            {customerSecurity.sessionExpiresAt && (
              <p className="mt-0.5 text-label-sm">
                Idle expiry: {new Date(customerSecurity.sessionExpiresAt).toLocaleString()}
              </p>
            )}
          </div>
        )}

        <p className="font-body text-label-sm text-light-on-surface-variant">
          Note: Websites cannot read permanent hardware serial numbers or IMEI identifiers. OGS Market uses a privacy-respecting first-party secure device cookie combined with account verification.
        </p>

        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={handleRevokeOthers}
            className="px-3.5 py-2 rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:bg-light-surface-container-high disabled:opacity-60"
          >
            Sign Out Other Devices
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handlePasswordReset}
            className="px-3.5 py-2 rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:bg-light-surface-container-high disabled:opacity-60"
          >
            Send Password Reset Email
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => setShowRecoveryForm((v) => !v)}
            className="px-3.5 py-2 rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:bg-light-surface-container-high"
          >
            Lost Phone / Recovery
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleRevokeAll}
            className="px-3.5 py-2 rounded-lg bg-light-error-container text-light-on-error-container font-label text-label-sm hover:opacity-90 disabled:opacity-60"
          >
            Revoke All Sessions &amp; Lock
          </button>
        </div>

        {showRecoveryForm && (
          <form
            onSubmit={handleRecoverySubmit}
            className="mt-gutter-sm p-gutter-md rounded-lg bg-light-surface-container-lowest border border-light-outline-variant/40 space-y-3"
          >
            <p className="font-label text-label-md text-light-on-surface">
              Request Account or Lost-Phone Recovery
            </p>
            <select
              value={recoveryType}
              onChange={(e) =>
                setRecoveryType(e.target.value as 'lost_phone' | 'device_replacement' | 'compromise')
              }
              className="w-full px-3 py-2 rounded-lg bg-light-surface-container-low border border-light-outline-variant text-body-sm"
            >
              <option value="lost_phone">Lost or stolen phone number</option>
              <option value="device_replacement">Cannot access previous trusted device</option>
              <option value="compromise">Suspected unauthorised access</option>
            </select>
            <textarea
              required
              minLength={10}
              rows={3}
              value={recoveryNote}
              onChange={(e) => setRecoveryNote(e.target.value)}
              placeholder="Briefly describe how we can help restore access (do not include passwords or PINs)."
              className="w-full px-3 py-2 rounded-lg bg-light-surface-container-low border border-light-outline-variant text-body-sm"
            />
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-label-sm disabled:opacity-60"
            >
              Submit Recovery Request
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
