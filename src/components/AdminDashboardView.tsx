import { useCallback, useEffect, useMemo, useState } from 'react';
import { BRAND_LOGO_URL, CURRENCIES, TRACKING_STAGE_META } from '../data/catalog';
import type {
  CurrencyCode,
  CurrencyQuoteInfo,
  DivisionType,
  HistoricalPaymentProviderId,
  OrderRecord,
  PaymentProviderCapability,
  PaymentProviderId,
  ProductItem,
  TrackingStage,
} from '../data/catalog';
import { useStore } from '../context/StoreContext';
import { AdminDigitalSection } from './AdminDigitalSection';
import { AdminSubscriptionsSection } from './AdminSubscriptionsSection';
import {
  AdminAiAssistantSection,
  type AdminAiOverviewResponse,
} from './AdminAiAssistantSection';
import { AdminSecuritySection } from './AdminSecuritySection';
import { AdminInternationalCentre } from './AdminInternationalCentre';
import { AdminGovernanceCentre } from './AdminGovernanceCentre';
import { AdminInfrastructureCentre } from './AdminInfrastructureCentre';
import { AdminBetaLaunchCentre } from './AdminBetaLaunchCentre';
import { AdminFraudRiskCentre } from './AdminFraudRiskCentre';
import { AdminCommandCentre } from './AdminCommandCentre';
import { AdminSupportCrmHub } from './AdminSupportCrmHub';
import { AdminProductIntelCentre } from './AdminProductIntelCentre';
import { AdminShippingManagementPanel } from './AdminShippingManagementPanel';
import {
  AdminPaymentDisputesPanel,
  type AdminPaymentDispute,
} from './AdminPaymentDisputesPanel';
import { AdminBiDashboard } from './AdminBiDashboard';
import { AdminCurrencyPricingPanel } from './AdminCurrencyPricingPanel';
import { AdminMarketingDashboard } from './AdminMarketingDashboard';
import { AdminAutomationCentre } from './AdminAutomationCentre';
import { getBrowserPasskeyAssertion, isWebAuthnSupported } from '../lib/adminWebAuthn';
import {
  AdminPaymentReadinessPanel,
  type PaymentMerchantReadinessReportView,
} from './AdminPaymentReadinessPanel';
import { ResilientImage } from './ResilientImage';

interface AdminPaymentTransaction {
  txRef: string;
  orderRef: string;
  customerName: string;
  customerEmail: string;
  countryCode: CurrencyCode;
  providerId: HistoricalPaymentProviderId;
  providerName: string;
  mode: string;
  status: string;
  verifiedByServer: boolean;
  totalUsd: number;
  quote: CurrencyQuoteInfo;
  fulfilment: {
    overallState: string;
    physicalQueueStatus: string;
    digitalUnlockStatus: string;
    subscriptionQueueStatus: string;
    fulfilmentDispatchedCount: number;
  };
  failureReason?: string;
  refundRef?: string;
  refundedAmountUsd?: number;
  refundedTransactionAmount?: number;
  refundHistory?: {
    refundRef: string;
    amountUsd: number;
    transactionAmount: number;
    currency: CurrencyCode;
    mode: string;
    status: string;
    reason: string;
    approvedBy: string;
    createdAt: string;
  }[];
  orderSyncState?: 'pending' | 'synced' | 'sync_failed';
  orderSyncError?: string;
  createdAt: string;
}

interface AdminPaymentOverview {
  environmentMode: string;
  merchantReadiness?: PaymentMerchantReadinessReportView;
  providers: PaymentProviderCapability[];
  stats: {
    total: number;
    succeeded: number;
    processing: number;
    pending: number;
    failed: number;
    refunded: number;
    partiallyRefunded: number;
    syncFailedCount: number;
    totalSettledUsd: number;
    totalRefundedUsd: number;
    openDisputesCount?: number;
    totalDisputesCount?: number;
    disputedVolumeUsd?: number;
  };
  disputes?: AdminPaymentDispute[];
  byCurrency?: {
    currency: CurrencyCode;
    isActiveCheckoutCurrency: boolean;
    totalTransactions: number;
    succeededCount: number;
    processingCount: number;
    pendingCount: number;
    failedCount: number;
    refundedCount: number;
    partiallyRefundedCount: number;
    settledVolume: number;
    pendingVolume: number;
    refundedVolume: number;
    netSettledVolume: number;
  }[];
  byCountry?: {
    countryCode: CurrencyCode;
    country: string;
    count: number;
    succeededCount: number;
    volumeUsd: number;
  }[];
  byProvider?: {
    providerId: HistoricalPaymentProviderId;
    providerName: string;
    count: number;
    succeededCount: number;
    failedCount: number;
    volumeUsd: number;
  }[];
  transactions: AdminPaymentTransaction[];
  webhookHealth: {
    totalReceived: number;
    validProcessed: number;
    duplicatesIgnored: number;
    invalidSignaturesRejected: number;
    recentLogs: {
      id: string;
      timestamp: string;
      providerId: PaymentProviderId;
      eventType: string;
      txRef: string;
      signatureValid: boolean;
      duplicate: boolean;
      outcome: string;
      detail: string;
    }[];
  };
  auditLogs: {
    id: string;
    timestamp: string;
    actor: string;
    action: string;
    txRef: string;
    providerId: PaymentProviderId;
    outcome: string;
    detail: string;
  }[];
}

interface ReconciliationSummary {
  checkedAt: string;
  totalTransactions: number;
  succeededCount: number;
  processingCount: number;
  pendingCount: number;
  failedOrCancelledCount: number;
  currencyMismatchCount: number;
  refundedCount: number;
  partiallyRefundedCount: number;
  syncFailedCount: number;
  duplicateWebhooksBlocked: number;
  invalidSignaturesRejected: number;
  anomalies: { txRef: string; issue: string }[];
}

interface AdminSupplierView {
  id: string;
  name: string;
  adapterType: 'sandbox_mock' | 'rest_json';
  isSandboxMock: boolean;
  sandboxScenario: 'normal' | 'low_stock' | 'shipping_unavailable' | 'order_reject' | 'api_error_once' | 'api_error_always';
  apiBaseUrl: string;
  regionOrigin: string;
  active: boolean;
  connectionStatus: 'untested' | 'connected_sandbox' | 'connected_live' | 'error';
  supportedMarkets: ('NG' | 'UK' | 'US')[];
  quoteUnavailableMarkets: ('NG' | 'UK' | 'US')[];
  notes: string;
  lastTestedAt?: string;
  lastLatencyMs?: number;
  lastSyncAt?: string;
  lastError?: string;
  hasApiKey: boolean;
  maskedApiKey: string;
  hasApiSecret: boolean;
  hasWebhookSecret: boolean;
  modeLabel: string;
  stats: {
    importedCount: number;
    publishedCount: number;
    ordersSubmitted: number;
    ordersAccepted: number;
    ordersFailed: number;
    avgDispatchHours: number | null;
  };
}

interface SupplierCatalogImportItem {
  importId: string;
  supplierId: string;
  supplierName: string;
  isSandboxMock: boolean;
  supplierProductId: string;
  catalogProductId: string;
  title: string;
  category: string;
  availableStock: number;
  availabilityStatus: 'in_stock' | 'low_stock' | 'out_of_stock' | 'unavailable';
  supplierCostUsd: number;
  supplierShippingUsd: number;
  applicableExpensesUsd: number;
  markupType: 'percent' | 'fixed' | 'override';
  markupValue: number;
  priceOverrideUsd?: number;
  minProfitUsd: number;
  estimatedSellingPriceUsd: number;
  estimatedProfitUsd: number;
  estimatedMarginPct: number;
  reviewStatus: 'pending_review' | 'approved_published' | 'rejected';
  pricingHistory: {
    id: string;
    timestamp: string;
    actor: string;
    markupType: string;
    markupValue: number;
    estimatedSellingPriceUsd: number;
    estimatedProfitUsd: number;
    note: string;
  }[];
  lastStockSyncAt?: string;
}

interface CentralFulfilmentOrderRecord {
  orderRef: string;
  txRef: string;
  customerEmail: string;
  countryCode: CurrencyCode;
  marketCode: string;
  shippingMethod: string;
  items: { productId: string; title: string; qty: number; supplierId?: string; supplierProductId?: string }[];
  supplierId?: string;
  supplierName?: string;
  supplierOrderRef?: string;
  carrierName?: string;
  trackingNumber?: string;
  estimatedDeliveryWindow?: string;
  trackingStage: TrackingStage;
  paymentVerified: boolean;
  submissionAttempts: number;
  maxRetries: number;
  lastSubmissionError?: string;
  timeline: {
    id: string;
    timestamp: string;
    stage: TrackingStage;
    actor: string;
    detail: string;
  }[];
}

interface AdminSuppliersOverview {
  health: {
    totalSuppliers: number;
    activeSuppliers: number;
    liveConnectedCount: number;
    sandboxConnectedCount: number;
    publishedProductCount: number;
    pendingReviewCount: number;
    lowOrOutOfStockCount: number;
    failedOrderCount: number;
    unacknowledgedAlertCount: number;
    summaryLine: string;
  };
  suppliers: AdminSupplierView[];
  imports: SupplierCatalogImportItem[];
  fulfilmentOrders: CentralFulfilmentOrderRecord[];
  errorLogs: {
    id: string;
    timestamp: string;
    supplierName?: string;
    category: string;
    severity: 'warning' | 'error';
    orderRef?: string;
    message: string;
    acknowledged: boolean;
  }[];
  syncLogs: {
    id: string;
    timestamp: string;
    supplierName: string;
    action: string;
    outcome: string;
    detail: string;
  }[];
}

type AdminTabId =
  | 'overview'
  | 'products'
  | 'inventory'
  | 'orders'
  | 'digital'
  | 'subscriptions'
  | 'payments'
  | 'refunds'
  | 'suppliers'
  | 'promotions'
  | 'marketing'
  | 'customers'
  | 'reviews'
  | 'bi'
  | 'international'
  | 'governance'
  | 'infrastructure'
  | 'beta-launch'
  | 'fraud'
  | 'support-crm'
  | 'product-intel'
  | 'automation'
  | 'ai-assistant'
  | 'security';

const ADMIN_SECTIONS: { id: AdminTabId; label: string; icon: string; primary?: boolean }[] = [
  { id: 'overview', label: 'Overview', icon: 'dashboard' },
  { id: 'products', label: 'Product Management', icon: 'inventory_2' },
  { id: 'inventory', label: 'Inventory & Sync', icon: 'warehouse' },
  { id: 'orders', label: 'Orders & Fulfilment', icon: 'local_shipping' },
  { id: 'digital', label: 'Digital Products', icon: 'folder_zip' },
  { id: 'subscriptions', label: 'Subscriptions', icon: 'subscriptions' },
  { id: 'payments', label: 'Payments', icon: 'payments' },
  { id: 'refunds', label: 'Refund Approvals', icon: 'assignment_return' },
  { id: 'suppliers', label: 'Suppliers', icon: 'hub' },
  { id: 'promotions', label: 'Promotions', icon: 'sell' },
  { id: 'marketing', label: 'Marketing & SEO', icon: 'campaign' },
  { id: 'international', label: 'International Markets', icon: 'public' },
  { id: 'governance', label: 'Brand & Governance', icon: 'gavel' },
  { id: 'infrastructure', label: 'Infrastructure', icon: 'speed' },
  { id: 'beta-launch', label: 'Beta Launch', icon: 'science' },
  { id: 'fraud', label: 'Fraud & Risk', icon: 'gpp_maybe' },
  { id: 'support-crm', label: 'Support & CRM', icon: 'support_agent' },
  { id: 'product-intel', label: 'Product Intelligence', icon: 'psychology' },
  { id: 'customers', label: 'Customers', icon: 'group' },
  { id: 'reviews', label: 'Reviews & Ratings', icon: 'reviews' },
  { id: 'bi', label: 'Business Intelligence', icon: 'analytics' },
  { id: 'automation', label: 'Automation Centre', icon: 'account_tree' },
  { id: 'ai-assistant', label: 'AI Management', icon: 'auto_awesome', primary: true },
  { id: 'security', label: 'Security & Settings', icon: 'shield_lock' },
];

export function AdminDashboardView() {
  const {
    navigate,
    products,
    categories,
    reviews,
    auditLogs,
    orders,
    tickets,
    refunds,
    coupons,
    activeMarkets,
    toggleMarketActive,
    promoBannerEnabled,
    promoBannerCode,
    updatePromoCampaign,
    authReady,
    isAdmin,
    adminSessionVerified,
    setAdminSessionState,
    adminFetch,
    user,
    getIdToken,
    signInWithGoogle,
    signOutUser,
    decideRefund,
    updateOrderStatus,
    syncAdminPermissionFromProposal,
    refreshSyncedSupplierProducts,
    refreshSyncedDigitalProducts,
    refreshSyncedSubscriptionProducts,
    createProduct,
    updateProduct,
    adjustProductStock,
    createCategory,
    toggleCategoryActive,
    createCoupon,
    toggleCouponActive,
    moderateReview,
    showToast,
  } = useStore();

  const [collapsed, setCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<AdminTabId>('overview');
  const [marketFilter, setMarketFilter] = useState('ALL');
  const [notifOpen, setNotifOpen] = useState(false);

  // Create Product modal
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [newProdTitle, setNewProdTitle] = useState('');
  const [newProdDivision, setNewProdDivision] = useState<DivisionType>('physical');
  const [newProdCategory, setNewProdCategory] = useState('Electronics');
  const [newProdCost, setNewProdCost] = useState('50');
  const [newProdPrice, setNewProdPrice] = useState('89');
  const [newProdDesc, setNewProdDesc] = useState('');

  // Edit Product modal
  const [editingProduct, setEditingProduct] = useState<ProductItem | null>(null);
  const [editProdTitle, setEditProdTitle] = useState('');
  const [editProdCategory, setEditProdCategory] = useState('');
  const [editProdPrice, setEditProdPrice] = useState('');
  const [editProdStock, setEditProdStock] = useState('');
  const [editProdStatus, setEditProdStatus] = useState<ProductItem['status']>('published');

  // Category creation state
  const [catName, setCatName] = useState('');
  const [catDivision, setCatDivision] = useState<DivisionType>('physical');
  const [catSubcategories, setCatSubcategories] = useState('');

  // Order detail/tracking editor state
  const [editingOrder, setEditingOrder] = useState<OrderRecord | null>(null);
  const [editTracking, setEditTracking] = useState('');
  const [editOrderStatus, setEditOrderStatus] = useState<OrderRecord['status']>('confirmed');

  // Refund confirmation dialog state
  const [refundConfirm, setRefundConfirm] = useState<{
    id: string;
    refCode: string;
    decision: 'approved' | 'rejected';
    amountUsd: number;
  } | null>(null);

  // Promo campaign editor
  const [campaignEnabled, setCampaignEnabled] = useState(promoBannerEnabled);
  const [campaignCode, setCampaignCode] = useState(promoBannerCode);

  // Coupon modal
  const [couponModalOpen, setCouponModalOpen] = useState(false);
  const [newCouponCode, setNewCouponCode] = useState('');
  const [newCouponDiscount, setNewCouponDiscount] = useState('10');
  const [newCouponDesc, setNewCouponDesc] = useState('');

  // Sync / AI / Server config status states
  const [lastSyncText, setLastSyncText] = useState('UK Tech Hub • Staging catalog synced');
  const [aiOverview, setAiOverview] = useState<AdminAiOverviewResponse | null>(null);
  const [aiSubTab, setAiSubTab] = useState<'radar' | 'reports' | 'notifications' | 'approvals' | 'tickets'>('radar');
  const [serverConfig, setServerConfig] = useState<{
    geminiConfigured: boolean;
    geminiModel?: string;
    serverErrorsCount?: number;
    firebaseProjectId: string;
    superAdminEmail: string;
    superAdminEnvConfigured?: boolean;
    verifiedAdminEmail?: string | null;
    tokenVerificationActive?: boolean;
    paymentGateways: string;
    supplierFeeds: string;
    digitalDelivery?: string;
    subscriptionsSummary?: string;
    emailService?: { configured: boolean; provider: string; detail: string };
  } | null>(null);
  const [subBiStats, setSubBiStats] = useState<{
    totalSold: number;
    active: number;
    expiringSoon: number;
    renewalRatePct: number;
    expirationRatePct: number;
    activationSuccessRatePct: number;
    grossConfirmedRevenueUsd: number;
    totalSupplierCostUsd: number;
    estimatedNetProfitUsd: number;
    profitDisclaimer: string;
  } | null>(null);
  const [serverAuthState, setServerAuthState] = useState<
    'idle' | 'verifying' | 'verified' | 'denied' | 'network_error'
  >('idle');

  // Step-up re-authentication modal for high-risk actions
  const [stepUpPendingRetry, setStepUpPendingRetry] = useState<(() => Promise<void>) | null>(null);
  const [stepUpPin, setStepUpPin] = useState('');
  const [stepUpMfaCode, setStepUpMfaCode] = useState('');
  const [stepUpError, setStepUpError] = useState<string | null>(null);
  const [stepUpBusy, setStepUpBusy] = useState(false);
  const [stepUpHasMfa, setStepUpHasMfa] = useState(false);
  const [stepUpPasskeyCount, setStepUpPasskeyCount] = useState(0);

  const openStepUpModal = useCallback(
    async (retryFn: () => Promise<void>) => {
      setStepUpPendingRetry(() => retryFn);
      setStepUpPin('');
      setStepUpMfaCode('');
      setStepUpError(null);
      try {
        const res = await adminFetch('/api/admin/auth/status');
        if (res.ok) {
          const data = (await res.json()) as { mfaEnrolled?: boolean; passkeyCount?: number };
          setStepUpHasMfa(Boolean(data.mfaEnrolled));
          setStepUpPasskeyCount(Number(data.passkeyCount || 0));
        }
      } catch {
        // Leave defaults
      }
    },
    [adminFetch],
  );

  async function handleSubmitStepUp(e: React.FormEvent) {
    e.preventDefault();
    if (!stepUpPendingRetry || stepUpBusy) return;
    setStepUpBusy(true);
    setStepUpError(null);
    try {
      const res = await adminFetch('/api/admin/auth/step-up', {
        method: 'POST',
        body: JSON.stringify({
          pin: stepUpPin.trim() || undefined,
          secondFactorCode: stepUpMfaCode.trim() || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setStepUpError(data.error || 'Step-up verification failed.');
        return;
      }
      const retry = stepUpPendingRetry;
      setStepUpPendingRetry(null);
      setStepUpPin('');
      setStepUpMfaCode('');
      showToast('Identity confirmed. Proceeding with sensitive action...');
      await retry();
    } finally {
      setStepUpBusy(false);
    }
  }

  async function handlePasskeyStepUp() {
    if (!stepUpPendingRetry || stepUpBusy) return;
    setStepUpBusy(true);
    setStepUpError(null);
    try {
      const optRes = await adminFetch('/api/admin/auth/passkey/auth-options', {
        method: 'POST',
        body: JSON.stringify({ purpose: 'step_up' }),
      });
      const optData = (await optRes.json().catch(() => ({}))) as {
        challengeId?: string;
        options?: {
          challenge: string;
          rpId: string;
          timeout?: number;
          userVerification?: UserVerificationRequirement;
          allowCredentials?: { id: string; type: 'public-key'; transports?: AuthenticatorTransport[] }[];
        };
        error?: string;
      };
      if (!optRes.ok || !optData.challengeId || !optData.options) {
        setStepUpError(optData.error || 'Could not start passkey verification.');
        return;
      }
      const assertion = await getBrowserPasskeyAssertion(optData.options);
      const res = await adminFetch('/api/admin/auth/step-up', {
        method: 'POST',
        body: JSON.stringify({
          passkeyChallengeId: optData.challengeId,
          passkeyAssertion: assertion,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setStepUpError(data.error || 'Passkey verification failed.');
        return;
      }
      const retry = stepUpPendingRetry;
      setStepUpPendingRetry(null);
      showToast('Passkey confirmed. Proceeding with sensitive action...');
      await retry();
    } catch (err) {
      setStepUpError(err instanceof Error ? err.message : 'Passkey verification cancelled or unavailable.');
    } finally {
      setStepUpBusy(false);
    }
  }

  // Admin Payment Console states
  const [paymentOverview, setPaymentOverview] = useState<AdminPaymentOverview | null>(null);
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [txSearch, setTxSearch] = useState('');
  const [txStatusFilter, setTxStatusFilter] = useState('all');
  const [txCurrencyFilter, setTxCurrencyFilter] = useState('ALL');
  const [txProviderFilter, setTxProviderFilter] = useState('all');
  const [txFromDate, setTxFromDate] = useState('');
  const [txToDate, setTxToDate] = useState('');
  const [reconciliationReport, setReconciliationReport] = useState<ReconciliationSummary | null>(null);
  const [refundTxModal, setRefundTxModal] = useState<AdminPaymentTransaction | null>(null);
  const [refundTxReason, setRefundTxReason] = useState('Customer requested refund / Super Admin review');
  const [refundTxAmount, setRefundTxAmount] = useState('');
  const [testingProviderId, setTestingProviderId] = useState<PaymentProviderId | null>(null);
  const [gatewayTestResults, setGatewayTestResults] = useState<
    Record<string, { ok: boolean; status: string; message: string; latencyMs: number; checkedAt: string }>
  >({});
  const [retryingSyncRef, setRetryingSyncRef] = useState<string | null>(null);

  // Admin Supplier & Physical Fulfilment Console states
  const [supplierOverview, setSupplierOverview] = useState<AdminSuppliersOverview | null>(null);
  const [supplierLoading, setSupplierLoading] = useState(false);
  const [supFormName, setSupFormName] = useState('');
  const [supFormAdapter, setSupFormAdapter] = useState<'sandbox_mock' | 'rest_json'>('rest_json');
  const [supFormUrl, setSupFormUrl] = useState('');
  const [supFormRegion, setSupFormRegion] = useState('Lagos / Global Dispatch Hub');
  const [supFormNotes, setSupFormNotes] = useState('');
  const [credModalSup, setCredModalSup] = useState<AdminSupplierView | null>(null);
  const [credApiKey, setCredApiKey] = useState('');
  const [credApiSecret, setCredApiSecret] = useState('');
  const [credWebhookSecret, setCredWebhookSecret] = useState('');
  const [pricingModalItem, setPricingModalItem] = useState<SupplierCatalogImportItem | null>(null);
  const [pricingMode, setPricingMode] = useState<'percent' | 'fixed' | 'override'>('percent');
  const [pricingValue, setPricingValue] = useState('35');
  const [pricingShipUsd, setPricingShipUsd] = useState('10');
  const [pricingExpUsd, setPricingExpUsd] = useState('3');
  const [pricingMinProfit, setPricingMinProfit] = useState('8');
  const [pricingNote, setPricingNote] = useState('');
  const [editTrackingStage, setEditTrackingStage] = useState<TrackingStage>('processing');
  const [editCarrierName, setEditCarrierName] = useState('');
  const [editEtaWindow, setEditEtaWindow] = useState('');

  useEffect(() => {
    setCampaignEnabled(promoBannerEnabled);
    setCampaignCode(promoBannerCode);
  }, [promoBannerEnabled, promoBannerCode]);

  useEffect(() => {
    let active = true;
    async function verifyServerAdminSession() {
      if (!authReady) return;
      if (!user || !isAdmin || !adminSessionVerified) {
        if (active) {
          setServerConfig(null);
          setServerAuthState('idle');
        }
        return;
      }

      if (active) setServerAuthState('verifying');
      try {
        const res = await adminFetch('/api/admin/config-status');
        if (!active) return;
        if (res.status === 401) {
          const payload = (await res.json().catch(() => ({}))) as { code?: string };
          setServerConfig(null);
          if (payload.code === 'ADMIN_SESSION_REQUIRED') {
            setAdminSessionState(false, null);
            setServerAuthState('idle');
            navigate('admin-login');
            return;
          }
          setServerAuthState('denied');
          return;
        }
        if (res.status === 403) {
          setServerConfig(null);
          setServerAuthState('denied');
          return;
        }
        if (res.ok) {
          const data = await res.json();
          setServerConfig(data);
          setServerAuthState('verified');
        } else {
          setServerAuthState('network_error');
        }
      } catch {
        if (active) setServerAuthState('network_error');
      }
    }
    verifyServerAdminSession();
    return () => {
      active = false;
    };
  }, [authReady, isAdmin, adminSessionVerified, user, activeTab, adminFetch, setAdminSessionState, navigate]);

  const loadPaymentOverview = useCallback(async () => {
    if (!authReady || !isAdmin || !user) return;
    setPaymentLoading(true);
    try {
      const token = await getIdToken();
      if (!token) return;
      const params = new URLSearchParams();
      if (txStatusFilter !== 'all') params.set('status', txStatusFilter);
      if (txCurrencyFilter !== 'ALL') params.set('currency', txCurrencyFilter);
      if (txProviderFilter !== 'all') params.set('provider', txProviderFilter);
      if (txSearch.trim()) params.set('search', txSearch.trim());
      if (txFromDate) params.set('fromDate', txFromDate);
      if (txToDate) params.set('toDate', txToDate);

      const res = await adminFetch(`/api/admin/payments/overview?${params.toString()}`);
      if (res.ok) {
        const data = (await res.json()) as AdminPaymentOverview;
        setPaymentOverview(data);
      }
    } finally {
      setPaymentLoading(false);
    }
  }, [
    authReady,
    isAdmin,
    user,
    adminFetch,
    txStatusFilter,
    txCurrencyFilter,
    txProviderFilter,
    txSearch,
    txFromDate,
    txToDate,
  ]);

  const loadSupplierOverview = useCallback(async () => {
    if (!authReady || !isAdmin || !user) return;
    setSupplierLoading(true);
    try {
      const res = await adminFetch('/api/admin/suppliers/overview');
      if (res.ok) {
        const data = (await res.json()) as AdminSuppliersOverview;
        setSupplierOverview(data);
        if (data.suppliers[0]?.lastSyncAt) {
          setLastSyncText(`${data.suppliers[0].name} • ${new Date(data.suppliers[0].lastSyncAt).toLocaleTimeString()}`);
        }
      }
    } finally {
      setSupplierLoading(false);
    }
  }, [authReady, isAdmin, user, adminFetch]);

  useEffect(() => {
    if (serverAuthState === 'verified' && (activeTab === 'suppliers' || activeTab === 'orders' || activeTab === 'overview' || activeTab === 'inventory' || activeTab === 'products')) {
      loadSupplierOverview();
    }
  }, [activeTab, serverAuthState, loadSupplierOverview]);

  useEffect(() => {
    if (activeTab === 'payments' && serverAuthState === 'verified') {
      loadPaymentOverview();
    }
  }, [activeTab, serverAuthState, loadPaymentOverview]);

  const loadAiOverview = useCallback(async () => {
    if (!authReady || !isAdmin || !user) return;
    try {
      const res = await adminFetch('/api/admin/ai/overview', {
        method: 'POST',
        body: JSON.stringify({
          clientSummary: {
            ordersCount: orders.length,
            ordersPendingCount: orders.filter(
              (o) => !['delivered', 'cancelled'].includes(o.status),
            ).length,
            ordersTotalUsd: Number(orders.reduce((s, o) => s + o.totalUsd, 0).toFixed(2)),
            refundsPendingCount: refunds.filter((r) => r.status === 'pending').length,
            ticketsOpenCount: tickets.filter((t) => t.status !== 'resolved').length,
            lowStockProducts: products
              .filter((p) => p.division === 'physical' && p.stockCount <= 12)
              .slice(0, 15)
              .map((p) => ({ id: p.id, title: p.title, stockCount: p.stockCount })),
            productsCount: products.length,
          },
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as AdminAiOverviewResponse;
        setAiOverview(data);
      }
    } catch {
      // Ignore transient overview polling failure; detail view reports explicitly
    }
  }, [authReady, isAdmin, user, adminFetch, orders, refunds, tickets, products]);

  useEffect(() => {
    if (serverAuthState === 'verified') {
      loadAiOverview();
    }
  }, [serverAuthState, loadAiOverview]);

  useEffect(() => {
    let active = true;
    async function loadSubBi() {
      if (activeTab !== 'bi' || serverAuthState !== 'verified' || !user) return;
      const res = await adminFetch('/api/admin/analytics/subscriptions');
      if (res.ok && active) {
        setSubBiStats(await res.json());
      }
    }
    loadSubBi();
    return () => {
      active = false;
    };
  }, [activeTab, serverAuthState, user, adminFetch]);

  async function handleToggleProviderTestMode(providerId: PaymentProviderId, nextEnabled: boolean) {
    const res = await adminFetch('/api/admin/payments/providers', {
      method: 'POST',
      body: JSON.stringify({ providerId, enabled: nextEnabled }),
    });
    const data = (await res.json()) as { ok?: boolean; code?: string; error?: string };
    if (res.status === 403 && data.code === 'STEP_UP_REQUIRED') {
      openStepUpModal(async () => {
        await handleToggleProviderTestMode(providerId, nextEnabled);
      });
      return;
    }
    if (!res.ok) {
      showToast(data.error || 'Could not update provider status.');
      return;
    }
    showToast(`${providerId} ${nextEnabled ? 'enabled in Test Mode' : 'paused'}`);
    loadPaymentOverview();
  }

  async function handleRunReconciliation() {
    const res = await adminFetch('/api/admin/payments/reconcile', {
      method: 'POST',
    });
    if (res.ok) {
      const report = (await res.json()) as ReconciliationSummary;
      setReconciliationReport(report);
      showToast(
        report.anomalies.length === 0
          ? `Reconciliation clean (${report.totalTransactions} transactions verified)`
          : `Reconciliation flagged ${report.anomalies.length} item(s)`,
      );
      loadPaymentOverview();
    }
  }

  async function handleDownloadFinancialCsv() {
    try {
      const params = new URLSearchParams();
      if (txStatusFilter !== 'all') params.set('status', txStatusFilter);
      if (txCurrencyFilter !== 'ALL') params.set('currency', txCurrencyFilter);
      if (txProviderFilter !== 'all') params.set('provider', txProviderFilter);
      if (txSearch.trim()) params.set('search', txSearch.trim());
      if (txFromDate) params.set('fromDate', txFromDate);
      if (txToDate) params.set('toDate', txToDate);

      const res = await adminFetch(`/api/admin/payments/export-csv?${params.toString()}`);
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(err.error || 'Could not export financial report CSV.');
        return;
      }
      const csvText = await res.text();
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ogs-market-financial-report-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast('Financial report CSV downloaded.');
    } catch {
      showToast('Network error while downloading financial report CSV.');
    }
  }

  async function handleTestGatewayConnection(providerId: PaymentProviderId) {
    setTestingProviderId(providerId);
    try {
      const res = await adminFetch(`/api/admin/payments/providers/${providerId}/test`, {
        method: 'POST',
      });
      const data = (await res.json()) as {
        ok?: boolean;
        status?: string;
        message?: string;
        latencyMs?: number;
        checkedAt?: string;
      };
      setGatewayTestResults((prev) => ({
        ...prev,
        [providerId]: {
          ok: Boolean(data.ok),
          status: data.status || 'checked',
          message: data.message || 'Connection test completed.',
          latencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : 0,
          checkedAt: data.checkedAt || new Date().toISOString(),
        },
      }));
      showToast(data.message || `${providerId} connection check finished.`);
      loadPaymentOverview();
    } finally {
      setTestingProviderId(null);
    }
  }

  async function handleRetryOrderSync(orderRef: string) {
    setRetryingSyncRef(orderRef);
    try {
      const res = await adminFetch(
        `/api/admin/payments/orders/${encodeURIComponent(orderRef)}/retry-sync`,
        { method: 'POST' },
      );
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        showToast(data.error || 'Order sync retry failed.');
        return;
      }
      showToast(`Order ${orderRef} resynchronized cleanly.`);
      loadPaymentOverview();
    } finally {
      setRetryingSyncRef(null);
    }
  }

  async function handleExecuteServerRefund() {
    if (!refundTxModal) return;
    const parsedAmt = refundTxAmount.trim() ? Number(refundTxAmount.trim()) : undefined;
    if (parsedAmt !== undefined && (!Number.isFinite(parsedAmt) || parsedAmt <= 0)) {
      showToast('Enter a valid positive refund amount, or leave blank for full remaining balance.');
      return;
    }
    const res = await adminFetch('/api/admin/payments/refund', {
      method: 'POST',
      body: JSON.stringify({
        txRef: refundTxModal.txRef,
        reason: refundTxReason,
        ...(parsedAmt !== undefined ? { amount: parsedAmt } : {}),
      }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      code?: string;
      error?: string;
      refundEntry?: { status?: string; mode?: string };
    };
    if (res.status === 403 && data.code === 'STEP_UP_REQUIRED') {
      openStepUpModal(async () => {
        await handleExecuteServerRefund();
      });
      return;
    }
    if (!res.ok) {
      showToast(data.error || 'Refund failed — status unchanged.');
      return;
    }
    const modeLabel =
      data.refundEntry?.mode === 'provider_sandbox' ? 'provider-confirmed' : 'sandbox-harness';
    showToast(`Refund (${modeLabel}) recorded for ${refundTxModal.txRef}`);
    setRefundTxModal(null);
    setRefundTxAmount('');
    loadPaymentOverview();
  }

  const pendingRefundCount = useMemo(
    () => refunds.filter((r) => r.status === 'pending').length,
    [refunds],
  );

  const activeSectionLabel =
    activeTab === 'overview'
      ? 'Command Centre'
      : ADMIN_SECTIONS.find((s) => s.id === activeTab)?.label || 'Command Centre';

  async function handleCreateProduct(e: React.FormEvent) {
    e.preventDefault();
    const cost = Math.max(0, Number(newProdCost) || 0);
    const price = Math.max(0, Number(newProdPrice) || 0);
    const markupPct = cost > 0 ? `+${Math.round(((price - cost) / cost) * 100)}%` : 'Override';
    await createProduct({
      title: newProdTitle.trim(),
      division: newProdDivision,
      category: newProdCategory.trim() || 'General',
      costUsd: cost,
      priceUsd: price,
      markupLabel: markupPct,
      badge: newProdDivision === 'digital' ? 'Instant Download' : 'New Arrival',
      badgeTone: 'primary',
      availabilityLabel: newProdDivision === 'physical' ? 'In Stock' : 'Instant',
      availabilityTone: 'success',
      description: newProdDesc.trim() || 'Curated OGS Market product.',
      status: 'published',
      stockCount: 25,
      iconName: newProdDivision === 'subscription' ? 'subscriptions' : 'inventory_2',
    });
    setProductModalOpen(false);
    setNewProdTitle('');
    setNewProdDesc('');
  }

  async function handleCreateCoupon(e: React.FormEvent) {
    e.preventDefault();
    await createCoupon({
      code: newCouponCode,
      discountPercent: Math.min(90, Math.max(1, Number(newCouponDiscount) || 10)),
      description: newCouponDesc.trim() || 'Marketplace promotional discount',
      maxUses: 500,
      active: true,
    });
    setCouponModalOpen(false);
    setNewCouponCode('');
    setNewCouponDesc('');
  }

  const lowStockProducts = useMemo(
    () => products.filter((p) => p.division === 'physical' && p.stockCount < 15),
    [products],
  );
  const openTickets = useMemo(
    () => tickets.filter((t) => t.status !== 'resolved'),
    [tickets],
  );

  async function handleQuickAckNotification(id: string) {
    const res = await adminFetch(`/api/admin/ai/notifications/${encodeURIComponent(id)}/ack`, {
      method: 'POST',
    });
    if (res.ok) {
      showToast('Notification acknowledged');
      loadAiOverview();
    }
  }

  async function handleSaveNewSupplier(e: React.FormEvent) {
    e.preventDefault();
    const res = await adminFetch('/api/admin/suppliers', {
      method: 'POST',
      body: JSON.stringify({
        name: supFormName,
        adapterType: supFormAdapter,
        apiBaseUrl: supFormUrl,
        regionOrigin: supFormRegion,
        notes: supFormNotes,
      }),
    });
    const data = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok) {
      showToast(data.error || 'Could not register supplier.');
      return;
    }
    setSupFormName('');
    setSupFormUrl('');
    setSupFormNotes('');
    showToast('Supplier registered cleanly.');
    loadSupplierOverview();
  }

  async function handleSaveSupplierCredentials(e: React.FormEvent) {
    e.preventDefault();
    if (!credModalSup) return;
    const res = await adminFetch(`/api/admin/suppliers/${credModalSup.id}/credentials`, {
      method: 'POST',
      body: JSON.stringify({ apiKey: credApiKey, apiSecret: credApiSecret, webhookSecret: credWebhookSecret }),
    });
    const data = (await res.json()) as { ok?: boolean; code?: string; error?: string };
    if (res.status === 403 && data.code === 'STEP_UP_REQUIRED') {
      openStepUpModal(async () => {
        await handleSaveSupplierCredentials(e);
      });
      return;
    }
    if (!res.ok) {
      showToast(data.error || 'Failed to save server-side credentials.');
      return;
    }
    setCredModalSup(null);
    setCredApiKey('');
    setCredApiSecret('');
    setCredWebhookSecret('');
    showToast('Supplier credentials stored strictly server-side.');
    loadSupplierOverview();
  }

  async function handleSupplierAction(pathSuffix: string, bodyObj?: Record<string, unknown>, successMsg?: string) {
    const res = await adminFetch(`/api/admin/suppliers${pathSuffix}`, {
      method: 'POST',
      body: bodyObj ? JSON.stringify(bodyObj) : '{}',
    });
    const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };
    if (!res.ok) {
      showToast(data.error || data.message || 'Supplier operation failed.');
    } else {
      showToast(successMsg || data.message || 'Supplier action completed.');
    }
    await loadSupplierOverview();
    await refreshSyncedSupplierProducts();
  }

  async function handleRecalculatePricing(e: React.FormEvent) {
    e.preventDefault();
    if (!pricingModalItem) return;
    const val = Number(pricingValue) || 0;
    const res = await adminFetch('/api/admin/suppliers/pricing/recalculate', {
      method: 'POST',
      body: JSON.stringify({
        importId: pricingModalItem.importId,
        markupType: pricingMode,
        markupValue: val,
        priceOverrideUsd: pricingMode === 'override' ? val : undefined,
        supplierShippingUsd: Number(pricingShipUsd) || 0,
        applicableExpensesUsd: Number(pricingExpUsd) || 0,
        minProfitUsd: Number(pricingMinProfit) || 0,
        note: pricingNote.trim() || undefined,
      }),
    });
    const data = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok) {
      showToast(data.error || 'Pricing update blocked.');
      await loadSupplierOverview();
      return;
    }
    setPricingModalItem(null);
    showToast('Product pricing & Estimated Profit recalculated.');
    await loadSupplierOverview();
    await refreshSyncedSupplierProducts();
  }

  async function handleSubmitOrderToSupplier(orderRef: string, supplierId?: string, txRef?: string) {
    const res = await adminFetch('/api/admin/suppliers/orders/submit', {
      method: 'POST',
      body: JSON.stringify({ orderRef, supplierId, txRef }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      error?: string;
      record?: CentralFulfilmentOrderRecord;
    };
    if (!res.ok) {
      showToast(data.error || 'Supplier submission failed.');
    } else {
      showToast(`Accepted by ${data.record?.supplierName} (Ref: ${data.record?.supplierOrderRef})`);
    }
    await loadSupplierOverview();
  }

  async function handleUpdateCentralTracking(
    orderRef: string,
    trackingStage: TrackingStage,
    carrierName?: string,
    trackingNumber?: string,
    estimatedDeliveryWindow?: string,
  ) {
    const res = await adminFetch(`/api/admin/suppliers/orders/${encodeURIComponent(orderRef)}/tracking`, {
      method: 'POST',
      body: JSON.stringify({
        trackingStage,
        carrierName,
        trackingNumber,
        estimatedDeliveryWindow,
      }),
    });
    const data = (await res.json()) as { ok?: boolean; code?: string; error?: string };
    if (res.status === 403 && data.code === 'STEP_UP_REQUIRED') {
      openStepUpModal(async () => {
        await handleUpdateCentralTracking(orderRef, trackingStage, carrierName, trackingNumber, estimatedDeliveryWindow);
      });
      return;
    }
    if (!res.ok) {
      showToast(data.error || 'Could not update central tracking.');
      return;
    }
    showToast(`Central tracking for ${orderRef} updated -> ${TRACKING_STAGE_META[trackingStage].label}`);
    await loadSupplierOverview();
  }

  if (!authReady || (user && isAdmin && adminSessionVerified && serverAuthState === 'verifying')) {
    return (
      <div className="min-h-screen bg-light-surface-container-low flex items-center justify-center p-gutter-lg">
        <div className="max-w-md w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-xl text-center space-y-gutter-sm">
          <span className="material-symbols-outlined text-headline-lg text-light-primary" aria-hidden="true">
            shield_lock
          </span>
          <h1 className="font-headline text-headline-sm text-light-on-surface">
            Verifying Administrator Session
          </h1>
          <p className="font-body text-body-md text-light-on-surface-variant">
            Checking Firebase ID token, HttpOnly admin session, and server-side Super Administrator permissions...
          </p>
        </div>
      </div>
    );
  }

  if (!user || !isAdmin || !adminSessionVerified || serverAuthState !== 'verified') {
    const needsPinGate = Boolean(user && isAdmin && !adminSessionVerified && serverAuthState !== 'denied' && serverAuthState !== 'network_error');
    return (
      <div className="min-h-screen bg-light-surface-container-low flex items-center justify-center p-gutter-lg">
        <div className="max-w-lg w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-xl space-y-gutter-md shadow-sm">
          <div className={`w-12 h-12 rounded-full flex items-center justify-center ${
            needsPinGate
              ? 'bg-light-primary-container text-light-on-primary-container'
              : 'bg-light-error-container text-light-on-error-container'
          }`}>
            <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
              {needsPinGate ? 'pin' : user ? 'gpp_bad' : 'shield_lock'}
            </span>
          </div>
          <div className="space-y-1">
            <span className={`font-label text-label-md uppercase tracking-wider ${
              needsPinGate ? 'text-light-primary' : 'text-light-error'
            }`}>
              {needsPinGate
                ? 'Secondary Verification Required'
                : serverAuthState === 'network_error'
                  ? '503 • Server Verification Unavailable'
                  : user
                    ? '403 • Access Denied'
                    : 'Restricted Administrator Area'}
            </span>
            <h1 className="font-headline text-headline-md text-light-on-surface">
              {needsPinGate
                ? 'Unlock Admin Console with PIN'
                : serverAuthState === 'network_error'
                  ? 'Unable to Verify Administrator Session'
                  : user
                    ? 'Super Administrator Privileges Required'
                    : 'Administrator Sign-In Required'}
            </h1>
            <p className="font-body text-body-md text-light-on-surface-variant">
              {needsPinGate
                ? 'Your Google identity is verified, but a separate server-verified 4-digit PIN session (and MFA on unrecognised devices) is required before accessing the Admin Dashboard.'
                : serverAuthState === 'network_error'
                  ? 'The backend server could not verify your Super Administrator session right now.'
                  : user
                    ? `The signed-in account (${user.email || 'Customer'}) is not authorised to access the OGS Market Super Admin Dashboard.`
                    : 'This console is restricted to verified OGS Market Super Administrators. Please sign in through the protected Admin Login page.'}
            </p>
          </div>
          <div className="flex flex-wrap gap-gutter-sm pt-gutter-xs">
            {needsPinGate ? (
              <button
                type="button"
                onClick={() => navigate('admin-login')}
                className="px-gutter-lg py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container cursor-pointer"
              >
                Continue to Admin PIN Unlock
              </button>
            ) : !user ? (
              <button
                type="button"
                onClick={() => navigate('admin-login')}
                className="px-gutter-lg py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container cursor-pointer"
              >
                Open Super Admin Login
              </button>
            ) : (
              <button
                type="button"
                onClick={() => navigate('account')}
                className="px-gutter-lg py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container cursor-pointer"
              >
                Go to Customer Account
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate('home')}
              className="px-gutter-lg py-2.5 rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-label text-label-lg hover:bg-light-surface-container-low cursor-pointer"
            >
              Return to Storefront
            </button>
            {user && (
              <button
                type="button"
                onClick={() => signOutUser()}
                className="px-gutter-md py-2.5 rounded border border-light-outline-variant text-light-on-surface-variant font-label text-label-md hover:text-light-primary cursor-pointer"
              >
                Switch Account
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex bg-light-surface-container-low">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/40 lg:hidden"
          aria-hidden="true"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Collapsible Super Admin Sidebar (Desktop sticky, Mobile slide-over drawer) */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 lg:static min-h-screen shrink-0 bg-light-surface border-r border-light-outline-variant flex flex-col transition-all duration-200 ${
          mobileMenuOpen ? 'translate-x-0 w-64' : '-translate-x-full lg:translate-x-0'
        } ${collapsed ? 'lg:w-16' : 'lg:w-64'}`}
      >
        <div className="h-16 px-gutter-md border-b border-light-outline-variant flex items-center justify-between gap-gutter-sm">
          <button
            type="button"
            onClick={() => {
              navigate('home');
              setMobileMenuOpen(false);
            }}
            className="flex items-center gap-gutter-sm min-w-0 cursor-pointer text-left"
          >
            <ResilientImage
              src={BRAND_LOGO_URL}
              alt="OGS Market monogram logo"
              className="w-9 h-9 rounded object-cover border border-light-outline-variant shrink-0"
              fallbackIcon="storefront"
            />
            {(!collapsed || mobileMenuOpen) && (
              <div className="flex flex-col min-w-0">
                <span className="font-headline text-title-md text-light-on-surface truncate">
                  OGS Market
                </span>
                <span className="font-label text-label-sm text-light-primary truncate">
                  Super Admin
                </span>
              </div>
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              if (mobileMenuOpen) {
                setMobileMenuOpen(false);
              } else {
                setCollapsed((c) => !c);
              }
            }}
            aria-label={mobileMenuOpen ? 'Close navigation drawer' : 'Collapse sidebar'}
            className="p-1.5 rounded hover:bg-light-surface-container-low text-light-on-surface-variant cursor-pointer"
          >
            <span className="material-symbols-outlined text-title-lg" aria-hidden="true">
              {mobileMenuOpen ? 'close' : 'menu_open'}
            </span>
          </button>
        </div>

        <nav aria-label="Administrator sections" className="flex-1 p-gutter-sm space-y-1 overflow-y-auto">
          {ADMIN_SECTIONS.map((sec) => {
            const selected = activeTab === sec.id;
            return (
              <button
                key={sec.id}
                type="button"
                aria-selected={selected}
                onClick={() => {
                  setActiveTab(sec.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-gutter-sm px-3 py-2 rounded font-label text-label-md cursor-pointer transition-colors ${
                  selected
                    ? 'bg-light-surface-container text-light-primary'
                    : 'text-light-on-surface-variant hover:bg-light-surface-container-low'
                }`}
              >
                <span className="flex items-center gap-gutter-sm min-w-0">
                  <span
                    className={`material-symbols-outlined text-title-md shrink-0 ${
                      sec.primary ? 'text-light-primary' : ''
                    }`}
                    aria-hidden="true"
                  >
                    {sec.icon}
                  </span>
                  {!collapsed && <span className="truncate">{sec.label}</span>}
                </span>
                {!collapsed && sec.id === 'refunds' && (
                  <span className="px-1.5 py-0.5 rounded-full bg-warning-container text-on-warning-container font-label text-label-sm tabular-nums">
                    {pendingRefundCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Main Workspace Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Admin Bar */}
        <header className="sticky top-0 z-30 h-16 bg-light-surface border-b border-light-outline-variant px-gutter-md lg:px-gutter-lg flex items-center justify-between gap-gutter-md">
          <div className="flex items-center gap-gutter-sm min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open admin menu"
              className="lg:hidden p-1.5 rounded border border-light-outline-variant text-light-on-surface hover:border-light-primary cursor-pointer"
            >
              <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                menu
              </span>
            </button>
            <h1 className="font-headline text-title-lg text-light-on-surface truncate">
              {activeSectionLabel}
            </h1>
            <button
              type="button"
              onClick={() => navigate('home')}
              className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded border border-light-outline-variant bg-light-surface-container-low text-light-on-surface hover:border-light-primary font-label text-label-sm cursor-pointer whitespace-nowrap"
            >
              <span className="material-symbols-outlined text-body-md" aria-hidden="true">
                storefront
              </span>
              <span>View Storefront</span>
            </button>
          </div>

          <div className="flex items-center gap-gutter-sm shrink-0">
            <select
              value={marketFilter}
              onChange={(e) => setMarketFilter(e.target.value)}
              aria-label="Filter by market"
              className="h-9 rounded border border-light-outline-variant bg-light-surface-container-low px-3 font-label text-label-md text-light-on-surface focus:border-light-primary focus:outline-none cursor-pointer"
            >
              <option value="ALL">All 3 Markets</option>
              <option value="NGN">Nigeria (NGN)</option>
              <option value="GBP">United Kingdom (GBP)</option>
              <option value="USD">United States (USD)</option>
            </select>

            <button
              type="button"
              onClick={() => {
                setNotifOpen((o) => !o);
                if (!notifOpen) loadAiOverview();
              }}
              aria-label="Open notifications"
              className="relative w-9 h-9 rounded-full border border-light-outline-variant bg-light-surface flex items-center justify-center text-light-on-surface-variant hover:text-light-primary cursor-pointer"
            >
              <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                notifications
              </span>
              {((aiOverview?.unreadCount ?? 0) > 0 || pendingRefundCount > 0) && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-light-primary text-light-on-primary font-label text-[10px] leading-[18px] text-center">
                  {aiOverview?.unreadCount || pendingRefundCount}
                </span>
              )}
            </button>

            <div className="flex items-center gap-gutter-xs pl-2 border-l border-light-outline-variant">
              <div className="w-8 h-8 rounded-full bg-light-primary text-light-on-primary flex items-center justify-center font-label text-label-md">
                SA
              </div>
              <div className="hidden md:flex flex-col">
                <span className="font-label text-label-md text-light-on-surface">
                  {isAdmin ? 'Owner • Super Admin' : 'Admin Preview'}
                </span>
                {!user ? (
                  <button
                    type="button"
                    onClick={() => signInWithGoogle()}
                    className="text-left font-body text-body-sm text-light-primary hover:underline cursor-pointer"
                  >
                    Sign in to sync
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveTab('security')}
                    className="text-left font-body text-body-sm text-light-on-surface-variant hover:text-light-primary cursor-pointer"
                  >
                    Session Verified • Security
                  </button>
                )}
              </div>
            </div>
          </div>
        </header>

        {/* Notification Popover */}
        {notifOpen && (
          <div className="fixed right-6 top-20 z-50 w-96 max-w-[calc(100vw-2rem)] rounded-lg border border-light-outline-variant bg-light-surface shadow-xl p-gutter-md space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-title text-title-md text-light-on-surface">
                  Operational Notification Centre
                </h2>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  {aiOverview?.unreadCount ?? 0} unread alerts • {aiOverview?.criticalCount ?? 0} critical
                </p>
              </div>
              <button
                type="button"
                onClick={() => setNotifOpen(false)}
                className="text-light-on-surface-variant hover:text-light-on-surface cursor-pointer"
              >
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                  close
                </span>
              </button>
            </div>

            <div className="max-h-72 overflow-y-auto space-y-2 font-body text-body-sm">
              {pendingRefundCount > 0 && (
                <div className="p-2.5 rounded bg-warning-container text-on-warning-container">
                  {pendingRefundCount} customer refund request(s) await Super Admin approval.
                </div>
              )}
              {(aiOverview?.notifications || []).slice(0, 5).map((n) => (
                <div
                  key={n.id}
                  className={`p-2.5 rounded border space-y-1 ${
                    n.acknowledged
                      ? 'border-light-outline-variant bg-light-surface opacity-70'
                      : n.severity === 'critical'
                        ? 'border-light-error bg-light-error-container text-light-on-error-container'
                        : 'border-light-outline-variant bg-light-surface-container-low text-light-on-surface'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-label text-label-sm uppercase">
                      {n.severity} • {n.category}
                    </span>
                    <span className="font-mono text-[11px] opacity-80">
                      {new Date(n.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                  <p className="font-title text-title-sm">{n.title}</p>
                  <p className="text-xs opacity-90">{n.message}</p>
                  {(n.orderRef || n.txRef || n.ticketRef) && (
                    <p className="font-mono text-[11px]">
                      {[n.orderRef && `Order: ${n.orderRef}`, n.txRef && `Tx: ${n.txRef}`, n.ticketRef && `Ticket: ${n.ticketRef}`]
                        .filter(Boolean)
                        .join(' • ')}
                    </p>
                  )}
                  {!n.acknowledged && (
                    <button
                      type="button"
                      onClick={() => handleQuickAckNotification(n.id)}
                      className="mt-1 px-2 py-0.5 rounded border border-current font-label text-[11px] cursor-pointer"
                    >
                      Acknowledge
                    </button>
                  )}
                </div>
              ))}
              {(!aiOverview || aiOverview.notifications.length === 0) && pendingRefundCount === 0 && (
                <div className="p-2.5 rounded bg-light-surface-container text-light-on-secondary-container">
                  All operational systems nominal. No unresolved alerts recorded.
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                setActiveTab('ai-assistant');
                setAiSubTab('notifications');
                setNotifOpen(false);
              }}
              className="w-full py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container cursor-pointer"
            >
              Open Full Notification Centre
            </button>
          </div>
        )}

        {/* Tab Panels Container */}
        <main className="flex-1 p-gutter-md lg:p-gutter-lg space-y-gutter-lg">
          {/* 1. UNIFIED SUPER ADMIN COMMAND CENTRE (PHASE 24 — REAL DATA ONLY) */}
          {activeTab === 'overview' && (
            <AdminCommandCentre
              adminFetch={adminFetch}
              openStepUpModal={openStepUpModal}
              onNavigateTab={(tab) => setActiveTab(tab as AdminTabId)}
              showToast={showToast}
              suppliers={(supplierOverview?.suppliers || []).map((s) => ({
                id: s.id,
                name: s.name,
                active: s.active,
              }))}
              categories={categories.map((c) => c.name)}
              products={products}
              clientPendingRefundCount={pendingRefundCount}
            />
          )}

          {/* 2. PRODUCT & CATEGORY MANAGEMENT */}
          {activeTab === 'products' && (
            <section className="space-y-gutter-lg">
              <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
                <div className="flex flex-wrap items-center justify-between gap-gutter-md">
                  <div>
                    <h2 className="font-headline text-headline-sm text-light-on-surface">
                      Product Management &amp; Markups
                    </h2>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      Create products manually, edit prices or status, review inventory sources, or queue supplier SKUs.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-gutter-sm">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('suppliers');
                      }}
                      className="px-gutter-md py-2 rounded border border-light-outline-variant bg-light-surface font-label text-label-md hover:border-light-primary cursor-pointer"
                    >
                      Open Supplier Import Queue ({supplierOverview?.health.pendingReviewCount ?? 0})
                    </button>
                    <button
                      type="button"
                      onClick={() => setProductModalOpen(true)}
                      className="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container cursor-pointer"
                    >
                      + Create Product
                    </button>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left font-body text-body-sm">
                    <thead className="border-b border-light-outline-variant text-light-on-surface-variant font-label text-label-md">
                      <tr>
                        <th className="py-2.5 pr-4">Product</th>
                        <th className="py-2.5 pr-4">Division &amp; Category</th>
                        <th className="py-2.5 pr-4">Source</th>
                        <th className="py-2.5 pr-4">Supplier Cost</th>
                        <th className="py-2.5 pr-4">Retail Price</th>
                        <th className="py-2.5 pr-4">Status</th>
                        <th className="py-2.5">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-light-outline-variant">
                      {products.map((prod) => (
                        <tr key={prod.id}>
                          <td className="py-3 pr-4 font-semibold text-light-on-surface">{prod.title}</td>
                          <td className="py-3 pr-4">
                            {prod.division} • {prod.category}
                          </td>
                          <td className="py-3 pr-4">
                            <span className="px-2 py-0.5 rounded bg-light-surface-container-low border border-light-outline-variant font-mono text-mono-sm">
                              {prod.inventorySource || 'sample'}
                            </span>
                          </td>
                          <td className="py-3 pr-4 tabular-nums">
                            ${prod.costUsd.toFixed(2)} {prod.costUsd === 0 ? '(Owned)' : ''}
                          </td>
                          <td className="py-3 pr-4 font-semibold tabular-nums">
                            ${prod.priceUsd.toFixed(2)}
                          </td>
                          <td className="py-3 pr-4">
                            <span
                              className={`px-2 py-0.5 rounded-full font-label text-label-sm ${
                                prod.status === 'hidden'
                                  ? 'bg-light-surface-variant text-light-on-surface-variant'
                                  : 'bg-success-container text-on-success-container'
                              }`}
                            >
                              {prod.status}
                            </span>
                          </td>
                          <td className="py-3">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingProduct(prod);
                                setEditProdTitle(prod.title);
                                setEditProdCategory(prod.category);
                                setEditProdPrice(String(prod.priceUsd));
                                setEditProdStock(String(prod.stockCount));
                                setEditProdStatus(prod.status);
                              }}
                              className="px-2.5 py-1 rounded border border-light-outline-variant hover:border-light-primary font-label text-label-sm text-light-primary cursor-pointer"
                            >
                              Edit
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Category Management */}
              <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-headline text-title-lg text-light-on-surface">
                      Category &amp; Subcategory Management
                    </h3>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      Toggle active categories or create new catalog classifications across divisions.
                    </p>
                  </div>
                </div>

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!catName.trim()) return;
                    await createCategory({
                      name: catName.trim(),
                      division: catDivision,
                      icon: 'category',
                      subcategories: catSubcategories
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    });
                    setCatName('');
                    setCatSubcategories('');
                  }}
                  className="grid grid-cols-1 md:grid-cols-4 gap-2 p-3 rounded bg-light-surface-container-low border border-light-outline-variant"
                >
                  <input
                    required
                    placeholder="Category name"
                    value={catName}
                    onChange={(e) => setCatName(e.target.value)}
                    className="rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                  />
                  <select
                    value={catDivision}
                    onChange={(e) => setCatDivision(e.target.value as DivisionType)}
                    className="rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                  >
                    <option value="physical">Physical</option>
                    <option value="digital">Digital</option>
                    <option value="subscription">Subscription</option>
                  </select>
                  <input
                    placeholder="Subcategories (comma-separated)"
                    value={catSubcategories}
                    onChange={(e) => setCatSubcategories(e.target.value)}
                    className="rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                  />
                  <button
                    type="submit"
                    className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
                  >
                    Add Category
                  </button>
                </form>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-gutter-md">
                  {categories.map((c) => (
                    <div
                      key={c.id}
                      className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low flex items-start justify-between gap-2"
                    >
                      <div>
                        <p className="font-title text-title-md text-light-on-surface">
                          {c.name}{' '}
                          <span className="font-label text-label-sm text-light-primary uppercase">
                            ({c.division})
                          </span>
                        </p>
                        <p className="font-body text-body-sm text-light-on-surface-variant">
                          {c.subcategories.length > 0 ? c.subcategories.join(' • ') : 'No subcategories'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleCategoryActive(c.id)}
                        className={`px-2 py-0.5 rounded-full font-label text-label-sm cursor-pointer ${
                          c.active
                            ? 'bg-success-container text-on-success-container'
                            : 'bg-light-surface-variant text-light-on-surface-variant'
                        }`}
                      >
                        {c.active ? 'Active' : 'Paused'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          )}

          {/* 3. INVENTORY & SYNC */}
          {activeTab === 'inventory' && (
            <section className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
              <div className="flex flex-wrap items-center justify-between gap-gutter-md">
                <div>
                  <h2 className="font-headline text-headline-sm text-light-on-surface">
                    Inventory &amp; Stock Adjustments
                  </h2>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Live local/Firestore stock levels, low-stock alerts, and staging status (live supplier webhooks not yet connected).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setLastSyncText('Catalog audit refreshed • External supplier webhooks pending integration');
                    showToast('Inventory audit refreshed');
                  }}
                  className="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
                >
                  Refresh Stock Audit
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md">
                <div className="p-gutter-md rounded border border-light-outline-variant bg-light-surface-container-low">
                  <p className="font-label text-label-md text-light-on-surface-variant">Low-Stock Alerts</p>
                  <p className="font-headline text-headline-sm text-warning mt-1 tabular-nums">
                    {products.filter((p) => p.division === 'physical' && p.stockCount < 15).length} SKUs &lt; 15 units
                  </p>
                </div>
                <div className="p-gutter-md rounded border border-light-outline-variant bg-light-surface-container-low">
                  <p className="font-label text-label-md text-light-on-surface-variant">
                    Hidden Catalog Items
                  </p>
                  <p className="font-headline text-headline-sm text-light-on-surface mt-1 tabular-nums">
                    {products.filter((p) => p.status === 'hidden').length} SKUs
                  </p>
                </div>
                <div className="p-gutter-md rounded border border-light-outline-variant bg-light-surface-container-low">
                  <p className="font-label text-label-md text-light-on-surface-variant">
                    Supplier Integration
                  </p>
                  <p className="font-headline text-headline-sm text-light-primary mt-1">
                    Staging Only
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left font-body text-body-sm">
                  <thead className="border-b border-light-outline-variant text-light-on-surface-variant font-label text-label-md">
                    <tr>
                      <th className="py-2 pr-4">Physical Product</th>
                      <th className="py-2 pr-4">Current Stock</th>
                      <th className="py-2">Manual Adjustment</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-light-outline-variant">
                    {products
                      .filter((p) => p.division === 'physical')
                      .map((p) => (
                        <tr key={p.id}>
                          <td className="py-2.5 pr-4 font-semibold text-light-on-surface">{p.title}</td>
                          <td className="py-2.5 pr-4 tabular-nums">
                            <span
                              className={
                                p.stockCount < 15 ? 'text-warning font-semibold' : 'text-light-on-surface'
                              }
                            >
                              {p.stockCount} units
                            </span>
                          </td>
                          <td className="py-2.5 flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => adjustProductStock(p.id, -1)}
                              className="px-2.5 py-1 rounded border border-light-outline-variant hover:border-light-primary font-label text-label-sm cursor-pointer"
                            >
                              -1
                            </button>
                            <button
                              type="button"
                              onClick={() => adjustProductStock(p.id, 1)}
                              className="px-2.5 py-1 rounded border border-light-outline-variant hover:border-light-primary font-label text-label-sm cursor-pointer"
                            >
                              +1
                            </button>
                            <button
                              type="button"
                              onClick={() => adjustProductStock(p.id, 10)}
                              className="px-2.5 py-1 rounded bg-light-surface-container text-light-primary font-label text-label-sm cursor-pointer"
                            >
                              +10 Restock
                            </button>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* 4. ORDERS & FULFILMENT */}
          {activeTab === 'orders' && (
            <section className="space-y-gutter-lg">
              <AdminShippingManagementPanel
                getIdToken={getIdToken}
                showToast={showToast}
                onRequireStepUp={() => {
                  void openStepUpModal(async () => {
                    await loadSupplierOverview();
                  });
                }}
              />
              <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-headline text-headline-sm text-light-on-surface">
                      Orders &amp; 15-State Central Fulfilment Tracking
                    </h2>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      Submit verified paid physical orders to suppliers (unpaid orders blocked; duplicates prevented) and manage central courier stages.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => loadSupplierOverview()}
                    className="px-3 py-1.5 rounded border border-light-primary text-light-primary font-label text-label-sm cursor-pointer"
                  >
                    Refresh Fulfilment Queue
                  </button>
                </div>

                {/* Backend Server Verified Physical Fulfilment Queue */}
                {supplierOverview && supplierOverview.fulfilmentOrders.length > 0 && (
                  <div className="rounded-md border border-light-primary/30 bg-light-surface-container-low p-gutter-md space-y-3">
                    <h3 className="font-title text-title-md text-light-on-surface">
                      Verified Physical Orders Awaiting / In Supplier Fulfilment ({supplierOverview.fulfilmentOrders.length})
                    </h3>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left font-body text-body-sm">
                        <thead className="border-b border-light-outline-variant text-light-on-surface-variant font-label text-label-sm">
                          <tr>
                            <th className="py-2 pr-3">Order / Payment Ref</th>
                            <th className="py-2 pr-3">Market &amp; Items</th>
                            <th className="py-2 pr-3">Supplier Ref &amp; Carrier</th>
                            <th className="py-2 pr-3">Central Stage</th>
                            <th className="py-2">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-light-outline-variant">
                          {supplierOverview.fulfilmentOrders.map((fo) => (
                            <tr key={fo.orderRef}>
                              <td className="py-2.5 pr-3">
                                <p className="font-mono text-mono-sm font-semibold">{fo.orderRef}</p>
                                <p className="font-mono text-mono-sm text-light-on-surface-variant">
                                  {fo.txRef} • {fo.paymentVerified ? 'Paid Verified' : 'Unverified'}
                                </p>
                              </td>
                              <td className="py-2.5 pr-3">
                                <p className="font-semibold">{fo.marketCode} • {fo.shippingMethod}</p>
                                <p className="text-light-on-surface-variant">
                                  {fo.items.map((i) => `${i.title} ×${i.qty}`).join(', ')}
                                </p>
                              </td>
                              <td className="py-2.5 pr-3 font-mono text-mono-sm">
                                {fo.supplierOrderRef ? (
                                  <div>
                                    <p className="text-success font-semibold">{fo.supplierOrderRef}</p>
                                    <p>{fo.carrierName} • {fo.trackingNumber}</p>
                                  </div>
                                ) : (
                                  <span className="text-light-on-surface-variant">
                                    {fo.lastSubmissionError ? `Error: ${fo.lastSubmissionError}` : 'Not submitted yet'}
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 pr-3">
                                <select
                                  value={fo.trackingStage}
                                  onChange={(e) =>
                                    handleUpdateCentralTracking(
                                      fo.orderRef,
                                      e.target.value as TrackingStage,
                                      fo.carrierName,
                                      fo.trackingNumber,
                                      fo.estimatedDeliveryWindow,
                                    )
                                  }
                                  className="rounded border border-light-outline-variant bg-light-surface px-2 py-1 font-label text-label-sm"
                                >
                                  {Object.entries(TRACKING_STAGE_META).map(([stageKey, meta]) => (
                                    <option key={stageKey} value={stageKey}>
                                      {meta.label}
                                    </option>
                                  ))}
                                </select>
                              </td>
                              <td className="py-2.5 flex flex-wrap gap-1.5">
                                {!fo.supplierOrderRef && fo.trackingStage !== 'failed_fulfilment' && (
                                  <button
                                    type="button"
                                    onClick={() => handleSubmitOrderToSupplier(fo.orderRef, fo.supplierId, fo.txRef)}
                                    className="px-2.5 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
                                  >
                                    Submit to Supplier
                                  </button>
                                )}
                                {fo.trackingStage === 'failed_fulfilment' && fo.submissionAttempts < fo.maxRetries && (
                                  <button
                                    type="button"
                                    onClick={() => handleSubmitOrderToSupplier(fo.orderRef, fo.supplierId, fo.txRef)}
                                    className="px-2.5 py-1 rounded bg-warning-container text-on-warning-container font-label text-label-sm cursor-pointer"
                                  >
                                    Retry ({fo.submissionAttempts}/{fo.maxRetries})
                                  </button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-left font-body text-body-sm">
                    <thead className="border-b border-light-outline-variant text-light-on-surface-variant font-label text-label-md">
                      <tr>
                        <th className="py-2.5 pr-4">Order ID</th>
                        <th className="py-2.5 pr-4">Customer</th>
                        <th className="py-2.5 pr-4">Total</th>
                        <th className="py-2.5 pr-4">Tracking</th>
                        <th className="py-2.5 pr-4">Central Stage</th>
                        <th className="py-2.5">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-light-outline-variant">
                      {orders.map((ord) => (
                        <tr key={ord.id}>
                          <td className="py-3 pr-4 font-mono text-mono-sm">{ord.orderRef}</td>
                          <td className="py-3 pr-4">
                            {ord.customerName} ({ord.countryCode})
                          </td>
                          <td className="py-3 pr-4 tabular-nums">${ord.totalUsd.toFixed(2)}</td>
                          <td className="py-3 pr-4 font-mono text-mono-sm">{ord.trackingNumber}</td>
                          <td className="py-3 pr-4">
                            <select
                              value={ord.trackingStage || (ord.status === 'delivered' ? 'delivered' : ord.status === 'in_transit' ? 'in_transit' : ord.status === 'dispatched' ? 'shipped' : ord.status === 'cancelled' ? 'cancelled' : 'payment_confirmed')}
                              onChange={async (e) => {
                                const stage = e.target.value as TrackingStage;
                                const mappedStatus: OrderRecord['status'] =
                                  stage === 'delivered'
                                    ? 'delivered'
                                    : stage === 'cancelled'
                                      ? 'cancelled'
                                      : stage === 'in_transit' || stage === 'out_for_delivery'
                                        ? 'in_transit'
                                        : stage === 'shipped'
                                          ? 'dispatched'
                                          : 'confirmed';
                                await updateOrderStatus(ord.id, mappedStatus, ord.trackingNumber, {
                                  trackingStage: stage,
                                });
                                if (ord.transactionRef || ord.paymentStatus === 'paid') {
                                  await handleUpdateCentralTracking(ord.orderRef, stage, ord.carrierName, ord.trackingNumber);
                                }
                              }}
                              aria-label={`Update status for ${ord.orderRef}`}
                              className="rounded border border-light-outline-variant bg-light-surface-container-low px-2 py-1 font-label text-label-sm"
                            >
                              {Object.entries(TRACKING_STAGE_META).map(([k, meta]) => (
                                <option key={k} value={k}>
                                  {meta.label}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-3 flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingOrder(ord);
                                setEditTracking(ord.trackingNumber);
                                setEditOrderStatus(ord.status);
                                setEditTrackingStage(ord.trackingStage || 'processing');
                                setEditCarrierName(ord.carrierName || 'DHL Express');
                                setEditEtaWindow(ord.estimatedDeliveryWindow || '3–5 business days');
                              }}
                              className="px-2.5 py-1 rounded border border-light-outline-variant hover:border-light-primary font-label text-label-sm text-light-primary cursor-pointer"
                            >
                              Edit Tracking
                            </button>
                            {ord.divisions.some((d) => d.toLowerCase() === 'physical') && (
                              <button
                                type="button"
                                onClick={() => handleSubmitOrderToSupplier(ord.orderRef, undefined, ord.transactionRef)}
                                className="px-2.5 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
                              >
                                Dispatch Physical
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          )}

          {/* 5. DIGITAL PRODUCTS */}
          {activeTab === 'digital' && (
            <AdminDigitalSection
              user={user}
              getIdToken={getIdToken}
              refreshSyncedDigitalProducts={refreshSyncedDigitalProducts}
              showToast={showToast}
            />
          )}

          {/* 6. SUBSCRIPTIONS */}
          {activeTab === 'subscriptions' && (
            <AdminSubscriptionsSection
              user={user}
              getIdToken={getIdToken}
              refreshSyncedSubscriptionProducts={refreshSyncedSubscriptionProducts}
              onRequireStepUp={openStepUpModal}
              showToast={showToast}
            />
          )}

          {/* 7. PAYMENTS */}
          {activeTab === 'payments' && (
            <section className="space-y-gutter-lg">
              {/* Header & Environment Banner */}
              <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
                <div className="flex flex-wrap items-center justify-between gap-gutter-md">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 mb-1">
                      <h2 className="font-headline text-headline-sm text-light-on-surface">
                        International Payment Gateways &amp; Reconciliation
                      </h2>
                      <span className="px-2.5 py-0.5 rounded-full bg-warning-container text-on-warning-container font-label text-label-sm">
                        TEST MODE ACTIVE &bull; LIVE PAYMENTS BLOCKED
                      </span>
                    </div>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      Nigeria-compliant provider adapter registry, webhook health monitor, and Super-Admin financial reconciliation. All API secrets stay strictly server-side.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => loadPaymentOverview()}
                      disabled={paymentLoading}
                      className="px-3 py-2 rounded border border-light-outline-variant hover:border-light-primary font-label text-label-md text-light-on-surface cursor-pointer"
                    >
                      {paymentLoading ? 'Refreshing...' : 'Refresh Ledger'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadFinancialCsv()}
                      className="px-3 py-2 rounded border border-light-outline-variant hover:border-light-primary font-label text-label-md text-light-on-surface cursor-pointer"
                    >
                      Download CSV Report
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRunReconciliation()}
                      className="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-md cursor-pointer"
                    >
                      Run Financial Reconciliation
                    </button>
                  </div>
                </div>

                {/* KPI Strip */}
                {paymentOverview && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-gutter-md">
                    <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
                      <p className="font-label text-label-sm text-light-on-surface-variant">Succeeded (Paid)</p>
                      <p className="font-headline text-headline-sm text-success tabular-nums">
                        {paymentOverview.stats.succeeded}
                      </p>
                    </div>
                    <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
                      <p className="font-label text-label-sm text-light-on-surface-variant">Processing</p>
                      <p className="font-headline text-headline-sm text-light-primary tabular-nums">
                        {paymentOverview.stats.processing ?? 0}
                      </p>
                    </div>
                    <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
                      <p className="font-label text-label-sm text-light-on-surface-variant">Pending</p>
                      <p className="font-headline text-headline-sm text-warning tabular-nums">
                        {paymentOverview.stats.pending}
                      </p>
                    </div>
                    <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
                      <p className="font-label text-label-sm text-light-on-surface-variant">Failed / Cancelled</p>
                      <p className="font-headline text-headline-sm text-light-error tabular-nums">
                        {paymentOverview.stats.failed}
                      </p>
                    </div>
                    <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
                      <p className="font-label text-label-sm text-light-on-surface-variant">Refunds (Full/Part.)</p>
                      <p className="font-headline text-headline-sm text-light-on-surface tabular-nums">
                        {paymentOverview.stats.refunded + (paymentOverview.stats.partiallyRefunded ?? 0)}
                      </p>
                      <p className="font-mono text-mono-sm text-light-on-surface-variant">
                        See currency breakdown below
                      </p>
                      {(paymentOverview.stats.openDisputesCount ?? 0) > 0 && (
                        <p className="font-label text-label-sm text-light-error">
                          {paymentOverview.stats.openDisputesCount} open dispute(s)
                        </p>
                      )}
                    </div>
                    <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
                      <p className="font-label text-label-sm text-light-on-surface-variant">Total Transactions</p>
                      <p className="font-headline text-headline-sm text-light-primary tabular-nums">
                        {paymentOverview.stats.total}
                      </p>
                      {(paymentOverview.stats.syncFailedCount ?? 0) > 0 && (
                        <p className="font-label text-label-sm text-light-error">
                          {paymentOverview.stats.syncFailedCount} order sync alert(s)
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {paymentOverview?.byCurrency && paymentOverview.byCurrency.length > 0 && (
                  <div className="pt-gutter-sm space-y-2">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h4 className="font-headline text-title-md text-light-on-surface">
                        Currency-Segregated Financial Reporting (Native Amounts Only)
                      </h4>
                      <span className="font-body text-body-sm text-light-on-surface-variant">
                        NGN, USD, and GBP totals are kept strictly separate — never combined into one figure.
                      </span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md">
                      {paymentOverview.byCurrency.map((row) => {
                        const fmt = (val: number) =>
                          row.currency === 'NGN'
                            ? `₦${Math.round(val).toLocaleString('en-NG')}`
                            : row.currency === 'GBP'
                              ? `£${val.toFixed(2)}`
                              : row.currency === 'USD'
                                ? `$${val.toFixed(2)}`
                                : `${row.currency} ${val.toFixed(2)}`;
                        return (
                          <div
                            key={row.currency}
                            className="rounded-md border border-light-outline-variant bg-light-surface-container-low p-3 space-y-1.5"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-headline text-title-md text-light-on-surface">
                                {row.currency}
                              </span>
                              <span className="font-mono text-mono-sm text-light-on-surface-variant">
                                {row.isActiveCheckoutCurrency ? 'Active Checkout' : 'Historical Read-Only'}
                              </span>
                            </div>
                            <dl className="space-y-1 font-body text-body-sm">
                              <div className="flex justify-between">
                                <dt className="text-light-on-surface-variant">Net Settled</dt>
                                <dd className="font-mono font-semibold text-success tabular-nums">
                                  {fmt(row.netSettledVolume)}
                                </dd>
                              </div>
                              <div className="flex justify-between">
                                <dt className="text-light-on-surface-variant">Gross Paid ({row.succeededCount} ok)</dt>
                                <dd className="font-mono text-light-on-surface tabular-nums">{fmt(row.settledVolume)}</dd>
                              </div>
                              <div className="flex justify-between">
                                <dt className="text-light-on-surface-variant">Pending / Proc. ({row.pendingCount + row.processingCount})</dt>
                                <dd className="font-mono text-warning tabular-nums">{fmt(row.pendingVolume)}</dd>
                              </div>
                              <div className="flex justify-between">
                                <dt className="text-light-on-surface-variant">Refunded ({row.refundedCount + row.partiallyRefundedCount})</dt>
                                <dd className="font-mono text-light-error tabular-nums">{fmt(row.refundedVolume)}</dd>
                              </div>
                              <div className="flex justify-between text-label-sm pt-1 border-t border-light-outline-variant/60">
                                <span className="text-light-on-surface-variant">Total / Failed</span>
                                <span className="font-mono text-light-on-surface-variant">
                                  {row.totalTransactions} / {row.failedCount}
                                </span>
                              </div>
                            </dl>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {reconciliationReport && (
                  <div
                    className={`p-3 rounded-md border font-body text-body-sm ${
                      reconciliationReport.anomalies.length === 0
                        ? 'bg-success-container/60 border-success text-on-success-container'
                        : 'bg-light-error-container border-light-error text-light-on-error-container'
                    }`}
                  >
                    <strong>Reconciliation Report ({reconciliationReport.checkedAt}):</strong>{' '}
                    {reconciliationReport.totalTransactions} checked • {reconciliationReport.succeededCount} verified paid •{' '}
                    {reconciliationReport.partiallyRefundedCount ?? 0} partially refunded •{' '}
                    {reconciliationReport.processingCount ?? 0} processing •{' '}
                    {reconciliationReport.pendingCount} pending • {reconciliationReport.currencyMismatchCount} currency mismatches •{' '}
                    {reconciliationReport.syncFailedCount ?? 0} sync failures •{' '}
                    {reconciliationReport.duplicateWebhooksBlocked} duplicate webhooks blocked •{' '}
                    {reconciliationReport.invalidSignaturesRejected} invalid signatures rejected.
                    {reconciliationReport.anomalies.length > 0 && (
                      <ul className="mt-1 list-disc pl-5">
                        {reconciliationReport.anomalies.map((a) => (
                          <li key={a.txRef}>
                            <span className="font-mono">{a.txRef}</span>: {a.issue}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              {/* Transactions by Country & by Gateway Breakdowns */}
              {paymentOverview && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-lg">
                  <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-sm">
                    <h3 className="font-headline text-title-lg text-light-on-surface">
                      Transactions by Country / Market (Sandbox)
                    </h3>
                    <div className="divide-y divide-light-outline-variant font-body text-body-sm">
                      {(paymentOverview.byCountry || []).map((c) => (
                        <div key={c.countryCode} className="py-2 flex items-center justify-between gap-2">
                          <div>
                            <span className="font-semibold text-light-on-surface">{c.country}</span>{' '}
                            <span className="font-mono text-mono-sm text-light-on-surface-variant">
                              ({c.countryCode})
                            </span>
                          </div>
                          <div className="text-right font-mono text-mono-sm">
                            <span className="text-light-on-surface">
                              {c.succeededCount}/{c.count} paid
                            </span>{' '}
                            <span className="text-light-primary">${c.volumeUsd.toFixed(2)}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-sm">
                    <h3 className="font-headline text-title-lg text-light-on-surface">
                      Transactions by Gateway (Sandbox)
                    </h3>
                    <div className="divide-y divide-light-outline-variant font-body text-body-sm">
                      {(paymentOverview.byProvider || []).map((p) => (
                        <div key={p.providerId} className="py-2 flex items-center justify-between gap-2">
                          <span className="font-semibold text-light-on-surface">{p.providerName}</span>
                          <div className="text-right font-mono text-mono-sm">
                            <span className="text-success">{p.succeededCount} ok</span> •{' '}
                            <span className="text-light-error">{p.failedCount} fail</span> •{' '}
                            <span className="text-light-primary">${p.volumeUsd.toFixed(2)}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Step 5: Payment Go-Live Readiness Centre */}
              <AdminPaymentReadinessPanel
                readiness={paymentOverview?.merchantReadiness}
                adminFetch={adminFetch}
              />

              {/* Independent Multi-Currency Product Pricing Manager (NGN / USD / GBP) */}
              <AdminCurrencyPricingPanel adminFetch={adminFetch} />

              {/* Provider Adapter Evaluation & Eligibility Matrix */}
              <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
                <div>
                  <h3 className="font-headline text-title-lg text-light-on-surface">
                    Provider Eligibility &amp; Adapter Architecture (Nigeria-Registered Business)
                  </h3>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Flutterwave is the sole active payment gateway for all new transactions (Nigeria NGN and international currencies). Paystack, Stripe, PayPal, and DPO Pay / Network International are retired for new payments; legacy historical records remain readable below.
                  </p>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-md">
                  {(paymentOverview?.providers || []).map((prov) => (
                    <article
                      key={prov.id}
                      className="rounded-md border border-light-outline-variant bg-light-surface-container-low p-gutter-md space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <h4 className="font-title text-title-md text-light-on-surface">{prov.name}</h4>
                          <span
                            className={`px-2 py-0.5 rounded-full font-label text-label-sm ${
                              prov.status === 'test_mode_ready'
                                ? 'bg-success-container text-on-success-container'
                                : prov.status === 'awaiting_merchant_approval'
                                  ? 'bg-warning-container text-on-warning-container'
                                  : 'bg-light-error-container text-light-on-error-container'
                            }`}
                          >
                            {prov.status === 'test_mode_ready'
                              ? 'Test Mode Ready'
                              : prov.status === 'awaiting_merchant_approval'
                                ? 'Awaiting Merchant Approval'
                                : 'Disabled'}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={testingProviderId === prov.id}
                            onClick={() => handleTestGatewayConnection(prov.id)}
                            className="px-2.5 py-1 rounded border border-light-outline-variant bg-light-surface text-light-on-surface hover:border-light-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
                          >
                            {testingProviderId === prov.id ? 'Testing...' : 'Test Connection'}
                          </button>
                          {prov.priority === 'initial_candidate' ? (
                            <button
                              type="button"
                              onClick={() => handleToggleProviderTestMode(prov.id, !prov.enabledInTestMode)}
                              className="px-2.5 py-1 rounded border border-light-primary bg-light-surface text-light-primary font-label text-label-sm cursor-pointer"
                            >
                              {prov.enabledInTestMode ? 'Pause Test Adapter' : 'Enable Test Adapter'}
                            </button>
                          ) : (
                            <span className="font-label text-label-sm text-light-on-surface-variant">
                              Entity Approval Required
                            </span>
                          )}
                        </div>
                      </div>

                      {gatewayTestResults[prov.id] && (
                        <div
                          className={`px-2.5 py-1.5 rounded border font-body text-body-sm ${
                            gatewayTestResults[prov.id].ok
                              ? 'border-success bg-success-container/50 text-on-success-container'
                              : 'border-warning bg-warning-container/50 text-on-warning-container'
                          }`}
                        >
                          <strong>{gatewayTestResults[prov.id].status}:</strong>{' '}
                          {gatewayTestResults[prov.id].message}
                        </div>
                      )}

                      <p className="font-body text-body-sm text-light-on-surface-variant">
                        {prov.eligibilitySummary}
                      </p>

                      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 font-body text-body-sm pt-1 border-t border-light-outline-variant">
                        <div>
                          <dt className="text-light-on-surface-variant">Transaction Currencies</dt>
                          <dd className="font-mono text-light-on-surface">
                            {prov.supportedTransactionCurrencies.join(', ')}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-light-on-surface-variant">Settlement Currencies</dt>
                          <dd className="font-mono text-light-on-surface">
                            {prov.settlementCurrencies.join(', ')}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-light-on-surface-variant">Server Keys Configured</dt>
                          <dd className="font-label text-light-on-surface">
                            {prov.credentialsConfigured ? 'Sandbox Keys Present' : 'Server Test Harness (No Keys Set)'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-light-on-surface-variant">Webhook Verification</dt>
                          <dd className="font-mono text-mono-sm text-light-primary">{prov.webhookSignatureHeader}</dd>
                        </div>
                      </dl>
                      <p className="font-body text-body-sm text-light-on-surface-variant">
                        <strong>Settlement Caveat:</strong> {prov.settlementNotes}
                      </p>
                    </article>
                  ))}
                </div>
              </div>

              {/* Searchable & Filterable Transaction Ledger */}
              <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-headline text-title-lg text-light-on-surface">
                    Transaction History &amp; Reconciliation Ledger
                  </h3>
                  <span className="font-body text-body-sm text-light-on-surface-variant">
                    Showing {paymentOverview?.transactions.length ?? 0} transaction(s)
                  </span>
                </div>

                {/* Filters */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2">
                  <input
                    type="search"
                    value={txSearch}
                    onChange={(e) => setTxSearch(e.target.value)}
                    placeholder="Search txRef, orderRef, email..."
                    aria-label="Search payment transactions"
                    className="lg:col-span-2 rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-1.5 font-body text-body-sm"
                  />
                  <select
                    value={txStatusFilter}
                    onChange={(e) => setTxStatusFilter(e.target.value)}
                    aria-label="Filter by payment status"
                    className="rounded border border-light-outline-variant bg-light-surface-container-low px-2.5 py-1.5 font-label text-label-sm"
                  >
                    <option value="all">All Statuses</option>
                    <option value="succeeded">Succeeded (Paid)</option>
                    <option value="processing">Processing</option>
                    <option value="pending">Pending</option>
                    <option value="failed">Failed</option>
                    <option value="cancelled">Cancelled</option>
                    <option value="currency_mismatch">Currency Mismatch</option>
                    <option value="partially_refunded">Partially Refunded</option>
                    <option value="refunded">Refunded</option>
                  </select>
                  <select
                    value={txCurrencyFilter}
                    onChange={(e) => setTxCurrencyFilter(e.target.value)}
                    aria-label="Filter by transaction currency"
                    className="rounded border border-light-outline-variant bg-light-surface-container-low px-2.5 py-1.5 font-label text-label-sm"
                  >
                    <option value="ALL">All Currencies</option>
                    <option value="NGN">NGN</option>
                    <option value="USD">USD</option>
                    <option value="GBP">GBP</option>
                  </select>
                  <select
                    value={txProviderFilter}
                    onChange={(e) => setTxProviderFilter(e.target.value)}
                    aria-label="Filter by provider"
                    className="rounded border border-light-outline-variant bg-light-surface-container-low px-2.5 py-1.5 font-label text-label-sm"
                  >
                    <option value="all">All Providers (Active + Legacy)</option>
                    <option value="flutterwave">Flutterwave (Active)</option>
                    <option value="paystack">Paystack (Legacy Read-Only)</option>
                    <option value="stripe">Stripe (Legacy Read-Only)</option>
                    <option value="paypal">PayPal (Legacy Read-Only)</option>
                  </select>
                  <div className="flex gap-1">
                    <input
                      type="date"
                      value={txFromDate}
                      onChange={(e) => setTxFromDate(e.target.value)}
                      aria-label="From date"
                      className="w-1/2 rounded border border-light-outline-variant bg-light-surface-container-low px-1.5 py-1.5 font-body text-body-sm"
                    />
                    <input
                      type="date"
                      value={txToDate}
                      onChange={(e) => setTxToDate(e.target.value)}
                      aria-label="To date"
                      className="w-1/2 rounded border border-light-outline-variant bg-light-surface-container-low px-1.5 py-1.5 font-body text-body-sm"
                    />
                  </div>
                </div>

                {!paymentOverview || paymentOverview.transactions.length === 0 ? (
                  <p className="font-body text-body-sm text-light-on-surface-variant py-4 text-center">
                    No test-mode payment transactions match the selected filters yet. Complete or simulate a checkout in Test Mode to inspect live transactions here.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left font-body text-body-sm">
                      <thead className="border-b border-light-outline-variant text-light-on-surface-variant font-label text-label-md">
                        <tr>
                          <th className="py-2 pr-3">TxRef / Order</th>
                          <th className="py-2 pr-3">Customer</th>
                          <th className="py-2 pr-3">Provider</th>
                          <th className="py-2 pr-3">Charge / Settle</th>
                          <th className="py-2 pr-3">Status</th>
                          <th className="py-2 pr-3">Fulfilment</th>
                          <th className="py-2">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-light-outline-variant">
                        {paymentOverview.transactions.map((tx) => (
                          <tr key={tx.txRef}>
                            <td className="py-2.5 pr-3">
                              <p className="font-mono text-mono-sm text-light-on-surface">{tx.txRef}</p>
                              <p className="font-mono text-mono-sm text-light-on-surface-variant">{tx.orderRef}</p>
                            </td>
                            <td className="py-2.5 pr-3">
                              <p className="font-semibold text-light-on-surface">{tx.customerName}</p>
                              <p className="text-light-on-surface-variant">{tx.customerEmail}</p>
                            </td>
                            <td className="py-2.5 pr-3 capitalize">{tx.providerName}</td>
                            <td className="py-2.5 pr-3 font-mono text-mono-sm">
                              <p className="text-light-primary">
                                {tx.quote.transactionCurrency} {tx.quote.transactionAmount.toLocaleString('en-US')}
                              </p>
                              <p className="text-light-on-surface-variant">
                                Settle: {tx.quote.settlementCurrency}
                              </p>
                            </td>
                            <td className="py-2.5 pr-3">
                              <span
                                className={`px-2 py-0.5 rounded-full font-label text-label-sm ${
                                  tx.status === 'succeeded'
                                    ? 'bg-success-container text-on-success-container'
                                    : tx.status === 'refunded'
                                      ? 'bg-light-surface-variant text-light-on-surface-variant'
                                      : tx.status === 'partially_refunded' || tx.status === 'processing'
                                        ? 'bg-light-surface-container text-light-primary'
                                        : tx.status === 'pending'
                                          ? 'bg-warning-container text-on-warning-container'
                                          : 'bg-light-error-container text-light-on-error-container'
                                }`}
                              >
                                {tx.status}
                              </span>
                              {tx.orderSyncState === 'sync_failed' && (
                                <p className="font-label text-label-sm text-light-error mt-1">
                                  Order sync failed
                                </p>
                              )}
                              {typeof tx.refundedTransactionAmount === 'number' &&
                                tx.refundedTransactionAmount > 0 && (
                                  <p className="font-mono text-mono-sm text-light-on-surface-variant mt-0.5">
                                    Refunded: {tx.quote.transactionCurrency}{' '}
                                    {tx.refundedTransactionAmount.toLocaleString('en-US')}
                                  </p>
                                )}
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-mono-sm">
                              {tx.fulfilment.overallState}
                            </td>
                            <td className="py-2.5">
                              <div className="flex flex-wrap gap-1.5 items-center">
                                {tx.orderSyncState === 'sync_failed' &&
                                  (tx.status === 'succeeded' || tx.status === 'partially_refunded') && (
                                    <button
                                      type="button"
                                      disabled={retryingSyncRef === tx.orderRef}
                                      onClick={() => handleRetryOrderSync(tx.orderRef)}
                                      className="px-2.5 py-1 rounded border border-warning bg-warning-container/40 text-on-warning-container font-label text-label-sm cursor-pointer disabled:opacity-50"
                                    >
                                      {retryingSyncRef === tx.orderRef ? 'Syncing...' : 'Retry Sync'}
                                    </button>
                                  )}
                                {tx.status === 'succeeded' || tx.status === 'partially_refunded' ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const remaining = Math.max(
                                        0,
                                        tx.quote.transactionAmount - Number(tx.refundedTransactionAmount || 0),
                                      );
                                      setRefundTxModal(tx);
                                      setRefundTxAmount(remaining > 0 ? String(Number(remaining.toFixed(2))) : '');
                                      setRefundTxReason('Super Admin approved refund');
                                    }}
                                    className="px-2.5 py-1 rounded border border-light-error text-light-error font-label text-label-sm hover:bg-light-error-container cursor-pointer"
                                  >
                                    {tx.status === 'partially_refunded' ? 'Refund More' : 'Refund'}
                                  </button>
                                ) : (
                                  <span className="text-light-on-surface-variant">
                                    {tx.refundRef || '—'}
                                  </span>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <AdminPaymentDisputesPanel
                disputes={paymentOverview?.disputes || []}
                adminFetch={adminFetch}
                onRequireStepUp={openStepUpModal}
                onChanged={loadPaymentOverview}
                showToast={showToast}
              />

              {/* Webhook Health & Payment Audit Trail */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-lg">
                <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-sm">
                  <div className="flex items-center justify-between">
                    <h3 className="font-headline text-title-lg text-light-on-surface">Webhook Health</h3>
                    <span className="font-mono text-mono-sm text-light-primary">
                      Valid: {paymentOverview?.webhookHealth.validProcessed ?? 0} | Dupes Blocked:{' '}
                      {paymentOverview?.webhookHealth.duplicatesIgnored ?? 0} | Rejected Sig:{' '}
                      {paymentOverview?.webhookHealth.invalidSignaturesRejected ?? 0}
                    </span>
                  </div>
                  <div className="divide-y divide-light-outline-variant max-h-64 overflow-y-auto font-body text-body-sm">
                    {(paymentOverview?.webhookHealth.recentLogs || []).length === 0 ? (
                      <p className="text-light-on-surface-variant py-3">No webhook events recorded yet.</p>
                    ) : (
                      paymentOverview?.webhookHealth.recentLogs.map((w) => (
                        <div key={w.id} className="py-2">
                          <div className="flex justify-between font-mono text-mono-sm">
                            <span className={w.signatureValid ? 'text-success' : 'text-light-error'}>
                              [{w.providerId.toUpperCase()}] {w.outcome}
                            </span>
                            <span className="text-light-on-surface-variant">{w.txRef}</span>
                          </div>
                          <p className="text-light-on-surface-variant">{w.detail}</p>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-sm">
                  <h3 className="font-headline text-title-lg text-light-on-surface">Payment Audit Logs</h3>
                  <div className="divide-y divide-light-outline-variant max-h-64 overflow-y-auto font-body text-body-sm">
                    {(paymentOverview?.auditLogs || []).length === 0 ? (
                      <p className="text-light-on-surface-variant py-3">No payment audit entries yet.</p>
                    ) : (
                      paymentOverview?.auditLogs.map((a) => (
                        <div key={a.id} className="py-2">
                          <div className="flex justify-between font-mono text-mono-sm">
                            <span className="text-light-primary">{a.action}</span>
                            <span className="text-light-on-surface-variant">{a.txRef}</span>
                          </div>
                          <p className="text-light-on-surface-variant">{a.detail}</p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* 8. REFUND APPROVALS */}
          {activeTab === 'refunds' && (
            <section className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
              <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                <div>
                  <h2 className="font-headline text-headline-sm text-light-on-surface">Refund Management</h2>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    All refunds require explicit Super Administrator approval before processing.
                  </p>
                </div>
                <span className="px-3 py-1 rounded-full bg-warning-container text-on-warning-container font-label text-label-md">
                  Human Approval Required
                </span>
              </div>

              <div className="divide-y divide-light-outline-variant">
                {refunds.map((ref) => (
                  <div
                    key={ref.id}
                    className="py-gutter-md flex flex-wrap items-center justify-between gap-gutter-md"
                  >
                    <div>
                      <p className="font-title text-title-md text-light-on-surface">
                        Request <span className="font-mono text-mono-sm">#{ref.refundRef}</span> •{' '}
                        {ref.itemTitle}
                      </p>
                      <p className="font-body text-body-sm text-light-on-surface-variant">
                        Customer: {ref.customerName} ({ref.market}) • Reason: {ref.reason} • Amount:{' '}
                        <strong className="tabular-nums">${ref.amountUsd.toFixed(2)}</strong>
                      </p>
                    </div>
                    <div className="flex items-center gap-gutter-sm">
                      {ref.status === 'pending' ? (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              setRefundConfirm({
                                id: ref.id,
                                refCode: ref.refundRef,
                                decision: 'approved',
                                amountUsd: ref.amountUsd,
                              })
                            }
                            className="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container cursor-pointer"
                          >
                            Approve Refund
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setRefundConfirm({
                                id: ref.id,
                                refCode: ref.refundRef,
                                decision: 'rejected',
                                amountUsd: ref.amountUsd,
                              })
                            }
                            className="px-gutter-md py-2 rounded border border-light-error text-light-error bg-light-surface font-label text-label-md hover:bg-light-error-container cursor-pointer"
                          >
                            Reject
                          </button>
                        </>
                      ) : ref.status === 'approved' ? (
                        <span className="px-3 py-1 rounded-full bg-success-container text-on-success-container font-label text-label-md">
                          Approved by Super Admin
                        </span>
                      ) : (
                        <span className="px-3 py-1 rounded-full bg-light-error-container text-light-on-error-container font-label text-label-md">
                          Rejected by Super Admin
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 9. SUPPLIERS MANAGEMENT, PRODUCT IMPORT, PRICING & STOCK SYNC CONSOLE */}
          {activeTab === 'suppliers' && (
            <section className="space-y-gutter-lg">
              {/* Top Actions & Overview */}
              <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
                <div className="flex flex-wrap items-center justify-between gap-gutter-md">
                  <div>
                    <h2 className="font-headline text-headline-sm text-light-on-surface">
                      Supplier Integration &amp; Physical Fulfilment Console
                    </h2>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      {supplierOverview?.health.summaryLine || 'Manage multi-supplier API adapters, credential storage (server-only), catalog imports, Estimated Profit pricing, and stock sync.'}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => handleSupplierAction('/stock/sync', {}, 'Synchronized supplier stock levels')}
                      className="px-gutter-md py-2 rounded border border-light-primary bg-light-surface text-light-primary font-label text-label-md hover:bg-light-surface-container cursor-pointer"
                    >
                      Sync All Supplier Stock
                    </button>
                    <button
                      type="button"
                      onClick={() => loadSupplierOverview()}
                      className="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
                    >
                      {supplierLoading ? 'Refreshing...' : 'Refresh Console'}
                    </button>
                  </div>
                </div>

                {/* Supplier Health Summary KPIs */}
                {supplierOverview && (
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-gutter-sm">
                    <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
                      <p className="font-label text-label-sm text-light-on-surface-variant">Live External APIs</p>
                      <p className="font-headline text-headline-sm text-light-on-surface tabular-nums">
                        {supplierOverview.health.liveConnectedCount}
                      </p>
                    </div>
                    <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
                      <p className="font-label text-label-sm text-light-on-surface-variant">Test / Sandbox Adapters</p>
                      <p className="font-headline text-headline-sm text-light-primary tabular-nums">
                        {supplierOverview.health.sandboxConnectedCount}
                      </p>
                    </div>
                    <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
                      <p className="font-label text-label-sm text-light-on-surface-variant">Pending Review SKUs</p>
                      <p className="font-headline text-headline-sm text-warning tabular-nums">
                        {supplierOverview.health.pendingReviewCount}
                      </p>
                    </div>
                    <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
                      <p className="font-label text-label-sm text-light-on-surface-variant">Published Supplier SKUs</p>
                      <p className="font-headline text-headline-sm text-success tabular-nums">
                        {supplierOverview.health.publishedProductCount}
                      </p>
                    </div>
                    <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
                      <p className="font-label text-label-sm text-light-on-surface-variant">Unresolved Alerts</p>
                      <p className="font-headline text-headline-sm text-light-error tabular-nums">
                        {supplierOverview.health.unacknowledgedAlertCount}
                      </p>
                    </div>
                  </div>
                )}

                {/* Registered Suppliers List */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-md">
                  {(supplierOverview?.suppliers || []).map((sup) => (
                    <article
                      key={sup.id}
                      className="p-gutter-md rounded-lg border border-light-outline-variant bg-light-surface-container-low space-y-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="font-title text-title-md text-light-on-surface">{sup.name}</h3>
                            <span
                              className={`px-2 py-0.5 rounded-full font-label text-label-sm ${
                                sup.isSandboxMock
                                  ? 'bg-warning-container text-on-warning-container'
                                  : sup.connectionStatus === 'connected_live'
                                    ? 'bg-success-container text-on-success-container'
                                    : 'bg-light-surface-variant text-light-on-surface-variant'
                              }`}
                            >
                              {sup.modeLabel}
                            </span>
                          </div>
                          <p className="font-mono text-mono-sm text-light-on-surface-variant mt-1">
                            {sup.apiBaseUrl} • Key: {sup.maskedApiKey}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            handleSupplierAction(`/${sup.id}/toggle`, { active: !sup.active }, `${sup.name} ${sup.active ? 'deactivated' : 'activated'}`)
                          }
                          className={`px-2.5 py-1 rounded font-label text-label-sm cursor-pointer ${
                            sup.active
                              ? 'bg-success-container text-on-success-container'
                              : 'bg-light-surface-variant text-light-on-surface-variant'
                          }`}
                        >
                          {sup.active ? 'Active' : 'Inactive'}
                        </button>
                      </div>

                      <p className="font-body text-body-sm text-light-on-surface-variant">{sup.notes}</p>
                      <div className="flex flex-wrap gap-3 font-mono text-mono-sm text-light-on-surface">
                        <span>Status: {sup.connectionStatus}</span>
                        <span>Markets: {sup.supportedMarkets.join(', ')}</span>
                        <span>Imported: {sup.stats.importedCount}</span>
                        <span>Published: {sup.stats.publishedCount}</span>
                        <span>Orders: {sup.stats.ordersAccepted}/{sup.stats.ordersSubmitted}</span>
                      </div>
                      {sup.lastError && (
                        <p className="font-body text-body-sm text-light-error bg-light-error-container/50 p-2 rounded">
                          Last Error: {sup.lastError}
                        </p>
                      )}

                      <div className="flex flex-wrap gap-2 pt-2 border-t border-light-outline-variant">
                        <button
                          type="button"
                          onClick={() =>
                            handleSupplierAction(`/${sup.id}/test`, {}, `Tested connection to ${sup.name}`)
                          }
                          className="px-3 py-1.5 rounded border border-light-primary text-light-primary font-label text-label-sm cursor-pointer"
                        >
                          Test Connection
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCredModalSup(sup);
                            setCredApiKey('');
                            setCredApiSecret('');
                            setCredWebhookSecret('');
                          }}
                          className="px-3 py-1.5 rounded border border-light-outline-variant bg-light-surface font-label text-label-sm cursor-pointer"
                        >
                          Server Credentials
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleSupplierAction(`/${sup.id}/import`, {}, `Pulled products from ${sup.name} into Pending Review`)
                          }
                          className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
                        >
                          Import Catalog to Review
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleSupplierAction('/stock/sync', { supplierId: sup.id }, `Synced stock for ${sup.name}`)
                          }
                          className="px-3 py-1.5 rounded border border-light-outline-variant bg-light-surface font-label text-label-sm cursor-pointer"
                        >
                          Sync Stock
                        </button>
                      </div>
                    </article>
                  ))}
                </div>

                {/* Add / Register New External Supplier Form */}
                <form
                  onSubmit={handleSaveNewSupplier}
                  className="p-gutter-md rounded-lg border border-light-outline-variant bg-light-surface space-y-3"
                >
                  <h3 className="font-title text-title-md text-light-on-surface">
                    Register External Dropshipping Supplier Adapter
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                    <input
                      required
                      placeholder="Supplier Name (e.g. AliDirect UK)"
                      value={supFormName}
                      onChange={(e) => setSupFormName(e.target.value)}
                      className="rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
                    />
                    <select
                      value={supFormAdapter}
                      onChange={(e) => setSupFormAdapter(e.target.value as 'sandbox_mock' | 'rest_json')}
                      className="rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
                    >
                      <option value="rest_json">External REST / JSON API (HTTPS)</option>
                      <option value="sandbox_mock">Test / Sandbox Mock Adapter</option>
                    </select>
                    <input
                      required={supFormAdapter === 'rest_json'}
                      placeholder={supFormAdapter === 'rest_json' ? 'https://api.supplier.com/v1' : 'sandbox://custom-mock/v1'}
                      value={supFormUrl}
                      onChange={(e) => setSupFormUrl(e.target.value)}
                      className="rounded border border-light-outline-variant px-3 py-2 font-mono text-mono-sm"
                    />
                    <input
                      placeholder="Origin Region"
                      value={supFormRegion}
                      onChange={(e) => setSupFormRegion(e.target.value)}
                      className="rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
                    />
                  </div>
                  <div className="flex flex-wrap gap-3 items-center">
                    <input
                      placeholder="Integration notes or shipping coverage..."
                      value={supFormNotes}
                      onChange={(e) => setSupFormNotes(e.target.value)}
                      className="flex-1 min-w-[220px] rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
                    />
                    <button
                      type="submit"
                      className="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
                    >
                      + Register Supplier
                    </button>
                  </div>
                </form>
              </div>

              {/* Imported Products Pending Review, Pricing & Estimated Profit Breakdown */}
              <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
                <div>
                  <h3 className="font-headline text-headline-sm text-light-on-surface">
                    Imported Supplier Products, Pending Review &amp; Estimated Profit Pricing
                  </h3>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Duplicates are blocked on (Supplier + SKU). Formula: Supplier Cost + Supplier Shipping + Applicable Expenses + Markup = Selling Price. All profit projections are explicitly labelled <strong>Estimated Profit</strong> with Minimum Profit Protection enforced.
                  </p>
                </div>

                {(!supplierOverview || supplierOverview.imports.length === 0) ? (
                  <p className="font-body text-body-md text-light-on-surface-variant p-4 rounded bg-light-surface-container-low">
                    No supplier products imported yet. Click &ldquo;Import Catalog to Review&rdquo; on a supplier card above to stage products for pricing and review.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left font-body text-body-sm">
                      <thead className="border-b border-light-outline-variant text-light-on-surface-variant font-label text-label-sm">
                        <tr>
                          <th className="py-2 pr-3">Product &amp; SKU</th>
                          <th className="py-2 pr-3">Stock Sync</th>
                          <th className="py-2 pr-3">Cost + Ship + Exp</th>
                          <th className="py-2 pr-3">Selling Price</th>
                          <th className="py-2 pr-3">Estimated Profit</th>
                          <th className="py-2 pr-3">Review Status</th>
                          <th className="py-2">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-light-outline-variant">
                        {supplierOverview.imports.map((imp) => {
                          const landedCost = imp.supplierCostUsd + imp.supplierShippingUsd + imp.applicableExpensesUsd;
                          return (
                            <tr key={imp.importId}>
                              <td className="py-3 pr-3">
                                <p className="font-semibold text-light-on-surface">{imp.title}</p>
                                <p className="font-mono text-mono-sm text-light-on-surface-variant">
                                  {imp.supplierName} • {imp.supplierProductId}
                                </p>
                              </td>
                              <td className="py-3 pr-3">
                                <span
                                  className={`px-2 py-0.5 rounded font-label text-label-sm ${
                                    imp.availableStock <= 0
                                      ? 'bg-light-error-container text-light-on-error-container'
                                      : imp.availableStock <= 10
                                        ? 'bg-warning-container text-on-warning-container'
                                        : 'bg-success-container text-on-success-container'
                                  }`}
                                >
                                  {imp.availableStock} units ({imp.availabilityStatus.replace(/_/g, ' ')})
                                </span>
                              </td>
                              <td className="py-3 pr-3 font-mono text-mono-sm tabular-nums">
                                ${imp.supplierCostUsd.toFixed(2)} + ${imp.supplierShippingUsd.toFixed(2)} + ${imp.applicableExpensesUsd.toFixed(2)} = ${landedCost.toFixed(2)}
                              </td>
                              <td className="py-3 pr-3 font-semibold tabular-nums">
                                ${imp.estimatedSellingPriceUsd.toFixed(2)}
                              </td>
                              <td className="py-3 pr-3 font-semibold text-light-primary tabular-nums">
                                Est. ${imp.estimatedProfitUsd.toFixed(2)} ({imp.estimatedMarginPct}%)
                                <p className="font-mono text-mono-sm text-light-on-surface-variant font-normal">
                                  Floor: ${imp.minProfitUsd.toFixed(2)}
                                </p>
                              </td>
                              <td className="py-3 pr-3">
                                <span
                                  className={`px-2 py-0.5 rounded-full font-label text-label-sm ${
                                    imp.reviewStatus === 'approved_published'
                                      ? 'bg-success-container text-on-success-container'
                                      : imp.reviewStatus === 'rejected'
                                        ? 'bg-light-error-container text-light-on-error-container'
                                        : 'bg-warning-container text-on-warning-container'
                                  }`}
                                >
                                  {imp.reviewStatus.replace(/_/g, ' ')}
                                </span>
                              </td>
                              <td className="py-3">
                                <div className="flex flex-wrap gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPricingModalItem(imp);
                                      setPricingMode(imp.markupType);
                                      setPricingValue(String(imp.markupValue));
                                      setPricingShipUsd(String(imp.supplierShippingUsd));
                                      setPricingExpUsd(String(imp.applicableExpensesUsd));
                                      setPricingMinProfit(String(imp.minProfitUsd));
                                      setPricingNote('');
                                    }}
                                    className="px-2.5 py-1 rounded border border-light-outline-variant hover:border-light-primary font-label text-label-sm cursor-pointer"
                                  >
                                    Pricing &amp; History
                                  </button>
                                  {imp.reviewStatus !== 'approved_published' && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleSupplierAction(
                                          `/imports/${imp.importId}/decision`,
                                          { decision: 'approve_publish' },
                                          `Approved & published "${imp.title}"`,
                                        )
                                      }
                                      className="px-2.5 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
                                    >
                                      Approve &amp; Publish
                                    </button>
                                  )}
                                  {imp.reviewStatus === 'pending_review' && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleSupplierAction(
                                          `/imports/${imp.importId}/decision`,
                                          { decision: 'reject' },
                                          `Rejected "${imp.title}"`,
                                        )
                                      }
                                      className="px-2.5 py-1 rounded border border-light-error text-light-error font-label text-label-sm cursor-pointer"
                                    >
                                      Reject
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Error Logs, Admin Alerts & Sync History */}
              {supplierOverview && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-lg">
                  <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
                    <h3 className="font-title text-title-lg text-light-on-surface">
                      Supplier API Errors &amp; Alerts ({supplierOverview.health.unacknowledgedAlertCount} active)
                    </h3>
                    {supplierOverview.errorLogs.length === 0 ? (
                      <p className="font-body text-body-sm text-light-on-surface-variant">
                        No supplier API, stock sync, or submission errors recorded.
                      </p>
                    ) : (
                      <div className="space-y-2 max-h-72 overflow-y-auto">
                        {supplierOverview.errorLogs.slice(0, 20).map((err) => (
                          <div
                            key={err.id}
                            className={`p-2.5 rounded border text-body-sm flex items-start justify-between gap-2 ${
                              err.acknowledged
                                ? 'border-light-outline-variant bg-light-surface-container-low opacity-70'
                                : 'border-light-error bg-light-error-container text-light-on-error-container'
                            }`}
                          >
                            <div>
                              <p className="font-label text-label-sm uppercase">
                                {err.category.replace(/_/g, ' ')} {err.supplierName ? `• ${err.supplierName}` : ''}
                              </p>
                              <p className="font-body">{err.message}</p>
                            </div>
                            {!err.acknowledged && (
                              <button
                                type="button"
                                onClick={() => handleSupplierAction(`/alerts/${err.id}/ack`, {}, 'Alert acknowledged')}
                                className="px-2 py-1 rounded bg-light-surface text-light-on-surface font-label text-label-sm cursor-pointer shrink-0"
                              >
                                Ack
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
                    <h3 className="font-title text-title-lg text-light-on-surface">
                      Recent Supplier Sync &amp; Action History
                    </h3>
                    {supplierOverview.syncLogs.length === 0 ? (
                      <p className="font-body text-body-sm text-light-on-surface-variant">
                        No synchronization actions recorded yet.
                      </p>
                    ) : (
                      <div className="space-y-2 max-h-72 overflow-y-auto">
                        {supplierOverview.syncLogs.slice(0, 20).map((log) => (
                          <div
                            key={log.id}
                            className="p-2.5 rounded border border-light-outline-variant bg-light-surface-container-low text-body-sm"
                          >
                            <div className="flex justify-between font-label text-label-sm">
                              <span>{log.supplierName} • {log.action.replace(/_/g, ' ')}</span>
                              <span className={log.outcome === 'failed' ? 'text-light-error' : 'text-success'}>
                                {log.outcome}
                              </span>
                            </div>
                            <p className="text-light-on-surface-variant mt-0.5">{log.detail}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* 10. PROMOTIONS */}
          {activeTab === 'promotions' && (
            <section className="space-y-gutter-lg">
              <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
                <div className="flex flex-wrap items-center justify-between gap-gutter-md">
                  <h2 className="font-headline text-headline-sm text-light-on-surface">
                    Promotions &amp; Coupons
                  </h2>
                  <button
                    type="button"
                    onClick={() => setCouponModalOpen(true)}
                    className="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
                  >
                    + Create Coupon
                  </button>
                </div>
                <div className="space-y-2">
                  {coupons.map((cp) => (
                    <div
                      key={cp.id}
                      className="p-gutter-md rounded border border-light-outline-variant bg-light-surface-container-low flex flex-wrap items-center justify-between gap-gutter-md"
                    >
                      <div>
                        <p className="font-mono text-mono-sm text-light-primary">{cp.code}</p>
                        <p className="font-body text-body-sm text-light-on-surface-variant">
                          {cp.discountPercent}% Off • {cp.description} • {cp.usesCount} / {cp.maxUses} uses
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleCouponActive(cp.id)}
                        className={`px-3 py-1 rounded-full font-label text-label-sm cursor-pointer ${
                          cp.active
                            ? 'bg-success-container text-on-success-container'
                            : 'bg-light-surface-variant text-light-on-surface-variant'
                        }`}
                      >
                        {cp.active ? 'Active (Click to Pause)' : 'Paused (Click to Activate)'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
                <h3 className="font-headline text-title-lg text-light-on-surface">
                  Homepage Promotional Banner Campaign
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-gutter-md items-end">
                  <label className="flex items-center gap-2 p-2.5 rounded border border-light-outline-variant bg-light-surface-container-low cursor-pointer">
                    <input
                      type="checkbox"
                      checked={campaignEnabled}
                      onChange={(e) => setCampaignEnabled(e.target.checked)}
                      className="w-4 h-4 text-light-primary"
                    />
                    <span className="font-label text-label-md">Show Storefront Offer Banner</span>
                  </label>
                  <div>
                    <label className="block font-label text-label-sm mb-1">Featured Coupon Code</label>
                    <input
                      value={campaignCode}
                      onChange={(e) => setCampaignCode(e.target.value.toUpperCase())}
                      className="w-full rounded border border-light-outline-variant px-3 py-2 font-mono text-mono-sm"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => updatePromoCampaign(campaignEnabled, campaignCode)}
                    className="py-2.5 px-4 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
                  >
                    Save Campaign
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* 11. CUSTOMERS */}
          {activeTab === 'customers' && (
            <section className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
              <h2 className="font-headline text-headline-sm text-light-on-surface">
                Customer Management
              </h2>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                4,915 registered customers across Nigeria, UK, and US.
              </p>
              <div className="p-gutter-md rounded border border-light-outline-variant flex flex-wrap items-center justify-between gap-gutter-md">
                <div>
                  <p className="font-title text-title-md text-light-on-surface">
                    {orders[0]?.customerName || 'Verified Account Directory'}
                  </p>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    {orders.length} synced orders across Firestore collections
                  </p>
                </div>
                <span className="px-2.5 py-0.5 rounded-full bg-success-container text-on-success-container font-label text-label-sm">
                  Active
                </span>
              </div>
            </section>
          )}

          {/* 12. REVIEWS & RATINGS */}
          {activeTab === 'reviews' && (
            <section className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
              <h2 className="font-headline text-headline-sm text-light-on-surface">
                Verified Reviews &amp; Moderation ({reviews.length})
              </h2>
              <div className="divide-y divide-light-outline-variant">
                {reviews.map((rev) => (
                  <div
                    key={rev.id}
                    className="py-3 flex flex-wrap items-center justify-between gap-gutter-md"
                  >
                    <div>
                      <p className="font-title text-title-md text-light-on-surface">
                        {rev.rating}.0 ★ — {rev.title}{' '}
                        <span className="font-mono text-mono-sm text-light-on-surface-variant">
                          ({rev.productId})
                        </span>
                      </p>
                      <p className="font-body text-body-sm text-light-on-surface-variant">
                        By {rev.authorName} {rev.verifiedPurchase ? '• Verified Purchase' : ''} — {rev.comment}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        moderateReview(rev.id, rev.status === 'published' ? 'held' : 'published')
                      }
                      className={`px-3 py-1 rounded-full font-label text-label-sm cursor-pointer ${
                        rev.status === 'published'
                          ? 'bg-success-container text-on-success-container'
                          : 'bg-warning-container text-on-warning-container'
                      }`}
                    >
                      {rev.status === 'published' ? 'Published (Hold)' : 'Held (Publish)'}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 13. BUSINESS INTELLIGENCE */}
          {activeTab === 'automation' && (
            <AdminAutomationCentre
              adminFetch={adminFetch}
              onToast={showToast}
            />
          )}
          {activeTab === 'international' && (
            <AdminInternationalCentre
              adminFetch={adminFetch}
              onToast={showToast}
            />
          )}
          {activeTab === 'governance' && (
            <AdminGovernanceCentre
              adminFetch={adminFetch}
              onToast={showToast}
            />
          )}
          {activeTab === 'infrastructure' && (
            <AdminInfrastructureCentre
              adminFetch={adminFetch}
              onToast={showToast}
            />
          )}
          {activeTab === 'beta-launch' && (
            <AdminBetaLaunchCentre
              adminFetch={adminFetch}
              onToast={showToast}
            />
          )}
          {activeTab === 'fraud' && (
            <AdminFraudRiskCentre
              adminFetch={adminFetch}
              onToast={showToast}
            />
          )}
          {activeTab === 'support-crm' && (
            <AdminSupportCrmHub
              adminFetch={adminFetch}
              showToast={showToast}
            />
          )}
          {activeTab === 'product-intel' && (
            <AdminProductIntelCentre
              adminFetch={adminFetch}
              showToast={showToast}
            />
          )}
          {activeTab === 'marketing' && (
            <AdminMarketingDashboard
              adminFetch={adminFetch}
              onToast={showToast}
            />
          )}
          {activeTab === 'bi' && (
            <div className="space-y-6">
              <AdminBiDashboard
                adminFetch={adminFetch}
                onRequireStepUp={openStepUpModal}
                showToast={showToast}
              />

              {subBiStats && (
                <section className="p-gutter-md rounded-lg border border-light-outline-variant bg-light-surface space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-title text-title-md text-light-on-surface">
                      Subscription Revenue, Cost &amp; Estimated Profit (Dedicated Module View)
                    </h3>
                    <span className="font-label text-label-sm text-light-primary tabular-nums">
                      {subBiStats.activationSuccessRatePct}% activation OK · {subBiStats.renewalRatePct}% renewal rate
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-gutter-sm font-body text-body-sm">
                    <div className="p-3 rounded bg-light-surface-container-low border border-light-outline-variant">
                      <span className="text-light-on-surface-variant block">Active / Expiring</span>
                      <strong className="font-headline text-title-lg text-light-on-surface tabular-nums">
                        {subBiStats.active} / {subBiStats.expiringSoon}
                      </strong>
                    </div>
                    <div className="p-3 rounded bg-light-surface-container-low border border-light-outline-variant">
                      <span className="text-light-on-surface-variant block">Confirmed Sub Revenue</span>
                      <strong className="font-headline text-title-lg text-light-on-surface tabular-nums">
                        ${subBiStats.grossConfirmedRevenueUsd.toFixed(2)}
                      </strong>
                    </div>
                    <div className="p-3 rounded bg-light-surface-container-low border border-light-outline-variant">
                      <span className="text-light-on-surface-variant block">Supplier Cost</span>
                      <strong className="font-headline text-title-lg text-light-on-surface tabular-nums">
                        ${subBiStats.totalSupplierCostUsd.toFixed(2)}
                      </strong>
                    </div>
                    <div className="p-3 rounded bg-light-surface-container-low border border-light-primary">
                      <span className="text-light-primary block">Estimated Net Profit</span>
                      <strong className="font-headline text-title-lg text-light-primary tabular-nums">
                        ${subBiStats.estimatedNetProfitUsd.toFixed(2)}
                      </strong>
                    </div>
                  </div>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    {subBiStats.profitDisclaimer}
                  </p>
                </section>
              )}
            </div>
          )}

          {/* 14. AI MANAGEMENT ASSISTANT, NOTIFICATION CENTRE & APPROVAL GUARDRAILS */}
          {activeTab === 'ai-assistant' && (
            <AdminAiAssistantSection
              getIdToken={getIdToken}
              orders={orders}
              products={products}
              refunds={refunds}
              tickets={tickets}
              initialSubTab={aiSubTab}
              onSyncAdminPermission={syncAdminPermissionFromProposal}
              onSyncOrderCancel={async (orderRef) => {
                const match = orders.find(
                  (o) => o.orderRef === orderRef || o.id === orderRef,
                );
                if (match) {
                  await updateOrderStatus(match.id, 'cancelled', match.trackingNumber, {
                    trackingStage: 'cancelled',
                  });
                }
              }}
              onOverviewUpdated={setAiOverview}
              onRequireStepUp={openStepUpModal}
              showToast={showToast}
            />
          )}

          {/* 15. SECURITY, AUDIT LOGS & API CONFIGURATION */}
          {activeTab === 'security' && (
            <section className="space-y-gutter-lg">
              <AdminSecuritySection
                adminFetch={adminFetch}
                onRequireStepUp={openStepUpModal}
                onOpenPinReset={() => navigate('admin-login')}
                onSignedOutAll={() => {
                  setAdminSessionState(false, null);
                  navigate('admin-login');
                }}
                showToast={showToast}
              />
              <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
                <h2 className="font-headline text-headline-sm text-light-on-surface">
                  Security, API Configuration &amp; Phased Country Activation
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
                  <div className="p-gutter-md rounded border border-light-outline-variant bg-light-surface-container-low space-y-2">
                    <p className="font-title text-title-md text-light-on-surface">Server &amp; API Configuration</p>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      Gemini API:{' '}
                      <strong className={serverConfig?.geminiConfigured ? 'text-success' : 'text-warning'}>
                        {serverConfig
                          ? serverConfig.geminiConfigured
                            ? `Configured (${serverConfig.geminiModel || 'gemini-4-hydrogen'})`
                            : 'Not Configured (Secrets Required)'
                          : 'Checking...'}
                      </strong>
                    </p>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      Payment Gateways:{' '}
                      <strong className="text-warning">
                        {serverConfig?.paymentGateways || 'Preview Mode (Flutterwave credentials not configured)'}
                      </strong>
                    </p>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      Supplier Feeds:{' '}
                      <strong className="text-warning">
                        {serverConfig?.supplierFeeds || 'Sample / Staging Data Only'}
                      </strong>
                    </p>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      Digital Vault &amp; Email:{' '}
                      <strong className={serverConfig?.emailService?.configured ? 'text-success' : 'text-light-primary'}>
                        {serverConfig?.digitalDelivery || 'Private Vault Active'}
                      </strong>
                    </p>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      Subscriptions Fulfilment:{' '}
                      <strong className="text-light-primary">
                        {serverConfig?.subscriptionsSummary || 'Authorised Sandbox Adapter Ready'}
                      </strong>
                    </p>
                    <p className="font-mono text-mono-sm text-light-primary">
                      Server-Verified Admin: {serverConfig?.verifiedAdminEmail || serverConfig?.superAdminEmail || user?.email}
                    </p>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      SUPER_ADMIN_EMAIL Env:{' '}
                      <strong className={serverConfig?.superAdminEnvConfigured ? 'text-success' : 'text-warning'}>
                        {serverConfig
                          ? serverConfig.superAdminEnvConfigured
                            ? 'Configured in Server Env'
                            : 'Using Configured Default (Env Var Not Detected in Process)'
                          : 'Checking...'}
                      </strong>
                    </p>
                  </div>

                  <div className="p-gutter-md rounded border border-light-outline-variant bg-light-surface-container-low space-y-2">
                    <p className="font-title text-title-md text-light-on-surface">Phased Country Activation</p>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      Toggling a country updates live checkout availability across the marketplace.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {(Object.keys(CURRENCIES) as CurrencyCode[]).map((code) => {
                        const enabled = activeMarkets[code];
                        return (
                          <button
                            key={code}
                            type="button"
                            onClick={() => toggleMarketActive(code)}
                            className={`px-2.5 py-1 rounded-full font-label text-label-sm cursor-pointer ${
                              enabled
                                ? 'bg-success-container text-on-success-container'
                                : 'bg-light-surface-variant text-light-on-surface-variant'
                            }`}
                          >
                            {CURRENCIES[code].country} ({code}) • {enabled ? 'Active' : 'Paused'}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>

              {/* Append-only Audit Logs */}
              <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
                <h3 className="font-headline text-title-lg text-light-on-surface">
                  Immutable Administrator Audit Logs ({auditLogs.length})
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left font-body text-body-sm">
                    <thead className="border-b border-light-outline-variant text-light-on-surface-variant font-label text-label-md">
                      <tr>
                        <th className="py-2 pr-4">Action</th>
                        <th className="py-2 pr-4">Target</th>
                        <th className="py-2 pr-4">Details</th>
                        <th className="py-2">Actor / Time</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-light-outline-variant">
                      {auditLogs.slice(0, 20).map((log) => (
                        <tr key={log.id}>
                          <td className="py-2.5 pr-4 font-mono text-mono-sm text-light-primary">
                            {log.action}
                          </td>
                          <td className="py-2.5 pr-4 font-mono text-mono-sm">{log.target}</td>
                          <td className="py-2.5 pr-4">{log.details}</td>
                          <td className="py-2.5 text-light-on-surface-variant">
                            {log.actorEmail} • {log.timestampLabel}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          )}
        </main>
      </div>

      {/* Create Product Modal */}
      {productModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setProductModalOpen(false)}
        >
          <form
            onSubmit={handleCreateProduct}
            onClick={(e) => e.stopPropagation()}
            className="max-w-md w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md"
          >
            <h3 className="font-headline text-headline-sm text-light-on-surface">Create New Product</h3>
            <div className="space-y-3">
              <input
                required
                placeholder="Product Title"
                value={newProdTitle}
                onChange={(e) => setNewProdTitle(e.target.value)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
              />
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={newProdDivision}
                  onChange={(e) => setNewProdDivision(e.target.value as DivisionType)}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                >
                  <option value="physical">Physical</option>
                  <option value="digital">Digital</option>
                  <option value="subscription">Subscription</option>
                </select>
                <input
                  required
                  placeholder="Category"
                  value={newProdCategory}
                  onChange={(e) => setNewProdCategory(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  required
                  type="number"
                  step="0.01"
                  placeholder="Cost USD"
                  value={newProdCost}
                  onChange={(e) => setNewProdCost(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                />
                <input
                  required
                  type="number"
                  step="0.01"
                  placeholder="Retail USD"
                  value={newProdPrice}
                  onChange={(e) => setNewProdPrice(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                />
              </div>
              <textarea
                rows={3}
                placeholder="Short description..."
                value={newProdDesc}
                onChange={(e) => setNewProdDesc(e.target.value)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setProductModalOpen(false)}
                className="flex-1 py-2 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
              >
                Publish Product
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create Coupon Modal */}
      {couponModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setCouponModalOpen(false)}
        >
          <form
            onSubmit={handleCreateCoupon}
            onClick={(e) => e.stopPropagation()}
            className="max-w-md w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md"
          >
            <h3 className="font-headline text-headline-sm text-light-on-surface">Create Coupon Code</h3>
            <div className="space-y-3">
              <input
                required
                placeholder="Code (e.g. HOLIDAY20)"
                value={newCouponCode}
                onChange={(e) => setNewCouponCode(e.target.value.toUpperCase())}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-mono text-mono-sm"
              />
              <input
                required
                type="number"
                min="1"
                max="90"
                placeholder="Discount %"
                value={newCouponDiscount}
                onChange={(e) => setNewCouponDiscount(e.target.value)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
              />
              <input
                required
                placeholder="Description"
                value={newCouponDesc}
                onChange={(e) => setNewCouponDesc(e.target.value)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setCouponModalOpen(false)}
                className="flex-1 py-2 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
              >
                Save Coupon
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Product Modal */}
      {editingProduct && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setEditingProduct(null)}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await updateProduct(editingProduct.id, {
                title: editProdTitle.trim(),
                category: editProdCategory.trim(),
                priceUsd: Math.max(0, Number(editProdPrice) || 0),
                stockCount: Math.max(0, Math.round(Number(editProdStock) || 0)),
                status: editProdStatus,
              });
              setEditingProduct(null);
            }}
            onClick={(e) => e.stopPropagation()}
            className="max-w-md w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md"
          >
            <h3 className="font-headline text-headline-sm text-light-on-surface">Edit Product</h3>
            <div className="space-y-3">
              <div>
                <label className="block font-label text-label-sm mb-1">Title</label>
                <input
                  required
                  value={editProdTitle}
                  onChange={(e) => setEditProdTitle(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-label text-label-sm mb-1">Category</label>
                  <input
                    required
                    value={editProdCategory}
                    onChange={(e) => setEditProdCategory(e.target.value)}
                    className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                  />
                </div>
                <div>
                  <label className="block font-label text-label-sm mb-1">Status</label>
                  <select
                    value={editProdStatus}
                    onChange={(e) => setEditProdStatus(e.target.value as ProductItem['status'])}
                    className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                  >
                    <option value="published">Published</option>
                    <option value="active">Active</option>
                    <option value="draft">Draft</option>
                    <option value="hidden">Hidden</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-label text-label-sm mb-1">Price (USD)</label>
                  <input
                    required
                    type="number"
                    step="0.01"
                    value={editProdPrice}
                    onChange={(e) => setEditProdPrice(e.target.value)}
                    className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                  />
                </div>
                <div>
                  <label className="block font-label text-label-sm mb-1">Stock Count</label>
                  <input
                    required
                    type="number"
                    value={editProdStock}
                    onChange={(e) => setEditProdStock(e.target.value)}
                    className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                  />
                </div>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setEditingProduct(null)}
                className="flex-1 py-2 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
              >
                Save Changes
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Order Tracking Modal */}
      {editingOrder && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setEditingOrder(null)}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await updateOrderStatus(editingOrder.id, editOrderStatus, editTracking, {
                trackingStage: editTrackingStage,
                carrierName: editCarrierName,
                estimatedDeliveryWindow: editEtaWindow,
              });
              if (editingOrder.transactionRef || editingOrder.paymentStatus === 'paid') {
                await handleUpdateCentralTracking(
                  editingOrder.orderRef,
                  editTrackingStage,
                  editCarrierName,
                  editTracking,
                  editEtaWindow,
                );
              }
              setEditingOrder(null);
            }}
            onClick={(e) => e.stopPropagation()}
            className="max-w-md w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md"
          >
            <h3 className="font-headline text-headline-sm text-light-on-surface">
              Order {editingOrder.orderRef} — Central Tracking
            </h3>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              {editingOrder.customerName} • {editingOrder.shippingAddressSummary || editingOrder.countryCode}
            </p>
            <div className="space-y-3">
              <div>
                <label className="block font-label text-label-sm mb-1">Tracking Number</label>
                <input
                  required
                  value={editTracking}
                  onChange={(e) => setEditTracking(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-mono text-mono-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-label text-label-sm mb-1">Carrier Name</label>
                  <input
                    value={editCarrierName}
                    onChange={(e) => setEditCarrierName(e.target.value)}
                    placeholder="DHL Express"
                    className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
                  />
                </div>
                <div>
                  <label className="block font-label text-label-sm mb-1">Estimated Delivery</label>
                  <input
                    value={editEtaWindow}
                    onChange={(e) => setEditEtaWindow(e.target.value)}
                    placeholder="3–5 business days"
                    className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
                  />
                </div>
              </div>
              <div>
                <label className="block font-label text-label-sm mb-1">11-State Central Fulfilment Stage</label>
                <select
                  value={editTrackingStage}
                  onChange={(e) => {
                    const nextStage = e.target.value as TrackingStage;
                    setEditTrackingStage(nextStage);
                    if (nextStage === 'delivered') setEditOrderStatus('delivered');
                    else if (nextStage === 'cancelled') setEditOrderStatus('cancelled');
                    else if (nextStage === 'in_transit' || nextStage === 'out_for_delivery') setEditOrderStatus('in_transit');
                    else if (nextStage === 'shipped') setEditOrderStatus('dispatched');
                    else setEditOrderStatus('confirmed');
                  }}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
                >
                  {Object.entries(TRACKING_STAGE_META).map(([k, meta]) => (
                    <option key={k} value={k}>
                      {meta.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setEditingOrder(null)}
                className="flex-1 py-2 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
              >
                Save Tracking
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Server-Only Supplier Credentials Modal (Never Echoed Back to UI) */}
      {credModalSup && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setCredModalSup(null)}
        >
          <form
            onSubmit={handleSaveSupplierCredentials}
            onClick={(e) => e.stopPropagation()}
            className="max-w-md w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md"
          >
            <h3 className="font-headline text-title-lg text-light-on-surface">
              Server Credentials — {credModalSup.name}
            </h3>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Credentials are stored strictly server-side and never returned to frontend code or public database documents.
            </p>
            <div className="space-y-3">
              <input
                type="password"
                placeholder="API Key / Bearer Token"
                value={credApiKey}
                onChange={(e) => setCredApiKey(e.target.value)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-mono text-mono-sm"
              />
              <input
                type="password"
                placeholder="API Secret (optional)"
                value={credApiSecret}
                onChange={(e) => setCredApiSecret(e.target.value)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-mono text-mono-sm"
              />
              <input
                type="password"
                placeholder="Webhook Signing Secret (optional)"
                value={credWebhookSecret}
                onChange={(e) => setCredWebhookSecret(e.target.value)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-mono text-mono-sm"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setCredModalSup(null)}
                className="flex-1 py-2 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
              >
                Save Server Secrets
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Pricing & Estimated Profit Breakdown + Audit History Modal */}
      {pricingModalItem && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setPricingModalItem(null)}
        >
          <form
            onSubmit={handleRecalculatePricing}
            onClick={(e) => e.stopPropagation()}
            className="max-w-lg w-full max-h-[90vh] overflow-y-auto rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md"
          >
            <h3 className="font-headline text-title-lg text-light-on-surface">
              Pricing &amp; Estimated Profit — {pricingModalItem.title}
            </h3>
            <p className="font-mono text-mono-sm text-light-on-surface-variant">
              Supplier Cost: ${pricingModalItem.supplierCostUsd.toFixed(2)} | SKU: {pricingModalItem.supplierProductId}
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-label text-label-sm mb-1">Markup Mode</label>
                <select
                  value={pricingMode}
                  onChange={(e) => setPricingMode(e.target.value as 'percent' | 'fixed' | 'override')}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
                >
                  <option value="percent">Percentage Markup (%)</option>
                  <option value="fixed">Fixed Markup ($ USD)</option>
                  <option value="override">Manual Price Override ($ USD)</option>
                </select>
              </div>
              <div>
                <label className="block font-label text-label-sm mb-1">
                  {pricingMode === 'percent' ? 'Markup %' : pricingMode === 'fixed' ? 'Fixed Markup ($)' : 'Override Price ($)'}
                </label>
                <input
                  required
                  type="number"
                  step="0.01"
                  value={pricingValue}
                  onChange={(e) => setPricingValue(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-mono text-mono-sm"
                />
              </div>
              <div>
                <label className="block font-label text-label-sm mb-1">Supplier Shipping ($)</label>
                <input
                  type="number"
                  step="0.01"
                  value={pricingShipUsd}
                  onChange={(e) => setPricingShipUsd(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-mono text-mono-sm"
                />
              </div>
              <div>
                <label className="block font-label text-label-sm mb-1">Applicable Expenses ($)</label>
                <input
                  type="number"
                  step="0.01"
                  value={pricingExpUsd}
                  onChange={(e) => setPricingExpUsd(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-mono text-mono-sm"
                />
              </div>
              <div className="col-span-2">
                <label className="block font-label text-label-sm mb-1">Minimum Profit Protection Floor ($ USD)</label>
                <input
                  type="number"
                  step="0.01"
                  value={pricingMinProfit}
                  onChange={(e) => setPricingMinProfit(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-mono text-mono-sm"
                />
              </div>
              <div className="col-span-2">
                <label className="block font-label text-label-sm mb-1">Pricing Audit Note</label>
                <input
                  placeholder="Optional reason for recalculation..."
                  value={pricingNote}
                  onChange={(e) => setPricingNote(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
                />
              </div>
            </div>

            <div className="rounded bg-light-surface-container p-3 font-body text-body-sm space-y-1">
              <p>
                <strong>Pricing Formula:</strong> Supplier Cost (${pricingModalItem.supplierCostUsd.toFixed(2)}) + Supplier Shipping (${(Number(pricingShipUsd) || 0).toFixed(2)}) + Expenses (${(Number(pricingExpUsd) || 0).toFixed(2)}) + Markup
              </p>
              <p className="text-light-primary font-semibold">
                Note: Minimum Profit Protection rejects any change yielding Estimated Profit below ${(Number(pricingMinProfit) || 0).toFixed(2)}.
              </p>
            </div>

            <div className="space-y-2">
              <p className="font-label text-label-sm text-light-on-surface-variant">Pricing Audit History</p>
              <div className="max-h-36 overflow-y-auto space-y-1.5">
                {pricingModalItem.pricingHistory.map((h) => (
                  <div key={h.id} className="p-2 rounded border border-light-outline-variant text-body-sm">
                    <p className="font-mono text-mono-sm">
                      ${h.estimatedSellingPriceUsd.toFixed(2)} • Est. Profit ${h.estimatedProfitUsd.toFixed(2)} ({h.markupType} {h.markupValue})
                    </p>
                    <p className="text-light-on-surface-variant">{h.note}</p>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setPricingModalItem(null)}
                className="flex-1 py-2 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Close
              </button>
              <button
                type="submit"
                className="flex-1 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
              >
                Recalculate &amp; Save
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Super Admin Server-Side Payment Refund Confirmation Modal */}
      {refundTxModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setRefundTxModal(null)}
        >
          <div
            className="max-w-md w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-headline text-title-lg text-light-on-surface">
              Approve Payment Refund ({refundTxModal.txRef})
            </h3>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Original charge: {refundTxModal.quote.transactionCurrency}{' '}
              {refundTxModal.quote.transactionAmount.toLocaleString('en-US')} via{' '}
              {refundTxModal.providerName} (Test Mode). Remaining refundable:{' '}
              <strong>
                {refundTxModal.quote.transactionCurrency}{' '}
                {Math.max(
                  0,
                  refundTxModal.quote.transactionAmount -
                    Number(refundTxModal.refundedTransactionAmount || 0),
                ).toLocaleString('en-US')}
              </strong>
              . Full refunds revoke digital downloads and subscription provisioning; partial refunds keep order history intact.
            </p>
            <label className="block space-y-1 font-label text-label-sm text-light-on-surface">
              <span>Refund Amount ({refundTxModal.quote.transactionCurrency}) — leave as max for full refund</span>
              <input
                type="number"
                step="0.01"
                min="0.01"
                max={Math.max(
                  0.01,
                  refundTxModal.quote.transactionAmount -
                    Number(refundTxModal.refundedTransactionAmount || 0),
                )}
                value={refundTxAmount}
                onChange={(e) => setRefundTxAmount(e.target.value)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-mono text-body-sm"
              />
            </label>
            <input
              type="text"
              value={refundTxReason}
              onChange={(e) => setRefundTxReason(e.target.value)}
              placeholder="Refund audit reason..."
              className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
            />
            {Array.isArray(refundTxModal.refundHistory) && refundTxModal.refundHistory.length > 0 && (
              <div className="rounded border border-light-outline-variant bg-light-surface-container-low p-2.5 space-y-1 font-body text-body-sm">
                <p className="font-label text-label-sm text-light-on-surface">Prior Refund History</p>
                {refundTxModal.refundHistory.map((h) => (
                  <p key={h.refundRef} className="font-mono text-mono-sm text-light-on-surface-variant">
                    {h.refundRef}: {h.currency} {h.transactionAmount} ({h.status})
                  </p>
                ))}
              </div>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setRefundTxModal(null)}
                className="flex-1 py-2 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleExecuteServerRefund()}
                className="flex-1 py-2 rounded bg-light-error text-light-on-error font-label text-label-md cursor-pointer"
              >
                Execute Refund
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Refund Confirmation Modal */}
      {refundConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setRefundConfirm(null)}
        >
          <div
            className="max-w-sm w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-headline text-title-lg text-light-on-surface">
              Confirm Refund {refundConfirm.decision === 'approved' ? 'Approval' : 'Rejection'}
            </h3>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Are you sure you want to mark refund <strong>#{refundConfirm.refCode}</strong> ($
              {refundConfirm.amountUsd.toFixed(2)}) as{' '}
              <strong>{refundConfirm.decision.toUpperCase()}</strong>? This action is recorded in the audit log.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setRefundConfirm(null)}
                className="flex-1 py-2 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  await decideRefund(refundConfirm.id, refundConfirm.decision);
                  setRefundConfirm(null);
                }}
                className={`flex-1 py-2 rounded font-label text-label-md cursor-pointer ${
                  refundConfirm.decision === 'approved'
                    ? 'bg-light-primary text-light-on-primary'
                    : 'bg-light-error text-light-on-error'
                }`}
              >
                Confirm {refundConfirm.decision === 'approved' ? 'Approval' : 'Rejection'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Step-Up Re-Authentication Modal */}
      {stepUpPendingRetry && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
        >
          <form
            onSubmit={handleSubmitStepUp}
            className="w-full max-w-md rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md shadow-xl"
          >
            <div className="space-y-1">
              <span className="font-label text-label-sm uppercase tracking-wider text-light-primary">
                Step-Up Verification Required
              </span>
              <h3 className="font-headline text-headline-sm text-light-on-surface">
                Confirm Your Identity
              </h3>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                This sensitive operation requires fresh verification within the last 10 minutes.
              </p>
            </div>

            {stepUpError && (
              <p className="text-body-sm text-light-error bg-light-error-container/60 rounded p-2.5">
                {stepUpError}
              </p>
            )}

            {stepUpHasMfa ? (
              <label className="block space-y-1">
                <span className="font-label text-label-md text-light-on-surface">
                  Authenticator Code or Recovery Code
                </span>
                <input
                  type="text"
                  value={stepUpMfaCode}
                  onChange={(e) => setStepUpMfaCode(e.target.value)}
                  placeholder="6-digit code or XXXX-XXXX"
                  autoComplete="one-time-code"
                  className="w-full h-11 px-3 rounded border border-light-outline-variant bg-light-surface font-mono text-body-md text-light-on-surface"
                />
              </label>
            ) : (
              <label className="block space-y-1">
                <span className="font-label text-label-md text-light-on-surface">
                  4-Digit Super Admin PIN
                </span>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  value={stepUpPin}
                  onChange={(e) => setStepUpPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="••••"
                  autoComplete="off"
                  className="w-full h-11 px-3 rounded border border-light-outline-variant bg-light-surface font-mono text-title-md tracking-[0.4em] text-light-on-surface"
                />
              </label>
            )}

            {stepUpPasskeyCount > 0 && isWebAuthnSupported() && (
              <button
                type="button"
                disabled={stepUpBusy}
                onClick={handlePasskeyStepUp}
                className="w-full py-2.5 rounded border border-light-primary text-light-primary font-label text-label-md hover:bg-light-primary-container/20 cursor-pointer"
              >
                Verify with Passkey Instead
              </button>
            )}

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setStepUpPendingRetry(null);
                  setStepUpError(null);
                }}
                className="flex-1 py-2.5 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={stepUpBusy}
                className="flex-1 py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container disabled:opacity-60 cursor-pointer"
              >
                {stepUpBusy ? 'Verifying...' : 'Confirm & Continue'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
