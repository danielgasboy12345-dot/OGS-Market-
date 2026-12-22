import { useCallback, useEffect, useState } from 'react';
import { createBrowserPasskey, isWebAuthnSupported } from '../lib/adminWebAuthn';

interface SecurityStatusView {
  identityAuthorized: boolean;
  identitySource: string;
  customClaimPresent: boolean;
  freshGoogleAuth: boolean;
  pinConfigured: boolean;
  totpEnabled: boolean;
  recoveryCodesRemaining: number;
  passkeyCount: number;
  mfaEnrolled: boolean;
  trustedDeviceActive: boolean;
  trustedDeviceLabel: string | null;
  sessionVerified: boolean;
  sessionId: string | null;
  sessionExpiresAt: string | null;
  stepUpFresh: boolean;
  authMethod: string | null;
}

interface DevicesSnapshot {
  activeSessions: {
    id: string;
    userAgentSummary: string;
    ipMasked: string;
    authMethod: string;
    createdAt: string;
    lastSeenAt: string;
    expiresAt: string;
    isCurrent: boolean;
  }[];
  trustedDevices: {
    id: string;
    label: string;
    userAgentSummary: string;
    createdAt: string;
    lastUsedAt: string;
    expiresAt: string;
  }[];
  passkeys: {
    id: string;
    label: string;
    algorithm: string;
    createdAt: string;
    lastUsedAt?: string;
  }[];
  auditEvents: {
    id: string;
    timestamp: string;
    eventType: string;
    severity: 'info' | 'warning' | 'high' | 'critical';
    actorEmail: string;
    ipMasked: string;
    detail: string;
  }[];
}

export function AdminSecuritySection({
  adminFetch,
  onRequireStepUp,
  onOpenPinReset,
  onSignedOutAll,
  showToast,
}: {
  adminFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onRequireStepUp: (retryFn: () => Promise<void>) => void;
  onOpenPinReset: () => void;
  onSignedOutAll: () => void;
  showToast: (msg: string) => void;
}) {
  const [status, setStatus] = useState<SecurityStatusView | null>(null);
  const [devices, setDevices] = useState<DevicesSnapshot | null>(null);
  const [loading, setLoading] = useState(false);

  // TOTP Enrollment state
  const [totpSetup, setTotpSetup] = useState<{ secretBase32: string; otpauthUri: string } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCodesOnce, setRecoveryCodesOnce] = useState<string[] | null>(null);

  // Passkey Enrollment state
  const [passkeyLabel, setPasskeyLabel] = useState('');
  const [passkeyError, setPasskeyError] = useState<string | null>(null);

  // Custom Claims response notice
  const [claimsNotice, setClaimsNotice] = useState<string | null>(null);

  const loadSecurityData = useCallback(async () => {
    setLoading(true);
    try {
      const [sRes, dRes] = await Promise.all([
        adminFetch('/api/admin/auth/status'),
        adminFetch('/api/admin/auth/devices'),
      ]);
      if (sRes.ok) setStatus(await sRes.json());
      if (dRes.ok) setDevices(await dRes.json());
    } finally {
      setLoading(false);
    }
  }, [adminFetch]);

  useEffect(() => {
    loadSecurityData();
  }, [loadSecurityData]);

  async function runProtected(fn: () => Promise<Response>, onSuccess: (data: Record<string, unknown>) => void) {
    const res = await fn();
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 403 && data.code === 'STEP_UP_REQUIRED') {
      onRequireStepUp(async () => {
        await runProtected(fn, onSuccess);
      });
      return;
    }
    if (!res.ok) {
      showToast(String(data.error || data.message || 'Security action failed.'));
      return;
    }
    onSuccess(data);
    await loadSecurityData();
  }

  async function handleStartTotp() {
    await runProtected(
      () => adminFetch('/api/admin/auth/totp/setup', { method: 'POST', body: '{}' }),
      (data) => {
        setTotpSetup({
          secretBase32: String(data.secretBase32 || ''),
          otpauthUri: String(data.otpauthUri || ''),
        });
        setRecoveryCodesOnce(null);
      },
    );
  }

  async function handleConfirmTotp(e: React.FormEvent) {
    e.preventDefault();
    await runProtected(
      () =>
        adminFetch('/api/admin/auth/totp/confirm', {
          method: 'POST',
          body: JSON.stringify({ code: totpCode }),
        }),
      (data) => {
        setTotpSetup(null);
        setTotpCode('');
        setRecoveryCodesOnce(Array.isArray(data.recoveryCodes) ? (data.recoveryCodes as string[]) : null);
        showToast('Authenticator App (TOTP) enabled! Save your one-time recovery codes.');
      },
    );
  }

  async function handleDisableTotp() {
    await runProtected(
      () => adminFetch('/api/admin/auth/totp/disable', { method: 'POST', body: '{}' }),
      () => showToast('Authenticator App MFA disabled.'),
    );
  }

  async function handleRegisterPasskey() {
    setPasskeyError(null);
    await runProtected(
      () => adminFetch('/api/admin/auth/passkey/register-options', { method: 'POST', body: '{}' }),
      async (data) => {
        try {
          const payload = await createBrowserPasskey(data.options as Parameters<typeof createBrowserPasskey>[0]);
          const verifyRes = await adminFetch('/api/admin/auth/passkey/register-verify', {
            method: 'POST',
            body: JSON.stringify({
              challengeId: data.challengeId,
              label: passkeyLabel.trim() || 'Super Admin Passkey',
              ...payload,
            }),
          });
          const vData = (await verifyRes.json()) as { ok?: boolean; error?: string };
          if (!verifyRes.ok || !vData.ok) {
            setPasskeyError(vData.error || 'Passkey verification failed.');
            return;
          }
          setPasskeyLabel('');
          showToast('Passkey registered securely.');
          await loadSecurityData();
        } catch (err) {
          setPasskeyError(err instanceof Error ? err.message : 'Passkey registration cancelled.');
        }
      },
    );
  }

  async function handleRemovePasskey(passkeyId: string) {
    await runProtected(
      () =>
        adminFetch('/api/admin/auth/passkey/remove', {
          method: 'POST',
          body: JSON.stringify({ passkeyId }),
        }),
      () => showToast('Passkey removed.'),
    );
  }

  async function handleRevokeDevice(deviceId: string) {
    await runProtected(
      () =>
        adminFetch(`/api/admin/auth/devices/${encodeURIComponent(deviceId)}/revoke`, {
          method: 'POST',
          body: '{}',
        }),
      () => showToast('Trusted device and linked sessions revoked.'),
    );
  }

  async function handleSignOutAllDevices() {
    await runProtected(
      () => adminFetch('/api/admin/auth/logout-all', { method: 'POST', body: '{}' }),
      (data) => {
        showToast(String(data.note || 'All admin sessions revoked.'));
        onSignedOutAll();
      },
    );
  }

  async function handleProvisionCustomClaims() {
    await runProtected(
      () => adminFetch('/api/admin/auth/custom-claims/provision', { method: 'POST', body: '{}' }),
      (data) => setClaimsNotice(String(data.message || '')),
    );
  }

  return (
    <div className="space-y-gutter-lg">
      {/* Status Overview */}
      <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-headline text-headline-sm text-light-on-surface">
              Super Admin Access Control, PIN &amp; MFA
            </h3>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Server-enforced HttpOnly session cookies, peppered scrypt 4-digit PIN, Authenticator TOTP, WebAuthn Passkeys, and revocable trusted devices.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={loadSecurityData}
              className="px-3 py-1.5 rounded border border-light-outline-variant bg-light-surface-container-low hover:border-light-primary font-label text-label-sm cursor-pointer"
            >
              {loading ? 'Refreshing...' : 'Refresh Security State'}
            </button>
            <button
              type="button"
              onClick={onOpenPinReset}
              className="px-3 py-1.5 rounded border border-light-primary text-light-primary font-label text-label-sm cursor-pointer"
            >
              Reset 4-Digit PIN
            </button>
            <button
              type="button"
              onClick={handleSignOutAllDevices}
              className="px-3 py-1.5 rounded bg-light-error-container text-light-on-error-container font-label text-label-sm cursor-pointer"
            >
              Sign Out All Devices
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-gutter-sm">
          <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
            <p className="font-label text-label-sm text-light-on-surface-variant">Identity Source</p>
            <p className="font-title text-title-md text-light-primary">
              {status?.customClaimPresent ? 'Custom Claim' : 'Verified Email'}
            </p>
          </div>
          <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
            <p className="font-label text-label-sm text-light-on-surface-variant">4-Digit PIN</p>
            <p className="font-title text-title-md text-success">
              {status?.pinConfigured ? 'Active (scrypt)' : 'Not Configured'}
            </p>
          </div>
          <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
            <p className="font-label text-label-sm text-light-on-surface-variant">Strong MFA</p>
            <p className={`font-title text-title-md ${status?.mfaEnrolled ? 'text-success' : 'text-warning'}`}>
              {status?.totpEnabled ? 'TOTP Active' : ''}{status?.totpEnabled && (status?.passkeyCount ?? 0) > 0 ? ' + ' : ''}{(status?.passkeyCount ?? 0) > 0 ? `${status?.passkeyCount} Passkey` : ''}{!status?.mfaEnrolled ? 'Recommended' : ''}
            </p>
          </div>
          <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
            <p className="font-label text-label-sm text-light-on-surface-variant">Step-Up Window</p>
            <p className={`font-title text-title-md ${status?.stepUpFresh ? 'text-success' : 'text-light-on-surface-variant'}`}>
              {status?.stepUpFresh ? 'Fresh (10m)' : 'Will Prompt'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-light-outline-variant">
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Session: <span className="font-mono text-mono-sm">{status?.sessionId || '—'}</span> • Method:{' '}
            <span className="font-mono text-mono-sm">{status?.authMethod || '—'}</span> • Expires:{' '}
            {status?.sessionExpiresAt ? new Date(status.sessionExpiresAt).toLocaleTimeString() : '—'}
          </p>
          <button
            type="button"
            onClick={handleProvisionCustomClaims}
            className="px-3 py-1 rounded border border-light-outline-variant bg-light-surface text-light-on-surface hover:border-light-primary font-label text-label-sm cursor-pointer"
          >
            Sync Firebase Custom Claims
          </button>
        </div>
        {claimsNotice && (
          <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low font-body text-body-sm text-light-on-surface">
            {claimsNotice}
          </div>
        )}
      </div>

      {/* Authenticator App (TOTP) & Passkeys Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-md">
        <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="font-title text-title-md text-light-on-surface">Authenticator App (TOTP)</h4>
            <span className={`px-2 py-0.5 rounded-full font-label text-label-sm ${status?.totpEnabled ? 'bg-success-container text-on-success-container' : 'bg-warning-container text-on-warning-container'}`}>
              {status?.totpEnabled ? 'Enabled' : 'Not Enrolled'}
            </span>
          </div>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Works with Google Authenticator, Microsoft Authenticator, Authy, or 1Password. Required on new devices, PIN resets, and high-risk actions once enabled.
          </p>

          {!status?.totpEnabled && !totpSetup && (
            <button
              type="button"
              onClick={handleStartTotp}
              className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
            >
              Set Up Authenticator App
            </button>
          )}

          {totpSetup && (
            <form onSubmit={handleConfirmTotp} className="space-y-2.5 p-3 rounded border border-light-primary/30 bg-light-surface-container-low">
              <p className="font-label text-label-sm text-light-on-surface">
                1. Add this manual setup key to your Authenticator App:
              </p>
              <p className="font-mono text-mono-sm p-2 rounded bg-light-surface border border-light-outline-variant break-all select-all">
                {totpSetup.secretBase32}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant break-all text-xs">
                URI: {totpSetup.otpauthUri}
              </p>
              <p className="font-label text-label-sm text-light-on-surface">
                2. Enter the 6-digit code shown in your app:
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="123456"
                  className="flex-1 rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-mono text-body-sm"
                />
                <button
                  type="submit"
                  className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
                >
                  Confirm
                </button>
              </div>
            </form>
          )}

          {recoveryCodesOnce && (
            <div className="p-3 rounded border border-warning bg-warning-container text-on-warning-container space-y-2">
              <p className="font-label text-label-sm">
                Save these one-time recovery codes now — they are hashed on the server and will NOT be shown again:
              </p>
              <div className="grid grid-cols-2 gap-1 font-mono text-xs">
                {recoveryCodesOnce.map((c) => (
                  <span key={c} className="bg-light-surface/80 text-light-on-surface px-2 py-1 rounded">
                    {c}
                  </span>
                ))}
              </div>
            </div>
          )}

          {status?.totpEnabled && (
            <div className="flex items-center justify-between pt-2 border-t border-light-outline-variant">
              <span className="font-body text-body-sm text-light-on-surface-variant">
                Recovery codes remaining: <strong>{status.recoveryCodesRemaining}</strong>
              </span>
              <button
                type="button"
                onClick={handleDisableTotp}
                className="px-3 py-1.5 rounded border border-light-error text-light-error font-label text-label-sm cursor-pointer"
              >
                Disable TOTP
              </button>
            </div>
          )}
        </div>

        {/* Passkeys (WebAuthn) */}
        <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="font-title text-title-md text-light-on-surface">Passkeys (WebAuthn)</h4>
            <span className="px-2 py-0.5 rounded-full bg-light-surface-container text-light-primary font-label text-label-sm">
              {devices?.passkeys.length ?? 0} Enrolled
            </span>
          </div>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Use Touch ID, Face ID, Windows Hello, or a hardware security key. Note: cross-origin preview iframes may block WebAuthn; open the app in its own tab to register a passkey.
          </p>

          <div className="flex gap-2">
            <input
              type="text"
              value={passkeyLabel}
              onChange={(e) => setPasskeyLabel(e.target.value)}
              placeholder="Passkey label (e.g., MacBook Touch ID)"
              className="flex-1 rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
            />
            <button
              type="button"
              disabled={!isWebAuthnSupported()}
              onClick={handleRegisterPasskey}
              className="px-3 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
            >
              Add Passkey
            </button>
          </div>
          {passkeyError && (
            <p className="font-body text-body-sm text-light-error">{passkeyError}</p>
          )}
          <div className="space-y-1.5">
            {(devices?.passkeys || []).map((pk) => (
              <div key={pk.id} className="flex items-center justify-between p-2 rounded border border-light-outline-variant bg-light-surface-container-low text-body-sm">
                <div>
                  <p className="font-label text-label-sm text-light-on-surface">{pk.label}</p>
                  <p className="text-xs text-light-on-surface-variant">{pk.algorithm} • Added {new Date(pk.createdAt).toLocaleDateString()}</p>
                </div>
                <button
                  type="button"
                  onClick={() => handleRemovePasskey(pk.id)}
                  className="text-light-error font-label text-label-sm cursor-pointer"
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Trusted Devices & Active Sessions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-md">
        <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
          <h4 className="font-title text-title-md text-light-on-surface">
            Trusted Devices ({devices?.trustedDevices.length ?? 0})
          </h4>
          {(devices?.trustedDevices || []).length === 0 ? (
            <p className="font-body text-body-sm text-light-on-surface-variant">No trusted devices registered.</p>
          ) : (
            <div className="space-y-2">
              {(devices?.trustedDevices || []).map((d) => (
                <div key={d.id} className="flex items-center justify-between gap-2 p-2.5 rounded border border-light-outline-variant bg-light-surface-container-low text-body-sm">
                  <div>
                    <p className="font-label text-label-sm text-light-on-surface">{d.label}</p>
                    <p className="text-xs text-light-on-surface-variant">
                      Last used {new Date(d.lastUsedAt).toLocaleString()} • Expires {new Date(d.expiresAt).toLocaleDateString()}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRevokeDevice(d.id)}
                    className="px-2.5 py-1 rounded border border-light-error text-light-error font-label text-label-sm cursor-pointer"
                  >
                    Revoke
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
          <h4 className="font-title text-title-md text-light-on-surface">
            Active Admin Sessions ({devices?.activeSessions.length ?? 0})
          </h4>
          <div className="space-y-2 max-h-56 overflow-y-auto">
            {(devices?.activeSessions || []).map((s) => (
              <div key={s.id} className="p-2.5 rounded border border-light-outline-variant bg-light-surface-container-low text-body-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-label text-label-sm text-light-on-surface">
                    {s.userAgentSummary} {s.isCurrent ? '(This Device)' : ''}
                  </span>
                  <span className="font-mono text-[11px] text-light-primary">{s.ipMasked}</span>
                </div>
                <p className="text-xs text-light-on-surface-variant">
                  {s.authMethod} • Last active {new Date(s.lastSeenAt).toLocaleTimeString()}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Security Audit Events */}
      <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
        <h4 className="font-title text-title-md text-light-on-surface">
          Admin Security Audit Log (PIN, MFA, Sessions &amp; Blocked Attempts)
        </h4>
        <div className="max-h-72 overflow-y-auto space-y-1.5">
          {(devices?.auditEvents || []).length === 0 ? (
            <p className="font-body text-body-sm text-light-on-surface-variant">No security audit events recorded yet.</p>
          ) : (
            (devices?.auditEvents || []).map((ev) => (
              <div key={ev.id} className="p-2.5 rounded border border-light-outline-variant bg-light-surface-container-low flex flex-wrap items-center justify-between gap-2 text-body-sm">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`px-2 py-0.5 rounded-full font-label text-[11px] uppercase ${ev.severity === 'critical' ? 'bg-light-error-container text-light-on-error-container' : ev.severity === 'high' || ev.severity === 'warning' ? 'bg-warning-container text-on-warning-container' : 'bg-light-surface-container text-light-primary'}`}>
                      {ev.severity}
                    </span>
                    <span className="font-mono text-xs text-light-on-surface">{ev.eventType}</span>
                    <span className="text-xs text-light-on-surface-variant">{new Date(ev.timestamp).toLocaleString()}</span>
                  </div>
                  <p className="text-xs text-light-on-surface">{ev.detail}</p>
                </div>
                <span className="font-mono text-[11px] text-light-on-surface-variant">{ev.ipMasked}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
