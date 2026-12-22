import { useCallback, useEffect, useState } from 'react';

interface InfraOverview {
  uptimeSeconds: number;
  nodeVersion: string;
  memory: { heapUsedMb: number; rssMb: number };
  requests: {
    total: number;
    lastHour: number;
    errors5xx: number;
    client4xx: number;
    rateLimited429: number;
    errorRatePct: number;
    latencyMs: { p50: number; p95: number; p99: number; sampleSize: number };
    gzipResponses: number;
    bytesSavedByGzip: number;
    byGroup: Array<{ group: string; count: number; errors: number; avgMs: number }>;
  };
  cachingPolicy: { publicAllowlist: string[]; privateRule: string };
  circuitBreakers: Array<{
    service: string;
    state: 'closed' | 'open' | 'half_open';
    failureCount: number;
    successCount: number;
    lastError?: string;
  }>;
  thresholds: {
    apiRequestsPerHourWarn: number;
    errorRatePctWarn: number;
    heapUsedMbWarn: number;
    tmpLedgerMbWarn: number;
  };
  activeAlerts: string[];
  tmpLedgers: { count: number; totalMb: number };
  deploymentReadiness: Record<string, boolean>;
  costMonitoring: {
    exactBillingConnected: boolean;
    note: string;
    estimatedItems: Array<{ service: string; metric: string; billingSource: string }>;
  };
  databaseScalabilityChecklist: Array<{ item: string; status: string }>;
}

type LaunchMode = 'admin_only' | 'restricted_beta' | 'limited_public' | 'full_public';

interface LaunchControlState {
  mode: LaunchMode;
  betaAllowlistEmails: string[];
  publicBannerMessage: string;
  flags: {
    checkoutEnabled: boolean;
    digitalPurchasesEnabled: boolean;
    subscriptionPurchasesEnabled: boolean;
    liveChatEnabled: boolean;
    newsletterEnabled: boolean;
    customerReviewsEnabled: boolean;
  };
  updatedAt: string;
  updatedBy: string;
}

interface ReadinessOverview {
  environment: string;
  paymentMode: string;
  livePaymentsEnabled: boolean;
  mixingWarnings: string[];
  launchControl: LaunchControlState;
  missingRequiredLiveCount: number;
  criticalBlockers: string[];
  readyForControlledPublicLaunch: boolean;
  controlledLaunchAssessment: string;
  envChecklist: Array<{ name: string; group: string; status: 'configured' | 'placeholder' | 'missing'; requiredForLive: boolean }>;
  incidentPlaybook: Array<{ step: number; action: string; detail: string }>;
}

export function AdminInfrastructureCentre({
  adminFetch,
  onToast,
}: {
  adminFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onToast: (msg: string) => void;
}) {
  const [data, setData] = useState<InfraOverview | null>(null);
  const [readiness, setReadiness] = useState<ReadinessOverview | null>(null);
  const [allowlistDraft, setAllowlistDraft] = useState('');
  const [bannerDraft, setBannerDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [savingLaunch, setSavingLaunch] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [infraRes, readyRes] = await Promise.all([
        adminFetch('/api/admin/infrastructure/overview'),
        adminFetch('/api/admin/production/readiness'),
      ]);
      const json = (await infraRes.json()) as { ok?: boolean } & InfraOverview;
      if (infraRes.ok && json.ok) setData(json);
      else onToast('Unable to load infrastructure overview.');

      if (readyRes.ok) {
        const rJson = (await readyRes.json()) as { ok?: boolean } & ReadinessOverview;
        if (rJson.ok) {
          setReadiness(rJson);
          setAllowlistDraft(rJson.launchControl.betaAllowlistEmails.join(', '));
          setBannerDraft(rJson.launchControl.publicBannerMessage);
        }
      }
    } catch {
      onToast('Network error loading infrastructure metrics.');
    } finally {
      setLoading(false);
    }
  }, [adminFetch, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleResetCircuit(service: string) {
    const res = await adminFetch(`/api/admin/infrastructure/circuits/${encodeURIComponent(service)}/reset`, {
      method: 'POST',
    });
    if (res.ok) {
      onToast(`Reset circuit breaker for ${service}`);
      load();
    }
  }

  async function updateLaunch(patch: Partial<LaunchControlState> & { explicitConfirmation?: boolean }) {
    setSavingLaunch(true);
    try {
      const res = await adminFetch('/api/admin/production/launch-control', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (res.ok && json.ok) {
        onToast('Controlled launch configuration updated.');
        load();
      } else {
        onToast(json.error || 'Step-up verification or confirmation required.');
      }
    } catch {
      onToast('Network error updating launch control.');
    } finally {
      setSavingLaunch(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="rounded-xl border border-light-outline-variant bg-light-surface p-6 font-body text-body-sm text-light-on-surface-variant">
        Loading infrastructure telemetry &amp; production readiness…
      </div>
    );
  }
  if (!data) return null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-headline text-headline-sm text-light-on-surface">
            Infrastructure, Performance &amp; Production Readiness
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Real in-process API latency, memory, gzip savings, circuit breakers, deployment readiness, and controlled launch mode.
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          className="px-3.5 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer"
        >
          Refresh Metrics
        </button>
      </div>

      {data.activeAlerts.length > 0 && (
        <div role="alert" className="rounded-xl border border-warning bg-warning-container/40 p-4 space-y-1 font-body text-body-xs">
          <p className="font-label text-label-xs text-light-on-surface">Active Threshold Alerts</p>
          {data.activeAlerts.map((a) => (
            <p key={a}>• {a}</p>
          ))}
        </div>
      )}

      {readiness && (
        <div className="rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="font-title text-title-md text-light-on-surface">Controlled Launch &amp; Environment Separation</h3>
              <p className="font-body text-body-xs text-light-on-surface-variant mt-0.5">{readiness.controlledLaunchAssessment}</p>
            </div>
            <div className="flex flex-wrap gap-2 font-mono text-body-xs">
              <span className="rounded border border-light-outline-variant px-2.5 py-1">env: {readiness.environment}</span>
              <span className="rounded border border-light-outline-variant px-2.5 py-1">payments: {readiness.paymentMode}</span>
              <span className="rounded border border-light-outline-variant px-2.5 py-1">launch: {readiness.launchControl.mode}</span>
            </div>
          </div>

          {readiness.mixingWarnings.length > 0 && (
            <div role="alert" className="rounded-lg border border-error bg-error-container/30 p-3 font-body text-body-xs space-y-1">
              <p className="font-label text-label-xs text-error">Environment Separation Warnings</p>
              {readiness.mixingWarnings.map((w) => (
                <p key={w}>• {w}</p>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-3">
              <p className="font-label text-label-xs text-light-on-surface">Launch Mode (enforced on checkout API)</p>
              <div className="flex flex-wrap gap-2">
                {(['admin_only', 'restricted_beta', 'limited_public', 'full_public'] as LaunchMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={savingLaunch}
                    onClick={() => updateLaunch({ mode: m, explicitConfirmation: m === 'full_public' })}
                    className={`px-3 py-1.5 rounded-lg border font-mono text-body-xs cursor-pointer ${
                      readiness.launchControl.mode === m
                        ? 'bg-light-primary text-light-on-primary border-light-primary'
                        : 'border-light-outline-variant text-light-on-surface'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              <div className="space-y-1.5">
                <label className="block font-body text-body-xs text-light-on-surface-variant">
                  Beta allowlist emails (comma-separated, used in restricted_beta)
                </label>
                <input
                  type="text"
                  value={allowlistDraft}
                  onChange={(e) => setAllowlistDraft(e.target.value)}
                  placeholder="tester1@example.com, tester2@example.com"
                  className="w-full rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-1.5 font-body text-body-xs"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block font-body text-body-xs text-light-on-surface-variant">Public preview banner message</label>
                <input
                  type="text"
                  value={bannerDraft}
                  onChange={(e) => setBannerDraft(e.target.value)}
                  className="w-full rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-1.5 font-body text-body-xs"
                />
              </div>
              <button
                type="button"
                disabled={savingLaunch}
                onClick={() =>
                  updateLaunch({
                    betaAllowlistEmails: allowlistDraft.split(',').map((s) => s.trim()).filter(Boolean),
                    publicBannerMessage: bannerDraft,
                  })
                }
                className="px-3.5 py-1.5 rounded-lg bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer"
              >
                Save Allowlist &amp; Banner
              </button>
            </div>

            <div className="space-y-2.5">
              <p className="font-label text-label-xs text-light-on-surface">Feature Flags</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {(Object.entries(readiness.launchControl.flags) as Array<[keyof LaunchControlState['flags'], boolean]>).map(([key, enabled]) => (
                  <button
                    key={key}
                    type="button"
                    disabled={savingLaunch}
                    onClick={() => updateLaunch({ flags: { ...readiness.launchControl.flags, [key]: !enabled } })}
                    className="flex items-center justify-between rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-2 font-body text-body-xs cursor-pointer"
                  >
                    <span className="truncate">{key}</span>
                    <span className={`font-mono ${enabled ? 'text-success' : 'text-error'}`}>{enabled ? 'ON' : 'OFF'}</span>
                  </button>
                ))}
              </div>
              <p className="font-body text-body-xs text-light-on-surface-variant">
                Required production env vars missing: <strong>{readiness.missingRequiredLiveCount}</strong>. Payment mode remains locked to <strong>{readiness.paymentMode}</strong>.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2 border-t border-light-outline-variant">
            <div className="space-y-1.5">
              <p className="font-label text-label-xs text-light-on-surface">Critical Production Blockers ({readiness.criticalBlockers.length})</p>
              <ul className="space-y-1 font-body text-body-xs text-light-on-surface-variant">
                {readiness.criticalBlockers.map((b) => (
                  <li key={b}>• {b}</li>
                ))}
              </ul>
            </div>
            <div className="space-y-1.5">
              <p className="font-label text-label-xs text-light-on-surface">Incident Response Playbook</p>
              <ol className="space-y-1 font-body text-body-xs text-light-on-surface-variant">
                {readiness.incidentPlaybook.map((s) => (
                  <li key={s.step}><strong>{s.step}. {s.action}:</strong> {s.detail}</li>
                ))}
              </ol>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          ['API Requests', data.requests.total.toLocaleString(), `${data.requests.lastHour} in last hour`],
          ['Latency p50 / p95', `${data.requests.latencyMs.p50} / ${data.requests.latencyMs.p95} ms`, `p99: ${data.requests.latencyMs.p99} ms`],
          ['Error Rate (5xx)', `${data.requests.errorRatePct}%`, `429 limited: ${data.requests.rateLimited429}`],
          ['Memory (Heap / RSS)', `${data.memory.heapUsedMb} / ${data.memory.rssMb} MB`, `Gzip saved ${(data.requests.bytesSavedByGzip / 1024).toFixed(1)} KB`],
        ].map(([label, val, sub]) => (
          <div key={label} className="rounded-xl border border-light-outline-variant bg-light-surface p-4">
            <p className="font-body text-body-xs text-light-on-surface-variant">{label}</p>
            <p className="font-headline text-headline-sm text-light-on-surface tabular-nums mt-1">{val}</p>
            <p className="font-body text-body-xs text-light-on-surface-variant mt-0.5">{sub}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-3">
          <h3 className="font-title text-title-md text-light-on-surface">Circuit Breakers (Fault Tolerance)</h3>
          <div className="space-y-2">
            {data.circuitBreakers.map((c) => (
              <div key={c.service} className="flex items-center justify-between gap-2 rounded border border-light-outline-variant bg-light-surface-container-low p-2.5 font-body text-body-xs">
                <div>
                  <strong className="font-mono">{c.service}</strong>
                  <span className="ml-2 text-light-on-surface-variant">ok: {c.successCount} / fail: {c.failureCount}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`font-mono ${c.state === 'closed' ? 'text-success' : 'text-error'}`}>{c.state}</span>
                  {c.state !== 'closed' && (
                    <button type="button" onClick={() => handleResetCircuit(c.service)} className="px-2 py-0.5 rounded border border-light-outline-variant font-label text-label-xs cursor-pointer">
                      Reset
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-3">
          <h3 className="font-title text-title-md text-light-on-surface">Usage &amp; Cost Monitoring</h3>
          <p className="font-body text-body-xs text-light-on-surface-variant">{data.costMonitoring.note}</p>
          <div className="divide-y divide-light-outline-variant font-body text-body-xs">
            {data.costMonitoring.estimatedItems.map((it) => (
              <div key={it.service} className="py-2 flex justify-between gap-2">
                <div>
                  <strong className="text-light-on-surface">{it.service}</strong>
                  <p className="text-light-on-surface-variant">{it.billingSource}</p>
                </div>
                <span className="font-mono text-right">{it.metric}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-2.5">
          <h3 className="font-title text-title-md text-light-on-surface">Scalability &amp; Database Checklist</h3>
          {data.databaseScalabilityChecklist.map((row) => (
            <div key={row.item} className="flex justify-between gap-2 font-body text-body-xs">
              <span>{row.item}</span>
              <span className="font-mono text-light-primary">{row.status}</span>
            </div>
          ))}
        </div>

        <div className="rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-2">
          <h3 className="font-title text-title-md text-light-on-surface">Safe Caching Policy</h3>
          <p className="font-body text-body-xs text-light-on-surface-variant">{data.cachingPolicy.privateRule}</p>
          <ul className="list-disc pl-5 font-mono text-body-xs text-light-on-surface-variant">
            {data.cachingPolicy.publicAllowlist.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
