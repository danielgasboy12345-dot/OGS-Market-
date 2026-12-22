import { useCallback, useEffect, useState } from 'react';

type BetaAccessRule = 'invite_only' | 'approval_required' | 'open_capped';
type BetaSubTab = 'overview' | 'members' | 'feedback' | 'incidents' | 'comms';

interface BetaMember {
  userId: string;
  email: string;
  displayName: string;
  country: string;
  shoppingPreferences: string[];
  marketingConsent: boolean;
  status: 'pending' | 'approved' | 'rejected' | 'suspended';
  onboardingStatus: string;
  joinedAt: string;
}

interface BetaFeedback {
  id: string;
  customerEmail: string;
  customerName: string;
  category: string;
  rating?: number;
  title: string;
  message: string;
  orderRef?: string;
  priority: 'low' | 'medium' | 'high' | 'critical';
  status: 'new' | 'reviewing' | 'planned' | 'resolved' | 'closed';
  adminReply?: string;
  createdAt: string;
}

interface BetaIncident {
  id: string;
  title: string;
  severity: 'sev1' | 'sev2' | 'sev3' | 'sev4';
  affectedFeature: string;
  customerImpact: string;
  assignedTo: string;
  status: 'investigating' | 'identified' | 'monitoring' | 'resolved';
  customerNotice: string;
  featureDisabledDuringIncident: boolean;
  createdAt: string;
}

interface BetaComm {
  id: string;
  timestamp: string;
  type: string;
  recipientCount: number;
  subject: string;
  deliveryStatus: string;
  note: string;
}

interface BetaOverview {
  reportingPeriod: { since: string; generatedAt: string; dataSource: string };
  config: {
    betaEnabled: boolean;
    accessRule: BetaAccessRule;
    registrationOpen: boolean;
    maxBetaUsers: number;
    welcomeMessage: string;
  };
  launchState: { mode: string; paymentMode: string };
  members: BetaMember[];
  feedback: BetaFeedback[];
  incidents: BetaIncident[];
  communications: BetaComm[];
  metrics: {
    totalBetaRegistrations: number;
    approvedBetaUsers: number;
    pendingApprovals: number;
    suspendedBetaUsers: number;
    onboardingCompleted: number;
    spotsRemaining: number;
    checkoutAttempts: number;
    paymentsSucceeded: number;
    paymentsFailed: number;
    paymentSuccessRatePct: number | null;
    failedFulfilmentOrders: number;
    physicalLiveSuppliers: number;
    digitalActiveDeliveries: number;
    digitalFailedDeliveries: number;
    subscriptionActive: number;
    subscriptionFailed: number;
    supportThreadsTotal: number;
    supportOpenThreads: number;
    apiErrors5xx: number;
    apiRequestsTotal: number;
    fraudOpenCases: number;
    avgSatisfaction: number | null;
    ratedFeedbackCount: number;
    totalFeedbackCount: number;
    unresolvedFeedback: number;
    openIncidents: number;
    emailConfigured: boolean;
  };
  recurringIssues: Array<{ category: string; count: number }>;
}

export function AdminBetaLaunchCentre({
  adminFetch,
  onToast,
}: {
  adminFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onToast: (msg: string) => void;
}) {
  const [data, setData] = useState<BetaOverview | null>(null);
  const [tab, setTab] = useState<BetaSubTab>('overview');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // Config drafts
  const [maxUsersDraft, setMaxUsersDraft] = useState('50');
  const [welcomeDraft, setWelcomeDraft] = useState('');
  const [confirmPublic, setConfirmPublic] = useState(false);

  // Feedback reply draft
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});

  // Incident draft
  const [incTitle, setIncTitle] = useState('');
  const [incSeverity, setIncSeverity] = useState<'sev1' | 'sev2' | 'sev3' | 'sev4'>('sev3');
  const [incFeature, setIncFeature] = useState('checkoutEnabled');
  const [incImpact, setIncImpact] = useState('');
  const [incNotice, setIncNotice] = useState('');
  const [incDisableFlag, setIncDisableFlag] = useState(false);

  // Announcement draft
  const [annType, setAnnType] = useState<'service_announcement' | 'maintenance_notice' | 'policy_update'>('service_announcement');
  const [annSubject, setAnnSubject] = useState('');
  const [annRequireConsent, setAnnRequireConsent] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminFetch('/api/admin/beta/overview');
      const json = (await res.json()) as { ok?: boolean } & BetaOverview;
      if (res.ok && json.ok) {
        setData(json);
        setMaxUsersDraft(String(json.config.maxBetaUsers));
        setWelcomeDraft(json.config.welcomeMessage);
      } else {
        onToast('Unable to load beta launch dashboard.');
      }
    } catch {
      onToast('Network error loading beta overview.');
    } finally {
      setLoading(false);
    }
  }, [adminFetch, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  async function patchConfig(payload: Record<string, unknown>, successMsg: string) {
    setBusy(true);
    try {
      const res = await adminFetch('/api/admin/beta/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (res.ok && json.ok) {
        onToast(successMsg);
        setConfirmPublic(false);
        load();
      } else {
        onToast(json.error || 'Step-up verification required for beta configuration.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function decideMember(userId: string, decision: 'approve' | 'reject' | 'suspend') {
    setBusy(true);
    try {
      const res = await adminFetch(`/api/admin/beta/members/${encodeURIComponent(userId)}/decide`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (res.ok && json.ok) {
        onToast(`Member updated: ${decision}`);
        load();
      } else {
        onToast(json.error || 'Unable to update member.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function updateFeedback(id: string, patch: Record<string, unknown>) {
    const res = await adminFetch(`/api/admin/beta/feedback/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      onToast('Feedback updated.');
      load();
    } else {
      onToast('Failed to update feedback.');
    }
  }

  async function createIncident() {
    if (incTitle.trim().length < 4) return onToast('Enter a clear incident title.');
    setBusy(true);
    try {
      const res = await adminFetch('/api/admin/beta/incidents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: incTitle.trim(),
          severity: incSeverity,
          affectedFeature: incFeature,
          customerImpact: incImpact.trim(),
          customerNotice: incNotice.trim(),
          disableAffectedFeature: incDisableFlag,
        }),
      });
      if (res.ok) {
        setIncTitle('');
        setIncImpact('');
        setIncNotice('');
        setIncDisableFlag(false);
        onToast('Beta incident created.');
        load();
      } else {
        onToast('Failed to create incident.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function updateIncident(id: string, patch: Record<string, unknown>) {
    const res = await adminFetch(`/api/admin/beta/incidents/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      onToast('Incident updated.');
      load();
    }
  }

  async function sendAnnouncement() {
    if (annSubject.trim().length < 4) return onToast('Enter an announcement subject.');
    const res = await adminFetch('/api/admin/beta/announcements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: annType,
        subject: annSubject.trim(),
        requireMarketingConsent: annRequireConsent,
      }),
    });
    if (res.ok) {
      setAnnSubject('');
      onToast('Announcement logged (respecting consent preferences).');
      load();
    }
  }

  async function downloadCsv() {
    const res = await adminFetch('/api/admin/beta/report.csv');
    if (!res.ok) return onToast('Unable to export CSV report.');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ogs-market-beta-report.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  if (loading && !data) {
    return (
      <div className="rounded-xl border border-light-outline-variant bg-light-surface p-6 font-body text-body-sm text-light-on-surface-variant">
        Loading beta launch management centre…
      </div>
    );
  }
  if (!data) return null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-headline text-headline-sm text-light-on-surface">
            Controlled Beta Launch &amp; Operational Validation
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            {data.reportingPeriod.dataSource} • Payments locked to <strong>{data.launchState.paymentMode}</strong> • Since {data.reportingPeriod.since.slice(0, 10)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={downloadCsv}
            className="px-3.5 py-2 rounded-lg border border-light-outline-variant font-label text-label-xs cursor-pointer"
          >
            Export Report CSV
          </button>
          <button
            type="button"
            onClick={load}
            className="px-3.5 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer"
          >
            Refresh
          </button>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-1 border-b border-light-outline-variant pb-2">
        {(
          [
            ['overview', 'Overview & Controls'],
            ['members', `Members (${data.metrics.totalBetaRegistrations})`],
            ['feedback', `Feedback (${data.metrics.unresolvedFeedback})`],
            ['incidents', `Incidents (${data.metrics.openIncidents})`],
            ['comms', 'Communications'],
          ] as Array<[BetaSubTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`px-3.5 py-1.5 rounded-lg font-label text-label-xs cursor-pointer ${
              tab === id ? 'bg-light-primary text-light-on-primary' : 'text-light-on-surface-variant hover:bg-light-surface-container-low'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              ['Beta Registrations', data.metrics.totalBetaRegistrations, `${data.metrics.approvedBetaUsers} approved / ${data.metrics.pendingApprovals} pending`],
              ['Spots Remaining', data.metrics.spotsRemaining, `Cap: ${data.config.maxBetaUsers} users`],
              ['Payment Success', data.metrics.paymentSuccessRatePct === null ? 'N/A' : `${data.metrics.paymentSuccessRatePct}%`, `${data.metrics.paymentsSucceeded}/${data.metrics.checkoutAttempts} attempts`],
              ['Avg Satisfaction', data.metrics.avgSatisfaction === null ? 'N/A' : `${data.metrics.avgSatisfaction} / 5`, `${data.metrics.ratedFeedbackCount} rated submissions`],
              ['Onboarding Done', data.metrics.onboardingCompleted, `${data.metrics.suspendedBetaUsers} suspended`],
              ['Failed Fulfilment', data.metrics.failedFulfilmentOrders, `Live suppliers: ${data.metrics.physicalLiveSuppliers}`],
              ['Digital / Subs Failed', `${data.metrics.digitalFailedDeliveries} / ${data.metrics.subscriptionFailed}`, `${data.metrics.digitalActiveDeliveries} dig / ${data.metrics.subscriptionActive} subs active`],
              ['Open Support / 5xx', `${data.metrics.supportOpenThreads} / ${data.metrics.apiErrors5xx}`, `${data.metrics.openIncidents} open incidents`],
            ].map(([label, val, sub]) => (
              <div key={String(label)} className="rounded-xl border border-light-outline-variant bg-light-surface p-4">
                <p className="font-body text-body-xs text-light-on-surface-variant">{label}</p>
                <p className="font-headline text-headline-sm text-light-on-surface tabular-nums mt-1">{val}</p>
                <p className="font-body text-body-xs text-light-on-surface-variant mt-0.5">{sub}</p>
              </div>
            ))}
          </div>

          <div className="rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-4">
            <h3 className="font-title text-title-md text-light-on-surface">Beta Access Controls</h3>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => patchConfig({ betaEnabled: !data.config.betaEnabled }, `Beta mode ${data.config.betaEnabled ? 'disabled' : 'enabled'}.`)}
                className={`px-3.5 py-2 rounded-lg border font-label text-label-xs cursor-pointer ${
                  data.config.betaEnabled ? 'bg-light-primary text-light-on-primary border-light-primary' : 'border-light-outline-variant'
                }`}
              >
                Beta Mode: {data.config.betaEnabled ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => patchConfig({ registrationOpen: !data.config.registrationOpen }, 'Registration setting updated.')}
                className="px-3.5 py-2 rounded-lg border border-light-outline-variant font-label text-label-xs cursor-pointer"
              >
                Registration: {data.config.registrationOpen ? 'OPEN' : 'CLOSED'}
              </button>
              {(['invite_only', 'approval_required', 'open_capped'] as BetaAccessRule[]).map((rule) => (
                <button
                  key={rule}
                  type="button"
                  disabled={busy}
                  onClick={() => patchConfig({ accessRule: rule }, `Access rule set to ${rule}`)}
                  className={`px-3 py-2 rounded-lg border font-mono text-body-xs cursor-pointer ${
                    data.config.accessRule === rule ? 'border-light-primary text-light-primary bg-light-primary-container/20' : 'border-light-outline-variant'
                  }`}
                >
                  {rule}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <div>
                <label className="block font-body text-body-xs text-light-on-surface-variant mb-1">Max Beta Users</label>
                <input
                  type="number"
                  min={1}
                  max={5000}
                  value={maxUsersDraft}
                  onChange={(e) => setMaxUsersDraft(e.target.value)}
                  className="w-full rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-1.5 font-body text-body-sm"
                />
              </div>
              <div>
                <label className="block font-body text-body-xs text-light-on-surface-variant mb-1">Welcome Notice</label>
                <input
                  type="text"
                  value={welcomeDraft}
                  onChange={(e) => setWelcomeDraft(e.target.value)}
                  className="w-full rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-1.5 font-body text-body-sm"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-light-outline-variant">
              <button
                type="button"
                disabled={busy}
                onClick={() => patchConfig({ maxBetaUsers: Number(maxUsersDraft) || 50, welcomeMessage: welcomeDraft }, 'Beta cap & welcome updated.')}
                className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer"
              >
                Save Beta Settings
              </button>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 font-body text-body-xs text-light-on-surface-variant cursor-pointer">
                  <input type="checkbox" checked={confirmPublic} onChange={(e) => setConfirmPublic(e.target.checked)} />
                  I authorise transitioning to limited public launch
                </label>
                <button
                  type="button"
                  disabled={busy || !confirmPublic}
                  onClick={() => patchConfig({ transitionToPublic: true, explicitConfirmation: true }, 'Transitioned to limited public launch (payments remain locked to test).')}
                  className="px-3.5 py-2 rounded-lg border border-light-primary text-light-primary font-label text-label-xs cursor-pointer disabled:opacity-40"
                >
                  Transition to Public
                </button>
              </div>
            </div>
          </div>

          {data.recurringIssues.length > 0 && (
            <div className="rounded-xl border border-light-outline-variant bg-light-surface p-4">
              <p className="font-label text-label-xs text-light-on-surface mb-2">Recurring Feedback Categories</p>
              <div className="flex flex-wrap gap-3 font-mono text-body-xs">
                {data.recurringIssues.map((r) => (
                  <span key={r.category} className="rounded border border-light-outline-variant px-2.5 py-1">
                    {r.category}: {r.count}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'members' && (
        <div className="rounded-xl border border-light-outline-variant bg-light-surface p-5 overflow-x-auto">
          {data.members.length === 0 ? (
            <p className="font-body text-body-sm text-light-on-surface-variant">
              No beta customers have registered or requested access yet.
            </p>
          ) : (
            <table className="w-full text-left font-body text-body-xs">
              <thead>
                <tr className="border-b border-light-outline-variant text-light-on-surface-variant">
                  <th className="py-2 pr-3">Customer</th>
                  <th className="py-2 pr-3">Country</th>
                  <th className="py-2 pr-3">Onboarding</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Consent</th>
                  <th className="py-2">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant">
                {data.members.map((m) => (
                  <tr key={m.userId}>
                    <td className="py-2.5 pr-3">
                      <strong className="text-light-on-surface">{m.displayName}</strong>
                      <div className="text-light-on-surface-variant">{m.email}</div>
                    </td>
                    <td className="py-2.5 pr-3 font-mono">{m.country}</td>
                    <td className="py-2.5 pr-3 font-mono">{m.onboardingStatus}</td>
                    <td className="py-2.5 pr-3 font-mono">{m.status}</td>
                    <td className="py-2.5 pr-3 font-mono">{m.marketingConsent ? 'opt-in' : 'transactional'}</td>
                    <td className="py-2.5 flex flex-wrap gap-1.5">
                      {m.status !== 'approved' && (
                        <button type="button" onClick={() => decideMember(m.userId, 'approve')} className="px-2 py-1 rounded bg-light-primary text-light-on-primary cursor-pointer">
                          Approve
                        </button>
                      )}
                      {m.status !== 'rejected' && (
                        <button type="button" onClick={() => decideMember(m.userId, 'reject')} className="px-2 py-1 rounded border border-light-outline-variant cursor-pointer">
                          Reject
                        </button>
                      )}
                      {m.status !== 'suspended' && (
                        <button type="button" onClick={() => decideMember(m.userId, 'suspend')} className="px-2 py-1 rounded border border-error text-error cursor-pointer">
                          Suspend
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'feedback' && (
        <div className="space-y-3">
          {data.feedback.length === 0 ? (
            <div className="rounded-xl border border-light-outline-variant bg-light-surface p-5 font-body text-body-sm text-light-on-surface-variant">
              No beta feedback submissions yet.
            </div>
          ) : (
            data.feedback.map((f) => (
              <div key={f.id} className="rounded-xl border border-light-outline-variant bg-light-surface p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <strong className="font-title text-title-sm text-light-on-surface">{f.title}</strong>
                    <p className="font-body text-body-xs text-light-on-surface-variant">
                      {f.customerName} ({f.customerEmail}) • {f.category}{f.rating ? ` • ${f.rating}/5` : ''}{f.orderRef ? ` • Order ${f.orderRef}` : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5 font-mono text-body-xs">
                    <select
                      value={f.priority}
                      onChange={(e) => updateFeedback(f.id, { priority: e.target.value })}
                      className="rounded border border-light-outline-variant px-2 py-1 bg-light-surface-container-low"
                    >
                      <option value="low">low</option>
                      <option value="medium">medium</option>
                      <option value="high">high</option>
                      <option value="critical">critical</option>
                    </select>
                    <select
                      value={f.status}
                      onChange={(e) => updateFeedback(f.id, { status: e.target.value })}
                      className="rounded border border-light-outline-variant px-2 py-1 bg-light-surface-container-low"
                    >
                      <option value="new">new</option>
                      <option value="reviewing">reviewing</option>
                      <option value="planned">planned</option>
                      <option value="resolved">resolved</option>
                      <option value="closed">closed</option>
                    </select>
                  </div>
                </div>
                <p className="font-body text-body-sm text-light-on-surface">{f.message}</p>
                {f.adminReply && (
                  <p className="rounded bg-light-surface-container-low p-2 font-body text-body-xs">
                    <strong>Replied:</strong> {f.adminReply}
                  </p>
                )}
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="Write response to customer…"
                    value={replyDrafts[f.id] || ''}
                    onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [f.id]: e.target.value }))}
                    className="flex-1 rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-1.5 font-body text-body-xs"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!replyDrafts[f.id]?.trim()) return;
                      updateFeedback(f.id, { adminReply: replyDrafts[f.id].trim(), status: 'resolved' });
                      setReplyDrafts((prev) => ({ ...prev, [f.id]: '' }));
                    }}
                    className="px-3 py-1.5 rounded-lg bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer"
                  >
                    Reply
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'incidents' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-3">
            <h3 className="font-title text-title-md text-light-on-surface">Create Beta Incident</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <input
                type="text"
                placeholder="Incident title"
                value={incTitle}
                onChange={(e) => setIncTitle(e.target.value)}
                className="rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-1.5 font-body text-body-xs"
              />
              <select
                value={incSeverity}
                onChange={(e) => setIncSeverity(e.target.value as 'sev1' | 'sev2' | 'sev3' | 'sev4')}
                className="rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-1.5 font-body text-body-xs"
              >
                <option value="sev1">SEV-1 Critical</option>
                <option value="sev2">SEV-2 High</option>
                <option value="sev3">SEV-3 Medium</option>
                <option value="sev4">SEV-4 Low</option>
              </select>
              <select
                value={incFeature}
                onChange={(e) => setIncFeature(e.target.value)}
                className="rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-1.5 font-body text-body-xs"
              >
                <option value="checkoutEnabled">Checkout</option>
                <option value="digitalPurchasesEnabled">Digital Purchases</option>
                <option value="subscriptionPurchasesEnabled">Subscriptions</option>
                <option value="liveChatEnabled">Live Chat</option>
                <option value="customerReviewsEnabled">Reviews</option>
                <option value="payments">Payments</option>
                <option value="suppliers">Suppliers</option>
              </select>
            </div>
            <input
              type="text"
              placeholder="Customer impact assessment"
              value={incImpact}
              onChange={(e) => setIncImpact(e.target.value)}
              className="w-full rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-1.5 font-body text-body-xs"
            />
            <input
              type="text"
              placeholder="Optional public customer notice"
              value={incNotice}
              onChange={(e) => setIncNotice(e.target.value)}
              className="w-full rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-1.5 font-body text-body-xs"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 font-body text-body-xs cursor-pointer">
                <input type="checkbox" checked={incDisableFlag} onChange={(e) => setIncDisableFlag(e.target.checked)} />
                Temporarily disable affected feature flag safely
              </label>
              <button type="button" disabled={busy} onClick={createIncident} className="px-4 py-1.5 rounded-lg bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer">
                Log Incident
              </button>
            </div>
          </div>

          {data.incidents.map((i) => (
            <div key={i.id} className="rounded-xl border border-light-outline-variant bg-light-surface p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <strong className="font-title text-title-sm">{i.title}</strong>
                  <span className="ml-2 font-mono text-body-xs text-light-on-surface-variant">{i.severity.toUpperCase()} • {i.affectedFeature}</span>
                </div>
                <span className="font-mono text-body-xs">{i.status}</span>
              </div>
              <p className="font-body text-body-xs text-light-on-surface-variant">{i.customerImpact}</p>
              {i.status !== 'resolved' && (
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => updateIncident(i.id, { status: 'monitoring' })} className="px-2.5 py-1 rounded border border-light-outline-variant font-label text-label-xs cursor-pointer">
                    Mark Monitoring
                  </button>
                  <button type="button" onClick={() => updateIncident(i.id, { status: 'resolved', reEnableFeature: true, note: 'Resolved by Super Admin' })} className="px-2.5 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer">
                    Resolve &amp; Re-enable Feature
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {tab === 'comms' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-3">
            <h3 className="font-title text-title-md text-light-on-surface">Beta Service Announcements</h3>
            <p className="font-body text-body-xs text-light-on-surface-variant">
              Email provider status: <strong>{data.metrics.emailConfigured ? 'configured' : 'not configured (RESEND_API_KEY unset — events logged only)'}</strong>.
            </p>
            <div className="flex flex-wrap gap-2">
              <select
                value={annType}
                onChange={(e) => setAnnType(e.target.value as 'service_announcement' | 'maintenance_notice' | 'policy_update')}
                className="rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-1.5 font-body text-body-xs"
              >
                <option value="service_announcement">Service Announcement</option>
                <option value="maintenance_notice">Maintenance Notice</option>
                <option value="policy_update">Policy Update</option>
              </select>
              <input
                type="text"
                placeholder="Announcement subject"
                value={annSubject}
                onChange={(e) => setAnnSubject(e.target.value)}
                className="flex-1 min-w-[200px] rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-1.5 font-body text-body-xs"
              />
              <button type="button" onClick={sendAnnouncement} className="px-4 py-1.5 rounded-lg bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer">
                Log Notice
              </button>
            </div>
            <label className="flex items-center gap-2 font-body text-body-xs cursor-pointer">
              <input type="checkbox" checked={annRequireConsent} onChange={(e) => setAnnRequireConsent(e.target.checked)} />
              Restrict to opted-in marketing consent customers
            </label>
          </div>
          <div className="rounded-xl border border-light-outline-variant bg-light-surface p-4 divide-y divide-light-outline-variant font-body text-body-xs">
            {data.communications.length === 0 ? (
              <p className="text-light-on-surface-variant">No beta communication events logged yet.</p>
            ) : (
              data.communications.map((c) => (
                <div key={c.id} className="py-2 flex flex-wrap justify-between gap-2">
                  <div>
                    <strong>{c.subject}</strong> ({c.type}) — {c.recipientCount} recipient(s)
                    <div className="text-light-on-surface-variant">{c.note}</div>
                  </div>
                  <span className="font-mono">{c.deliveryStatus}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
