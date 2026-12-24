import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDurableFirestoreReady, loadDurableStoreSnapshot, registerDurableHydrator, scheduleDurableStoreSave } from "./firebaseDurable.ts";
import { isEphemeralTmpAllowed } from "./durableCoordinator.ts";
import {
  getAdminPaymentOverview,
  getPaymentEnvironmentMode,
  listVerifiedPaidTransactions,
  runFinancialReconciliation,
} from "./payments.ts";
import {
  getAdminShippingOverview,
  getAdminSuppliersOverview,
  getSupplierHealthSummary,
  runPhysicalFulfilmentReconciliation,
} from "./suppliers.ts";
import { getAdminDigitalOverview, getDigitalHealthSummary } from "./digital.ts";
import {
  evaluateSubscriptionLifecycle,
  getAdminSubscriptionsOverview,
  getSubscriptionHealthSummary,
} from "./subscriptions.ts";
import {
  addOrSyncAdminNotification,
  listAllSupportTicketsForAdmin,
  syncOperationalNotifications,
} from "./assistant.ts";
import { buildAdvancedAnalyticsSnapshot, validateAnalyticsFilters } from "./analytics.ts";
import { getEmailServiceStatus } from "./email.ts";

export type WorkflowDomain =
  | "orders"
  | "payments"
  | "suppliers"
  | "digital"
  | "subscriptions"
  | "support"
  | "reports";

export type WorkflowStatus = "active" | "paused" | "failed" | "awaiting_approval";
export type WorkflowPermissionLevel = "auto_permitted" | "approval_required";
export type SchedulePreset = "manual" | "hourly" | "every_6h" | "daily" | "weekly" | "monthly";

export interface AutomationWorkflowRecord {
  id: string;
  name: string;
  domain: WorkflowDomain;
  description: string;
  reusesModule: string;
  permissionLevel: WorkflowPermissionLevel;
  status: WorkflowStatus;
  enabled: boolean;
  schedulePreset: SchedulePreset;
  intervalMinutes: number; // 0 for manual-only
  timeoutMs: number;
  maxRetries: number;
  requiresExternalCredentials: boolean;
  externalCredentialNote?: string;
  lastExecutionId?: string;
  lastRunAt?: string;
  lastRunOutcome?: "succeeded" | "failed" | "skipped_duplicate" | "awaiting_approval" | "degraded";
  lastRunSummary?: string;
  nextRunAt?: string;
  consecutiveFailures: number;
  totalRuns: number;
  totalFailures: number;
}

export interface WorkflowExecutionLog {
  executionId: string;
  workflowId: string;
  workflowName: string;
  domain: WorkflowDomain;
  trigger: "manual" | "scheduled" | "retry" | "event";
  idempotencyKey: string;
  actor: string;
  attempt: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  outcome: "succeeded" | "failed" | "skipped_duplicate" | "awaiting_approval" | "degraded";
  summary: string;
  findingsCount?: number;
  errorMessage?: string;
  details?: Record<string, unknown>;
}

export interface FailureQueueItem {
  id: string;
  executionId: string;
  workflowId: string;
  workflowName: string;
  domain: WorkflowDomain;
  idempotencyKey: string;
  failedAt: string;
  attemptsUsed: number;
  maxRetries: number;
  errorMessage: string;
  status: "pending_retry" | "max_retries_exceeded" | "resolved" | "dismissed";
  resolvedAt?: string;
  resolvedBy?: string;
}

export type ApprovalActionCategory =
  | "issue_refund"
  | "manual_payment_adjustment"
  | "supplier_account_change"
  | "product_deletion"
  | "customer_suspension"
  | "security_settings_change"
  | "super_admin_access_change";

export interface AutomationApprovalItem {
  id: string;
  actionCategory: ApprovalActionCategory;
  title: string;
  reason: string;
  requestedBy: string;
  requestedAt: string;
  status: "pending" | "approved" | "rejected";
  decidedBy?: string;
  decidedAt?: string;
  decisionNote?: string;
  payloadSummary?: string;
}

interface AutomationStore {
  workflows: AutomationWorkflowRecord[];
  executions: WorkflowExecutionLog[];
  failureQueue: FailureQueueItem[];
  approvals: AutomationApprovalItem[];
  recentIdempotencyKeys: Record<string, string>; // key -> ISO timestamp
  schedulerEnabled: boolean;
  lastSchedulerTickAt?: string;
}

const STORE_FILE = path.join(os.tmpdir(), "ogs-market-automation-v1.json");
const MAX_EXECUTIONS = 400;
const MAX_FAILURE_ITEMS = 150;
const IDEMPOTENCY_WINDOW_MS = 10 * 60 * 1000; // 10 minutes default replay protection
const DEFAULT_TIMEOUT_MS = 15_000;

function presetToMinutes(preset: SchedulePreset): number {
  switch (preset) {
    case "hourly":
      return 60;
    case "every_6h":
      return 360;
    case "daily":
      return 1440;
    case "weekly":
      return 10_080;
    case "monthly":
      return 43_200;
    default:
      return 0;
  }
}

function defaultWorkflows(): AutomationWorkflowRecord[] {
  const now = Date.now();
  const nextIn = (mins: number) => (mins > 0 ? new Date(now + mins * 60_000).toISOString() : undefined);
  return [
    {
      id: "wf-order-reconcile",
      name: "Order & Physical Fulfilment Reconciliation",
      domain: "orders",
      description:
        "Audits verified paid physical orders for missing fulfilment records, delayed shipments, failed supplier submissions, and pending return requests. Never submits duplicate supplier orders.",
      reusesModule: "server/suppliers.ts → runPhysicalFulfilmentReconciliation",
      permissionLevel: "auto_permitted",
      status: "active",
      enabled: true,
      schedulePreset: "hourly",
      intervalMinutes: 60,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxRetries: 3,
      requiresExternalCredentials: false,
      nextRunAt: nextIn(60),
      consecutiveFailures: 0,
      totalRuns: 0,
      totalFailures: 0,
    },
    {
      id: "wf-order-pending-reminder",
      name: "Pending Orders & Delayed Delivery Reminder",
      domain: "orders",
      description: "Scans open/delayed physical orders and raises operational alerts for admin follow-up.",
      reusesModule: "server/suppliers.ts → getAdminShippingOverview",
      permissionLevel: "auto_permitted",
      status: "active",
      enabled: true,
      schedulePreset: "every_6h",
      intervalMinutes: 360,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxRetries: 3,
      requiresExternalCredentials: false,
      nextRunAt: nextIn(360),
      consecutiveFailures: 0,
      totalRuns: 0,
      totalFailures: 0,
    },
    {
      id: "wf-payment-reconcile",
      name: "Payment Status Reconciliation & Anomaly Check",
      domain: "payments",
      description:
        "Reconciles verified transactions, detects failed/pending/duplicate payments, currency mismatches, and webhook anomalies. Refunds always require manual Super Admin approval.",
      reusesModule: "server/payments.ts → runFinancialReconciliation",
      permissionLevel: "auto_permitted",
      status: "active",
      enabled: true,
      schedulePreset: "hourly",
      intervalMinutes: 60,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxRetries: 3,
      requiresExternalCredentials: false,
      nextRunAt: nextIn(60),
      consecutiveFailures: 0,
      totalRuns: 0,
      totalFailures: 0,
    },
    {
      id: "wf-failed-payment-summary",
      name: "Failed & Pending Payment Alert Summary",
      domain: "payments",
      description: "Summarizes failed, stuck-pending, and disputed transactions for rapid review.",
      reusesModule: "server/payments.ts → getAdminPaymentOverview",
      permissionLevel: "auto_permitted",
      status: "active",
      enabled: true,
      schedulePreset: "daily",
      intervalMinutes: 1440,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxRetries: 3,
      requiresExternalCredentials: false,
      nextRunAt: nextIn(1440),
      consecutiveFailures: 0,
      totalRuns: 0,
      totalFailures: 0,
    },
    {
      id: "wf-supplier-health-sync",
      name: "Supplier Health, Outage Detection & Performance",
      domain: "suppliers",
      description:
        "Monitors configured supplier connections, failed API requests, and stock/price sync readiness without placing duplicate orders.",
      reusesModule: "server/suppliers.ts → getSupplierHealthSummary / getAdminSuppliersOverview",
      permissionLevel: "auto_permitted",
      status: "active",
      enabled: true,
      schedulePreset: "every_6h",
      intervalMinutes: 360,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxRetries: 3,
      requiresExternalCredentials: true,
      externalCredentialNote: "Live stock/price pulls require SUPPLIER_DEFAULT_API_KEY or SUPPLIER_SANDBOX_API_KEY.",
      nextRunAt: nextIn(360),
      consecutiveFailures: 0,
      totalRuns: 0,
      totalFailures: 0,
    },
    {
      id: "wf-digital-delivery-audit",
      name: "Digital Vault Integrity & Failed Delivery Check",
      domain: "digital",
      description:
        "Checks digital delivery records for failed email dispatches, revoked access, download limits, and ensures no unverified payment has an active entitlement.",
      reusesModule: "server/digital.ts → getAdminDigitalOverview / getDigitalHealthSummary",
      permissionLevel: "auto_permitted",
      status: "active",
      enabled: true,
      schedulePreset: "hourly",
      intervalMinutes: 60,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxRetries: 3,
      requiresExternalCredentials: false,
      nextRunAt: nextIn(60),
      consecutiveFailures: 0,
      totalRuns: 0,
      totalFailures: 0,
    },
    {
      id: "wf-subscription-lifecycle",
      name: "Subscription Lifecycle, Expiry & Renewal Sweep",
      domain: "subscriptions",
      description:
        "Evaluates active subscriptions for upcoming renewals, expirations, failed activations, and reminder status. Reuses the single SUBSCRIPTION_SUPPLIER_PARTNER_KEY configuration.",
      reusesModule: "server/subscriptions.ts → evaluateSubscriptionLifecycle",
      permissionLevel: "auto_permitted",
      status: "active",
      enabled: true,
      schedulePreset: "every_6h",
      intervalMinutes: 360,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxRetries: 3,
      requiresExternalCredentials: true,
      externalCredentialNote: "Live supplier activation/renewal requires single SUBSCRIPTION_SUPPLIER_PARTNER_KEY + email provider.",
      nextRunAt: nextIn(360),
      consecutiveFailures: 0,
      totalRuns: 0,
      totalFailures: 0,
    },
    {
      id: "wf-support-triage",
      name: "Support Ticket Triage, Urgency & Escalation",
      domain: "support",
      description:
        "Identifies unanswered tickets (>24h), detects complaint urgency and order-linked references, generates safe non-promising reply drafts, and escalates serious issues to Admin notifications.",
      reusesModule: "server/assistant.ts → listAllSupportTicketsForAdmin / addOrSyncAdminNotification",
      permissionLevel: "auto_permitted",
      status: "active",
      enabled: true,
      schedulePreset: "hourly",
      intervalMinutes: 60,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxRetries: 3,
      requiresExternalCredentials: false,
      nextRunAt: nextIn(60),
      consecutiveFailures: 0,
      totalRuns: 0,
      totalFailures: 0,
    },
    {
      id: "wf-daily-sales-report",
      name: "Daily Sales & Financial Summary Report",
      domain: "reports",
      description: "Generates a verified daily summary of gross sales, refunds, orders, and operational alerts.",
      reusesModule: "server/analytics.ts → buildAdvancedAnalyticsSnapshot",
      permissionLevel: "auto_permitted",
      status: "active",
      enabled: true,
      schedulePreset: "daily",
      intervalMinutes: 1440,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxRetries: 2,
      requiresExternalCredentials: false,
      nextRunAt: nextIn(1440),
      consecutiveFailures: 0,
      totalRuns: 0,
      totalFailures: 0,
    },
    {
      id: "wf-weekly-business-report",
      name: "Weekly Business & Operations Report",
      domain: "reports",
      description: "Compiles weekly revenue, customer retention, supplier health, subscription status, and support metrics.",
      reusesModule: "server/analytics.ts → buildAdvancedAnalyticsSnapshot",
      permissionLevel: "auto_permitted",
      status: "active",
      enabled: true,
      schedulePreset: "weekly",
      intervalMinutes: 10_080,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxRetries: 2,
      requiresExternalCredentials: false,
      nextRunAt: nextIn(10_080),
      consecutiveFailures: 0,
      totalRuns: 0,
      totalFailures: 0,
    },
    {
      id: "wf-monthly-financial-report",
      name: "Monthly Financial Reconciliation Summary",
      domain: "reports",
      description: "Generates monthly verified sales, refunds, operating expenses, and estimated net profit snapshot.",
      reusesModule: "server/analytics.ts → buildAdvancedAnalyticsSnapshot",
      permissionLevel: "auto_permitted",
      status: "paused",
      enabled: false,
      schedulePreset: "monthly",
      intervalMinutes: 43_200,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxRetries: 2,
      requiresExternalCredentials: false,
      consecutiveFailures: 0,
      totalRuns: 0,
      totalFailures: 0,
    },
    {
      id: "wf-notification-sync",
      name: "Central Operational Notification Sync",
      domain: "support",
      description: "Synchronizes critical payment, supplier, digital, subscription, and security alerts into the Admin notification centre.",
      reusesModule: "server/assistant.ts → syncOperationalNotifications",
      permissionLevel: "auto_permitted",
      status: "active",
      enabled: true,
      schedulePreset: "hourly",
      intervalMinutes: 60,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxRetries: 3,
      requiresExternalCredentials: false,
      nextRunAt: nextIn(60),
      consecutiveFailures: 0,
      totalRuns: 0,
      totalFailures: 0,
    },
    {
      id: "wf-approval-refunds",
      name: "Refund Execution & Manual Payment Adjustments",
      domain: "payments",
      description: "Sensitive financial operations are strictly gated behind explicit Super Admin approval.",
      reusesModule: "Approval Queue (manual decision only)",
      permissionLevel: "approval_required",
      status: "awaiting_approval",
      enabled: false,
      schedulePreset: "manual",
      intervalMinutes: 0,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxRetries: 1,
      requiresExternalCredentials: true,
      externalCredentialNote: "Live gateway refund execution requires approved gateway API credentials.",
      consecutiveFailures: 0,
      totalRuns: 0,
      totalFailures: 0,
    },
  ];
}

function loadStore(): AutomationStore {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8")) as Partial<AutomationStore>;
      return {
        workflows: Array.isArray(parsed.workflows) && parsed.workflows.length > 0 ? parsed.workflows : defaultWorkflows(),
        executions: Array.isArray(parsed.executions) ? parsed.executions : [],
        failureQueue: Array.isArray(parsed.failureQueue) ? parsed.failureQueue : [],
        approvals: Array.isArray(parsed.approvals) ? parsed.approvals : [],
        recentIdempotencyKeys:
          parsed.recentIdempotencyKeys && typeof parsed.recentIdempotencyKeys === "object"
            ? parsed.recentIdempotencyKeys
            : {},
        schedulerEnabled: typeof parsed.schedulerEnabled === "boolean" ? parsed.schedulerEnabled : true,
        lastSchedulerTickAt: parsed.lastSchedulerTickAt,
      };
    }
  } catch {
    // Recreate clean default store if unreadable
  }
  return {
    workflows: defaultWorkflows(),
    executions: [],
    failureQueue: [],
    approvals: [],
    recentIdempotencyKeys: {},
    schedulerEnabled: true,
  };
}

const store: AutomationStore = loadStore();
const runningWorkflowIds = new Set<string>();
let schedulerHandle: NodeJS.Timeout | null = null;

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<AutomationStore>>("automation_store");
  if (!snap || typeof snap !== "object") return;
  Object.assign(store, snap);
});

function saveStore() {
  try {
    if (store.executions.length > MAX_EXECUTIONS) store.executions.length = MAX_EXECUTIONS;
    if (store.failureQueue.length > MAX_FAILURE_ITEMS) store.failureQueue.length = MAX_FAILURE_ITEMS;
    // Prune stale idempotency keys older than 24h
    const cutoff = Date.now() - 24 * 60 * 60_000;
    for (const [k, iso] of Object.entries(store.recentIdempotencyKeys)) {
      if (Date.parse(iso) < cutoff) delete store.recentIdempotencyKeys[k];
    }
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("automation_store", store);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[automation] Refusing ephemeral /tmp write in production because durable Firestore is not ready.");
      return;
    }
    fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), { mode: 0o600 });
  } catch {
    // Best-effort tmp persistence only when FIREBASE_SERVICE_ACCOUNT_JSON is missing
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Workflow "${label}" timed out after ${ms}ms`));
    }, ms);
    promise
      .then((v) => {
        clearTimeout(timer);
        resolve(v);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function buildSafeSupportDraft(category: string, hasOrderRef: boolean): string {
  const refNote = hasOrderRef ? "regarding your referenced order " : "";
  switch (category) {
    case "payment_billing":
      return `Thank you for contacting OGS Market ${refNote}. We have received your billing enquiry and our team is checking the verified payment record. Please note we will confirm any next steps after review.`;
    case "order_shipping":
      return `Thank you for reaching out ${refNote}. We have logged your shipping enquiry and are reviewing the latest verified carrier tracking update. We will update you shortly.`;
    case "digital_delivery":
      return `Thank you for contacting OGS Market ${refNote}. We are reviewing your verified digital purchase entitlement and download access logs and will follow up promptly.`;
    case "subscription":
      return `Thank you for your message ${refNote}. Our team is verifying your subscription status with our fulfilment record and will respond with an update shortly.`;
    default:
      return `Thank you for contacting OGS Market ${refNote}. Your ticket has been received and categorized for review by our support team. We will get back to you as soon as possible.`;
  }
}

async function runWorkflowHandler(
  workflowId: string,
  actor: string,
): Promise<{
  outcome: "succeeded" | "degraded" | "awaiting_approval";
  summary: string;
  findingsCount: number;
  details: Record<string, unknown>;
}> {
  switch (workflowId) {
    case "wf-order-reconcile": {
      const recon = runPhysicalFulfilmentReconciliation(actor);
      const missingCount = recon.missingFulfilmentCount || recon.missingFulfilmentOrders.length;
      return {
        outcome: recon.healthy && missingCount === 0 ? "succeeded" : "degraded",
        summary: `Reconciled ${recon.totalPaidPhysicalTransactions} paid physical tx(s): ${missingCount} missing fulfilment record(s), ${recon.totalTrackedOrders} tracked order(s). Zero duplicate orders submitted.`,
        findingsCount: missingCount,
        details: {
          missingCount,
          totalPaidPhysicalTransactions: recon.totalPaidPhysicalTransactions,
          totalTrackedOrders: recon.totalTrackedOrders,
          healthy: recon.healthy,
        },
      };
    }
    case "wf-order-pending-reminder": {
      const shipOv = getAdminShippingOverview();
      const delayed = shipOv.orders.filter(
        (o) =>
          o.trackingStage === "processing_delayed" ||
          o.trackingStage === "delivery_failed" ||
          o.trackingStage === "failed_fulfilment",
      ).length;
      const pending = shipOv.orders.filter(
        (o) => o.trackingStage === "awaiting_supplier_submission" || o.trackingStage === "payment_confirmed",
      ).length;
      if (delayed > 0) {
        addOrSyncAdminNotification({
          sourceKey: "auto:delayed-orders",
          severity: "high",
          category: "supplier",
          title: `${delayed} delayed or failed physical delivery(ies)`,
          message: `Automation detected ${delayed} delayed/failed delivery order(s) and ${pending} pending fulfilment order(s).`,
        });
      }
      return {
        outcome: delayed > 0 ? "degraded" : "succeeded",
        summary: `Checked ${shipOv.orders.length} physical order(s): ${pending} awaiting action, ${delayed} delayed/failed.`,
        findingsCount: delayed + pending,
        details: { totalOrders: shipOv.orders.length, pending, delayed },
      };
    }
    case "wf-payment-reconcile": {
      const recon = runFinancialReconciliation(actor);
      const issues =
        (recon.anomalies?.length || 0) +
        (recon.currencyMismatchCount || 0) +
        (recon.syncFailedCount || 0);
      return {
        outcome: issues > 0 ? "degraded" : "succeeded",
        summary: `Checked ${recon.totalTransactions} tx(s): ${recon.succeededCount} succeeded, ${recon.pendingCount} pending, ${recon.failedOrCancelledCount} failed, ${recon.duplicateWebhooksBlocked} dup webhook(s) blocked, ${issues} anomaly/mismatch item(s).`,
        findingsCount: issues,
        details: {
          totalTransactions: recon.totalTransactions,
          succeededCount: recon.succeededCount,
          pendingCount: recon.pendingCount,
          duplicateWebhooksBlocked: recon.duplicateWebhooksBlocked,
          anomalies: issues,
        },
      };
    }
    case "wf-failed-payment-summary": {
      const payOv = getAdminPaymentOverview();
      const failed = payOv.transactions.filter((t) => t.status === "failed").length;
      const pending = payOv.transactions.filter((t) => t.status === "pending").length;
      const disputes = payOv.disputes.filter((d) => d.status === "open" || d.status === "under_review").length;
      return {
        outcome: failed > 0 || disputes > 0 ? "degraded" : "succeeded",
        summary: `Payment alert summary: ${failed} failed, ${pending} pending, ${disputes} open dispute(s). Environment: ${getPaymentEnvironmentMode()}.`,
        findingsCount: failed + pending + disputes,
        details: { failed, pending, disputes },
      };
    }
    case "wf-supplier-health-sync": {
      const health = getSupplierHealthSummary();
      const ov = getAdminSuppliersOverview();
      const hasSupplierKey = Boolean(
        (process.env.SUPPLIER_DEFAULT_API_KEY || "").trim() ||
          (process.env.SUPPLIER_SANDBOX_API_KEY || "").trim(),
      );
      const failingSuppliers = ov.suppliers.filter((s) => (s.stats?.ordersFailed || 0) > 0 || Boolean(s.lastError)).length;
      return {
        outcome: failingSuppliers > 0 || !hasSupplierKey ? "degraded" : "succeeded",
        summary: hasSupplierKey
          ? `Checked ${ov.suppliers.length} supplier(s); ${failingSuppliers} reporting failures.`
          : `Checked ${ov.suppliers.length} supplier(s). Live stock/price sync awaits supplier API credentials (SUPPLIER_DEFAULT_API_KEY).`,
        findingsCount: failingSuppliers,
        details: { suppliersCount: ov.suppliers.length, failingSuppliers, hasSupplierKey, health },
      };
    }
    case "wf-digital-delivery-audit": {
      const digOv = getAdminDigitalOverview();
      const digHealth = getDigitalHealthSummary();
      const verifiedTxRefs = new Set(listVerifiedPaidTransactions().map((t) => t.txRef));
      const failedEmailDeliveries = digOv.deliveries.filter((d) => d.emailStatus === "failed").length;
      const revoked = digOv.deliveries.filter((d) => d.status === "revoked").length;
      const unverifiedLeakCheck = digOv.deliveries.filter(
        (d) => d.status === "active" && !verifiedTxRefs.has(d.txRef),
      ).length;
      if (unverifiedLeakCheck > 0) {
        addOrSyncAdminNotification({
          sourceKey: "auto:digital-unverified-active",
          severity: "critical",
          category: "digital",
          title: "Security Alert: Active digital entitlement without verified payment",
          message: `${unverifiedLeakCheck} digital delivery record(s) require immediate review.`,
        });
      }
      return {
        outcome: unverifiedLeakCheck > 0 || failedEmailDeliveries > 0 ? "degraded" : "succeeded",
        summary: `Audited ${digOv.deliveries.length} digital delivery(ies): ${failedEmailDeliveries} failed email(s), ${revoked} revoked, ${unverifiedLeakCheck} unverified active (must be 0).`,
        findingsCount: failedEmailDeliveries + unverifiedLeakCheck,
        details: { total: digOv.deliveries.length, failedEmailDeliveries, revoked, unverifiedLeakCheck, digHealth },
      };
    }
    case "wf-subscription-lifecycle": {
      const sweep = await evaluateSubscriptionLifecycle({ actor });
      const subHealth = getSubscriptionHealthSummary();
      const subOv = getAdminSubscriptionsOverview();
      const partnerKeySet = Boolean((process.env.SUBSCRIPTION_SUPPLIER_PARTNER_KEY || "").trim());
      const failedSubs = subOv.records.filter(
        (r) => r.status === "failed_activation",
      ).length;
      return {
        outcome: failedSubs > 0 || !partnerKeySet ? "degraded" : "succeeded",
        summary: `Lifecycle sweep ran: ${sweep.expiredCount} expired, ${sweep.remindersSent} reminder(s) queued/sent, ${failedSubs} failed renewal/activation(s). Single partner key configured: ${partnerKeySet}.`,
        findingsCount: sweep.expiredCount + failedSubs,
        details: { ...sweep, failedSubs, partnerKeySet, subHealth },
      };
    }
    case "wf-support-triage": {
      const tickets = listAllSupportTicketsForAdmin();
      const now = Date.now();
      const openTickets = tickets.filter((t) => t.status === "open");
      const unanswered24h = openTickets.filter((t) => now - Date.parse(t.createdAt) > 24 * 60 * 60_000);
      const urgentTickets = openTickets.filter((t) => t.priority === "urgent" || t.escalated);
      const orderLinked = openTickets.filter((t) => Boolean(t.orderRef));
      const draftsGenerated = openTickets.slice(0, 5).map((t) => ({
        ticketRef: t.ticketRef,
        category: t.category,
        priority: t.priority,
        orderRef: t.orderRef || null,
        safeDraftNoPromises: buildSafeSupportDraft(t.category, Boolean(t.orderRef)),
      }));
      if (urgentTickets.length > 0 || unanswered24h.length > 0) {
        addOrSyncAdminNotification({
          sourceKey: "auto:support-escalation",
          severity: urgentTickets.length > 0 ? "high" : "warning",
          category: "complaint",
          title: `Support Attention: ${urgentTickets.length} urgent, ${unanswered24h.length} unanswered >24h`,
          message: `AI triage found ${openTickets.length} open ticket(s) (${orderLinked.length} order-linked). Draft responses avoid refund/compensation promises.`,
        });
      }
      return {
        outcome: urgentTickets.length > 0 || unanswered24h.length > 0 ? "degraded" : "succeeded",
        summary: `Triaged ${tickets.length} ticket(s): ${openTickets.length} open, ${urgentTickets.length} urgent/escalated, ${unanswered24h.length} unanswered >24h, ${draftsGenerated.length} safe draft(s) prepared.`,
        findingsCount: urgentTickets.length + unanswered24h.length,
        details: { openCount: openTickets.length, urgentCount: urgentTickets.length, unanswered24h: unanswered24h.length, draftsGenerated },
      };
    }
    case "wf-daily-sales-report":
    case "wf-weekly-business-report":
    case "wf-monthly-financial-report": {
      const gran =
        workflowId === "wf-daily-sales-report"
          ? "daily"
          : workflowId === "wf-weekly-business-report"
            ? "weekly"
            : "monthly";
      const fv = validateAnalyticsFilters({ granularity: gran });
      if (!fv.ok) throw new Error(fv.error);
      const snap = buildAdvancedAnalyticsSnapshot(fv.filters);
      return {
        outcome: "succeeded",
        summary: `${gran.toUpperCase()} report generated: ${snap.kpis.totalOrders} verified order(s), $${snap.kpis.grossVerifiedSalesUsd.toFixed(2)} gross sales, $${snap.kpis.refundsUsd.toFixed(2)} refunds, $${snap.kpis.estimatedProfitUsd.toFixed(2)} est. profit.`,
        findingsCount: snap.kpis.totalOrders,
        details: {
          granularity: gran,
          totalOrders: snap.kpis.totalOrders,
          grossVerifiedSalesUsd: snap.kpis.grossVerifiedSalesUsd,
          refundsUsd: snap.kpis.refundsUsd,
          estimatedProfitUsd: snap.kpis.estimatedProfitUsd,
          fxSource: snap.fxRates.source,
        },
      };
    }
    case "wf-notification-sync": {
      const synced = syncOperationalNotifications([]);
      return {
        outcome: "succeeded",
        summary: `Operational notifications synchronized (${synced.notifications.length} total, ${synced.unreadCount} unread, ${synced.criticalCount} critical).`,
        findingsCount: synced.unreadCount,
        details: {
          total: synced.notifications.length,
          unread: synced.unreadCount,
          critical: synced.criticalCount,
        },
      };
    }
    default:
      return {
        outcome: "awaiting_approval",
        summary: "This workflow requires explicit Super Admin approval and cannot execute automatically.",
        findingsCount: 0,
        details: { permissionLevel: "approval_required" },
      };
  }
}

export async function executeWorkflow(params: {
  workflowId: string;
  trigger: "manual" | "scheduled" | "retry" | "event";
  actor: string;
  idempotencyKey?: string;
  attempt?: number;
}): Promise<{ ok: boolean; statusCode: number; execution?: WorkflowExecutionLog; error?: string }> {
  const wf = store.workflows.find((w) => w.id === params.workflowId);
  if (!wf) return { ok: false, statusCode: 404, error: `Workflow "${params.workflowId}" not found.` };

  if (wf.permissionLevel === "approval_required") {
    return {
      ok: false,
      statusCode: 403,
      error: "This workflow performs sensitive operations and requires explicit Super Admin approval.",
    };
  }

  const idemKey =
    (params.idempotencyKey || "").trim().slice(0, 96) ||
    (params.trigger === "scheduled"
      ? `sched:${wf.id}:${new Date().toISOString().slice(0, 13)}`
      : `man:${wf.id}:${crypto.randomBytes(6).toString("hex")}`);

  // Replay / duplicate protection
  const prevIso = store.recentIdempotencyKeys[idemKey];
  if (prevIso && Date.now() - Date.parse(prevIso) < IDEMPOTENCY_WINDOW_MS) {
    const dupLog: WorkflowExecutionLog = {
      executionId: `exec_${crypto.randomBytes(6).toString("hex")}`,
      workflowId: wf.id,
      workflowName: wf.name,
      domain: wf.domain,
      trigger: params.trigger,
      idempotencyKey: idemKey,
      actor: params.actor,
      attempt: params.attempt || 1,
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 0,
      outcome: "skipped_duplicate",
      summary: `Duplicate execution blocked by idempotency key (${idemKey}).`,
    };
    store.executions.unshift(dupLog);
    saveStore();
    return { ok: true, statusCode: 200, execution: dupLog };
  }

  if (runningWorkflowIds.has(wf.id)) {
    return {
      ok: false,
      statusCode: 409,
      error: `Workflow "${wf.name}" is already executing. Duplicate concurrent run prevented.`,
    };
  }

  const executionId = `exec_${crypto.randomBytes(6).toString("hex")}`;
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const attempt = params.attempt || 1;
  runningWorkflowIds.add(wf.id);
  wf.totalRuns += 1;

  try {
    const res = await withTimeout(
      runWorkflowHandler(wf.id, params.actor),
      wf.timeoutMs || DEFAULT_TIMEOUT_MS,
      wf.name,
    );
    const finishedAt = new Date().toISOString();
    const log: WorkflowExecutionLog = {
      executionId,
      workflowId: wf.id,
      workflowName: wf.name,
      domain: wf.domain,
      trigger: params.trigger,
      idempotencyKey: idemKey,
      actor: params.actor,
      attempt,
      startedAt,
      finishedAt,
      durationMs: Date.now() - startedMs,
      outcome: res.outcome,
      summary: res.summary,
      findingsCount: res.findingsCount,
      details: res.details,
    };
    wf.lastExecutionId = executionId;
    wf.lastRunAt = finishedAt;
    wf.lastRunOutcome = res.outcome;
    wf.lastRunSummary = res.summary;
    wf.consecutiveFailures = 0;
    if (wf.enabled && wf.intervalMinutes > 0) {
      wf.status = "active";
      wf.nextRunAt = new Date(Date.now() + wf.intervalMinutes * 60_000).toISOString();
    }
    store.recentIdempotencyKeys[idemKey] = finishedAt;
    store.executions.unshift(log);
    saveStore();
    return { ok: true, statusCode: 200, execution: log };
  } catch (err) {
    const finishedAt = new Date().toISOString();
    const msg = err instanceof Error ? err.message : String(err);
    wf.lastExecutionId = executionId;
    wf.lastRunAt = finishedAt;
    wf.lastRunOutcome = "failed";
    wf.lastRunSummary = msg;
    wf.consecutiveFailures += 1;
    wf.totalFailures += 1;
    wf.status = "failed";

    const log: WorkflowExecutionLog = {
      executionId,
      workflowId: wf.id,
      workflowName: wf.name,
      domain: wf.domain,
      trigger: params.trigger,
      idempotencyKey: idemKey,
      actor: params.actor,
      attempt,
      startedAt,
      finishedAt,
      durationMs: Date.now() - startedMs,
      outcome: "failed",
      summary: `Workflow failed: ${msg}`,
      errorMessage: msg,
    };
    store.executions.unshift(log);
    store.failureQueue.unshift({
      id: `fail_${crypto.randomBytes(5).toString("hex")}`,
      executionId,
      workflowId: wf.id,
      workflowName: wf.name,
      domain: wf.domain,
      idempotencyKey: idemKey,
      failedAt: finishedAt,
      attemptsUsed: attempt,
      maxRetries: wf.maxRetries,
      errorMessage: msg,
      status: attempt >= wf.maxRetries ? "max_retries_exceeded" : "pending_retry",
    });
    addOrSyncAdminNotification({
      sourceKey: `auto:wf-fail:${wf.id}`,
      severity: "high",
      category: "system",
      title: `Automation Failed: ${wf.name}`,
      message: `${msg} (Attempt ${attempt}/${wf.maxRetries}).`,
    });
    saveStore();
    return { ok: false, statusCode: 500, execution: log, error: msg };
  } finally {
    runningWorkflowIds.delete(wf.id);
  }
}

export async function retryFailureQueueItem(
  failureId: string,
  actor: string,
): Promise<{ ok: boolean; statusCode: number; error?: string; execution?: WorkflowExecutionLog }> {
  const item = store.failureQueue.find((f) => f.id === failureId);
  if (!item) return { ok: false, statusCode: 404, error: "Failure queue item not found." };
  if (item.status === "resolved" || item.status === "dismissed") {
    return { ok: false, statusCode: 400, error: "This failure item is already closed." };
  }
  if (item.attemptsUsed >= item.maxRetries) {
    item.status = "max_retries_exceeded";
    saveStore();
    return {
      ok: false,
      statusCode: 400,
      error: `Retry limit reached (${item.attemptsUsed}/${item.maxRetries}). Manual investigation required to prevent infinite retry loops.`,
    };
  }
  const nextAttempt = item.attemptsUsed + 1;
  const res = await executeWorkflow({
    workflowId: item.workflowId,
    trigger: "retry",
    actor,
    idempotencyKey: `retry:${item.id}:a${nextAttempt}`,
    attempt: nextAttempt,
  });
  item.attemptsUsed = nextAttempt;
  if (res.ok) {
    item.status = "resolved";
    item.resolvedAt = new Date().toISOString();
    item.resolvedBy = actor;
  } else if (nextAttempt >= item.maxRetries) {
    item.status = "max_retries_exceeded";
  }
  saveStore();
  return res;
}

export function updateWorkflowConfig(
  workflowId: string,
  patch: {
    enabled?: boolean;
    schedulePreset?: SchedulePreset;
    maxRetries?: number;
    timeoutMs?: number;
  },
): { ok: true; workflow: AutomationWorkflowRecord } | { ok: false; statusCode: number; error: string } {
  const wf = store.workflows.find((w) => w.id === workflowId);
  if (!wf) return { ok: false, statusCode: 404, error: "Workflow not found." };
  if (wf.permissionLevel === "approval_required" && patch.enabled === true) {
    return {
      ok: false,
      statusCode: 403,
      error: "Approval-required workflows cannot be switched to automatic execution.",
    };
  }
  if (patch.schedulePreset) {
    wf.schedulePreset = patch.schedulePreset;
    wf.intervalMinutes = presetToMinutes(patch.schedulePreset);
  }
  if (typeof patch.enabled === "boolean") {
    wf.enabled = patch.enabled;
    wf.status = patch.enabled ? "active" : "paused";
  }
  if (typeof patch.maxRetries === "number" && Number.isFinite(patch.maxRetries)) {
    wf.maxRetries = Math.max(1, Math.min(5, Math.floor(patch.maxRetries)));
  }
  if (typeof patch.timeoutMs === "number" && Number.isFinite(patch.timeoutMs)) {
    wf.timeoutMs = Math.max(2000, Math.min(60_000, Math.floor(patch.timeoutMs)));
  }
  wf.nextRunAt =
    wf.enabled && wf.intervalMinutes > 0
      ? new Date(Date.now() + wf.intervalMinutes * 60_000).toISOString()
      : undefined;
  saveStore();
  return { ok: true, workflow: wf };
}

export function createApprovalRequest(params: {
  actionCategory: ApprovalActionCategory;
  title: string;
  reason: string;
  requestedBy: string;
  payloadSummary?: string;
}): AutomationApprovalItem {
  const item: AutomationApprovalItem = {
    id: `apr_${crypto.randomBytes(5).toString("hex")}`,
    actionCategory: params.actionCategory,
    title: params.title.trim().slice(0, 120),
    reason: params.reason.trim().slice(0, 400),
    requestedBy: params.requestedBy,
    requestedAt: new Date().toISOString(),
    status: "pending",
    payloadSummary: params.payloadSummary?.slice(0, 300),
  };
  store.approvals.unshift(item);
  addOrSyncAdminNotification({
    sourceKey: `auto:approval:${item.id}`,
    severity: "high",
    category: "approval",
    title: `Approval Required: ${item.title}`,
    message: `${item.actionCategory.replace(/_/g, " ")} requested by ${item.requestedBy}. Explicit Super Admin decision required.`,
  });
  saveStore();
  return item;
}

export function decideApprovalRequest(params: {
  approvalId: string;
  decision: "approved" | "rejected";
  decidedBy: string;
  decisionNote?: string;
}): { ok: true; approval: AutomationApprovalItem } | { ok: false; statusCode: number; error: string } {
  const item = store.approvals.find((a) => a.id === params.approvalId);
  if (!item) return { ok: false, statusCode: 404, error: "Approval request not found." };
  if (item.status !== "pending") {
    return { ok: false, statusCode: 409, error: "This approval request has already been decided." };
  }
  item.status = params.decision;
  item.decidedBy = params.decidedBy;
  item.decidedAt = new Date().toISOString();
  item.decisionNote = params.decisionNote?.slice(0, 300);
  saveStore();
  return { ok: true, approval: item };
}

export function buildGroundedOperationsBriefing() {
  const paidTxs = listVerifiedPaidTransactions();
  const payOv = getAdminPaymentOverview();
  const shipOv = getAdminShippingOverview();
  const digOv = getAdminDigitalOverview();
  const subOv = getAdminSubscriptionsOverview();
  const supOv = getAdminSuppliersOverview();
  const tickets = listAllSupportTicketsForAdmin();
  const emailStatus = getEmailServiceStatus();

  const pendingOrders = shipOv.orders.filter(
    (o) => o.trackingStage === "awaiting_supplier_submission" || o.trackingStage === "payment_confirmed",
  ).length;
  const delayedDeliveries = shipOv.orders.filter(
    (o) =>
      o.trackingStage === "processing_delayed" ||
      o.trackingStage === "delivery_failed" ||
      o.trackingStage === "failed_fulfilment",
  ).length;
  const failedPayments = payOv.transactions.filter((t) => t.status === "failed").length;
  const openTickets = tickets.filter((t) => t.status === "open").length;
  const urgentTickets = tickets.filter((t) => t.status === "open" && (t.priority === "urgent" || t.escalated)).length;
  const pendingApprovals = store.approvals.filter((a) => a.status === "pending").length;
  const pendingFailures = store.failureQueue.filter((f) => f.status !== "resolved" && f.status !== "dismissed").length;

  const confirmedFacts = [
    `Verified paid transactions recorded: ${paidTxs.length} (environment mode: ${getPaymentEnvironmentMode()}).`,
    `Failed payment transactions recorded: ${failedPayments}.`,
    `Physical fulfilment orders tracked: ${shipOv.orders.length} (${pendingOrders} pending, ${delayedDeliveries} delayed/failed).`,
    `Digital deliveries tracked: ${digOv.deliveries.length}.`,
    `Subscriptions tracked: ${subOv.records.length}.`,
    `Open support tickets: ${openTickets} (${urgentTickets} urgent/escalated).`,
    `Suppliers registered: ${supOv.suppliers.length}.`,
    `Automation failure queue items open: ${pendingFailures}; pending Super Admin approvals: ${pendingApprovals}.`,
  ];

  const estimatesAndUnconfigured = [
    `Live payment gateways: unconfigured (running in ${getPaymentEnvironmentMode()} mode).`,
    `Physical supplier API key present: ${Boolean((process.env.SUPPLIER_DEFAULT_API_KEY || "").trim() || (process.env.SUPPLIER_SANDBOX_API_KEY || "").trim())}.`,
    `Single subscription partner key present: ${Boolean((process.env.SUBSCRIPTION_SUPPLIER_PARTNER_KEY || "").trim())}.`,
    `Email service configured flag: ${emailStatus.configured} (provider: ${emailStatus.provider}; live inbox delivery unverified).`,
    "Scheduler runs in-process inside the Node server (pauses if the server stops; no paid external cron service used).",
  ];

  const recommendations: string[] = [];
  if (pendingApprovals > 0) {
    recommendations.push(`Review ${pendingApprovals} pending sensitive action approval(s) in the Approval Queue.`);
  }
  if (pendingFailures > 0) {
    recommendations.push(`Investigate ${pendingFailures} open item(s) in the automation failure queue.`);
  }
  if (delayedDeliveries > 0) {
    recommendations.push(`Follow up on ${delayedDeliveries} delayed/failed physical delivery order(s).`);
  }
  if (failedPayments > 0) {
    recommendations.push(`Inspect ${failedPayments} failed payment transaction(s) for gateway or currency errors.`);
  }
  if (urgentTickets > 0) {
    recommendations.push(`Respond to ${urgentTickets} urgent/escalated customer complaint ticket(s) promptly.`);
  }
  if (recommendations.length === 0) {
    recommendations.push("No urgent operational anomalies detected in current server records.");
  }

  return {
    generatedAt: new Date().toISOString(),
    confirmedFacts,
    estimatesAndUnconfigured,
    recommendations,
    guardrail:
      "AI summaries are strictly read-only. Refunds, payment adjustments, supplier account changes, deletions, suspensions, and security/admin access changes always require explicit Super Admin approval.",
  };
}

export function getAutomationOverview() {
  return {
    generatedAt: new Date().toISOString(),
    scheduler: {
      mode: "in_process_node_interval",
      enabled: store.schedulerEnabled,
      active: Boolean(schedulerHandle),
      tickIntervalMinutes: 5,
      lastTickAt: store.lastSchedulerTickAt || null,
      note: "Uses zero paid third-party services. Active only while this Node.js server process is running.",
    },
    storageNotice:
      "Automation state uses ephemeral local JSON (/tmp) in sandbox mode. Migrate to durable database storage before live production launch.",
    permissionsMatrix: {
      autoPermitted: [
        "Notifications & alert syncing",
        "Non-destructive stock/price/health sync (when credentials configured)",
        "Daily, weekly, and monthly report generation",
        "Support ticket categorization, urgency detection & safe reply drafts",
        "Payment & fulfilment status reconciliation",
        "Non-destructive monitoring & lifecycle checks",
      ],
      approvalRequired: [
        "Refunds & chargebacks",
        "Manual payment adjustments",
        "Supplier account / credential changes",
        "Product deletion",
        "Customer account suspension",
        "Security settings changes",
        "Super Admin access / permission changes",
      ],
    },
    workflows: store.workflows,
    executions: store.executions.slice(0, 60),
    failureQueue: store.failureQueue.slice(0, 40),
    approvals: store.approvals.slice(0, 40),
    briefing: buildGroundedOperationsBriefing(),
  };
}

export async function runDueScheduledWorkflows() {
  store.lastSchedulerTickAt = new Date().toISOString();
  if (!store.schedulerEnabled) {
    saveStore();
    return { checked: 0, executed: 0 };
  }
  const nowMs = Date.now();
  const due = store.workflows.filter(
    (w) =>
      w.enabled &&
      w.permissionLevel === "auto_permitted" &&
      w.intervalMinutes > 0 &&
      w.nextRunAt &&
      Date.parse(w.nextRunAt) <= nowMs &&
      w.consecutiveFailures < w.maxRetries,
  );
  let executed = 0;
  for (const wf of due) {
    await executeWorkflow({
      workflowId: wf.id,
      trigger: "scheduled",
      actor: "in-process-scheduler",
    });
    executed += 1;
  }
  saveStore();
  return { checked: store.workflows.length, executed };
}

export function startAutomationScheduler() {
  if (schedulerHandle) return;
  schedulerHandle = setInterval(() => {
    runDueScheduledWorkflows().catch((err) => {
      console.error("[automation-scheduler] tick failed:", err);
    });
  }, 5 * 60_000);
  if (typeof schedulerHandle.unref === "function") {
    schedulerHandle.unref();
  }
}

export function stopAutomationScheduler() {
  if (schedulerHandle) {
    clearInterval(schedulerHandle);
    schedulerHandle = null;
  }
}
