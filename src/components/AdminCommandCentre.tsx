import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ProductItem } from '../data/catalog';

type CommandSubTab =
  | 'overview'
  | 'notifications'
  | 'approvals'
  | 'assistant'
  | 'reports'
  | 'audit'
  | 'emergency';

interface WidgetPref {
  id: string;
  label: string;
  visible: boolean;
  order: number;
}

interface CommandOverviewResponse {
  generatedAt: string;
  paymentEnvironmentMode: string;
  dataFreshness: {
    realTime: string[];
    cachedOrExternalLimited: string[];
    disclosure: string;
  };
  widgets: WidgetPref[];
  kpis: {
    todaysSalesUsd: number;
    todaysVerifiedOrdersCount: number;
    weeklyVerifiedSalesUsd: number;
    monthlyVerifiedSalesUsd: number;
    totalVerifiedRevenueUsd: number;
    totalRefundedUsd: number;
    pendingPaymentsCount: number;
    failedPaymentsCount: number;
    activeOrdersCount: number;
    ordersAwaitingFulfilmentCount: number;
    delayedDeliveriesCount: number;
    digitalDeliveriesActiveCount: number;
    digitalDeliveriesFailedCount: number;
    activeSubscriptionsCount: number;
    failedSubscriptionActivationsCount: number;
    refundRequestsFromDisputesCount: number;
    supportTicketsOpenCount: number;
    escalatedComplaintsCount: number;
    fraudOpenCasesCount: number;
    fraudOpenAppealsCount: number;
    pendingApprovalsCount: number;
    unreadNotificationsCount: number;
    criticalAlertsCount: number;
  };
  health: {
    supplier: {
      total: number;
      active: number;
      liveConnected: number;
      sandboxConnected: number;
      failedOrders: number;
      unacknowledgedAlerts: number;
      summaryLine: string;
    };
    website: {
      uptimeSeconds: number;
      errorRatePct: number;
      latencyP95Ms: number;
      memoryHeapMb: number;
      totalRequests: number;
      openCircuits: number;
      activeInfraAlerts: string[];
    };
    automation: {
      activeWorkflows: number;
      failedWorkflows: number;
      failureQueueCount: number;
    };
    auditIntegrity: {
      intact: boolean;
      totalEntries: number;
      brokenAtSeq: number | null;
    };
  };
  marketing: {
    totalAdSpendUsd: number;
    verifiedRevenueUsd: number;
    organicTrafficEvents: number;
    paidTrafficEvents: number;
    referralsQualified: number;
    referralsBlocked: number;
  };
  recentTransactions: Array<{
    txRef: string;
    orderRef: string;
    providerName: string;
    status: string;
    verifiedByServer: boolean;
    totalUsd: number;
    currency: string;
    createdAt: string;
  }>;
  recentOrders: Array<{
    orderRef: string;
    trackingStage: string;
    supplierName: string;
    paymentVerified: boolean;
    lastError?: string;
    updatedAt: string;
  }>;
  delayedDeliveries: Array<{
    orderRef: string;
    trackingStage: string;
    supplierName: string;
    createdAt: string;
  }>;
  upcomingRenewals: Array<{
    id: string;
    productTitle: string;
    status: string;
    expiresAt?: string;
    renewalSupported: boolean;
    orderRef: string;
  }>;
  notifications: Array<{
    id: string;
    timestamp: string;
    severity: 'critical' | 'high' | 'warning' | 'info';
    category: string;
    title: string;
    message: string;
    acknowledged: boolean;
    orderRef?: string;
    txRef?: string;
    ticketRef?: string;
  }>;
  ownerApprovals: Array<{
    id: string;
    actionType: string;
    title: string;
    reason: string;
    relatedRecord: string;
    expectedImpact: string;
    evidence: string[];
    requestedBy: string;
    requestedAt: string;
    status: 'pending' | 'approved' | 'rejected';
    decidedBy?: string;
    decidedAt?: string;
    decisionNote?: string;
    executionStatus?: string;
  }>;
  aiProposals: Array<{
    id: string;
    title: string;
    actionType: string;
    rationale: string;
    targetRef: string;
    proposedAt: string;
    status: string;
  }>;
  ownerTasks: Array<{
    id: string;
    priority: 'critical' | 'high' | 'medium';
    title: string;
    targetTab: string;
  }>;
  auditHistory: Array<{
    id: string;
    timestamp: string;
    source: 'security' | 'governance' | 'emergency' | 'payment';
    severity: string;
    actor: string;
    action: string;
    detail: string;
  }>;
  emergency: {
    ordersPaused: boolean;
    ordersPausedReason: string;
    maintenanceNoticeEnabled: boolean;
    maintenanceNoticeMessage: string;
    disabledPaymentMethods: string[];
    pausedSupplierIds: string[];
    disabledCategories: string[];
    unavailableProductIds: string[];
    updatedAt: string;
    updatedBy: string;
    history: Array<{
      id: string;
      timestamp: string;
      actor: string;
      control: string;
      action: string;
      reason: string;
      detail: string;
    }>;
  };
}

interface AssistantAnswer {
  question: string;
  answer: string;
  aiMode: string;
  generatedAt: string;
  facts: string[];
  evidence: Array<{ label: string; value: string; timestamp: string }>;
  unavailableData: string[];
  factVsEstimateNote: string;
  suggestedApprovalDraft?: {
    actionType: string;
    title: string;
    reason: string;
    relatedRecord: string;
    expectedImpact: string;
  } | null;
}

interface ReportData {
  reportType: string;
  title: string;
  generatedAt: string;
  rows: Array<{ metric: string; value: string }>;
  disclaimer: string;
}

const OWNER_QUICK_QUESTIONS = [
  'How much verified revenue did we generate today?',
  'Which orders need attention?',
  'Are any suppliers experiencing problems?',
  'Which customers have unresolved complaints?',
  'Are any subscription activations failing?',
  'What are the biggest operational risks?',
  'Prepare my weekly business report.',
  'Show me the latest payment failures.',
];

const REPORT_OPTIONS = [
  { id: 'daily_summary', label: 'Daily Business Summary' },
  { id: 'weekly_performance', label: 'Weekly Performance (7d)' },
  { id: 'monthly_financial', label: 'Monthly Financial (30d)' },
  { id: 'supplier_performance', label: 'Supplier Performance' },
  { id: 'customer_support', label: 'Customer Support' },
  { id: 'security_summary', label: 'Security & Audit' },
  { id: 'marketing_summary', label: 'Marketing Performance' },
  { id: 'operational_risk', label: 'Operational Risk Summary' },
];

export function AdminCommandCentre({
  adminFetch,
  openStepUpModal,
  onNavigateTab,
  showToast,
  suppliers,
  categories,
  products,
  clientPendingRefundCount,
}: {
  adminFetch: (input: string, init?: RequestInit) => Promise<Response>;
  openStepUpModal: (retryFn: () => Promise<void>) => Promise<void>;
  onNavigateTab: (tab: string) => void;
  showToast: (msg: string) => void;
  suppliers: Array<{ id: string; name: string; active: boolean }>;
  categories: string[];
  products: ProductItem[];
  clientPendingRefundCount: number;
}) {
  const [subTab, setSubTab] = useState<CommandSubTab>('overview');
  const [data, setData] = useState<CommandOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Widget customization
  const [editingWidgets, setEditingWidgets] = useState(false);

  // Notification filters
  const [notifFilterCat, setNotifFilterCat] = useState('all');
  const [notifFilterState, setNotifFilterState] = useState<'all' | 'unread' | 'read'>('all');

  // Approval creation & decision state
  const [newApprType, setNewApprType] = useState('refund_approval');
  const [newApprTitle, setNewApprTitle] = useState('');
  const [newApprRef, setNewApprRef] = useState('');
  const [newApprReason, setNewApprReason] = useState('');
  const [newApprImpact, setNewApprImpact] = useState('');
  const [confirmChecks, setConfirmChecks] = useState<Record<string, boolean>>({});
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});

  // AI Owner Assistant state
  const [question, setQuestion] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiHistory, setAiHistory] = useState<AssistantAnswer[]>([]);

  // Reports state
  const [selectedReport, setSelectedReport] = useState('daily_summary');
  const [reportData, setReportData] = useState<ReportData | null>(null);
  const [reportBusy, setReportBusy] = useState(false);

  // Audit filter
  const [auditSourceFilter, setAuditSourceFilter] = useState('all');

  // Emergency controls
  const [emControlReason, setEmControlReason] = useState('');
  const [emNoticeMsg, setEmNoticeMsg] = useState('');
  const [emConfirm, setEmConfirm] = useState(false);
  const [emSelectedCat, setEmSelectedCat] = useState('');
  const [emSelectedProd, setEmSelectedProd] = useState('');
  const [emBusy, setEmBusy] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await adminFetch('/api/admin/command-centre/overview');
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        setError(j.error || 'Could not load command centre data.');
        return;
      }
      const json = (await res.json()) as CommandOverviewResponse;
      setData(json);
    } catch {
      setError('Network error while loading command centre.');
    } finally {
      setLoading(false);
    }
  }, [adminFetch]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const orderedWidgets = useMemo(() => {
    if (!data?.widgets) return [];
    return [...data.widgets].sort((a, b) => a.order - b.order);
  }, [data?.widgets]);

  const isWidgetVisible = (id: string) => {
    const found = orderedWidgets.find((w) => w.id === id);
    return found ? found.visible : true;
  };

  async function saveWidgetPrefs(next: WidgetPref[]) {
    const res = await adminFetch('/api/admin/command-centre/widgets', {
      method: 'PUT',
      body: JSON.stringify({ widgets: next }),
    });
    if (!res.ok) {
      showToast('Could not save widget layout.');
      return;
    }
    const json = (await res.json()) as { widgets: WidgetPref[] };
    setData((prev) => (prev ? { ...prev, widgets: json.widgets } : prev));
    showToast('Dashboard widget layout saved.');
  }

  function moveWidget(idx: number, dir: -1 | 1) {
    const list = [...orderedWidgets];
    const target = idx + dir;
    if (target < 0 || target >= list.length) return;
    const temp = list[idx];
    list[idx] = list[target];
    list[target] = temp;
    saveWidgetPrefs(list.map((w, i) => ({ ...w, order: i })));
  }

  function toggleWidget(id: string) {
    const next = orderedWidgets.map((w) => (w.id === id ? { ...w, visible: !w.visible } : w));
    saveWidgetPrefs(next);
  }

  async function handleAckNotif(id: string) {
    const res = await adminFetch(`/api/admin/ai/notifications/${encodeURIComponent(id)}/ack`, { method: 'POST' });
    if (res.ok) {
      showToast('Notification marked read.');
      loadOverview();
    }
  }

  async function handleMarkAllRead() {
    const res = await adminFetch('/api/admin/command-centre/notifications/read-all', { method: 'POST' });
    if (res.ok) {
      showToast('All notifications marked read.');
      loadOverview();
    }
  }

  async function handleCreateApproval(draft?: {
    actionType: string;
    title: string;
    reason: string;
    relatedRecord: string;
    expectedImpact: string;
  }) {
    const payload = draft || {
      actionType: newApprType,
      title: newApprTitle,
      relatedRecord: newApprRef,
      reason: newApprReason,
      expectedImpact: newApprImpact,
    };
    const res = await adminFetch('/api/admin/command-centre/approvals', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok) {
      showToast(json.error || 'Could not queue approval request.');
      return;
    }
    showToast('Added to Owner Approval Queue.');
    if (!draft) {
      setNewApprTitle('');
      setNewApprRef('');
      setNewApprReason('');
      setNewApprImpact('');
    }
    setSubTab('approvals');
    loadOverview();
  }

  async function handleDecideApproval(id: string, decision: 'approve' | 'reject') {
    const explicitConfirmation = Boolean(confirmChecks[id]);
    if (decision === 'approve' && !explicitConfirmation) {
      showToast('Tick the explicit confirmation box before approving.');
      return;
    }
    const res = await adminFetch(`/api/admin/command-centre/approvals/${encodeURIComponent(id)}/decide`, {
      method: 'POST',
      body: JSON.stringify({
        decision,
        explicitConfirmation,
        decisionNote: decisionNotes[id] || '',
      }),
    });
    const json = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
    if (res.status === 403 && json.code === 'STEP_UP_REQUIRED') {
      await openStepUpModal(() => handleDecideApproval(id, decision));
      return;
    }
    if (!res.ok) {
      showToast(json.error || 'Decision failed.');
      return;
    }
    showToast(`Approval request ${decision === 'approve' ? 'approved' : 'rejected'} and audited.`);
    loadOverview();
  }

  async function handleAskAssistant(qOverride?: string) {
    const q = (qOverride ?? question).trim();
    if (!q || aiBusy) return;
    setAiBusy(true);
    try {
      const res = await adminFetch('/api/admin/command-centre/assistant', {
        method: 'POST',
        body: JSON.stringify({ question: q }),
      });
      const json = (await res.json().catch(() => ({}))) as AssistantAnswer & { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        showToast(json.error || 'Owner assistant could not answer right now.');
        return;
      }
      setAiHistory((prev) => [json, ...prev]);
      if (!qOverride) setQuestion('');
    } finally {
      setAiBusy(false);
    }
  }

  async function handleLoadReport(type: string) {
    setSelectedReport(type);
    setReportBusy(true);
    try {
      const res = await adminFetch(`/api/admin/command-centre/reports/${encodeURIComponent(type)}`);
      if (res.ok) {
        setReportData((await res.json()) as ReportData);
      } else {
        showToast('Could not generate report.');
      }
    } finally {
      setReportBusy(false);
    }
  }

  async function handleDownloadCsv(type: string) {
    const res = await adminFetch(`/api/admin/command-centre/reports/${encodeURIComponent(type)}?format=csv`);
    if (!res.ok) {
      showToast('CSV export failed.');
      return;
    }
    const text = await res.text();
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ogs-owner-${type}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('Report CSV exported.');
  }

  async function handleEmergencyControl(payload: {
    control: 'orders_paused' | 'maintenance_notice' | 'payment_method' | 'supplier_pause' | 'category_disable' | 'product_unavailable';
    enabled: boolean;
    targetId?: string;
    message?: string;
  }) {
    if (!emConfirm) {
      showToast('Tick the explicit confirmation box before changing emergency controls.');
      return;
    }
    if (emControlReason.trim().length < 6) {
      showToast('Enter at least 6 characters explaining the reason for the audit log.');
      return;
    }
    setEmBusy(true);
    try {
      const res = await adminFetch('/api/admin/command-centre/emergency', {
        method: 'POST',
        body: JSON.stringify({
          ...payload,
          reason: emControlReason.trim(),
          explicitConfirmation: true,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { code?: string; error?: string; detail?: string };
      if (res.status === 403 && json.code === 'STEP_UP_REQUIRED') {
        await openStepUpModal(() => handleEmergencyControl(payload));
        return;
      }
      if (!res.ok) {
        showToast(json.error || 'Emergency control update failed.');
        return;
      }
      showToast(json.detail || 'Emergency control updated and logged.');
      setEmConfirm(false);
      setEmControlReason('');
      loadOverview();
    } finally {
      setEmBusy(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg text-light-on-surface-variant font-body text-body-md">
        Loading unified Super Admin Command Centre from live server records...
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-lg border border-light-error bg-light-error-container p-gutter-lg space-y-2">
        <p className="font-title text-title-md text-light-on-error-container">
          Unable to load Command Centre
        </p>
        <p className="font-body text-body-sm text-light-on-error-container">{error}</p>
        <button
          type="button"
          onClick={loadOverview}
          className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  const filteredNotifs = data.notifications.filter((n) => {
    if (notifFilterCat !== 'all' && n.category !== notifFilterCat) return false;
    if (notifFilterState === 'unread' && n.acknowledged) return false;
    if (notifFilterState === 'read' && !n.acknowledged) return false;
    return true;
  });

  const filteredAudit = data.auditHistory.filter((a) =>
    auditSourceFilter === 'all' ? true : a.source === auditSourceFilter,
  );

  return (
    <section className="space-y-gutter-md">
      {/* Active Emergency Banner */}
      {(data.emergency.ordersPaused || data.emergency.maintenanceNoticeEnabled) && (
        <div className="rounded-lg border border-light-error bg-light-error-container text-light-on-error-container p-gutter-md flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <p className="font-title text-title-sm">Emergency Controls Active</p>
            <p className="font-body text-body-sm">
              {data.emergency.ordersPaused ? 'New orders are PAUSED. ' : ''}
              {data.emergency.maintenanceNoticeEnabled
                ? `Maintenance notice ON: "${data.emergency.maintenanceNoticeMessage}"`
                : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setSubTab('emergency')}
            className="px-3 py-1.5 rounded bg-light-error text-light-on-error font-label text-label-sm cursor-pointer"
          >
            Manage Controls
          </button>
        </div>
      )}

      {/* Command Centre Header & Mobile-friendly Sub-Tab Bar */}
      <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-headline text-title-lg text-light-on-surface">
              Single-Owner Command Centre
            </h2>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Live server data • Mode: <span className="font-semibold text-light-primary uppercase">{data.paymentEnvironmentMode}</span> • Updated {new Date(data.generatedAt).toLocaleTimeString()}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {subTab === 'overview' && (
              <button
                type="button"
                onClick={() => setEditingWidgets((v) => !v)}
                className="px-3 py-1.5 rounded border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:border-light-primary cursor-pointer"
              >
                {editingWidgets ? 'Done Customising' : 'Customise Widgets'}
              </button>
            )}
            <button
              type="button"
              onClick={loadOverview}
              className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-light-primary-container cursor-pointer"
            >
              Refresh Live Data
            </button>
          </div>
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {[
            { id: 'overview', label: 'Overview', badge: 0 },
            { id: 'notifications', label: 'Inbox', badge: data.kpis.unreadNotificationsCount },
            { id: 'approvals', label: 'Approvals', badge: data.kpis.pendingApprovalsCount + clientPendingRefundCount },
            { id: 'assistant', label: 'AI Assistant', badge: 0 },
            { id: 'reports', label: 'Reports', badge: 0 },
            { id: 'audit', label: 'Audit History', badge: 0 },
            { id: 'emergency', label: 'Emergency Controls', badge: data.emergency.ordersPaused ? 1 : 0 },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setSubTab(tab.id as CommandSubTab);
                if (tab.id === 'reports' && !reportData) handleLoadReport(selectedReport);
              }}
              className={`shrink-0 px-3 py-1.5 rounded font-label text-label-md flex items-center gap-1.5 cursor-pointer transition-colors ${
                subTab === tab.id
                  ? 'bg-light-primary text-light-on-primary'
                  : 'bg-light-surface-container-low text-light-on-surface-variant hover:text-light-primary'
              }`}
            >
              <span>{tab.label}</span>
              {tab.badge > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-light-error text-light-on-error text-[10px] leading-none tabular-nums">
                  {tab.badge}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* 1. OVERVIEW */}
      {subTab === 'overview' && (
        <div className="space-y-gutter-md">
          {editingWidgets && (
            <div className="rounded-lg border border-light-primary bg-light-surface p-gutter-md space-y-2">
              <p className="font-title text-title-sm text-light-on-surface">
                Customise Widget Order &amp; Visibility
              </p>
              <div className="space-y-1.5">
                {orderedWidgets.map((w, idx) => (
                  <div
                    key={w.id}
                    className="flex flex-wrap items-center justify-between gap-2 p-2 rounded border border-light-outline-variant bg-light-surface-container-low"
                  >
                    <label className="flex items-center gap-2 font-body text-body-sm cursor-pointer">
                      <input
                        type="checkbox"
                        checked={w.visible}
                        onChange={() => toggleWidget(w.id)}
                      />
                      <span>{w.label}</span>
                    </label>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveWidget(idx, -1)}
                        className="px-2 py-0.5 rounded border border-light-outline-variant text-xs disabled:opacity-40 cursor-pointer"
                      >
                        Up
                      </button>
                      <button
                        type="button"
                        disabled={idx === orderedWidgets.length - 1}
                        onClick={() => moveWidget(idx, 1)}
                        className="px-2 py-0.5 rounded border border-light-outline-variant text-xs disabled:opacity-40 cursor-pointer"
                      >
                        Down
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {orderedWidgets.map((widget) => {
            if (!isWidgetVisible(widget.id)) return null;

            if (widget.id === 'kpis') {
              return (
                <div key={widget.id} className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-title text-title-md text-light-on-surface">Core Business KPIs</h3>
                    <span className="font-label text-label-sm text-light-primary">
                      Real-Time Server Records (Zero Hardcoded Figures)
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-sm">
                    {[
                      { label: "Today's Verified Sales", val: `$${data.kpis.todaysSalesUsd.toFixed(2)}`, sub: `${data.kpis.todaysVerifiedOrdersCount} verified orders (UTC)`, tone: 'text-light-primary' },
                      { label: 'Total Verified Revenue', val: `$${data.kpis.totalVerifiedRevenueUsd.toFixed(2)}`, sub: `Refunded: $${data.kpis.totalRefundedUsd.toFixed(2)}`, tone: 'text-light-on-surface' },
                      { label: 'Pending / Failed Payments', val: `${data.kpis.pendingPaymentsCount} / ${data.kpis.failedPaymentsCount}`, sub: `${data.kpis.refundRequestsFromDisputesCount} open disputes`, tone: data.kpis.failedPaymentsCount > 0 ? 'text-light-error' : 'text-light-on-surface' },
                      { label: 'Orders & Fulfilment', val: `${data.kpis.activeOrdersCount} Active`, sub: `${data.kpis.ordersAwaitingFulfilmentCount} awaiting • ${data.kpis.delayedDeliveriesCount} delayed`, tone: data.kpis.delayedDeliveriesCount > 0 ? 'text-warning' : 'text-light-on-surface' },
                      { label: 'Digital Deliveries', val: `${data.kpis.digitalDeliveriesActiveCount} Active`, sub: `${data.kpis.digitalDeliveriesFailedCount} failed`, tone: 'text-light-on-surface' },
                      { label: 'Subscriptions', val: `${data.kpis.activeSubscriptionsCount} Active`, sub: `${data.kpis.failedSubscriptionActivationsCount} failed activations`, tone: data.kpis.failedSubscriptionActivationsCount > 0 ? 'text-light-error' : 'text-light-on-surface' },
                      { label: 'Support & Complaints', val: `${data.kpis.supportTicketsOpenCount} Open`, sub: `${data.kpis.escalatedComplaintsCount} escalated`, tone: data.kpis.escalatedComplaintsCount > 0 ? 'text-light-error' : 'text-light-on-surface' },
                      { label: 'Fraud & Approvals', val: `${data.kpis.fraudOpenCasesCount} Cases`, sub: `${data.kpis.pendingApprovalsCount + clientPendingRefundCount} approvals pending`, tone: data.kpis.fraudOpenCasesCount > 0 ? 'text-light-error' : 'text-light-primary' },
                    ].map((card) => (
                      <article key={card.label} className="rounded-md border border-light-outline-variant bg-light-surface p-gutter-md">
                        <p className="font-label text-label-sm text-light-on-surface-variant">{card.label}</p>
                        <p className={`font-headline text-headline-sm tabular-nums mt-1 ${card.tone}`}>{card.val}</p>
                        <p className="font-body text-body-sm text-light-on-surface-variant mt-1">{card.sub}</p>
                      </article>
                    ))}
                  </div>
                </div>
              );
            }

            if (widget.id === 'owner_tasks') {
              return (
                <div key={widget.id} className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
                  <h3 className="font-title text-title-md text-light-on-surface">Outstanding Owner Tasks</h3>
                  {data.ownerTasks.length === 0 ? (
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      No urgent owner actions pending across payments, suppliers, support, or governance.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {data.ownerTasks.map((t) => (
                        <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded border border-light-outline-variant bg-light-surface-container-low">
                          <span className="font-body text-body-sm text-light-on-surface">
                            <span className="font-label text-label-sm uppercase mr-2 text-light-error">{t.priority}</span>
                            {t.title}
                          </span>
                          <button
                            type="button"
                            onClick={() => (t.targetTab === 'approvals' ? setSubTab('approvals') : onNavigateTab(t.targetTab))}
                            className="font-label text-label-sm text-light-primary hover:underline cursor-pointer"
                          >
                            Open
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            }

            if (widget.id === 'operations_alerts') {
              const critical = data.notifications.filter((n) => !n.acknowledged).slice(0, 5);
              return (
                <div key={widget.id} className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="font-title text-title-md text-light-on-surface">Critical Alerts &amp; Operational Events</h3>
                    <button type="button" onClick={() => setSubTab('notifications')} className="font-label text-label-sm text-light-primary hover:underline cursor-pointer">
                      View Inbox ({data.kpis.unreadNotificationsCount})
                    </button>
                  </div>
                  {critical.length === 0 ? (
                    <p className="font-body text-body-sm text-light-on-surface-variant">No unacknowledged operational alerts.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {critical.map((n) => (
                        <div key={n.id} className="p-2.5 rounded border border-light-outline-variant bg-light-surface-container-low flex flex-wrap justify-between gap-2">
                          <div>
                            <p className="font-title text-title-sm text-light-on-surface">
                              <span className="uppercase text-xs text-light-error mr-1.5">[{n.severity}]</span>
                              {n.title}
                            </p>
                            <p className="font-body text-body-sm text-light-on-surface-variant">{n.message}</p>
                          </div>
                          <button type="button" onClick={() => handleAckNotif(n.id)} className="text-xs font-label text-light-primary hover:underline cursor-pointer self-start">
                            Mark Read
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            }

            if (widget.id === 'pending_approvals') {
              const pending = data.ownerApprovals.filter((a) => a.status === 'pending').slice(0, 4);
              return (
                <div key={widget.id} className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="font-title text-title-md text-light-on-surface">Pending Owner Approvals</h3>
                    <button type="button" onClick={() => setSubTab('approvals')} className="font-label text-label-sm text-light-primary hover:underline cursor-pointer">
                      Open Approval Centre
                    </button>
                  </div>
                  {pending.length === 0 && clientPendingRefundCount === 0 ? (
                    <p className="font-body text-body-sm text-light-on-surface-variant">No sensitive actions awaiting owner approval.</p>
                  ) : (
                    <div className="space-y-1.5 font-body text-body-sm">
                      {clientPendingRefundCount > 0 && (
                        <p className="p-2 rounded bg-warning-container text-on-warning-container">
                          {clientPendingRefundCount} refund request(s) pending in Refund Approvals tab.
                        </p>
                      )}
                      {pending.map((p) => (
                        <div key={p.id} className="p-2 rounded border border-light-outline-variant flex justify-between gap-2">
                          <span>{p.title} ({p.relatedRecord})</span>
                          <span className="font-mono text-xs text-light-on-surface-variant">{p.id}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            }

            if (widget.id === 'recent_transactions') {
              return (
                <div key={widget.id} className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
                  <h3 className="font-title text-title-md text-light-on-surface">Recent Transactions &amp; Activity</h3>
                  {data.recentTransactions.length === 0 ? (
                    <p className="font-body text-body-sm text-light-on-surface-variant">No payment transactions recorded yet.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left font-body text-body-sm">
                        <thead className="border-b border-light-outline-variant text-light-on-surface-variant font-label text-label-sm">
                          <tr>
                            <th className="py-2 pr-3">Reference</th>
                            <th className="py-2 pr-3">Provider</th>
                            <th className="py-2 pr-3">Status</th>
                            <th className="py-2 pr-3">USD Equiv</th>
                            <th className="py-2">Verified</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-light-outline-variant">
                          {data.recentTransactions.slice(0, 6).map((tx) => (
                            <tr key={tx.txRef}>
                              <td className="py-2 pr-3 font-mono text-xs">{tx.orderRef}</td>
                              <td className="py-2 pr-3">{tx.providerName}</td>
                              <td className="py-2 pr-3 uppercase text-xs">{tx.status}</td>
                              <td className="py-2 pr-3 tabular-nums">${tx.totalUsd.toFixed(2)}</td>
                              <td className="py-2 text-xs">{tx.verifiedByServer ? 'Yes' : 'No'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            }

            if (widget.id === 'upcoming_renewals') {
              return (
                <div key={widget.id} className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
                  <h3 className="font-title text-title-md text-light-on-surface">Upcoming Subscription Renewals (≤14 Days)</h3>
                  {data.upcomingRenewals.length === 0 ? (
                    <p className="font-body text-body-sm text-light-on-surface-variant">No renewals due within the next 14 days.</p>
                  ) : (
                    <div className="space-y-1.5 font-body text-body-sm">
                      {data.upcomingRenewals.map((r) => (
                        <div key={r.id} className="flex justify-between gap-2 p-2 rounded border border-light-outline-variant">
                          <span>{r.productTitle} ({r.orderRef})</span>
                          <span className="font-mono text-xs">{r.expiresAt ? new Date(r.expiresAt).toLocaleDateString() : 'N/A'}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            }

            if (widget.id === 'supplier_website_health') {
              return (
                <div key={widget.id} className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
                  <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-1">
                    <h3 className="font-title text-title-md text-light-on-surface">Supplier Health</h3>
                    <p className="font-body text-body-sm text-light-on-surface-variant">{data.health.supplier.summaryLine}</p>
                    <p className="font-label text-label-sm text-light-primary">
                      {data.health.supplier.liveConnected} Live • {data.health.supplier.sandboxConnected} Sandbox • {data.health.supplier.failedOrders} Failed Dispatches
                    </p>
                  </div>
                  <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-1">
                    <h3 className="font-title text-title-md text-light-on-surface">Website &amp; Infrastructure Health</h3>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      5xx Error Rate: {data.health.website.errorRatePct}% • p95 Latency: {data.health.website.latencyP95Ms}ms • Heap: {data.health.website.memoryHeapMb}MB
                    </p>
                    <p className="font-label text-label-sm text-light-primary">
                      Audit Chain: {data.health.auditIntegrity.intact ? 'INTACT' : 'BROKEN'} ({data.health.auditIntegrity.totalEntries} entries) • {data.health.website.openCircuits} Open Circuits
                    </p>
                  </div>
                </div>
              );
            }

            if (widget.id === 'marketing_analytics') {
              return (
                <div key={widget.id} className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-title text-title-md text-light-on-surface">Marketing &amp; Analytics Snapshot</h3>
                    <span className="font-label text-label-sm text-light-on-surface-variant">Cached / Ephemeral Event Store</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-body text-body-sm">
                    <div><span className="text-light-on-surface-variant block text-xs">Ad Spend</span><span className="font-semibold tabular-nums">${data.marketing.totalAdSpendUsd.toFixed(2)}</span></div>
                    <div><span className="text-light-on-surface-variant block text-xs">Attributed Rev</span><span className="font-semibold tabular-nums">${data.marketing.verifiedRevenueUsd.toFixed(2)}</span></div>
                    <div><span className="text-light-on-surface-variant block text-xs">Organic / Paid Events</span><span className="font-semibold tabular-nums">{data.marketing.organicTrafficEvents} / {data.marketing.paidTrafficEvents}</span></div>
                    <div><span className="text-light-on-surface-variant block text-xs">Referrals OK / Blocked</span><span className="font-semibold tabular-nums">{data.marketing.referralsQualified} / {data.marketing.referralsBlocked}</span></div>
                  </div>
                  <p className="font-body text-xs text-light-on-surface-variant">{data.dataFreshness.disclosure}</p>
                </div>
              );
            }

            return null;
          })}
        </div>
      )}

      {/* 2. CENTRAL NOTIFICATION INBOX */}
      {subTab === 'notifications' && (
        <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-title text-title-lg text-light-on-surface">Central Notification Inbox</h3>
              <p className="font-body text-body-sm text-light-on-surface-variant">Real operational events only. No synthetic alerts are generated.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <select value={notifFilterCat} onChange={(e) => setNotifFilterCat(e.target.value)} className="h-9 rounded border border-light-outline-variant px-2 font-label text-label-sm">
                <option value="all">All Categories</option>
                <option value="payment">Payment</option>
                <option value="supplier">Supplier</option>
                <option value="subscription">Subscription</option>
                <option value="digital">Digital</option>
                <option value="complaint">Complaints</option>
                <option value="security">Security</option>
                <option value="approval">Approvals</option>
                <option value="system">System</option>
              </select>
              <select value={notifFilterState} onChange={(e) => setNotifFilterState(e.target.value as 'all' | 'unread' | 'read')} className="h-9 rounded border border-light-outline-variant px-2 font-label text-label-sm">
                <option value="all">All Status</option>
                <option value="unread">Unread Only</option>
                <option value="read">Read Only</option>
              </select>
              <button type="button" onClick={handleMarkAllRead} className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer">
                Mark All Read
              </button>
            </div>
          </div>
          {filteredNotifs.length === 0 ? (
            <p className="font-body text-body-sm text-light-on-surface-variant py-4">No notifications match the selected filters.</p>
          ) : (
            <div className="space-y-2">
              {filteredNotifs.map((n) => (
                <div key={n.id} className={`p-3 rounded border space-y-1 ${n.acknowledged ? 'border-light-outline-variant opacity-70' : 'border-light-primary bg-light-surface-container-low'}`}>
                  <div className="flex flex-wrap justify-between gap-2 text-xs font-label">
                    <span className="uppercase">{n.severity} • {n.category}</span>
                    <span className="font-mono">{new Date(n.timestamp).toLocaleString()}</span>
                  </div>
                  <p className="font-title text-title-sm text-light-on-surface">{n.title}</p>
                  <p className="font-body text-body-sm text-light-on-surface-variant">{n.message}</p>
                  {!n.acknowledged && (
                    <button type="button" onClick={() => handleAckNotif(n.id)} className="px-2 py-0.5 rounded border border-light-primary text-light-primary text-xs font-label cursor-pointer">
                      Mark Read
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 3. OWNER APPROVAL CENTRE */}
      {subTab === 'approvals' && (
        <div className="space-y-gutter-md">
          <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-3">
            <h3 className="font-title text-title-md text-light-on-surface">Queue Sensitive Operation for Approval</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <select value={newApprType} onChange={(e) => setNewApprType(e.target.value)} className="h-10 rounded border border-light-outline-variant px-3 font-body text-body-sm">
                <option value="refund_approval">Refund Approval</option>
                <option value="manual_payment_adjustment">Manual Payment Adjustment</option>
                <option value="supplier_config_change">Supplier Configuration Change</option>
                <option value="product_deletion">Product Deletion</option>
                <option value="customer_account_suspension">Customer Account Suspension</option>
                <option value="security_config_change">Security Configuration Change</option>
                <option value="other_sensitive_action">Other Sensitive Action</option>
              </select>
              <input value={newApprRef} onChange={(e) => setNewApprRef(e.target.value)} placeholder="Related record ref (e.g. ORD-101, PROD-9)" className="h-10 rounded border border-light-outline-variant px-3 font-body text-body-sm" />
              <input value={newApprTitle} onChange={(e) => setNewApprTitle(e.target.value)} placeholder="Requested action title" className="h-10 rounded border border-light-outline-variant px-3 font-body text-body-sm" />
              <input value={newApprImpact} onChange={(e) => setNewApprImpact(e.target.value)} placeholder="Expected impact" className="h-10 rounded border border-light-outline-variant px-3 font-body text-body-sm" />
              <input value={newApprReason} onChange={(e) => setNewApprReason(e.target.value)} placeholder="Reason / justification" className="h-10 rounded border border-light-outline-variant px-3 font-body text-body-sm md:col-span-2" />
            </div>
            <button type="button" onClick={() => handleCreateApproval()} className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer">
              Add to Approval Queue
            </button>
          </div>

          <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-3">
            <h3 className="font-title text-title-md text-light-on-surface">Approval Queue ({data.ownerApprovals.length})</h3>
            {data.ownerApprovals.length === 0 ? (
              <p className="font-body text-body-sm text-light-on-surface-variant">No owner approval requests queued yet.</p>
            ) : (
              <div className="space-y-3">
                {data.ownerApprovals.map((a) => (
                  <div key={a.id} className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low space-y-2">
                    <div className="flex flex-wrap justify-between gap-2">
                      <div>
                        <p className="font-title text-title-sm text-light-on-surface">{a.title}</p>
                        <p className="font-mono text-xs text-light-on-surface-variant">{a.id} • {a.actionType} • Ref: {a.relatedRecord} • {new Date(a.requestedAt).toLocaleString()}</p>
                      </div>
                      <span className="font-label text-xs uppercase px-2 py-0.5 rounded bg-light-surface border border-light-outline-variant h-fit">{a.status}</span>
                    </div>
                    <p className="font-body text-body-sm"><strong>Reason:</strong> {a.reason}</p>
                    <p className="font-body text-body-sm"><strong>Expected Impact:</strong> {a.expectedImpact}</p>
                    {a.status === 'pending' ? (
                      <div className="space-y-2 pt-1">
                        <input
                          value={decisionNotes[a.id] || ''}
                          onChange={(e) => setDecisionNotes((p) => ({ ...p, [a.id]: e.target.value }))}
                          placeholder="Decision note for audit log..."
                          className="w-full h-9 rounded border border-light-outline-variant bg-light-surface px-2.5 text-sm"
                        />
                        <label className="flex items-center gap-2 font-body text-xs cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(confirmChecks[a.id])}
                            onChange={(e) => setConfirmChecks((p) => ({ ...p, [a.id]: e.target.checked }))}
                          />
                          I explicitly confirm this sensitive owner decision (logged permanently in audit chain).
                        </label>
                        <div className="flex flex-wrap gap-2">
                          <button type="button" onClick={() => handleDecideApproval(a.id, 'approve')} className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer">
                            Approve (Step-Up)
                          </button>
                          <button type="button" onClick={() => handleDecideApproval(a.id, 'reject')} className="px-3 py-1.5 rounded border border-light-error text-light-error font-label text-label-sm cursor-pointer">
                            Reject
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="font-body text-xs text-light-on-surface-variant">
                        Decided by {a.decidedBy} • {a.decisionNote} • {a.executionStatus}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 4. AI OWNER ASSISTANT */}
      {subTab === 'assistant' && (
        <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-3">
          <div>
            <h3 className="font-title text-title-lg text-light-on-surface">AI Owner Assistant</h3>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Grounded strictly in live backend data. Can draft sensitive requests for approval, but never executes financial or security changes automatically.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {OWNER_QUICK_QUESTIONS.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => handleAskAssistant(q)}
                className="px-2.5 py-1 rounded border border-light-outline-variant bg-light-surface-container-low hover:border-light-primary font-label text-xs cursor-pointer text-left"
              >
                {q}
              </button>
            ))}
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleAskAssistant()}
              placeholder="Ask about revenue, orders, suppliers, complaints, risks, or weekly report..."
              className="flex-1 h-10 rounded border border-light-outline-variant px-3 font-body text-body-sm"
            />
            <button
              type="button"
              disabled={aiBusy}
              onClick={() => handleAskAssistant()}
              className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md disabled:opacity-50 cursor-pointer"
            >
              {aiBusy ? 'Checking Live Data...' : 'Ask Assistant'}
            </button>
          </div>
          <div className="space-y-3">
            {aiHistory.map((item, idx) => (
              <div key={`${item.generatedAt}-${idx}`} className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low space-y-2">
                <p className="font-title text-title-sm text-light-primary">Q: {item.question}</p>
                <p className="font-body text-body-sm text-light-on-surface whitespace-pre-line">{item.answer}</p>
                {item.facts.length > 0 && (
                  <ul className="list-disc pl-5 font-body text-xs text-light-on-surface-variant space-y-0.5">
                    {item.facts.map((f, i) => <li key={i}>{f}</li>)}
                  </ul>
                )}
                {item.unavailableData.length > 0 && (
                  <p className="font-body text-xs text-light-on-surface-variant">
                    <strong>Unavailable data:</strong> {item.unavailableData.join(' ')}
                  </p>
                )}
                <p className="font-mono text-[11px] text-light-on-surface-variant">
                  Mode: {item.aiMode} • {new Date(item.generatedAt).toLocaleString()} • {item.factVsEstimateNote}
                </p>
                {item.suggestedApprovalDraft && (
                  <button
                    type="button"
                    onClick={() => handleCreateApproval(item.suggestedApprovalDraft!)}
                    className="px-3 py-1 rounded border border-light-primary text-light-primary font-label text-xs cursor-pointer"
                  >
                    Send Draft to Owner Approval Queue
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 5. OWNER REPORTING */}
      {subTab === 'reports' && (
        <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-title text-title-lg text-light-on-surface">Owner Reports &amp; Exports</h3>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => handleDownloadCsv(selectedReport)} className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer">
                Export CSV
              </button>
              <button type="button" onClick={() => window.print()} className="px-3 py-1.5 rounded border border-light-outline-variant font-label text-label-sm cursor-pointer">
                Print / Save PDF
              </button>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {REPORT_OPTIONS.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => handleLoadReport(r.id)}
                className={`px-3 py-1.5 rounded font-label text-xs cursor-pointer ${
                  selectedReport === r.id
                    ? 'bg-light-primary text-light-on-primary'
                    : 'border border-light-outline-variant bg-light-surface-container-low'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
          {reportBusy && <p className="font-body text-body-sm text-light-on-surface-variant">Generating report from live records...</p>}
          {reportData && !reportBusy && (
            <div className="border border-light-outline-variant rounded overflow-hidden">
              <div className="p-3 bg-light-surface-container-low border-b border-light-outline-variant flex flex-wrap justify-between gap-2">
                <span className="font-title text-title-sm">{reportData.title}</span>
                <span className="font-mono text-xs">{new Date(reportData.generatedAt).toLocaleString()}</span>
              </div>
              <table className="w-full text-left font-body text-body-sm">
                <tbody className="divide-y divide-light-outline-variant">
                  {reportData.rows.map((row) => (
                    <tr key={row.metric}>
                      <td className="py-2 px-3 text-light-on-surface-variant w-1/2">{row.metric}</td>
                      <td className="py-2 px-3 font-semibold tabular-nums">{row.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="p-2.5 text-xs text-light-on-surface-variant bg-light-surface-container-low">{reportData.disclaimer}</p>
            </div>
          )}
        </div>
      )}

      {/* 6. AUDIT HISTORY */}
      {subTab === 'audit' && (
        <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-title text-title-lg text-light-on-surface">Owner Activity &amp; Tamper-Evident Audit History</h3>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                SHA-256 chain status: <strong>{data.health.auditIntegrity.intact ? 'INTACT' : 'BROKEN'}</strong> ({data.health.auditIntegrity.totalEntries} chained entries).
              </p>
            </div>
            <select value={auditSourceFilter} onChange={(e) => setAuditSourceFilter(e.target.value)} className="h-9 rounded border border-light-outline-variant px-2 font-label text-label-sm">
              <option value="all">All Sources</option>
              <option value="security">Security &amp; Logins</option>
              <option value="governance">Approvals &amp; Governance</option>
              <option value="emergency">Emergency Controls</option>
              <option value="payment">Payment Actions</option>
            </select>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left font-body text-body-sm">
              <thead className="border-b border-light-outline-variant text-light-on-surface-variant font-label text-label-sm">
                <tr>
                  <th className="py-2 pr-3">Time</th>
                  <th className="py-2 pr-3">Source</th>
                  <th className="py-2 pr-3">Actor</th>
                  <th className="py-2 pr-3">Action</th>
                  <th className="py-2">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant">
                {filteredAudit.slice(0, 60).map((e) => (
                  <tr key={e.id}>
                    <td className="py-2 pr-3 font-mono text-xs whitespace-nowrap">{new Date(e.timestamp).toLocaleString()}</td>
                    <td className="py-2 pr-3 uppercase text-xs">{e.source}</td>
                    <td className="py-2 pr-3 text-xs">{e.actor}</td>
                    <td className="py-2 pr-3 font-mono text-xs">{e.action}</td>
                    <td className="py-2 text-xs">{e.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 7. EMERGENCY BUSINESS CONTROLS */}
      {subTab === 'emergency' && (
        <div className="rounded-lg border border-light-error bg-light-surface p-gutter-md space-y-4">
          <div>
            <h3 className="font-title text-title-lg text-light-error">Emergency Business Controls (Step-Up Protected)</h3>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Never deletes customer orders or financial records. Every change requires explicit confirmation, reason, and step-up verification, and is logged in the SHA-256 audit chain.
            </p>
          </div>

          <div className="space-y-2 p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
            <input
              value={emControlReason}
              onChange={(e) => setEmControlReason(e.target.value)}
              placeholder="Required operational reason (min 6 chars, logged permanently)..."
              className="w-full h-10 rounded border border-light-outline-variant bg-light-surface px-3 font-body text-body-sm"
            />
            <label className="flex items-center gap-2 font-body text-sm cursor-pointer">
              <input type="checkbox" checked={emConfirm} onChange={(e) => setEmConfirm(e.target.checked)} />
              I explicitly confirm this emergency control change with my Super Admin identity.
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="p-3 rounded border border-light-outline-variant space-y-2">
              <p className="font-title text-title-sm">Pause New Orders</p>
              <p className="font-body text-xs text-light-on-surface-variant">
                Status: <strong>{data.emergency.ordersPaused ? 'PAUSED' : 'ACCEPTING ORDERS'}</strong> (enforced on checkout API).
              </p>
              <button
                type="button"
                disabled={emBusy}
                onClick={() => handleEmergencyControl({ control: 'orders_paused', enabled: !data.emergency.ordersPaused })}
                className="px-3 py-1.5 rounded bg-light-error text-light-on-error font-label text-label-sm cursor-pointer"
              >
                {data.emergency.ordersPaused ? 'Re-enable New Orders' : 'Pause New Orders'}
              </button>
            </div>

            <div className="p-3 rounded border border-light-outline-variant space-y-2">
              <p className="font-title text-title-sm">Maintenance Notice</p>
              <input
                value={emNoticeMsg}
                onChange={(e) => setEmNoticeMsg(e.target.value)}
                placeholder="Banner message (optional when enabling)"
                className="w-full h-9 rounded border border-light-outline-variant px-2 text-sm"
              />
              <button
                type="button"
                disabled={emBusy}
                onClick={() =>
                  handleEmergencyControl({
                    control: 'maintenance_notice',
                    enabled: !data.emergency.maintenanceNoticeEnabled,
                    message: emNoticeMsg.trim() || undefined,
                  })
                }
                className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
              >
                {data.emergency.maintenanceNoticeEnabled ? 'Disable Maintenance Notice' : 'Activate Maintenance Notice'}
              </button>
            </div>

            <div className="p-3 rounded border border-light-outline-variant space-y-2">
              <p className="font-title text-title-sm">Payment Method Kill-Switch</p>
              <div className="flex flex-wrap gap-2">
                {(['flutterwave'] as const).map((pid) => {
                  const disabled = data.emergency.disabledPaymentMethods.includes(pid);
                  return (
                    <button
                      key={pid}
                      type="button"
                      disabled={emBusy}
                      onClick={() => handleEmergencyControl({ control: 'payment_method', targetId: pid, enabled: !disabled })}
                      className="px-3 py-1.5 rounded border border-light-outline-variant font-label text-xs cursor-pointer"
                    >
                      {disabled ? `Re-enable ${pid}` : `Disable ${pid}`}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="p-3 rounded border border-light-outline-variant space-y-2">
              <p className="font-title text-title-sm">Pause Supplier Integration</p>
              <div className="flex flex-wrap gap-2">
                {suppliers.length === 0 ? (
                  <span className="text-xs text-light-on-surface-variant">No suppliers loaded.</span>
                ) : (
                  suppliers.map((s) => {
                    const paused = data.emergency.pausedSupplierIds.includes(s.id) || !s.active;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        disabled={emBusy}
                        onClick={() => handleEmergencyControl({ control: 'supplier_pause', targetId: s.id, enabled: !paused })}
                        className="px-3 py-1.5 rounded border border-light-outline-variant font-label text-xs cursor-pointer"
                      >
                        {paused ? `Resume ${s.name}` : `Pause ${s.name}`}
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <div className="p-3 rounded border border-light-outline-variant space-y-2">
              <p className="font-title text-title-sm">Disable Product Category</p>
              <div className="flex gap-2">
                <select value={emSelectedCat} onChange={(e) => setEmSelectedCat(e.target.value)} className="flex-1 h-9 rounded border border-light-outline-variant px-2 text-sm">
                  <option value="">Select category...</option>
                  {categories.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
                <button
                  type="button"
                  disabled={!emSelectedCat || emBusy}
                  onClick={() =>
                    handleEmergencyControl({
                      control: 'category_disable',
                      targetId: emSelectedCat,
                      enabled: !data.emergency.disabledCategories.includes(emSelectedCat),
                    })
                  }
                  className="px-3 py-1 rounded border border-light-outline-variant font-label text-xs cursor-pointer disabled:opacity-40"
                >
                  {data.emergency.disabledCategories.includes(emSelectedCat) ? 'Re-enable' : 'Disable'}
                </button>
              </div>
            </div>

            <div className="p-3 rounded border border-light-outline-variant space-y-2">
              <p className="font-title text-title-sm">Mark Product Unavailable</p>
              <div className="flex gap-2">
                <select value={emSelectedProd} onChange={(e) => setEmSelectedProd(e.target.value)} className="flex-1 h-9 rounded border border-light-outline-variant px-2 text-sm">
                  <option value="">Select product...</option>
                  {products.slice(0, 40).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                </select>
                <button
                  type="button"
                  disabled={!emSelectedProd || emBusy}
                  onClick={() =>
                    handleEmergencyControl({
                      control: 'product_unavailable',
                      targetId: emSelectedProd,
                      enabled: !data.emergency.unavailableProductIds.includes(emSelectedProd),
                    })
                  }
                  className="px-3 py-1 rounded border border-light-outline-variant font-label text-xs cursor-pointer disabled:opacity-40"
                >
                  {data.emergency.unavailableProductIds.includes(emSelectedProd) ? 'Restore' : 'Set Unavailable'}
                </button>
              </div>
            </div>
          </div>

          {data.emergency.history.length > 0 && (
            <div className="space-y-1.5 pt-2 border-t border-light-outline-variant">
              <p className="font-title text-title-sm">Emergency Action History</p>
              {data.emergency.history.slice(0, 10).map((h) => (
                <p key={h.id} className="font-body text-xs text-light-on-surface-variant">
                  <span className="font-mono">{new Date(h.timestamp).toLocaleString()}</span> • <strong>{h.actor}</strong>: {h.detail} (Reason: {h.reason})
                </p>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
