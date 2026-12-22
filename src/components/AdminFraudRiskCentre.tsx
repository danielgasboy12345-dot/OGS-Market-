import { useCallback, useEffect, useState } from 'react';

interface FraudOverview {
  metrics: {
    sourceNote: string;
    openCasesCount: number;
    totalCasesCount: number;
    openDisputesCount: number;
    failedPaymentsCount: number;
    openAppealsCount: number;
    assessmentsRunCount: number;
  };
  cases: Array<{
    id: string;
    category: string;
    riskLevel: 'low' | 'medium' | 'high' | 'critical';
    riskScore: number;
    subjectRef: string;
    summary: string;
    evidence: string[];
    possibleFalsePositives: string[];
    status: string;
    finalDecision?: string;
    notes: Array<{ id: string; author: string; note: string; createdAt: string }>;
    createdAt: string;
  }>;
  appeals: Array<{
    id: string;
    userEmailMasked: string;
    referenceCode: string;
    explanation: string;
    status: string;
    adminResponse?: string;
    createdAt: string;
  }>;
  disputes: Array<{
    disputeId: string;
    type: string;
    status: string;
    reason?: string;
    amountUsd?: number;
  }>;
  governanceControls: {
    requiresAdminApproval: string[];
    narrowAutomatedSafeguards: string[];
    excludedCharacteristics: string[];
  };
  assistantBrief: {
    groundedNotice: string;
    facts: string[];
    falsePositiveReminders: string[];
    recommendations: string[];
  };
}

export function AdminFraudRiskCentre({
  adminFetch,
  onToast,
}: {
  adminFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onToast: (msg: string) => void;
}) {
  const [data, setData] = useState<FraudOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminFetch('/api/admin/fraud/overview');
      const json = (await res.json()) as { ok?: boolean } & FraudOverview;
      if (res.ok && json.ok) setData(json);
      else onToast('Unable to load fraud & risk overview.');
    } catch {
      onToast('Network error loading fraud & risk centre.');
    } finally {
      setLoading(false);
    }
  }, [adminFetch, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  async function updateCase(caseId: string, status: string, finalDecision?: string) {
    const res = await adminFetch(`/api/admin/fraud/cases/${encodeURIComponent(caseId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status,
        note: noteDrafts[caseId] || undefined,
        finalDecision,
      }),
    });
    if (res.ok) {
      setNoteDrafts((p) => ({ ...p, [caseId]: '' }));
      onToast(`Case ${caseId} updated -> ${status}`);
      load();
    }
  }

  async function resolveAppeal(appealId: string, status: 'under_review' | 'upheld' | 'restriction_lifted') {
    const res = await adminFetch(`/api/admin/fraud/appeals/${encodeURIComponent(appealId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, adminResponse: `Appeal marked ${status} after review.` }),
    });
    if (res.ok) {
      onToast(`Appeal ${appealId} -> ${status}`);
      load();
    }
  }

  if (loading && !data) {
    return (
      <div className="rounded-xl border border-light-outline-variant bg-light-surface p-6 font-body text-body-sm text-light-on-surface-variant">
        Loading Fraud Detection &amp; Risk Management Centre…
      </div>
    );
  }
  if (!data) return null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-headline text-headline-sm text-light-on-surface">
            Fraud Detection &amp; Transaction Risk Management
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            {data.metrics.sourceNote}
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          className="px-3.5 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer"
        >
          Refresh Signals
        </button>
      </div>

      {/* Real-Record Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {[
          ['Open Risk Cases', data.metrics.openCasesCount],
          ['Open Disputes', data.metrics.openDisputesCount],
          ['Failed Payments', data.metrics.failedPaymentsCount],
          ['Pending Appeals', data.metrics.openAppealsCount],
          ['Risk Evaluations', data.metrics.assessmentsRunCount],
        ].map(([label, val]) => (
          <div key={String(label)} className="rounded-xl border border-light-outline-variant bg-light-surface p-4">
            <p className="font-body text-body-xs text-light-on-surface-variant">{label}</p>
            <p className="font-headline text-headline-sm text-light-on-surface tabular-nums mt-1">{val}</p>
          </div>
        ))}
      </div>

      {/* Grounded AI Risk Brief */}
      <div className="rounded-xl border border-light-primary/30 bg-light-primary-container/15 p-5 space-y-2.5">
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-title-md text-light-primary" aria-hidden="true">auto_awesome</span>
          <h3 className="font-title text-title-md text-light-on-surface">Grounded Risk Monitoring Brief</h3>
        </div>
        <p className="font-body text-body-xs text-light-on-surface-variant">{data.assistantBrief.groundedNotice}</p>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 font-body text-body-xs">
          <div>
            <p className="font-label text-label-xs text-light-on-surface mb-1">Observed Facts</p>
            <ul className="list-disc pl-4 space-y-1 text-light-on-surface-variant">
              {data.assistantBrief.facts.map((f) => <li key={f}>{f}</li>)}
            </ul>
          </div>
          <div>
            <p className="font-label text-label-xs text-light-on-surface mb-1">False-Positive Reminders</p>
            <ul className="list-disc pl-4 space-y-1 text-light-on-surface-variant">
              {data.assistantBrief.falsePositiveReminders.map((f) => <li key={f}>{f}</li>)}
            </ul>
          </div>
          <div>
            <p className="font-label text-label-xs text-light-on-surface mb-1">Recommended Next Steps</p>
            <ul className="list-disc pl-4 space-y-1 text-light-on-surface-variant">
              {data.assistantBrief.recommendations.map((f) => <li key={f}>{f}</li>)}
            </ul>
          </div>
        </div>
      </div>

      {/* Investigation Cases */}
      <div className="rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-3">
        <h3 className="font-title text-title-md text-light-on-surface">Risk Investigation Queue</h3>
        {data.cases.length === 0 ? (
          <p className="font-body text-body-sm text-light-on-surface-variant">
            No suspicious activity investigation cases have been opened yet. No synthetic alerts are generated.
          </p>
        ) : (
          <div className="space-y-3">
            {data.cases.map((c) => (
              <div key={c.id} className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-4 space-y-2 font-body text-body-xs">
                <div className="flex flex-wrap justify-between gap-2">
                  <strong className="text-light-on-surface">{c.id} • {c.category} • {c.subjectRef}</strong>
                  <span className="font-mono text-light-primary">{c.riskLevel.toUpperCase()} ({c.riskScore}/100) • {c.status}</span>
                </div>
                <p>{c.summary}</p>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={noteDrafts[c.id] || ''}
                    onChange={(e) => setNoteDrafts((p) => ({ ...p, [c.id]: e.target.value }))}
                    placeholder="Add investigation note…"
                    className="flex-1 min-w-[200px] rounded border border-light-outline-variant px-2.5 py-1 bg-light-surface"
                  />
                  <button type="button" onClick={() => updateCase(c.id, 'under_review')} className="px-2.5 py-1 rounded border border-light-outline-variant font-label text-label-xs cursor-pointer">Under Review</button>
                  <button type="button" onClick={() => updateCase(c.id, 'escalated')} className="px-2.5 py-1 rounded border border-warning font-label text-label-xs cursor-pointer">Escalate</button>
                  <button type="button" onClick={() => updateCase(c.id, 'dismissed_false_positive', 'Cleared as false positive')} className="px-2.5 py-1 rounded border border-light-outline-variant font-label text-label-xs cursor-pointer">False Positive</button>
                  <button type="button" onClick={() => updateCase(c.id, 'resolved_legitimate', 'Verified legitimate activity')} className="px-2.5 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer">Resolve Legitimate</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Customer Appeals & Governance Safeguards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-2.5">
          <h3 className="font-title text-title-md text-light-on-surface">Customer Review &amp; Appeals</h3>
          {data.appeals.length === 0 ? (
            <p className="font-body text-body-xs text-light-on-surface-variant">No customer appeals submitted.</p>
          ) : (
            data.appeals.map((a) => (
              <div key={a.id} className="rounded border border-light-outline-variant p-3 font-body text-body-xs space-y-1.5">
                <div className="flex justify-between gap-2">
                  <strong>{a.referenceCode} ({a.userEmailMasked})</strong>
                  <span className="font-mono">{a.status}</span>
                </div>
                <p className="text-light-on-surface-variant">{a.explanation}</p>
                <div className="flex gap-2">
                  <button type="button" onClick={() => resolveAppeal(a.id, 'restriction_lifted')} className="px-2.5 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer">Lift Restriction</button>
                  <button type="button" onClick={() => resolveAppeal(a.id, 'upheld')} className="px-2.5 py-1 rounded border border-light-outline-variant font-label text-label-xs cursor-pointer">Uphold</button>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-2.5 font-body text-body-xs">
          <h3 className="font-title text-title-md text-light-on-surface">Approval Gates &amp; Anti-Bias Rules</h3>
          <p className="font-label text-label-xs text-light-on-surface">Require Explicit Super Admin Approval</p>
          <ul className="list-disc pl-4 text-light-on-surface-variant">
            {data.governanceControls.requiresAdminApproval.map((x) => <li key={x}>{x}</li>)}
          </ul>
          <p className="font-label text-label-xs text-light-on-surface pt-2">Excluded from Risk Scoring</p>
          <p className="text-light-on-surface-variant">{data.governanceControls.excludedCharacteristics.join(', ')}.</p>
        </div>
      </div>
    </div>
  );
}
