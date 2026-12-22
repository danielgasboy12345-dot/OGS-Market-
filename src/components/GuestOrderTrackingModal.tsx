import React, { useState } from 'react';
import { TRACKING_STAGE_META } from '../data/catalog';
import type { TrackingStage } from '../data/catalog';

interface GuestTrackingPayload {
  orderRef: string;
  marketCode: string;
  shippingMethod: string;
  maskedDestination: string;
  carrierName?: string;
  trackingNumber?: string;
  trackingUrl?: string;
  estimatedDeliveryWindow?: string;
  trackingStage: TrackingStage;
  stageLabel: string;
  paymentVerified: boolean;
  timeline: { id: string; timestamp: string; stage: TrackingStage; actor: string; detail: string }[];
  eligibility: {
    canCancelDirectly: boolean;
    isPostDispatch: boolean;
    canRequestReturn: boolean;
    policyNote: string;
  };
  updatedAt: string;
}

interface GuestOrderTrackingModalProps {
  open: boolean;
  onClose: () => void;
  initialOrderRef?: string;
  initialEmail?: string;
}

const REQUEST_TYPES = [
  { value: 'cancellation', label: 'Cancellation Request' },
  { value: 'return', label: 'Return Request' },
  { value: 'damaged_item', label: 'Damaged Item' },
  { value: 'incorrect_item', label: 'Incorrect Item Received' },
  { value: 'missing_delivery', label: 'Missing Delivery' },
  { value: 'failed_delivery', label: 'Failed Delivery Attempt' },
  { value: 'supplier_dispute', label: 'Supplier Dispute' },
] as const;

export function GuestOrderTrackingModal({
  open,
  onClose,
  initialOrderRef = '',
  initialEmail = '',
}: GuestOrderTrackingModalProps) {
  const [orderRef, setOrderRef] = useState(initialOrderRef);
  const [email, setEmail] = useState(initialEmail);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [tracking, setTracking] = useState<GuestTrackingPayload | null>(null);

  const [requestOpen, setRequestOpen] = useState(false);
  const [reqType, setReqType] = useState<string>('return');
  const [reqReason, setReqReason] = useState('');
  const [reqDetails, setReqDetails] = useState('');
  const [reqSubmitting, setReqSubmitting] = useState(false);
  const [reqMessage, setReqMessage] = useState<{ ok: boolean; text: string } | null>(null);

  if (!open) return null;

  async function handleLookup(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setReqMessage(null);
    setLoading(true);
    try {
      const res = await fetch('/api/orders/guest-tracking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderRef: orderRef.trim(), email: email.trim() }),
      });
      const json = (await res.json()) as { ok?: boolean; tracking?: GuestTrackingPayload; error?: string };
      if (!res.ok || !json.ok || !json.tracking) {
        setTracking(null);
        setError(json.error || 'No matching order found for that reference and email address.');
        return;
      }
      setTracking(json.tracking);
      setReqType(json.tracking.eligibility.canCancelDirectly ? 'cancellation' : 'return');
    } catch {
      setError('Unable to reach order tracking right now. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  async function handleRefresh() {
    if (!tracking) return;
    setRefreshing(true);
    setReqMessage(null);
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(tracking.orderRef)}/refresh-tracking`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        message?: string;
        record?: Partial<GuestTrackingPayload>;
      };
      if (res.ok && json.ok && json.record?.trackingStage) {
        setTracking((prev) =>
          prev
            ? {
                ...prev,
                trackingStage: json.record!.trackingStage as TrackingStage,
                stageLabel: TRACKING_STAGE_META[json.record!.trackingStage as TrackingStage]?.label || prev.stageLabel,
                carrierName: json.record!.carrierName || prev.carrierName,
                trackingNumber: json.record!.trackingNumber || prev.trackingNumber,
                trackingUrl: json.record!.trackingUrl || prev.trackingUrl,
                estimatedDeliveryWindow: json.record!.estimatedDeliveryWindow || prev.estimatedDeliveryWindow,
                timeline: json.record!.timeline || prev.timeline,
              }
            : prev,
        );
        setReqMessage({ ok: true, text: json.message || 'Tracking refreshed.' });
      } else {
        setReqMessage({ ok: false, text: json.message || 'Could not refresh tracking status.' });
      }
    } catch {
      setReqMessage({ ok: false, text: 'Network error refreshing tracking.' });
    } finally {
      setRefreshing(false);
    }
  }

  async function handleSubmitRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!tracking || !reqReason.trim()) return;
    setReqSubmitting(true);
    setReqMessage(null);
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(tracking.orderRef)}/requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim(),
          type: reqType,
          reason: reqReason.trim(),
          supportingDetails: reqDetails.trim(),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; request?: { id: string }; error?: string };
      if (!res.ok || !json.ok) {
        setReqMessage({ ok: false, text: json.error || 'Could not submit your request.' });
        return;
      }
      setReqMessage({
        ok: true,
        text: `Request ${json.request?.id || ''} submitted. Our team will review it and update you via email.`,
      });
      setReqReason('');
      setReqDetails('');
      setRequestOpen(false);
    } catch {
      setReqMessage({ ok: false, text: 'Network error submitting request.' });
    } finally {
      setReqSubmitting(false);
    }
  }

  const stageMeta = tracking ? TRACKING_STAGE_META[tracking.trackingStage] : null;
  const safeTrackingUrl =
    tracking?.trackingUrl && /^https:\/\//i.test(tracking.trackingUrl) ? tracking.trackingUrl : undefined;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Track your order"
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-label text-label-md text-light-primary">Secure Order Lookup</p>
            <h2 className="font-headline text-headline-sm text-light-on-surface">Track Your Order</h2>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Enter both your Order Reference and checkout email. Full street addresses stay masked for privacy.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close tracking modal"
            className="p-1.5 rounded border border-light-outline-variant hover:border-light-primary cursor-pointer"
          >
            <span className="material-symbols-outlined text-title-md" aria-hidden="true">close</span>
          </button>
        </div>

        <form onSubmit={handleLookup} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="guest-track-ref" className="block font-label text-label-sm text-light-on-surface mb-1">
              Order Reference
            </label>
            <input
              id="guest-track-ref"
              type="text"
              required
              value={orderRef}
              onChange={(e) => setOrderRef(e.target.value)}
              placeholder="OGS-2026-XXXXX"
              className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-mono text-mono-sm focus:border-light-primary focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="guest-track-email" className="block font-label text-label-sm text-light-on-surface mb-1">
              Checkout Email
            </label>
            <input
              id="guest-track-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm focus:border-light-primary focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container transition-colors cursor-pointer disabled:opacity-50"
            >
              {loading ? 'Verifying & Looking Up...' : 'Track Order'}
            </button>
          </div>
        </form>

        {error && (
          <div className="rounded-md border border-light-error bg-light-error-container px-3 py-2 font-body text-body-sm text-light-on-error-container">
            {error}
          </div>
        )}

        {reqMessage && (
          <div
            className={`rounded-md border px-3 py-2 font-body text-body-sm ${
              reqMessage.ok
                ? 'border-success bg-success-container text-on-success-container'
                : 'border-light-error bg-light-error-container text-light-on-error-container'
            }`}
          >
            {reqMessage.text}
          </div>
        )}

        {tracking && stageMeta && (
          <div className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-md space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-mono text-mono-sm font-semibold text-light-on-surface">{tracking.orderRef}</p>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  {tracking.marketCode} • {tracking.maskedDestination}
                </p>
              </div>
              <span
                className={`px-2.5 py-1 rounded font-label text-label-sm ${
                  stageMeta.tone === 'success'
                    ? 'bg-success-container text-on-success-container'
                    : stageMeta.tone === 'error'
                      ? 'bg-light-error-container text-light-on-error-container'
                      : stageMeta.tone === 'warning'
                        ? 'bg-warning-container text-on-warning-container'
                        : 'bg-light-surface-container text-light-primary'
                }`}
              >
                {stageMeta.label}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-body text-body-sm text-light-on-surface-variant">
              <p><strong className="text-light-on-surface">Carrier:</strong> {tracking.carrierName || 'Awaiting carrier assignment'}</p>
              <p>
                <strong className="text-light-on-surface">Tracking #:</strong>{' '}
                <span className="font-mono text-mono-sm text-light-on-surface">
                  {tracking.trackingNumber || 'Pending dispatch'}
                </span>
              </p>
              <p><strong className="text-light-on-surface">Method:</strong> {tracking.shippingMethod}</p>
              <p><strong className="text-light-on-surface">ETA:</strong> {tracking.estimatedDeliveryWindow || 'Pending carrier scan'}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={refreshing}
                onClick={handleRefresh}
                className="px-3 py-1.5 rounded border border-light-primary text-light-primary font-label text-label-sm hover:bg-light-surface-container cursor-pointer disabled:opacity-50"
              >
                {refreshing ? 'Syncing...' : 'Refresh Tracking'}
              </button>
              {safeTrackingUrl && (
                <a
                  href={safeTrackingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-light-primary-container"
                >
                  Open Carrier Tracking Link
                </a>
              )}
              <button
                type="button"
                onClick={() => setRequestOpen((prev) => !prev)}
                className="px-3 py-1.5 rounded border border-light-outline-variant text-light-on-surface font-label text-label-sm hover:border-light-primary cursor-pointer"
              >
                {requestOpen ? 'Hide Request Form' : 'Cancellation / Return / Issue'}
              </button>
            </div>

            <p className="font-body text-body-sm text-light-on-surface-variant bg-light-surface rounded border border-light-outline-variant p-2.5">
              <strong className="text-light-on-surface">Eligibility Policy:</strong> {tracking.eligibility.policyNote}
            </p>

            {tracking.timeline.length > 0 && (
              <div className="space-y-1.5 pt-2 border-t border-light-outline-variant">
                <p className="font-label text-label-sm text-light-on-surface">Verified Timeline</p>
                <div className="space-y-1 max-h-40 overflow-y-auto pr-1">
                  {tracking.timeline.map((evt) => (
                    <p key={evt.id} className="font-body text-body-sm text-light-on-surface-variant">
                      <span className="font-mono text-mono-sm text-light-primary">
                        [{TRACKING_STAGE_META[evt.stage]?.label || evt.stage}]
                      </span>{' '}
                      {evt.detail}
                    </p>
                  ))}
                </div>
              </div>
            )}

            {requestOpen && (
              <form onSubmit={handleSubmitRequest} className="space-y-2.5 pt-3 border-t border-light-outline-variant">
                <p className="font-label text-label-md text-light-on-surface">Submit Return, Cancellation or Issue</p>
                <select
                  value={reqType}
                  onChange={(e) => setReqType(e.target.value)}
                  className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                >
                  {REQUEST_TYPES.map((rt) => (
                    <option key={rt.value} value={rt.value}>{rt.label}</option>
                  ))}
                </select>
                {reqType === 'cancellation' && tracking.eligibility.isPostDispatch && (
                  <p className="font-body text-body-sm text-on-warning-container bg-warning-container rounded p-2">
                    This shipment has already been dispatched. Cancellation cannot be guaranteed; submitting this will open a review for recall or return.
                  </p>
                )}
                <input
                  type="text"
                  required
                  value={reqReason}
                  onChange={(e) => setReqReason(e.target.value)}
                  placeholder="Short reason (e.g., damaged parcel, wrong size, cancel before dispatch)"
                  className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                />
                <textarea
                  rows={2}
                  value={reqDetails}
                  onChange={(e) => setReqDetails(e.target.value)}
                  placeholder="Optional supporting details or courier reference..."
                  className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                />
                <button
                  type="submit"
                  disabled={reqSubmitting}
                  className="w-full py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer disabled:opacity-50"
                >
                  {reqSubmitting ? 'Submitting Request...' : 'Submit Request for Review'}
                </button>
              </form>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
