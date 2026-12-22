import { useCallback, useEffect, useState } from 'react';

type AutoSubTab = 'workflows' | 'briefing' | 'executions' | 'failures' | 'approvals' | 'permissions';

interface WorkflowItem {
  id: string;
  name: string;
  domain: string;
  description: string;
  reusesModule: string;
  permissionLevel: 'auto_permitted' | 'approval_required';
  status: 'active' | 'paused' | 'failed' | 'awaiting_approval';
  enabled: boolean;
  schedulePreset: string;
  maxRetries: number;
  timeoutMs: number;
  requiresExternalCredentials: boolean;
  externalCredentialNote?: string;
  lastExecutionId?: string;
  lastRunAt?: string;
  lastRunOutcome?: string;
  lastRunSummary?: string;
  nextRunAt?: string;
  consecutiveFailures: number;
  totalRuns: number;
  totalFailures: number;
}

interface AutomationOverview {
  generatedAt: string;
  scheduler: {
    mode: string;
    enabled: boolean;
    active: boolean;
    tickIntervalMinutes: number;
    lastTickAt: string | null;
    note: string;
  };
  storageNotice: string;
  permissionsMatrix: {
    autoPermitted: string[];
    approvalRequired: string[];
  };
  workflows: WorkflowItem[];
  executions: Array<{
    executionId: string;
    workflowName: string;
    domain: string;
    trigger: string;
    idempotencyKey: string;
    actor: string;
    attempt: number;
    startedAt: string;
    durationMs: number;
    outcome: string;
    summary: string;
  }>;
  failureQueue: Array<{
    id: string;
    workflowName: string;
    domain: string;
    failedAt: string;
    attemptsUsed: number;
    maxRetries: number;
    errorMessage: string;
    status: string;
  }>;
  approvals: Array<{
    id: string;
    actionCategory: string;
    title: string;
    reason: string;
    requestedBy: string;
    requestedAt: string;
    status: 'pending' | 'approved' | 'rejected';
    decidedBy?: string;
    decisionNote?: string;
  }>;
  briefing: {
    generatedAt: string;
    confirmedFacts: string[];
    estimatesAndUnconfigured: string[];
    recommendations: string[];
    guardrail: string;
  };
}

export function AdminAutomationCentre({
  adminFetch,
  onToast,
}: {
  adminFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onToast: (msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<AutoSubTab>('workflows');
  const [data, setData] = useState<AutomationOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [runningId, setRunningId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await adminFetch('/api/admin/automation/overview');
      const json = (await res.json()) as AutomationOverview & { error?: string };
      if (!res.ok) {
        setError(json.error || 'Unable to load automation overview.');
        return;
      }
      setData(json);
    } catch {
      setError('Network error loading automation centre.');
    } finally {
      setLoading(false);
    }
  }, [adminFetch]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleRunWorkflow(wfId: string) {
    setRunningId(wfId);
    try {
      const res = await adminFetch(`/api/admin/automation/workflows/${encodeURIComponent(wfId)}/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; execution?: { outcome: string; summary: string } };
      if (!res.ok) {
        onToast(json.error || 'Execution blocked or failed');
      } else {
        onToast(`Workflow ${json.execution?.outcome || 'done'}: ${json.execution?.summary?.slice(0, 70) || ''}`);
      }
      await load();
    } finally {
      setRunningId(null);
    }
  }

  async function handleToggleWorkflow(wf: WorkflowItem) {
    const res = await adminFetch(`/api/admin/automation/workflows/${encodeURIComponent(wf.id)}/config`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: !wf.enabled }),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok) {
      onToast(json.error || 'Could not update workflow');
      return;
    }
    onToast(`${wf.name} ${!wf.enabled ? 'activated' : 'paused'}`);
    load();
  }

  async function handleScheduleChange(wfId: string, schedulePreset: string) {
    const res = await adminFetch(`/api/admin/automation/workflows/${encodeURIComponent(wfId)}/config`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schedulePreset }),
    });
    if (res.ok) {
      onToast(`Schedule updated to ${schedulePreset}`);
      load();
    }
  }

  async function handleRetry(failId: string) {
    const res = await adminFetch(`/api/admin/automation/failures/${encodeURIComponent(failId)}/retry`, {
      method: 'POST',
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    onToast(res.ok ? 'Retry completed' : json.error || 'Retry failed');
    load();
  }

  async function handleDecision(aprId: string, decision: 'approved' | 'rejected') {
    const res = await adminFetch(`/api/admin/automation/approvals/${encodeURIComponent(aprId)}/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, decisionNote: `Decided by Super Admin (${decision})` }),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    onToast(res.ok ? `Approval marked ${decision}` : json.error || 'Decision failed');
    load();
  }

  const tabs: { id: AutoSubTab; label: string }[] = [
    { id: 'workflows', label: 'Workflows & Schedules' },
    { id: 'briefing', label: 'AI Operations Briefing' },
    { id: 'executions', label: 'Execution History' },
    { id: 'failures', label: 'Failure Queue' },
    { id: 'approvals', label: 'Approval Queue' },
    { id: 'permissions', label: 'Permission Levels' },
  ];

  const statusTone = (status: string) => {
    if (status === 'active' || status === 'succeeded' || status === 'approved' || status === 'resolved') {
      return 'bg-success-container text-on-success-container';
    }
    if (status === 'failed' || status === 'max_retries_exceeded' || status === 'rejected') {
      return 'bg-error-container text-on-error-container';
    }
    if (status === 'awaiting_approval' || status === 'pending' || status === 'degraded' || status === 'pending_retry') {
      return 'bg-warning-container text-on-warning-container';
    }
    return 'bg-light-surface-variant text-light-on-surface-variant';
  };

  return (
    <section className="space-y-gutter-lg">
      <div className="flex flex-wrap items-start justify-between gap-gutter-md">
        <div>
          <h2 className="font-headline text-headline-sm text-light-on-surface">
            Central Automation Centre
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Super Admin orchestration hub reusing existing order, payment, supplier, digital, subscription, support, and BI services with idempotency, retry limits, and approval gates.
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          className="px-3 py-1.5 rounded border border-light-outline text-light-on-surface font-label text-label-sm cursor-pointer"
        >
          Refresh
        </button>
      </div>

      {data && (
        <div className="p-3 rounded-lg border border-light-outline-variant bg-light-surface-container-low font-body text-body-xs text-light-on-surface-variant space-y-1">
          <p>
            <strong className="text-light-on-surface">Scheduler Status:</strong>{' '}
            {data.scheduler.active ? 'Active (in-process)' : 'Stopped'} • Ticks every {data.scheduler.tickIntervalMinutes} min • Last tick:{' '}
            {data.scheduler.lastTickAt ? new Date(data.scheduler.lastTickAt).toLocaleString() : 'Waiting for first tick'}. {data.scheduler.note}
          </p>
          <p>{data.storageNotice}</p>
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-b border-light-outline-variant pb-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id)}
            className={`px-3 py-1.5 rounded-md font-label text-label-sm cursor-pointer ${
              subTab === t.id
                ? 'bg-light-primary text-light-on-primary'
                : 'text-light-on-surface-variant hover:bg-light-surface-container-low'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading && <p className="font-body text-body-sm text-light-on-surface-variant">Loading workflows…</p>}
      {error && <p className="font-body text-body-sm text-error">{error}</p>}

      {!loading && data && subTab === 'workflows' && (
        <div className="space-y-3">
          {data.workflows.map((wf) => (
            <div key={wf.id} className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-1 max-w-2xl">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-title text-title-sm text-light-on-surface">{wf.name}</h3>
                    <span className={`px-2 py-0.5 rounded-full font-label text-label-xs uppercase ${statusTone(wf.status)}`}>
                      {wf.status.replace(/_/g, ' ')}
                    </span>
                    <span className="px-2 py-0.5 rounded border border-light-outline-variant font-mono text-mono-xs text-light-on-surface-variant">
                      {wf.domain}
                    </span>
                  </div>
                  <p className="font-body text-body-xs text-light-on-surface-variant">{wf.description}</p>
                  <p className="font-mono text-mono-xs text-light-on-surface-variant">Reuses: {wf.reusesModule}</p>
                  {wf.requiresExternalCredentials && wf.externalCredentialNote && (
                    <p className="font-body text-body-xs text-warning">{wf.externalCredentialNote}</p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {wf.permissionLevel === 'auto_permitted' ? (
                    <>
                      <select
                        aria-label={`Schedule for ${wf.name}`}
                        value={wf.schedulePreset}
                        onChange={(e) => handleScheduleChange(wf.id, e.target.value)}
                        className="px-2 py-1 rounded border border-light-outline font-body text-body-xs"
                      >
                        <option value="manual">Manual only</option>
                        <option value="hourly">Hourly</option>
                        <option value="every_6h">Every 6h</option>
                        <option value="daily">Daily</option>
                        <option value="weekly">Weekly</option>
                        <option value="monthly">Monthly</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => handleToggleWorkflow(wf)}
                        className="px-2.5 py-1 rounded border border-light-outline font-label text-label-xs cursor-pointer"
                      >
                        {wf.enabled ? 'Pause' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        disabled={runningId === wf.id}
                        onClick={() => handleRunWorkflow(wf.id)}
                        className="px-3 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-xs disabled:opacity-50 cursor-pointer"
                      >
                        {runningId === wf.id ? 'Running…' : 'Run Now'}
                      </button>
                    </>
                  ) : (
                    <span className="px-2.5 py-1 rounded border border-warning text-warning font-label text-label-xs">
                      Approval Required
                    </span>
                  )}
                </div>
              </div>

              <div className="pt-2 border-t border-light-outline-variant flex flex-wrap gap-x-6 gap-y-1 font-body text-body-xs text-light-on-surface-variant">
                <span>Runs: {wf.totalRuns} (Failures: {wf.totalFailures})</span>
                <span>Max retries: {wf.maxRetries} • Timeout: {Math.round(wf.timeoutMs / 1000)}s</span>
                <span>Last run: {wf.lastRunAt ? new Date(wf.lastRunAt).toLocaleString() : 'Never'}</span>
                <span>Next run: {wf.nextRunAt ? new Date(wf.nextRunAt).toLocaleString() : 'Manual / paused'}</span>
              </div>
              {wf.lastRunSummary && (
                <p className="font-body text-body-xs text-light-on-surface">
                  Latest result ({wf.lastRunOutcome}): {wf.lastRunSummary}
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      {!loading && data && subTab === 'briefing' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
            <h3 className="font-title text-title-sm text-light-on-surface">Confirmed Facts (Server Records)</h3>
            <ul className="list-disc pl-5 space-y-1 font-body text-body-sm text-light-on-surface-variant">
              {data.briefing.confirmedFacts.map((f, i) => <li key={i}>{f}</li>)}
            </ul>
          </div>
          <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
            <h3 className="font-title text-title-sm text-light-on-surface">Estimates, Runtime Limits &amp; Unconfigured Items</h3>
            <ul className="list-disc pl-5 space-y-1 font-body text-body-sm text-light-on-surface-variant">
              {data.briefing.estimatesAndUnconfigured.map((f, i) => <li key={i}>{f}</li>)}
            </ul>
          </div>
          <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
            <h3 className="font-title text-title-sm text-light-on-surface">Recommendations (Action Requires Approval)</h3>
            <ul className="list-disc pl-5 space-y-1 font-body text-body-sm text-light-on-surface-variant">
              {data.briefing.recommendations.map((f, i) => <li key={i}>{f}</li>)}
            </ul>
            <p className="pt-2 font-body text-body-xs text-light-on-surface-variant italic">{data.briefing.guardrail}</p>
          </div>
        </div>
      )}

      {!loading && data && subTab === 'executions' && (
        <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
          {data.executions.length === 0 ? (
            <p className="font-body text-body-sm text-light-on-surface-variant">No workflow executions recorded yet.</p>
          ) : (
            <div className="divide-y divide-light-outline-variant">
              {data.executions.map((ex) => (
                <div key={ex.executionId} className="py-2 space-y-0.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-label text-label-sm text-light-on-surface">
                      {ex.workflowName} ({ex.trigger})
                    </span>
                    <span className={`px-2 py-0.5 rounded-full font-label text-label-xs ${statusTone(ex.outcome)}`}>
                      {ex.outcome}
                    </span>
                  </div>
                  <p className="font-body text-body-xs text-light-on-surface-variant">{ex.summary}</p>
                  <p className="font-mono text-mono-xs text-light-on-surface-variant">
                    ID: {ex.executionId} • Key: {ex.idempotencyKey} • {ex.durationMs}ms • {new Date(ex.startedAt).toLocaleString()}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {!loading && data && subTab === 'failures' && (
        <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
          {data.failureQueue.length === 0 ? (
            <p className="font-body text-body-sm text-light-on-surface-variant">Failure queue is empty.</p>
          ) : (
            <div className="divide-y divide-light-outline-variant">
              {data.failureQueue.map((f) => (
                <div key={f.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-label text-label-sm">{f.workflowName} ({f.attemptsUsed}/{f.maxRetries} attempts)</p>
                    <p className="font-body text-body-xs text-error">{f.errorMessage}</p>
                  </div>
                  {f.status === 'pending_retry' ? (
                    <button
                      type="button"
                      onClick={() => handleRetry(f.id)}
                      className="px-3 py-1 rounded border border-light-primary text-light-primary font-label text-label-xs cursor-pointer"
                    >
                      Safe Retry
                    </button>
                  ) : (
                    <span className={`px-2 py-0.5 rounded-full font-label text-label-xs ${statusTone(f.status)}`}>
                      {f.status.replace(/_/g, ' ')}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {!loading && data && subTab === 'approvals' && (
        <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
          {data.approvals.length === 0 ? (
            <p className="font-body text-body-sm text-light-on-surface-variant">
              No pending sensitive approvals. Refunds, adjustments, deletions, suspensions, and security/admin changes require explicit approval here.
            </p>
          ) : (
            <div className="divide-y divide-light-outline-variant">
              {data.approvals.map((a) => (
                <div key={a.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-label text-label-sm">{a.title}</p>
                    <p className="font-body text-body-xs text-light-on-surface-variant">
                      {a.actionCategory.replace(/_/g, ' ')} • {a.reason} • Requested by {a.requestedBy}
                    </p>
                  </div>
                  {a.status === 'pending' ? (
                    <div className="flex gap-2">
                      <button type="button" onClick={() => handleDecision(a.id, 'approved')} className="px-3 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer">
                        Approve
                      </button>
                      <button type="button" onClick={() => handleDecision(a.id, 'rejected')} className="px-3 py-1 rounded border border-error text-error font-label text-label-xs cursor-pointer">
                        Reject
                      </button>
                    </div>
                  ) : (
                    <span className={`px-2 py-0.5 rounded-full font-label text-label-xs ${statusTone(a.status)}`}>
                      {a.status}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {!loading && data && subTab === 'permissions' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
          <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
            <h3 className="font-title text-title-sm text-success">Automatic Actions Permitted</h3>
            <ul className="list-disc pl-5 space-y-1 font-body text-body-sm text-light-on-surface-variant">
              {data.permissionsMatrix.autoPermitted.map((x, i) => <li key={i}>{x}</li>)}
            </ul>
          </div>
          <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
            <h3 className="font-title text-title-sm text-warning">Explicit Super Admin Approval Required</h3>
            <ul className="list-disc pl-5 space-y-1 font-body text-body-sm text-light-on-surface-variant">
              {data.permissionsMatrix.approvalRequired.map((x, i) => <li key={i}>{x}</li>)}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
