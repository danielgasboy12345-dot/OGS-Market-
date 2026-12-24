import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDurableFirestoreReady, loadDurableStoreSnapshot, registerDurableHydrator, scheduleDurableStoreSave } from "./firebaseDurable.ts";
import { isEphemeralTmpAllowed } from "./durableCoordinator.ts";
import type { GoogleGenAI } from "@google/genai";
import { getCustomerDigitalLibrary, getAdminDigitalOverview, getDigitalHealthSummary } from "./digital.ts";
import { getAdminPaymentOverview, getCustomerVerifiedPayments, getPaymentEnvironmentMode } from "./payments.ts";
import {
  getAdminSubscriptionsOverview,
  getCustomerSubscriptions,
  getSubscriptionAnalyticsSummary,
  getSubscriptionHealthSummary,
} from "./subscriptions.ts";
import {
  getAdminSuppliersOverview,
  getCustomerPhysicalOrders,
  getSupplierHealthSummary,
} from "./suppliers.ts";

export type SupportTicketCategory =
  | "order_shipping"
  | "payment_billing"
  | "digital_delivery"
  | "subscription"
  | "product_quality"
  | "complaint_escalation"
  | "general";

export type SupportTicketPriority = "low" | "medium" | "high" | "urgent";

export type NotificationSeverity = "critical" | "high" | "warning" | "info";
export type NotificationCategory =
  | "complaint"
  | "payment"
  | "supplier"
  | "digital"
  | "subscription"
  | "security"
  | "approval"
  | "system";

export type SensitiveActionType =
  | "issue_refund"
  | "change_payment_config"
  | "change_admin_permissions"
  | "cancel_significant_order";

export type AdminReportType =
  | "daily_sales"
  | "monthly_sales"
  | "revenue_profit"
  | "pending_orders"
  | "failed_transactions"
  | "customer_complaints"
  | "supplier_performance"
  | "subscription_fulfilment"
  | "comprehensive_brief";

export interface SupportChatTurn {
  id: string;
  role: "user" | "agent";
  text: string;
  timestamp: string;
  orderRef?: string;
  categoryDetected?: SupportTicketCategory;
  complaintAcknowledged?: boolean;
  escalationSuggested?: boolean;
  linkedTicketRef?: string;
}

export interface SupportConversationRecord {
  sessionKey: string;
  userId: string;
  userEmail?: string;
  messages: SupportChatTurn[];
  createdAt: string;
  updatedAt: string;
}

export interface ServerTicketMessage {
  id: string;
  senderUid: string;
  senderName: string;
  senderRole: "customer" | "admin" | "ai_assistant";
  body: string;
  createdAt: string;
}

export interface ServerSupportTicket {
  ticketRef: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  subject: string;
  message: string;
  category: SupportTicketCategory;
  priority: SupportTicketPriority;
  escalated: boolean;
  escalatedReason?: string;
  escalatedAt?: string;
  orderRef?: string;
  source: "manual" | "ai_support";
  status: "open" | "agent_replied" | "resolved";
  messages: ServerTicketMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface AdminNotificationRecord {
  id: string;
  sourceKey: string;
  timestamp: string;
  severity: NotificationSeverity;
  category: NotificationCategory;
  title: string;
  message: string;
  orderRef?: string;
  txRef?: string;
  ticketRef?: string;
  acknowledged: boolean;
  acknowledgedBy?: string;
  acknowledgedAt?: string;
}

export interface AiActionProposal {
  id: string;
  actionType: SensitiveActionType;
  title: string;
  rationale: string;
  severity: "high" | "critical";
  targetRef: string;
  payload: Record<string, unknown>;
  proposedBy: string;
  proposedAt: string;
  status: "pending_approval" | "approved" | "rejected" | "failed";
  decidedBy?: string;
  decidedAt?: string;
  decisionNote?: string;
  executionResult?: string;
}

export interface ServerErrorRecord {
  timestamp: string;
  endpoint: string;
  status: number;
  message: string;
}

interface PersistedAssistantStore {
  conversations: SupportConversationRecord[];
  tickets: ServerSupportTicket[];
  notifications: AdminNotificationRecord[];
  proposals: AiActionProposal[];
}

const STORE_FILE = path.join(os.tmpdir(), "ogs-market-phase9-store-v1.json");

function loadStore(): PersistedAssistantStore {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8")) as Partial<PersistedAssistantStore>;
      return {
        conversations: Array.isArray(parsed.conversations) ? parsed.conversations : [],
        tickets: Array.isArray(parsed.tickets) ? parsed.tickets : [],
        notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
        proposals: Array.isArray(parsed.proposals) ? parsed.proposals : [],
      };
    }
  } catch {
    // Initialize fresh store on corruption
  }
  return {
    conversations: [],
    tickets: [],
    notifications: [],
    proposals: [],
  };
}

const store: PersistedAssistantStore = loadStore();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<PersistedAssistantStore>>("assistant_store");
  if (!snap || typeof snap !== "object") return;
  if (Array.isArray(snap.conversations)) store.conversations = snap.conversations;
  if (Array.isArray(snap.tickets)) store.tickets = snap.tickets;
  if (Array.isArray(snap.notifications)) store.notifications = snap.notifications;
  if (Array.isArray(snap.proposals)) store.proposals = snap.proposals;
});

function saveStore() {
  try {
    if (store.conversations.length > 200) store.conversations.length = 200;
    if (store.tickets.length > 300) store.tickets.length = 300;
    if (store.notifications.length > 250) store.notifications.length = 250;
    if (store.proposals.length > 150) store.proposals.length = 150;
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("assistant_store", store);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[assistant] Refusing ephemeral /tmp write in production because durable Firestore is not ready.");
      return;
    }
    fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), "utf8");
  } catch {
    // Best-effort tmp persistence only when FIREBASE_SERVICE_ACCOUNT_JSON is missing
  }
}

export const SUPPORT_TICKET_CATEGORIES: {
  id: SupportTicketCategory;
  label: string;
}[] = [
  { id: "order_shipping", label: "Order & Shipping" },
  { id: "payment_billing", label: "Payment & Billing" },
  { id: "digital_delivery", label: "Digital Downloads" },
  { id: "subscription", label: "Subscriptions" },
  { id: "product_quality", label: "Product Quality / Damage" },
  { id: "complaint_escalation", label: "Formal Complaint / Escalation" },
  { id: "general", label: "General Inquiry" },
];

export function classifySupportMessage(text: string): {
  category: SupportTicketCategory;
  priority: SupportTicketPriority;
  isComplaint: boolean;
  shouldEscalate: boolean;
} {
  const lower = text.toLowerCase();

  const urgentMatch =
    /\b(fraud|scam|stolen|unauthorised|unauthorized|chargeback|double charged|charged twice|urgent|emergency|lawyer|legal)\b/i.test(
      lower,
    );
  const complaintMatch =
    /\b(complaint|broken|damaged|defective|missing|never arrived|not received|wrong item|terrible|angry|disappointed|unacceptable|failed|corrupted|revoked|locked out|escalate|supervisor|manager|human agent|speak to a human)\b/i.test(
      lower,
    );

  let category: SupportTicketCategory = "general";
  if (/\b(canva|capcut|netflix|subscription|renew|expir|activation|seat invite)\b/i.test(lower)) {
    category = "subscription";
  } else if (/\b(download|pdf|ebook|zip|link expired|digital|license|quota|file)\b/i.test(lower)) {
    category = "digital_delivery";
  } else if (/\b(pay|payment|flutterwave|card|declined|charged|refund|currency|invoice|tx)\b/i.test(lower)) {
    category = "payment_billing";
  } else if (/\b(broken|damaged|defective|wrong item|quality|fake|not working)\b/i.test(lower)) {
    category = "product_quality";
  } else if (/\b(ship|shipping|deliver|tracking|dhl|fedex|customs|dispatch|parcel|arrived)\b/i.test(lower)) {
    category = "order_shipping";
  } else if (complaintMatch || urgentMatch) {
    category = "complaint_escalation";
  }

  const priority: SupportTicketPriority = urgentMatch
    ? "urgent"
    : complaintMatch
      ? "high"
      : category === "payment_billing"
        ? "medium"
        : "low";

  const shouldEscalate =
    urgentMatch ||
    /\b(escalate|supervisor|manager|human|complaint|chargeback|fraud|never arrived|damaged|double charged|refund)\b/i.test(
      lower,
    );

  return {
    category,
    priority,
    isComplaint: complaintMatch || urgentMatch,
    shouldEscalate,
  };
}

// ============================================================================
// 1. AUTHENTICATED CUSTOMER RECORD RETRIEVAL (STRICT OWNER ISOLATION)
// ============================================================================

export interface CustomerRecordContextSummary {
  authenticated: boolean;
  uid?: string;
  email?: string;
  counts: {
    payments: number;
    physicalOrders: number;
    digitalItems: number;
    subscriptions: number;
    tickets: number;
  };
  summaryText: string;
}

export function getAuthenticatedCustomerSupportRecords(params: {
  uid: string;
  email?: string;
  orderRef?: string;
}): CustomerRecordContextSummary {
  const uid = params.uid;
  const email = (params.email || "").trim().toLowerCase();

  const payments = getCustomerVerifiedPayments(uid);
  const physicalOrders = getCustomerPhysicalOrders({ userId: uid, email });
  const digitalItems = getCustomerDigitalLibrary({ userId: uid, email });
  const subscriptions = getCustomerSubscriptions({ userId: uid, email });
  const tickets = listCustomerSupportTickets(uid, email);

  const lines: string[] = [];
  lines.push(`Verified Authenticated Account: UID=${uid}${email ? `, Email=${email}` : ""}`);

  if (payments.length === 0 && physicalOrders.length === 0 && digitalItems.length === 0 && subscriptions.length === 0 && tickets.length === 0) {
    lines.push("Server Customer Ledger: No payments, central tracking records, digital deliveries, subscriptions, or server tickets found for this account yet.");
  }

  if (payments.length > 0) {
    lines.push(
      "Customer Server Payment Transactions:\n" +
        payments
          .slice(0, 8)
          .map(
            (p) =>
              `- Tx ${p.txRef} | Order ${p.orderRef} | Status=${p.status} (verifiedByServer=${p.verifiedByServer}) | ${p.quote.transactionCurrency} ${p.quote.transactionAmount} (USD $${p.totalUsd.toFixed(2)}) via ${p.providerName} | Fulfilment=${p.fulfilment.overallState}${p.failureReason ? ` | Failure=${p.failureReason}` : ""}${p.refundRef ? ` | RefundRef=${p.refundRef}` : ""}`,
          )
          .join("\n"),
    );
  }

  if (physicalOrders.length > 0) {
    lines.push(
      "Customer Physical Shipping & Tracking Records:\n" +
        physicalOrders
          .slice(0, 8)
          .map(
            (o) =>
              `- Order ${o.orderRef} | Stage=${o.trackingStage} | Carrier=${o.carrierName || "Pending assignment"} | Tracking=${o.trackingNumber || "Not assigned yet"} | ETA=${o.estimatedDeliveryWindow || "Pending"} | Items=${o.items.map((i) => `${i.title} x${i.qty}`).join(", ")}${o.lastSubmissionError ? ` | Issue=${o.lastSubmissionError}` : ""}`,
          )
          .join("\n"),
    );
  }

  if (digitalItems.length > 0) {
    lines.push(
      "Customer Digital Library Entitlements:\n" +
        digitalItems
          .slice(0, 10)
          .map(
            (d) =>
              `- ${d.productTitle} (Order ${d.orderRef}) | Status=${d.status} | Downloads=${d.downloadsUsed}/${d.maxDownloads} (${d.remainingDownloads} remaining) | Version=v${d.versionGranted} (Latest v${d.latestVersion})${d.revokedReason ? ` | Revoked=${d.revokedReason}` : ""}`,
          )
          .join("\n"),
    );
  }

  if (subscriptions.length > 0) {
    lines.push(
      "Customer Authorised Subscriptions:\n" +
        subscriptions
          .slice(0, 10)
          .map(
            (s) =>
              `- ${s.productTitle} (${s.subscriptionId}, Order ${s.orderRef}) | Status=${s.status} | Expires=${s.expirationDate || "Pending activation"} | AutoRenewAgreed=${s.autoRenewAgreed}${s.activationInstruction ? ` | Note=${s.activationInstruction}` : ""}${s.lastError ? ` | Error=${s.lastError}` : ""}`,
          )
          .join("\n"),
    );
  }

  if (tickets.length > 0) {
    lines.push(
      "Customer Server Support Tickets:\n" +
        tickets
          .slice(0, 6)
          .map(
            (t) =>
              `- ${t.ticketRef} [${t.category}/${t.priority}${t.escalated ? "/ESCALATED" : ""}] "${t.subject}" | Status=${t.status}${t.orderRef ? ` | OrderRef=${t.orderRef}` : ""}`,
          )
          .join("\n"),
    );
  }

  if (params.orderRef) {
    const cleanRef = params.orderRef.trim().toLowerCase();
    const matchedPay = payments.find((p) => p.orderRef.toLowerCase() === cleanRef || p.txRef.toLowerCase() === cleanRef);
    const matchedShip = physicalOrders.find((o) => o.orderRef.toLowerCase() === cleanRef);
    if (!matchedPay && !matchedShip) {
      lines.push(
        `Note on requested OrderRef "${params.orderRef}": Not found in server payment/central tracking ledgers for this signed-in account (if it is an earlier client order, verify against attached signed-in client order context or guide customer to check My Account).`,
      );
    }
  }

  return {
    authenticated: true,
    uid,
    email: params.email,
    counts: {
      payments: payments.length,
      physicalOrders: physicalOrders.length,
      digitalItems: digitalItems.length,
      subscriptions: subscriptions.length,
      tickets: tickets.length,
    },
    summaryText: lines.join("\n\n"),
  };
}

// ============================================================================
// 2. CONVERSATION HISTORY STORE (STRICT SESSION / UID SCOPING)
// ============================================================================

export function resolveConversationSessionKey(params: {
  uid?: string;
  anonymousSessionId?: string;
}): string {
  if (params.uid) {
    return `uid:${params.uid}`;
  }
  const clean = (params.anonymousSessionId || "guest-default")
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 64);
  return `guest:${clean || "guest-default"}`;
}

export function getSupportConversation(params: {
  sessionKey: string;
  requesterUid?: string;
}): SupportConversationRecord | null {
  const existing = store.conversations.find((c) => c.sessionKey === params.sessionKey);
  if (!existing) return null;
  if (existing.userId !== "guest" && existing.userId !== params.requesterUid) {
    return null;
  }
  return existing;
}

export function appendSupportConversationTurns(params: {
  sessionKey: string;
  userId: string;
  userEmail?: string;
  turns: Omit<SupportChatTurn, "id" | "timestamp">[];
}): SupportConversationRecord {
  const now = new Date().toISOString();
  let conv = store.conversations.find((c) => c.sessionKey === params.sessionKey);
  if (!conv) {
    conv = {
      sessionKey: params.sessionKey,
      userId: params.userId,
      userEmail: params.userEmail,
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
    store.conversations.unshift(conv);
  } else {
    if (params.userId !== "guest") conv.userId = params.userId;
    if (params.userEmail) conv.userEmail = params.userEmail;
    conv.updatedAt = now;
  }

  for (const t of params.turns) {
    conv.messages.push({
      id: `CHAT-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
      timestamp: now,
      ...t,
    });
  }
  if (conv.messages.length > 60) {
    conv.messages = conv.messages.slice(-60);
  }
  saveStore();
  return conv;
}

export function clearSupportConversation(params: {
  sessionKey: string;
  requesterUid?: string;
}): boolean {
  const idx = store.conversations.findIndex((c) => c.sessionKey === params.sessionKey);
  if (idx === -1) return false;
  const target = store.conversations[idx];
  if (target.userId !== "guest" && target.userId !== params.requesterUid) {
    return false;
  }
  store.conversations.splice(idx, 1);
  saveStore();
  return true;
}

// ============================================================================
// 3. CATEGORISED SUPPORT TICKETS & ESCALATION WORKFLOW
// ============================================================================

export function addOrSyncAdminNotification(params: {
  sourceKey: string;
  severity: NotificationSeverity;
  category: NotificationCategory;
  title: string;
  message: string;
  orderRef?: string;
  txRef?: string;
  ticketRef?: string;
}): { notification: AdminNotificationRecord; created: boolean } {
  const existing = store.notifications.find((n) => n.sourceKey === params.sourceKey);
  if (existing) {
    return { notification: existing, created: false };
  }
  const notification: AdminNotificationRecord = {
    id: `NTF-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 899)}`,
    sourceKey: params.sourceKey,
    timestamp: new Date().toISOString(),
    severity: params.severity,
    category: params.category,
    title: params.title.slice(0, 140),
    message: params.message.slice(0, 420),
    orderRef: params.orderRef,
    txRef: params.txRef,
    ticketRef: params.ticketRef,
    acknowledged: false,
  };
  store.notifications.unshift(notification);
  saveStore();
  return { notification, created: true };
}

export function createServerSupportTicket(params: {
  ticketRef?: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  subject: string;
  message: string;
  category?: SupportTicketCategory;
  priority?: SupportTicketPriority;
  escalateToAdmin?: boolean;
  escalatedReason?: string;
  orderRef?: string;
  source?: "manual" | "ai_support";
}): { ticket: ServerSupportTicket; notificationCreated: boolean } {
  const now = new Date().toISOString();
  const classification = classifySupportMessage(`${params.subject} ${params.message}`);
  const category = params.category || classification.category;
  const priority = params.priority || (params.escalateToAdmin ? "high" : classification.priority);
  const escalated = Boolean(params.escalateToAdmin || classification.shouldEscalate || priority === "urgent");
  const ticketRef =
    params.ticketRef?.trim() || `TKT-${Math.floor(10000 + Math.random() * 89999)}`;

  const existing = store.tickets.find((t) => t.ticketRef === ticketRef);
  if (existing) {
    return { ticket: existing, notificationCreated: false };
  }

  const ticket: ServerSupportTicket = {
    ticketRef,
    userId: params.userId,
    customerName: params.customerName.trim().slice(0, 120) || "OGS Customer",
    customerEmail: params.customerEmail.trim().slice(0, 160),
    subject: params.subject.trim().slice(0, 160),
    message: params.message.trim().slice(0, 1200),
    category,
    priority,
    escalated,
    escalatedReason: escalated
      ? params.escalatedReason || "Escalated by Customer Support Assistant for Super Admin review."
      : undefined,
    escalatedAt: escalated ? now : undefined,
    orderRef: params.orderRef?.trim().slice(0, 40) || undefined,
    source: params.source || "manual",
    status: "open",
    messages: [
      {
        id: `TMSG-${Date.now()}-1`,
        senderUid: params.userId,
        senderName: params.customerName.trim().slice(0, 100) || "Customer",
        senderRole: "customer",
        body: params.message.trim().slice(0, 1200),
        createdAt: now,
      },
    ],
    createdAt: now,
    updatedAt: now,
  };

  store.tickets.unshift(ticket);
  saveStore();

  let notificationCreated = false;
  if (escalated || classification.isComplaint) {
    const res = addOrSyncAdminNotification({
      sourceKey: `ticket:${ticket.ticketRef}`,
      severity: priority === "urgent" ? "critical" : escalated ? "high" : "warning",
      category: "complaint",
      title: `${escalated ? "Escalated Complaint" : "Customer Complaint"} • ${ticket.ticketRef}`,
      message: `[${category}] ${ticket.subject} — ${ticket.message.slice(0, 180)}`,
      orderRef: ticket.orderRef,
      ticketRef: ticket.ticketRef,
    });
    notificationCreated = res.created;
  }

  return { ticket, notificationCreated };
}

export function escalateServerSupportTicket(params: {
  ticketRef: string;
  requesterUid: string;
  isSuperAdmin: boolean;
  reason?: string;
}): { ok: boolean; statusCode: number; ticket?: ServerSupportTicket; error?: string } {
  const ticket = store.tickets.find((t) => t.ticketRef === params.ticketRef);
  if (!ticket) {
    return { ok: false, statusCode: 404, error: `Ticket ${params.ticketRef} not found.` };
  }
  if (!params.isSuperAdmin && ticket.userId !== params.requesterUid) {
    return { ok: false, statusCode: 403, error: "Forbidden: You can only escalate your own tickets." };
  }

  const now = new Date().toISOString();
  ticket.escalated = true;
  if (ticket.priority === "low" || ticket.priority === "medium") {
    ticket.priority = "high";
  }
  ticket.escalatedReason =
    params.reason?.trim().slice(0, 240) ||
    "Escalated to OGS Super Administrator for urgent review.";
  ticket.escalatedAt = ticket.escalatedAt || now;
  ticket.updatedAt = now;
  saveStore();

  addOrSyncAdminNotification({
    sourceKey: `ticket-escalated:${ticket.ticketRef}`,
    severity: ticket.priority === "urgent" ? "critical" : "high",
    category: "complaint",
    title: `Escalated Support Ticket ${ticket.ticketRef}`,
    message: `${ticket.subject} (${ticket.category}) — ${ticket.escalatedReason}`,
    orderRef: ticket.orderRef,
    ticketRef: ticket.ticketRef,
  });

  return { ok: true, statusCode: 200, ticket };
}

export function replyServerSupportTicket(params: {
  ticketRef: string;
  senderUid: string;
  senderName: string;
  senderRole: "customer" | "admin";
  body: string;
  resolveTicket?: boolean;
}): { ok: boolean; statusCode: number; ticket?: ServerSupportTicket; error?: string } {
  const ticket = store.tickets.find((t) => t.ticketRef === params.ticketRef);
  if (!ticket) {
    return { ok: false, statusCode: 404, error: `Ticket ${params.ticketRef} not found.` };
  }
  if (params.senderRole !== "admin" && ticket.userId !== params.senderUid) {
    return { ok: false, statusCode: 403, error: "Forbidden: Cannot reply to another customer's ticket." };
  }

  const clean = params.body.trim().slice(0, 1200);
  if (!clean) {
    return { ok: false, statusCode: 400, error: "Reply message cannot be empty." };
  }

  const now = new Date().toISOString();
  ticket.messages.push({
    id: `TMSG-${Date.now()}-${Math.floor(Math.random() * 999)}`,
    senderUid: params.senderUid,
    senderName: params.senderName.slice(0, 100),
    senderRole: params.senderRole,
    body: clean,
    createdAt: now,
  });
  ticket.status =
    params.senderRole === "admin"
      ? params.resolveTicket
        ? "resolved"
        : "agent_replied"
      : "open";
  ticket.updatedAt = now;
  saveStore();

  return { ok: true, statusCode: 200, ticket };
}

export function listCustomerSupportTickets(uid: string, email?: string): ServerSupportTicket[] {
  const lowerEmail = (email || "").trim().toLowerCase();
  return store.tickets.filter(
    (t) =>
      (t.userId && t.userId !== "guest" && t.userId === uid) ||
      (Boolean(lowerEmail) && t.customerEmail.toLowerCase() === lowerEmail),
  );
}

export function listAllSupportTicketsForAdmin(): ServerSupportTicket[] {
  return [...store.tickets].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

// ============================================================================
// 4. OPERATIONAL TELEMETRY AGGREGATOR & NOTIFICATION CENTRE (REAL DATA ONLY)
// ============================================================================

export interface ClientAdminTelemetrySummary {
  ordersCount?: number;
  ordersPendingCount?: number;
  ordersTotalUsd?: number;
  refundsPendingCount?: number;
  ticketsOpenCount?: number;
  lowStockProducts?: { id: string; title: string; stockCount: number }[];
  productsCount?: number;
  heldReviewsCount?: number;
}

export interface RealAdminTelemetrySnapshot {
  generatedAt: string;
  paymentEnvironmentMode: string;
  dailySales: {
    utcDate: string;
    paidOrderCount: number;
    settledRevenueUsd: number;
  };
  monthlySales: {
    windowDays: number;
    paidOrderCount: number;
    settledRevenueUsd: number;
  };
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
    categoryCounts: Record<string, number>;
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
    category: NotificationCategory;
    title: string;
    detail: string;
    ref?: string;
  }[];
  recentServerErrors: ServerErrorRecord[];
  unavailableFeeds: string[];
}

export function syncOperationalNotifications(
  recentServerErrors: ServerErrorRecord[] = [],
  clientSummary?: ClientAdminTelemetrySummary,
): {
  notifications: AdminNotificationRecord[];
  unreadCount: number;
  criticalCount: number;
  telemetry: RealAdminTelemetrySnapshot;
} {
  const telemetry = buildRealAdminTelemetry({ recentServerErrors, clientSummary });

  // Sync payment failures & invalid webhooks
  const payOverview = getAdminPaymentOverview();
  for (const tx of payOverview.transactions) {
    if (tx.status === "failed" || tx.status === "currency_mismatch") {
      addOrSyncAdminNotification({
        sourceKey: `pay-fail:${tx.txRef}:${tx.status}`,
        severity: tx.status === "currency_mismatch" ? "critical" : "high",
        category: "payment",
        title:
          tx.status === "currency_mismatch"
            ? `Currency Mismatch Blocked • ${tx.txRef}`
            : `Payment Failed • ${tx.txRef}`,
        message: `${tx.providerName} ${tx.quote.transactionCurrency} ${tx.quote.transactionAmount} for ${tx.orderRef}: ${tx.failureReason || tx.status}`,
        orderRef: tx.orderRef,
        txRef: tx.txRef,
      });
    }
  }

  for (const wh of payOverview.webhookHealth.recentLogs) {
    if (!wh.signatureValid) {
      addOrSyncAdminNotification({
        sourceKey: `wh-sig:${wh.id}`,
        severity: "critical",
        category: "security",
        title: `Invalid Webhook Signature Rejected (${wh.providerId.toUpperCase()})`,
        message: `${wh.detail} (TxRef: ${wh.txRef})`,
        txRef: wh.txRef !== "UNKNOWN" ? wh.txRef : undefined,
      });
    }
  }

  // Sync supplier API errors & failed physical fulfilments
  const supOverview = getAdminSuppliersOverview();
  for (const err of supOverview.errorLogs) {
    if (!err.acknowledged) {
      addOrSyncAdminNotification({
        sourceKey: `sup-err:${err.id}`,
        severity: err.severity === "error" ? "high" : "warning",
        category: "supplier",
        title: `Supplier Alert • ${err.supplierName || err.category}`,
        message: err.message,
        orderRef: err.orderRef,
      });
    }
  }

  // Sync digital delivery failures / blocked attempts
  const digOverview = getAdminDigitalOverview();
  for (const del of digOverview.deliveries) {
    if (del.status === "failed") {
      addOrSyncAdminNotification({
        sourceKey: `dig-fail:${del.deliveryId}`,
        severity: "high",
        category: "digital",
        title: `Digital Delivery Failed • ${del.deliveryId}`,
        message: `Order ${del.orderRef} (${del.productTitle}): ${del.emailDetail}`,
        orderRef: del.orderRef,
        txRef: del.txRef,
      });
    }
  }

  // Sync subscription activation failures
  const subOverview = getAdminSubscriptionsOverview();
  for (const rec of subOverview.failedQueue) {
    addOrSyncAdminNotification({
      sourceKey: `sub-fail:${rec.subscriptionId}:${rec.activationAttempts}`,
      severity: "high",
      category: "subscription",
      title: `Subscription Activation Alert • ${rec.productTitle}`,
      message: `Sub ${rec.subscriptionId} (Order ${rec.orderRef}): ${rec.lastError || rec.status}`,
      orderRef: rec.orderRef,
      txRef: rec.txRef,
    });
  }

  // Sync suspicious anomalies detected across domains
  for (const sus of telemetry.suspiciousActivities) {
    addOrSyncAdminNotification({
      sourceKey: `sus:${sus.id}`,
      severity: sus.severity,
      category: "security",
      title: sus.title,
      message: sus.detail,
      txRef: sus.ref,
    });
  }

  const notifications = [...store.notifications].sort(
    (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp),
  );
  const unreadCount = notifications.filter((n) => !n.acknowledged).length;
  const criticalCount = notifications.filter(
    (n) => !n.acknowledged && (n.severity === "critical" || n.severity === "high"),
  ).length;

  return { notifications, unreadCount, criticalCount, telemetry };
}

export function buildRealAdminTelemetry(params: {
  recentServerErrors?: ServerErrorRecord[];
  clientSummary?: ClientAdminTelemetrySummary;
}): RealAdminTelemetrySnapshot {
  const now = new Date();
  const utcDayPrefix = now.toISOString().slice(0, 10);
  const thirtyDaysAgoMs = now.getTime() - 30 * 86_400_000;

  const payOverview = getAdminPaymentOverview();
  const supOverview = getAdminSuppliersOverview();
  const supHealth = getSupplierHealthSummary();
  const digOverview = getAdminDigitalOverview();
  const digHealth = getDigitalHealthSummary();
  const subOverview = getAdminSubscriptionsOverview();
  const subAnalytics = getSubscriptionAnalyticsSummary();
  const subHealth = getSubscriptionHealthSummary();

  const paidTxs = payOverview.transactions.filter((t) => t.status === "succeeded");
  const dailyPaid = paidTxs.filter((t) => (t.verifiedAt || t.createdAt).startsWith(utcDayPrefix));
  const monthlyPaid = paidTxs.filter((t) => Date.parse(t.verifiedAt || t.createdAt) >= thirtyDaysAgoMs);

  const dailyUsd = Number(dailyPaid.reduce((sum, t) => sum + t.totalUsd, 0).toFixed(2));
  const monthlyUsd = Number(monthlyPaid.reduce((sum, t) => sum + t.totalUsd, 0).toFixed(2));
  const refundedUsd = Number(
    payOverview.transactions
      .filter((t) => t.status === "refunded")
      .reduce((sum, t) => sum + t.totalUsd, 0)
      .toFixed(2),
  );

  const failedOnly = payOverview.transactions.filter((t) => t.status === "failed");
  const cancelledOnly = payOverview.transactions.filter((t) => t.status === "cancelled");
  const mismatchOnly = payOverview.transactions.filter((t) => t.status === "currency_mismatch");

  // Suspicious / Unusual activity detection from REAL records only
  const suspiciousActivities: RealAdminTelemetrySnapshot["suspiciousActivities"] = [];
  if (payOverview.webhookHealth.invalidSignaturesRejected > 0) {
    suspiciousActivities.push({
      id: `invalid-pay-sig-${payOverview.webhookHealth.invalidSignaturesRejected}`,
      severity: "critical",
      category: "security",
      title: "Invalid Payment Webhook Signature(s) Detected",
      detail: `${payOverview.webhookHealth.invalidSignaturesRejected} webhook call(s) failed cryptographic signature verification and were rejected.`,
    });
  }
  const subInvalidHooks = subOverview.webhookLogs.filter((w) => !w.signatureValid).length;
  if (subInvalidHooks > 0) {
    suspiciousActivities.push({
      id: `invalid-sub-sig-${subInvalidHooks}`,
      severity: "critical",
      category: "security",
      title: "Invalid Subscription Supplier Webhook Signature(s)",
      detail: `${subInvalidHooks} subscription webhook request(s) had invalid signatures and were blocked.`,
    });
  }
  const blockedDownloads = digOverview.recentDownloads.filter((d) => d.outcome !== "completed");
  if (blockedDownloads.length >= 2) {
    suspiciousActivities.push({
      id: `blocked-dl-${blockedDownloads.length}`,
      severity: "warning",
      category: "security",
      title: "Repeated Blocked Digital Download Attempts",
      detail: `${blockedDownloads.length} blocked download attempt(s) recorded (limit, expired token, revoked, or unauthorized).`,
    });
  }
  // Detect multiple failed payments from the same customer email
  const failsByEmail = new Map<string, number>();
  for (const f of [...failedOnly, ...mismatchOnly]) {
    const em = f.customerEmail.toLowerCase();
    failsByEmail.set(em, (failsByEmail.get(em) || 0) + 1);
  }
  for (const [email, count] of failsByEmail.entries()) {
    if (count >= 2) {
      suspiciousActivities.push({
        id: `multi-fail-${email}-${count}`,
        severity: "high",
        category: "security",
        title: "Repeated Failed / Mismatched Payment Velocity",
        detail: `Account ${email} recorded ${count} failed or currency-mismatched payment attempts.`,
      });
    }
  }
  if (mismatchOnly.length > 0) {
    suspiciousActivities.push({
      id: `mismatch-${mismatchOnly[0].txRef}`,
      severity: "critical",
      category: "payment",
      title: "Payment Currency / Amount Mismatch Guard Triggered",
      detail: `${mismatchOnly.length} transaction(s) blocked due to currency or amount discrepancy (latest: ${mismatchOnly[0].txRef}).`,
      ref: mismatchOnly[0].txRef,
    });
  }

  const categoryCounts: Record<string, number> = {};
  for (const t of store.tickets) {
    categoryCounts[t.category] = (categoryCounts[t.category] || 0) + 1;
  }
  const escalatedTickets = store.tickets.filter((t) => t.escalated && t.status !== "resolved");

  const unavailableFeeds: string[] = [];
  if (payOverview.environmentMode === "test") {
    unavailableFeeds.push(
      "Live Production Payment Settlement (Payments are running in Test / Sandbox Mode via Flutterwave as the sole active gateway for Nigeria and international customers).",
    );
  }
  if (supHealth.liveConnectedCount === 0) {
    unavailableFeeds.push(
      "Live External Physical Dropshipping Supplier Feeds (Running Sandbox/Test Adapters; no external live warehouse API connected).",
    );
  }
  if (subHealth.liveSupplierCount === 0) {
    unavailableFeeds.push(
      "Live External Commercial Subscription Partner API (Authorised sandbox adapter active; awaiting live distributor connection if applicable).",
    );
  }
  unavailableFeeds.push(
    "External Browser APM / Error Telemetry (Only backend route errors and domain failure logs are tracked).",
  );

  return {
    generatedAt: now.toISOString(),
    paymentEnvironmentMode: getPaymentEnvironmentMode(),
    dailySales: {
      utcDate: utcDayPrefix,
      paidOrderCount: dailyPaid.length,
      settledRevenueUsd: dailyUsd,
    },
    monthlySales: {
      windowDays: 30,
      paidOrderCount: monthlyPaid.length,
      settledRevenueUsd: monthlyUsd,
    },
    revenueAndProfit: {
      totalSettledRevenueUsd: payOverview.stats.totalSettledUsd,
      refundedVolumeUsd: refundedUsd,
      knownSubscriptionCostUsd: subAnalytics.totalSupplierCostUsd,
      subscriptionConfirmedRevenueUsd: subAnalytics.grossConfirmedRevenueUsd,
      subscriptionEstimatedNetProfitUsd: subAnalytics.estimatedNetProfitUsd,
      digitalConfirmedRevenueUsd: digOverview.metrics.totalDigitalRevenueUsd,
      uncostedOrNonSubscriptionTxCount: Math.max(0, paidTxs.length - subAnalytics.totalSold),
      disclosure:
        "Figures sum verified server-ledger transactions only. Estimated profit is computed precisely where supplier unit cost is recorded (subscriptions & imported supplier items); transactions from bundled sample SKUs without live invoice costs are disclosed as uncosted.",
    },
    pendingOrders: {
      pendingPaymentTxCount: payOverview.stats.pending,
      physicalAwaitingOrProcessingCount: supOverview.fulfilmentOrders.filter(
        (o) => !["delivered", "cancelled", "refund_or_return_processing"].includes(o.trackingStage),
      ).length,
      subscriptionPendingCount: subAnalytics.pending,
      clientOrdersPendingCount: params.clientSummary?.ordersPendingCount ?? 0,
      clientRefundsPendingCount: params.clientSummary?.refundsPendingCount ?? 0,
    },
    failedTransactions: {
      failedCount: failedOnly.length,
      cancelledCount: cancelledOnly.length,
      currencyMismatchCount: mismatchOnly.length,
      invalidWebhookSignatures: payOverview.webhookHealth.invalidSignaturesRejected,
      recentFailures: [...failedOnly, ...mismatchOnly, ...cancelledOnly].slice(0, 12).map((t) => ({
        txRef: t.txRef,
        orderRef: t.orderRef,
        providerName: t.providerName,
        status: t.status,
        currency: t.quote.transactionCurrency,
        amount: t.quote.transactionAmount,
        reason: t.failureReason || t.status,
        createdAt: t.createdAt,
      })),
    },
    customerComplaints: {
      serverTicketsTotal: store.tickets.length,
      serverOpenTickets: store.tickets.filter((t) => t.status !== "resolved").length,
      escalatedComplaints: escalatedTickets.length,
      clientOpenTickets: params.clientSummary?.ticketsOpenCount ?? 0,
      categoryCounts,
      recentEscalated: escalatedTickets.slice(0, 8).map((t) => ({
        ticketRef: t.ticketRef,
        subject: t.subject,
        category: t.category,
        priority: t.priority,
        orderRef: t.orderRef,
        updatedAt: t.updatedAt,
      })),
    },
    supplierPerformance: {
      totalSuppliers: supHealth.totalSuppliers,
      activeSuppliers: supHealth.activeSuppliers,
      liveConnectedCount: supHealth.liveConnectedCount,
      sandboxConnectedCount: supHealth.sandboxConnectedCount,
      publishedProducts: supHealth.publishedProductCount,
      pendingReviewProducts: supHealth.pendingReviewCount,
      lowOrOutOfStockProducts: supHealth.lowOrOutOfStockCount,
      failedOrderDispatches: supHealth.failedOrderCount,
      unacknowledgedErrors: supHealth.unacknowledgedAlertCount,
      summaryLine: supHealth.summaryLine,
      recentErrors: supOverview.errorLogs.slice(0, 10),
    },
    subscriptionFulfilment: {
      totalSold: subAnalytics.totalSold,
      active: subAnalytics.active,
      expiringSoon: subAnalytics.expiringSoon,
      expired: subAnalytics.expired,
      pendingActivation: subAnalytics.pending,
      failedActivation: subAnalytics.failed,
      cancelledOrRevoked: subAnalytics.cancelledOrRevoked,
      activationSuccessRatePct: subAnalytics.activationSuccessRatePct,
      renewalRatePct: subAnalytics.renewalRatePct,
      summaryLine: subHealth.summaryLine,
    },
    digitalDelivery: {
      publishedProducts: digHealth.publishedCount,
      totalProducts: digHealth.totalCount,
      activeDeliveries: digHealth.activeDeliveries,
      failedDeliveries: digHealth.failedDeliveries,
      revokedDeliveries: digHealth.revokedDeliveries,
      completedDownloads: digOverview.metrics.totalDownloadsCompleted,
      blockedDownloadAttempts: digOverview.metrics.blockedDownloadAttempts,
      summaryLine: digHealth.summaryLine,
    },
    suspiciousActivities,
    recentServerErrors: (params.recentServerErrors || []).slice(0, 15),
    unavailableFeeds,
  };
}

export function acknowledgeAdminNotification(params: {
  notificationId?: string;
  ackAll?: boolean;
  adminEmail: string;
}): { updatedCount: number; notifications: AdminNotificationRecord[] } {
  const now = new Date().toISOString();
  let updatedCount = 0;
  for (const n of store.notifications) {
    if (params.ackAll || n.id === params.notificationId) {
      if (!n.acknowledged) {
        n.acknowledged = true;
        n.acknowledgedBy = params.adminEmail;
        n.acknowledgedAt = now;
        updatedCount++;
      }
    }
  }
  if (updatedCount > 0) saveStore();
  return {
    updatedCount,
    notifications: [...store.notifications].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)),
  };
}

// ============================================================================
// 5. GROUNDED AI REPORTS GENERATOR (NO INVENTED METRICS)
// ============================================================================

export async function generateGroundedAdminReport(params: {
  reportType: AdminReportType;
  ai: GoogleGenAI | null;
  adminEmail: string;
  recentServerErrors?: ServerErrorRecord[];
  clientSummary?: ClientAdminTelemetrySummary;
}): Promise<{
  reportType: AdminReportType;
  generatedAt: string;
  metrics: Record<string, unknown>;
  unavailableFeeds: string[];
  aiStatus: "ai_live" | "ai_unavailable";
  aiNarrative: string;
  model?: string;
}> {
  const telemetry = buildRealAdminTelemetry({
    recentServerErrors: params.recentServerErrors,
    clientSummary: params.clientSummary,
  });

  const metricSliceByType: Record<AdminReportType, Record<string, unknown>> = {
    daily_sales: {
      dailySales: telemetry.dailySales,
      paymentMode: telemetry.paymentEnvironmentMode,
      clientOrdersCount: params.clientSummary?.ordersCount ?? 0,
    },
    monthly_sales: {
      monthlySales: telemetry.monthlySales,
      paymentMode: telemetry.paymentEnvironmentMode,
      clientOrdersTotalUsd: params.clientSummary?.ordersTotalUsd ?? 0,
    },
    revenue_profit: {
      revenueAndProfit: telemetry.revenueAndProfit,
      dailySales: telemetry.dailySales,
      monthlySales: telemetry.monthlySales,
    },
    pending_orders: {
      pendingOrders: telemetry.pendingOrders,
    },
    failed_transactions: {
      failedTransactions: telemetry.failedTransactions,
      paymentMode: telemetry.paymentEnvironmentMode,
    },
    customer_complaints: {
      customerComplaints: telemetry.customerComplaints,
    },
    supplier_performance: {
      supplierPerformance: telemetry.supplierPerformance,
    },
    subscription_fulfilment: {
      subscriptionFulfilment: telemetry.subscriptionFulfilment,
    },
    comprehensive_brief: {
      dailySales: telemetry.dailySales,
      monthlySales: telemetry.monthlySales,
      revenueAndProfit: telemetry.revenueAndProfit,
      pendingOrders: telemetry.pendingOrders,
      failedTransactions: telemetry.failedTransactions,
      customerComplaints: telemetry.customerComplaints,
      supplierPerformance: telemetry.supplierPerformance,
      subscriptionFulfilment: telemetry.subscriptionFulfilment,
      digitalDelivery: telemetry.digitalDelivery,
      suspiciousActivities: telemetry.suspiciousActivities,
    },
  };

  const selectedMetrics = metricSliceByType[params.reportType] || metricSliceByType.comprehensive_brief;

  if (!params.ai) {
    return {
      reportType: params.reportType,
      generatedAt: telemetry.generatedAt,
      metrics: selectedMetrics,
      unavailableFeeds: telemetry.unavailableFeeds,
      aiStatus: "ai_unavailable",
      aiNarrative:
        "Gemini narrative synthesis is currently unavailable because GEMINI_API_KEY is not configured on the server. All numerical metrics shown above are factual real-time database aggregations.",
    };
  }

  try {
    const interaction = await params.ai.interactions.create({
      model: "gemini-4-hydrogen",
      system_instruction: [
        "You are the OGS Market Super Administrator Financial & Operations Analyst.",
        "Generate a concise, executive-grade report strictly from the verified JSON metrics provided.",
        "CRITICAL RULES:",
        "1. NEVER invent, extrapolate, or alter any number, dollar figure, order ID, or error count.",
        "2. If a metric is 0 or empty, explicitly state that 0 records exist in the database.",
        "3. Explicitly highlight when payment gateways or external supplier APIs are in Test/Sandbox mode or not connected.",
        "4. Never claim to execute refunds, config changes, order cancellations, or permission updates automatically.",
      ].join("\n"),
      input: [
        `Requested Report: ${params.reportType}`,
        `Verified Admin: ${params.adminEmail}`,
        `Verified Database Metrics JSON:\n${JSON.stringify(selectedMetrics, null, 2)}`,
        `Feed Availability Boundaries:\n${telemetry.unavailableFeeds.join("\n")}`,
      ].join("\n\n"),
      generation_config: { thinking_level: "low" },
      store: false,
    });

    const narrative = interaction.output_text?.trim();
    if (!narrative) {
      return {
        reportType: params.reportType,
        generatedAt: telemetry.generatedAt,
        metrics: selectedMetrics,
        unavailableFeeds: telemetry.unavailableFeeds,
        aiStatus: "ai_unavailable",
        aiNarrative: "Gemini returned an empty narrative response. Review the verified metrics table above.",
      };
    }

    return {
      reportType: params.reportType,
      generatedAt: telemetry.generatedAt,
      metrics: selectedMetrics,
      unavailableFeeds: telemetry.unavailableFeeds,
      aiStatus: "ai_live",
      aiNarrative: narrative,
      model: "gemini-4-hydrogen",
    };
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : "Failed to reach Gemini API.";
    return {
      reportType: params.reportType,
      generatedAt: telemetry.generatedAt,
      metrics: selectedMetrics,
      unavailableFeeds: telemetry.unavailableFeeds,
      aiStatus: "ai_unavailable",
      aiNarrative: `AI narrative error (${errMsg}). Verified database metrics are displayed accurately above.`,
    };
  }
}

// ============================================================================
// 6. SUPER ADMIN EXPLICIT APPROVAL QUEUE FOR SENSITIVE OPERATIONS
// ============================================================================

export function listAiActionProposals(): AiActionProposal[] {
  return [...store.proposals].sort((a, b) => Date.parse(b.proposedAt) - Date.parse(a.proposedAt));
}

export function proposeSensitiveAction(params: {
  actionType: SensitiveActionType;
  title: string;
  rationale: string;
  severity?: "high" | "critical";
  targetRef: string;
  payload: Record<string, unknown>;
  proposedBy: string;
}): AiActionProposal {
  const proposal: AiActionProposal = {
    id: `APR-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 899)}`,
    actionType: params.actionType,
    title: params.title.trim().slice(0, 140),
    rationale: params.rationale.trim().slice(0, 400),
    severity: params.severity || "high",
    targetRef: params.targetRef.trim().slice(0, 120),
    payload: params.payload || {},
    proposedBy: params.proposedBy.slice(0, 120),
    proposedAt: new Date().toISOString(),
    status: "pending_approval",
  };
  store.proposals.unshift(proposal);
  saveStore();

  addOrSyncAdminNotification({
    sourceKey: `proposal:${proposal.id}`,
    severity: proposal.severity === "critical" ? "critical" : "warning",
    category: "approval",
    title: `Approval Required: ${proposal.title}`,
    message: `${proposal.rationale} (Target: ${proposal.targetRef}). AI cannot execute sensitive actions without explicit Super Admin approval.`,
    orderRef: typeof proposal.payload.orderRef === "string" ? proposal.payload.orderRef : undefined,
    txRef: typeof proposal.payload.txRef === "string" ? proposal.payload.txRef : undefined,
  });

  return proposal;
}

export async function decideSensitiveActionProposal(params: {
  proposalId: string;
  decision: "approve" | "reject";
  explicitApprovalConfirmed: boolean;
  adminEmail: string;
  note?: string;
  executor: (proposal: AiActionProposal) => Promise<{ ok: boolean; detail: string }>;
}): Promise<{
  ok: boolean;
  statusCode: number;
  proposal?: AiActionProposal;
  error?: string;
}> {
  const proposal = store.proposals.find((p) => p.id === params.proposalId);
  if (!proposal) {
    return { ok: false, statusCode: 404, error: `Approval proposal ${params.proposalId} not found.` };
  }
  if (proposal.status !== "pending_approval") {
    return {
      ok: false,
      statusCode: 409,
      error: `Proposal ${proposal.id} was already decided (${proposal.status}).`,
      proposal,
    };
  }

  const now = new Date().toISOString();
  if (params.decision === "reject") {
    proposal.status = "rejected";
    proposal.decidedBy = params.adminEmail;
    proposal.decidedAt = now;
    proposal.decisionNote = params.note?.trim().slice(0, 240) || "Rejected by Super Administrator.";
    proposal.executionResult = "No action taken (explicitly rejected).";
    saveStore();
    return { ok: true, statusCode: 200, proposal };
  }

  // Strict explicit confirmation check
  if (params.explicitApprovalConfirmed !== true) {
    return {
      ok: false,
      statusCode: 400,
      error:
        "Explicit Super Administrator confirmation (explicitApprovalConfirmed: true) is required before executing any sensitive operation.",
    };
  }

  const execOutcome = await params.executor(proposal);
  proposal.decidedBy = params.adminEmail;
  proposal.decidedAt = now;
  proposal.decisionNote = params.note?.trim().slice(0, 240) || "Explicitly approved by Super Administrator.";
  proposal.status = execOutcome.ok ? "approved" : "failed";
  proposal.executionResult = execOutcome.detail;
  saveStore();

  addOrSyncAdminNotification({
    sourceKey: `proposal-decided:${proposal.id}`,
    severity: execOutcome.ok ? "info" : "high",
    category: "approval",
    title: execOutcome.ok
      ? `Approved & Executed: ${proposal.title}`
      : `Approved Action Failed: ${proposal.title}`,
    message: `${execOutcome.detail} (Approved by ${params.adminEmail})`,
    orderRef: typeof proposal.payload.orderRef === "string" ? proposal.payload.orderRef : undefined,
    txRef: typeof proposal.payload.txRef === "string" ? proposal.payload.txRef : undefined,
  });

  return {
    ok: execOutcome.ok,
    statusCode: execOutcome.ok ? 200 : 400,
    proposal,
    error: execOutcome.ok ? undefined : execOutcome.detail,
  };
}
