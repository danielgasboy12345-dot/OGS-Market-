import { useCallback, useEffect, useState } from 'react';

interface SecurityStatusView {
  authMode?: string;
  identityAuthorized: boolean;
  identitySource: string;
  customClaimPresent: boolean;
  freshGoogleAuth: boolean;
  googleReauthFresh?: boolean;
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
  onSignedOutAll,
  showToast,
}: {
  adminFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onRequireStepUp: (retryFn: () => Promise<void>) => void;
  onSignedOutAll: () => void;
  showToast: (msg: string) => void;
}) {
  const [status, setStatus] = useState<SecurityStatusView | null>(null);
  const [devices, setDevices] = useState<DevicesSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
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
    void loadSecurityData();
  }, [loadSecurityData]);

  async function runProtected(fn: () => Promise<Response>, onSuccess: (data: Record<string, unknown>) => void) {
    const res = await fn();
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 403 && (data.code === 'STEP_UP_REQUIRED' || data.code === 'GOOGLE_REAUTH_REQUIRED')) {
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

  async function handleRevokeSession(sessionId: string) {
    await runProtected(
      () =>
        adminFetch(`/api/admin/auth/sessions/${encodeURIComponent(sessionId)}/revoke`, {
          method: 'POST',
          body: '{}',
        }),
      () => showToast('Administrator session revoked.'),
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
              Super Admin Access Control — Google Sign-In Only
            </h3>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Protected by verified Google identity, authorised Super Admin email restriction, HttpOnly server sessions, CSRF validation, rate limiting, and audit logging.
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
              onClick={handleSignOutAllDevices}
              className="px-3 py-1.5 rounded bg-light-error-container text-light-on-error-container font-label text-label-sm cursor-pointer"
            >
              Sign Out All Devices
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-gutter-sm">
          <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
            <p className="font-label text-label-sm text-light-on-surface-variant">Sign-In Mode</p>
            <p className="font-title text-title-md text-light-primary">Google Only</p>
          </div>
          <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
            <p className="font-label text-label-sm text-light-on-surface-variant">Identity Source</p>
            <p className="font-title text-title-md text-success">
              {status?.customClaimPresent ? 'Custom Claim' : 'Verified Email'}
            </p>
          </div>
          <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
            <p className="font-label text-label-sm text-light-on-surface-variant">Session Status</p>
            <p className={`font-title text-title-md ${status?.sessionVerified ? 'text-success' : 'text-warning'}`}>
              {status?.sessionVerified ? 'Active (HttpOnly)' : 'Inactive'}
            </p>
          </div>
          <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
            <p className="font-label text-label-sm text-light-on-surface-variant">Step-Up Window</p>
            <p className={`font-title text-title-md ${status?.stepUpFresh ? 'text-success' : 'text-light-on-surface-variant'}`}>
              {status?.stepUpFresh ? 'Fresh (10m)' : 'Will Re-Confirm'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-light-outline-variant">
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Session: <span className="font-mono text-mono-sm">{status?.sessionId || '—'}</span> • Method:{' '}
            <span className="font-mono text-mono-sm">{status?.authMethod || 'google_only'}</span> • Expires:{' '}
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

      {/* Active Admin Sessions */}
      <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
        <h4 className="font-title text-title-md text-light-on-surface">
          Active Admin Sessions ({devices?.activeSessions.length ?? 0})
        </h4>
        {(devices?.activeSessions || []).length === 0 ? (
          <p className="font-body text-body-sm text-light-on-surface-variant">No active sessions recorded.</p>
        ) : (
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {(devices?.activeSessions || []).map((s) => (
              <div
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded border border-light-outline-variant bg-light-surface-container-low text-body-sm"
              >
                <div>
                  <p className="font-label text-label-sm text-light-on-surface">
                    {s.userAgentSummary} {s.isCurrent ? '(This Session)' : ''}
                  </p>
                  <p className="text-xs text-light-on-surface-variant">
                    <span className="font-mono">{s.ipMasked}</span> • {s.authMethod} • Last seen{' '}
                    {new Date(s.lastSeenAt).toLocaleString()}
                  </p>
                </div>
                {!s.isCurrent && (
                  <button
                    type="button"
                    onClick={() => handleRevokeSession(s.id)}
                    className="px-2.5 py-1 rounded border border-light-error text-light-error font-label text-label-sm cursor-pointer"
                  >
                    Revoke
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Recent Security Audit Events */}
      <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
        <h4 className="font-title text-title-md text-light-on-surface">
          Security Audit Log ({devices?.auditEvents.length ?? 0})
        </h4>
        {(devices?.auditEvents || []).length === 0 ? (
          <p className="font-body text-body-sm text-light-on-surface-variant">No security events recorded yet.</p>
        ) : (
          <div className="space-y-2 max-h-72 overflow-y-auto">
            {(devices?.auditEvents || []).map((ev) => (
              <div
                key={ev.id}
                className="p-2.5 rounded border border-light-outline-variant bg-light-surface-container-low text-body-sm space-y-0.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-label text-label-sm text-light-on-surface">
                    {ev.eventType} ({ev.severity})
                  </span>
                  <span className="text-xs text-light-on-surface-variant">
                    {new Date(ev.timestamp).toLocaleString()}
                  </span>
                </div>
                <p className="text-xs text-light-on-surface-variant">
                  {ev.actorEmail} • {ev.ipMasked} — {ev.detail}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
