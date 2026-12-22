import { useState } from 'react';
import type { CurrencyCode, PaymentProviderId } from '../data/catalog';

export type AdminDisputeStatus =
  | 'open'
  | 'under_review'
  | 'evidence_submitted'
  | 'won'
  | 'lost'
  | 'closed';

export interface AdminPaymentDispute {
  disputeId: string;
  txRef: string;
  orderRef: string;
  providerId: PaymentProviderId;
  providerDisputeId?: string;
  customerEmail: string;
  amountUsd: number;
  transactionAmount: number;
  currency: CurrencyCode;
  type: 'chargeback' | 'inquiry' | 'fraud_alert' | 'payment_dispute';
  status: AdminDisputeStatus;
  reason: string;
  evidenceSummary?: string;
  resolutionNote?: string;
  source: 'webhook' | 'admin_manual';
  dueAt?: string;
  createdAt: string;
  updatedAt: string;
  resolvedBy?: string;
  resolvedAt?: string;
}

const DISPUTE_BADGE: Record<AdminDisputeStatus, string> = {
  open: 'bg-light-error-container text-light-on-error-container',
  under_review: 'bg-warning-container text-on-warning-container',
  evidence_submitted: 'bg-light-surface-container text-light-primary',
  won: 'bg-success-container text-on-success-container',
  lost: 'bg-light-error-container text-light-on-error-container',
  closed: 'bg-light-surface-variant text-light-on-surface-variant',
};

export function AdminPaymentDisputesPanel({
  disputes,
  adminFetch,
  onRequireStepUp,
  onChanged,
  showToast,
}: {
  disputes: AdminPaymentDispute[];
  adminFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onRequireStepUp?: (retryFn: () => Promise<void>) => void;
  onChanged: () => Promise<void>;
  showToast: (msg: string) => void;
}) {
  const [formOpen, setFormOpen] = useState(false);
  const [txRef, setTxRef] = useState('');
  const [type, setType] = useState<AdminPaymentDispute['type']>('chargeback');
  const [reason, setReason] = useState('');
  const [providerDisputeId, setProviderDisputeId] = useState('');
  const [evidenceSummary, setEvidenceSummary] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  async function handleCreateDispute(e: React.FormEvent) {
    e.preventDefault();
    if (!txRef.trim() || !reason.trim()) {
      showToast('Transaction reference and dispute reason are required.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await adminFetch('/api/admin/payments/disputes', {
        method: 'POST',
        body: JSON.stringify({
          txRef: txRef.trim(),
          type,
          reason: reason.trim(),
          providerDisputeId: providerDisputeId.trim() || undefined,
          evidenceSummary: evidenceSummary.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        showToast(data.error || 'Could not record payment dispute.');
        return;
      }
      showToast('Chargeback / dispute logged for review (no auto-refund issued).');
      setTxRef('');
      setReason('');
      setProviderDisputeId('');
      setEvidenceSummary('');
      setFormOpen(false);
      await onChanged();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateStatus(disputeId: string, nextStatus: AdminDisputeStatus) {
    setUpdatingId(disputeId);
    try {
      const res = await adminFetch(
        `/api/admin/payments/disputes/${encodeURIComponent(disputeId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            status: nextStatus,
            resolutionNote: `Status updated to ${nextStatus.replace(/_/g, ' ')} by Super Admin.`,
          }),
        },
      );
      const data = (await res.json().catch(() => ({}))) as {
        code?: string;
        error?: string;
      };
      if (res.status === 403 && data.code === 'STEP_UP_REQUIRED' && onRequireStepUp) {
        onRequireStepUp(async () => {
          await handleUpdateStatus(disputeId, nextStatus);
        });
        return;
      }
      if (!res.ok) {
        showToast(data.error || 'Could not update dispute status.');
        return;
      }
      showToast(`Dispute ${disputeId} updated to ${nextStatus.replace(/_/g, ' ')}.`);
      await onChanged();
    } finally {
      setUpdatingId(null);
    }
  }

  const openCount = disputes.filter(
    (d) => d.status === 'open' || d.status === 'under_review' || d.status === 'evidence_submitted',
  ).length;

  return (
    <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-headline text-title-lg text-light-on-surface">
            Chargebacks &amp; Payment Disputes ({disputes.length})
          </h3>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Signed provider dispute webhooks and manual cases are logged here with immutable audit records. Disputes never trigger automatic refunds without Super Admin approval.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="px-2.5 py-0.5 rounded-full bg-light-surface-container text-light-primary font-label text-label-sm">
            {openCount} open
          </span>
          <button
            type="button"
            onClick={() => setFormOpen((v) => !v)}
            className="px-3 py-1.5 rounded border border-light-primary text-light-primary bg-light-surface font-label text-label-sm cursor-pointer"
          >
            {formOpen ? 'Close Form' : '+ Log Dispute'}
          </button>
        </div>
      </div>

      {formOpen && (
        <form
          onSubmit={handleCreateDispute}
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 p-gutter-md rounded-md border border-light-outline-variant bg-light-surface-container-low font-body text-body-sm"
        >
          <input
            type="text"
            required
            value={txRef}
            onChange={(e) => setTxRef(e.target.value)}
            placeholder="TX or Order Ref *"
            aria-label="Dispute transaction reference"
            className="rounded border border-light-outline-variant bg-light-surface px-3 py-1.5"
          />
          <select
            value={type}
            onChange={(e) => setType(e.target.value as AdminPaymentDispute['type'])}
            aria-label="Dispute type"
            className="rounded border border-light-outline-variant bg-light-surface px-3 py-1.5"
          >
            <option value="chargeback">Chargeback</option>
            <option value="payment_dispute">Payment Dispute</option>
            <option value="inquiry">Bank Inquiry</option>
            <option value="fraud_alert">Fraud Alert</option>
          </select>
          <input
            type="text"
            value={providerDisputeId}
            onChange={(e) => setProviderDisputeId(e.target.value)}
            placeholder="Provider Dispute ID (optional)"
            aria-label="Provider dispute ID"
            className="rounded border border-light-outline-variant bg-light-surface px-3 py-1.5"
          />
          <input
            type="text"
            required
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Reason / Claim *"
            aria-label="Dispute reason"
            className="rounded border border-light-outline-variant bg-light-surface px-3 py-1.5"
          />
          <input
            type="text"
            value={evidenceSummary}
            onChange={(e) => setEvidenceSummary(e.target.value)}
            placeholder="Evidence summary (optional)"
            aria-label="Evidence summary"
            className="sm:col-span-2 lg:col-span-3 rounded border border-light-outline-variant bg-light-surface px-3 py-1.5"
          />
          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer disabled:opacity-50"
          >
            {submitting ? 'Logging...' : 'Record Dispute'}
          </button>
        </form>
      )}

      {disputes.length === 0 ? (
        <p className="font-body text-body-sm text-light-on-surface-variant">
          Zero chargebacks or payment disputes recorded.
        </p>
      ) : (
        <div className="overflow-x-auto border border-light-outline-variant rounded-md">
          <table className="w-full text-left font-body text-body-sm">
            <thead className="bg-light-surface-container-low border-b border-light-outline-variant font-label text-label-sm text-light-on-surface-variant">
              <tr>
                <th className="p-3">Dispute / TX</th>
                <th className="p-3">Gateway &amp; Customer</th>
                <th className="p-3">Amount</th>
                <th className="p-3">Type / Reason</th>
                <th className="p-3">Status</th>
                <th className="p-3">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-light-outline-variant">
              {disputes.map((d) => (
                <tr key={d.disputeId} className="hover:bg-light-surface-container-low">
                  <td className="p-3">
                    <p className="font-mono text-mono-sm text-light-primary">{d.disputeId}</p>
                    <p className="font-mono text-mono-sm text-light-on-surface-variant">{d.txRef}</p>
                  </td>
                  <td className="p-3">
                    <p className="font-semibold text-light-on-surface uppercase">{d.providerId}</p>
                    <p className="text-light-on-surface-variant">{d.customerEmail}</p>
                  </td>
                  <td className="p-3 font-mono text-mono-sm tabular-nums">
                    {d.currency} {d.transactionAmount.toLocaleString()} (${d.amountUsd.toFixed(2)})
                  </td>
                  <td className="p-3 max-w-xs">
                    <p className="font-semibold text-light-on-surface capitalize">
                      {d.type.replace(/_/g, ' ')} ({d.source === 'webhook' ? 'webhook' : 'manual'})
                    </p>
                    <p className="text-light-on-surface-variant">{d.reason}</p>
                  </td>
                  <td className="p-3">
                    <span className={`px-2 py-0.5 rounded-full font-label text-label-sm ${DISPUTE_BADGE[d.status]}`}>
                      {d.status.replace(/_/g, ' ')}
                    </span>
                  </td>
                  <td className="p-3">
                    <select
                      aria-label={`Update status for ${d.disputeId}`}
                      value={d.status}
                      disabled={updatingId === d.disputeId}
                      onChange={(e) =>
                        handleUpdateStatus(d.disputeId, e.target.value as AdminDisputeStatus)
                      }
                      className="rounded border border-light-outline-variant bg-light-surface px-2 py-1 font-body text-body-sm"
                    >
                      <option value="open">Open</option>
                      <option value="under_review">Under Review</option>
                      <option value="evidence_submitted">Evidence Submitted</option>
                      <option value="won">Won</option>
                      <option value="lost">Lost</option>
                      <option value="closed">Closed</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
