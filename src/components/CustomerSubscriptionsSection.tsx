import { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import type { CurrencyCode, OrderRecord, PaymentProviderId } from '../data/catalog';
import { formatCurrency } from '../data/catalog';

interface SubNotificationItem {
  id: string;
  timestamp: string;
  event: string;
  title: string;
  detail?: string;
  message?: string;
  emailStatus: string;
  whatsappStatus?: string;
}

export interface CustomerSubRecordView {
  subscriptionId: string;
  orderRef: string;
  txRef: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  productId: string;
  productTitle: string;
  category: string;
  supplierName: string;
  fulfilmentMethod: string;
  status:
    | 'active'
    | 'pending_activation'
    | 'expiring_soon'
    | 'expired'
    | 'failed_activation'
    | 'cancelled'
    | 'revoked';
  sellingPriceUsd: number;
  startDate?: string;
  expirationDate?: string;
  nextRenewalReminderDate?: string;
  renewalCount: number;
  autoRenewAgreed: boolean;
  renewalAgreementAt?: string;
  renewalSupported: boolean;
  cancellationSupported: boolean;
  supplierTxRef?: string;
  activationInstruction?: string;
  activationMode?: 'automatic' | 'awaiting_manual_supplier';
  lastError?: string;
  notifications: SubNotificationItem[];
  createdAt: string;
}

const STATUS_META: Record<
  CustomerSubRecordView['status'],
  { label: string; badgeClass: string }
> = {
  active: {
    label: 'Active',
    badgeClass: 'bg-success-container text-on-success-container',
  },
  expiring_soon: {
    label: 'Expiring Soon',
    badgeClass: 'bg-warning-container text-on-warning-container',
  },
  pending_activation: {
    label: 'Pending Activation',
    badgeClass: 'bg-light-surface-container text-light-primary',
  },
  expired: {
    label: 'Expired',
    badgeClass: 'bg-light-surface-variant text-light-on-surface-variant',
  },
  failed_activation: {
    label: 'Failed Activation',
    badgeClass: 'bg-light-error-container text-light-on-error-container',
  },
  cancelled: {
    label: 'Cancelled',
    badgeClass: 'bg-light-surface-variant text-light-on-surface-variant',
  },
  revoked: {
    label: 'Revoked (Refunded)',
    badgeClass: 'bg-light-error-container text-light-on-error-container',
  },
};

export function CustomerSubscriptionsSection({
  user,
  orders,
  currency,
  getIdToken,
  onNavigateCheckout,
  onNavigateSupport,
  onActiveCountChange,
  showToast,
}: {
  user: User;
  orders: OrderRecord[];
  currency: CurrencyCode;
  getIdToken: () => Promise<string | null>;
  onNavigateCheckout: () => void;
  onNavigateSupport: () => void;
  onActiveCountChange?: (count: number) => void;
  showToast: (msg: string) => void;
}) {
  const [subscriptions, setSubscriptions] = useState<CustomerSubRecordView[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [expandedNotifId, setExpandedNotifId] = useState<string | null>(null);
  const [consentCheckedMap, setConsentCheckedMap] = useState<Record<string, boolean>>({});
  const [busySubId, setBusySubId] = useState<string | null>(null);
  const [cancelConfirmSub, setCancelConfirmSub] = useState<CustomerSubRecordView | null>(null);

  // Payment-verified renewal modal state
  const [renewModalSub, setRenewModalSub] = useState<CustomerSubRecordView | null>(null);
  const [renewProcessing, setRenewProcessing] = useState(false);
  const [pendingRenewTx, setPendingRenewTx] = useState<{
    txRef: string;
    mode: string;
    authorizationUrl?: string;
    displayCurrency: string;
    transactionCurrency: string;
    transactionAmount: number;
  } | null>(null);

  const loadSubscriptions = useCallback(async () => {
    setLoading(true);
    try {
      const token = await getIdToken();
      if (!token) return;
      const res = await fetch('/api/subscriptions/my-subscriptions', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = (await res.json()) as { subscriptions?: CustomerSubRecordView[] };
        const list = Array.isArray(data.subscriptions) ? data.subscriptions : [];
        setSubscriptions(list);
        if (onActiveCountChange) {
          onActiveCountChange(
            list.filter((s) => s.status === 'active' || s.status === 'expiring_soon').length,
          );
        }
      }
    } finally {
      setLoading(false);
    }
  }, [getIdToken, onActiveCountChange]);

  useEffect(() => {
    loadSubscriptions();
  }, [loadSubscriptions]);

  const lockedUnpaidOrders = useMemo(() => {
    const backedRefs = new Set(subscriptions.map((s) => s.orderRef));
    return orders.filter((ord) => {
      const hasSub = ord.divisions.some((d) => d.toLowerCase() === 'subscription');
      if (!hasSub) return false;
      if (backedRefs.has(ord.orderRef)) return false;
      const paid = ord.paymentStatus === 'paid';
      return !paid;
    });
  }, [orders, subscriptions]);

  const filteredSubscriptions = useMemo(() => {
    if (statusFilter === 'all') return subscriptions;
    return subscriptions.filter((s) => s.status === statusFilter);
  }, [subscriptions, statusFilter]);

  async function handleSaveRenewalConsent(sub: CustomerSubRecordView, agreed: boolean) {
    const disclosureAccepted = Boolean(consentCheckedMap[sub.subscriptionId] ?? sub.autoRenewAgreed);
    if (agreed && !disclosureAccepted) {
      showToast('Please tick the renewal authorisation disclosure checkbox first.');
      return;
    }
    const token = await getIdToken();
    if (!token) return;
    setBusySubId(sub.subscriptionId);
    try {
      const res = await fetch(
        `/api/subscriptions/my-subscriptions/${encodeURIComponent(sub.subscriptionId)}/renewal-preference`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            agreed,
            agreementDisclosureAccepted: agreed ? true : false,
          }),
        },
      );
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        showToast(data.error || 'Could not update renewal consent.');
        return;
      }
      showToast(
        agreed
          ? 'Renewal authorisation enabled (verified payment still required per cycle).'
          : 'Renewal authorisation disabled.',
      );
      await loadSubscriptions();
    } finally {
      setBusySubId(null);
    }
  }

  async function handleInitializeRenewalPayment(sub: CustomerSubRecordView) {
    if (!sub.autoRenewAgreed) {
      showToast('Please enable and save your explicit Renewal Consent Agreement first.');
      return;
    }
    const token = await getIdToken();
    if (!token) return;
    setRenewProcessing(true);
    try {
      const countryCode: CurrencyCode =
        currency === 'NGN' || currency === 'GBP' ? currency : 'USD';
      const activeProvider: PaymentProviderId = 'flutterwave';
      const txCurrency: CurrencyCode = countryCode;
      const quoteRes = await fetch('/api/payments/quote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          totalUsd: sub.sellingPriceUsd,
          countryCode,
          displayCurrency: currency,
          transactionCurrency: txCurrency,
          providerId: activeProvider,
          cartItems: [{ productId: sub.productId, qty: 1, division: 'subscription' }],
        }),
      });
      const quoteJson = (await quoteRes.json()) as {
        ok?: boolean;
        error?: string;
        quote?: {
          displayCurrency: CurrencyCode;
          transactionCurrency: CurrencyCode;
          transactionAmount: number;
        };
      };
      if (!quoteRes.ok || !quoteJson.quote) {
        showToast(quoteJson.error || 'Could not prepare renewal quote.');
        return;
      }

      const initRes = await fetch('/api/payments/initialize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          idempotencyKey: `RENEW-${sub.subscriptionId}-C${sub.renewalCount + 1}-${Date.now()}`,
          customerName: user.displayName || sub.customerName,
          customerEmail: user.email || sub.customerEmail,
          countryCode,
          displayCurrency: currency,
          transactionCurrency: quoteJson.quote.transactionCurrency,
          expectedTransactionCurrency: quoteJson.quote.transactionCurrency,
          expectedTransactionAmount: quoteJson.quote.transactionAmount,
          providerId: activeProvider,
          subtotalUsd: sub.sellingPriceUsd,
          shippingUsd: 0,
          discountUsd: 0,
          taxUsd: 0,
          totalUsd: sub.sellingPriceUsd,
          itemTitles: [`Renewal: ${sub.productTitle}`],
          divisions: ['subscription'],
          cartItems: [{ productId: sub.productId, qty: 1, division: 'subscription' }],
          subscriptionItems: [
            {
              productId: sub.productId,
              title: sub.productTitle,
              qty: 1,
              activationEmail: sub.customerEmail,
            },
          ],
        }),
      });
      const initJson = (await initRes.json()) as {
        ok?: boolean;
        error?: string;
        transaction?: {
          txRef: string;
          mode: string;
          authorizationUrl?: string;
          quote: {
            displayCurrency: string;
            transactionCurrency: string;
            transactionAmount: number;
          };
        };
      };
      if (!initRes.ok || !initJson.transaction) {
        showToast(initJson.error || 'Could not initialize renewal payment.');
        return;
      }
      setPendingRenewTx({
        txRef: initJson.transaction.txRef,
        mode: initJson.transaction.mode,
        authorizationUrl: initJson.transaction.authorizationUrl,
        displayCurrency: initJson.transaction.quote.displayCurrency,
        transactionCurrency: initJson.transaction.quote.transactionCurrency,
        transactionAmount: initJson.transaction.quote.transactionAmount,
      });
    } finally {
      setRenewProcessing(false);
    }
  }

  async function handleCompleteAndVerifyRenewal(completeTestSandbox: boolean) {
    if (!renewModalSub || !pendingRenewTx) return;
    const token = await getIdToken();
    if (!token) return;
    setRenewProcessing(true);
    try {
      if (completeTestSandbox) {
        await fetch('/api/payments/sandbox-complete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ txRef: pendingRenewTx.txRef, outcome: 'succeeded' }),
        });
      }
      const verifyRes = await fetch('/api/payments/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ txRef: pendingRenewTx.txRef }),
      });
      const verifyJson = (await verifyRes.json()) as { verified?: boolean; error?: string };
      if (!verifyRes.ok || !verifyJson.verified) {
        showToast(verifyJson.error || 'Renewal payment has not cleared server verification yet.');
        return;
      }

      const renewRes = await fetch(
        `/api/subscriptions/my-subscriptions/${encodeURIComponent(renewModalSub.subscriptionId)}/renew`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ renewalTxRef: pendingRenewTx.txRef }),
        },
      );
      const renewJson = (await renewRes.json()) as { ok?: boolean; error?: string };
      if (!renewRes.ok) {
        showToast(renewJson.error || 'Supplier renewal failed after payment check.');
        return;
      }
      showToast(`${renewModalSub.productTitle} renewed for another billing cycle!`);
      setRenewModalSub(null);
      setPendingRenewTx(null);
      await loadSubscriptions();
    } finally {
      setRenewProcessing(false);
    }
  }

  async function handleConfirmCancel(sub: CustomerSubRecordView) {
    const token = await getIdToken();
    if (!token) return;
    setBusySubId(sub.subscriptionId);
    try {
      const res = await fetch(
        `/api/subscriptions/my-subscriptions/${encodeURIComponent(sub.subscriptionId)}/cancel`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ reason: 'Customer requested cancellation from account portal' }),
        },
      );
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        showToast(data.error || 'Could not cancel subscription.');
        return;
      }
      showToast(`Subscription ${sub.productTitle} cancelled.`);
      setCancelConfirmSub(null);
      await loadSubscriptions();
    } finally {
      setBusySubId(null);
    }
  }

  async function handleRefreshActivationStatus(sub: CustomerSubRecordView) {
    const token = await getIdToken();
    if (!token) return;
    setBusySubId(sub.subscriptionId);
    try {
      const res = await fetch(
        `/api/subscriptions/my-subscriptions/${encodeURIComponent(sub.subscriptionId)}/refresh-status`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      if (!res.ok) {
        showToast(data.error || 'Could not check supplier activation status.');
      } else {
        showToast(data.message || 'Subscription status refreshed.');
      }
      await loadSubscriptions();
    } finally {
      setBusySubId(null);
    }
  }

  return (
    <section className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
      <div className="flex flex-wrap items-start justify-between gap-gutter-sm">
        <div>
          <h2 className="font-headline text-headline-sm text-light-on-surface mb-1">
            Authorised Subscriptions &amp; Renewals
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Subscriptions activate automatically only after confirmed payment verification. Renewals always require your explicit consent and verified payment.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter your subscriptions"
            className="rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-1.5 font-body text-body-sm"
          >
            <option value="all">All Statuses ({subscriptions.length})</option>
            <option value="active">Active</option>
            <option value="expiring_soon">Expiring Soon</option>
            <option value="pending_activation">Pending Activation</option>
            <option value="failed_activation">Failed Activation</option>
            <option value="expired">Expired</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <button
            type="button"
            onClick={loadSubscriptions}
            disabled={loading}
            className="px-3 py-1.5 rounded border border-light-outline-variant bg-light-surface text-light-primary font-label text-label-sm cursor-pointer"
          >
            {loading ? 'Syncing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* Unpaid / Locked Orders Alert */}
      {lockedUnpaidOrders.length > 0 && (
        <div className="p-3 rounded-md border border-warning bg-warning-container text-on-warning-container space-y-2">
          <p className="font-title text-title-sm">
            Locked Subscription Orders Awaiting Verified Payment ({lockedUnpaidOrders.length})
          </p>
          <div className="space-y-1 font-body text-body-sm">
            {lockedUnpaidOrders.map((ord) => (
              <div key={ord.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {ord.orderRef} — {ord.itemTitles.join(', ')} ({ord.paymentStatus || ord.status})
                </span>
                <button
                  type="button"
                  onClick={onNavigateCheckout}
                  className="px-3 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
                >
                  Complete Payment
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {filteredSubscriptions.length === 0 ? (
        <div className="p-gutter-lg rounded-md border border-light-outline-variant bg-light-surface-container-low text-center space-y-2">
          <p className="font-body text-body-md text-light-on-surface">
            {subscriptions.length === 0
              ? 'No subscription plans provisioned on this account yet.'
              : 'No subscriptions match this filter.'}
          </p>
          <button
            type="button"
            onClick={onNavigateCheckout}
            className="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
          >
            Browse Subscription Plans
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-md">
          {filteredSubscriptions.map((sub) => {
            const meta = STATUS_META[sub.status];
            const consentBoxChecked =
              consentCheckedMap[sub.subscriptionId] ?? sub.autoRenewAgreed;
            const isRenewableState =
              sub.renewalSupported &&
              (sub.status === 'active' ||
                sub.status === 'expiring_soon' ||
                sub.status === 'expired');
            const isCancellableState =
              sub.cancellationSupported &&
              (sub.status === 'active' ||
                sub.status === 'expiring_soon' ||
                sub.status === 'pending_activation' ||
                sub.status === 'expired');

            return (
              <article
                key={sub.subscriptionId}
                className="rounded-md border border-light-outline-variant bg-light-surface-container-low p-gutter-md flex flex-col justify-between gap-3"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-label text-label-sm text-light-primary">{sub.category}</p>
                      <h3 className="font-title text-title-lg text-light-on-surface">
                        {sub.productTitle}
                      </h3>
                    </div>
                    <span className={`px-2.5 py-0.5 rounded-full font-label text-label-sm ${meta.badgeClass}`}>
                      {meta.label}
                    </span>
                  </div>

                  {sub.status === 'pending_activation' && (
                    <div className="p-2.5 rounded border border-light-primary bg-light-surface font-body text-body-sm text-light-on-surface space-y-2">
                      <p>
                        {sub.activationMode === 'awaiting_manual_supplier' ? (
                          <>
                            This order is <strong>awaiting manual supplier processing</strong> and is <strong>not active yet</strong>. Our team is monitoring it and will notify you as soon as activation completes.
                          </>
                        ) : (
                          <>
                            Activation is queued with our authorised supplier and is <strong>not active yet</strong>. We will update your dashboard automatically once confirmed.
                          </>
                        )}
                      </p>
                      <button
                        type="button"
                        disabled={busySubId === sub.subscriptionId}
                        onClick={() => handleRefreshActivationStatus(sub)}
                        className="px-3 py-1 rounded border border-light-primary text-light-primary bg-light-surface font-label text-label-sm cursor-pointer disabled:opacity-50"
                      >
                        {busySubId === sub.subscriptionId ? 'Checking...' : 'Check Activation Status'}
                      </button>
                    </div>
                  )}

                  {sub.status === 'failed_activation' && (
                    <div className="p-2.5 rounded border border-light-error bg-light-error-container text-light-on-error-container font-body text-body-sm space-y-1.5">
                      <p className="font-semibold">
                        Activation Failed — Administrator Alerted
                      </p>
                      <p>{sub.lastError || 'Supplier returned an activation error.'}</p>
                      <button
                        type="button"
                        onClick={onNavigateSupport}
                        className="px-3 py-1 rounded bg-light-surface text-light-primary font-label text-label-sm cursor-pointer"
                      >
                        Contact Support
                      </button>
                    </div>
                  )}

                  <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 font-body text-body-sm p-2.5 rounded bg-light-surface border border-light-outline-variant">
                    <div>
                      <dt className="text-light-on-surface-variant">Activation Email</dt>
                      <dd className="font-semibold truncate">{sub.customerEmail}</dd>
                    </div>
                    <div>
                      <dt className="text-light-on-surface-variant">Plan Price</dt>
                      <dd className="font-semibold tabular-nums">
                        {formatCurrency(sub.sellingPriceUsd, currency)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-light-on-surface-variant">Start Date</dt>
                      <dd>{sub.startDate ? sub.startDate.slice(0, 10) : 'Pending'}</dd>
                    </div>
                    <div>
                      <dt className="text-light-on-surface-variant">Expiration Date</dt>
                      <dd className="font-semibold">
                        {sub.expirationDate ? sub.expirationDate.slice(0, 10) : 'Pending'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-light-on-surface-variant">Order Ref</dt>
                      <dd className="font-mono text-mono-sm">{sub.orderRef}</dd>
                    </div>
                    <div>
                      <dt className="text-light-on-surface-variant">Supplier Ref</dt>
                      <dd className="font-mono text-mono-sm">{sub.supplierTxRef || 'Pending'}</dd>
                    </div>
                  </dl>

                  {sub.activationInstruction && (
                    <div className="p-2.5 rounded border border-light-outline-variant bg-light-surface font-body text-body-sm text-light-on-surface-variant">
                      <strong className="text-light-on-surface">Fulfilment Details:</strong>{' '}
                      {sub.activationInstruction}
                    </div>
                  )}

                  {/* Explicit Renewal Consent Box */}
                  {sub.renewalSupported && sub.status !== 'cancelled' && sub.status !== 'revoked' && (
                    <div className="p-2.5 rounded border border-light-outline-variant bg-light-surface space-y-2 font-body text-body-sm">
                      <label className="flex items-start gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={consentBoxChecked}
                          onChange={(e) =>
                            setConsentCheckedMap((prev) => ({
                              ...prev,
                              [sub.subscriptionId]: e.target.checked,
                            }))
                          }
                        />
                        <span>
                          <strong>Renewal Consent:</strong> I authorise renewal eligibility for{' '}
                          {sub.productTitle}. OGS Market will remind me before expiration and will only extend upon verified payment.
                        </span>
                      </label>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-label text-label-sm text-light-on-surface-variant">
                          Status: {sub.autoRenewAgreed ? 'Renewal Authorised' : 'Not Authorised Yet'} • Renewed {sub.renewalCount}x
                        </span>
                        <button
                          type="button"
                          disabled={busySubId === sub.subscriptionId}
                          onClick={() => handleSaveRenewalConsent(sub, consentBoxChecked)}
                          className="px-2.5 py-1 rounded border border-light-primary text-light-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
                        >
                          {sub.autoRenewAgreed === consentBoxChecked
                            ? 'Consent Saved'
                            : 'Save Renewal Consent'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Action Footer */}
                <div className="space-y-2 pt-2 border-t border-light-outline-variant">
                  <div className="flex flex-wrap gap-2">
                    {isRenewableState && (
                      <button
                        type="button"
                        onClick={() => {
                          setRenewModalSub(sub);
                          setPendingRenewTx(null);
                        }}
                        className="flex-1 py-2 px-3 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container cursor-pointer"
                      >
                        Renew Plan
                      </button>
                    )}
                    {isCancellableState && (
                      <button
                        type="button"
                        disabled={busySubId === sub.subscriptionId}
                        onClick={() => setCancelConfirmSub(sub)}
                        className="py-2 px-3 rounded border border-light-outline-variant bg-light-surface text-light-error font-label text-label-sm cursor-pointer disabled:opacity-50"
                      >
                        Cancel Subscription
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedNotifId((cur) =>
                          cur === sub.subscriptionId ? null : sub.subscriptionId,
                        )
                      }
                      className="py-2 px-3 rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-label text-label-sm cursor-pointer"
                    >
                      History ({sub.notifications.length})
                    </button>
                  </div>

                  {expandedNotifId === sub.subscriptionId && (
                    <div className="space-y-1.5 pt-1">
                      {sub.notifications.map((n) => (
                        <div
                          key={n.id}
                          className="p-2 rounded bg-light-surface border border-light-outline-variant font-body text-body-sm"
                        >
                          <p className="font-semibold text-light-on-surface">
                            {n.title}{' '}
                            <span className="text-light-on-surface-variant font-normal">
                              ({n.timestamp.slice(0, 10)})
                            </span>
                          </p>
                          <p className="text-light-on-surface-variant">{n.detail || n.message || ''}</p>
                          <p className="text-light-on-surface-variant text-xs mt-0.5">
                            Email: {n.emailStatus.replace(/_/g, ' ')}
                            {n.whatsappStatus ? ` • WhatsApp: ${n.whatsappStatus.replace(/_/g, ' ')}` : ''}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* PAYMENT-VERIFIED RENEWAL MODAL */}
      {renewModalSub && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-light-scrim/40 flex items-center justify-center p-gutter-md"
          onClick={() => setRenewModalSub(null)}
        >
          <div
            className="max-w-md w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-headline text-headline-sm text-light-on-surface">
                Renew {renewModalSub.productTitle}
              </h3>
              <button
                type="button"
                onClick={() => setRenewModalSub(null)}
                className="px-2.5 py-1 rounded border border-light-outline-variant cursor-pointer"
              >
                Close
              </button>
            </div>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Cycle Price: <strong>{formatCurrency(renewModalSub.sellingPriceUsd, currency)}</strong>. Renewal extends your subscription term only after server-side payment verification.
            </p>
            {!renewModalSub.autoRenewAgreed ? (
              <div className="p-3 rounded border border-warning bg-warning-container text-on-warning-container font-body text-body-sm">
                Please enable and save your <strong>Renewal Consent</strong> checkbox on the subscription card before starting renewal checkout.
              </div>
            ) : !pendingRenewTx ? (
              <div className="space-y-3 font-body text-body-sm">
                <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
                  <span className="font-label text-label-sm block mb-1">Assigned Payment Gateway</span>
                  <p className="font-body text-body-sm text-light-on-surface font-medium">
                    {currency === 'NGN'
                      ? 'Flutterwave (NGN)'
                      : `Flutterwave (${currency === 'GBP' ? 'GBP' : 'USD'})`}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={renewProcessing}
                  onClick={() => handleInitializeRenewalPayment(renewModalSub)}
                  className="w-full py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer disabled:opacity-50"
                >
                  {renewProcessing ? 'Preparing Renewal Payment...' : 'Initialize Renewal Checkout'}
                </button>
              </div>
            ) : (
              <div className="space-y-3 font-body text-body-sm">
                <div className="p-3 rounded bg-light-surface-container-low border border-light-outline-variant space-y-1">
                  <p className="font-mono text-mono-sm text-light-primary">TX: {pendingRenewTx.txRef}</p>
                  <p>
                    Gateway Charge:{' '}
                    <strong>
                      {pendingRenewTx.transactionCurrency}{' '}
                      {pendingRenewTx.transactionAmount.toLocaleString()}
                    </strong>{' '}
                    ({pendingRenewTx.mode.replace(/_/g, ' ')})
                  </p>
                </div>
                {pendingRenewTx.mode === 'test_sandbox_harness' ? (
                  <button
                    type="button"
                    disabled={renewProcessing}
                    onClick={() => handleCompleteAndVerifyRenewal(true)}
                    className="w-full py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer disabled:opacity-50"
                  >
                    {renewProcessing ? 'Verifying & Extending...' : 'Complete Test Payment & Renew'}
                  </button>
                ) : (
                  <div className="space-y-2">
                    {pendingRenewTx.authorizationUrl && (
                      <p className="text-light-on-surface-variant break-all">
                        Provider URL: <span className="font-mono text-mono-sm">{pendingRenewTx.authorizationUrl}</span>
                      </p>
                    )}
                    <button
                      type="button"
                      disabled={renewProcessing}
                      onClick={() => handleCompleteAndVerifyRenewal(false)}
                      className="w-full py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer disabled:opacity-50"
                    >
                      {renewProcessing ? 'Verifying Payment...' : 'Verify Renewal Payment & Activate Cycle'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* CANCEL CONFIRMATION MODAL */}
      {cancelConfirmSub && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-light-scrim/40 flex items-center justify-center p-gutter-md"
          onClick={() => setCancelConfirmSub(null)}
        >
          <div
            className="max-w-md w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-headline text-headline-sm text-light-on-surface">
              Cancel {cancelConfirmSub.productTitle}?
            </h3>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Cancelling disables future renewal eligibility and notifies our authorised supplier immediately.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancelConfirmSub(null)}
                className="px-4 py-2 rounded border border-light-outline-variant cursor-pointer"
              >
                Keep Subscription
              </button>
              <button
                type="button"
                disabled={busySubId === cancelConfirmSub.subscriptionId}
                onClick={() => handleConfirmCancel(cancelConfirmSub)}
                className="px-4 py-2 rounded bg-light-error text-light-on-error font-label text-label-md cursor-pointer disabled:opacity-50"
              >
                Confirm Cancellation
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
