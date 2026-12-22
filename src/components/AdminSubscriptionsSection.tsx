import { useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { useStore } from '../context/StoreContext';

type SubFulfilmentMethod =
  | 'api_activation'
  | 'email_invite'
  | 'partner_voucher'
  | 'account_upgrade';

type SubSandboxScenario =
  | 'normal'
  | 'pending_async'
  | 'api_error'
  | 'out_of_stock'
  | 'renewal_fail';

type SubProductCategory =
  | 'Creative Applications'
  | 'Video & Streaming'
  | 'Software Subscriptions'
  | 'Productivity Tools'
  | 'Educational Platforms';

interface AdminSubAnalytics {
  totalSold: number;
  active: number;
  expiringSoon: number;
  expired: number;
  pending: number;
  failed: number;
  cancelledOrRevoked: number;
  totalRenewals: number;
  renewalRatePct: number;
  expirationRatePct: number;
  activationSuccessRatePct: number;
  grossConfirmedRevenueUsd: number;
  totalSupplierCostUsd: number;
  estimatedNetProfitUsd: number;
  profitDisclaimer: string;
}

interface AdminSubSupplier {
  id: string;
  name: string;
  adapterType: 'sandbox_mock' | 'rest_json';
  isSandboxMock: boolean;
  sandboxScenario: SubSandboxScenario;
  apiBaseUrl: string;
  supportedCategories: string[];
  supportsActivation: boolean;
  supportsRenewal: boolean;
  supportsCancellation: boolean;
  supportsAvailabilityCheck: boolean;
  authorisedResaleVerified: boolean;
  commercialAuthorizationNote: string;
  active: boolean;
  connectionStatus:
    | 'untested'
    | 'awaiting_credentials'
    | 'connected_sandbox'
    | 'connected_live'
    | 'error';
  lastTestedAt?: string;
  lastLatencyMs?: number;
  lastError?: string;
  hasApiKey: boolean;
  maskedApiKey: string;
  apiKeySource: 'supplier_override' | 'env_shared' | 'none';
  hasWebhookSecret: boolean;
  stats: {
    requestsCount: number;
    activationsSucceeded: number;
    activationsFailed: number;
    renewalsSucceeded: number;
    renewalsFailed: number;
    avgLatencyMs: number | null;
  };
}

interface AdminSubProduct {
  id: string;
  title: string;
  brand: string;
  category: SubProductCategory;
  description: string;
  supplierId: string;
  supplierProductSku: string;
  durationDays: number;
  durationLabel: string;
  sellingPriceUsd: number;
  supplierCostUsd: number;
  estimatedProfitUsd: number;
  renewalSupported: boolean;
  autoRenewEligible: boolean;
  cancellationSupported: boolean;
  availability: 'available' | 'paused' | 'out_of_stock';
  published: boolean;
  fulfilmentMethod: SubFulfilmentMethod;
  authorisedResaleConfirmed: boolean;
  termsSummary: string;
  createdAt: string;
  updatedAt: string;
}

interface AdminCustomerSubRecord {
  subscriptionId: string;
  orderRef: string;
  txRef: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  productId: string;
  productTitle: string;
  category: string;
  supplierId: string;
  supplierName: string;
  fulfilmentMethod: SubFulfilmentMethod;
  status:
    | 'active'
    | 'pending_activation'
    | 'expiring_soon'
    | 'expired'
    | 'failed_activation'
    | 'cancelled'
    | 'revoked';
  sellingPriceUsd: number;
  supplierCostUsd: number;
  estimatedProfitUsd: number;
  confirmedRevenueUsd: number;
  paymentVerified: boolean;
  startDate?: string;
  expirationDate?: string;
  nextRenewalReminderDate?: string;
  renewalCount: number;
  autoRenewAgreed: boolean;
  renewalSupported: boolean;
  cancellationSupported: boolean;
  supplierTxRef?: string;
  activationInstruction?: string;
  activationAttempts: number;
  maxSafeRetries: number;
  credentialError?: boolean;
  activationMode?: 'automatic' | 'awaiting_manual_supplier';
  lastError?: string;
  adminAlertRequired: boolean;
  notifications: {
    id: string;
    timestamp: string;
    event: string;
    title: string;
    detail?: string;
    message?: string;
    emailStatus: string;
    whatsappStatus?: string;
  }[];
  createdAt: string;
  updatedAt: string;
}

interface AdminSubOverview {
  analytics: AdminSubAnalytics;
  credentialConfig?: {
    canonicalEnvVar: string;
    singleApiKeyConfigured: boolean;
    sourceEnvVar?: string | null;
    webhookEnvVar: string;
    webhookSecretOptional: boolean;
    webhookSecretConfigured: boolean;
    liveActivationConnected?: boolean;
    whatsappConfigured?: boolean;
    processedRenewalCount?: number;
    manualInterventionCount?: number;
  };
  suppliers: AdminSubSupplier[];
  products: AdminSubProduct[];
  records: AdminCustomerSubRecord[];
  failedQueue: AdminCustomerSubRecord[];
  emailStatus: {
    configured: boolean;
    provider: string;
    detail: string;
  };
  whatsappStatus?: {
    configured: boolean;
    detail: string;
  };
  emailLogs: {
    id: string;
    timestamp: string;
    template: string;
    recipientEmail: string;
    subject: string;
    status: string;
    detail: string;
  }[];
  webhookLogs: {
    id: string;
    timestamp: string;
    supplierId: string;
    eventId: string;
    eventType: string;
    supplierTxRef: string;
    signatureValid: boolean;
    duplicate: boolean;
    outcome: string;
    detail: string;
  }[];
  auditLogs: {
    id: string;
    timestamp: string;
    actor: string;
    action: string;
    targetId: string;
    outcome: string;
    detail: string;
  }[];
}

const SUB_CATEGORIES: SubProductCategory[] = [
  'Creative Applications',
  'Video & Streaming',
  'Software Subscriptions',
  'Productivity Tools',
  'Educational Platforms',
];

const STATUS_BADGE: Record<AdminCustomerSubRecord['status'], string> = {
  active: 'bg-success-container text-on-success-container',
  expiring_soon: 'bg-warning-container text-on-warning-container',
  pending_activation: 'bg-light-surface-container text-light-primary',
  expired: 'bg-light-surface-variant text-light-on-surface-variant',
  failed_activation: 'bg-light-error-container text-light-on-error-container',
  cancelled: 'bg-light-surface-variant text-light-on-surface-variant',
  revoked: 'bg-light-error-container text-light-on-error-container',
};

export function AdminSubscriptionsSection({
  user,
  getIdToken,
  refreshSyncedSubscriptionProducts,
  onRequireStepUp,
  showToast,
}: {
  user: User | null;
  getIdToken: () => Promise<string | null>;
  refreshSyncedSubscriptionProducts: () => Promise<void>;
  onRequireStepUp?: (retryFn: () => Promise<void>) => void;
  showToast: (msg: string) => void;
}) {
  const { adminFetch } = useStore();
  const [overview, setOverview] = useState<AdminSubOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [subTab, setSubTab] = useState<'records' | 'products' | 'suppliers' | 'failures'>('records');

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [productFilter, setProductFilter] = useState('all');
  const [supplierFilter, setSupplierFilter] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [sortOrder, setSortOrder] = useState('newest');

  // Product modal
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [editingProductId, setEditingProductId] = useState<string | null>(null);
  const [pTitle, setPTitle] = useState('');
  const [pBrand, setPBrand] = useState('');
  const [pCategory, setPCategory] = useState<SubProductCategory>('Creative Applications');
  const [pDescription, setPDescription] = useState('');
  const [pSupplierId, setPSupplierId] = useState('sub-sup-sandbox');
  const [pSku, setPSku] = useState('');
  const [pDurationDays, setPDurationDays] = useState('30');
  const [pDurationLabel, setPDurationLabel] = useState('1 Month (30 Days)');
  const [pSellingPrice, setPSellingPrice] = useState('14.99');
  const [pSupplierCost, setPSupplierCost] = useState('9.50');
  const [pFulfilmentMethod, setPFulfilmentMethod] = useState<SubFulfilmentMethod>('api_activation');
  const [pRenewalSupported, setPRenewalSupported] = useState(true);
  const [pAutoRenewEligible, setPAutoRenewEligible] = useState(true);
  const [pCancellationSupported, setPCancellationSupported] = useState(true);
  const [pAvailability, setPAvailability] = useState<'available' | 'paused' | 'out_of_stock'>('available');
  const [pPublished, setPPublished] = useState(false);
  const [pAuthorisedConfirmed, setPAuthorisedConfirmed] = useState(false);
  const [pTermsSummary, setPTermsSummary] = useState(
    'Authorised single-seat subscription. Renewals require explicit customer approval and verified payment.',
  );
  const [savingProduct, setSavingProduct] = useState(false);

  // Supplier modal & credentials modal
  const [supplierModalOpen, setSupplierModalOpen] = useState(false);
  const [sEditId, setSEditId] = useState<string | null>(null);
  const [sName, setSName] = useState('');
  const [sAdapter, setSAdapter] = useState<'sandbox_mock' | 'rest_json'>('rest_json');
  const [sScenario, setSScenario] = useState<SubSandboxScenario>('normal');
  const [sUrl, setSUrl] = useState('');
  const [sAuthorised, setSAuthorised] = useState(false);
  const [sActive, setSActive] = useState(false);
  const [sAuthNote, setSAuthNote] = useState('');
  const [savingSupplier, setSavingSupplier] = useState(false);

  const [credModalSup, setCredModalSup] = useState<AdminSubSupplier | null>(null);
  const [credKey, setCredKey] = useState('');
  const [credWebhook, setCredWebhook] = useState('');
  const [savingCreds, setSavingCreds] = useState(false);

  // Record detail modal
  const [inspectRecord, setInspectRecord] = useState<AdminCustomerSubRecord | null>(null);
  const [busySubId, setBusySubId] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const token = await getIdToken();
      if (!token) return;
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (productFilter !== 'all') params.set('productId', productFilter);
      if (supplierFilter !== 'all') params.set('supplierId', supplierFilter);
      if (fromDate) params.set('fromDate', fromDate);
      if (toDate) params.set('toDate', toDate);
      if (sortOrder !== 'newest') params.set('sort', sortOrder);

      const res = await adminFetch(`/api/admin/subscriptions/overview?${params.toString()}`);
      if (res.ok) {
        const data = (await res.json()) as AdminSubOverview;
        setOverview(data);
      }
    } finally {
      setLoading(false);
    }
  }, [user, adminFetch, search, statusFilter, productFilter, supplierFilter, fromDate, toDate, sortOrder]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  function openNewProductModal() {
    setEditingProductId(null);
    setPTitle('');
    setPBrand('');
    setPCategory('Creative Applications');
    setPDescription('');
    setPSupplierId(overview?.suppliers[0]?.id || 'sub-sup-sandbox');
    setPSku('');
    setPDurationDays('30');
    setPDurationLabel('1 Month (30 Days)');
    setPSellingPrice('14.99');
    setPSupplierCost('9.50');
    setPFulfilmentMethod('api_activation');
    setPRenewalSupported(true);
    setPAutoRenewEligible(true);
    setPCancellationSupported(true);
    setPAvailability('available');
    setPPublished(false);
    setPAuthorisedConfirmed(false);
    setPTermsSummary(
      'Authorised individual subscription seat. Never uses shared or stolen logins. Renewals require explicit consent and verified payment.',
    );
    setProductModalOpen(true);
  }

  function openEditProductModal(prod: AdminSubProduct) {
    setEditingProductId(prod.id);
    setPTitle(prod.title);
    setPBrand(prod.brand);
    setPCategory(prod.category);
    setPDescription(prod.description);
    setPSupplierId(prod.supplierId);
    setPSku(prod.supplierProductSku);
    setPDurationDays(String(prod.durationDays));
    setPDurationLabel(prod.durationLabel);
    setPSellingPrice(String(prod.sellingPriceUsd));
    setPSupplierCost(String(prod.supplierCostUsd));
    setPFulfilmentMethod(prod.fulfilmentMethod);
    setPRenewalSupported(prod.renewalSupported);
    setPAutoRenewEligible(prod.autoRenewEligible);
    setPCancellationSupported(prod.cancellationSupported);
    setPAvailability(prod.availability);
    setPPublished(prod.published);
    setPAuthorisedConfirmed(prod.authorisedResaleConfirmed);
    setPTermsSummary(prod.termsSummary);
    setProductModalOpen(true);
  }

  async function handleSaveProduct(e: React.FormEvent) {
    e.preventDefault();
    const token = await getIdToken();
    if (!token) return;
    setSavingProduct(true);
    try {
      const endpoint = editingProductId
        ? `/api/admin/subscriptions/products/${encodeURIComponent(editingProductId)}`
        : '/api/admin/subscriptions/products';
      const method = editingProductId ? 'PATCH' : 'POST';
      const res = await adminFetch(endpoint, {
        method,
        body: JSON.stringify({
          id: editingProductId || undefined,
          title: pTitle,
          brand: pBrand,
          category: pCategory,
          description: pDescription,
          supplierId: pSupplierId,
          supplierProductSku: pSku,
          durationDays: Number(pDurationDays || 30),
          durationLabel: pDurationLabel,
          sellingPriceUsd: Number(pSellingPrice || 0),
          supplierCostUsd: Number(pSupplierCost || 0),
          fulfilmentMethod: pFulfilmentMethod,
          renewalSupported: pRenewalSupported,
          autoRenewEligible: pAutoRenewEligible,
          cancellationSupported: pCancellationSupported,
          availability: pAvailability,
          published: pPublished,
          authorisedResaleConfirmed: pAuthorisedConfirmed,
          termsSummary: pTermsSummary,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        showToast(data.error || 'Could not save subscription product.');
        return;
      }
      showToast(editingProductId ? 'Subscription plan updated' : 'Subscription plan created');
      setProductModalOpen(false);
      await loadOverview();
      await refreshSyncedSubscriptionProducts();
    } finally {
      setSavingProduct(false);
    }
  }

  async function handleSaveSupplier(e: React.FormEvent) {
    e.preventDefault();
    const token = await getIdToken();
    if (!token) return;
    setSavingSupplier(true);
    try {
      const res = await adminFetch('/api/admin/subscriptions/suppliers', {
        method: 'POST',
        body: JSON.stringify({
          id: sEditId || undefined,
          name: sName,
          adapterType: sAdapter,
          sandboxScenario: sScenario,
          apiBaseUrl: sUrl || (sAdapter === 'sandbox_mock' ? 'sandbox://ogs-authorised-subscriptions' : ''),
          authorisedResaleVerified: sAuthorised,
          commercialAuthorizationNote: sAuthNote,
          active: sActive,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; code?: string; error?: string };
      if (res.status === 403 && data.code === 'STEP_UP_REQUIRED' && onRequireStepUp) {
        onRequireStepUp(async () => {
          await handleSaveSupplier(e);
        });
        return;
      }
      if (!res.ok) {
        showToast(data.error || 'Could not save subscription supplier.');
        return;
      }
      showToast('Authorised subscription supplier saved');
      setSupplierModalOpen(false);
      await loadOverview();
      await refreshSyncedSubscriptionProducts();
    } finally {
      setSavingSupplier(false);
    }
  }

  async function handleUpdateSandboxScenario(sup: AdminSubSupplier, scenario: SubSandboxScenario) {
    const token = await getIdToken();
    if (!token) return;
    const res = await adminFetch('/api/admin/subscriptions/suppliers', {
      method: 'POST',
      body: JSON.stringify({
        id: sup.id,
        name: sup.name,
        adapterType: sup.adapterType,
        sandboxScenario: scenario,
        apiBaseUrl: sup.apiBaseUrl,
        authorisedResaleVerified: sup.authorisedResaleVerified,
        active: sup.active,
      }),
    });
    if (res.status === 403) {
      const data = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
      if (data.code === 'STEP_UP_REQUIRED' && onRequireStepUp) {
        onRequireStepUp(async () => {
          await handleUpdateSandboxScenario(sup, scenario);
        });
        return;
      }
      showToast(data.error || 'Could not update supplier scenario.');
      return;
    }
    if (res.ok) {
      showToast(`${sup.name} simulation set to ${scenario}`);
      loadOverview();
    }
  }

  async function handleSaveCredentials(e: React.FormEvent) {
    e.preventDefault();
    if (!credModalSup) return;
    const token = await getIdToken();
    if (!token) return;
    setSavingCreds(true);
    try {
      const res = await adminFetch(
        `/api/admin/subscriptions/suppliers/${encodeURIComponent(credModalSup.id)}/credentials`,
        {
          method: 'POST',
          body: JSON.stringify({
            apiKey: credKey || undefined,
            webhookSecret: credWebhook || undefined,
          }),
        },
      );
      const data = (await res.json()) as { ok?: boolean; code?: string; error?: string };
      if (res.status === 403 && data.code === 'STEP_UP_REQUIRED' && onRequireStepUp) {
        onRequireStepUp(async () => {
          await handleSaveCredentials(e);
        });
        return;
      }
      if (!res.ok) {
        showToast(data.error || 'Failed to save supplier credentials');
        return;
      }
      showToast('Supplier credentials stored securely on server');
      setCredModalSup(null);
      setCredKey('');
      setCredWebhook('');
      loadOverview();
    } finally {
      setSavingCreds(false);
    }
  }

  async function handleTestSupplier(supId: string) {
    const token = await getIdToken();
    if (!token) return;
    const res = await adminFetch(
      `/api/admin/subscriptions/suppliers/${encodeURIComponent(supId)}/test`,
      { method: 'POST' },
    );
    const data = (await res.json()) as { ok?: boolean; message?: string };
    showToast(data.message || (res.ok ? 'Supplier check succeeded' : 'Supplier check failed'));
    loadOverview();
  }

  async function handleRetrySubscription(subId: string) {
    const token = await getIdToken();
    if (!token) return;
    setBusySubId(subId);
    try {
      const res = await adminFetch(
        `/api/admin/subscriptions/records/${encodeURIComponent(subId)}/retry`,
        { method: 'POST' },
      );
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        subscription?: AdminCustomerSubRecord;
      };
      if (!res.ok) {
        showToast(data.error || 'Retry blocked or failed.');
      } else {
        showToast(
          `Retry result: ${data.subscription?.status.replace(/_/g, ' ') || 'updated'}`,
        );
      }
      await loadOverview();
    } finally {
      setBusySubId(null);
    }
  }

  async function handleAdminCancelSubscription(subId: string) {
    const token = await getIdToken();
    if (!token) return;
    setBusySubId(subId);
    try {
      const res = await adminFetch(
        `/api/admin/subscriptions/records/${encodeURIComponent(subId)}/cancel`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: 'Cancelled by Super Administrator in Subscription Console' }),
        },
      );
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        showToast(data.error || 'Could not cancel subscription.');
      } else {
        showToast('Subscription cancelled cleanly');
      }
      await loadOverview();
    } finally {
      setBusySubId(null);
    }
  }

  async function handleRevokeOrderSubscriptions(orderRef: string) {
    const token = await getIdToken();
    if (!token) return;
    const res = await adminFetch(
      `/api/admin/subscriptions/orders/${encodeURIComponent(orderRef)}/revoke`,
      {
        method: 'POST',
        body: JSON.stringify({ reason: 'Revoked / Refunded by Super Administrator' }),
      },
    );
    if (res.ok) {
      const data = (await res.json()) as { revokedCount?: number };
      showToast(`Revoked ${data.revokedCount ?? 0} subscription(s) for ${orderRef}`);
      loadOverview();
    }
  }

  async function handleLifecycleSweep() {
    const token = await getIdToken();
    if (!token) return;
    const res = await adminFetch('/api/admin/subscriptions/lifecycle/sweep', {
      method: 'POST',
    });
    if (res.ok) {
      const data = (await res.json()) as { expiredCount?: number; remindersSent?: number };
      showToast(
        `Lifecycle sweep complete: ${data.expiredCount ?? 0} expired, ${data.remindersSent ?? 0} expiration reminder(s) queued`,
      );
      loadOverview();
    }
  }

  async function handleCheckPendingStatus(subId: string) {
    setBusySubId(subId);
    try {
      const res = await adminFetch(
        `/api/subscriptions/my-subscriptions/${encodeURIComponent(subId)}/refresh-status`,
        { method: 'POST' },
      );
      const data = (await res.json()) as { message?: string; error?: string };
      showToast(data.message || data.error || 'Status check completed.');
      await loadOverview();
    } finally {
      setBusySubId(null);
    }
  }

  const analytics = overview?.analytics;
  const estPreviewProfit = Number(
    (Number(pSellingPrice || 0) - Number(pSupplierCost || 0)).toFixed(2),
  );

  return (
    <section className="space-y-gutter-lg">
      {/* Header & Authorisation Policy Notice */}
      <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
        <div className="flex flex-wrap items-start justify-between gap-gutter-md">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <h2 className="font-headline text-headline-sm text-light-on-surface">
                Authorised Subscriptions &amp; Automated Fulfilment
              </h2>
              <span className="px-2.5 py-0.5 rounded-full bg-light-surface-container text-light-primary font-label text-label-sm">
                Payment-Gated Activation
              </span>
            </div>
            <p className="font-body text-body-sm text-light-on-surface-variant max-w-3xl">
              Manage authorised resale subscriptions (Canva Pro, CapCut Pro, Netflix, productivity &amp; educational tools), supplier API adapters, payment-verified activations, safe retries, renewals, and profit reporting.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleLifecycleSweep}
              className="px-3 py-2 rounded border border-light-outline-variant bg-light-surface text-light-on-surface hover:border-light-primary font-label text-label-md cursor-pointer"
            >
              Run Expiry &amp; Reminder Sweep
            </button>
            <button
              type="button"
              onClick={openNewProductModal}
              className="px-3 py-2 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-md cursor-pointer"
            >
              + Add Subscription Plan
            </button>
          </div>
        </div>

        {/* Commercial Authorisation & Provider Honesty Banner */}
        <div className="p-3 rounded-md border border-light-outline-variant bg-light-surface-container-low font-body text-body-sm text-light-on-surface flex flex-wrap items-start gap-2">
          <span className="material-symbols-outlined text-title-md text-light-primary" aria-hidden="true">
            verified_user
          </span>
          <div className="space-y-1">
            <p>
              <strong>Strict Authorised Supply Policy:</strong> Major consumer services such as Canva, CapCut, and Netflix do not expose open public self-serve reseller APIs. Connect live REST distributor endpoints only after executing a commercial resale agreement and configuring private server API credentials. Until then, fulfilled activations route through the explicit <strong>Authorised Subscription Sandbox Adapter</strong>.
            </p>
            <p className="text-light-on-surface-variant">
              Prohibited accounts (shared passwords, cracked, or compromised credentials) are strictly blocked.
            </p>
          </div>
        </div>

        {/* KPI Grid */}
        {analytics && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-gutter-sm">
            <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
              <p className="font-label text-label-sm text-light-on-surface-variant">Total Sold</p>
              <p className="font-headline text-title-lg text-light-on-surface tabular-nums">
                {analytics.totalSold}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                {analytics.activationSuccessRatePct}% activation OK
              </p>
            </div>
            <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
              <p className="font-label text-label-sm text-light-on-surface-variant">Active Plans</p>
              <p className="font-headline text-title-lg text-success tabular-nums">
                {analytics.active}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                {analytics.expiringSoon} expiring &le;7d
              </p>
            </div>
            <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
              <p className="font-label text-label-sm text-light-on-surface-variant">Pending / Failed</p>
              <p className="font-headline text-title-lg text-warning tabular-nums">
                {analytics.pending} / <span className="text-light-error">{analytics.failed}</span>
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                {analytics.expired} expired • {analytics.cancelledOrRevoked} cancelled
              </p>
            </div>
            <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
              <p className="font-label text-label-sm text-light-on-surface-variant">Renewals</p>
              <p className="font-headline text-title-lg text-light-primary tabular-nums">
                {analytics.totalRenewals}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                {analytics.renewalRatePct}% renewal rate
              </p>
            </div>
            <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
              <p className="font-label text-label-sm text-light-on-surface-variant">Confirmed Revenue</p>
              <p className="font-headline text-title-lg text-light-on-surface tabular-nums">
                ${analytics.grossConfirmedRevenueUsd.toFixed(2)}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Cost: ${analytics.totalSupplierCostUsd.toFixed(2)}
              </p>
            </div>
            <div className="p-3 rounded border border-light-primary bg-light-surface-container-low">
              <p className="font-label text-label-sm text-light-primary">Estimated Profit</p>
              <p className="font-headline text-title-lg text-light-primary tabular-nums">
                ${analytics.estimatedNetProfitUsd.toFixed(2)}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Pre-fee estimate
              </p>
            </div>
          </div>
        )}

        {/* Sub-Navigation & Filters */}
        <div className="flex flex-wrap items-center justify-between gap-gutter-sm border-b border-light-outline-variant pb-3">
          <div className="flex flex-wrap gap-2">
            {(
              [
                { id: 'records', label: `Subscriptions (${overview?.records.length ?? 0})` },
                { id: 'products', label: `Subscription Plans (${overview?.products.length ?? 0})` },
                { id: 'suppliers', label: `Suppliers & APIs (${overview?.suppliers.length ?? 0})` },
                {
                  id: 'failures',
                  label: `Alerts, Emails & Audit (${overview?.failedQueue.length ?? 0} alerts)`,
                },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={`px-3 py-1.5 rounded font-label text-label-md cursor-pointer ${
                  subTab === t.id
                    ? 'bg-light-primary text-light-on-primary'
                    : 'border border-light-outline-variant bg-light-surface text-light-on-surface hover:border-light-primary'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={loadOverview}
            disabled={loading}
            className="px-3 py-1.5 rounded border border-light-outline-variant bg-light-surface text-light-primary font-label text-label-sm cursor-pointer"
          >
            {loading ? 'Refreshing...' : 'Refresh Data'}
          </button>
        </div>

        {/* SUB-TAB 1: SUBSCRIPTION RECORDS */}
        {subTab === 'records' && (
          <div className="space-y-gutter-md">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search customer, order, sub ID..."
                aria-label="Search subscriptions"
                className="rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-1.5 font-body text-body-sm"
              />
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                aria-label="Filter by status"
                className="rounded border border-light-outline-variant bg-light-surface-container-low px-2.5 py-1.5 font-body text-body-sm"
              >
                <option value="all">All Statuses</option>
                <option value="active">Active</option>
                <option value="expiring_soon">Expiring Soon (&le;7d)</option>
                <option value="pending_activation">Pending Activation</option>
                <option value="failed_activation">Failed Activation</option>
                <option value="expired">Expired</option>
                <option value="cancelled">Cancelled</option>
                <option value="revoked">Revoked</option>
              </select>
              <select
                value={productFilter}
                onChange={(e) => setProductFilter(e.target.value)}
                aria-label="Filter by plan"
                className="rounded border border-light-outline-variant bg-light-surface-container-low px-2.5 py-1.5 font-body text-body-sm"
              >
                <option value="all">All Subscription Plans</option>
                {(overview?.products || []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
              <select
                value={supplierFilter}
                onChange={(e) => setSupplierFilter(e.target.value)}
                aria-label="Filter by supplier"
                className="rounded border border-light-outline-variant bg-light-surface-container-low px-2.5 py-1.5 font-body text-body-sm"
              >
                <option value="all">All Suppliers</option>
                {(overview?.suppliers || []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                aria-label="From date"
                className="rounded border border-light-outline-variant bg-light-surface-container-low px-2.5 py-1.5 font-body text-body-sm"
              />
              <select
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
                aria-label="Sort subscriptions"
                className="rounded border border-light-outline-variant bg-light-surface-container-low px-2.5 py-1.5 font-body text-body-sm"
              >
                <option value="newest">Newest First</option>
                <option value="expiring_soon">Expiring Soonest</option>
                <option value="revenue_desc">Highest Revenue</option>
                <option value="oldest">Oldest First</option>
              </select>
            </div>

            {!overview || overview.records.length === 0 ? (
              <div className="p-gutter-lg rounded border border-light-outline-variant bg-light-surface-container-low text-center">
                <p className="font-body text-body-md text-light-on-surface-variant">
                  No subscription fulfilment records match your current filters. Verified subscription purchases will appear here automatically.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto border border-light-outline-variant rounded-md">
                <table className="w-full text-left font-body text-body-sm">
                  <thead className="bg-light-surface-container-low border-b border-light-outline-variant font-label text-label-sm text-light-on-surface-variant">
                    <tr>
                      <th className="p-3">Subscription / Order</th>
                      <th className="p-3">Customer</th>
                      <th className="p-3">Plan &amp; Supplier</th>
                      <th className="p-3">Status &amp; Attempts</th>
                      <th className="p-3">Term / Renewal</th>
                      <th className="p-3">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-light-outline-variant">
                    {overview.records.map((rec) => (
                      <tr key={rec.subscriptionId} className="hover:bg-light-surface-container-low">
                        <td className="p-3">
                          <p className="font-mono text-mono-sm text-light-primary">{rec.subscriptionId}</p>
                          <p className="font-mono text-mono-sm text-light-on-surface-variant">{rec.orderRef}</p>
                        </td>
                        <td className="p-3">
                          <p className="font-semibold text-light-on-surface">{rec.customerName}</p>
                          <p className="text-light-on-surface-variant">{rec.customerEmail}</p>
                        </td>
                        <td className="p-3">
                          <p className="font-semibold text-light-on-surface">{rec.productTitle}</p>
                          <p className="text-light-on-surface-variant">{rec.supplierName}</p>
                        </td>
                        <td className="p-3 space-y-1">
                          <span
                            className={`inline-block px-2 py-0.5 rounded-full font-label text-label-sm ${
                              STATUS_BADGE[rec.status]
                            }`}
                          >
                            {rec.status.replace(/_/g, ' ')}
                          </span>
                          <p className="text-light-on-surface-variant">
                            Attempts: {rec.activationAttempts}/{rec.maxSafeRetries}
                          </p>
                          {rec.lastError && (
                            <p className="text-light-error max-w-xs truncate" title={rec.lastError}>
                              {rec.lastError}
                            </p>
                          )}
                        </td>
                        <td className="p-3">
                          <p className="text-light-on-surface">
                            Expires: {rec.expirationDate ? rec.expirationDate.slice(0, 10) : 'Pending'}
                          </p>
                          <p className="text-light-on-surface-variant">
                            Renewals: {rec.renewalCount} • Consent: {rec.autoRenewAgreed ? 'Agreed' : 'Manual'}
                          </p>
                        </td>
                        <td className="p-3">
                          <div className="flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() => setInspectRecord(rec)}
                              className="px-2 py-1 rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-label text-label-sm cursor-pointer"
                            >
                              Inspect
                            </button>
                            {rec.status === 'pending_activation' && (
                              <button
                                type="button"
                                disabled={busySubId === rec.subscriptionId}
                                onClick={() => handleCheckPendingStatus(rec.subscriptionId)}
                                className="px-2 py-1 rounded border border-light-primary text-light-primary bg-light-surface font-label text-label-sm cursor-pointer disabled:opacity-50"
                              >
                                Check Status
                              </button>
                            )}
                            {(rec.status === 'failed_activation' || rec.status === 'pending_activation') &&
                              rec.activationAttempts < rec.maxSafeRetries && (
                                <button
                                  type="button"
                                  disabled={busySubId === rec.subscriptionId}
                                  onClick={() => handleRetrySubscription(rec.subscriptionId)}
                                  className="px-2 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
                                >
                                  Retry
                                </button>
                              )}
                            {rec.status !== 'cancelled' && rec.status !== 'revoked' && (
                              <button
                                type="button"
                                disabled={busySubId === rec.subscriptionId}
                                onClick={() => handleAdminCancelSubscription(rec.subscriptionId)}
                                className="px-2 py-1 rounded border border-light-error text-light-error font-label text-label-sm cursor-pointer disabled:opacity-50"
                              >
                                Cancel
                              </button>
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
        )}

        {/* SUB-TAB 2: SUBSCRIPTION PRODUCTS */}
        {subTab === 'products' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
            {(overview?.products || []).map((prod) => (
              <article
                key={prod.id}
                className="rounded-md border border-light-outline-variant bg-light-surface-container-low p-gutter-md flex flex-col justify-between gap-3"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-label text-label-sm text-light-primary">{prod.category}</p>
                      <h3 className="font-title text-title-lg text-light-on-surface">{prod.title}</h3>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full font-label text-label-sm ${
                        prod.published && prod.availability === 'available'
                          ? 'bg-success-container text-on-success-container'
                          : 'bg-warning-container text-on-warning-container'
                      }`}
                    >
                      {prod.published ? prod.availability.replace(/_/g, ' ') : 'Unpublished'}
                    </span>
                  </div>
                  <p className="font-body text-body-sm text-light-on-surface-variant">{prod.description}</p>
                  <div className="grid grid-cols-3 gap-2 p-2.5 rounded border border-light-outline-variant bg-light-surface font-body text-body-sm">
                    <div>
                      <span className="text-light-on-surface-variant block">Selling Price</span>
                      <strong className="tabular-nums">${prod.sellingPriceUsd.toFixed(2)}</strong>
                    </div>
                    <div>
                      <span className="text-light-on-surface-variant block">Supplier Cost</span>
                      <strong className="tabular-nums">${prod.supplierCostUsd.toFixed(2)}</strong>
                    </div>
                    <div>
                      <span className="text-light-on-surface-variant block">Est. Profit</span>
                      <strong className="text-light-primary tabular-nums">${prod.estimatedProfitUsd.toFixed(2)}</strong>
                    </div>
                  </div>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Term: <strong>{prod.durationLabel}</strong> • Method:{' '}
                    <strong>{prod.fulfilmentMethod.replace(/_/g, ' ')}</strong> • Renewal:{' '}
                    <strong>{prod.renewalSupported ? 'Enabled' : 'Disabled'}</strong>
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-light-outline-variant">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Resale Auth: {prod.authorisedResaleConfirmed ? 'Confirmed' : 'Pending'}
                  </span>
                  <button
                    type="button"
                    onClick={() => openEditProductModal(prod)}
                    className="px-3 py-1.5 rounded border border-light-primary text-light-primary bg-light-surface font-label text-label-sm cursor-pointer"
                  >
                    Configure Plan
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}

        {/* SUB-TAB 3: AUTHORISED SUPPLIERS & APIS */}
        {subTab === 'suppliers' && (
          <div className="space-y-gutter-md">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-light-outline-variant bg-light-surface-container-low p-3 font-body text-body-sm">
              <div className="space-y-0.5">
                <p className="text-light-on-surface">
                  <strong>Single Server API Key:</strong>{' '}
                  <span className="font-mono text-mono-sm">
                    {overview?.credentialConfig?.canonicalEnvVar || 'SUBSCRIPTION_SUPPLIER_PARTNER_KEY'}
                  </span>{' '}
                  —{' '}
                  <span
                    className={
                      overview?.credentialConfig?.singleApiKeyConfigured
                        ? 'text-success font-semibold'
                        : 'text-warning font-semibold'
                    }
                  >
                    {overview?.credentialConfig?.singleApiKeyConfigured
                      ? 'Configured on Server (Reused automatically across supplier API calls)'
                      : 'Not configured (Set once in Settings → Secrets)'}
                  </span>
                </p>
                <p className="text-light-on-surface-variant">
                  <strong>Webhook Secret ({overview?.credentialConfig?.webhookEnvVar || 'SUBSCRIPTION_WEBHOOK_SECRET'}):</strong>{' '}
                  {overview?.credentialConfig?.webhookSecretConfigured
                    ? 'Configured separately for signed async webhooks'
                    : 'Optional / Not set — ordinary supplier API authentication does not require it'}
                </p>
                <p className="text-light-on-surface-variant">
                  <strong>Live Activation:</strong>{' '}
                  {overview?.credentialConfig?.liveActivationConnected
                    ? 'Connected to live commercial partner API'
                    : 'Sandbox mode active (awaiting authorised live distributor endpoint/agreement)'}{' '}
                  • <strong>Processed Renewals (Idempotent):</strong> {overview?.credentialConfig?.processedRenewalCount ?? 0}
                  {(overview?.credentialConfig?.manualInterventionCount ?? 0) > 0
                    ? ` • Awaiting Manual Supplier: ${overview?.credentialConfig?.manualInterventionCount}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSEditId(null);
                  setSName('');
                  setSAdapter('rest_json');
                  setSScenario('normal');
                  setSUrl('https://');
                  setSAuthorised(false);
                  setSActive(false);
                  setSAuthNote('');
                  setSupplierModalOpen(true);
                }}
                className="px-3 py-2 rounded border border-light-primary text-light-primary bg-light-surface font-label text-label-md cursor-pointer"
              >
                + Register Authorised Supplier
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-md">
              {(overview?.suppliers || []).map((sup) => (
                <article
                  key={sup.id}
                  className="rounded-md border border-light-outline-variant bg-light-surface-container-low p-gutter-md space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-title text-title-lg text-light-on-surface">{sup.name}</h3>
                      <p className="font-mono text-mono-sm text-light-on-surface-variant">{sup.apiBaseUrl}</p>
                    </div>
                    <span
                      className={`px-2.5 py-0.5 rounded-full font-label text-label-sm ${
                        sup.connectionStatus === 'connected_live' || sup.connectionStatus === 'connected_sandbox'
                          ? 'bg-success-container text-on-success-container'
                          : sup.connectionStatus === 'error'
                            ? 'bg-light-error-container text-light-on-error-container'
                            : 'bg-warning-container text-on-warning-container'
                      }`}
                    >
                      {sup.connectionStatus.replace(/_/g, ' ')}
                    </span>
                  </div>

                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    {sup.commercialAuthorizationNote}
                  </p>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-body text-body-sm">
                    <div className="p-2 rounded bg-light-surface border border-light-outline-variant">
                      <span className="text-light-on-surface-variant block">Adapter</span>
                      <strong>{sup.isSandboxMock ? 'Sandbox' : 'REST JSON'}</strong>
                    </div>
                    <div className="p-2 rounded bg-light-surface border border-light-outline-variant">
                      <span className="text-light-on-surface-variant block">API Key</span>
                      <strong className="font-mono text-mono-sm">{sup.maskedApiKey}</strong>
                    </div>
                    <div className="p-2 rounded bg-light-surface border border-light-outline-variant">
                      <span className="text-light-on-surface-variant block">Activations</span>
                      <strong>
                        {sup.stats.activationsSucceeded} OK / {sup.stats.activationsFailed} Fail
                      </strong>
                    </div>
                    <div className="p-2 rounded bg-light-surface border border-light-outline-variant">
                      <span className="text-light-on-surface-variant block">Avg Latency</span>
                      <strong>{sup.stats.avgLatencyMs !== null ? `${sup.stats.avgLatencyMs}ms` : 'N/A'}</strong>
                    </div>
                  </div>

                  {sup.isSandboxMock && (
                    <div className="flex flex-wrap items-center gap-2 p-2 rounded border border-light-outline-variant bg-light-surface">
                      <label className="font-label text-label-sm text-light-on-surface-variant">
                        Sandbox Simulation:
                      </label>
                      <select
                        value={sup.sandboxScenario}
                        onChange={(e) =>
                          handleUpdateSandboxScenario(sup, e.target.value as SubSandboxScenario)
                        }
                        aria-label={`Sandbox scenario for ${sup.name}`}
                        className="rounded border border-light-outline-variant bg-light-surface-container-low px-2 py-1 font-body text-body-sm"
                      >
                        <option value="normal">Normal Instant Activation</option>
                        <option value="pending_async">Pending Async Webhook</option>
                        <option value="api_error">Simulate Supplier API Error</option>
                        <option value="out_of_stock">Simulate Unavailable Stock</option>
                        <option value="renewal_fail">Simulate Renewal Failure</option>
                      </select>
                    </div>
                  )}

                  {sup.lastError && (
                    <p className="font-body text-body-sm text-light-error">Last error: {sup.lastError}</p>
                  )}

                  <div className="flex flex-wrap gap-2 pt-2 border-t border-light-outline-variant">
                    <button
                      type="button"
                      onClick={() => handleTestSupplier(sup.id)}
                      className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
                    >
                      Test Connection
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCredModalSup(sup);
                        setCredKey('');
                        setCredWebhook('');
                      }}
                      className="px-3 py-1.5 rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-label text-label-sm cursor-pointer"
                    >
                      Configure API Credentials
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSEditId(sup.id);
                        setSName(sup.name);
                        setSAdapter(sup.adapterType);
                        setSScenario(sup.sandboxScenario);
                        setSUrl(sup.apiBaseUrl);
                        setSAuthorised(sup.authorisedResaleVerified);
                        setSActive(sup.active);
                        setSAuthNote(sup.commercialAuthorizationNote);
                        setSupplierModalOpen(true);
                      }}
                      className="px-3 py-1.5 rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-label text-label-sm cursor-pointer"
                    >
                      Edit Supplier
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </div>
        )}

        {/* SUB-TAB 4: FAILURES, NOTIFICATIONS, WEBHOOKS & AUDIT */}
        {subTab === 'failures' && overview && (
          <div className="space-y-gutter-md">
            <div className="rounded border border-light-outline-variant p-gutter-md space-y-2">
              <h3 className="font-title text-title-md text-light-on-surface">
                Failed Activation &amp; Alert Queue ({overview.failedQueue.length})
              </h3>
              {overview.failedQueue.length === 0 ? (
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Zero unresolved subscription activation errors.
                </p>
              ) : (
                <div className="space-y-2">
                  {overview.failedQueue.map((item) => (
                    <div
                      key={item.subscriptionId}
                      className="p-3 rounded border border-light-error bg-light-error-container text-light-on-error-container flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="font-body text-body-sm">
                        <p className="font-semibold">
                          {item.productTitle} — {item.customerEmail} ({item.subscriptionId})
                          {item.credentialError ? ' • Credential Error' : ''}
                          {item.activationMode === 'awaiting_manual_supplier' ? ' • Manual Supplier Review' : ''}
                        </p>
                        <p>{item.lastError || 'Activation attention needed.'}</p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {item.activationAttempts < item.maxSafeRetries && (
                          <button
                            type="button"
                            onClick={() => handleRetrySubscription(item.subscriptionId)}
                            className="px-3 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
                          >
                            Safe Retry ({item.activationAttempts}/{item.maxSafeRetries})
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleRevokeOrderSubscriptions(item.orderRef)}
                          className="px-3 py-1 rounded bg-light-surface text-light-error border border-light-error font-label text-label-sm cursor-pointer"
                        >
                          Revoke for Refund
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-md">
              <div className="rounded border border-light-outline-variant p-gutter-md space-y-2">
                <h3 className="font-title text-title-md text-light-on-surface">
                  Subscription Email Notifications ({overview.emailLogs.length})
                </h3>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Email Relay: <strong>{overview.emailStatus.detail}</strong>
                </p>
                {overview.whatsappStatus && (
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    WhatsApp Channel: <strong>{overview.whatsappStatus.detail}</strong>
                  </p>
                )}
                <div className="max-h-64 overflow-y-auto space-y-1.5 font-body text-body-sm">
                  {overview.emailLogs.slice(0, 12).map((em) => (
                    <div key={em.id} className="p-2 rounded bg-light-surface-container-low border border-light-outline-variant">
                      <p className="font-semibold text-light-on-surface">
                        {em.subject} • <span className="text-light-primary">{em.status}</span>
                      </p>
                      <p className="text-light-on-surface-variant">
                        To: {em.recipientEmail} • {em.detail}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded border border-light-outline-variant p-gutter-md space-y-2">
                <h3 className="font-title text-title-md text-light-on-surface">
                  Webhook &amp; Audit Trail ({overview.auditLogs.length})
                </h3>
                <div className="max-h-64 overflow-y-auto space-y-1.5 font-body text-body-sm">
                  {overview.webhookLogs.slice(0, 5).map((wh) => (
                    <div key={wh.id} className="p-2 rounded bg-light-surface-container-low border border-light-outline-variant">
                      <p className="font-mono text-mono-sm text-light-primary">
                        WEBHOOK {wh.supplierId} • {wh.outcome}
                      </p>
                      <p className="text-light-on-surface-variant">{wh.detail}</p>
                    </div>
                  ))}
                  {overview.auditLogs.slice(0, 15).map((al) => (
                    <div key={al.id} className="p-2 rounded bg-light-surface-container-low border border-light-outline-variant">
                      <p className="font-mono text-mono-sm text-light-on-surface">
                        {al.action} ({al.outcome}) — {al.actor}
                      </p>
                      <p className="text-light-on-surface-variant">{al.detail}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* CREATE / EDIT SUBSCRIPTION PRODUCT MODAL */}
      {productModalOpen && (
        <div className="fixed inset-0 z-50 bg-light-scrim/40 flex items-center justify-center p-gutter-md">
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-headline text-headline-sm text-light-on-surface">
                {editingProductId ? 'Edit Subscription Product' : 'Create Authorised Subscription Plan'}
              </h3>
              <button
                type="button"
                onClick={() => setProductModalOpen(false)}
                className="p-1.5 rounded border border-light-outline-variant text-light-on-surface cursor-pointer"
              >
                Close
              </button>
            </div>
            <form onSubmit={handleSaveProduct} className="space-y-3 font-body text-body-sm">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="font-label text-label-sm block mb-1">Product Name *</span>
                  <input
                    required
                    type="text"
                    value={pTitle}
                    onChange={(e) => setPTitle(e.target.value)}
                    placeholder="e.g. Canva Pro — 12 Months Authorised"
                    className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                  />
                </label>
                <label className="block">
                  <span className="font-label text-label-sm block mb-1">Brand</span>
                  <input
                    type="text"
                    value={pBrand}
                    onChange={(e) => setPBrand(e.target.value)}
                    placeholder="Canva / CapCut / Netflix"
                    className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                  />
                </label>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="font-label text-label-sm block mb-1">Category</span>
                  <select
                    value={pCategory}
                    onChange={(e) => setPCategory(e.target.value as SubProductCategory)}
                    className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                  >
                    {SUB_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="font-label text-label-sm block mb-1">Authorised Supplier</span>
                  <select
                    value={pSupplierId}
                    onChange={(e) => setPSupplierId(e.target.value)}
                    className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                  >
                    {(overview?.suppliers || []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.isSandboxMock ? 'Sandbox' : 'Live REST'})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="block">
                <span className="font-label text-label-sm block mb-1">Description</span>
                <textarea
                  rows={2}
                  value={pDescription}
                  onChange={(e) => setPDescription(e.target.value)}
                  className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                />
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <label className="block">
                  <span className="font-label text-label-sm block mb-1">Duration Days</span>
                  <input
                    type="number"
                    min="1"
                    max="3650"
                    value={pDurationDays}
                    onChange={(e) => setPDurationDays(e.target.value)}
                    className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                  />
                </label>
                <label className="block">
                  <span className="font-label text-label-sm block mb-1">Duration Label</span>
                  <input
                    type="text"
                    value={pDurationLabel}
                    onChange={(e) => setPDurationLabel(e.target.value)}
                    className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                  />
                </label>
                <label className="block">
                  <span className="font-label text-label-sm block mb-1">Selling Price (USD)</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={pSellingPrice}
                    onChange={(e) => setPSellingPrice(e.target.value)}
                    className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                  />
                </label>
                <label className="block">
                  <span className="font-label text-label-sm block mb-1">Supplier Cost (USD)</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={pSupplierCost}
                    onChange={(e) => setPSupplierCost(e.target.value)}
                    className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                  />
                </label>
              </div>
              <div className="p-2.5 rounded border border-light-primary bg-light-surface-container-low flex items-center justify-between">
                <span>Estimated Unit Profit (Before Gateway Fees):</span>
                <strong className={estPreviewProfit >= 0 ? 'text-light-primary' : 'text-light-error'}>
                  ${estPreviewProfit.toFixed(2)}
                </strong>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block">
                  <span className="font-label text-label-sm block mb-1">Fulfilment Method</span>
                  <select
                    value={pFulfilmentMethod}
                    onChange={(e) => setPFulfilmentMethod(e.target.value as SubFulfilmentMethod)}
                    className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                  >
                    <option value="api_activation">Authorised Partner API Activation</option>
                    <option value="email_invite">Official Seat Email Invite</option>
                    <option value="partner_voucher">Authorised Partner Voucher</option>
                    <option value="account_upgrade">Direct Account Upgrade</option>
                  </select>
                </label>
                <label className="block">
                  <span className="font-label text-label-sm block mb-1">Availability</span>
                  <select
                    value={pAvailability}
                    onChange={(e) =>
                      setPAvailability(e.target.value as 'available' | 'paused' | 'out_of_stock')
                    }
                    className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                  >
                    <option value="available">Available</option>
                    <option value="paused">Paused</option>
                    <option value="out_of_stock">Out of Stock</option>
                  </select>
                </label>
                <label className="block">
                  <span className="font-label text-label-sm block mb-1">Supplier SKU</span>
                  <input
                    type="text"
                    value={pSku}
                    onChange={(e) => setPSku(e.target.value)}
                    className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                  />
                </label>
              </div>
              <label className="block">
                <span className="font-label text-label-sm block mb-1">Subscription Terms</span>
                <input
                  type="text"
                  value={pTermsSummary}
                  onChange={(e) => setPTermsSummary(e.target.value)}
                  className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                />
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pRenewalSupported}
                    onChange={(e) => setPRenewalSupported(e.target.checked)}
                  />
                  <span>Renewal Supported</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pAutoRenewEligible}
                    onChange={(e) => setPAutoRenewEligible(e.target.checked)}
                  />
                  <span>Auto-Renew Eligible</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pCancellationSupported}
                    onChange={(e) => setPCancellationSupported(e.target.checked)}
                  />
                  <span>Cancellable</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pPublished}
                    onChange={(e) => setPPublished(e.target.checked)}
                  />
                  <span>Publish to Store</span>
                </label>
              </div>
              <label className="flex items-start gap-2 p-2.5 rounded border border-light-outline-variant bg-light-surface-container-low cursor-pointer">
                <input
                  type="checkbox"
                  checked={pAuthorisedConfirmed}
                  onChange={(e) => setPAuthorisedConfirmed(e.target.checked)}
                />
                <span>
                  <strong>Authorised Supply Confirmation (Required to Publish):</strong> I confirm OGS Market holds commercial authorisation to resell this plan and no stolen, shared, or compromised logins are used.
                </span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setProductModalOpen(false)}
                  className="px-4 py-2 rounded border border-light-outline-variant cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingProduct}
                  className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer disabled:opacity-50"
                >
                  {savingProduct ? 'Saving...' : 'Save Subscription Plan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SUPPLIER REGISTER / EDIT MODAL */}
      {supplierModalOpen && (
        <div className="fixed inset-0 z-50 bg-light-scrim/40 flex items-center justify-center p-gutter-md">
          <div className="w-full max-w-lg rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md shadow-xl">
            <h3 className="font-headline text-headline-sm text-light-on-surface">
              {sEditId ? 'Edit Subscription Supplier' : 'Register Authorised Subscription Supplier'}
            </h3>
            <form onSubmit={handleSaveSupplier} className="space-y-3 font-body text-body-sm">
              <label className="block">
                <span className="font-label text-label-sm block mb-1">Supplier Name *</span>
                <input
                  required
                  type="text"
                  value={sName}
                  onChange={(e) => setSName(e.target.value)}
                  className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="font-label text-label-sm block mb-1">Adapter Mode</span>
                  <select
                    value={sAdapter}
                    onChange={(e) =>
                      setSAdapter(e.target.value as 'sandbox_mock' | 'rest_json')
                    }
                    className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                  >
                    <option value="sandbox_mock">Sandbox Simulation</option>
                    <option value="rest_json">Authorised Partner REST JSON</option>
                  </select>
                </label>
                <label className="block">
                  <span className="font-label text-label-sm block mb-1">API Base URL</span>
                  <input
                    type="text"
                    value={sUrl}
                    onChange={(e) => setSUrl(e.target.value)}
                    placeholder="https://api.partner.example/v1"
                    className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                  />
                </label>
              </div>
              <label className="block">
                <span className="font-label text-label-sm block mb-1">Commercial Authorisation Note</span>
                <textarea
                  rows={2}
                  value={sAuthNote}
                  onChange={(e) => setSAuthNote(e.target.value)}
                  className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                />
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sAuthorised}
                  onChange={(e) => setSAuthorised(e.target.checked)}
                />
                <span>Commercial resale agreement verified</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sActive}
                  onChange={(e) => setSActive(e.target.checked)}
                />
                <span>Activate supplier for storefront catalog</span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setSupplierModalOpen(false)}
                  className="px-4 py-2 rounded border border-light-outline-variant cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingSupplier}
                  className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer disabled:opacity-50"
                >
                  {savingSupplier ? 'Saving...' : 'Save Supplier'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* WRITE-ONLY CREDENTIALS MODAL */}
      {credModalSup && (
        <div className="fixed inset-0 z-50 bg-light-scrim/40 flex items-center justify-center p-gutter-md">
          <div className="w-full max-w-md rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md shadow-xl">
            <h3 className="font-headline text-headline-sm text-light-on-surface">
              Server Credentials — {credModalSup.name}
            </h3>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              The single <span className="font-mono text-mono-sm">SUBSCRIPTION_SUPPLIER_PARTNER_KEY</span> secret from Settings &rarr; Secrets is automatically reused on the server. Leave fields blank unless supplying an optional per-supplier override or separate webhook signing secret.
            </p>
            <form onSubmit={handleSaveCredentials} className="space-y-3 font-body text-body-sm">
              <label className="block">
                <span className="font-label text-label-sm block mb-1">
                  Supplier API Key (Optional Override)
                </span>
                <input
                  type="password"
                  value={credKey}
                  onChange={(e) => setCredKey(e.target.value)}
                  placeholder={credModalSup.hasApiKey ? credModalSup.maskedApiKey : 'Reuses SUBSCRIPTION_SUPPLIER_PARTNER_KEY if set'}
                  className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                />
              </label>
              <label className="block">
                <span className="font-label text-label-sm block mb-1">
                  HMAC-SHA256 Webhook Secret (Optional)
                </span>
                <input
                  type="password"
                  value={credWebhook}
                  onChange={(e) => setCredWebhook(e.target.value)}
                  placeholder={
                    credModalSup.hasWebhookSecret
                      ? 'Configured on Server (Separate from API Key)'
                      : 'Optional — only if supplier provides a distinct webhook secret'
                  }
                  className="w-full rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                />
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCredModalSup(null)}
                  className="px-4 py-2 rounded border border-light-outline-variant cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingCreds}
                  className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer disabled:opacity-50"
                >
                  {savingCreds ? 'Storing...' : 'Store Credentials'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* RECORD INSPECTION MODAL */}
      {inspectRecord && (
        <div className="fixed inset-0 z-50 bg-light-scrim/40 flex items-center justify-center p-gutter-md">
          <div className="w-full max-w-xl max-h-[85vh] overflow-y-auto rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-headline text-headline-sm text-light-on-surface">
                {inspectRecord.productTitle}
              </h3>
              <button
                type="button"
                onClick={() => setInspectRecord(null)}
                className="px-3 py-1 rounded border border-light-outline-variant cursor-pointer"
              >
                Close
              </button>
            </div>
            <dl className="grid grid-cols-2 gap-2 font-body text-body-sm p-3 rounded bg-light-surface-container-low border border-light-outline-variant">
              <div>
                <dt className="text-light-on-surface-variant">Subscription ID</dt>
                <dd className="font-mono text-mono-sm">{inspectRecord.subscriptionId}</dd>
              </div>
              <div>
                <dt className="text-light-on-surface-variant">Order / Payment Ref</dt>
                <dd className="font-mono text-mono-sm">
                  {inspectRecord.orderRef} • {inspectRecord.txRef}
                </dd>
              </div>
              <div>
                <dt className="text-light-on-surface-variant">Customer Email</dt>
                <dd>{inspectRecord.customerEmail}</dd>
              </div>
              <div>
                <dt className="text-light-on-surface-variant">Supplier TX Ref</dt>
                <dd className="font-mono text-mono-sm">{inspectRecord.supplierTxRef || 'Pending'}</dd>
              </div>
              <div>
                <dt className="text-light-on-surface-variant">Revenue vs Cost</dt>
                <dd>
                  ${inspectRecord.confirmedRevenueUsd.toFixed(2)} rev / $
                  {inspectRecord.supplierCostUsd.toFixed(2)} cost
                </dd>
              </div>
              <div>
                <dt className="text-light-on-surface-variant">Expiration</dt>
                <dd>{inspectRecord.expirationDate ? inspectRecord.expirationDate.slice(0, 10) : 'N/A'}</dd>
              </div>
            </dl>
            {inspectRecord.activationInstruction && (
              <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low font-body text-body-sm">
                <strong>Activation Guidance:</strong> {inspectRecord.activationInstruction}
              </div>
            )}
            <div className="space-y-1.5">
              <h4 className="font-title text-title-sm text-light-on-surface">
                Customer Notification Timeline ({inspectRecord.notifications.length})
              </h4>
              {inspectRecord.notifications.map((n) => (
                <div
                  key={n.id}
                  className="p-2 rounded border border-light-outline-variant bg-light-surface-container-low font-body text-body-sm"
                >
                  <p className="font-semibold">
                    {n.title} <span className="text-light-primary">({n.emailStatus})</span>
                    {n.whatsappStatus ? (
                      <span className="text-light-on-surface-variant font-normal">
                        {' '}• WhatsApp: {n.whatsappStatus.replace(/_/g, ' ')}
                      </span>
                    ) : null}
                  </p>
                  <p className="text-light-on-surface-variant">{n.detail || n.message || ''}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
