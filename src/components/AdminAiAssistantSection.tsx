import { useCallback, useEffect, useMemo, useState } from 'react';
import type { OrderRecord, ProductItem, RefundRecord, TicketRecord } from '../data/catalog';
import { formatCurrency } from '../data/catalog';
import { useStore } from '../context/StoreContext';

export type AdminReportType =
  | 'daily_sales'
  | 'monthly_sales'
  | 'revenue_profit'
  | 'pending_orders'
  | 'failed_transactions'
  | 'customer_complaints'
  | 'supplier_performance'
  | 'subscription_fulfilment'
  | 'comprehensive_brief';

export type NotificationSeverity = 'critical' | 'high' | 'warning' | 'info';

export type SensitiveActionType =
  | 'issue_refund'
  | 'change_payment_config'
  | 'change_admin_permissions'
  | 'cancel_significant_order';

export interface AdminNotificationItem {
  id: string;
  sourceKey: string;
  timestamp: string;
  severity: NotificationSeverity;
  category: string;
  title: string;
  message: string;
  orderRef?: string;
  txRef?: string;
  ticketRef?: string;
  acknowledged: boolean;
  acknowledgedBy?: string;
  acknowledgedAt?: string;
}

export interface AiActionProposalItem {
  id: string;
  actionType: SensitiveActionType;
  title: string;
  rationale: string;
  severity: 'high' | 'critical';
  targetRef: string;
  payload: Record<string, unknown>;
  proposedBy: string;
  proposedAt: string;
  status: 'pending_approval' | 'approved' | 'rejected' | 'failed';
  decidedBy?: string;
  decidedAt?: string;
  decisionNote?: string;
  executionResult?: string;
}

export interface ServerSupportTicketItem {
  ticketRef: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  subject: string;
  message: string;
  category: string;
  priority: string;
  escalated: boolean;
  escalatedReason?: string;
  orderRef?: string;
  source: 'manual' | 'ai_support';
  status: 'open' | 'agent_replied' | 'resolved';
  messages: {
    id: string;
    senderName: string;
    senderRole: 'customer' | 'admin' | 'ai_assistant';
    body: string;
    createdAt: string;
  }[];
  createdAt: string;
  updatedAt: string;
}

export interface RealAdminTelemetryView {
  generatedAt: string;
  paymentEnvironmentMode: string;
  dailySales: { utcDate: string; paidOrderCount: number; settledRevenueUsd: number };
  monthlySales: { windowDays: number; paidOrderCount: number; settledRevenueUsd: number };
  revenueAndProfit: {
    totalSettledRevenueUsd: number;
    refundedVolumeUsd: number;
    knownSubscriptionCostUsd: number;
    subscriptionConfirmedRevenueUsd: number;
    subscriptionEstimatedNetProfitUsd: number;
    digitalConfirmedRevenueUsd: number;
    uncostedOrNonSubscriptionTxCount: number;
    disclosure: string;
  };
  pendingOrders: {
    pendingPaymentTxCount: number;
    physicalAwaitingOrProcessingCount: number;
    subscriptionPendingCount: number;
    clientOrdersPendingCount: number;
    clientRefundsPendingCount: number;
  };
  failedTransactions: {
    failedCount: number;
    cancelledCount: number;
    currencyMismatchCount: number;
    invalidWebhookSignatures: number;
    recentFailures: {
      txRef: string;
      orderRef: string;
      providerName: string;
      status: string;
      currency: string;
      amount: number;
      reason: string;
      createdAt: string;
    }[];
  };
  customerComplaints: {
    serverTicketsTotal: number;
    serverOpenTickets: number;
    escalatedComplaints: number;
    clientOpenTickets: number;
    recentEscalated: {
      ticketRef: string;
      subject: string;
      category: string;
      priority: string;
      orderRef?: string;
      updatedAt: string;
    }[];
  };
  supplierPerformance: {
    totalSuppliers: number;
    activeSuppliers: number;
    liveConnectedCount: number;
    sandboxConnectedCount: number;
    publishedProducts: number;
    pendingReviewProducts: number;
    lowOrOutOfStockProducts: number;
    failedOrderDispatches: number;
    unacknowledgedErrors: number;
    summaryLine: string;
    recentErrors: {
      id: string;
      timestamp: string;
      supplierName?: string;
      orderRef?: string;
      message: string;
      acknowledged: boolean;
    }[];
  };
  subscriptionFulfilment: {
    totalSold: number;
    active: number;
    expiringSoon: number;
    expired: number;
    pendingActivation: number;
    failedActivation: number;
    cancelledOrRevoked: number;
    activationSuccessRatePct: number;
    renewalRatePct: number;
    summaryLine: string;
  };
  digitalDelivery: {
    publishedProducts: number;
    totalProducts: number;
    activeDeliveries: number;
    failedDeliveries: number;
    revokedDeliveries: number;
    completedDownloads: number;
    blockedDownloadAttempts: number;
    summaryLine: string;
  };
  suspiciousActivities: {
    id: string;
    severity: NotificationSeverity;
    category: string;
    title: string;
    detail: string;
    ref?: string;
  }[];
  recentServerErrors: { timestamp: string; endpoint: string; status: number; message: string }[];
  unavailableFeeds: string[];
}

export interface AdminAiOverviewResponse {
  telemetry: RealAdminTelemetryView;
  notifications: AdminNotificationItem[];
  unreadCount: number;
  criticalCount: number;
  proposals: AiActionProposalItem[];
  tickets: ServerSupportTicketItem[];
}

const REPORT_TYPES: { id: AdminReportType; label: string; icon: string }[] = [
  { id: 'comprehensive_brief', label: 'Executive Brief', icon: 'summarize' },
  { id: 'daily_sales', label: 'Daily Sales', icon: 'today' },
  { id: 'monthly_sales', label: 'Monthly Sales', icon: 'calendar_month' },
  { id: 'revenue_profit', label: 'Revenue & Profit', icon: 'trending_up' },
  { id: 'pending_orders', label: 'Pending Orders', icon: 'pending_actions' },
  { id: 'failed_transactions', label: 'Failed Transactions', icon: 'credit_card_off' },
  { id: 'customer_complaints', label: 'Customer Complaints', icon: 'report_problem' },
  { id: 'supplier_performance', label: 'Supplier Performance', icon: 'hub' },
  { id: 'subscription_fulfilment', label: 'Subscription Fulfilment', icon: 'subscriptions' },
];

function severityBadgeClass(sev: NotificationSeverity): string {
  switch (sev) {
    case 'critical':
      return 'bg-light-error-container text-light-on-error-container';
    case 'high':
      return 'bg-warning-container text-on-warning-container';
    case 'warning':
      return 'bg-warning-container text-on-warning-container';
    default:
      return 'bg-light-surface-container text-light-primary';
  }
}

export function AdminAiAssistantSection({
  getIdToken,
  orders,
  products,
  refunds,
  tickets,
  initialSubTab,
  onSyncAdminPermission,
  onSyncOrderCancel,
  onOverviewUpdated,
  onRequireStepUp,
  showToast,
}: {
  getIdToken: () => Promise<string | null>;
  orders: OrderRecord[];
  products: ProductItem[];
  refunds: RefundRecord[];
  tickets: TicketRecord[];
  initialSubTab?: 'radar' | 'reports' | 'notifications' | 'approvals' | 'tickets';
  onSyncAdminPermission: (targetUid: string, targetEmail: string, action: 'grant' | 'revoke') => Promise<void>;
  onSyncOrderCancel: (orderRef: string) => Promise<void>;
  onOverviewUpdated?: (overview: AdminAiOverviewResponse) => void;
  onRequireStepUp?: (retryFn: () => Promise<void>) => void;
  showToast: (msg: string) => void;
}) {
  const { adminFetch } = useStore();
  const [subTab, setSubTab] = useState<'radar' | 'reports' | 'notifications' | 'approvals' | 'tickets'>(
    initialSubTab || 'radar',
  );
  const [overview, setOverview] = useState<AdminAiOverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);

  // Interactive Admin Copilot & Grounded Reports
  const [chatPrompt, setChatPrompt] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [chatHistory, setChatHistory] = useState<
    { role: 'admin' | 'assistant'; text: string; sensitiveActionDetected?: boolean }[]
  >([]);
  const [reportLoading, setReportLoading] = useState(false);
  const [activeReport, setActiveReport] = useState<{
    reportType: AdminReportType;
    generatedAt: string;
    metrics: Record<string, unknown>;
    unavailableFeeds: string[];
    aiStatus: 'ai_live' | 'ai_unavailable';
    aiNarrative: string;
    model?: string;
  } | null>(null);

  // Notification filters
  const [notifSeverity, setNotifSeverity] = useState<'all' | NotificationSeverity>('all');
  const [onlyUnreadNotifs, setOnlyUnreadNotifs] = useState(false);

  // Sensitive Action Proposal Staging & Explicit Approval Modal
  const [propActionType, setPropActionType] = useState<SensitiveActionType>('issue_refund');
  const [propTitle, setPropTitle] = useState('');
  const [propTargetRef, setPropTargetRef] = useState('');
  const [propRationale, setPropRationale] = useState('');
  const [propSecondary, setPropSecondary] = useState('');
  const [propBoolean, setPropBoolean] = useState(false);
  const [stagingProposal, setStagingProposal] = useState(false);

  const [decidingProposal, setDecidingProposal] = useState<AiActionProposalItem | null>(null);
  const [explicitConfirmChecked, setExplicitConfirmChecked] = useState(false);
  const [decisionNote, setDecisionNote] = useState('');
  const [submittingDecision, setSubmittingDecision] = useState(false);

  // Admin Support Ticket Inbox Reply
  const [selectedTicketRef, setSelectedTicketRef] = useState<string | null>(null);
  const [adminReplyBody, setAdminReplyBody] = useState('');
  const [adminResolveOnReply, setAdminResolveOnReply] = useState(false);
  const [sendingTicketReply, setSendingTicketReply] = useState(false);

  useEffect(() => {
    if (initialSubTab) {
      setSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  const clientSummaryPayload = useMemo(
    () => ({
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
    }),
    [orders, refunds, tickets, products],
  );

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    try {
      const res = await adminFetch('/api/admin/ai/overview', {
        method: 'POST',
        body: JSON.stringify({ clientSummary: clientSummaryPayload }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as AdminAiOverviewResponse;
      setOverview(data);
      onOverviewUpdated?.(data);
      if (!selectedTicketRef && data.tickets.length > 0) {
        setSelectedTicketRef(data.tickets[0].ticketRef);
      }
    } finally {
      setLoadingOverview(false);
    }
  }, [adminFetch, clientSummaryPayload, onOverviewUpdated, selectedTicketRef]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  async function handleGenerateReport(reportType: AdminReportType) {
    if (reportLoading) return;
    setReportLoading(true);
    setSubTab('reports');
    try {
      const res = await adminFetch('/api/admin/ai/reports', {
        method: 'POST',
        body: JSON.stringify({ reportType, clientSummary: clientSummaryPayload }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Could not generate report.');
        return;
      }
      setActiveReport(data);
    } finally {
      setReportLoading(false);
    }
  }

  async function handleAdminChatSubmit(e: React.FormEvent) {
    e.preventDefault();
    const msg = chatPrompt.trim();
    if (!msg || chatLoading) return;
    setChatHistory((prev) => [...prev, { role: 'admin', text: msg }]);
    setChatPrompt('');
    setChatLoading(true);
    try {
      const res = await adminFetch('/api/admin/ai/chat', {
        method: 'POST',
        body: JSON.stringify({ message: msg, clientSummary: clientSummaryPayload }),
      });
      const data = (await res.json()) as {
        reply?: string;
        error?: string;
        sensitiveActionDetected?: boolean;
      };
      setChatHistory((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: data.reply || data.error || 'Unable to query AI Admin Copilot.',
          sensitiveActionDetected: Boolean(data.sensitiveActionDetected),
        },
      ]);
    } finally {
      setChatLoading(false);
    }
  }

  async function handleAckNotification(id?: string, ackAll = false) {
    const url = ackAll
      ? '/api/admin/ai/notifications/ack-all'
      : `/api/admin/ai/notifications/${encodeURIComponent(id || '')}/ack`;
    const res = await adminFetch(url, { method: 'POST' });
    if (res.ok) {
      showToast(ackAll ? 'All alerts acknowledged' : 'Alert acknowledged');
      await loadOverview();
    }
  }

  async function handleStageProposal(e: React.FormEvent) {
    e.preventDefault();
    if (!propTitle.trim() || !propTargetRef.trim() || !propRationale.trim() || stagingProposal) return;
    setStagingProposal(true);
    try {
      const payload: Record<string, unknown> = {};
      if (propActionType === 'issue_refund') {
        payload.txRef = propTargetRef.trim();
        payload.reason = propRationale.trim();
      } else if (propActionType === 'change_payment_config') {
        payload.providerId = propTargetRef.trim().toLowerCase();
        payload.enabled = propBoolean;
      } else if (propActionType === 'change_admin_permissions') {
        payload.targetUid = propTargetRef.trim();
        payload.targetEmail = propSecondary.trim();
        payload.permissionAction = propBoolean ? 'revoke' : 'grant';
      } else if (propActionType === 'cancel_significant_order') {
        payload.orderRef = propTargetRef.trim();
      }

      const res = await adminFetch('/api/admin/ai/approvals/propose', {
        method: 'POST',
        body: JSON.stringify({
          actionType: propActionType,
          title: propTitle.trim(),
          rationale: propRationale.trim(),
          targetRef: propTargetRef.trim(),
          severity: propActionType === 'change_admin_permissions' || propActionType === 'issue_refund' ? 'critical' : 'high',
          payload,
          proposedBy: 'AI Management Assistant (Staged for Super Admin)',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Could not stage approval proposal.');
        return;
      }
      showToast(`Staged ${data.proposal?.id || 'proposal'} for Super Admin approval.`);
      setPropTitle('');
      setPropTargetRef('');
      setPropRationale('');
      setPropSecondary('');
      setPropBoolean(false);
      setSubTab('approvals');
      await loadOverview();
    } finally {
      setStagingProposal(false);
    }
  }

  async function handleConfirmProposalDecision(decision: 'approve' | 'reject') {
    if (!decidingProposal || submittingDecision) return;
    if (decision === 'approve' && !explicitConfirmChecked) {
      showToast('Check the explicit Super Administrator confirmation box before executing.');
      return;
    }
    setSubmittingDecision(true);
    try {
      const res = await adminFetch(`/api/admin/ai/approvals/${encodeURIComponent(decidingProposal.id)}/decide`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          explicitApprovalConfirmed: decision === 'approve' ? explicitConfirmChecked : false,
          note: decisionNote.trim() || undefined,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        code?: string;
        error?: string;
        proposal?: AiActionProposalItem;
        firestoreSyncNeeded?: {
          type?: string;
          targetUid?: string;
          targetEmail?: string;
          action?: 'grant' | 'revoke';
          orderRef?: string;
        };
      };
      if (res.status === 403 && data.code === 'STEP_UP_REQUIRED' && onRequireStepUp) {
        onRequireStepUp(async () => {
          await handleConfirmProposalDecision(decision);
        });
        return;
      }
      if (!res.ok || !data.ok) {
        showToast(data.error || 'Decision could not be completed.');
        return;
      }

      if (data.firestoreSyncNeeded?.type === 'admin_permission' && data.firestoreSyncNeeded.targetUid && data.firestoreSyncNeeded.targetEmail) {
        await onSyncAdminPermission(
          data.firestoreSyncNeeded.targetUid,
          data.firestoreSyncNeeded.targetEmail,
          data.firestoreSyncNeeded.action === 'revoke' ? 'revoke' : 'grant',
        );
      } else if (data.firestoreSyncNeeded?.type === 'cancel_order' && data.firestoreSyncNeeded.orderRef) {
        await onSyncOrderCancel(data.firestoreSyncNeeded.orderRef);
      }

      showToast(
        decision === 'approve'
          ? `Approved & executed: ${decidingProposal.title}`
          : `Rejected: ${decidingProposal.title}`,
      );
      setDecidingProposal(null);
      setExplicitConfirmChecked(false);
      setDecisionNote('');
      await loadOverview();
    } finally {
      setSubmittingDecision(false);
    }
  }

  async function handleAdminTicketReply(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTicketRef || !adminReplyBody.trim() || sendingTicketReply) return;
    setSendingTicketReply(true);
    try {
      const res = await adminFetch(
        `/api/admin/support/tickets/${encodeURIComponent(selectedTicketRef)}/reply`,
        {
          method: 'POST',
          body: JSON.stringify({
            body: adminReplyBody.trim(),
            resolveTicket: adminResolveOnReply,
          }),
        },
      );
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Reply failed.');
        return;
      }
      showToast(adminResolveOnReply ? `Ticket ${selectedTicketRef} resolved` : `Replied to ${selectedTicketRef}`);
      setAdminReplyBody('');
      setAdminResolveOnReply(false);
      await loadOverview();
    } finally {
      setSendingTicketReply(false);
    }
  }

  const telemetry = overview?.telemetry;
  const pendingApprovalCount = useMemo(
    () => (overview?.proposals || []).filter((p) => p.status === 'pending_approval').length,
    [overview],
  );
  const filteredNotifications = useMemo(() => {
    const list = overview?.notifications || [];
    return list.filter((n) => {
      if (notifSeverity !== 'all' && n.severity !== notifSeverity) return false;
      if (onlyUnreadNotifs && n.acknowledged) return false;
      return true;
    });
  }, [overview, notifSeverity, onlyUnreadNotifs]);

  const activeServerTicket = useMemo(() => {
    const list = overview?.tickets || [];
    return list.find((t) => t.ticketRef === selectedTicketRef) || list[0] || null;
  }, [overview, selectedTicketRef]);

  return (
    <section className="space-y-gutter-lg">
      {/* Header Card */}
      <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
        <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
          <div className="flex items-center gap-gutter-sm">
            <span className="material-symbols-outlined text-headline-sm text-light-primary" aria-hidden="true">
              auto_awesome
            </span>
            <div>
              <h2 className="font-headline text-headline-sm text-light-on-surface">
                AI Management Assistant &amp; Operations Centre
              </h2>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Real-data operational monitoring, grounded AI reports, Notification Centre, escalated complaints, and strict Super Admin approval guardrails.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2.5 py-1 rounded-full bg-light-surface-container text-light-primary font-label text-label-sm">
              Explicit Approval Guardrails Active
            </span>
            <button
              type="button"
              disabled={loadingOverview}
              onClick={loadOverview}
              className="px-3 py-1.5 rounded border border-light-outline-variant bg-light-surface-container-low hover:border-light-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
            >
              {loadingOverview ? 'Refreshing...' : 'Refresh Telemetry'}
            </button>
          </div>
        </div>

        {/* Sub-navigation Tabs */}
        <div className="flex flex-wrap gap-2 border-t border-light-outline-variant pt-3">
          {[
            { id: 'radar' as const, label: 'Telemetry & Risk Radar' },
            { id: 'reports' as const, label: 'AI Reports & Copilot' },
            {
              id: 'notifications' as const,
              label: `Notification Centre (${overview?.unreadCount ?? 0} unread)`,
            },
            {
              id: 'approvals' as const,
              label: `Approval Queue (${pendingApprovalCount} pending)`,
            },
            {
              id: 'tickets' as const,
              label: `Support & Complaints (${telemetry?.customerComplaints.escalatedComplaints ?? 0} escalated)`,
            },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`px-3 py-1.5 rounded border font-label text-label-md cursor-pointer ${
                subTab === tab.id
                  ? 'border-light-primary bg-light-primary text-light-on-primary'
                  : 'border-light-outline-variant bg-light-surface-container-low text-light-on-surface hover:border-light-primary'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* 1. TELEMETRY & RISK RADAR */}
      {subTab === 'radar' && telemetry && (
        <div className="space-y-gutter-md">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-gutter-sm">
            <div className="p-3 rounded border border-light-outline-variant bg-light-surface">
              <p className="font-label text-label-sm text-light-on-surface-variant">Daily Sales (UTC)</p>
              <p className="font-headline text-title-lg text-light-on-surface tabular-nums">
                {formatCurrency(telemetry.dailySales.settledRevenueUsd, 'USD')}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                {telemetry.dailySales.paidOrderCount} paid today
              </p>
            </div>
            <div className="p-3 rounded border border-light-outline-variant bg-light-surface">
              <p className="font-label text-label-sm text-light-on-surface-variant">30d Settled Sales</p>
              <p className="font-headline text-title-lg text-light-primary tabular-nums">
                {formatCurrency(telemetry.monthlySales.settledRevenueUsd, 'USD')}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                {telemetry.monthlySales.paidOrderCount} verified tx
              </p>
            </div>
            <div className="p-3 rounded border border-light-outline-variant bg-light-surface">
              <p className="font-label text-label-sm text-light-on-surface-variant">Failed / Mismatch Tx</p>
              <p className="font-headline text-title-lg text-light-error tabular-nums">
                {telemetry.failedTransactions.failedCount + telemetry.failedTransactions.currencyMismatchCount}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                {telemetry.failedTransactions.invalidWebhookSignatures} bad webhooks
              </p>
            </div>
            <div className="p-3 rounded border border-light-outline-variant bg-light-surface">
              <p className="font-label text-label-sm text-light-on-surface-variant">Supplier / Fulfilment</p>
              <p className="font-headline text-title-lg text-warning tabular-nums">
                {telemetry.supplierPerformance.failedOrderDispatches + telemetry.supplierPerformance.unacknowledgedErrors}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                {telemetry.pendingOrders.physicalAwaitingOrProcessingCount} active shipments
              </p>
            </div>
            <div className="p-3 rounded border border-light-outline-variant bg-light-surface">
              <p className="font-label text-label-sm text-light-on-surface-variant">Sub / Digital Issues</p>
              <p className="font-headline text-title-lg text-warning tabular-nums">
                {telemetry.subscriptionFulfilment.failedActivation + telemetry.digitalDelivery.failedDeliveries}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                {telemetry.digitalDelivery.blockedDownloadAttempts} blocked downloads
              </p>
            </div>
            <div className="p-3 rounded border border-light-outline-variant bg-light-surface">
              <p className="font-label text-label-sm text-light-on-surface-variant">Suspicious Signals</p>
              <p className="font-headline text-title-lg text-light-error tabular-nums">
                {telemetry.suspiciousActivities.length}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                {telemetry.customerComplaints.escalatedComplaints} escalated tickets
              </p>
            </div>
          </div>

          {/* Domain Diagnostics Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-md">
            <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
              <h3 className="font-title text-title-md text-light-on-surface">
                Suspicious Activity &amp; Security Anomalies
              </h3>
              {telemetry.suspiciousActivities.length === 0 ? (
                <p className="font-body text-body-sm text-success">
                  No unusual payment velocity, signature tampering, or blocked download anomalies detected in current ledgers.
                </p>
              ) : (
                <div className="space-y-2">
                  {telemetry.suspiciousActivities.map((sus) => (
                    <div
                      key={sus.id}
                      className="p-2.5 rounded border border-light-outline-variant bg-light-surface-container-low space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-label text-label-md text-light-on-surface">{sus.title}</span>
                        <span className={`px-2 py-0.5 rounded-full font-label text-label-sm uppercase ${severityBadgeClass(sus.severity)}`}>
                          {sus.severity}
                        </span>
                      </div>
                      <p className="font-body text-body-sm text-light-on-surface-variant">{sus.detail}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
              <h3 className="font-title text-title-md text-light-on-surface">
                Fulfilment, Supplier, Digital &amp; Subscription Health
              </h3>
              <ul className="space-y-1.5 font-body text-body-sm text-light-on-surface">
                <li>• <strong>Suppliers:</strong> {telemetry.supplierPerformance.summaryLine}</li>
                <li>• <strong>Subscriptions:</strong> {telemetry.subscriptionFulfilment.summaryLine}</li>
                <li>• <strong>Digital Products:</strong> {telemetry.digitalDelivery.summaryLine}</li>
                <li>• <strong>Pending Orders:</strong> {telemetry.pendingOrders.pendingPaymentTxCount} unpaid tx • {telemetry.pendingOrders.physicalAwaitingOrProcessingCount} physical in progress • {telemetry.pendingOrders.subscriptionPendingCount} sub pending • {telemetry.pendingOrders.clientRefundsPendingCount} client refunds</li>
                <li>• <strong>Server Error Buffer:</strong> {telemetry.recentServerErrors.length} recorded errors</li>
              </ul>
              <div className="pt-2 border-t border-light-outline-variant space-y-1">
                <p className="font-label text-label-sm text-warning">Feed &amp; Sandbox Disclosures:</p>
                {telemetry.unavailableFeeds.map((f, idx) => (
                  <p key={idx} className="font-body text-body-sm text-light-on-surface-variant">
                    – {f}
                  </p>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 2. GROUNDED AI REPORTS & INTERACTIVE ADMIN COPILOT */}
      {subTab === 'reports' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-start">
          {/* Reports Generator */}
          <div className="lg:col-span-7 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
            <div>
              <h3 className="font-title text-title-md text-light-on-surface">
                Grounded AI Operational &amp; Financial Reports
              </h3>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Every report strictly aggregates verified server and store records—never inventing figures or hiding test-mode boundaries.
              </p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {REPORT_TYPES.map((rep) => (
                <button
                  key={rep.id}
                  type="button"
                  disabled={reportLoading}
                  onClick={() => handleGenerateReport(rep.id)}
                  className={`flex items-center gap-2 px-3 py-2 rounded border text-left font-label text-label-sm cursor-pointer disabled:opacity-50 ${
                    activeReport?.reportType === rep.id
                      ? 'border-light-primary bg-light-primary text-light-on-primary'
                      : 'border-light-outline-variant bg-light-surface-container-low text-light-on-surface hover:border-light-primary'
                  }`}
                >
                  <span className="material-symbols-outlined text-body-md" aria-hidden="true">
                    {rep.icon}
                  </span>
                  <span>{rep.label}</span>
                </button>
              ))}
            </div>

            {reportLoading && (
              <p className="font-body text-body-sm text-light-primary">
                Aggregating verified ledger metrics and synthesizing report...
              </p>
            )}

            {activeReport && !reportLoading && (
              <div className="rounded-lg border border-light-primary/30 bg-light-surface-container-low p-gutter-md space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-title text-title-md text-light-on-surface">
                    {REPORT_TYPES.find((r) => r.id === activeReport.reportType)?.label || activeReport.reportType}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full font-label text-label-sm ${
                      activeReport.aiStatus === 'ai_live'
                        ? 'bg-success-container text-on-success-container'
                        : 'bg-warning-container text-on-warning-container'
                    }`}
                  >
                    {activeReport.aiStatus === 'ai_live' ? `Gemini Live (${activeReport.model})` : 'Metrics Only (AI Unavailable)'}
                  </span>
                </div>

                <div className="p-3 rounded bg-light-surface border border-light-outline-variant font-body text-body-sm text-light-on-surface whitespace-pre-wrap">
                  {activeReport.aiNarrative}
                </div>

                <details className="rounded border border-light-outline-variant bg-light-surface p-2.5">
                  <summary className="font-label text-label-sm text-light-primary cursor-pointer">
                    View Verified Raw Database Metrics JSON
                  </summary>
                  <pre className="mt-2 text-xs font-mono text-light-on-surface-variant overflow-x-auto">
                    {JSON.stringify(activeReport.metrics, null, 2)}
                  </pre>
                </details>
              </div>
            )}
          </div>

          {/* Interactive Admin Copilot */}
          <div className="lg:col-span-5 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
            <div>
              <h3 className="font-title text-title-md text-light-on-surface">
                Interactive Admin Management Assistant
              </h3>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Ask diagnostic questions across payments, suppliers, digital/subscription issues, complaints, and risk. Sensitive actions always route to the Approval Queue.
              </p>
            </div>

            <div className="h-72 overflow-y-auto space-y-2.5 p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
              {chatHistory.length === 0 ? (
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Ask a question or pick a quick operational check below.
                </p>
              ) : (
                chatHistory.map((m, idx) => (
                  <div
                    key={idx}
                    className={`p-3 rounded border text-body-sm font-body space-y-2 ${
                      m.role === 'admin'
                        ? 'bg-light-primary text-light-on-primary border-light-primary ml-6'
                        : 'bg-light-surface text-light-on-surface border-light-outline-variant mr-4'
                    }`}
                  >
                    <p className="whitespace-pre-wrap">{m.text}</p>
                    {m.sensitiveActionDetected && (
                      <button
                        type="button"
                        onClick={() => setSubTab('approvals')}
                        className="px-2.5 py-1 rounded border border-light-primary text-light-primary font-label text-label-sm cursor-pointer"
                      >
                        Stage in Super Admin Approval Queue
                      </button>
                    )}
                  </div>
                ))
              )}
              {chatLoading && (
                <p className="font-body text-body-sm text-light-primary">Analyzing telemetry...</p>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[
                'Analyze all failed payments and webhook security anomalies.',
                'Summarize supplier API errors and pending physical shipments.',
                'Which subscriptions failed activation or expired recently?',
                'Summarize escalated customer complaints and recommended refunds.',
              ].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={chatLoading}
                  onClick={() => setChatPrompt(preset)}
                  className="px-2 py-1 rounded border border-light-outline-variant bg-light-surface-container-low hover:border-light-primary font-label text-label-sm text-light-on-surface cursor-pointer text-left"
                >
                  {preset}
                </button>
              ))}
            </div>

            <form onSubmit={handleAdminChatSubmit} className="flex gap-2">
              <input
                type="text"
                value={chatPrompt}
                onChange={(e) => setChatPrompt(e.target.value)}
                placeholder="Ask AI Management Assistant..."
                className="flex-1 rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
              />
              <button
                type="submit"
                disabled={chatLoading || !chatPrompt.trim()}
                className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md disabled:opacity-50 cursor-pointer"
              >
                Ask
              </button>
            </form>
          </div>
        </div>
      )}

      {/* 3. ADMIN NOTIFICATION CENTRE */}
      {subTab === 'notifications' && (
        <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-title text-title-md text-light-on-surface">
                Operational Notification Centre
              </h3>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Real-time operational alerts with severity levels, timestamps, and order/transaction/ticket references.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={notifSeverity}
                onChange={(e) => setNotifSeverity(e.target.value as 'all' | NotificationSeverity)}
                aria-label="Filter notifications by severity"
                className="rounded border border-light-outline-variant bg-light-surface px-2.5 py-1.5 font-label text-label-sm"
              >
                <option value="all">All Severities</option>
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="warning">Warning</option>
                <option value="info">Info</option>
              </select>
              <label className="flex items-center gap-1.5 font-label text-label-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyUnreadNotifs}
                  onChange={(e) => setOnlyUnreadNotifs(e.target.checked)}
                />
                Unread only
              </label>
              <button
                type="button"
                onClick={() => handleAckNotification(undefined, true)}
                className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
              >
                Acknowledge All
              </button>
            </div>
          </div>

          {filteredNotifications.length === 0 ? (
            <p className="font-body text-body-sm text-light-on-surface-variant py-4">
              No notifications match the active filter.
            </p>
          ) : (
            <div className="space-y-2">
              {filteredNotifications.map((n) => (
                <div
                  key={n.id}
                  className={`p-3 rounded-lg border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    n.acknowledged
                      ? 'border-light-outline-variant bg-light-surface opacity-75'
                      : 'border-light-primary/40 bg-light-surface-container-low'
                  }`}
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`px-2 py-0.5 rounded-full font-label text-label-sm uppercase ${severityBadgeClass(n.severity)}`}>
                        {n.severity}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-light-surface border border-light-outline-variant font-label text-label-sm">
                        {n.category}
                      </span>
                      <span className="font-mono text-mono-sm text-light-on-surface-variant">
                        {new Date(n.timestamp).toLocaleString()}
                      </span>
                      {n.orderRef && (
                        <span className="font-mono text-mono-sm text-light-primary">Order: {n.orderRef}</span>
                      )}
                      {n.txRef && (
                        <span className="font-mono text-mono-sm text-light-primary">Tx: {n.txRef}</span>
                      )}
                      {n.ticketRef && (
                        <span className="font-mono text-mono-sm text-light-primary">Ticket: {n.ticketRef}</span>
                      )}
                    </div>
                    <p className="font-title text-title-sm text-light-on-surface">{n.title}</p>
                    <p className="font-body text-body-sm text-light-on-surface-variant">{n.message}</p>
                  </div>
                  <div className="shrink-0">
                    {n.acknowledged ? (
                      <span className="font-label text-label-sm text-success">
                        Acknowledged
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleAckNotification(n.id, false)}
                        className="px-3 py-1.5 rounded border border-light-primary text-light-primary hover:bg-light-surface font-label text-label-sm cursor-pointer"
                      >
                        Acknowledge
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 4. EXPLICIT SUPER ADMIN APPROVAL QUEUE */}
      {subTab === 'approvals' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-start">
          {/* Stage Sensitive Proposal Form */}
          <form
            onSubmit={handleStageProposal}
            className="lg:col-span-5 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3"
          >
            <div>
              <h3 className="font-title text-title-md text-light-on-surface">
                Stage Sensitive Action Proposal
              </h3>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                AI and diagnostic workflows cannot execute financial, gateway, order-cancellation, or permission changes automatically. All sensitive operations enter pending approval first.
              </p>
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Action Category</label>
              <select
                value={propActionType}
                onChange={(e) => setPropActionType(e.target.value as SensitiveActionType)}
                className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
              >
                <option value="issue_refund">Issue Payment Refund</option>
                <option value="change_payment_config">Change Payment Gateway Config</option>
                <option value="cancel_significant_order">Cancel Significant Order</option>
                <option value="change_admin_permissions">Change Administrator Permissions</option>
              </select>
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Proposal Title</label>
              <input
                type="text"
                required
                value={propTitle}
                onChange={(e) => setPropTitle(e.target.value)}
                placeholder="e.g., Refund damaged order tx"
                className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
              />
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">
                {propActionType === 'issue_refund'
                  ? 'Transaction Ref (txRef)'
                  : propActionType === 'change_payment_config'
                    ? 'Provider ID (flutterwave)'
                    : propActionType === 'change_admin_permissions'
                      ? 'Target User UID'
                      : 'Order Reference (orderRef)'}
              </label>
              <input
                type="text"
                required
                value={propTargetRef}
                onChange={(e) => setPropTargetRef(e.target.value)}
                placeholder={
                  propActionType === 'issue_refund'
                    ? 'OGS-PAY-...'
                    : propActionType === 'change_payment_config'
                      ? 'flutterwave'
                      : propActionType === 'change_admin_permissions'
                        ? 'firebase-uid'
                        : 'OGS-2026-...'
                }
                className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-mono text-mono-sm"
              />
            </div>
            {propActionType === 'change_admin_permissions' && (
              <div>
                <label className="block font-label text-label-sm mb-1">Target Email</label>
                <input
                  type="email"
                  required
                  value={propSecondary}
                  onChange={(e) => setPropSecondary(e.target.value)}
                  placeholder="staff@ogsmarket.com"
                  className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                />
              </div>
            )}
            {(propActionType === 'change_payment_config' || propActionType === 'change_admin_permissions') && (
              <label className="flex items-center gap-2 font-body text-body-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={propBoolean}
                  onChange={(e) => setPropBoolean(e.target.checked)}
                />
                {propActionType === 'change_payment_config'
                  ? 'Enable provider in Test Mode (unchecked = Pause)'
                  : 'Revoke Admin Role (unchecked = Grant Admin Role)'}
              </label>
            )}
            <div>
              <label className="block font-label text-label-sm mb-1">Operational Rationale</label>
              <textarea
                rows={3}
                required
                value={propRationale}
                onChange={(e) => setPropRationale(e.target.value)}
                placeholder="Document evidence and reason for Super Administrator review..."
                className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
              />
            </div>
            <button
              type="submit"
              disabled={stagingProposal}
              className="w-full py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md disabled:opacity-50 cursor-pointer"
            >
              {stagingProposal ? 'Staging...' : 'Stage Pending Approval'}
            </button>
          </form>

          {/* Approval Queue List */}
          <div className="lg:col-span-7 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
            <h3 className="font-title text-title-md text-light-on-surface">
              Super Administrator Approval Queue ({overview?.proposals.length ?? 0})
            </h3>
            {(overview?.proposals || []).length === 0 ? (
              <p className="font-body text-body-sm text-light-on-surface-variant">
                No pending or historical sensitive action proposals.
              </p>
            ) : (
              <div className="space-y-2.5">
                {(overview?.proposals || []).map((p) => (
                  <div
                    key={p.id}
                    className="p-3 rounded-lg border border-light-outline-variant bg-light-surface-container-low space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-mono-sm text-light-primary">{p.id}</span>
                        <span className="px-2 py-0.5 rounded bg-light-surface border border-light-outline-variant font-label text-label-sm">
                          {p.actionType}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full font-label text-label-sm ${
                            p.status === 'pending_approval'
                              ? 'bg-warning-container text-on-warning-container'
                              : p.status === 'approved'
                                ? 'bg-success-container text-on-success-container'
                                : 'bg-light-error-container text-light-on-error-container'
                          }`}
                        >
                          {p.status}
                        </span>
                      </div>
                      <span className="font-mono text-mono-sm text-light-on-surface-variant">
                        Target: {p.targetRef}
                      </span>
                    </div>
                    <p className="font-title text-title-sm text-light-on-surface">{p.title}</p>
                    <p className="font-body text-body-sm text-light-on-surface-variant">{p.rationale}</p>
                    {p.executionResult && (
                      <p className="font-body text-body-sm text-light-primary">
                        Outcome: {p.executionResult}
                      </p>
                    )}
                    {p.status === 'pending_approval' && (
                      <div className="pt-1 flex gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setDecidingProposal(p);
                            setExplicitConfirmChecked(false);
                            setDecisionNote('');
                          }}
                          className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
                        >
                          Review &amp; Decide
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 5. ESCALATED & CATEGORISED SUPPORT TICKETS INBOX */}
      {subTab === 'tickets' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-start">
          <div className="lg:col-span-5 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2 max-h-[540px] overflow-y-auto">
            <h3 className="font-title text-title-md text-light-on-surface">
              Customer Tickets &amp; Escalations ({overview?.tickets.length ?? 0})
            </h3>
            {(overview?.tickets || []).length === 0 ? (
              <p className="font-body text-body-sm text-light-on-surface-variant">
                No server support tickets logged yet.
              </p>
            ) : (
              (overview?.tickets || []).map((t) => (
                <button
                  key={t.ticketRef}
                  type="button"
                  onClick={() => setSelectedTicketRef(t.ticketRef)}
                  className={`w-full p-3 rounded border text-left space-y-1 cursor-pointer ${
                    activeServerTicket?.ticketRef === t.ticketRef
                      ? 'border-light-primary bg-light-surface-container-low'
                      : 'border-light-outline-variant bg-light-surface hover:bg-light-surface-container-low'
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-mono-sm text-light-primary">{t.ticketRef}</span>
                    <span className="px-2 py-0.5 rounded bg-light-surface-container font-label text-label-sm">
                      {t.category}
                    </span>
                    {t.escalated && (
                      <span className="px-2 py-0.5 rounded bg-light-error-container text-light-on-error-container font-label text-label-sm">
                        Escalated
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded bg-warning-container text-on-warning-container font-label text-label-sm">
                      {t.status}
                    </span>
                  </div>
                  <p className="font-label text-label-md text-light-on-surface">{t.subject}</p>
                  <p className="font-body text-body-sm text-light-on-surface-variant truncate">
                    {t.customerName} ({t.customerEmail})
                  </p>
                </button>
              ))
            )}
          </div>

          <div className="lg:col-span-7 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
            {activeServerTicket ? (
              <>
                <div className="border-b border-light-outline-variant pb-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-title text-title-md text-light-on-surface">
                      {activeServerTicket.subject}
                    </h3>
                    <span className="font-mono text-mono-sm text-light-primary">
                      {activeServerTicket.ticketRef}
                    </span>
                  </div>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Customer: {activeServerTicket.customerName} ({activeServerTicket.customerEmail}) • Category: {activeServerTicket.category} • Priority: {activeServerTicket.priority.toUpperCase()}
                    {activeServerTicket.orderRef ? ` • Order: ${activeServerTicket.orderRef}` : ''}
                  </p>
                </div>

                <div className="space-y-2 max-h-64 overflow-y-auto">
                  {activeServerTicket.messages.map((m) => (
                    <div
                      key={m.id}
                      className={`p-3 rounded border text-body-sm font-body ${
                        m.senderRole === 'admin'
                          ? 'bg-light-surface-container-low border-light-primary/30'
                          : 'bg-light-surface border-light-outline-variant'
                      }`}
                    >
                      <div className="flex justify-between gap-2 mb-1">
                        <span className="font-label text-label-sm text-light-primary">{m.senderName}</span>
                        <span className="font-mono text-mono-sm text-light-on-surface-variant">
                          {new Date(m.createdAt).toLocaleString()}
                        </span>
                      </div>
                      <p>{m.body}</p>
                    </div>
                  ))}
                </div>

                <form onSubmit={handleAdminTicketReply} className="space-y-2 pt-2 border-t border-light-outline-variant">
                  <textarea
                    rows={3}
                    required
                    value={adminReplyBody}
                    onChange={(e) => setAdminReplyBody(e.target.value)}
                    placeholder="Write official Super Administrator response..."
                    className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex items-center gap-2 font-body text-body-sm cursor-pointer">
                      <input
                        type="checkbox"
                        checked={adminResolveOnReply}
                        onChange={(e) => setAdminResolveOnReply(e.target.checked)}
                      />
                      Mark ticket as resolved after sending
                    </label>
                    <button
                      type="submit"
                      disabled={sendingTicketReply}
                      className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md disabled:opacity-50 cursor-pointer"
                    >
                      {sendingTicketReply ? 'Sending...' : 'Send Admin Reply'}
                    </button>
                  </div>
                </form>
              </>
            ) : (
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Select a ticket on the left to inspect and respond.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Explicit Confirmation Modal for Super Admin Approvals */}
      {decidingProposal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="max-w-lg w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-headline text-headline-sm text-light-on-surface">
                Confirm Super Administrator Action
              </h3>
              <button
                type="button"
                onClick={() => setDecidingProposal(null)}
                className="text-light-on-surface-variant hover:text-light-on-surface cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low space-y-1">
              <p className="font-mono text-mono-sm text-light-primary">
                {decidingProposal.id} • {decidingProposal.actionType} • Target: {decidingProposal.targetRef}
              </p>
              <p className="font-title text-title-sm text-light-on-surface">{decidingProposal.title}</p>
              <p className="font-body text-body-sm text-light-on-surface-variant">{decidingProposal.rationale}</p>
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Administrator Decision Note</label>
              <input
                type="text"
                value={decisionNote}
                onChange={(e) => setDecisionNote(e.target.value)}
                placeholder="Optional audit note..."
                className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
              />
            </div>
            <label className="flex items-start gap-2 p-3 rounded border border-warning bg-warning-container/40 font-body text-body-sm cursor-pointer">
              <input
                type="checkbox"
                checked={explicitConfirmChecked}
                onChange={(e) => setExplicitConfirmChecked(e.target.checked)}
                className="mt-1"
              />
              <span>
                I explicitly approve this sensitive operation as verified OGS Market Super Administrator.
              </span>
            </label>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={submittingDecision}
                onClick={() => handleConfirmProposalDecision('reject')}
                className="px-4 py-2 rounded border border-light-error text-light-error font-label text-label-md cursor-pointer disabled:opacity-50"
              >
                Reject
              </button>
              <button
                type="button"
                disabled={submittingDecision || !explicitConfirmChecked}
                onClick={() => handleConfirmProposalDecision('approve')}
                className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md disabled:opacity-50 cursor-pointer"
              >
                {submittingDecision ? 'Executing...' : 'Approve & Execute'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
