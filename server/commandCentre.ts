import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDurableFirestoreReady, loadDurableStoreSnapshot, registerDurableHydrator, scheduleDurableStoreSave } from "./firebaseDurable.ts";
import { isEphemeralTmpAllowed } from "./durableCoordinator.ts";
import type { GoogleGenAI } from "@google/genai";
import { getAdminPaymentOverview, getPaymentEnvironmentMode, setProviderTestToggle } from "./payments.ts";
import { getAdminSuppliersOverview, toggleSupplierActive } from "./suppliers.ts";
import { getAdminDigitalOverview, getDigitalHealthSummary } from "./digital.ts";
import { getAdminSubscriptionsOverview, getSubscriptionHealthSummary } from "./subscriptions.ts";
import {
  acknowledgeAdminNotification,
  buildRealAdminTelemetry,
  listAiActionProposals,
  listAllSupportTicketsForAdmin,
  syncOperationalNotifications,
} from "./assistant.ts";
import { getFraudRiskOverview } from "./fraudRisk.ts";
import { buildMarketingAnalytics } from "./marketing.ts";
import { getInfrastructureOverview } from "./infrastructure.ts";
import { getAutomationOverview } from "./automation.ts";
import { appendGovernanceAudit, getGovernanceOverview, verifyGovernanceAuditChain } from "./governance.ts";
import { getAdminSecurityAuditEvents } from "./adminSecurity.ts";
import type { PaymentProviderId } from "../src/data/catalog.ts";

export type OwnerWidgetId =
  | "kpis"
  | "operations_alerts"
  | "recent_transactions"
  | "pending_approvals"
  | "upcoming_renewals"
  | "supplier_website_health"
  | "marketing_analytics"
  | "owner_tasks";

export interface OwnerWidgetPreference {
  id: OwnerWidgetId;
  label: string;
  visible: boolean;
  order: number;
}

export type OwnerApprovalActionType =
  | "refund_approval"
  | "manual_payment_adjustment"
  | "supplier_config_change"
  | "product_deletion"
  | "customer_account_suspension"
  | "security_config_change"
  | "other_sensitive_action";

export interface OwnerApprovalRequest {
  id: string;
  actionType: OwnerApprovalActionType;
  title: string;
  reason: string;
  relatedRecord: string;
  expectedImpact: string;
  evidence: string[];
  requestedBy: string;
  requestedAt: string;
  status: "pending" | "approved" | "rejected";
  decidedBy?: string;
  decidedAt?: string;
  decisionNote?: string;
  executionStatus?: string;
}

export interface EmergencyControlLogEntry {
  id: string;
  timestamp: string;
  actor: string;
  control: string;
  action: "enabled" | "disabled" | "updated";
  reason: string;
  detail: string;
}

export interface EmergencyControlsState {
  ordersPaused: boolean;
  ordersPausedReason: string;
  ordersPausedAt?: string;
  ordersPausedBy?: string;
  maintenanceNoticeEnabled: boolean;
  maintenanceNoticeMessage: string;
  disabledPaymentMethods: string[];
  pausedSupplierIds: string[];
  disabledCategories: string[];
  unavailableProductIds: string[];
  updatedAt: string;
  updatedBy: string;
  history: EmergencyControlLogEntry[];
}

export type OwnerReportType =
  | "daily_summary"
  | "weekly_performance"
  | "monthly_financial"
  | "supplier_performance"
  | "customer_support"
  | "security_summary"
  | "marketing_summary"
  | "operational_risk";

interface CommandCentreStore {
  widgets: OwnerWidgetPreference[];
  approvals: OwnerApprovalRequest[];
  emergency: EmergencyControlsState;
}

const STORE_FILE = path.join(os.tmpdir(), "ogs-market-command-centre-v1.json");

const DEFAULT_WIDGETS: OwnerWidgetPreference[] = [
  { id: "kpis", label: "Core Business KPIs", visible: true, order: 0 },
  { id: "operations_alerts", label: "Critical Alerts & Events", visible: true, order: 1 },
  { id: "pending_approvals", label: "Pending Owner Approvals", visible: true, order: 2 },
  { id: "owner_tasks", label: "Outstanding Owner Tasks", visible: true, order: 3 },
  { id: "recent_transactions", label: "Recent Transactions & Activity", visible: true, order: 4 },
  { id: "upcoming_renewals", label: "Upcoming Subscription Renewals", visible: true, order: 5 },
  { id: "supplier_website_health", label: "Supplier & Website Health", visible: true, order: 6 },
  { id: "marketing_analytics", label: "Marketing & Risk Snapshot", visible: true, order: 7 },
];

function defaultStore(): CommandCentreStore {
  return {
    widgets: DEFAULT_WIDGETS.map((w) => ({ ...w })),
    approvals: [],
    emergency: {
      ordersPaused: false,
      ordersPausedReason: "",
      maintenanceNoticeEnabled: false,
      maintenanceNoticeMessage: "",
      disabledPaymentMethods: [],
      pausedSupplierIds: [],
      disabledCategories: [],
      unavailableProductIds: [],
      updatedAt: new Date().toISOString(),
      updatedBy: "system_init",
      history: [],
    },
  };
}

function loadStore(): CommandCentreStore {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8")) as Partial<CommandCentreStore>;
      const fb = defaultStore();
      return {
        widgets: Array.isArray(parsed.widgets) && parsed.widgets.length > 0 ? parsed.widgets : fb.widgets,
        approvals: Array.isArray(parsed.approvals) ? parsed.approvals : [],
        emergency: parsed.emergency
          ? {
              ...fb.emergency,
              ...parsed.emergency,
              disabledPaymentMethods: Array.isArray(parsed.emergency.disabledPaymentMethods)
                ? parsed.emergency.disabledPaymentMethods
                : [],
              pausedSupplierIds: Array.isArray(parsed.emergency.pausedSupplierIds)
                ? parsed.emergency.pausedSupplierIds
                : [],
              disabledCategories: Array.isArray(parsed.emergency.disabledCategories)
                ? parsed.emergency.disabledCategories
                : [],
              unavailableProductIds: Array.isArray(parsed.emergency.unavailableProductIds)
                ? parsed.emergency.unavailableProductIds
                : [],
              history: Array.isArray(parsed.emergency.history) ? parsed.emergency.history : [],
            }
          : fb.emergency,
      };
    }
  } catch {
    // Clean default fallback
  }
  return defaultStore();
}

const store: CommandCentreStore = loadStore();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<CommandCentreStore>>("command_centre_store");
  if (!snap || typeof snap !== "object") return;
  Object.assign(store, snap);
});

function saveStore() {
  try {
    if (store.approvals.length > 300) store.approvals = store.approvals.slice(0, 300);
    if (store.emergency.history.length > 200) store.emergency.history = store.emergency.history.slice(0, 200);
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("command_centre_store", store);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[commandCentre] Refusing ephemeral /tmp write in production because durable Firestore is not ready.");
      return;
    }
    fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), { mode: 0o600 });
  } catch {
    // Best-effort tmp persistence only when FIREBASE_SERVICE_ACCOUNT_JSON is missing
  }
}

function csvCell(value: unknown): string {
  const raw = String(value ?? "");
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

// ============================================================================
// 1. PUBLIC EMERGENCY STATUS (READ-ONLY, NON-SENSITIVE)
// ============================================================================

export function getPublicEmergencyStatus() {
  return {
    ordersPaused: store.emergency.ordersPaused,
    ordersPausedMessage: store.emergency.ordersPaused
      ? store.emergency.ordersPausedReason || "New orders are temporarily paused for scheduled operational review."
      : "",
    maintenanceNoticeEnabled: store.emergency.maintenanceNoticeEnabled,
    maintenanceNoticeMessage: store.emergency.maintenanceNoticeEnabled
      ? store.emergency.maintenanceNoticeMessage
      : "",
    disabledPaymentMethods: store.emergency.disabledPaymentMethods,
    disabledCategories: store.emergency.disabledCategories,
    unavailableProductIds: store.emergency.unavailableProductIds,
    updatedAt: store.emergency.updatedAt,
  };
}

export function isEmergencyOrderBlockActive(providerId?: string): {
  blocked: boolean;
  code?: string;
  message?: string;
} {
  if (store.emergency.ordersPaused) {
    return {
      blocked: true,
      code: "EMERGENCY_ORDERS_PAUSED",
      message:
        store.emergency.ordersPausedReason ||
        "New orders are temporarily paused by the store owner. Existing orders remain safe.",
    };
  }
  if (providerId && store.emergency.disabledPaymentMethods.includes(providerId.toLowerCase())) {
    return {
      blocked: true,
      code: "PAYMENT_METHOD_PAUSED",
      message: `The ${providerId} payment method is temporarily unavailable. Please choose another payment method or try again later.`,
    };
  }
  return { blocked: false };
}

// ============================================================================
// 2. WIDGET LAYOUT PREFERENCES
// ============================================================================

export function updateOwnerWidgetPreferences(
  widgetsInput: Array<{ id: OwnerWidgetId; visible: boolean; order: number }>,
  adminEmail: string,
) {
  const validIds = new Set(DEFAULT_WIDGETS.map((w) => w.id));
  const labelMap = new Map(DEFAULT_WIDGETS.map((w) => [w.id, w.label]));
  if (!Array.isArray(widgetsInput) || widgetsInput.length === 0) {
    return { ok: false as const, statusCode: 400, error: "Provide at least one widget preference." };
  }
  const seen = new Set<OwnerWidgetId>();
  const next: OwnerWidgetPreference[] = [];
  for (const item of widgetsInput) {
    if (!item || !validIds.has(item.id) || seen.has(item.id)) continue;
    seen.add(item.id);
    next.push({
      id: item.id,
      label: labelMap.get(item.id) || item.id,
      visible: Boolean(item.visible),
      order: Number.isFinite(Number(item.order)) ? Number(item.order) : next.length,
    });
  }
  // Ensure any omitted default widget stays present
  for (const def of DEFAULT_WIDGETS) {
    if (!seen.has(def.id)) {
      next.push({ ...def, order: next.length });
    }
  }
  next.sort((a, b) => a.order - b.order);
  store.widgets = next.map((w, idx) => ({ ...w, order: idx }));
  saveStore();
  appendGovernanceAudit({
    actor: adminEmail,
    action: "owner_widget_layout_updated",
    affectedRecord: "command_centre_widgets",
    result: "success",
    detail: `Updated widget order (${store.widgets.filter((w) => w.visible).length}/${store.widgets.length} visible)`,
  });
  return { ok: true as const, widgets: store.widgets };
}

// ============================================================================
// 3. OWNER APPROVAL CENTRE (SENSITIVE OPERATIONS QUEUE)
// ============================================================================

const VALID_APPROVAL_TYPES = new Set<OwnerApprovalActionType>([
  "refund_approval",
  "manual_payment_adjustment",
  "supplier_config_change",
  "product_deletion",
  "customer_account_suspension",
  "security_config_change",
  "other_sensitive_action",
]);

export function createOwnerApprovalRequest(
  input: {
    actionType: OwnerApprovalActionType;
    title: string;
    reason: string;
    relatedRecord: string;
    expectedImpact: string;
    evidence?: string[];
  },
  requestedBy: string,
) {
  const actionType = VALID_APPROVAL_TYPES.has(input.actionType)
    ? input.actionType
    : "other_sensitive_action";
  const title = String(input.title || "").trim().slice(0, 140);
  const reason = String(input.reason || "").trim().slice(0, 400);
  const relatedRecord = String(input.relatedRecord || "").trim().slice(0, 120);
  const expectedImpact = String(input.expectedImpact || "").trim().slice(0, 300);

  if (!title || !reason || !relatedRecord) {
    return {
      ok: false as const,
      statusCode: 400,
      error: "Title, reason, and related record reference are required for owner approval requests.",
    };
  }

  const req: OwnerApprovalRequest = {
    id: `OAP-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
    actionType,
    title,
    reason,
    relatedRecord,
    expectedImpact: expectedImpact || "Requires explicit Super Admin impact review prior to execution.",
    evidence: Array.isArray(input.evidence)
      ? input.evidence.map((e) => String(e).trim().slice(0, 220)).filter(Boolean).slice(0, 10)
      : [],
    requestedBy: String(requestedBy || "super-admin").slice(0, 120),
    requestedAt: new Date().toISOString(),
    status: "pending",
  };

  store.approvals.unshift(req);
  saveStore();
  appendGovernanceAudit({
    actor: req.requestedBy,
    action: "owner_approval_created",
    affectedRecord: req.id,
    result: "success",
    detail: `Queued ${req.actionType} approval "${req.title}" for ${req.relatedRecord}`,
  });
  return { ok: true as const, approval: req };
}

export function decideOwnerApprovalRequest(
  approvalId: string,
  input: {
    decision: "approve" | "reject";
    explicitConfirmation: boolean;
    decisionNote?: string;
  },
  adminEmail: string,
) {
  const req = store.approvals.find((a) => a.id === approvalId);
  if (!req) {
    return { ok: false as const, statusCode: 404, error: `Approval request ${approvalId} not found.` };
  }
  if (req.status !== "pending") {
    return {
      ok: false as const,
      statusCode: 409,
      error: `Approval request ${approvalId} was already decided (${req.status}).`,
    };
  }
  if (input.decision !== "approve" && input.decision !== "reject") {
    return { ok: false as const, statusCode: 400, error: "Decision must be approve or reject." };
  }
  if (input.decision === "approve" && input.explicitConfirmation !== true) {
    return {
      ok: false as const,
      statusCode: 400,
      error: "Explicit Super Admin confirmation checkbox is required before approving a sensitive action.",
    };
  }

  const now = new Date().toISOString();
  req.status = input.decision === "approve" ? "approved" : "rejected";
  req.decidedBy = adminEmail;
  req.decidedAt = now;
  req.decisionNote =
    String(input.decisionNote || "").trim().slice(0, 400) ||
    (input.decision === "approve"
      ? "Explicitly approved by Super Admin."
      : "Rejected by Super Admin.");
  req.executionStatus =
    input.decision === "approve"
      ? "Approval recorded. Execute the corresponding module action with server verification (no silent background mutation)."
      : "No action taken (rejected).";

  saveStore();
  appendGovernanceAudit({
    actor: adminEmail,
    action: "owner_approval_decided",
    affectedRecord: req.id,
    result: "success",
    detail: `Decision=${req.status} for ${req.actionType} (${req.relatedRecord}): ${req.decisionNote.slice(0, 80)}`,
  });
  return { ok: true as const, approval: req };
}

// ============================================================================
// 4. EMERGENCY BUSINESS CONTROLS (NON-DESTRUCTIVE, STEP-UP PROTECTED)
// ============================================================================

export function updateEmergencyControl(
  input: {
    control:
      | "orders_paused"
      | "maintenance_notice"
      | "payment_method"
      | "supplier_pause"
      | "category_disable"
      | "product_unavailable";
    enabled: boolean;
    targetId?: string;
    message?: string;
    reason: string;
    explicitConfirmation: boolean;
  },
  adminEmail: string,
) {
  if (input.explicitConfirmation !== true) {
    return {
      ok: false as const,
      statusCode: 400,
      error: "Explicit confirmation is required before changing any emergency business control.",
    };
  }
  const reason = String(input.reason || "").trim().slice(0, 260);
  if (reason.length < 6) {
    return {
      ok: false as const,
      statusCode: 400,
      error: "Please enter a brief operational reason (at least 6 characters) for the audit log.",
    };
  }

  const now = new Date().toISOString();
  let detail = "";

  switch (input.control) {
    case "orders_paused": {
      store.emergency.ordersPaused = Boolean(input.enabled);
      store.emergency.ordersPausedReason = Boolean(input.enabled)
        ? String(input.message || reason).slice(0, 240)
        : "";
      store.emergency.ordersPausedAt = Boolean(input.enabled) ? now : undefined;
      store.emergency.ordersPausedBy = Boolean(input.enabled) ? adminEmail : undefined;
      detail = input.enabled
        ? `Paused new orders: ${store.emergency.ordersPausedReason}`
        : "Re-enabled new orders.";
      break;
    }
    case "maintenance_notice": {
      store.emergency.maintenanceNoticeEnabled = Boolean(input.enabled);
      store.emergency.maintenanceNoticeMessage = Boolean(input.enabled)
        ? String(input.message || "Scheduled maintenance in progress. Existing orders remain safe.").slice(0, 280)
        : "";
      detail = input.enabled
        ? `Activated maintenance notice: ${store.emergency.maintenanceNoticeMessage}`
        : "Deactivated maintenance notice.";
      break;
    }
    case "payment_method": {
      const pid = String(input.targetId || "").trim().toLowerCase();
      if (!pid || pid !== "flutterwave") {
        return { ok: false as const, statusCode: 400, error: "Valid active payment provider ID (flutterwave) is required." };
      }
      if (input.enabled) {
        if (!store.emergency.disabledPaymentMethods.includes(pid)) {
          store.emergency.disabledPaymentMethods.push(pid);
        }
        setProviderTestToggle("flutterwave" as PaymentProviderId, false, adminEmail);
        detail = `Emergency disabled payment method "${pid}".`;
      } else {
        store.emergency.disabledPaymentMethods = store.emergency.disabledPaymentMethods.filter((x) => x !== pid);
        setProviderTestToggle("flutterwave" as PaymentProviderId, true, adminEmail);
        detail = `Re-enabled payment method "${pid}".`;
      }
      break;
    }
    case "supplier_pause": {
      const supId = String(input.targetId || "").trim();
      if (!supId) {
        return { ok: false as const, statusCode: 400, error: "Supplier ID is required." };
      }
      const supResult = toggleSupplierActive(supId, !input.enabled, adminEmail);
      if (input.enabled) {
        if (!store.emergency.pausedSupplierIds.includes(supId)) {
          store.emergency.pausedSupplierIds.push(supId);
        }
        detail = `Paused supplier "${supId}"${supResult.ok ? "" : " (marked paused in emergency registry)"}.`;
      } else {
        store.emergency.pausedSupplierIds = store.emergency.pausedSupplierIds.filter((x) => x !== supId);
        detail = `Re-enabled supplier "${supId}"${supResult.ok ? "" : " (removed from emergency pause list)"}.`;
      }
      break;
    }
    case "category_disable": {
      const cat = String(input.targetId || "").trim().slice(0, 80);
      if (!cat) {
        return { ok: false as const, statusCode: 400, error: "Category name is required." };
      }
      if (input.enabled) {
        if (!store.emergency.disabledCategories.includes(cat)) {
          store.emergency.disabledCategories.push(cat);
        }
        detail = `Temporarily disabled category "${cat}".`;
      } else {
        store.emergency.disabledCategories = store.emergency.disabledCategories.filter((x) => x !== cat);
        detail = `Re-enabled category "${cat}".`;
      }
      break;
    }
    case "product_unavailable": {
      const prodId = String(input.targetId || "").trim().slice(0, 100);
      if (!prodId) {
        return { ok: false as const, statusCode: 400, error: "Product ID is required." };
      }
      if (input.enabled) {
        if (!store.emergency.unavailableProductIds.includes(prodId)) {
          store.emergency.unavailableProductIds.push(prodId);
        }
        detail = `Placed product "${prodId}" into unavailable status.`;
      } else {
        store.emergency.unavailableProductIds = store.emergency.unavailableProductIds.filter((x) => x !== prodId);
        detail = `Restored product "${prodId}" to available status.`;
      }
      break;
    }
    default:
      return { ok: false as const, statusCode: 400, error: "Unknown emergency control." };
  }

  store.emergency.updatedAt = now;
  store.emergency.updatedBy = adminEmail;
  store.emergency.history.unshift({
    id: `EMC-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
    timestamp: now,
    actor: adminEmail,
    control: input.control,
    action: input.enabled ? "enabled" : "disabled",
    reason,
    detail,
  });
  saveStore();

  appendGovernanceAudit({
    actor: adminEmail,
    action: "emergency_control_updated",
    affectedRecord: input.control,
    result: "success",
    detail: `${detail} | Reason: ${reason}`,
  });

  return { ok: true as const, emergency: store.emergency, detail };
}

// ============================================================================
// 5. UNIFIED SUPER ADMIN COMMAND CENTRE OVERVIEW (REAL DATA ONLY)
// ============================================================================

export function getCommandCentreOverview(params?: {
  recentServerErrors?: Array<{ timestamp: string; endpoint: string; status: number; message: string }>;
}) {
  const generatedAt = new Date().toISOString();
  const pay = getAdminPaymentOverview();
  const sup = getAdminSuppliersOverview();
  const digital = getDigitalHealthSummary();
  const sub = getSubscriptionHealthSummary();
  const subOv = getAdminSubscriptionsOverview();
  const tickets = listAllSupportTicketsForAdmin();
  const fraud = getFraudRiskOverview();
  const marketing = buildMarketingAnalytics();
  const infra = getInfrastructureOverview();
  const automation = getAutomationOverview();
  const gov = getGovernanceOverview();
  const secEvents = getAdminSecurityAuditEvents(60);
  const aiProposals = listAiActionProposals();
  const notifSync = syncOperationalNotifications(params?.recentServerErrors || []);
  const notifications = notifSync.notifications;
  const auditIntegrity = verifyGovernanceAuditChain();

  // Real time vs delayed calculations
  const todayUtc = generatedAt.slice(0, 10);
  const weekAgoMs = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const monthAgoMs = Date.now() - 30 * 24 * 60 * 60 * 1000;

  const verifiedTxs = pay.transactions.filter(
    (t) => t.verifiedByServer && (t.status === "succeeded" || t.status === "partially_refunded"),
  );
  const todayVerified = verifiedTxs.filter((t) => (t.createdAt || "").startsWith(todayUtc));
  const weekVerified = verifiedTxs.filter((t) => Date.parse(t.createdAt || "") >= weekAgoMs);
  const monthVerified = verifiedTxs.filter((t) => Date.parse(t.createdAt || "") >= monthAgoMs);

  const todaySalesUsd = Number(todayVerified.reduce((s, t) => s + (t.totalUsd || 0), 0).toFixed(2));
  const weeklySalesUsd = Number(weekVerified.reduce((s, t) => s + (t.totalUsd || 0), 0).toFixed(2));
  const monthlySalesUsd = Number(monthVerified.reduce((s, t) => s + (t.totalUsd || 0), 0).toFixed(2));

  // Delayed physical deliveries (> 7 days un-delivered)
  const delayedDeliveries = sup.fulfilmentOrders.filter((o) => {
    if (o.trackingStage === "delivered" || o.trackingStage === "cancelled") return false;
    const firstTs = o.timeline?.[0]?.timestamp;
    if (!firstTs) return false;
    return Date.now() - Date.parse(firstTs) > 7 * 24 * 60 * 60 * 1000;
  });

  const activeOrders = sup.fulfilmentOrders.filter(
    (o) => o.trackingStage !== "delivered" && o.trackingStage !== "cancelled",
  );
  const ordersAwaitingFulfilment = sup.fulfilmentOrders.filter(
    (o) => o.trackingStage === "awaiting_supplier_submission" || o.trackingStage === "processing" || o.trackingStage === "order_submitted",
  );

  // Upcoming renewals from real subscription records
  const nowMs = Date.now();
  const fourteenDaysMs = nowMs + 14 * 24 * 60 * 60 * 1000;
  const upcomingRenewals = (subOv.records || [])
    .filter((s) => {
      if (s.status !== "active" && s.status !== "expiring_soon") return false;
      const expMs = s.expirationDate ? Date.parse(s.expirationDate) : NaN;
      return Number.isFinite(expMs) && expMs >= nowMs && expMs <= fourteenDaysMs;
    })
    .slice(0, 15)
    .map((s) => ({
      id: s.subscriptionId,
      productTitle: s.productTitle,
      status: s.status,
      expiresAt: s.expirationDate,
      renewalSupported: s.renewalSupported,
      orderRef: s.orderRef,
    }));

  const openTickets = tickets.filter((t) => t.status !== "resolved");
  const escalatedTickets = openTickets.filter((t) => t.escalated);
  const pendingOwnerApprovals = store.approvals.filter((a) => a.status === "pending");
  const pendingAiProposals = aiProposals.filter((p) => p.status === "pending_approval");
  const unresolvedNotifications = notifications.filter((n) => !n.acknowledged);
  const criticalAlerts = unresolvedNotifications.filter((n) => n.severity === "critical" || n.severity === "high");

  // Outstanding owner tasks derived ONLY from real records
  const ownerTasks: Array<{ id: string; priority: "critical" | "high" | "medium"; title: string; targetTab: string }> = [];
  if (pendingOwnerApprovals.length + pendingAiProposals.length > 0) {
    ownerTasks.push({
      id: "task-approvals",
      priority: "critical",
      title: `Review ${pendingOwnerApprovals.length + pendingAiProposals.length} pending sensitive approval request(s)`,
      targetTab: "approvals",
    });
  }
  if (sub.analytics.failed > 0) {
    ownerTasks.push({
      id: "task-subs",
      priority: "high",
      title: `Investigate ${sub.analytics.failed} failed subscription activation(s)`,
      targetTab: "subscriptions",
    });
  }
  if (pay.stats.failed > 0) {
    ownerTasks.push({
      id: "task-pay-fail",
      priority: "high",
      title: `Review ${pay.stats.failed} failed payment transaction(s)`,
      targetTab: "payments",
    });
  }
  if (sup.health.unacknowledgedAlertCount > 0 || sup.health.failedOrderCount > 0) {
    ownerTasks.push({
      id: "task-sup",
      priority: "high",
      title: `Check supplier alerts (${sup.health.unacknowledgedAlertCount}) and failed dispatches (${sup.health.failedOrderCount})`,
      targetTab: "suppliers",
    });
  }
  if (openTickets.length > 0) {
    ownerTasks.push({
      id: "task-tickets",
      priority: escalatedTickets.length > 0 ? "critical" : "medium",
      title: `Respond to ${openTickets.length} open support ticket(s) (${escalatedTickets.length} escalated)`,
      targetTab: "ai-assistant",
    });
  }
  if (fraud.metrics.openCasesCount > 0 || fraud.metrics.openDisputesCount > 0) {
    ownerTasks.push({
      id: "task-fraud",
      priority: "high",
      title: `Review ${fraud.metrics.openCasesCount} fraud case(s) and ${fraud.metrics.openDisputesCount} dispute(s)`,
      targetTab: "fraud",
    });
  }
  if (gov.riskSummary.policiesAwaitingLegalReviewCount > 0) {
    ownerTasks.push({
      id: "task-legal",
      priority: "medium",
      title: `${gov.riskSummary.policiesAwaitingLegalReviewCount} legal policy draft(s) awaiting counsel review`,
      targetTab: "governance",
    });
  }

  // Unified, readable Owner Audit History (combining security, governance chain, emergency, and payment audit)
  const auditHistory = [
    ...secEvents.map((e) => ({
      id: `sec_${e.id}`,
      timestamp: e.timestamp,
      source: "security" as const,
      severity: e.severity,
      actor: e.actorEmail,
      action: e.eventType,
      detail: e.detail,
    })),
    ...gov.auditChain.map((g) => ({
      id: `gov_${g.seq}`,
      timestamp: g.timestamp,
      source: "governance" as const,
      severity: g.action.includes("emergency") ? ("high" as const) : ("info" as const),
      actor: g.actor,
      action: g.action,
      detail: `${g.affectedRecord}: ${g.detail}`,
    })),
    ...store.emergency.history.map((em) => ({
      id: `emc_${em.id}`,
      timestamp: em.timestamp,
      source: "emergency" as const,
      severity: em.action === "enabled" ? ("critical" as const) : ("info" as const),
      actor: em.actor,
      action: `emergency:${em.control}:${em.action}`,
      detail: `${em.detail} (Reason: ${em.reason})`,
    })),
    ...pay.auditLogs.slice(0, 25).map((p) => ({
      id: `pay_${p.id}`,
      timestamp: p.timestamp,
      source: "payment" as const,
      severity: p.outcome === "failed" ? ("warning" as const) : ("info" as const),
      actor: p.actor,
      action: p.action,
      detail: `${p.providerId} ${p.txRef}: ${p.detail}`,
    })),
  ]
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    .slice(0, 120);

  return {
    generatedAt,
    paymentEnvironmentMode: getPaymentEnvironmentMode(),
    dataFreshness: {
      realTime: ["payments", "suppliers", "digital", "subscriptions", "tickets", "fraud", "notifications", "approvals", "emergency", "infrastructure"],
      cachedOrExternalLimited: [
        "marketing_analytics (ephemeral session/event store)",
        "cloud_billing (exact GCP/Netlify billing API not connected)",
        "live_carrier_webhooks (sandbox mock active where carrier keys unset)",
      ],
      disclosure: "All KPIs are computed strictly from live server records. No synthetic or hardcoded operational figures are displayed.",
    },
    widgets: store.widgets,
    kpis: {
      todaysSalesUsd: todaySalesUsd,
      todaysVerifiedOrdersCount: todayVerified.length,
      weeklyVerifiedSalesUsd: weeklySalesUsd,
      monthlyVerifiedSalesUsd: monthlySalesUsd,
      totalVerifiedRevenueUsd: pay.stats.totalSettledUsd,
      totalRefundedUsd: pay.stats.totalRefundedUsd,
      pendingPaymentsCount: pay.stats.pending + pay.stats.processing,
      failedPaymentsCount: pay.stats.failed,
      activeOrdersCount: activeOrders.length,
      ordersAwaitingFulfilmentCount: ordersAwaitingFulfilment.length,
      delayedDeliveriesCount: delayedDeliveries.length,
      digitalDeliveriesActiveCount: digital.activeDeliveries,
      digitalDeliveriesFailedCount: digital.failedDeliveries,
      activeSubscriptionsCount: sub.analytics.active,
      failedSubscriptionActivationsCount: sub.analytics.failed,
      refundRequestsFromDisputesCount: pay.stats.openDisputesCount || 0,
      supportTicketsOpenCount: openTickets.length,
      escalatedComplaintsCount: escalatedTickets.length,
      fraudOpenCasesCount: fraud.metrics.openCasesCount,
      fraudOpenAppealsCount: fraud.metrics.openAppealsCount,
      pendingApprovalsCount: pendingOwnerApprovals.length + pendingAiProposals.length,
      unreadNotificationsCount: unresolvedNotifications.length,
      criticalAlertsCount: criticalAlerts.length,
    },
    health: {
      supplier: {
        total: sup.health.totalSuppliers,
        active: sup.health.activeSuppliers,
        liveConnected: sup.health.liveConnectedCount,
        sandboxConnected: sup.health.sandboxConnectedCount,
        failedOrders: sup.health.failedOrderCount,
        unacknowledgedAlerts: sup.health.unacknowledgedAlertCount,
        summaryLine: sup.health.summaryLine,
      },
      website: {
        uptimeSeconds: infra.uptimeSeconds,
        errorRatePct: infra.requests.errorRatePct,
        latencyP95Ms: infra.requests.latencyMs.p95,
        memoryHeapMb: infra.memory.heapUsedMb,
        totalRequests: infra.requests.total,
        openCircuits: infra.circuitBreakers.filter((c) => c.state === "open").length,
        activeInfraAlerts: infra.activeAlerts,
      },
      automation: {
        activeWorkflows: automation.workflows.filter((w) => w.status === "active").length,
        failedWorkflows: automation.workflows.filter((w) => w.status === "failed").length,
        failureQueueCount: automation.failureQueue.length,
      },
      auditIntegrity,
    },
    marketing: {
      totalAdSpendUsd: marketing.metrics.totalAdSpendUsd,
      verifiedRevenueUsd: marketing.metrics.verifiedRevenueUsd,
      organicTrafficEvents: marketing.metrics.organicTrafficEvents,
      paidTrafficEvents: marketing.metrics.paidTrafficEvents,
      referralsQualified: marketing.referralsSummary.qualifiedReferrals,
      referralsBlocked: marketing.referralsSummary.blockedAbuseAttempts,
    },
    recentTransactions: pay.transactions.slice(0, 12).map((t) => ({
      txRef: t.txRef,
      orderRef: t.orderRef,
      providerName: t.providerName,
      status: t.status,
      verifiedByServer: t.verifiedByServer,
      totalUsd: t.totalUsd,
      currency: t.quote?.transactionCurrency || t.countryCode,
      createdAt: t.createdAt,
    })),
    recentOrders: sup.fulfilmentOrders.slice(0, 10).map((o) => ({
      orderRef: o.orderRef,
      trackingStage: o.trackingStage,
      supplierName: o.supplierName || "Unassigned",
      paymentVerified: o.paymentVerified,
      lastError: o.lastSubmissionError,
      updatedAt: o.timeline?.[o.timeline.length - 1]?.timestamp || "",
    })),
    delayedDeliveries: delayedDeliveries.slice(0, 10).map((o) => ({
      orderRef: o.orderRef,
      trackingStage: o.trackingStage,
      supplierName: o.supplierName || "Unassigned",
      createdAt: o.timeline?.[0]?.timestamp || "",
    })),
    upcomingRenewals,
    notifications: notifications.slice(0, 80),
    ownerApprovals: store.approvals.slice(0, 60),
    aiProposals: aiProposals.slice(0, 40),
    ownerTasks,
    auditHistory,
    emergency: store.emergency,
  };
}

// ============================================================================
// 6. OWNER AI ASSISTANT (FACT-GROUNDED, NEVER EXECUTES SENSITIVE CHANGES)
// ============================================================================

export async function answerOwnerAssistantQuery(params: {
  question: string;
  ai: GoogleGenAI | null;
  adminEmail: string;
  recentServerErrors?: Array<{ timestamp: string; endpoint: string; status: number; message: string }>;
}) {
  const q = String(params.question || "").trim();
  if (!q) {
    return { ok: false as const, statusCode: 400, error: "Please enter a question for the owner assistant." };
  }

  const ov = getCommandCentreOverview({ recentServerErrors: params.recentServerErrors });
  const pay = getAdminPaymentOverview();
  const tickets = listAllSupportTicketsForAdmin().filter((t) => t.status !== "resolved");
  const failedSubs = (getAdminSubscriptionsOverview().records || []).filter(
    (s) => s.status === "failed_activation",
  );
  const sup = getAdminSuppliersOverview();
  const gov = getGovernanceOverview();
  const lower = q.toLowerCase();

  const facts: string[] = [];
  const evidence: Array<{ label: string; value: string; timestamp: string }> = [];
  const unavailableData: string[] = [
    "Live settled bank payout statements require live gateway API keys (currently Test/Sandbox mode).",
    "Exact cloud billing USD totals require GCP/Netlify billing API credentials.",
  ];
  let suggestedApprovalDraft: {
    actionType: OwnerApprovalActionType;
    title: string;
    reason: string;
    relatedRecord: string;
    expectedImpact: string;
  } | null = null;
  let directSummary = "";

  if (/\b(today|revenue|earned|sales today)\b/.test(lower)) {
    directSummary = `Verified revenue recorded today (${ov.generatedAt.slice(0, 10)} UTC) is $${ov.kpis.todaysSalesUsd.toFixed(2)} USD across ${ov.kpis.todaysVerifiedOrdersCount} server-verified order(s). Total cumulative verified revenue in the ledger is $${ov.kpis.totalVerifiedRevenueUsd.toFixed(2)} USD (environment: ${ov.paymentEnvironmentMode}).`;
    facts.push(`Today's verified revenue (UTC): $${ov.kpis.todaysSalesUsd.toFixed(2)} USD (${ov.kpis.todaysVerifiedOrdersCount} orders).`);
    facts.push(`Total verified revenue in ledger: $${ov.kpis.totalVerifiedRevenueUsd.toFixed(2)} USD.`);
    facts.push(`Total refunded amount recorded: $${ov.kpis.totalRefundedUsd.toFixed(2)} USD.`);
    evidence.push({ label: "Payment ledger mode", value: ov.paymentEnvironmentMode, timestamp: ov.generatedAt });
  } else if (/\b(supplier|stock|vendor|dispatch|fulfil)\b/.test(lower)) {
    directSummary = `${sup.health.summaryLine} Failed order dispatches: ${sup.health.failedOrderCount}. Unacknowledged alerts: ${sup.health.unacknowledgedAlertCount}.`;
    facts.push(`Active suppliers: ${sup.health.activeSuppliers}/${sup.health.totalSuppliers} (${sup.health.liveConnectedCount} live, ${sup.health.sandboxConnectedCount} sandbox).`);
    facts.push(`Low/out-of-stock imported SKUs: ${sup.health.lowOrOutOfStockCount}.`);
    facts.push(`Failed supplier dispatches: ${sup.health.failedOrderCount}.`);
    for (const err of sup.errorLogs.slice(0, 3)) {
      evidence.push({ label: err.supplierName || "Supplier", value: err.message, timestamp: err.timestamp });
    }
  } else if (/\b(complaint|ticket|support|customer.*unresolved)\b/.test(lower)) {
    directSummary = `There are currently ${tickets.length} unresolved support ticket(s), including ${ov.kpis.escalatedComplaintsCount} escalated complaint(s).`;
    facts.push(`Open support tickets: ${tickets.length}.`);
    facts.push(`Escalated complaints: ${ov.kpis.escalatedComplaintsCount}.`);
    for (const t of tickets.slice(0, 5)) {
      evidence.push({ label: t.ticketRef, value: `${t.priority.toUpperCase()}: ${t.subject}`, timestamp: t.updatedAt });
    }
  } else if (/\b(subscription|activation|renew|canva|capcut|netflix)\b/.test(lower)) {
    directSummary = `Subscription status: ${ov.kpis.activeSubscriptionsCount} active, ${failedSubs.length} failed activation(s), and ${ov.upcomingRenewals.length} renewal(s) due within 14 days.`;
    facts.push(`Active subscriptions: ${ov.kpis.activeSubscriptionsCount}.`);
    facts.push(`Failed subscription activations: ${failedSubs.length}.`);
    facts.push(`Upcoming renewals (<=14d): ${ov.upcomingRenewals.length}.`);
    for (const fs of failedSubs.slice(0, 4)) {
      evidence.push({ label: fs.orderRef, value: `${fs.productTitle} — ${fs.status}`, timestamp: fs.updatedAt || ov.generatedAt });
    }
  } else if (/\b(payment fail|failed payment|failed transaction|declin)\b/.test(lower)) {
    const failedTxs = pay.transactions.filter((t) => t.status === "failed");
    directSummary = `There are ${failedTxs.length} failed payment transaction(s) recorded in the server ledger (mode: ${ov.paymentEnvironmentMode}).`;
    facts.push(`Failed transactions: ${failedTxs.length}.`);
    facts.push(`Pending/processing transactions: ${ov.kpis.pendingPaymentsCount}.`);
    for (const tx of failedTxs.slice(0, 5)) {
      evidence.push({ label: tx.txRef, value: `${tx.providerName} — ${tx.failureReason || "Failed"}`, timestamp: tx.createdAt });
    }
  } else if (/\b(order.*attention|pending order|delayed)\b/.test(lower)) {
    directSummary = `Orders needing attention: ${ov.kpis.ordersAwaitingFulfilmentCount} awaiting fulfilment, ${ov.kpis.delayedDeliveriesCount} delayed (>7 days), and ${ov.kpis.pendingPaymentsCount} pending payment(s).`;
    facts.push(`Active orders: ${ov.kpis.activeOrdersCount}.`);
    facts.push(`Awaiting fulfilment: ${ov.kpis.ordersAwaitingFulfilmentCount}.`);
    facts.push(`Delayed deliveries (>7d): ${ov.kpis.delayedDeliveriesCount}.`);
    for (const d of ov.delayedDeliveries.slice(0, 4)) {
      evidence.push({ label: d.orderRef, value: `${d.trackingStage} (${d.supplierName})`, timestamp: d.createdAt || ov.generatedAt });
    }
  } else if (/\b(risk|security|fraud|dispute)\b/.test(lower)) {
    directSummary = `Current operational risk snapshot: ${ov.kpis.fraudOpenCasesCount} open fraud investigation case(s), ${ov.kpis.refundRequestsFromDisputesCount} open payment dispute(s), ${gov.riskSummary.policiesAwaitingLegalReviewCount} legal policy draft(s) pending counsel review, and governance audit chain intact=${ov.health.auditIntegrity.intact}.`;
    facts.push(`Open fraud cases: ${ov.kpis.fraudOpenCasesCount}.`);
    facts.push(`Open payment disputes: ${ov.kpis.refundRequestsFromDisputesCount}.`);
    facts.push(`Policies awaiting legal counsel review: ${gov.riskSummary.policiesAwaitingLegalReviewCount}.`);
    facts.push(`Governance SHA-256 audit chain intact: ${ov.health.auditIntegrity.intact} (${ov.health.auditIntegrity.totalEntries} entries).`);
    facts.push(`Website 5xx error rate: ${ov.health.website.errorRatePct}%.`);
  } else if (/\b(weekly|report|summary|brief)\b/.test(lower)) {
    directSummary = `Weekly Snapshot (last 7d): $${ov.kpis.weeklyVerifiedSalesUsd.toFixed(2)} USD verified sales, $${ov.kpis.totalRefundedUsd.toFixed(2)} USD cumulative refunds, ${ov.kpis.activeOrdersCount} active orders, ${ov.kpis.supportTicketsOpenCount} open support tickets, ${ov.kpis.activeSubscriptionsCount} active subscriptions, and ${ov.kpis.pendingApprovalsCount} pending owner approval(s).`;
    facts.push(`Last 7 days verified revenue: $${ov.kpis.weeklyVerifiedSalesUsd.toFixed(2)} USD.`);
    facts.push(`Last 30 days verified revenue: $${ov.kpis.monthlyVerifiedSalesUsd.toFixed(2)} USD.`);
    facts.push(`Open tasks requiring owner attention: ${ov.ownerTasks.length}.`);
    facts.push(`Unread operational alerts: ${ov.kpis.unreadNotificationsCount} (${ov.kpis.criticalAlertsCount} high/critical).`);
  } else {
    directSummary = `Current live summary: $${ov.kpis.todaysSalesUsd.toFixed(2)} verified today, ${ov.kpis.activeOrdersCount} active orders, ${ov.kpis.supportTicketsOpenCount} open tickets, ${ov.kpis.failedPaymentsCount} failed payments, ${ov.kpis.failedSubscriptionActivationsCount} failed subscriptions, and ${ov.kpis.pendingApprovalsCount} pending approvals.`;
    facts.push(`Environment mode: ${ov.paymentEnvironmentMode}.`);
    facts.push(`Audit chain intact: ${ov.health.auditIntegrity.intact}.`);
    facts.push(`Orders paused (emergency control): ${ov.emergency.ordersPaused}.`);
  }

  // If the owner requests a sensitive action, prepare a draft ONLY — NEVER execute automatically.
  if (/\b(refund|suspend|delete product|pause orders|disable flutterwave|disable payments)\b/.test(lower)) {
    suggestedApprovalDraft = {
      actionType: /\brefund\b/.test(lower)
        ? "refund_approval"
        : /\bsuspend\b/.test(lower)
          ? "customer_account_suspension"
          : /\bdelete\b/.test(lower)
            ? "product_deletion"
            : "security_config_change",
      title: `Owner-requested review: ${q.slice(0, 80)}`,
      reason: "Prepared by AI Owner Assistant — requires explicit Super Admin review and approval before execution.",
      relatedRecord: "owner-assistant-draft",
      expectedImpact: "No automated financial or security change has been executed.",
    };
  }

  let answer = directSummary;
  let aiMode: "deterministic_grounded" | "gemini_grounded" = "deterministic_grounded";

  if (params.ai) {
    try {
      const interaction = await params.ai.interactions.create({
        model: "gemini-4-hydrogen",
        system_instruction: [
          "You are the OGS Market Single-Owner Super Admin Operational Assistant.",
          "Answer strictly using the verified JSON facts supplied below.",
          "NEVER invent numbers, IDs, orders, complaints, or revenue.",
          "Distinguish verified facts from unavailable data and clearly note Test/Sandbox mode when applicable.",
          "Never claim to have executed refunds, suspensions, deletions, or emergency controls.",
        ].join("\n"),
        input: [
          `Owner question: ${q}`,
          `Verified baseline summary: ${directSummary}`,
          `Verified facts: ${JSON.stringify(facts)}`,
          `Evidence records: ${JSON.stringify(evidence)}`,
          `Unavailable feeds: ${JSON.stringify(unavailableData)}`,
        ].join("\n\n"),
        generation_config: { thinking_level: "low" },
        store: false,
      });
      const text = interaction.output_text?.trim();
      if (text) {
        answer = text;
        aiMode = "gemini_grounded";
      }
    } catch {
      // Gracefully keep deterministic grounded answer
    }
  }

  appendGovernanceAudit({
    actor: params.adminEmail,
    action: "owner_ai_queried",
    affectedRecord: "owner_assistant",
    result: "success",
    detail: `Answered owner query (${aiMode}): "${q.slice(0, 60)}"`,
  });

  return {
    ok: true as const,
    question: q,
    answer,
    aiMode,
    generatedAt: ov.generatedAt,
    facts,
    evidence,
    unavailableData,
    factVsEstimateNote:
      "All numeric figures above are factual server ledger aggregations, not estimates. Test/Sandbox figures are not live settled bank funds.",
    suggestedApprovalDraft,
  };
}

// ============================================================================
// 7. OWNER REPORTING & SAFE CSV EXPORT
// ============================================================================

export function generateOwnerReport(reportType: OwnerReportType, adminEmail: string) {
  const ov = getCommandCentreOverview();
  const telemetry = buildRealAdminTelemetry({});
  const gov = getGovernanceOverview();
  const marketing = buildMarketingAnalytics();
  const fraud = getFraudRiskOverview();

  const sections: Record<OwnerReportType, { title: string; rows: Array<[string, string | number]> }> = {
    daily_summary: {
      title: "Daily Business Summary",
      rows: [
        ["Generated At (UTC)", ov.generatedAt],
        ["Payment Mode", ov.paymentEnvironmentMode],
        ["Today Verified Revenue (USD)", ov.kpis.todaysSalesUsd.toFixed(2)],
        ["Today Verified Orders", ov.kpis.todaysVerifiedOrdersCount],
        ["Pending Payments", ov.kpis.pendingPaymentsCount],
        ["Failed Payments", ov.kpis.failedPaymentsCount],
        ["Active Orders", ov.kpis.activeOrdersCount],
        ["Open Support Tickets", ov.kpis.supportTicketsOpenCount],
        ["Unread Alerts", ov.kpis.unreadNotificationsCount],
      ],
    },
    weekly_performance: {
      title: "Weekly Performance Report (7d)",
      rows: [
        ["Generated At (UTC)", ov.generatedAt],
        ["7-Day Verified Revenue (USD)", ov.kpis.weeklyVerifiedSalesUsd.toFixed(2)],
        ["30-Day Verified Revenue (USD)", ov.kpis.monthlyVerifiedSalesUsd.toFixed(2)],
        ["Total Verified Revenue (USD)", ov.kpis.totalVerifiedRevenueUsd.toFixed(2)],
        ["Total Refunded (USD)", ov.kpis.totalRefundedUsd.toFixed(2)],
        ["Active Subscriptions", ov.kpis.activeSubscriptionsCount],
        ["Failed Subscription Activations", ov.kpis.failedSubscriptionActivationsCount],
        ["Delayed Deliveries (>7d)", ov.kpis.delayedDeliveriesCount],
      ],
    },
    monthly_financial: {
      title: "Monthly Financial Report (30d)",
      rows: [
        ["Generated At (UTC)", ov.generatedAt],
        ["Payment Mode", ov.paymentEnvironmentMode],
        ["30-Day Verified Sales (USD)", ov.kpis.monthlyVerifiedSalesUsd.toFixed(2)],
        ["Cumulative Settled Ledger Revenue (USD)", telemetry.revenueAndProfit.totalSettledRevenueUsd.toFixed(2)],
        ["Cumulative Refunds (USD)", telemetry.revenueAndProfit.refundedVolumeUsd.toFixed(2)],
        ["Known Subscription Cost (USD)", telemetry.revenueAndProfit.knownSubscriptionCostUsd.toFixed(2)],
        ["Estimated Subscription Net Profit (USD)", telemetry.revenueAndProfit.subscriptionEstimatedNetProfitUsd.toFixed(2)],
        ["Digital Confirmed Revenue (USD)", telemetry.revenueAndProfit.digitalConfirmedRevenueUsd.toFixed(2)],
        ["Disclosure", telemetry.revenueAndProfit.disclosure],
      ],
    },
    supplier_performance: {
      title: "Supplier Performance Report",
      rows: [
        ["Generated At (UTC)", ov.generatedAt],
        ["Total Suppliers", ov.health.supplier.total],
        ["Active Suppliers", ov.health.supplier.active],
        ["Live Connected Suppliers", ov.health.supplier.liveConnected],
        ["Sandbox Suppliers", ov.health.supplier.sandboxConnected],
        ["Failed Order Dispatches", ov.health.supplier.failedOrders],
        ["Unacknowledged Alerts", ov.health.supplier.unacknowledgedAlerts],
        ["Summary", ov.health.supplier.summaryLine],
      ],
    },
    customer_support: {
      title: "Customer Support Report",
      rows: [
        ["Generated At (UTC)", ov.generatedAt],
        ["Server Tickets Total", telemetry.customerComplaints.serverTicketsTotal],
        ["Open Support Tickets", telemetry.customerComplaints.serverOpenTickets],
        ["Escalated Complaints", telemetry.customerComplaints.escalatedComplaints],
        ["Open Fraud Appeals", fraud.metrics.openAppealsCount],
      ],
    },
    security_summary: {
      title: "Security & Audit Report",
      rows: [
        ["Generated At (UTC)", ov.generatedAt],
        ["Governance Audit Chain Intact", String(ov.health.auditIntegrity.intact)],
        ["Audit Chain Entries", ov.health.auditIntegrity.totalEntries],
        ["Open Fraud Cases", fraud.metrics.openCasesCount],
        ["Open Payment Disputes", fraud.metrics.openDisputesCount],
        ["Emergency Orders Paused", String(ov.emergency.ordersPaused)],
        ["Emergency Maintenance Notice", String(ov.emergency.maintenanceNoticeEnabled)],
        ["Policies Awaiting Legal Review", gov.riskSummary.policiesAwaitingLegalReviewCount],
      ],
    },
    marketing_summary: {
      title: "Marketing Performance Report",
      rows: [
        ["Generated At (UTC)", ov.generatedAt],
        ["Total Ad Spend (USD)", marketing.metrics.totalAdSpendUsd.toFixed(2)],
        ["Attributed Verified Revenue (USD)", marketing.metrics.verifiedRevenueUsd.toFixed(2)],
        ["Organic Traffic Events", marketing.metrics.organicTrafficEvents],
        ["Paid Traffic Events", marketing.metrics.paidTrafficEvents],
        ["Qualified Referrals", marketing.referralsSummary.qualifiedReferrals],
        ["Blocked Referral Abuse Attempts", marketing.referralsSummary.blockedAbuseAttempts],
      ],
    },
    operational_risk: {
      title: "Operational Risk Summary",
      rows: [
        ["Generated At (UTC)", ov.generatedAt],
        ["Website 5xx Error Rate (%)", ov.health.website.errorRatePct],
        ["API Latency p95 (ms)", ov.health.website.latencyP95Ms],
        ["Open Circuit Breakers", ov.health.website.openCircuits],
        ["Failed Automation Workflows", ov.health.automation.failedWorkflows],
        ["Automation Failure Queue", ov.health.automation.failureQueueCount],
        ["Failed Payment Transactions", ov.kpis.failedPaymentsCount],
        ["Unverified Suppliers", gov.riskSummary.unverifiedSuppliersCount],
        ["Missing Business Documents", gov.riskSummary.missingOrUnverifiedDocumentsCount],
      ],
    },
  };

  const selected = sections[reportType] || sections.daily_summary;
  const csvLines = ["Metric,Value", ...selected.rows.map(([k, v]) => `${csvCell(k)},${csvCell(v)}`)];

  appendGovernanceAudit({
    actor: adminEmail,
    action: "owner_report_exported",
    affectedRecord: reportType,
    result: "success",
    detail: `Generated owner report "${selected.title}"`,
  });

  return {
    reportType,
    title: selected.title,
    generatedAt: ov.generatedAt,
    rows: selected.rows.map(([metric, value]) => ({ metric, value: String(value) })),
    csv: csvLines.join("\n"),
    disclaimer:
      "Figures reflect live server records only. Sandbox/Test payments do not represent live bank settlements.",
  };
}

export function markAllOwnerNotificationsRead(adminEmail: string) {
  return acknowledgeAdminNotification({ ackAll: true, adminEmail });
}
