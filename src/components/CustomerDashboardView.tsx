import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CURRENCIES,
  SUPPORTED_ADDRESS_COUNTRIES,
  TRACKING_STAGE_META,
  formatAddressCountryLabel,
  formatCurrency,
} from '../data/catalog';
import type { CountryIsoCode, CurrencyCode, OrderRecord, TrackingStage } from '../data/catalog';
import { useStore } from '../context/StoreContext';
import { MarketplaceHeader } from './MarketplaceHeader';
import { CustomerReferralPanel } from './CustomerReferralPanel';
import { CustomerLoyaltyPanel } from './CustomerLoyaltyPanel';
import { ResilientImage } from './ResilientImage';
import { CustomerDigitalLibrarySection } from './CustomerDigitalLibrarySection';
import { CustomerSubscriptionsSection } from './CustomerSubscriptionsSection';
import { CustomerSecuritySection } from './CustomerSecuritySection';
import { CustomerPrivacyControls } from './CustomerPrivacyControls';
import { CustomerPushNotificationsCard } from './CustomerPushNotificationsCard';
import type { CustomerGenderOption, CustomerReferralOption } from '../context/StoreContext';

interface CentralTrackingPayload {
  orderRef: string;
  txRef?: string;
  trackingStage: TrackingStage;
  carrierName?: string;
  trackingNumber?: string;
  trackingUrl?: string;
  supplierOrderRef?: string;
  estimatedDeliveryWindow?: string;
  paymentVerified?: boolean;
  timeline?: {
    id: string;
    timestamp: string;
    stage: TrackingStage;
    actor: string;
    detail: string;
  }[];
  eligibility?: {
    canCancelDirectly: boolean;
    isPostDispatch: boolean;
    canRequestReturn: boolean;
    policyNote: string;
  };
}

const STANDARD_TRACKING_PROGRESSION: TrackingStage[] = [
  'payment_confirmed',
  'order_submitted',
  'processing',
  'shipped',
  'in_transit',
  'customs_processing',
  'out_for_delivery',
  'delivered',
];

function deriveFallbackTrackingStage(order: OrderRecord): TrackingStage {
  if (order.trackingStage && TRACKING_STAGE_META[order.trackingStage]) {
    return order.trackingStage;
  }
  if (order.paymentStatus === 'refunded' || order.fulfilmentState === 'refunded') {
    return 'refund_or_return_processing';
  }
  if (order.status === 'delivered') return 'delivered';
  if (order.status === 'in_transit') return 'in_transit';
  if (order.status === 'dispatched') return 'shipped';
  if (order.status === 'cancelled') return 'cancelled';
  if (order.status === 'pending_payment') return 'payment_confirmed';
  return order.divisions.some((d) => d.toLowerCase() === 'physical')
    ? 'awaiting_supplier_submission'
    : 'payment_confirmed';
}

type CustomerTab =
  | 'orders'
  | 'digital'
  | 'subscriptions'
  | 'wishlist'
  | 'addresses'
  | 'payments'
  | 'invoices'
  | 'support'
  | 'referrals'
  | 'loyalty'
  | 'security';

const NAV_TABS: { id: CustomerTab; label: string; icon: string }[] = [
  { id: 'orders', label: 'Orders & Tracking', icon: 'package_2' },
  { id: 'digital', label: 'Digital Library', icon: 'download' },
  { id: 'subscriptions', label: 'Subscriptions', icon: 'subscriptions' },
  { id: 'wishlist', label: 'Wishlist', icon: 'favorite' },
  { id: 'addresses', label: 'Saved Addresses', icon: 'location_on' },
  { id: 'payments', label: 'Payment Methods', icon: 'credit_card' },
  { id: 'invoices', label: 'Receipts & Invoices', icon: 'receipt_long' },
  { id: 'support', label: 'Support Tickets', icon: 'support_agent' },
  { id: 'referrals', label: 'Referrals & Prefs', icon: 'redeem' },
  { id: 'loyalty', label: 'Loyalty & Interests', icon: 'loyalty' },
  { id: 'security', label: 'Security & Alerts', icon: 'shield_lock' },
];

export function CustomerDashboardView() {
  const {
    navigate,
    openProduct,
    currency,
    products,
    wishlistIds,
    orders,
    tickets,
    addresses,
    profilePhone,
    profileCountry,
    profileStateRegion,
    profileGender,
    profileReferralSource,
    customerSecurity,
    notifOrders,
    notifSubs,
    setNotifPrefs,
    updateUserProfile,
    user,
    authReady,
    getIdToken,
    signInWithGoogle,
    signOutUser,
    addToCart,
    toggleWishlist,
    createTicket,
    replyToTicket,
    loadTicketMessages,
    addAddress,
    setPrimaryAddress,
    deleteAddress,
    cancelOrder,
    requestRefund,
    showToast,
  } = useStore();

  const [activeTab, setActiveTab] = useState<CustomerTab>('orders');
  const [receiptOrder, setReceiptOrder] = useState<OrderRecord | null>(null);
  const [detailOrder, setDetailOrder] = useState<OrderRecord | null>(null);
  const [centralTrackingMap, setCentralTrackingMap] = useState<Record<string, CentralTrackingPayload>>({});
  const [trackingLoadingRef, setTrackingLoadingRef] = useState<string | null>(null);
  const [refundReason, setRefundReason] = useState('');
  const [submittingRefund, setSubmittingRefund] = useState(false);
  const [issueType, setIssueType] = useState<'cancellation' | 'return' | 'damaged_item' | 'incorrect_item' | 'missing_delivery' | 'failed_delivery' | 'supplier_dispute'>('return');
  const [issueDetails, setIssueDetails] = useState('');
  const [serverUnlockedDigitalCount, setServerUnlockedDigitalCount] = useState<number | null>(null);
  const [serverActiveSubCount, setServerActiveSubCount] = useState<number | null>(null);

  // Edit profile modal
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [editName, setEditName] = useState(user?.displayName || 'Customer');
  const [editPhone, setEditPhone] = useState(profilePhone);
  const [editCurrency, setEditCurrency] = useState<CurrencyCode>(currency);
  const [editCountry, setEditCountry] = useState(profileCountry);
  const [editStateRegion, setEditStateRegion] = useState(profileStateRegion);
  const [editGender, setEditGender] = useState<CustomerGenderOption>(profileGender);
  const [editReferral, setEditReferral] = useState<CustomerReferralOption>(profileReferralSource);

  // Add Address modal & delete confirmation
  const [addressModalOpen, setAddressModalOpen] = useState(false);
  const [addrLabel, setAddrLabel] = useState('');
  const [addrCountry, setAddrCountry] = useState<CountryIsoCode>('US');
  const [addrStreet, setAddrStreet] = useState('');
  const [addrCity, setAddrCity] = useState('');
  const [addrPostal, setAddrPostal] = useState('');
  const [addrPhone, setAddrPhone] = useState('');
  const [deleteAddrConfirmId, setDeleteAddrConfirmId] = useState<string | null>(null);

  // Open Support Ticket modal + reply thread
  const [ticketModalOpen, setTicketModalOpen] = useState(false);
  const [ticketSubject, setTicketSubject] = useState('');
  const [ticketMessage, setTicketMessage] = useState('');
  const [expandedTicketId, setExpandedTicketId] = useState<string | null>(null);
  const [ticketReplyText, setTicketReplyText] = useState('');

  const wishlistProducts = useMemo(
    () => products.filter((p) => wishlistIds.includes(p.id)),
    [products, wishlistIds],
  );

  const isOrderPaid = (order: OrderRecord) =>
    order.paymentStatus === 'paid' ||
    (!order.paymentStatus && order.status !== 'pending_payment' && order.status !== 'cancelled');

  const paidDigitalEntries = useMemo(() => {
    const items: { title: string; orderRef: string; txRef?: string; unlocked: boolean; statusLabel: string }[] = [];
    for (const ord of orders) {
      const hasDigital = ord.divisions.some((d) => d.toLowerCase() === 'digital');
      if (!hasDigital) continue;
      const unlocked =
        isOrderPaid(ord) && ord.paymentStatus !== 'refunded' && ord.fulfilmentState !== 'refunded';
      const digitalProducts = products.filter((p) => p.division === 'digital');
      for (const title of ord.itemTitles) {
        const matchedProd = digitalProducts.find((p) => p.title === title);
        if (matchedProd || (ord.divisions.length === 1 && hasDigital)) {
          items.push({
            title,
            orderRef: ord.orderRef,
            txRef: ord.transactionRef,
            unlocked,
            statusLabel:
              ord.paymentStatus === 'refunded'
                ? 'Access Revoked (Refunded)'
                : unlocked
                  ? 'Verified & Unlocked'
                  : `Locked (${ord.paymentStatus || ord.status})`,
          });
        }
      }
    }
    return items;
  }, [orders, products]);

  const subscriptionOrders = useMemo(
    () =>
      orders.filter((ord) =>
        ord.divisions.some((d) => d.toLowerCase() === 'subscription'),
      ),
    [orders],
  );

  const unlockedDigitalCount = paidDigitalEntries.filter((d) => d.unlocked).length;
  const activeSubCount = subscriptionOrders.filter(
    (o) => isOrderPaid(o) && o.paymentStatus !== 'refunded',
  ).length;

  const featuredOrder = orders[0];
  const fetchCentralOrderTracking = useCallback(
    async (orderRef: string) => {
      if (!user || !orderRef) return;
      setTrackingLoadingRef(orderRef);
      try {
        const token = await getIdToken();
        if (!token) return;
        const res = await fetch(`/api/orders/${encodeURIComponent(orderRef)}/tracking`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          ok?: boolean;
          tracking?: CentralTrackingPayload;
          eligibility?: CentralTrackingPayload['eligibility'];
        };
        if (data.ok && data.tracking) {
          setCentralTrackingMap((prev) => ({
            ...prev,
            [orderRef]: { ...data.tracking!, eligibility: data.eligibility || data.tracking!.eligibility },
          }));
        }
      } catch {
        // Use local/Firestore tracking fields as graceful fallback
      } finally {
        setTrackingLoadingRef((cur) => (cur === orderRef ? null : cur));
      }
    },
    [user, getIdToken],
  );

  const refreshCentralOrderTracking = useCallback(
    async (orderRef: string) => {
      if (!user || !orderRef) return;
      setTrackingLoadingRef(orderRef);
      try {
        const token = await getIdToken();
        if (!token) return;
        const res = await fetch(`/api/orders/${encodeURIComponent(orderRef)}/refresh-tracking`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        });
        const data = (await res.json()) as {
          ok?: boolean;
          message?: string;
          record?: CentralTrackingPayload;
          eligibility?: CentralTrackingPayload['eligibility'];
        };
        if (res.ok && data.ok && data.record) {
          setCentralTrackingMap((prev) => ({
            ...prev,
            [orderRef]: { ...data.record!, eligibility: data.eligibility || prev[orderRef]?.eligibility },
          }));
          showToast(data.message || 'Tracking refreshed.');
        } else {
          await fetchCentralOrderTracking(orderRef);
        }
      } catch {
        await fetchCentralOrderTracking(orderRef);
      } finally {
        setTrackingLoadingRef((cur) => (cur === orderRef ? null : cur));
      }
    },
    [user, getIdToken, fetchCentralOrderTracking, showToast],
  );

  useEffect(() => {
    if (activeTab === 'orders' && featuredOrder?.orderRef && user) {
      fetchCentralOrderTracking(featuredOrder.orderRef);
    }
  }, [activeTab, featuredOrder?.orderRef, user, fetchCentralOrderTracking]);

  const displayName = user?.displayName || 'Verified Customer';
  const displayEmail = user?.email || '';
  const initials = displayName
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();


  async function handleSaveAddress(e: React.FormEvent) {
    e.preventDefault();
    if (!addrLabel.trim() || !addrStreet.trim() || !addrCity.trim()) return;
    await addAddress({
      label: addrLabel.trim(),
      country: addrCountry,
      street: addrStreet.trim(),
      city: addrCity.trim(),
      postal: addrPostal.trim() || '00000',
      phone: addrPhone.trim() || '+1 (000) 000-0000',
      isPrimary: false,
    });
    setAddressModalOpen(false);
    setAddrLabel('');
    setAddrStreet('');
    setAddrCity('');
    setAddrPostal('');
    setAddrPhone('');
  }

  async function handleCreateTicket(e: React.FormEvent) {
    e.preventDefault();
    if (!ticketSubject.trim() || !ticketMessage.trim()) return;
    await createTicket(ticketSubject, ticketMessage);
    setTicketModalOpen(false);
    setTicketSubject('');
    setTicketMessage('');
  }

  if (!authReady) {
    return (
      <div className="min-h-screen bg-light-surface-container-low flex items-center justify-center p-gutter-lg">
        <div className="max-w-md w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-xl text-center space-y-gutter-sm">
          <span className="material-symbols-outlined text-headline-lg text-light-primary" aria-hidden="true">
            verified_user
          </span>
          <h1 className="font-headline text-headline-sm text-light-on-surface">
            Checking Account Session
          </h1>
          <p className="font-body text-body-md text-light-on-surface-variant">
            Verifying your authentication status before loading private account records...
          </p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-light-surface-container-low flex items-center justify-center p-gutter-lg">
        <div className="max-w-lg w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-xl space-y-gutter-md shadow-sm">
          <div className="w-12 h-12 rounded-full bg-light-surface-container text-light-primary flex items-center justify-center">
            <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
              lock
            </span>
          </div>
          <div className="space-y-1">
            <span className="font-label text-label-md text-light-primary uppercase tracking-wider">
              401 • Sign-In Required
            </span>
            <h1 className="font-headline text-headline-md text-light-on-surface">
              Customer Sign-In Required
            </h1>
            <p className="font-body text-body-md text-light-on-surface-variant">
              Private orders, receipts, saved addresses, digital library items, and support tickets are only accessible to authenticated account holders.
            </p>
          </div>
          <div className="flex flex-wrap gap-gutter-sm pt-gutter-xs">
            <button
              type="button"
              onClick={() => navigate('auth')}
              className="px-gutter-lg py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container cursor-pointer"
            >
              Sign In / Create Account
            </button>
            <button
              type="button"
              onClick={() => signInWithGoogle()}
              className="px-gutter-lg py-2.5 rounded border border-light-primary bg-light-surface text-light-primary font-label text-label-lg hover:bg-light-surface-container cursor-pointer"
            >
              Continue with Google
            </button>
            <button
              type="button"
              onClick={() => navigate('home')}
              className="px-gutter-lg py-2.5 rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-label text-label-lg hover:bg-light-surface-container-low cursor-pointer"
            >
              Return to Storefront
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-light-surface">
      {/* Unified Header */}
      <MarketplaceHeader showSearch={false} />

      {/* Main Dashboard Shell */}
      <main className="flex-1 max-w-[1360px] w-full mx-auto px-gutter-md lg:px-gutter-xl py-gutter-lg lg:py-gutter-xl">
        {/* Profile Summary Header */}
        <section className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-lg mb-gutter-lg flex flex-wrap items-center justify-between gap-gutter-md">
          <div className="flex items-center gap-gutter-md">
            <div className="w-14 h-14 rounded-full bg-light-primary text-light-on-primary flex items-center justify-center font-headline text-headline-sm shrink-0">
              {initials}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-gutter-sm">
                <h1 className="font-headline text-headline-md text-light-on-surface">{displayName}</h1>
                <span
                  className={`px-2.5 py-0.5 rounded-full font-label text-label-sm ${
                    user?.emailVerified
                      ? 'bg-success-container text-on-success-container'
                      : 'bg-amber-100 text-amber-900'
                  }`}
                >
                  {user ? (user.emailVerified ? 'Email Verified' : 'Email Unverified') : 'Guest Preview'}
                </span>
                {user && customerSecurity.loaded && (
                  <span
                    className={`px-2.5 py-0.5 rounded-full font-label text-label-sm ${
                      customerSecurity.phoneVerified
                        ? 'bg-success-container text-on-success-container'
                        : 'bg-light-surface-container-high text-light-on-surface-variant'
                    }`}
                  >
                    {customerSecurity.phoneVerified ? 'Phone Verified' : 'Phone Unverified'}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setEditName(displayName);
                    setEditPhone(profilePhone);
                    setEditCurrency(currency);
                    setEditCountry(profileCountry);
                    setEditStateRegion(profileStateRegion);
                    setEditGender(profileGender);
                    setEditReferral(profileReferralSource);
                    setProfileModalOpen(true);
                  }}
                  className="px-2.5 py-0.5 rounded border border-light-outline-variant bg-light-surface text-light-primary hover:border-light-primary font-label text-label-sm cursor-pointer"
                >
                  Edit Profile
                </button>
                <button
                  type="button"
                  onClick={() => signOutUser()}
                  className="px-2.5 py-0.5 rounded border border-light-outline-variant bg-light-surface text-light-on-surface-variant hover:border-light-primary hover:text-light-primary font-label text-label-sm cursor-pointer"
                >
                  Sign Out
                </button>
              </div>
              <p className="font-body text-body-md text-light-on-surface-variant">
                {displayEmail} • {profilePhone} • Active Region:{' '}
                <span className="font-semibold text-light-on-surface">{CURRENCIES[currency].dashLabel}</span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-gutter-md">
            <div className="px-gutter-md py-2 rounded bg-light-surface border border-light-outline-variant text-center">
              <p className="font-headline text-title-lg text-light-primary tabular-nums">{orders.length}</p>
              <p className="font-body text-body-sm text-light-on-surface-variant">Orders</p>
            </div>
            <div className="px-gutter-md py-2 rounded bg-light-surface border border-light-outline-variant text-center">
              <p className="font-headline text-title-lg text-light-primary tabular-nums">
                {serverUnlockedDigitalCount ?? unlockedDigitalCount}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">Unlocked Files</p>
            </div>
            <div className="px-gutter-md py-2 rounded bg-light-surface border border-light-outline-variant text-center">
              <p className="font-headline text-title-lg text-light-primary tabular-nums">
                {serverActiveSubCount ?? activeSubCount}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">Active Subscriptions</p>
            </div>
          </div>
        </section>

        {/* Sidebar + Tab Content */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-start">
          {/* Sidebar Navigation */}
          <aside className="lg:col-span-3 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-sm">
            <nav aria-label="Customer account sections" className="flex lg:flex-col gap-1 overflow-x-auto lg:overflow-visible">
              {NAV_TABS.map((t) => {
                const selected = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    aria-selected={selected}
                    onClick={() => setActiveTab(t.id)}
                    className={`flex items-center gap-gutter-sm px-3 py-2.5 rounded font-label text-label-lg whitespace-nowrap cursor-pointer transition-colors ${
                      selected
                        ? 'bg-light-surface-container text-light-primary'
                        : 'text-light-on-surface-variant hover:bg-light-surface-container-low'
                    }`}
                  >
                    <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                      {t.icon}
                    </span>
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </nav>
          </aside>

          {/* Main Content Area */}
          <div className="lg:col-span-9 flex flex-col gap-gutter-lg">
            {/* TAB 1: ORDERS & TRACKING */}
            {activeTab === 'orders' && (
              <section className="space-y-gutter-lg">
                {featuredOrder && (() => {
                  const serverTracking = centralTrackingMap[featuredOrder.orderRef];
                  const activeStage = serverTracking?.trackingStage || deriveFallbackTrackingStage(featuredOrder);
                  const stageMeta = TRACKING_STAGE_META[activeStage];
                  const activeCarrier = serverTracking?.carrierName || featuredOrder.carrierName || 'International Courier';
                  const activeTrackingNum = serverTracking?.trackingNumber || featuredOrder.trackingNumber;
                  const activeEta = serverTracking?.estimatedDeliveryWindow || featuredOrder.estimatedDeliveryWindow;
                  const timelineEvents = serverTracking?.timeline || [];
                  const isExceptionStage = [
                    'cancelled',
                    'failed_fulfilment',
                    'delivery_failed',
                    'processing_delayed',
                    'return_requested',
                    'returned',
                    'refund_processing',
                    'refunded',
                    'refund_or_return_processing',
                  ].includes(activeStage);
                  const safeTrackUrl =
                    serverTracking?.trackingUrl && /^https:\/\//i.test(serverTracking.trackingUrl)
                      ? serverTracking.trackingUrl
                      : undefined;

                  return (
                    <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
                      <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                        <div>
                          <span className="font-label text-label-md text-light-primary">
                            15-State Order &amp; Delivery Tracking
                          </span>
                          <h2 className="font-headline text-headline-sm text-light-on-surface">
                            Order <span className="font-mono text-mono-sm">{featuredOrder.orderRef}</span>
                          </h2>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`px-3 py-1 rounded-full font-label text-label-md ${
                              stageMeta.tone === 'success'
                                ? 'bg-success-container text-on-success-container'
                                : stageMeta.tone === 'error'
                                  ? 'bg-light-error-container text-light-on-error-container'
                                  : stageMeta.tone === 'warning'
                                    ? 'bg-warning-container text-on-warning-container'
                                    : 'bg-light-surface-container text-light-primary'
                            }`}
                          >
                            {featuredOrder.status === 'pending_payment' && !serverTracking?.paymentVerified
                              ? 'Awaiting Payment Verification'
                              : stageMeta.label}
                          </span>
                          <button
                            type="button"
                            disabled={trackingLoadingRef === featuredOrder.orderRef}
                            onClick={() => refreshCentralOrderTracking(featuredOrder.orderRef)}
                            className="px-2.5 py-1 rounded border border-light-outline-variant hover:border-light-primary font-label text-label-sm text-light-primary cursor-pointer disabled:opacity-50"
                          >
                            {trackingLoadingRef === featuredOrder.orderRef ? 'Syncing...' : 'Refresh Tracking'}
                          </button>
                          {safeTrackUrl && (
                            <a
                              href={safeTrackUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-2.5 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm"
                            >
                              Track with Carrier
                            </a>
                          )}
                        </div>
                      </div>

                      {isExceptionStage && (
                        <div className="p-3 rounded-md border border-light-error bg-light-error-container text-light-on-error-container font-body text-body-sm">
                          <strong>Fulfilment Notice ({stageMeta.label}):</strong>{' '}
                          {activeStage === 'failed_fulfilment'
                            ? 'Supplier dispatch encountered an issue and our team has been alerted for review or retry.'
                            : activeStage === 'delivery_failed'
                              ? 'The courier reported an unsuccessful delivery attempt. Please check carrier tracking or contact support.'
                              : activeStage === 'processing_delayed'
                                ? 'Supplier processing is experiencing a temporary delay. We are monitoring dispatch closely.'
                                : activeStage === 'return_requested' || activeStage === 'returned' || activeStage === 'refund_processing' || activeStage === 'refund_or_return_processing'
                                  ? 'Your return or refund workflow is actively being processed.'
                                  : activeStage === 'refunded'
                                    ? 'This order has been refunded.'
                                    : 'This order has been cancelled.'}
                        </div>
                      )}

                      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
                        {STANDARD_TRACKING_PROGRESSION.map((st, idx) => {
                          const meta = TRACKING_STAGE_META[st];
                          const reached = !isExceptionStage && stageMeta.stepIndex >= idx;
                          const isCurrent = activeStage === st;
                          return (
                            <div
                              key={st}
                              className={`p-2.5 rounded border transition-colors ${
                                isCurrent
                                  ? 'bg-light-surface-container border-light-primary'
                                  : reached
                                    ? 'bg-light-surface-container-low border-light-primary/40'
                                    : 'bg-light-surface border-light-outline-variant opacity-65'
                              }`}
                            >
                              <p
                                className={`font-label text-label-sm ${
                                  reached ? 'text-light-primary' : 'text-light-on-surface-variant'
                                }`}
                              >
                                {idx + 1}. {meta.label}
                              </p>
                            </div>
                          );
                        })}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-light-outline-variant font-body text-body-sm text-light-on-surface-variant">
                        <span>
                          Tracking:{' '}
                          <span className="font-mono text-mono-sm text-light-on-surface">
                            {activeTrackingNum}
                          </span>{' '}
                          • Carrier: <strong className="text-light-on-surface">{activeCarrier}</strong>
                          {activeEta ? ` • ETA: ${activeEta}` : ''}
                        </span>
                        <span>{featuredOrder.itemTitles.join(', ')}</span>
                      </div>

                      {timelineEvents.length > 0 && (
                        <div className="pt-2 border-t border-light-outline-variant space-y-1.5">
                          <p className="font-label text-label-sm text-light-on-surface">Tracking Timeline</p>
                          <div className="space-y-1">
                            {timelineEvents.slice(-4).map((evt) => (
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
                    </div>
                  );
                })()}

                <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg">
                  <h2 className="font-headline text-headline-sm text-light-on-surface mb-gutter-md">
                    Order History
                  </h2>
                  {orders.length === 0 ? (
                    <p className="font-body text-body-md text-light-on-surface-variant">
                      No orders recorded on this account yet.
                    </p>
                  ) : (
                    <div className="divide-y divide-light-outline-variant">
                      {orders.map((order) => {
                        const rowTracking = centralTrackingMap[order.orderRef];
                        const rowStage = rowTracking?.trackingStage || deriveFallbackTrackingStage(order);
                        const rowMeta = TRACKING_STAGE_META[rowStage];
                        return (
                          <div
                            key={order.id}
                            className="py-3 flex flex-wrap items-center justify-between gap-gutter-md"
                          >
                            <div className="flex items-center gap-gutter-md">
                              <ResilientImage
                                src={order.primaryImageUrl}
                                alt={order.itemTitles[0] || order.orderRef}
                                className="w-12 h-12 rounded object-cover border border-light-outline-variant"
                                fallbackIcon="package_2"
                              />
                              <div>
                                <p className="font-title text-title-md text-light-on-surface">
                                  {order.itemTitles[0]}
                                  {order.itemTitles.length > 1
                                    ? ` + ${order.itemTitles.length - 1} more`
                                    : ''}
                                </p>
                                <p className="font-body text-body-sm text-light-on-surface-variant">
                                  <span className="font-mono text-mono-sm">{order.orderRef}</span>
                                  {order.transactionRef ? ` • Tx ${order.transactionRef}` : ''} •{' '}
                                  {order.dateLabel} • {order.divisions.join(' + ')}
                                </p>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-gutter-sm">
                              <span className="font-label text-label-lg text-light-on-surface tabular-nums">
                                {formatCurrency(order.totalUsd, currency)}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-full font-label text-label-sm ${
                                  order.paymentStatus === 'refunded'
                                    ? 'bg-light-surface-variant text-light-on-surface-variant'
                                    : isOrderPaid(order)
                                      ? 'bg-success-container text-on-success-container'
                                      : 'bg-warning-container text-on-warning-container'
                                }`}
                              >
                                {order.paymentStatus === 'refunded'
                                  ? 'Refunded'
                                  : isOrderPaid(order)
                                    ? 'Payment Verified'
                                    : `Payment ${order.paymentStatus || 'Pending'}`}
                              </span>
                              <span
                                className={`px-2.5 py-0.5 rounded-full font-label text-label-sm ${
                                  rowMeta.tone === 'success'
                                    ? 'bg-success-container text-on-success-container'
                                    : rowMeta.tone === 'error'
                                      ? 'bg-light-error-container text-light-on-error-container'
                                      : rowMeta.tone === 'warning'
                                        ? 'bg-warning-container text-on-warning-container'
                                        : 'bg-light-surface-container text-light-primary'
                                }`}
                              >
                                {order.status === 'pending_payment' && !rowTracking?.paymentVerified
                                  ? 'Awaiting Payment'
                                  : rowMeta.label}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setDetailOrder(order);
                                  setRefundReason('');
                                  fetchCentralOrderTracking(order.orderRef);
                                }}
                                className="px-2.5 py-1 rounded border border-light-outline-variant hover:border-light-primary font-label text-label-sm text-light-primary cursor-pointer"
                              >
                                Details &amp; Tracking
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* TAB 2: DIGITAL LIBRARY (STRICTLY GATED ON VERIFIED PAYMENT) */}
            {activeTab === 'digital' && (
              <CustomerDigitalLibrarySection
                user={user}
                orders={orders}
                getIdToken={getIdToken}
                onNavigateCheckout={() => navigate('checkout')}
                onActiveCountChange={setServerUnlockedDigitalCount}
                showToast={showToast}
              />
            )}

            {/* TAB 3: SUBSCRIPTIONS (GATED ON VERIFIED PAYMENT) */}
            {activeTab === 'subscriptions' && (
              <CustomerSubscriptionsSection
                user={user}
                orders={orders}
                currency={currency}
                getIdToken={getIdToken}
                onNavigateCheckout={() => navigate('checkout')}
                onNavigateSupport={() => setActiveTab('support')}
                onActiveCountChange={setServerActiveSubCount}
                showToast={showToast}
              />
            )}

            {/* TAB 4: WISHLIST */}
            {activeTab === 'wishlist' && (
              <section className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg">
                <h2 className="font-headline text-headline-sm text-light-on-surface mb-gutter-md">
                  Saved Wishlist
                </h2>
                {wishlistProducts.length === 0 ? (
                  <p className="font-body text-body-md text-light-on-surface-variant">
                    Your wishlist is empty. Tap the heart icon on any product in the marketplace to save it here.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
                    {wishlistProducts.map((item) => (
                      <div
                        key={item.id}
                        className="rounded-md border border-light-outline-variant p-gutter-md flex items-center justify-between gap-gutter-md"
                      >
                        <div className="flex items-center gap-gutter-sm">
                          <ResilientImage
                            src={item.imageUrl}
                            alt={item.title}
                            className="w-16 h-16 rounded object-cover border border-light-outline-variant"
                            fallbackIcon={item.iconName || 'inventory_2'}
                          />
                          <div>
                            <p className="font-title text-title-md text-light-on-surface">{item.title}</p>
                            <p className="font-label text-label-lg text-light-primary tabular-nums">
                              {formatCurrency(item.priceUsd, currency)}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-gutter-xs">
                          <button
                            type="button"
                            onClick={() => openProduct(item.id)}
                            className="px-2.5 py-2 rounded border border-light-outline-variant text-light-on-surface hover:border-light-primary font-label text-label-sm cursor-pointer whitespace-nowrap"
                          >
                            View &amp; Review
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              addToCart({
                                productId: item.id,
                                title: item.title,
                                division: item.division,
                                category: item.category,
                                unitUsd: item.priceUsd,
                                qty: 1,
                                imageUrl: item.imageUrl,
                                subtitle: item.subtitle || item.availabilityLabel,
                              });
                              navigate('checkout');
                            }}
                            className="px-3 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container cursor-pointer whitespace-nowrap"
                          >
                            Add to Cart
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleWishlist(item.id)}
                            aria-label={`Remove ${item.title} from wishlist`}
                            className="p-2 rounded border border-light-outline-variant text-light-on-surface-variant hover:text-light-error cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                              delete
                            </span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* TAB 5: SAVED ADDRESSES */}
            {activeTab === 'addresses' && (
              <section className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg">
                <div className="flex items-center justify-between mb-gutter-md">
                  <h2 className="font-headline text-headline-sm text-light-on-surface">
                    Saved Delivery Addresses
                  </h2>
                  <button
                    type="button"
                    onClick={() => setAddressModalOpen(true)}
                    className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
                  >
                    Add Address
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
                  {addresses.map((addr) => (
                    <div
                      key={addr.id}
                      className={`rounded-md border p-gutter-md ${
                        addr.isPrimary
                          ? 'border-light-primary bg-light-surface-container-low'
                          : 'border-light-outline-variant bg-light-surface'
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1">
                        <span className="font-title text-title-md text-light-on-surface">{addr.label}</span>
                        {addr.isPrimary && (
                          <span className="px-2 py-0.5 rounded-full bg-light-surface-container text-light-primary font-label text-label-sm">
                            Primary
                          </span>
                        )}
                      </div>
                      <p className="font-body text-body-sm text-light-on-surface-variant">
                        {addr.street}, {addr.city}, {addr.postal}
                      </p>
                      <p className="font-body text-body-sm text-light-on-surface-variant mt-1">
                        {formatAddressCountryLabel(addr.country)} • {addr.phone}
                      </p>
                      <div className="flex items-center gap-3 mt-3 pt-2 border-t border-light-outline-variant">
                        {!addr.isPrimary && (
                          <button
                            type="button"
                            onClick={() => setPrimaryAddress(addr.id)}
                            className="font-label text-label-sm text-light-primary hover:underline cursor-pointer"
                          >
                            Set as Primary
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setDeleteAddrConfirmId(addr.id)}
                          className="font-label text-label-sm text-light-error hover:underline cursor-pointer"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* TAB 6: PAYMENT METHODS */}
            {activeTab === 'payments' && (
              <section className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg">
                <h2 className="font-headline text-headline-sm text-light-on-surface mb-1">
                  Saved Payment Methods
                </h2>
                <p className="font-body text-body-sm text-light-on-surface-variant mb-gutter-md">
                  Masked display only — payment gateways are verified at checkout and no full card numbers or secrets are stored.
                </p>
                <div className="space-y-3">
                  <div className="rounded-md border border-light-outline-variant p-gutter-md flex items-center justify-between">
                    <div className="flex items-center gap-gutter-sm">
                      <span className="material-symbols-outlined text-headline-sm text-light-primary" aria-hidden="true">
                        credit_card
                      </span>
                      <div>
                        <p className="font-title text-title-md text-light-on-surface">
                          Visa ending in <span className="font-mono text-mono-sm">4821</span>
                        </p>
                        <p className="font-body text-body-sm text-light-on-surface-variant">
                          Expires 09/2028 • USD Settlement
                        </p>
                      </div>
                    </div>
                    <span className="px-2.5 py-0.5 rounded-full bg-light-surface-container text-light-primary font-label text-label-sm">
                      Default
                    </span>
                  </div>
                  <div className="rounded-md border border-light-outline-variant p-gutter-md flex items-center justify-between">
                    <div className="flex items-center gap-gutter-sm">
                      <span
                        className="material-symbols-outlined text-headline-sm text-light-on-surface-variant"
                        aria-hidden="true"
                      >
                        account_balance
                      </span>
                      <div>
                        <p className="font-title text-title-md text-light-on-surface">
                          Local Bank Transfer (NGN)
                        </p>
                        <p className="font-body text-body-sm text-light-on-surface-variant">
                          Verified Regional Payout Profile
                        </p>
                      </div>
                    </div>
                    <span className="font-label text-label-md text-light-on-surface-variant">Active</span>
                  </div>
                </div>
              </section>
            )}

            {/* TAB 7: RECEIPTS & INVOICES */}
            {activeTab === 'invoices' && (
              <section className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg">
                <h2 className="font-headline text-headline-sm text-light-on-surface mb-gutter-md">
                  Receipts &amp; Invoices
                </h2>
                <div className="divide-y divide-light-outline-variant">
                  {orders.map((ord) => (
                    <div key={ord.id} className="py-3 flex items-center justify-between gap-gutter-md">
                      <div>
                        <p className="font-title text-title-md text-light-on-surface">
                          Invoice{' '}
                          <span className="font-mono text-mono-sm">
                            {ord.orderRef.replace('OGS-', 'INV-')}
                          </span>
                        </p>
                        <p className="font-body text-body-sm text-light-on-surface-variant">
                          {ord.dateLabel} • Settled in {ord.gatewayCurrency} (
                          {formatCurrency(ord.totalUsd, ord.gatewayCurrency)})
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setReceiptOrder(ord)}
                        className="px-3 py-1.5 rounded border border-light-outline-variant hover:border-light-primary font-label text-label-md text-light-primary cursor-pointer"
                      >
                        View Receipt
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* TAB 8: SUPPORT TICKETS */}
            {activeTab === 'support' && (
              <section className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
                <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                  <h2 className="font-headline text-headline-sm text-light-on-surface">Support Tickets</h2>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => navigate('support')}
                      className="px-gutter-md py-2 rounded border border-light-primary text-light-primary font-label text-label-md hover:bg-light-surface-container-low cursor-pointer"
                    >
                      Open Help Centre
                    </button>
                    <button
                      type="button"
                      onClick={() => setTicketModalOpen(true)}
                      className="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container cursor-pointer"
                    >
                      Open New Ticket
                    </button>
                  </div>
                </div>
                <div className="divide-y divide-light-outline-variant">
                  {tickets.map((t) => {
                    const isOpen = expandedTicketId === t.id;
                    return (
                      <div key={t.id} className="py-3 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-gutter-md">
                          <div>
                            <p className="font-title text-title-md text-light-on-surface">{t.subject}</p>
                            <p className="font-body text-body-sm text-light-on-surface-variant">
                              <span className="font-mono text-mono-sm">{t.ticketRef}</span> • {t.updatedLabel}
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <span
                              className={`px-2.5 py-0.5 rounded-full font-label text-label-sm ${
                                t.status === 'resolved'
                                  ? 'bg-success-container text-on-success-container'
                                  : 'bg-light-surface-container text-light-primary'
                              }`}
                            >
                              {t.status === 'resolved'
                                ? 'Resolved'
                                : t.status === 'agent_replied'
                                  ? 'Agent Replied'
                                  : 'Open'}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                if (isOpen) {
                                  setExpandedTicketId(null);
                                } else {
                                  setExpandedTicketId(t.id);
                                  loadTicketMessages(t.id);
                                }
                              }}
                              className="px-2.5 py-1 rounded border border-light-outline-variant font-label text-label-sm text-light-primary cursor-pointer"
                            >
                              {isOpen ? 'Hide Thread' : 'Conversation'}
                            </button>
                          </div>
                        </div>

                        {isOpen && (
                          <div className="rounded bg-light-surface-container-low border border-light-outline-variant p-3 space-y-2">
                            {(t.messages && t.messages.length > 0
                              ? t.messages
                              : [
                                  {
                                    id: 'init',
                                    senderUid: t.userId,
                                    senderName: displayName,
                                    senderRole: 'customer' as const,
                                    body: t.message,
                                    dateLabel: t.updatedLabel,
                                  },
                                ]
                            ).map((m) => (
                              <div key={m.id} className="p-2.5 rounded bg-light-surface border border-light-outline-variant">
                                <p className="font-label text-label-sm text-light-primary">
                                  {m.senderName} • {m.dateLabel}
                                </p>
                                <p className="font-body text-body-sm text-light-on-surface mt-0.5">{m.body}</p>
                              </div>
                            ))}
                            <form
                              onSubmit={async (e) => {
                                e.preventDefault();
                                if (!ticketReplyText.trim()) return;
                                await replyToTicket(t.id, ticketReplyText, false);
                                setTicketReplyText('');
                              }}
                              className="flex gap-2 pt-1"
                            >
                              <input
                                type="text"
                                required
                                value={ticketReplyText}
                                onChange={(e) => setTicketReplyText(e.target.value)}
                                placeholder="Write a follow-up reply..."
                                className="flex-1 rounded border border-light-outline-variant bg-light-surface px-3 py-1.5 font-body text-body-sm"
                              />
                              <button
                                type="submit"
                                className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
                              >
                                Send
                              </button>
                            </form>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* TAB 9: SECURITY & NOTIFICATION PREFERENCES */}
            {activeTab === 'referrals' && <CustomerReferralPanel />}
            {activeTab === 'loyalty' && <CustomerLoyaltyPanel onOpenOrders={() => setActiveTab('orders')} />}
            {activeTab === 'security' && (
              <section className="space-y-gutter-lg">
                <CustomerPushNotificationsCard />
                <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg">
                  <h2 className="font-headline text-headline-sm text-light-on-surface mb-gutter-md">
                    Notification Preferences
                  </h2>
                  <div className="space-y-3">
                    <label className="flex items-center justify-between gap-gutter-md cursor-pointer">
                      <div>
                        <p className="font-title text-title-md text-light-on-surface">
                          Order &amp; Shipping Updates
                        </p>
                        <p className="font-body text-body-sm text-light-on-surface-variant">
                          Real-time dispatch, customs, and delivery alerts.
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={notifOrders}
                        onChange={(e) => setNotifPrefs(e.target.checked, notifSubs)}
                        className="rounded text-light-primary focus:ring-light-primary w-5 h-5"
                      />
                    </label>
                    <label className="flex items-center justify-between gap-gutter-md cursor-pointer">
                      <div>
                        <p className="font-title text-title-md text-light-on-surface">
                          Subscription Expiry Reminders
                        </p>
                        <p className="font-body text-body-sm text-light-on-surface-variant">
                          Notify 7 days before Canva Pro, CapCut Pro, or Netflix plans expire.
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={notifSubs}
                        onChange={(e) => setNotifPrefs(notifOrders, e.target.checked)}
                        className="rounded text-light-primary focus:ring-light-primary w-5 h-5"
                      />
                    </label>
                  </div>
                </div>

                <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg">
                  <h2 className="font-headline text-headline-sm text-light-on-surface mb-gutter-md">
                    Account Security Settings
                  </h2>
                  <CustomerSecuritySection />
                </div>

                <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg">
                  <h2 className="font-headline text-headline-sm text-light-on-surface mb-gutter-md">
                    Privacy &amp; Data Controls
                  </h2>
                  <CustomerPrivacyControls />
                </div>
              </section>
            )}
          </div>
        </div>
      </main>

      {/* Receipt Modal */}
      {receiptOrder && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setReceiptOrder(null)}
        >
          <div
            className="max-w-md w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-headline text-headline-sm text-light-on-surface">
                Receipt {receiptOrder.orderRef.replace('OGS-', 'INV-')}
              </h3>
              <span
                className={`px-2 py-0.5 rounded-full font-label text-label-sm ${
                  receiptOrder.paymentStatus === 'refunded'
                    ? 'bg-light-surface-variant text-light-on-surface-variant'
                    : isOrderPaid(receiptOrder)
                      ? 'bg-success-container text-on-success-container'
                      : 'bg-warning-container text-on-warning-container'
                }`}
              >
                {receiptOrder.paymentStatus === 'refunded'
                  ? 'Refunded'
                  : isOrderPaid(receiptOrder)
                    ? 'Paid'
                    : 'Unpaid / Pending'}
              </span>
            </div>
            <dl className="space-y-2 font-body text-body-sm border-y border-light-outline-variant py-gutter-md">
              <div className="flex justify-between">
                <dt className="text-light-on-surface-variant">Customer</dt>
                <dd className="text-light-on-surface font-semibold">{receiptOrder.customerName}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-light-on-surface-variant">Items</dt>
                <dd className="text-light-on-surface text-right">{receiptOrder.itemTitles.join(', ')}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-light-on-surface-variant">Transaction Ref</dt>
                <dd className="font-mono text-light-on-surface">{receiptOrder.transactionRef || 'Legacy'}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-light-on-surface-variant">Gateway Charge / Settlement</dt>
                <dd className="font-mono text-light-primary">
                  {receiptOrder.transactionCurrency || receiptOrder.gatewayCurrency}{' '}
                  {typeof receiptOrder.transactionAmount === 'number'
                    ? receiptOrder.transactionAmount.toLocaleString('en-US')
                    : formatCurrency(receiptOrder.totalUsd, receiptOrder.gatewayCurrency)}
                  {receiptOrder.settlementCurrency
                    ? ` (Settles ${receiptOrder.settlementCurrency})`
                    : ''}
                </dd>
              </div>
            </dl>
            <button
              type="button"
              onClick={() => setReceiptOrder(null)}
              className="w-full py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      )}

      {/* Add Address Modal */}
      {addressModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setAddressModalOpen(false)}
        >
          <form
            onSubmit={handleSaveAddress}
            onClick={(e) => e.stopPropagation()}
            className="max-w-md w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md"
          >
            <h3 className="font-headline text-headline-sm text-light-on-surface">
              Add Delivery Address
            </h3>
            <div className="space-y-3">
              <input
                required
                placeholder="Label (e.g. UK London Office)"
                value={addrLabel}
                onChange={(e) => setAddrLabel(e.target.value)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
              />
              <select
                value={addrCountry}
                onChange={(e) => setAddrCountry(e.target.value as CountryIsoCode)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
              >
                {SUPPORTED_ADDRESS_COUNTRIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name}
                  </option>
                ))}
              </select>
              <input
                required
                placeholder="Street Address"
                value={addrStreet}
                onChange={(e) => setAddrStreet(e.target.value)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  required
                  placeholder="City"
                  value={addrCity}
                  onChange={(e) => setAddrCity(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                />
                <input
                  placeholder="Postal Code"
                  value={addrPostal}
                  onChange={(e) => setAddrPostal(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                />
              </div>
              <input
                placeholder="Phone Number"
                value={addrPhone}
                onChange={(e) => setAddrPhone(e.target.value)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setAddressModalOpen(false)}
                className="flex-1 py-2 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
              >
                Save Address
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Open Support Ticket Modal */}
      {ticketModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setTicketModalOpen(false)}
        >
          <form
            onSubmit={handleCreateTicket}
            onClick={(e) => e.stopPropagation()}
            className="max-w-md w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md"
          >
            <h3 className="font-headline text-headline-sm text-light-on-surface">
              Open Support Ticket
            </h3>
            <div className="space-y-3">
              <input
                required
                placeholder="Subject (e.g. Tracking update or Digital access)"
                value={ticketSubject}
                onChange={(e) => setTicketSubject(e.target.value)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
              />
              <textarea
                required
                rows={4}
                placeholder="Describe how OGS Market support can help..."
                value={ticketMessage}
                onChange={(e) => setTicketMessage(e.target.value)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setTicketModalOpen(false)}
                className="flex-1 py-2 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
              >
                Submit Ticket
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Order Details, Cancel & Request Refund Modal */}
      {detailOrder && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Order details for ${detailOrder.orderRef}`}
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setDetailOrder(null)}
        >
          <div
            className="max-w-lg w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-headline text-headline-sm text-light-on-surface">
                  Order {detailOrder.orderRef}
                </h3>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  {detailOrder.dateLabel} • Status: {detailOrder.status}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailOrder(null)}
                className="p-1 rounded border border-light-outline-variant"
              >
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">close</span>
              </button>
            </div>

            <div className="rounded-md bg-light-surface-container-low border border-light-outline-variant p-gutter-md space-y-1.5 font-body text-body-sm">
              {(() => {
                const detTrack = centralTrackingMap[detailOrder.orderRef];
                const detStage = detTrack?.trackingStage || deriveFallbackTrackingStage(detailOrder);
                const detMeta = TRACKING_STAGE_META[detStage];
                return (
                  <>
                    <p>
                      <strong>Central Stage:</strong>{' '}
                      <span className="font-semibold text-light-primary">{detMeta.label}</span>
                    </p>
                    <p><strong>Items:</strong> {detailOrder.itemTitles.join(', ')}</p>
                    <p>
                      <strong>Carrier &amp; Tracking:</strong>{' '}
                      <span>{detTrack?.carrierName || detailOrder.carrierName || 'International Courier'}</span>{' '}
                      (<span className="font-mono">{detTrack?.trackingNumber || detailOrder.trackingNumber}</span>)
                      {detTrack?.trackingUrl && /^https:\/\//i.test(detTrack.trackingUrl) && (
                        <>
                          {' '}
                          <a
                            href={detTrack.trackingUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-light-primary font-semibold underline"
                          >
                            Open Carrier Link
                          </a>
                        </>
                      )}
                    </p>
                    {(detTrack?.estimatedDeliveryWindow || detailOrder.estimatedDeliveryWindow) && (
                      <p>
                        <strong>Estimated Delivery:</strong>{' '}
                        {detTrack?.estimatedDeliveryWindow || detailOrder.estimatedDeliveryWindow}
                      </p>
                    )}
                    {detTrack?.eligibility && (
                      <p className="text-light-on-surface-variant bg-light-surface rounded border border-light-outline-variant p-2">
                        <strong>Policy:</strong> {detTrack.eligibility.policyNote}
                      </p>
                    )}
                    <p><strong>Destination:</strong> {detailOrder.shippingAddressSummary || CURRENCIES[detailOrder.countryCode].country}</p>
                    <p><strong>Total Paid / Recorded:</strong> {formatCurrency(detailOrder.totalUsd, currency)} ({detailOrder.gatewayCurrency})</p>
                    {detTrack?.timeline && detTrack.timeline.length > 0 && (
                      <div className="pt-2 mt-2 border-t border-light-outline-variant space-y-1 max-h-36 overflow-y-auto">
                        <p className="font-label text-label-sm text-light-on-surface">Fulfilment Timeline</p>
                        {detTrack.timeline.map((evt) => (
                          <p key={evt.id} className="text-body-sm text-light-on-surface-variant">
                            <span className="font-mono text-mono-sm text-light-primary">
                              {TRACKING_STAGE_META[evt.stage]?.label || evt.stage}:
                            </span>{' '}
                            {evt.detail}
                          </p>
                        ))}
                      </div>
                    )}
                  </>
                );
              })()}
            </div>

            {detailOrder.status === 'confirmed' && (
              <button
                type="button"
                onClick={async () => {
                  await cancelOrder(detailOrder.id);
                  setDetailOrder(null);
                }}
                className="w-full py-2 rounded border border-light-error text-light-error font-label text-label-md hover:bg-light-error-container cursor-pointer"
              >
                Cancel Confirmed Order
              </button>
            )}

            {detailOrder.status !== 'cancelled' && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!refundReason.trim() || submittingRefund) return;
                  setSubmittingRefund(true);
                  try {
                    const token = await getIdToken();
                    let submittedServerReq = false;
                    if (token && centralTrackingMap[detailOrder.orderRef]) {
                      const res = await fetch(`/api/orders/${encodeURIComponent(detailOrder.orderRef)}/requests`, {
                        method: 'POST',
                        headers: {
                          'Content-Type': 'application/json',
                          Authorization: `Bearer ${token}`,
                        },
                        body: JSON.stringify({
                          type: issueType,
                          reason: refundReason.trim(),
                          supportingDetails: issueDetails.trim(),
                        }),
                      });
                      if (res.ok) {
                        submittedServerReq = true;
                        showToast(`Submitted ${issueType.replace(/_/g, ' ')} request for ${detailOrder.orderRef}`);
                      }
                    }
                    if (!submittedServerReq) {
                      await requestRefund({
                        orderRef: detailOrder.orderRef,
                        itemTitle: detailOrder.itemTitles[0] || detailOrder.orderRef,
                        market: CURRENCIES[detailOrder.countryCode].marketCode,
                        reason: `[${issueType.replace(/_/g, ' ')}] ${refundReason}${issueDetails ? ` — ${issueDetails}` : ''}`,
                        amountUsd: detailOrder.totalUsd,
                      });
                    }
                    setIssueDetails('');
                    setRefundReason('');
                    setDetailOrder(null);
                  } finally {
                    setSubmittingRefund(false);
                  }
                }}
                className="space-y-2 pt-2 border-t border-light-outline-variant"
              >
                <label htmlFor="issue-type-select" className="block font-label text-label-md text-light-on-surface">
                  Request Cancellation, Return or Report Delivery Issue
                </label>
                <select
                  id="issue-type-select"
                  value={issueType}
                  onChange={(e) => setIssueType(e.target.value as typeof issueType)}
                  className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                >
                  <option value="cancellation">Cancellation Request (pre-dispatch eligible)</option>
                  <option value="return">Return Request</option>
                  <option value="damaged_item">Damaged Product</option>
                  <option value="incorrect_item">Incorrect Product</option>
                  <option value="missing_delivery">Missing Delivery</option>
                  <option value="failed_delivery">Failed Delivery</option>
                  <option value="supplier_dispute">Supplier Dispute</option>
                </select>
                {issueType === 'cancellation' && centralTrackingMap[detailOrder.orderRef]?.eligibility?.isPostDispatch && (
                  <p className="font-body text-body-sm bg-warning-container text-on-warning-container rounded p-2">
                    This order has already been dispatched. Cancellation cannot be guaranteed after dispatch — Super Admin will review return or recall options.
                  </p>
                )}
                <textarea
                  id="refund-reason-input"
                  rows={2}
                  required
                  value={refundReason}
                  onChange={(e) => setRefundReason(e.target.value)}
                  placeholder="Describe the reason for your request..."
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
                />
                <input
                  type="text"
                  value={issueDetails}
                  onChange={(e) => setIssueDetails(e.target.value)}
                  placeholder="Optional supporting details (courier note, photos reference, etc.)"
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
                />
                <button
                  type="submit"
                  disabled={submittingRefund}
                  className="w-full py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
                >
                  {submittingRefund ? 'Submitting...' : 'Submit Request for Review'}
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Edit Profile Modal */}
      {profileModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setProfileModalOpen(false)}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await updateUserProfile({
                displayName: editName,
                phone: editPhone,
                preferredCurrency: editCurrency,
                countryOfResidence: editCountry,
                stateRegion: editStateRegion,
                gender: editGender,
                referralSource: editReferral,
              });
              setProfileModalOpen(false);
            }}
            onClick={(e) => e.stopPropagation()}
            className="max-w-md w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md max-h-[90vh] overflow-y-auto"
          >
            <h3 className="font-headline text-headline-sm text-light-on-surface">Edit Customer Profile</h3>
            <div className="space-y-3">
              <div>
                <label className="block font-label text-label-sm mb-1">Full Name</label>
                <input
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                />
              </div>
              <div>
                <label className="block font-label text-label-sm mb-1">Phone Number</label>
                <input
                  required
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                />
                <p className="font-body text-label-sm text-light-on-surface-variant mt-1">
                  Updating your phone number does not mark it as SMS-verified.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-label text-label-sm mb-1">Country of Residence</label>
                  <input
                    value={editCountry}
                    onChange={(e) => setEditCountry(e.target.value)}
                    placeholder="e.g. Nigeria"
                    className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                  />
                </div>
                <div>
                  <label className="block font-label text-label-sm mb-1">State / Province / Region</label>
                  <input
                    value={editStateRegion}
                    onChange={(e) => setEditStateRegion(e.target.value)}
                    placeholder="e.g. Lagos"
                    className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-label text-label-sm mb-1">Gender (Optional)</label>
                  <select
                    value={editGender}
                    onChange={(e) => setEditGender(e.target.value as CustomerGenderOption)}
                    className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                  >
                    <option value="">Not specified</option>
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                    <option value="Prefer not to say">Prefer not to say</option>
                  </select>
                </div>
                <div>
                  <label className="block font-label text-label-sm mb-1">Referral Source (Optional)</label>
                  <select
                    value={editReferral}
                    onChange={(e) => setEditReferral(e.target.value as CustomerReferralOption)}
                    className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                  >
                    <option value="">Not specified</option>
                    <option value="Social media">Social media</option>
                    <option value="Friend or family">Friend or family</option>
                    <option value="Search engine">Search engine</option>
                    <option value="Advertisement">Advertisement</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-label text-label-sm mb-1">Preferred Display Currency</label>
                <select
                  value={editCurrency}
                  onChange={(e) => setEditCurrency(e.target.value as CurrencyCode)}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                >
                  {Object.values(CURRENCIES).map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.selectLabel}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setProfileModalOpen(false)}
                className="flex-1 py-2 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
              >
                Save Profile
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Address Confirmation Modal */}
      {deleteAddrConfirmId && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setDeleteAddrConfirmId(null)}
        >
          <div
            className="max-w-sm w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-headline text-title-lg text-light-on-surface">Delete saved address?</h3>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              This address will be removed from your saved delivery destinations.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setDeleteAddrConfirmId(null)}
                className="flex-1 py-2 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  await deleteAddress(deleteAddrConfirmId);
                  setDeleteAddrConfirmId(null);
                }}
                className="flex-1 py-2 rounded bg-light-error text-light-on-error font-label text-label-md cursor-pointer"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
