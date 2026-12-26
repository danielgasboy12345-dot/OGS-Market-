import { useCallback, useEffect, useState } from 'react';
import { TRACKING_STAGE_META } from '../data/catalog';
import type { TrackingStage } from '../data/catalog';

interface ShippingOverviewResponse {
  counts: {
    all: number;
    awaitingSubmission: number;
    processing: number;
    dispatched: number;
    delayed: number;
    failedDelivery: number;
    delivered: number;
    returns: number;
  };
  orders: {
    orderRef: string;
    txRef: string;
    customerEmail: string;
    marketCode: string;
    shippingMethod: string;
    originHub?: string;
    carrierName?: string;
    trackingNumber?: string;
    trackingUrl?: string;
    estimatedDeliveryWindow?: string;
    trackingStage: TrackingStage;
    supplierOrderRef?: string;
    paymentVerified: boolean;
    deliveryConfirmedBy?: string;
    lastSubmissionError?: string;
    submissionAttempts: number;
    maxRetries: number;
  }[];
  carriers: {
    id: string;
    name: string;
    markets: string[];
    integrationStatus: 'sandbox_adapter' | 'not_configured' | 'configured_unverified' | 'verified' | 'degraded' | 'unavailable';
    trackingUrlSupported: boolean;
    webhookSupported: boolean;
    missingRequirement: string;
  }[];
  returnRequests: {
    id: string;
    orderRef: string;
    txRef: string;
    customerEmail: string;
    type: string;
    status: string;
    reason: string;
    supportingDetails: string;
    stageAtSubmission: TrackingStage;
    postDispatchNotice?: string;
    refundRef?: string;
    refundStatus?: string;
    createdAt: string;
  }[];
  failedJobs: {
    id: string;
    timestamp: string;
    jobType: string;
    orderRef?: string;
    supplierId?: string;
    error: string;
    retryable: boolean;
    attempts: number;
    resolved: boolean;
  }[];
  notificationLogs: {
    id: string;
    timestamp: string;
    orderRef: string;
    recipientEmail: string;
    event: string;
    channel: string;
    status: string;
    summary: string;
  }[];
  reconciliation: {
    checkedAt: string;
    totalPaidPhysicalTransactions: number;
    totalTrackedOrders: number;
    missingFulfilmentCount: number;
    failedSubmissionCount: number;
    delayedCount: number;
    failedDeliveryCount: number;
    unconfirmedDeliveredCount: number;
    refundMismatchCount: number;
    pendingReturnRequestsCount: number;
    openFailedJobsCount: number;
    healthy: boolean;
  };
}

interface AdminShippingManagementPanelProps {
  getIdToken: () => Promise<string | null>;
  showToast: (msg: string) => void;
  onRequireStepUp?: (reason: string) => void;
}

export function AdminShippingManagementPanel({
  getIdToken,
  showToast,
  onRequireStepUp,
}: AdminShippingManagementPanelProps) {
  const [data, setData] = useState<ShippingOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [subTab, setSubTab] = useState<'overview' | 'carriers' | 'returns' | 'jobs' | 'notifications'>('overview');
  const [statusFilter, setStatusFilter] = useState('all');
  const [marketFilter, setMarketFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [reconciling, setReconciling] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [adminNote, setAdminNote] = useState('');

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const token = await getIdToken();
      if (!token) return;
      const params = new URLSearchParams();
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (marketFilter !== 'all') params.set('market', marketFilter);
      if (searchQuery.trim()) params.set('search', searchQuery.trim());
      const res = await fetch(`/api/admin/shipping/overview?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const json = (await res.json()) as ShippingOverviewResponse;
      setData(json);
    } catch {
      // ignore transient error
    } finally {
      setLoading(false);
    }
  }, [getIdToken, statusFilter, marketFilter, searchQuery]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  async function handleRunReconciliation() {
    setReconciling(true);
    try {
      const token = await getIdToken();
      if (!token) return;
      const res = await fetch('/api/admin/fulfilment/reconcile', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        await loadOverview();
        showToast('Physical fulfilment reconciliation completed.');
      }
    } finally {
      setReconciling(false);
    }
  }

  async function handleDecideRequest(
    requestId: string,
    decision: 'approve' | 'reject',
    opts?: { initiateRefund?: boolean; markReturned?: boolean },
  ) {
    setDecidingId(requestId);
    try {
      const token = await getIdToken();
      if (!token) return;
      const res = await fetch(`/api/admin/fulfilment/requests/${encodeURIComponent(requestId)}/decision`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision,
          adminNote: adminNote.trim() || undefined,
          initiateRefund: Boolean(opts?.initiateRefund),
          markReturned: Boolean(opts?.markReturned),
        }),
      });
      const json = (await res.json()) as { code?: string; error?: string; ok?: boolean; refundOutcome?: { ok: boolean; error?: string } };
      if (res.status === 403 && json.code === 'STEP_UP_REQUIRED') {
        showToast('Fresh Super Admin verification required to approve/reject return or refund requests.');
        onRequireStepUp?.('Approve/reject return or initiate refund');
        return;
      }
      if (!res.ok || !json.ok) {
        showToast(json.error || 'Could not update request.');
        return;
      }
      if (json.refundOutcome && !json.refundOutcome.ok) {
        showToast(`Request approved, but refund failed: ${json.refundOutcome.error}`);
      } else {
        showToast(`Request ${requestId} ${decision === 'approve' ? 'approved' : 'rejected'}.`);
      }
      setAdminNote('');
      await loadOverview();
    } finally {
      setDecidingId(null);
    }
  }

  const counts = data?.counts || {
    all: 0,
    awaitingSubmission: 0,
    processing: 0,
    dispatched: 0,
    delayed: 0,
    failedDelivery: 0,
    delivered: 0,
    returns: 0,
  };

  return (
    <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-label text-label-md text-light-primary">Phase 12 Shipping Management</p>
          <h2 className="font-headline text-headline-sm text-light-on-surface">
            Carriers, Delivery Tracking, Returns &amp; Reconciliation
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Monitor physical order lifecycle across NG, UK, US, CA, and GH, carrier integrations, failed jobs, and deduplicated customer alerts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={reconciling}
            onClick={handleRunReconciliation}
            className="px-3 py-1.5 rounded border border-light-outline-variant hover:border-light-primary font-label text-label-sm text-light-on-surface cursor-pointer disabled:opacity-50"
          >
            {reconciling ? 'Reconciling...' : 'Run Reconciliation'}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={loadOverview}
            className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
          >
            {loading ? 'Refreshing...' : 'Refresh Shipping'}
          </button>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
        {[
          { label: 'All Physical', value: counts.all },
          { label: 'Awaiting Submit', value: counts.awaitingSubmission },
          { label: 'Processing', value: counts.processing },
          { label: 'Dispatched', value: counts.dispatched },
          { label: 'Delayed', value: counts.delayed },
          { label: 'Failed / Hold', value: counts.failedDelivery },
          { label: 'Delivered', value: counts.delivered },
          { label: 'Open Returns', value: counts.returns },
        ].map((k) => (
          <div
            key={k.label}
            className="rounded border border-light-outline-variant bg-light-surface-container-low p-2.5"
          >
            <p className="font-label text-label-sm text-light-on-surface-variant">{k.label}</p>
            <p className="font-headline text-title-lg text-light-on-surface tabular-nums">{k.value}</p>
          </div>
        ))}
      </div>

      {/* Reconciliation Summary Bar */}
      {data?.reconciliation && (
        <div
          className={`rounded-md border px-3 py-2 font-body text-body-sm flex flex-wrap items-center justify-between gap-2 ${
            data.reconciliation.healthy
              ? 'border-success bg-success-container text-on-success-container'
              : 'border-warning bg-warning-container text-on-warning-container'
          }`}
        >
          <span>
            <strong>Reconciliation:</strong>{' '}
            {data.reconciliation.healthy
              ? 'Payment, supplier submission, and delivery records are aligned.'
              : `${data.reconciliation.missingFulfilmentCount} missing submission(s), ${data.reconciliation.failedSubmissionCount} failed submission(s), ${data.reconciliation.unconfirmedDeliveredCount} unconfirmed delivery mark(s), ${data.reconciliation.refundMismatchCount} refund mismatch(es).`}
          </span>
          <span className="font-mono text-mono-sm">
            Paid Physical Tx: {data.reconciliation.totalPaidPhysicalTransactions} • Tracked: {data.reconciliation.totalTrackedOrders}
          </span>
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center gap-2 border-b border-light-outline-variant pb-2">
        {[
          { id: 'overview', label: `Shipments (${data?.orders.length ?? 0})` },
          { id: 'carriers', label: `Carrier Integrations (${data?.carriers.length ?? 0})` },
          { id: 'returns', label: `Returns & Disputes (${data?.returnRequests.length ?? 0})` },
          { id: 'jobs', label: `Failed Sync Jobs (${data?.failedJobs.length ?? 0})` },
          { id: 'notifications', label: `Notifications (${data?.notificationLogs.length ?? 0})` },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSubTab(tab.id as typeof subTab)}
            className={`px-3 py-1.5 rounded font-label text-label-sm cursor-pointer ${
              subTab === tab.id
                ? 'bg-light-primary text-light-on-primary'
                : 'bg-light-surface-container-low text-light-on-surface hover:bg-light-surface-container'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* SHIPMENTS FILTERED LIST */}
      {subTab === 'overview' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search order ref, email, tracking #..."
              className="flex-1 min-w-[200px] rounded border border-light-outline-variant bg-light-surface px-3 py-1.5 font-body text-body-sm"
            />
            <select
              value={marketFilter}
              onChange={(e) => setMarketFilter(e.target.value)}
              className="rounded border border-light-outline-variant bg-light-surface px-2.5 py-1.5 font-label text-label-sm"
            >
              <option value="all">All Markets</option>
              <option value="NG">Nigeria (NG)</option>
              <option value="UK">United Kingdom (UK)</option>
              <option value="US">United States (US)</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded border border-light-outline-variant bg-light-surface px-2.5 py-1.5 font-label text-label-sm"
            >
              <option value="all">All Statuses</option>
              {Object.entries(TRACKING_STAGE_META).map(([key, meta]) => (
                <option key={key} value={key}>{meta.label}</option>
              ))}
            </select>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left font-body text-body-sm">
              <thead className="border-b border-light-outline-variant text-light-on-surface-variant font-label text-label-sm">
                <tr>
                  <th className="py-2 pr-3">Order / Market</th>
                  <th className="py-2 pr-3">Carrier &amp; Tracking</th>
                  <th className="py-2 pr-3">ETA / Proof</th>
                  <th className="py-2">Stage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant">
                {(!data || data.orders.length === 0) ? (
                  <tr>
                    <td colSpan={4} className="py-4 text-light-on-surface-variant">
                      No physical shipments match the current filter.
                    </td>
                  </tr>
                ) : (
                  data.orders.map((ord) => {
                    const meta = TRACKING_STAGE_META[ord.trackingStage];
                    return (
                      <tr key={ord.orderRef}>
                        <td className="py-2 pr-3">
                          <p className="font-mono text-mono-sm font-semibold">{ord.orderRef}</p>
                          <p className="text-light-on-surface-variant">{ord.marketCode} • {ord.customerEmail}</p>
                        </td>
                        <td className="py-2 pr-3">
                          <p>{ord.carrierName || 'Pending assignment'}</p>
                          <p className="font-mono text-mono-sm text-light-on-surface-variant">
                            {ord.trackingNumber || '—'}
                            {ord.trackingUrl && /^https:\/\//i.test(ord.trackingUrl) && (
                              <>
                                {' '}
                                <a href={ord.trackingUrl} target="_blank" rel="noopener noreferrer" className="text-light-primary underline">
                                  Link
                                </a>
                              </>
                            )}
                          </p>
                        </td>
                        <td className="py-2 pr-3 text-light-on-surface-variant">
                          <p>{ord.estimatedDeliveryWindow || '—'}</p>
                          {ord.deliveryConfirmedBy && <p className="text-success">Confirmed: {ord.deliveryConfirmedBy}</p>}
                        </td>
                        <td className="py-2">
                          <span
                            className={`px-2 py-0.5 rounded font-label text-label-sm ${
                              meta.tone === 'success'
                                ? 'bg-success-container text-on-success-container'
                                : meta.tone === 'error'
                                  ? 'bg-light-error-container text-light-on-error-container'
                                  : meta.tone === 'warning'
                                    ? 'bg-warning-container text-on-warning-container'
                                    : 'bg-light-surface-container text-light-primary'
                            }`}
                          >
                            {meta.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* CARRIER INTEGRATION STATUS */}
      {subTab === 'carriers' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {data?.carriers.map((c) => (
            <div key={c.id} className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <p className="font-title text-title-md text-light-on-surface">{c.name}</p>
                <span
                  className={`px-2 py-0.5 rounded font-label text-label-sm ${
                    c.integrationStatus === 'verified'
                      ? 'bg-success-container text-on-success-container'
                      : c.integrationStatus === 'configured_unverified' || c.integrationStatus === 'sandbox_adapter'
                        ? 'bg-light-surface-container text-light-primary'
                        : c.integrationStatus === 'unavailable'
                          ? 'bg-error-container text-on-error-container'
                          : 'bg-warning-container text-on-warning-container'
                  }`}
                >
                  {c.integrationStatus === 'verified'
                    ? 'Verified'
                    : c.integrationStatus === 'configured_unverified'
                      ? 'Configured (Unverified)'
                      : c.integrationStatus === 'degraded'
                        ? 'Degraded'
                        : c.integrationStatus === 'unavailable'
                          ? 'Unavailable'
                          : c.integrationStatus === 'sandbox_adapter'
                            ? 'Sandbox Adapter'
                            : 'Not Configured'}
                </span>
              </div>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Markets: <strong>{c.markets.join(', ')}</strong> • Webhook: {c.webhookSupported ? 'Supported' : 'Via Supplier'}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">{c.missingRequirement}</p>
            </div>
          ))}
        </div>
      )}

      {/* RETURNS, CANCELLATIONS & DISPUTES QUEUE */}
      {subTab === 'returns' && (
        <div className="space-y-3">
          <input
            type="text"
            value={adminNote}
            onChange={(e) => setAdminNote(e.target.value)}
            placeholder="Optional admin decision note (applied when approving/rejecting below)..."
            className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-1.5 font-body text-body-sm"
          />
          {(!data || data.returnRequests.length === 0) ? (
            <p className="font-body text-body-sm text-light-on-surface-variant">
              No return, cancellation, or supplier dispute requests submitted yet.
            </p>
          ) : (
            <div className="space-y-2">
              {data.returnRequests.map((req) => (
                <div key={req.id} className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-mono text-mono-sm font-semibold">
                      {req.id} • {req.orderRef} ({req.type.replace(/_/g, ' ')})
                    </p>
                    <span className="px-2 py-0.5 rounded bg-light-surface-container text-light-primary font-label text-label-sm">
                      {req.status.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <p className="font-body text-body-sm text-light-on-surface">
                    <strong>Reason:</strong> {req.reason}
                  </p>
                  {req.supportingDetails && (
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      <strong>Details:</strong> {req.supportingDetails}
                    </p>
                  )}
                  {req.postDispatchNotice && (
                    <p className="font-body text-body-sm bg-warning-container text-on-warning-container rounded p-2">
                      {req.postDispatchNotice}
                    </p>
                  )}
                  {req.refundRef && (
                    <p className="font-mono text-mono-sm text-success">
                      Refund Synced: {req.refundStatus} ({req.refundRef})
                    </p>
                  )}
                  {req.status === 'pending_review' && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        disabled={decidingId === req.id}
                        onClick={() => handleDecideRequest(req.id, 'approve')}
                        className="px-2.5 py-1 rounded border border-light-primary text-light-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
                      >
                        Approve Only
                      </button>
                      <button
                        type="button"
                        disabled={decidingId === req.id}
                        onClick={() => handleDecideRequest(req.id, 'approve', { markReturned: true, initiateRefund: true })}
                        className="px-2.5 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
                      >
                        Approve &amp; Refund (Step-Up)
                      </button>
                      <button
                        type="button"
                        disabled={decidingId === req.id}
                        onClick={() => handleDecideRequest(req.id, 'reject')}
                        className="px-2.5 py-1 rounded border border-light-error text-light-error font-label text-label-sm cursor-pointer disabled:opacity-50"
                      >
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* FAILED SYNC JOBS */}
      {subTab === 'jobs' && (
        <div className="space-y-2 max-h-64 overflow-y-auto">
          {(!data || data.failedJobs.length === 0) ? (
            <p className="font-body text-body-sm text-light-on-surface-variant">No failed sync or webhook jobs recorded.</p>
          ) : (
            data.failedJobs.map((job) => (
              <div key={job.id} className="rounded border border-light-error/40 bg-light-error-container/30 p-2.5 font-body text-body-sm">
                <p className="font-mono text-mono-sm font-semibold">
                  [{job.jobType}] {job.orderRef || job.supplierId || 'system'} • Attempts: {job.attempts} • {job.retryable ? 'Retryable' : 'Manual Review'}
                </p>
                <p className="text-light-on-surface">{job.error}</p>
              </div>
            ))
          )}
        </div>
      )}

      {/* NOTIFICATION LOG */}
      {subTab === 'notifications' && (
        <div className="space-y-1.5 max-h-64 overflow-y-auto">
          {(!data || data.notificationLogs.length === 0) ? (
            <p className="font-body text-body-sm text-light-on-surface-variant">No customer shipping notifications logged yet.</p>
          ) : (
            data.notificationLogs.map((n) => (
              <div key={n.id} className="rounded border border-light-outline-variant bg-light-surface-container-low p-2 font-body text-body-sm flex flex-wrap justify-between gap-2">
                <span>
                  <strong className="font-mono text-mono-sm">{n.orderRef}</strong> [{n.channel.toUpperCase()}] {n.event.replace(/_/g, ' ')} — {n.recipientEmail}
                </span>
                <span className="font-label text-label-sm text-light-primary">{n.status.replace(/_/g, ' ')}</span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
