import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  isDurableFirestoreReady,
  loadDurableStoreSnapshot,
  loadEncryptedServerSecret,
  registerDurableHydrator,
  saveEncryptedServerSecret,
  scheduleDurableStoreSave,
} from "./firebaseDurable.ts";
import {
  atomicReleaseInventoryReservation,
  atomicReserveInventory,
  atomicSeedInventoryFloor,
  isEphemeralTmpAllowed,
} from "./durableCoordinator.ts";
import type { CurrencyCode } from "./payments.ts";
import {
  getTransactionForFulfilmentCheck,
  listVerifiedPaidTransactions,
  refundPaymentTransaction,
} from "./payments.ts";
import { sendPhysicalOrderLifecycleEmail } from "./email.ts";
import type { PhysicalOrderNotificationEvent } from "./email.ts";

export type SupplierAdapterType = "sandbox_mock" | "rest_json";
export type SupplierConnectionStatus = "untested" | "connected_sandbox" | "connected_live" | "error";
export type SandboxSimulationScenario =
  | "normal"
  | "low_stock"
  | "shipping_unavailable"
  | "order_reject"
  | "api_error_once"
  | "api_error_always";

export type TrackingStage =
  | "payment_confirmed"
  | "awaiting_supplier_submission"
  | "order_submitted"
  | "supplier_accepted"
  | "processing"
  | "processing_delayed"
  | "shipped"
  | "in_transit"
  | "customs_processing"
  | "out_for_delivery"
  | "delivered"
  | "delivery_failed"
  | "cancelled"
  | "return_requested"
  | "returned"
  | "refund_processing"
  | "refunded"
  | "failed_fulfilment"
  | "refund_or_return_processing";

export const VALID_TRACKING_STAGES: TrackingStage[] = [
  "payment_confirmed",
  "awaiting_supplier_submission",
  "order_submitted",
  "supplier_accepted",
  "processing",
  "processing_delayed",
  "shipped",
  "in_transit",
  "customs_processing",
  "out_for_delivery",
  "delivered",
  "delivery_failed",
  "cancelled",
  "return_requested",
  "returned",
  "refund_processing",
  "refunded",
  "failed_fulfilment",
  "refund_or_return_processing",
];

export const TRACKING_STAGE_LABELS: Record<TrackingStage, string> = {
  payment_confirmed: "Payment Confirmed",
  awaiting_supplier_submission: "Awaiting Supplier Submission",
  order_submitted: "Order Submitted",
  supplier_accepted: "Supplier Accepted",
  processing: "Supplier Processing",
  processing_delayed: "Processing Delayed",
  shipped: "Dispatched",
  in_transit: "In Transit",
  customs_processing: "Customs Processing",
  out_for_delivery: "Out for Delivery",
  delivered: "Delivered",
  delivery_failed: "Delivery Failed",
  cancelled: "Cancelled",
  return_requested: "Return Requested",
  returned: "Returned",
  refund_processing: "Refund Processing",
  refunded: "Refunded",
  failed_fulfilment: "Failed Fulfilment",
  refund_or_return_processing: "Refund / Return Processing",
};

const POST_DISPATCH_STAGES: TrackingStage[] = [
  "shipped",
  "in_transit",
  "customs_processing",
  "out_for_delivery",
  "delivered",
  "delivery_failed",
  "return_requested",
  "returned",
];

export type SupportedMarketCode = "NG" | "UK" | "US";

export const CURRENCY_TO_MARKET: Partial<Record<CurrencyCode, SupportedMarketCode>> = {
  NGN: "NG",
  GBP: "UK",
  USD: "US",
};

export const MARKET_LABELS: Record<SupportedMarketCode, string> = {
  NG: "Nigeria",
  UK: "United Kingdom",
  US: "United States",
};

export interface SupplierRecord {
  id: string;
  name: string;
  adapterType: SupplierAdapterType;
  isSandboxMock: boolean;
  sandboxScenario: SandboxSimulationScenario;
  apiBaseUrl: string;
  regionOrigin: string;
  active: boolean;
  connectionStatus: SupplierConnectionStatus;
  supportedMarkets: SupportedMarketCode[];
  quoteUnavailableMarkets: SupportedMarketCode[];
  notes: string;
  lastTestedAt?: string;
  lastLatencyMs?: number;
  lastSyncAt?: string;
  lastError?: string;
  stats: {
    importedCount: number;
    publishedCount: number;
    ordersSubmitted: number;
    ordersAccepted: number;
    ordersFailed: number;
    avgDispatchHours: number | null;
  };
  createdAt: string;
  updatedAt: string;
}

export interface SupplierPublicView extends SupplierRecord {
  hasApiKey: boolean;
  maskedApiKey: string;
  hasApiSecret: boolean;
  hasWebhookSecret: boolean;
  modeLabel: string;
}

interface StoredSupplierSecrets {
  apiKey?: string;
  apiSecret?: string;
  webhookSecret?: string;
  updatedAt: string;
}

export type MarkupType = "percent" | "fixed" | "override";

export interface PricingAuditEntry {
  id: string;
  timestamp: string;
  actor: string;
  markupType: MarkupType;
  markupValue: number;
  supplierCostUsd: number;
  supplierShippingUsd: number;
  applicableExpensesUsd: number;
  baseLandedCostUsd: number;
  estimatedSellingPriceUsd: number;
  estimatedProfitUsd: number;
  minProfitUsd: number;
  note: string;
}

export interface SupplierCatalogItem {
  importId: string;
  supplierId: string;
  supplierName: string;
  isSandboxMock: boolean;
  supplierProductId: string;
  catalogProductId: string;
  title: string;
  description: string;
  category: string;
  subcategory: string;
  brand: string;
  imageUrl: string;
  galleryUrls: string[];
  variations: { name: string; options: string[] }[];
  specs: { label: string; value: string }[];
  shippingInfo: string;
  unavailableMarkets: SupportedMarketCode[];
  availableStock: number;
  lowStockThreshold: number;
  availabilityStatus: "in_stock" | "low_stock" | "out_of_stock" | "unavailable";
  supplierCostUsd: number;
  supplierShippingUsd: number;
  applicableExpensesUsd: number;
  markupType: MarkupType;
  markupValue: number;
  priceOverrideUsd?: number;
  minProfitUsd: number;
  estimatedSellingPriceUsd: number;
  estimatedProfitUsd: number;
  estimatedMarginPct: number;
  reviewStatus: "pending_review" | "approved_published" | "rejected";
  pricingHistory: PricingAuditEntry[];
  lastImportedAt: string;
  lastStockSyncAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TrackingTimelineEvent {
  id: string;
  timestamp: string;
  stage: TrackingStage;
  actor: string;
  detail: string;
}

export interface PhysicalOrderFulfilmentRecord {
  orderRef: string;
  txRef: string;
  customerEmail: string;
  userId: string;
  countryCode: CurrencyCode;
  marketCode: SupportedMarketCode;
  shippingMethod: string;
  shippingCostUsd?: number;
  originHub?: string;
  totalWeightKg?: number;
  shippingAddressSummary: string;
  items: {
    productId: string;
    title: string;
    qty: number;
    supplierId?: string;
    supplierProductId?: string;
  }[];
  supplierId?: string;
  supplierName?: string;
  supplierOrderRef?: string;
  carrierCode?: string;
  carrierName?: string;
  trackingNumber?: string;
  trackingUrl?: string;
  estimatedDeliveryWindow?: string;
  trackingStage: TrackingStage;
  paymentVerified: boolean;
  autoSubmitted?: boolean;
  submissionAttempts: number;
  maxRetries: number;
  lastSubmissionError?: string;
  lastTrackingSyncAt?: string;
  deliveryConfirmedBy?: "carrier_webhook" | "carrier_api" | "supplier_webhook" | "admin_verified_override";
  deliveryConfirmedAt?: string;
  webhookEventIds?: string[];
  refundedAmountUsd?: number;
  submittedAt?: string;
  cancelledAt?: string;
  timeline: TrackingTimelineEvent[];
  createdAt: string;
  updatedAt: string;
}

export type OrderRequestType =
  | "cancellation"
  | "return"
  | "damaged_item"
  | "incorrect_item"
  | "missing_delivery"
  | "failed_delivery"
  | "supplier_dispute";

export type OrderRequestStatus = "pending_review" | "approved" | "rejected" | "refund_initiated" | "completed";

export interface ReturnCancellationRequestRecord {
  id: string;
  orderRef: string;
  txRef: string;
  userId: string;
  customerEmail: string;
  type: OrderRequestType;
  status: OrderRequestStatus;
  reason: string;
  supportingDetails: string;
  stageAtSubmission: TrackingStage;
  postDispatchNotice?: string;
  requestedRefundUsd?: number;
  approvedRefundUsd?: number;
  adminNote?: string;
  supplierDisputeRef?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  refundRef?: string;
  refundStatus?: "not_applicable" | "pending" | "refunded" | "partially_refunded" | "failed";
  createdAt: string;
  updatedAt: string;
}

export interface OrderNotificationLog {
  id: string;
  dedupeKey: string;
  timestamp: string;
  orderRef: string;
  recipientEmail: string;
  event: PhysicalOrderNotificationEvent;
  channel: "email" | "whatsapp" | "sms";
  status: "sent" | "queued_sandbox" | "awaiting_provider_config" | "failed";
  summary: string;
  emailLogId?: string;
}

export interface FailedFulfilmentJob {
  id: string;
  timestamp: string;
  jobType: "auto_submit" | "manual_submit" | "tracking_webhook" | "tracking_sync" | "refund_sync";
  orderRef?: string;
  supplierId?: string;
  error: string;
  retryable: boolean;
  attempts: number;
  resolved: boolean;
  resolvedAt?: string;
  resolvedBy?: string;
}

export interface SupplierErrorLog {
  id: string;
  timestamp: string;
  supplierId?: string;
  supplierName?: string;
  category: "connection" | "stock_sync" | "shipping_quote" | "order_submission" | "catalog_import" | "tracking_webhook" | "tracking_sync" | "refund_sync";
  severity: "warning" | "error";
  orderRef?: string;
  message: string;
  acknowledged: boolean;
}

export interface SupplierSyncLog {
  id: string;
  timestamp: string;
  supplierId: string;
  supplierName: string;
  action: "test_connection" | "catalog_import" | "stock_sync" | "order_submit" | "tracking_sync" | "tracking_webhook" | "pricing_update" | "return_request" | "refund_sync";
  outcome: "success" | "partial" | "failed";
  detail: string;
}

interface PersistedSupplierLedger {
  suppliers: SupplierRecord[];
  imports: SupplierCatalogItem[];
  fulfilmentOrders: PhysicalOrderFulfilmentRecord[];
  returnRequests: ReturnCancellationRequestRecord[];
  notificationLogs: OrderNotificationLog[];
  failedJobs: FailedFulfilmentJob[];
  errorLogs: SupplierErrorLog[];
  syncLogs: SupplierSyncLog[];
  transientFailureCounters: Record<string, number>;
}

const SUPPLIER_LEDGER_FILE = path.join(os.tmpdir(), "ogs-market-supplier-ledger-v1.json");

function isPrivateOrMetadataHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!h) return true;
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h === "metadata.google.internal" ||
    h === "metadata.goog" ||
    h.endsWith(".local") ||
    h.endsWith(".internal")
  ) {
    return true;
  }
  // IPv6 loopback, unspecified, unique local (fc00::/7), link-local (fe80::/10),
  // IPv4-mapped (::ffff:*), NAT64, 6to4, multicast, documentation
  if (h.includes(":")) {
    if (
      h === "::" ||
      h === "::1" ||
      /^0*:0*:0*:0*:0*:0*:0*:[01]$/.test(h) ||
      /^f[cd][0-9a-f]{0,2}:/.test(h) ||
      /^fe[89ab][0-9a-f]:/.test(h) ||
      /^::ffff:/.test(h) ||
      /^0*:0*:0*:0*:0*:ffff:/.test(h) ||
      /^64:ff9b:/.test(h) ||
      /^2002:/.test(h) ||
      /^2001:db8:/.test(h) ||
      /^ff[0-9a-f]{2}:/.test(h)
    ) {
      return true;
    }
    return false;
  }
  // Block single-integer, hex, octal, or shorthand numeric IPv4 notations (e.g. 2130706433, 0x7f000001, 127.1)
  if (/^(?:0x[0-9a-f]+|\d+)$/.test(h)) return true;
  const parts = h.split(".");
  if (parts.length >= 2 && parts.length <= 4 && parts.every((p) => /^(?:0x[0-9a-f]+|\d+)$/.test(p))) {
    if (parts.length !== 4) return true;
    const octets = parts.map((p) => (p.startsWith("0x") ? Number.parseInt(p, 16) : p.startsWith("0") && p.length > 1 ? Number.parseInt(p, 8) : Number.parseInt(p, 10)));
    if (octets.some((o) => !Number.isFinite(o) || o < 0 || o > 255)) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && (octets[2] === 0 || octets[2] === 2)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && octets[2] === 100) return true;
    if (a === 203 && b === 0 && octets[2] === 113) return true;
    if (a >= 224) return true; // Multicast & reserved
  }
  return false;
}

export function validateExternalSupplierUrl(rawUrl: string, allowSandboxScheme = false): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: "Supplier API base URL is required." };
  }
  if (allowSandboxScheme && trimmed.startsWith("sandbox://")) {
    return { ok: true, url: trimmed };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return { ok: false, error: "External supplier API URLs must use HTTPS." };
    }
    if (isPrivateOrMetadataHost(parsed.hostname)) {
      return { ok: false, error: "Private, loopback, or metadata network addresses are blocked." };
    }
    return { ok: true, url: parsed.toString().replace(/\/+$/, "") };
  } catch {
    return { ok: false, error: "Invalid supplier API URL format." };
  }
}

function buildDefaultSuppliers(): SupplierRecord[] {
  const now = new Date().toISOString();
  return [
    {
      id: "sup-sandbox-globaltech",
      name: "GlobalTech Dropship Sandbox Hub",
      adapterType: "sandbox_mock",
      isSandboxMock: true,
      sandboxScenario: "normal",
      apiBaseUrl: "sandbox://globaltech-warehouse-mock/v1",
      regionOrigin: "Shenzhen / Lagos Consolidation",
      active: true,
      connectionStatus: "connected_sandbox",
      supportedMarkets: ["NG", "UK", "US"],
      quoteUnavailableMarkets: [],
      notes: "Built-in TEST / SANDBOX MOCK adapter for deterministic Phase 6 verification. Not a live external supplier.",
      lastTestedAt: now,
      lastLatencyMs: 24,
      stats: {
        importedCount: 0,
        publishedCount: 0,
        ordersSubmitted: 0,
        ordersAccepted: 0,
        ordersFailed: 0,
        avgDispatchHours: null,
      },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "sup-sandbox-euronord",
      name: "EuroNord Regional Sandbox (Quote-Restricted)",
      adapterType: "sandbox_mock",
      isSandboxMock: true,
      sandboxScenario: "shipping_unavailable",
      apiBaseUrl: "sandbox://euronord-restricted-mock/v1",
      regionOrigin: "Rotterdam EU Hub",
      active: true,
      connectionStatus: "connected_sandbox",
      supportedMarkets: ["UK", "US"],
      quoteUnavailableMarkets: ["NG"],
      notes: "TEST / SANDBOX adapter simulating a regional supplier whose live shipping quotes are unavailable for Nigeria (NG) or quote failures.",
      lastTestedAt: now,
      lastLatencyMs: 31,
      stats: {
        importedCount: 0,
        publishedCount: 0,
        ordersSubmitted: 0,
        ordersAccepted: 0,
        ordersFailed: 0,
        avgDispatchHours: null,
      },
      createdAt: now,
      updatedAt: now,
    },
  ];
}

function loadSupplierLedger(): PersistedSupplierLedger {
  try {
    if (fs.existsSync(SUPPLIER_LEDGER_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SUPPLIER_LEDGER_FILE, "utf8")) as Partial<PersistedSupplierLedger>;
      if (Array.isArray(parsed.suppliers) && parsed.suppliers.length > 0) {
        return {
          suppliers: parsed.suppliers,
          imports: Array.isArray(parsed.imports) ? parsed.imports : [],
          fulfilmentOrders: Array.isArray(parsed.fulfilmentOrders) ? parsed.fulfilmentOrders : [],
          returnRequests: Array.isArray(parsed.returnRequests) ? parsed.returnRequests : [],
          notificationLogs: Array.isArray(parsed.notificationLogs) ? parsed.notificationLogs : [],
          failedJobs: Array.isArray(parsed.failedJobs) ? parsed.failedJobs : [],
          errorLogs: Array.isArray(parsed.errorLogs) ? parsed.errorLogs : [],
          syncLogs: Array.isArray(parsed.syncLogs) ? parsed.syncLogs : [],
          transientFailureCounters: parsed.transientFailureCounters || {},
        };
      }
    }
  } catch {
    // Initialize fresh store
  }
  return {
    suppliers: buildDefaultSuppliers(),
    imports: [],
    fulfilmentOrders: [],
    returnRequests: [],
    notificationLogs: [],
    failedJobs: [],
    errorLogs: [],
    syncLogs: [],
    transientFailureCounters: {},
  };
}

function loadSecretsMap(): Record<string, StoredSupplierSecrets> {
  const envSandboxKey = (process.env.SUPPLIER_SANDBOX_API_KEY || "").trim();
  const initial: Record<string, StoredSupplierSecrets> = {};
  if (envSandboxKey) {
    initial["sup-sandbox-globaltech"] = {
      apiKey: envSandboxKey,
      updatedAt: new Date().toISOString(),
    };
  }
  return initial;
}

const supplierLedger = loadSupplierLedger();
const supplierSecretsMap = loadSecretsMap();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Record<string, unknown>>("supplier_ledger");
  if (snap && typeof snap === "object") {
    Object.assign(supplierLedger, snap);
  }
  const secretSnap = await loadEncryptedServerSecret<Record<string, StoredSupplierSecrets>>("supplier_secrets");
  if (secretSnap && typeof secretSnap === "object") {
    Object.assign(supplierSecretsMap, secretSnap);
  }
});

function saveSupplierLedger() {
  try {
    if (supplierLedger.errorLogs.length > 200) supplierLedger.errorLogs.length = 200;
    if (supplierLedger.syncLogs.length > 250) supplierLedger.syncLogs.length = 250;
    if (supplierLedger.fulfilmentOrders.length > 400) supplierLedger.fulfilmentOrders.length = 400;
    if (supplierLedger.returnRequests.length > 300) supplierLedger.returnRequests.length = 300;
    if (supplierLedger.notificationLogs.length > 500) supplierLedger.notificationLogs.length = 500;
    if (supplierLedger.failedJobs.length > 250) supplierLedger.failedJobs.length = 250;
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("supplier_ledger", supplierLedger);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[suppliers] Refusing ephemeral /tmp write in production because durable Firestore is unavailable.");
      return;
    }
    fs.writeFileSync(SUPPLIER_LEDGER_FILE, JSON.stringify(supplierLedger, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
  } catch {
    // Best-effort tmp persistence only in local non-production sandbox
  }
}

function saveSecretsMap() {
  if (isDurableFirestoreReady()) {
    void saveEncryptedServerSecret("supplier_secrets", supplierSecretsMap);
    return;
  }
  // Never write plaintext supplier API keys to /tmp or public storage
  if (process.env.NODE_ENV === "production" || process.env.VERCEL) {
    console.error("[suppliers] Cannot persist supplier secrets without configured Firestore & ADMIN_SECURITY_SECRET.");
  }
}

function maskKey(val?: string): string {
  if (!val || !val.trim()) return "";
  const clean = val.trim();
  if (clean.length <= 6) return "••••••";
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

function getEffectiveSecret(supplierId: string): StoredSupplierSecrets {
  const stored = supplierSecretsMap[supplierId] || { updatedAt: "" };
  const envDefaultKey = (process.env.SUPPLIER_DEFAULT_API_KEY || "").trim();
  const envSandboxKey = (process.env.SUPPLIER_SANDBOX_API_KEY || "").trim();
  return {
    apiKey: stored.apiKey || (supplierId.includes("sandbox") ? envSandboxKey : envDefaultKey) || undefined,
    apiSecret: stored.apiSecret,
    webhookSecret: stored.webhookSecret,
    updatedAt: stored.updatedAt,
  };
}

function toPublicSupplier(sup: SupplierRecord): SupplierPublicView {
  const sec = getEffectiveSecret(sup.id);
  const importedForSup = supplierLedger.imports.filter((p) => p.supplierId === sup.id);
  const publishedForSup = importedForSup.filter((p) => p.reviewStatus === "approved_published");
  const ordersForSup = supplierLedger.fulfilmentOrders.filter((o) => o.supplierId === sup.id);
  const acceptedOrders = ordersForSup.filter(
    (o) =>
      o.trackingStage !== "payment_confirmed" &&
      o.trackingStage !== "awaiting_supplier_submission" &&
      o.trackingStage !== "failed_fulfilment" &&
      o.trackingStage !== "cancelled",
  );
  const failedOrders = ordersForSup.filter((o) => o.trackingStage === "failed_fulfilment");

  return {
    ...sup,
    stats: {
      ...sup.stats,
      importedCount: importedForSup.length,
      publishedCount: publishedForSup.length,
      ordersSubmitted: ordersForSup.length,
      ordersAccepted: acceptedOrders.length,
      ordersFailed: failedOrders.length,
    },
    hasApiKey: Boolean(sec.apiKey),
    maskedApiKey: sec.apiKey ? maskKey(sec.apiKey) : sup.isSandboxMock ? "SANDBOX-LOCAL" : "Not configured",
    hasApiSecret: Boolean(sec.apiSecret),
    hasWebhookSecret: Boolean(sec.webhookSecret),
    modeLabel: sup.isSandboxMock
      ? "TEST / SANDBOX MOCK ADAPTER"
      : sup.connectionStatus === "connected_live"
        ? "LIVE EXTERNAL API"
        : "EXTERNAL REST ADAPTER (UNTESTED / OFFLINE)",
  };
}

function recordErrorAlert(params: {
  supplierId?: string;
  supplierName?: string;
  category: SupplierErrorLog["category"];
  severity?: "warning" | "error";
  orderRef?: string;
  message: string;
}) {
  supplierLedger.errorLogs.unshift({
    id: `SUP-ERR-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
    timestamp: new Date().toISOString(),
    supplierId: params.supplierId,
    supplierName: params.supplierName,
    category: params.category,
    severity: params.severity || "error",
    orderRef: params.orderRef,
    message: params.message.slice(0, 320),
    acknowledged: false,
  });
  saveSupplierLedger();
}

function recordSyncLog(params: {
  supplierId: string;
  supplierName: string;
  action: SupplierSyncLog["action"];
  outcome: SupplierSyncLog["outcome"];
  detail: string;
}) {
  supplierLedger.syncLogs.unshift({
    id: `SYNC-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
    timestamp: new Date().toISOString(),
    supplierId: params.supplierId,
    supplierName: params.supplierName,
    action: params.action,
    outcome: params.outcome,
    detail: params.detail.slice(0, 320),
  });
  saveSupplierLedger();
}

// =====================================================================
// PRICING & ESTIMATED PROFIT CALCULATION ENGINE
// Formula: supplierCost + supplierShipping + applicableExpenses + markup
// =====================================================================
export function calculateSupplierPricing(input: {
  supplierCostUsd: number;
  supplierShippingUsd: number;
  applicableExpensesUsd: number;
  markupType: MarkupType;
  markupValue: number;
  priceOverrideUsd?: number;
  minProfitUsd: number;
}): {
  ok: true;
  baseLandedCostUsd: number;
  estimatedSellingPriceUsd: number;
  estimatedProfitUsd: number;
  estimatedMarginPct: number;
  markupLabel: string;
} | {
  ok: false;
  code: "MIN_PROFIT_VIOLATION" | "INVALID_PRICING";
  error: string;
  baseLandedCostUsd: number;
  estimatedSellingPriceUsd: number;
  estimatedProfitUsd: number;
} {
  const cost = Number(input.supplierCostUsd);
  const ship = Number(input.supplierShippingUsd);
  const expenses = Number(input.applicableExpensesUsd);
  const minProfit = Math.max(0, Number(input.minProfitUsd));
  const markupVal = Number(input.markupValue);

  if (
    !Number.isFinite(cost) ||
    !Number.isFinite(ship) ||
    !Number.isFinite(expenses) ||
    cost < 0 ||
    ship < 0 ||
    expenses < 0
  ) {
    return {
      ok: false,
      code: "INVALID_PRICING",
      error: "Supplier cost, shipping, and expenses must be non-negative numbers.",
      baseLandedCostUsd: 0,
      estimatedSellingPriceUsd: 0,
      estimatedProfitUsd: 0,
    };
  }

  const baseLandedCostUsd = Number((cost + ship + expenses).toFixed(2));
  let estimatedSellingPriceUsd = baseLandedCostUsd;
  let markupLabel = "+0%";

  if (input.markupType === "override") {
    const override = Number(input.priceOverrideUsd ?? markupVal);
    if (!Number.isFinite(override) || override <= 0) {
      return {
        ok: false,
        code: "INVALID_PRICING",
        error: "Product price override must be greater than $0.00.",
        baseLandedCostUsd,
        estimatedSellingPriceUsd: 0,
        estimatedProfitUsd: 0,
      };
    }
    estimatedSellingPriceUsd = Number(override.toFixed(2));
    const pct = baseLandedCostUsd > 0 ? Math.round(((estimatedSellingPriceUsd - baseLandedCostUsd) / baseLandedCostUsd) * 100) : 0;
    markupLabel = `Override (${pct >= 0 ? "+" : ""}${pct}%)`;
  } else if (input.markupType === "fixed") {
    if (!Number.isFinite(markupVal) || markupVal < 0) {
      return {
        ok: false,
        code: "INVALID_PRICING",
        error: "Fixed markup cannot be negative.",
        baseLandedCostUsd,
        estimatedSellingPriceUsd: 0,
        estimatedProfitUsd: 0,
      };
    }
    estimatedSellingPriceUsd = Number((baseLandedCostUsd + markupVal).toFixed(2));
    markupLabel = `+$${markupVal.toFixed(2)}`;
  } else {
    if (!Number.isFinite(markupVal) || markupVal < 0 || markupVal > 500) {
      return {
        ok: false,
        code: "INVALID_PRICING",
        error: "Percentage markup must be between 0% and 500%.",
        baseLandedCostUsd,
        estimatedSellingPriceUsd: 0,
        estimatedProfitUsd: 0,
      };
    }
    estimatedSellingPriceUsd = Number((baseLandedCostUsd * (1 + markupVal / 100)).toFixed(2));
    markupLabel = `+${Math.round(markupVal)}%`;
  }

  const estimatedProfitUsd = Number((estimatedSellingPriceUsd - baseLandedCostUsd).toFixed(2));
  const estimatedMarginPct =
    estimatedSellingPriceUsd > 0 ? Number(((estimatedProfitUsd / estimatedSellingPriceUsd) * 100).toFixed(1)) : 0;

  if (estimatedProfitUsd < minProfit) {
    return {
      ok: false,
      code: "MIN_PROFIT_VIOLATION",
      error: `Minimum profit protection blocked pricing: Estimated Profit ($${estimatedProfitUsd.toFixed(2)}) is below the required minimum floor ($${minProfit.toFixed(2)}). Landed cost is $${baseLandedCostUsd.toFixed(2)}.`,
      baseLandedCostUsd,
      estimatedSellingPriceUsd,
      estimatedProfitUsd,
    };
  }

  return {
    ok: true,
    baseLandedCostUsd,
    estimatedSellingPriceUsd,
    estimatedProfitUsd,
    estimatedMarginPct,
    markupLabel,
  };
}

// =====================================================================
// SUPPLIER ADAPTERS (SANDBOX MOCK + EXTERNAL REST/JSON ADAPTER)
// =====================================================================
interface AdapterRawProduct {
  supplierProductId: string;
  title: string;
  description: string;
  category: string;
  subcategory: string;
  brand: string;
  imageUrl: string;
  variations: { name: string; options: string[] }[];
  specs: { label: string; value: string }[];
  shippingInfo: string;
  unavailableMarkets: SupportedMarketCode[];
  availableStock: number;
  supplierCostUsd: number;
  supplierShippingUsd: number;
}

const SANDBOX_CATALOG_TEMPLATES: Record<string, AdapterRawProduct[]> = {
  "sup-sandbox-globaltech": [
    {
      supplierProductId: "GT-HUB-ANC-400",
      title: "[Test Import] SonicStream Studio Monitor Earbuds",
      description:
        "Sandbox-imported lossless ANC wireless earbuds with 36-hour battery case and multi-region USB-C fast charging.",
      category: "Electronics",
      subcategory: "Audio & Headphones",
      brand: "GlobalTech Audio (Sandbox)",
      imageUrl:
        "https://lh3.googleusercontent.com/aida/ALJJyrCkGRbvPS_k8psfaNUOOOp7MLPyxb_7Z3gkDs3xJ6ua7vL2r_CKE6v5DIWwspwBEmIRcq9H6eIgWYgriJv3Zh9t_1mQ3ieK1g65URdttNmbsK4NYWJerAAkM5MS0iF36nrQU9djg1lt2THWT-jLdnacn3XnW9znzWe67cl3bY4B1ZZjjQhlghmB3YJKRVMIo7dauOsTeFzJGXCi6xda_entM46lPyq_cjgzGPtV62cv6cvr08HdIDa5",
      variations: [{ name: "Finish", options: ["Arctic White", "Cobalt Blue"] }],
      specs: [
        { label: "Origin Hub", value: "GlobalTech Sandbox Consolidation" },
        { label: "Battery", value: "36 Hours Total" },
        { label: "Test Label", value: "Sandbox Supplier Import" },
      ],
      shippingInfo: "DHL / Skynet Express & Standard Tracked across NG, UK, US, CA, GH",
      unavailableMarkets: [],
      availableStock: 34,
      supplierCostUsd: 42.0,
      supplierShippingUsd: 11.5,
    },
    {
      supplierProductId: "GT-HUB-DOCK-12",
      title: "[Test Import] ProDock 11-in-1 Aluminum USB-C Workstation",
      description:
        "Sandbox-imported anodized 4K HDMI + 100W PD Thunderbolt/USB-C hub for creators and engineers.",
      category: "Computers",
      subcategory: "Accessories",
      brand: "GlobalTech Pro (Sandbox)",
      imageUrl:
        "https://lh3.googleusercontent.com/aida/ALJJyrCo4vstRd4sVeGEGBZID7Dd5peqdPQ33Zf2QPs185qGNlRSnoThBlob0R31AC_7-XaK6aymtXgAJwxulMIx8fLWJwj0LXGWNw259XW0BGC0Fb_HBvCHu8kGZhQPWyxEZAbPjKvn9ULQOqo71TdV-JmaEho2u0cH5I1n9Ari5LQkNeZP_1HP5u-lxYc6j76vVgxKL58vZi3ndC8u0nvOqEspP521Lhdnx15NuU7eDTqy69Ohnw",
      variations: [{ name: "Cable Length", options: ["0.3m Compact", "0.8m Desk"] }],
      specs: [
        { label: "Power Delivery", value: "100W Pass-Through" },
        { label: "Video Output", value: "Dual 4K 60Hz" },
      ],
      shippingInfo: "Tracked Air Parcel • All 3 target markets supported",
      unavailableMarkets: [],
      availableStock: 11,
      supplierCostUsd: 26.0,
      supplierShippingUsd: 8.5,
    },
    {
      supplierProductId: "GT-HUB-CAM-OOS",
      title: "[Test Import] GimbalPro 3-Axis Creator Stabilizer (Low/Zero Test SKU)",
      description:
        "Sandbox test item configured to verify low-stock / out-of-stock checkout prevention when supplier stock hits zero.",
      category: "Electronics",
      subcategory: "Cameras & Creator Gear",
      brand: "GlobalTech Creator (Sandbox)",
      imageUrl:
        "https://lh3.googleusercontent.com/aida/ALJJyrA-x7oKWxTBiAuGoRgE6VE3ce_HNa_OAJRCjCCMMv2XCyGYpWE-GdjNfAmL29VnCJL0rXIMnwIBb0Yu8Ifjno8xS0V53lwPxdZasFP1jQGo-IA50niKbd0lLIWE7ssoCAu6F-q0S5tu-Iu4mtKcRwAzGYlDrCppNIODpM8qI-kq1OsTfk5-8KMFU1tBLw6EOAGXnRiMVQW2L-W2iEemWhJGKFBFgFO1-0JyeTsO8XmTV2yVrYXD",
      variations: [{ name: "Edition", options: ["Standard Kit"] }],
      specs: [{ label: "Payload", value: "Up to 310g" }],
      shippingInfo: "Stock-sensitive test item",
      unavailableMarkets: [],
      availableStock: 0,
      supplierCostUsd: 54.0,
      supplierShippingUsd: 12.0,
    },
  ],
  "sup-sandbox-euronord": [
    {
      supplierProductId: "EN-DESK-LAMP-09",
      title: "[Test Import] Nordic Studio Dual-Bar LED Monitor Light",
      description:
        "Sandbox-imported EU warehouse desk lighting bar (Shipping quote restricted for NG/GH to test unavailable shipping quote handling).",
      category: "Home & Office",
      subcategory: "Workspace",
      brand: "EuroNord (Sandbox)",
      imageUrl:
        "https://lh3.googleusercontent.com/aida/ALJJyrA-x7oKWxTBiAuGoRgE6VE3ce_HNa_OAJRCjCCMMv2XCyGYpWE-GdjNfAmL29VnCJL0rXIMnwIBb0Yu8Ifjno8xS0V53lwPxdZasFP1jQGo-IA50niKbd0lLIWE7ssoCAu6F-q0S5tu-Iu4mtKcRwAzGYlDrCppNIODpM8qI-kq1OsTfk5-8KMFU1tBLw6EOAGXnRiMVQW2L-W2iEemWhJGKFBFgFO1-0JyeTsO8XmTV2yVrYXD",
      variations: [{ name: "Color Temp", options: ["2700K-6500K Stepless"] }],
      specs: [{ label: "CRI", value: "Ra 97+" }],
      shippingInfo: "EU/UK/US only — Shipping quotation unavailable for NG",
      unavailableMarkets: ["NG"],
      availableStock: 18,
      supplierCostUsd: 32.0,
      supplierShippingUsd: 14.0,
    },
  ],
};

async function adapterTestConnection(supplier: SupplierRecord): Promise<{
  ok: boolean;
  latencyMs: number;
  status: SupplierConnectionStatus;
  message: string;
}> {
  const started = Date.now();
  if (supplier.adapterType === "sandbox_mock") {
    if (supplier.sandboxScenario === "api_error_always") {
      return {
        ok: false,
        latencyMs: Date.now() - started + 19,
        status: "error",
        message: "Sandbox simulation configured to return HTTP 503 Supplier API Unavailable.",
      };
    }
    return {
      ok: true,
      latencyMs: Date.now() - started + 22,
      status: "connected_sandbox",
      message: `Connected cleanly to ${supplier.name} (TEST / SANDBOX MOCK ADAPTER — not a live warehouse).`,
    };
  }

  // Real external REST/JSON supplier adapter test
  const urlCheck = validateExternalSupplierUrl(supplier.apiBaseUrl, false);
  if (!urlCheck.ok) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      status: "error",
      message: urlCheck.error,
    };
  }
  const sec = getEffectiveSecret(supplier.id);
  if (!sec.apiKey) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      status: "error",
      message: "Missing server-side API key for external REST supplier. Add credentials in Supplier Console.",
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${urlCheck.url}/health`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${sec.apiKey}`,
        "X-API-Key": sec.apiKey,
      },
      redirect: "error",
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        status: "error",
        message: `External supplier API returned HTTP ${res.status}.`,
      };
    }
    return {
      ok: true,
      latencyMs: Date.now() - started,
      status: "connected_live",
      message: `Authenticated live health check passed (HTTP ${res.status}).`,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      status: "error",
      message: err instanceof Error ? err.message : "Network error connecting to supplier API.",
    };
  }
}

async function adapterFetchCatalog(supplier: SupplierRecord): Promise<{
  ok: true;
  products: AdapterRawProduct[];
} | {
  ok: false;
  error: string;
}> {
  if (supplier.adapterType === "sandbox_mock") {
    if (supplier.sandboxScenario === "api_error_always") {
      return { ok: false, error: "Sandbox supplier API unavailable during catalog import simulation." };
    }
    const items = SANDBOX_CATALOG_TEMPLATES[supplier.id] || SANDBOX_CATALOG_TEMPLATES["sup-sandbox-globaltech"];
    return {
      ok: true,
      products: items.map((item) => ({
        ...item,
        availableStock:
          supplier.sandboxScenario === "low_stock" && item.availableStock > 0
            ? Math.min(3, item.availableStock)
            : item.availableStock,
      })),
    };
  }

  const urlCheck = validateExternalSupplierUrl(supplier.apiBaseUrl, false);
  if (!urlCheck.ok) return { ok: false, error: urlCheck.error };
  const sec = getEffectiveSecret(supplier.id);
  if (!sec.apiKey) return { ok: false, error: "Missing server-side supplier API key." };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(`${urlCheck.url}/products`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${sec.apiKey}`,
        "X-API-Key": sec.apiKey,
      },
      redirect: "error",
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      return { ok: false, error: `Supplier catalog endpoint returned HTTP ${res.status}.` };
    }
    const json = (await res.json()) as { products?: AdapterRawProduct[] };
    if (!Array.isArray(json.products)) {
      return { ok: false, error: "Supplier catalog response did not include a products array." };
    }
    return { ok: true, products: json.products };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to fetch external supplier catalog." };
  }
}

async function adapterFetchStock(supplier: SupplierRecord, existingImports: SupplierCatalogItem[]): Promise<{
  ok: true;
  updates: { supplierProductId: string; availableStock: number }[];
} | {
  ok: false;
  error: string;
}> {
  if (supplier.adapterType === "sandbox_mock") {
    if (supplier.sandboxScenario === "api_error_always") {
      return { ok: false, error: `${supplier.name} simulated API failure during stock synchronization (real stock preserved; zero numbers invented).` };
    }
    const templates = SANDBOX_CATALOG_TEMPLATES[supplier.id] || [];
    const updates = existingImports.map((imp) => {
      const match = templates.find((t) => t.supplierProductId === imp.supplierProductId);
      let nextStock = match ? match.availableStock : imp.availableStock;
      if (supplier.sandboxScenario === "low_stock" && nextStock > 0) {
        nextStock = Math.min(4, nextStock);
      }
      return {
        supplierProductId: imp.supplierProductId,
        availableStock: nextStock,
      };
    });
    return { ok: true, updates };
  }

  const urlCheck = validateExternalSupplierUrl(supplier.apiBaseUrl, false);
  if (!urlCheck.ok) return { ok: false, error: urlCheck.error };
  const sec = getEffectiveSecret(supplier.id);
  if (!sec.apiKey) return { ok: false, error: "Missing server-side API credentials." };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(`${urlCheck.url}/inventory`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${sec.apiKey}`,
        "X-API-Key": sec.apiKey,
      },
      redirect: "error",
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, error: `Stock endpoint returned HTTP ${res.status}.` };
    const json = (await res.json()) as { stock?: { supplierProductId: string; availableStock: number }[] };
    if (!Array.isArray(json.stock)) {
      return { ok: false, error: "Supplier inventory payload invalid." };
    }
    return { ok: true, updates: json.stock };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to reach external stock API." };
  }
}

export interface ShippingQuoteMethod {
  id: string;
  label: string;
  carrier: string;
  feeUsd: number;
  estimatedDeliveryWindow: string;
  originHub?: string;
  serviceSpeed?: "instant" | "standard" | "express";
  estimatedWeightKg?: number;
  weightSurchargeUsd?: number;
  quoteSource?: "sandbox_configured_rate" | "live_supplier_api" | "digital_delivery";
  limitationNote?: string;
}

function buildSafeCarrierTrackingUrl(carrierName?: string, trackingNumber?: string, explicitUrl?: string): string | undefined {
  if (explicitUrl && /^https:\/\//i.test(explicitUrl.trim())) {
    return explicitUrl.trim().slice(0, 320);
  }
  const num = (trackingNumber || "").trim();
  if (!num) return undefined;
  const c = (carrierName || "").toLowerCase();
  // Only return real public carrier lookup pages using safe HTTPS encoding (never fake live tracking events)
  if (c.includes("sandbox")) return undefined;
  if (c.includes("dhl")) return `https://www.dhl.com/global-en/home/tracking/tracking-express.html?submit=1&tracking-id=${encodeURIComponent(num)}`;
  if (c.includes("fedex")) return `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(num)}`;
  if (c.includes("ups")) return `https://www.ups.com/track?tracknum=${encodeURIComponent(num)}`;
  if (c.includes("dpd")) return `https://www.dpd.co.uk/apps/tracking/?reference=${encodeURIComponent(num)}`;
  if (c.includes("royal mail")) return `https://www.royalmail.com/track-your-item#/tracking-results/${encodeURIComponent(num)}`;
  if (c.includes("canada post")) return `https://www.canadapost-postescanada.ca/track-reperage/en#/search?searchFor=${encodeURIComponent(num)}`;
  return undefined;
}

async function adapterQuoteShipping(
  supplier: SupplierRecord,
  marketCode: SupportedMarketCode,
  totalUnits: number,
  productIds: string[],
): Promise<{
  available: true;
  methods: ShippingQuoteMethod[];
  restrictions: string[];
} | {
  available: false;
  reason: string;
}> {
  if (!supplier.active) {
    return { available: false, reason: `Supplier "${supplier.name}" is inactive.` };
  }
  if (supplier.quoteUnavailableMarkets.includes(marketCode) || !supplier.supportedMarkets.includes(marketCode)) {
    return {
      available: false,
      reason: `Shipping quotation unavailable: ${supplier.name} does not quote physical delivery into ${MARKET_LABELS[marketCode]} (${marketCode}).`,
    };
  }

  for (const pid of productIds) {
    const imp = supplierLedger.imports.find((p) => p.catalogProductId === pid || p.supplierProductId === pid);
    if (imp && imp.unavailableMarkets.includes(marketCode)) {
      return {
        available: false,
        reason: `Shipping quotation unavailable: "${imp.title}" is restricted from shipping to ${MARKET_LABELS[marketCode]} (${marketCode}).`,
      };
    }
  }

  if (supplier.adapterType === "sandbox_mock") {
    if (supplier.sandboxScenario === "shipping_unavailable" || supplier.sandboxScenario === "api_error_always") {
      return {
        available: false,
        reason: `Shipping quotation unavailable from ${supplier.name} (simulated offline / unquoted carrier route for ${MARKET_LABELS[marketCode]}).`,
      };
    }
    const baseByMarket: Record<SupportedMarketCode, { std: number; exp: number; etaStd: string; etaExp: string; carrier: string }> = {
      NG: { std: 14, exp: 31, etaStd: "5–8 business days (Lagos/Abuja customs cleared)", etaExp: "2–4 business days (DHL Express NG)", carrier: "DHL / Skynet Nigeria" },
      UK: { std: 10, exp: 24, etaStd: "4–6 business days (Royal Mail / DPD Tracked)", etaExp: "2–3 business days (DHL Air UK)", carrier: "DPD / DHL UK" },
      US: { std: 9, exp: 22, etaStd: "4–6 business days (USPS / UPS Ground)", etaExp: "2–3 business days (FedEx Priority)", carrier: "FedEx / UPS" },
    };
    const cfg = baseByMarket[marketCode];
    const estimatedWeightKg = Number((totalUnits * 0.65).toFixed(2));
    const weightSurcharge = Number((Math.max(0, totalUnits - 1) * 3.5).toFixed(2));
    return {
      available: true,
      methods: [
        {
          id: "standard",
          label: "Standard Tracked International",
          carrier: cfg.carrier,
          feeUsd: Number((cfg.std + weightSurcharge).toFixed(2)),
          estimatedDeliveryWindow: cfg.etaStd,
          originHub: supplier.regionOrigin,
          serviceSpeed: "standard",
          estimatedWeightKg,
          weightSurchargeUsd: weightSurcharge,
          quoteSource: "sandbox_configured_rate",
          limitationNote: "Estimated from sandbox rate table (no live carrier API key connected).",
        },
        {
          id: "express",
          label: "Express Air Courier (Priority Customs)",
          carrier: "DHL Express / FedEx Priority",
          feeUsd: Number((cfg.exp + weightSurcharge).toFixed(2)),
          estimatedDeliveryWindow: cfg.etaExp,
          originHub: supplier.regionOrigin,
          serviceSpeed: "express",
          estimatedWeightKg,
          weightSurchargeUsd: weightSurcharge,
          quoteSource: "sandbox_configured_rate",
          limitationNote: "Estimated from sandbox rate table (no live carrier API key connected).",
        },
      ],
      restrictions: totalUnits > 10 ? ["Bulk parcel (>10 units) may split into multiple customs manifests."] : [],
    };
  }

  // Real external supplier shipping quote API
  const urlCheck = validateExternalSupplierUrl(supplier.apiBaseUrl, false);
  if (!urlCheck.ok) {
    return { available: false, reason: `Shipping quotation unavailable: ${urlCheck.error}` };
  }
  const sec = getEffectiveSecret(supplier.id);
  if (!sec.apiKey) {
    return { available: false, reason: "Shipping quotation unavailable: supplier API credentials missing." };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${urlCheck.url}/shipping/quote`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sec.apiKey}`,
        "X-API-Key": sec.apiKey,
      },
      body: JSON.stringify({ marketCode, totalUnits, productIds }),
      redirect: "error",
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      return { available: false, reason: `Shipping quotation unavailable (Supplier HTTP ${res.status}).` };
    }
    const json = (await res.json()) as { available?: boolean; methods?: ShippingQuoteMethod[]; reason?: string };
    if (!json.available || !Array.isArray(json.methods) || json.methods.length === 0) {
      return {
        available: false,
        reason: json.reason || "Shipping quotation unavailable from external supplier.",
      };
    }
    return {
      available: true,
      methods: json.methods.map((m) => ({
        ...m,
        originHub: m.originHub || supplier.regionOrigin,
        quoteSource: "live_supplier_api",
      })),
      restrictions: [],
    };
  } catch {
    return {
      available: false,
      reason: "Shipping quotation unavailable (failed to reach supplier shipping endpoint).",
    };
  }
}

async function adapterSubmitOrder(
  supplier: SupplierRecord,
  order: PhysicalOrderFulfilmentRecord,
): Promise<{
  ok: true;
  supplierOrderRef: string;
  carrierCode: string;
  carrierName: string;
  trackingNumber: string;
  trackingUrl?: string;
  estimatedDeliveryWindow: string;
} | {
  ok: false;
  error: string;
}> {
  if (supplier.adapterType === "sandbox_mock") {
    if (supplier.sandboxScenario === "order_reject") {
      return { ok: false, error: `${supplier.name} rejected fulfilment order (simulated out-of-region / SKU hold).` };
    }
    if (supplier.sandboxScenario === "api_error_always") {
      return { ok: false, error: `${supplier.name} simulated API 504 timeout during order submission.` };
    }
    if (supplier.sandboxScenario === "api_error_once") {
      const attemptCount = (supplierLedger.transientFailureCounters[order.orderRef] || 0) + 1;
      supplierLedger.transientFailureCounters[order.orderRef] = attemptCount;
      saveSupplierLedger();
      if (attemptCount === 1) {
        return {
          ok: false,
          error: `${supplier.name} simulated transient network failure on first submission attempt (safe to retry).`,
        };
      }
    }

    const shortHash = crypto.createHash("sha1").update(order.orderRef).digest("hex").slice(0, 6).toUpperCase();
    const isExpress = order.shippingMethod.toLowerCase().includes("express");
    const carrierCode = isExpress ? "dhl_express" : "skynet_local";
    const carrierName = isExpress ? "DHL Express (Sandbox)" : "Skynet / Local Post (Sandbox)";
    const trackingNumber = `${isExpress ? "DHL" : "SKY"}-${order.marketCode}-${shortHash}`;
    return {
      ok: true,
      supplierOrderRef: `SUP-SBX-${shortHash}`,
      carrierCode,
      carrierName,
      trackingNumber,
      trackingUrl: undefined, // Never fabricate live tracking links for sandbox shipments
      estimatedDeliveryWindow: isExpress ? "2–4 business days (Sandbox ETA)" : "5–8 business days (Sandbox ETA)",
    };
  }

  const urlCheck = validateExternalSupplierUrl(supplier.apiBaseUrl, false);
  if (!urlCheck.ok) return { ok: false, error: urlCheck.error };
  const sec = getEffectiveSecret(supplier.id);
  if (!sec.apiKey) return { ok: false, error: "Missing supplier API key." };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(`${urlCheck.url}/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sec.apiKey}`,
        "X-API-Key": sec.apiKey,
        "Idempotency-Key": order.orderRef,
      },
      body: JSON.stringify({
        orderRef: order.orderRef,
        marketCode: order.marketCode,
        shippingMethod: order.shippingMethod,
        shippingAddressSummary: order.shippingAddressSummary,
        items: order.items,
      }),
      redirect: "error",
      signal: controller.signal,
    });
    clearTimeout(timer);
    const json = (await res.json()) as {
      supplierOrderRef?: string;
      carrierCode?: string;
      carrierName?: string;
      trackingNumber?: string;
      trackingUrl?: string;
      estimatedDeliveryWindow?: string;
      error?: string;
    };
    if (!res.ok || !json.supplierOrderRef) {
      return { ok: false, error: json.error || `Supplier rejected order (HTTP ${res.status}).` };
    }
    const carrierName = json.carrierName || "International Courier";
    const trackingNumber = json.trackingNumber || json.supplierOrderRef;
    return {
      ok: true,
      supplierOrderRef: json.supplierOrderRef,
      carrierCode: json.carrierCode || "external_carrier",
      carrierName,
      trackingNumber,
      trackingUrl: buildSafeCarrierTrackingUrl(carrierName, trackingNumber, json.trackingUrl),
      estimatedDeliveryWindow: json.estimatedDeliveryWindow || "Carrier confirmation pending",
    };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error submitting order to supplier." };
  }
}

// =====================================================================
// PUBLIC / CUSTOMER HELPERS & ADMIN CONSOLE OPERATIONS
// =====================================================================

export function getSupplierHealthSummary() {
  const active = supplierLedger.suppliers.filter((s) => s.active);
  const liveConnected = active.filter((s) => s.connectionStatus === "connected_live");
  const sandboxConnected = active.filter((s) => s.connectionStatus === "connected_sandbox");
  const errorsUnacked = supplierLedger.errorLogs.filter((e) => !e.acknowledged);
  const publishedImports = supplierLedger.imports.filter((p) => p.reviewStatus === "approved_published");
  const pendingImports = supplierLedger.imports.filter((p) => p.reviewStatus === "pending_review");
  const lowOrOutOfStock = publishedImports.filter(
    (p) => p.availabilityStatus === "low_stock" || p.availabilityStatus === "out_of_stock" || p.availabilityStatus === "unavailable",
  );
  const failedOrders = supplierLedger.fulfilmentOrders.filter((o) => o.trackingStage === "failed_fulfilment");

  return {
    totalSuppliers: supplierLedger.suppliers.length,
    activeSuppliers: active.length,
    liveConnectedCount: liveConnected.length,
    sandboxConnectedCount: sandboxConnected.length,
    publishedProductCount: publishedImports.length,
    pendingReviewCount: pendingImports.length,
    lowOrOutOfStockCount: lowOrOutOfStock.length,
    failedOrderCount: failedOrders.length,
    unacknowledgedAlertCount: errorsUnacked.length,
    summaryLine:
      liveConnected.length > 0
        ? `Connected Live Suppliers: ${liveConnected.length} (+ ${sandboxConnected.length} Test/Sandbox adapters); ${publishedImports.length} published supplier SKUs; ${pendingImports.length} pending review; ${failedOrders.length} failed fulfilment orders; ${errorsUnacked.length} unacknowledged alerts.`
        : `Test/Sandbox Supplier Adapters Active: ${sandboxConnected.length} sandbox hub(s) (0 external live warehouses connected); ${publishedImports.length} published supplier SKUs; ${pendingImports.length} pending review; ${failedOrders.length} failed fulfilment orders; ${errorsUnacked.length} unacknowledged alerts.`,
  };
}

export function getAdminSuppliersOverview() {
  const suppliers = supplierLedger.suppliers.map(toPublicSupplier);
  return {
    health: getSupplierHealthSummary(),
    suppliers,
    imports: supplierLedger.imports,
    fulfilmentOrders: supplierLedger.fulfilmentOrders,
    errorLogs: supplierLedger.errorLogs.slice(0, 80),
    syncLogs: supplierLedger.syncLogs.slice(0, 80),
  };
}

export function registerOrUpdateSupplier(input: {
  id?: string;
  name: string;
  adapterType: SupplierAdapterType;
  apiBaseUrl: string;
  regionOrigin?: string;
  supportedMarkets?: SupportedMarketCode[];
  quoteUnavailableMarkets?: SupportedMarketCode[];
  sandboxScenario?: SandboxSimulationScenario;
  notes?: string;
  adminEmail: string;
}): { ok: true; supplier: SupplierPublicView } | { ok: false; error: string } {
  const name = String(input.name || "").trim().slice(0, 120);
  if (name.length < 2) return { ok: false, error: "Supplier name must be at least 2 characters." };

  const adapterType: SupplierAdapterType = input.adapterType === "rest_json" ? "rest_json" : "sandbox_mock";
  const isSandboxMock = adapterType === "sandbox_mock";
  const urlCheck = validateExternalSupplierUrl(
    input.apiBaseUrl || (isSandboxMock ? `sandbox://${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}/v1` : ""),
    isSandboxMock,
  );
  if (!urlCheck.ok) return { ok: false, error: urlCheck.error };

  const supportedMarkets: SupportedMarketCode[] =
    Array.isArray(input.supportedMarkets) && input.supportedMarkets.length > 0
      ? input.supportedMarkets.filter((m): m is SupportedMarketCode => ["NG", "UK", "US"].includes(m))
      : ["NG", "UK", "US"];
  const quoteUnavailableMarkets: SupportedMarketCode[] = Array.isArray(input.quoteUnavailableMarkets)
    ? input.quoteUnavailableMarkets.filter((m): m is SupportedMarketCode => ["NG", "UK", "US"].includes(m))
    : [];

  const now = new Date().toISOString();
  const existing = input.id ? supplierLedger.suppliers.find((s) => s.id === input.id) : undefined;
  if (existing) {
    existing.name = name;
    existing.adapterType = adapterType;
    existing.isSandboxMock = isSandboxMock;
    existing.apiBaseUrl = urlCheck.url;
    existing.regionOrigin = String(input.regionOrigin || existing.regionOrigin || "International Hub").slice(0, 80);
    existing.supportedMarkets = supportedMarkets;
    existing.quoteUnavailableMarkets = quoteUnavailableMarkets;
    if (input.sandboxScenario) existing.sandboxScenario = input.sandboxScenario;
    if (typeof input.notes === "string") existing.notes = input.notes.slice(0, 320);
    existing.updatedAt = now;
    saveSupplierLedger();
    recordSyncLog({
      supplierId: existing.id,
      supplierName: existing.name,
      action: "test_connection",
      outcome: "success",
      detail: `Supplier settings updated by ${input.adminEmail}.`,
    });
    return { ok: true, supplier: toPublicSupplier(existing) };
  }

  const newId = `sup-${Date.now().toString(36)}-${Math.floor(Math.random() * 999)}`;
  const created: SupplierRecord = {
    id: newId,
    name,
    adapterType,
    isSandboxMock,
    sandboxScenario: input.sandboxScenario || "normal",
    apiBaseUrl: urlCheck.url,
    regionOrigin: String(input.regionOrigin || "International Hub").slice(0, 80),
    active: true,
    connectionStatus: isSandboxMock ? "connected_sandbox" : "untested",
    supportedMarkets,
    quoteUnavailableMarkets,
    notes: String(input.notes || (isSandboxMock ? "Test / Sandbox Mock Adapter" : "External REST API Supplier")).slice(0, 320),
    stats: {
      importedCount: 0,
      publishedCount: 0,
      ordersSubmitted: 0,
      ordersAccepted: 0,
      ordersFailed: 0,
      avgDispatchHours: null,
    },
    createdAt: now,
    updatedAt: now,
  };
  supplierLedger.suppliers.unshift(created);
  saveSupplierLedger();
  return { ok: true, supplier: toPublicSupplier(created) };
}

export function setSupplierCredentials(params: {
  supplierId: string;
  apiKey?: string;
  apiSecret?: string;
  webhookSecret?: string;
  adminEmail: string;
}): { ok: true; supplier: SupplierPublicView } | { ok: false; error: string } {
  const sup = supplierLedger.suppliers.find((s) => s.id === params.supplierId);
  if (!sup) return { ok: false, error: `Supplier ${params.supplierId} not found.` };

  const cur = supplierSecretsMap[sup.id] || { updatedAt: new Date().toISOString() };
  if (typeof params.apiKey === "string" && params.apiKey.trim()) {
    cur.apiKey = params.apiKey.trim();
  }
  if (typeof params.apiSecret === "string" && params.apiSecret.trim()) {
    cur.apiSecret = params.apiSecret.trim();
  }
  if (typeof params.webhookSecret === "string" && params.webhookSecret.trim()) {
    cur.webhookSecret = params.webhookSecret.trim();
  }
  cur.updatedAt = new Date().toISOString();
  supplierSecretsMap[sup.id] = cur;
  saveSecretsMap();

  recordSyncLog({
    supplierId: sup.id,
    supplierName: sup.name,
    action: "test_connection",
    outcome: "success",
    detail: `Server-only API credentials updated by ${params.adminEmail} (masked key: ${maskKey(cur.apiKey)}).`,
  });
  return { ok: true, supplier: toPublicSupplier(sup) };
}

export function toggleSupplierActive(supplierId: string, active: boolean, adminEmail: string) {
  const sup = supplierLedger.suppliers.find((s) => s.id === supplierId);
  if (!sup) return { ok: false as const, error: `Supplier ${supplierId} not found.` };
  sup.active = active;
  sup.updatedAt = new Date().toISOString();
  saveSupplierLedger();
  recordSyncLog({
    supplierId: sup.id,
    supplierName: sup.name,
    action: "test_connection",
    outcome: "success",
    detail: `Supplier ${active ? "activated" : "deactivated"} by ${adminEmail}.`,
  });
  return { ok: true as const, supplier: toPublicSupplier(sup) };
}

export async function testSupplierConnection(
  supplierId: string,
  adminEmail: string,
  sandboxScenarioOverride?: SandboxSimulationScenario,
) {
  const sup = supplierLedger.suppliers.find((s) => s.id === supplierId);
  if (!sup) return { ok: false as const, error: `Supplier ${supplierId} not found.` };

  if (sup.isSandboxMock && sandboxScenarioOverride) {
    sup.sandboxScenario = sandboxScenarioOverride;
  }

  const outcome = await adapterTestConnection(sup);
  sup.connectionStatus = outcome.status;
  sup.lastTestedAt = new Date().toISOString();
  sup.lastLatencyMs = outcome.latencyMs;
  sup.lastError = outcome.ok ? undefined : outcome.message;
  sup.updatedAt = sup.lastTestedAt;
  saveSupplierLedger();

  recordSyncLog({
    supplierId: sup.id,
    supplierName: sup.name,
    action: "test_connection",
    outcome: outcome.ok ? "success" : "failed",
    detail: `${outcome.message} (${outcome.latencyMs}ms, by ${adminEmail})`,
  });
  if (!outcome.ok) {
    recordErrorAlert({
      supplierId: sup.id,
      supplierName: sup.name,
      category: "connection",
      message: outcome.message,
    });
  }

  return {
    ok: outcome.ok,
    status: outcome.status,
    latencyMs: outcome.latencyMs,
    message: outcome.message,
    supplier: toPublicSupplier(sup),
  };
}

export async function importProductsFromSupplier(params: {
  supplierId: string;
  defaultMarkupType?: MarkupType;
  defaultMarkupValue?: number;
  defaultExpensesUsd?: number;
  defaultMinProfitUsd?: number;
  adminEmail: string;
}): Promise<{
  ok: boolean;
  newlyStagedCount: number;
  dedupedUpdatedCount: number;
  importedItems: SupplierCatalogItem[];
  error?: string;
}> {
  const sup = supplierLedger.suppliers.find((s) => s.id === params.supplierId);
  if (!sup) {
    return { ok: false, newlyStagedCount: 0, dedupedUpdatedCount: 0, importedItems: [], error: `Supplier ${params.supplierId} not found.` };
  }
  if (!sup.active) {
    return { ok: false, newlyStagedCount: 0, dedupedUpdatedCount: 0, importedItems: [], error: `Activate ${sup.name} before importing products.` };
  }

  const fetched = await adapterFetchCatalog(sup);
  if (!fetched.ok) {
    recordErrorAlert({
      supplierId: sup.id,
      supplierName: sup.name,
      category: "catalog_import",
      message: fetched.error,
    });
    recordSyncLog({
      supplierId: sup.id,
      supplierName: sup.name,
      action: "catalog_import",
      outcome: "failed",
      detail: fetched.error,
    });
    return { ok: false, newlyStagedCount: 0, dedupedUpdatedCount: 0, importedItems: [], error: fetched.error };
  }

  const now = new Date().toISOString();
  let newlyStagedCount = 0;
  let dedupedUpdatedCount = 0;
  const touched: SupplierCatalogItem[] = [];

  for (const raw of fetched.products) {
    const cleanSku = String(raw.supplierProductId).trim();
    // STRICT DUPLICATE PREVENTION: (supplierId, supplierProductId) uniqueness check
    const existing = supplierLedger.imports.find(
      (item) => item.supplierId === sup.id && item.supplierProductId === cleanSku,
    );

    const stockNum = Math.max(0, Math.round(Number(raw.availableStock || 0)));
    const availStatus: SupplierCatalogItem["availabilityStatus"] =
      stockNum <= 0 ? "out_of_stock" : stockNum <= 10 ? "low_stock" : "in_stock";

    if (existing) {
      // Update supplier feed cost & stock cleanly without duplicating product record
      existing.availableStock = stockNum;
      existing.availabilityStatus = availStatus;
      existing.supplierCostUsd = Number(raw.supplierCostUsd);
      existing.supplierShippingUsd = Number(raw.supplierShippingUsd);
      existing.unavailableMarkets = raw.unavailableMarkets || [];
      existing.lastImportedAt = now;
      existing.lastStockSyncAt = now;
      existing.updatedAt = now;
      const recalc = calculateSupplierPricing({
        supplierCostUsd: existing.supplierCostUsd,
        supplierShippingUsd: existing.supplierShippingUsd,
        applicableExpensesUsd: existing.applicableExpensesUsd,
        markupType: existing.markupType,
        markupValue: existing.markupValue,
        priceOverrideUsd: existing.priceOverrideUsd,
        minProfitUsd: existing.minProfitUsd,
      });
      if (recalc.ok) {
        existing.estimatedSellingPriceUsd = recalc.estimatedSellingPriceUsd;
        existing.estimatedProfitUsd = recalc.estimatedProfitUsd;
        existing.estimatedMarginPct = recalc.estimatedMarginPct;
      }
      dedupedUpdatedCount++;
      touched.push(existing);
      continue;
    }

    const markupType: MarkupType = params.defaultMarkupType || "percent";
    const markupValue = typeof params.defaultMarkupValue === "number" ? params.defaultMarkupValue : 35;
    const applicableExpensesUsd = typeof params.defaultExpensesUsd === "number" ? params.defaultExpensesUsd : 3.0;
    const minProfitUsd = typeof params.defaultMinProfitUsd === "number" ? params.defaultMinProfitUsd : 8.0;

    const pricing = calculateSupplierPricing({
      supplierCostUsd: raw.supplierCostUsd,
      supplierShippingUsd: raw.supplierShippingUsd,
      applicableExpensesUsd,
      markupType,
      markupValue,
      minProfitUsd,
    });

    const baseLanded = Number((raw.supplierCostUsd + raw.supplierShippingUsd + applicableExpensesUsd).toFixed(2));
    const sellingPrice = pricing.ok ? pricing.estimatedSellingPriceUsd : Number((baseLanded + minProfitUsd).toFixed(2));
    const estProfit = Number((sellingPrice - baseLanded).toFixed(2));
    const estMargin = sellingPrice > 0 ? Number(((estProfit / sellingPrice) * 100).toFixed(1)) : 0;

    const slugId = `sup_${sup.id.replace(/[^a-z0-9]/gi, "").slice(-6)}_${cleanSku.replace(/[^a-zA-Z0-9_-]/g, "-")}`.toLowerCase();

    const newItem: SupplierCatalogItem = {
      importId: `IMP-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 999)}`,
      supplierId: sup.id,
      supplierName: sup.name,
      isSandboxMock: sup.isSandboxMock,
      supplierProductId: cleanSku,
      catalogProductId: slugId,
      title: raw.title.slice(0, 140),
      description: raw.description.slice(0, 500),
      category: raw.category || "Electronics",
      subcategory: raw.subcategory || "Imported",
      brand: raw.brand || sup.name,
      imageUrl: raw.imageUrl,
      galleryUrls: [raw.imageUrl],
      variations: raw.variations || [],
      specs: raw.specs || [],
      shippingInfo: raw.shippingInfo || "International Tracked Delivery",
      unavailableMarkets: raw.unavailableMarkets || [],
      availableStock: stockNum,
      lowStockThreshold: 10,
      availabilityStatus: availStatus,
      supplierCostUsd: Number(raw.supplierCostUsd),
      supplierShippingUsd: Number(raw.supplierShippingUsd),
      applicableExpensesUsd,
      markupType,
      markupValue,
      minProfitUsd,
      estimatedSellingPriceUsd: sellingPrice,
      estimatedProfitUsd: estProfit,
      estimatedMarginPct: estMargin,
      reviewStatus: "pending_review",
      pricingHistory: [
        {
          id: `PRC-${Date.now()}-${Math.floor(Math.random() * 999)}`,
          timestamp: now,
          actor: params.adminEmail,
          markupType,
          markupValue,
          supplierCostUsd: Number(raw.supplierCostUsd),
          supplierShippingUsd: Number(raw.supplierShippingUsd),
          applicableExpensesUsd,
          baseLandedCostUsd: baseLanded,
          estimatedSellingPriceUsd: sellingPrice,
          estimatedProfitUsd: estProfit,
          minProfitUsd,
          note: pricing.ok
            ? "Initial pricing calculated upon supplier import into Pending Review."
            : "Initial markup adjusted to minimum profit floor upon import.",
        },
      ],
      lastImportedAt: now,
      lastStockSyncAt: now,
      createdAt: now,
      updatedAt: now,
    };

    supplierLedger.imports.unshift(newItem);
    newlyStagedCount++;
    touched.push(newItem);
  }

  sup.lastSyncAt = now;
  sup.updatedAt = now;
  saveSupplierLedger();

  recordSyncLog({
    supplierId: sup.id,
    supplierName: sup.name,
    action: "catalog_import",
    outcome: "success",
    detail: `Imported ${newlyStagedCount} new pending-review SKU(s); updated ${dedupedUpdatedCount} existing deduplicated SKU(s).`,
  });

  return {
    ok: true,
    newlyStagedCount,
    dedupedUpdatedCount,
    importedItems: touched,
  };
}

export function decideImportedProduct(params: {
  importId: string;
  decision: "approve_publish" | "reject";
  adminEmail: string;
}): { ok: true; item: SupplierCatalogItem } | { ok: false; error: string } {
  const item = supplierLedger.imports.find((i) => i.importId === params.importId);
  if (!item) return { ok: false, error: `Import item ${params.importId} not found.` };

  if (params.decision === "reject") {
    item.reviewStatus = "rejected";
    item.updatedAt = new Date().toISOString();
    saveSupplierLedger();
    recordSyncLog({
      supplierId: item.supplierId,
      supplierName: item.supplierName,
      action: "catalog_import",
      outcome: "success",
      detail: `Rejected pending import "${item.title}" (${item.supplierProductId}) by ${params.adminEmail}.`,
    });
    return { ok: true, item };
  }

  const pricing = calculateSupplierPricing({
    supplierCostUsd: item.supplierCostUsd,
    supplierShippingUsd: item.supplierShippingUsd,
    applicableExpensesUsd: item.applicableExpensesUsd,
    markupType: item.markupType,
    markupValue: item.markupValue,
    priceOverrideUsd: item.priceOverrideUsd,
    minProfitUsd: item.minProfitUsd,
  });
  if (!pricing.ok) {
    return { ok: false, error: pricing.error };
  }

  item.reviewStatus = "approved_published";
  item.estimatedSellingPriceUsd = pricing.estimatedSellingPriceUsd;
  item.estimatedProfitUsd = pricing.estimatedProfitUsd;
  item.estimatedMarginPct = pricing.estimatedMarginPct;
  item.updatedAt = new Date().toISOString();
  saveSupplierLedger();

  recordSyncLog({
    supplierId: item.supplierId,
    supplierName: item.supplierName,
    action: "catalog_import",
    outcome: "success",
    detail: `Published "${item.title}" to storefront ($${item.estimatedSellingPriceUsd.toFixed(2)}, Estimated Profit: $${item.estimatedProfitUsd.toFixed(2)}).`,
  });

  return { ok: true, item };
}

export function recalculateProductPricing(params: {
  importId: string;
  markupType: MarkupType;
  markupValue: number;
  priceOverrideUsd?: number;
  supplierShippingUsd?: number;
  applicableExpensesUsd?: number;
  minProfitUsd?: number;
  note?: string;
  adminEmail: string;
}): { ok: true; item: SupplierCatalogItem } | { ok: false; statusCode: number; code: string; error: string } {
  const item = supplierLedger.imports.find((i) => i.importId === params.importId);
  if (!item) {
    return { ok: false, statusCode: 404, code: "NOT_FOUND", error: `Imported SKU ${params.importId} not found.` };
  }

  const nextShip = typeof params.supplierShippingUsd === "number" ? params.supplierShippingUsd : item.supplierShippingUsd;
  const nextExpenses = typeof params.applicableExpensesUsd === "number" ? params.applicableExpensesUsd : item.applicableExpensesUsd;
  const nextMinProfit = typeof params.minProfitUsd === "number" ? params.minProfitUsd : item.minProfitUsd;

  const check = calculateSupplierPricing({
    supplierCostUsd: item.supplierCostUsd,
    supplierShippingUsd: nextShip,
    applicableExpensesUsd: nextExpenses,
    markupType: params.markupType,
    markupValue: params.markupValue,
    priceOverrideUsd: params.priceOverrideUsd,
    minProfitUsd: nextMinProfit,
  });

  if (!check.ok) {
    recordErrorAlert({
      supplierId: item.supplierId,
      supplierName: item.supplierName,
      category: "catalog_import",
      severity: "warning",
      message: `${item.title}: ${check.error}`,
    });
    return { ok: false, statusCode: 400, code: check.code, error: check.error };
  }

  const now = new Date().toISOString();
  item.supplierShippingUsd = Number(nextShip);
  item.applicableExpensesUsd = Number(nextExpenses);
  item.minProfitUsd = Number(nextMinProfit);
  item.markupType = params.markupType;
  item.markupValue = Number(params.markupValue);
  item.priceOverrideUsd = params.markupType === "override" ? Number(params.priceOverrideUsd ?? params.markupValue) : undefined;
  item.estimatedSellingPriceUsd = check.estimatedSellingPriceUsd;
  item.estimatedProfitUsd = check.estimatedProfitUsd;
  item.estimatedMarginPct = check.estimatedMarginPct;
  item.updatedAt = now;

  item.pricingHistory.unshift({
    id: `PRC-${Date.now()}-${Math.floor(Math.random() * 999)}`,
    timestamp: now,
    actor: params.adminEmail,
    markupType: item.markupType,
    markupValue: item.markupValue,
    supplierCostUsd: item.supplierCostUsd,
    supplierShippingUsd: item.supplierShippingUsd,
    applicableExpensesUsd: item.applicableExpensesUsd,
    baseLandedCostUsd: check.baseLandedCostUsd,
    estimatedSellingPriceUsd: check.estimatedSellingPriceUsd,
    estimatedProfitUsd: check.estimatedProfitUsd,
    minProfitUsd: item.minProfitUsd,
    note: String(params.note || `Recalculated via ${item.markupType} (${check.markupLabel}).`).slice(0, 180),
  });
  if (item.pricingHistory.length > 30) item.pricingHistory.length = 30;

  saveSupplierLedger();
  recordSyncLog({
    supplierId: item.supplierId,
    supplierName: item.supplierName,
    action: "pricing_update",
    outcome: "success",
    detail: `Updated pricing for "${item.title}" -> Selling $${item.estimatedSellingPriceUsd.toFixed(2)} | Estimated Profit $${item.estimatedProfitUsd.toFixed(2)}.`,
  });

  return { ok: true, item };
}

export async function syncSupplierStock(params: {
  supplierId?: string;
  adminEmail: string;
}): Promise<{
  ok: boolean;
  syncedSuppliers: number;
  updatedItemsCount: number;
  lowStockAlerts: string[];
  unavailableAlerts: string[];
  failures: { supplierId: string; supplierName: string; error: string }[];
}> {
  const targets = params.supplierId
    ? supplierLedger.suppliers.filter((s) => s.id === params.supplierId)
    : supplierLedger.suppliers.filter((s) => s.active);

  const now = new Date().toISOString();
  let syncedSuppliers = 0;
  let updatedItemsCount = 0;
  const lowStockAlerts: string[] = [];
  const unavailableAlerts: string[] = [];
  const failures: { supplierId: string; supplierName: string; error: string }[] = [];

  for (const sup of targets) {
    const supItems = supplierLedger.imports.filter((p) => p.supplierId === sup.id);
    const res = await adapterFetchStock(sup, supItems);
    if (!res.ok) {
      sup.lastError = res.error;
      sup.updatedAt = now;
      failures.push({ supplierId: sup.id, supplierName: sup.name, error: res.error });
      recordErrorAlert({
        supplierId: sup.id,
        supplierName: sup.name,
        category: "stock_sync",
        message: res.error,
      });
      recordSyncLog({
        supplierId: sup.id,
        supplierName: sup.name,
        action: "stock_sync",
        outcome: "failed",
        detail: res.error,
      });
      continue;
    }

    syncedSuppliers++;
    sup.lastSyncAt = now;
    sup.lastError = undefined;
    sup.updatedAt = now;

    for (const u of res.updates) {
      const imp = supItems.find((p) => p.supplierProductId === u.supplierProductId);
      if (!imp) continue;
      const qty = Math.max(0, Math.round(Number(u.availableStock || 0)));
      imp.availableStock = qty;
      imp.lastStockSyncAt = now;
      imp.updatedAt = now;
      if (qty <= 0) {
        imp.availabilityStatus = "out_of_stock";
        unavailableAlerts.push(`${imp.title} (0 units — Checkout blocked)`);
      } else if (qty <= imp.lowStockThreshold) {
        imp.availabilityStatus = "low_stock";
        lowStockAlerts.push(`${imp.title} (${qty} units left)`);
      } else {
        imp.availabilityStatus = "in_stock";
      }
      updatedItemsCount++;
    }

    recordSyncLog({
      supplierId: sup.id,
      supplierName: sup.name,
      action: "stock_sync",
      outcome: "success",
      detail: `Synchronized ${res.updates.length} SKU(s) (${lowStockAlerts.length} low-stock, ${unavailableAlerts.length} out-of-stock). Sync by ${params.adminEmail}.`,
    });
  }

  saveSupplierLedger();
  return {
    ok: failures.length === 0,
    syncedSuppliers,
    updatedItemsCount,
    lowStockAlerts,
    unavailableAlerts,
    failures,
  };
}

export function getPublicSyncedCatalog() {
  // Public-safe view: NO supplier costs, NO wholesale margins, NO API credentials
  const published = supplierLedger.imports.filter((p) => p.reviewStatus === "approved_published");
  const stockOverrides = supplierLedger.imports
    .filter((p) => p.reviewStatus === "approved_published")
    .map((p) => ({
      productId: p.catalogProductId,
      title: p.title,
      division: "physical" as const,
      category: p.category,
      subcategory: p.subcategory,
      brand: p.brand,
      inventorySource: "supplier" as const,
      priceUsd: p.estimatedSellingPriceUsd,
      markupLabel: p.isSandboxMock ? "Sandbox Test Item" : "Supplier Direct",
      rating: 4.8,
      reviewsCount: 0,
      badge: p.isSandboxMock ? "Test Import" : "Supplier Direct",
      badgeTone: p.isSandboxMock ? ("warning" as const) : ("primary" as const),
      availabilityLabel:
        p.availableStock <= 0
          ? "Out of Stock / Unavailable"
          : p.availableStock <= p.lowStockThreshold
            ? `Low Stock (${p.availableStock} left)`
            : "In Stock",
      availabilityTone: p.availableStock <= 0 ? ("primary" as const) : ("success" as const),
      imageUrl: p.imageUrl,
      galleryUrls: p.galleryUrls,
      subtitle: `${p.brand} • ${p.shippingInfo}`,
      description: p.description,
      specs: p.specs,
      status: "published" as const,
      stockCount: p.availableStock,
      unavailableMarkets: p.unavailableMarkets,
      lastStockSyncAt: p.lastStockSyncAt,
      variations: p.variations,
    }));

  return { publishedProducts: stockOverrides, count: published.length };
}

export function validatePhysicalCartAvailability(
  items: { productId: string; title?: string; qty: number; division?: string; stockCount?: number }[],
  marketCode?: SupportedMarketCode,
): {
  available: boolean;
  unavailableItems: { productId: string; title: string; reason: string }[];
} {
  const unavailableItems: { productId: string; title: string; reason: string }[] = [];

  for (const item of items) {
    const isPhysical = !item.division || item.division.toLowerCase() === "physical";
    if (!isPhysical) continue;

    const qty = Math.max(1, Number(item.qty || 1));
    const synced = supplierLedger.imports.find(
      (p) => p.catalogProductId === item.productId || p.supplierProductId === item.productId,
    );

    if (synced) {
      const sup = supplierLedger.suppliers.find((s) => s.id === synced.supplierId);
      if (sup && !sup.active) {
        unavailableItems.push({
          productId: item.productId,
          title: item.title || synced.title,
          reason: `Supplier "${sup.name}" is currently inactive.`,
        });
        continue;
      }
      if (synced.availableStock <= 0 || synced.availabilityStatus === "unavailable" || synced.availabilityStatus === "out_of_stock") {
        unavailableItems.push({
          productId: item.productId,
          title: item.title || synced.title,
          reason: "Synced supplier stock is 0 (Out of Stock / Unavailable).",
        });
        continue;
      }
      if (qty > synced.availableStock) {
        unavailableItems.push({
          productId: item.productId,
          title: item.title || synced.title,
          reason: `Requested ${qty} unit(s), but supplier has only ${synced.availableStock} unit(s) available.`,
        });
        continue;
      }
      if (marketCode && synced.unavailableMarkets.includes(marketCode)) {
        unavailableItems.push({
          productId: item.productId,
          title: item.title || synced.title,
          reason: `Product cannot ship to ${MARKET_LABELS[marketCode]} (${marketCode}).`,
        });
      }
    } else if (typeof item.stockCount === "number" && (item.stockCount <= 0 || qty > item.stockCount)) {
      unavailableItems.push({
        productId: item.productId,
        title: item.title || item.productId,
        reason:
          item.stockCount <= 0
            ? "Physical product is currently out of stock / unavailable."
            : `Only ${item.stockCount} unit(s) available.`,
      });
    }
  }

  return {
    available: unavailableItems.length === 0,
    unavailableItems,
  };
}

/**
 * Atomically reserve physical supplier inventory for an order using Firestore transactions.
 * Prevents overselling and negative stock across concurrent serverless instances.
 * Safe to retry with the same orderRef (idempotent reservation per order).
 */
export async function reserveSupplierInventoryForOrder(params: {
  orderRef: string;
  items: { productId: string; qty: number; division?: string }[];
}): Promise<
  | { ok: true; reserved: { productKey: string; qty: number; remainingStock: number }[] }
  | { ok: false; code: string; error: string; failedProductId?: string }
> {
  const reserved: { productKey: string; qty: number; remainingStock: number }[] = [];
  for (const item of params.items) {
    const isPhysical = !item.division || item.division.toLowerCase() === "physical";
    if (!isPhysical) continue;
    const qty = Math.max(1, Math.round(Number(item.qty || 1)));
    const synced = supplierLedger.imports.find(
      (p) => p.catalogProductId === item.productId || p.supplierProductId === item.productId,
    );
    const productKey = synced ? synced.supplierProductId || synced.catalogProductId || item.productId : item.productId;
    const initialStock = synced ? synced.availableStock : undefined;

    const res = await atomicReserveInventory({
      productKey,
      orderRef: params.orderRef,
      qty,
      initialStockIfMissing: initialStock,
    });
    if (res.mode === "local_only") {
      if (synced) {
        if (qty > synced.availableStock) {
          return {
            ok: false,
            code: "INSUFFICIENT_STOCK",
            failedProductId: item.productId,
            error: `Requested ${qty} unit(s), but only ${synced.availableStock} available.`,
          };
        }
        synced.availableStock = Math.max(0, synced.availableStock - qty);
        saveSupplierLedger();
        reserved.push({ productKey, qty, remainingStock: synced.availableStock });
      }
      continue;
    }
    if (!res.ok) {
      // Roll back earlier reservations from this multi-item checkout atomically
      for (const prev of reserved) {
        await atomicReleaseInventoryReservation({
          productKey: prev.productKey,
          orderRef: params.orderRef,
          reason: "multi_item_reservation_rollback",
        });
      }
      return {
        ok: false,
        code: res.mode === "error" ? "INVENTORY_TX_ERROR" : res.code,
        failedProductId: item.productId,
        error: res.error,
      };
    }
    if (synced) {
      synced.availableStock = res.remainingStock;
      saveSupplierLedger();
    }
    reserved.push({ productKey, qty, remainingStock: res.remainingStock });
  }
  return { ok: true, reserved };
}

export async function releaseSupplierInventoryForOrder(params: {
  orderRef: string;
  productIds: string[];
  reason?: string;
}): Promise<{ releasedTotal: number }> {
  let releasedTotal = 0;
  for (const productId of params.productIds) {
    const synced = supplierLedger.imports.find(
      (p) => p.catalogProductId === productId || p.supplierProductId === productId,
    );
    const productKey = synced ? synced.supplierProductId || synced.catalogProductId || productId : productId;
    const res = await atomicReleaseInventoryReservation({
      productKey,
      orderRef: params.orderRef,
      reason: params.reason,
    });
    if (res.mode !== "local_only" && res.ok) {
      releasedTotal += res.releasedQty;
      if (synced) {
        synced.availableStock = res.availableStock;
        saveSupplierLedger();
      }
    }
  }
  return { releasedTotal };
}

export async function syncSupplierInventoryFloorToDurable(productKey: string, stock: number): Promise<boolean> {
  return atomicSeedInventoryFloor({ productKey, availableStock: stock });
}

export async function quotePhysicalShipping(params: {
  countryCode: CurrencyCode;
  items: { productId: string; title?: string; qty: number; division?: string }[];
}): Promise<{
  available: boolean;
  marketCode: SupportedMarketCode;
  destinationCountry: string;
  methods: ShippingQuoteMethod[];
  restrictions: string[];
  supplierNames: string[];
  reason?: string;
  containsSandboxEstimate: boolean;
}> {
  const marketCode = CURRENCY_TO_MARKET[params.countryCode] || "US";
  const destinationCountry = MARKET_LABELS[marketCode];
  const physicalItems = params.items.filter((i) => !i.division || i.division.toLowerCase() === "physical");

  if (physicalItems.length === 0) {
    return {
      available: true,
      marketCode,
      destinationCountry,
      methods: [
        {
          id: "digital_instant",
          label: "Instant Electronic Delivery",
          carrier: "OGS Cloud Fulfilment",
          feeUsd: 0,
          estimatedDeliveryWindow: "Immediate upon verified payment",
        },
      ],
      restrictions: [],
      supplierNames: ["OGS Digital Delivery"],
      containsSandboxEstimate: false,
    };
  }

  const totalUnits = physicalItems.reduce((sum, i) => sum + Math.max(1, Number(i.qty || 1)), 0);

  // Determine which suppliers cover the physical items in cart
  const supplierGroups = new Map<string, string[]>();
  const defaultSandbox = supplierLedger.suppliers.find((s) => s.id === "sup-sandbox-globaltech") || supplierLedger.suppliers.find((s) => s.active);

  for (const item of physicalItems) {
    const imported = supplierLedger.imports.find(
      (p) => p.catalogProductId === item.productId || p.supplierProductId === item.productId,
    );
    const targetSupplierId = imported?.supplierId || defaultSandbox?.id;
    if (!targetSupplierId) {
      return {
        available: false,
        marketCode,
        destinationCountry,
        methods: [],
        restrictions: [],
        supplierNames: [],
        reason: "Shipping quotation unavailable: no active physical fulfilment supplier is configured.",
        containsSandboxEstimate: false,
      };
    }
    const list = supplierGroups.get(targetSupplierId) || [];
    list.push(item.productId);
    supplierGroups.set(targetSupplierId, list);
  }

  let stdFeeTotal = 0;
  let expFeeTotal = 0;
  let hasExpressAll = true;
  let stdEta = "";
  let expEta = "";
  let carrierLabel = "";
  const restrictions: string[] = [];
  const supplierNames: string[] = [];
  let containsSandboxEstimate = false;

  for (const [supId, pids] of supplierGroups.entries()) {
    const sup = supplierLedger.suppliers.find((s) => s.id === supId);
    if (!sup) {
      return {
        available: false,
        marketCode,
        destinationCountry,
        methods: [],
        restrictions: [],
        supplierNames: [],
        reason: `Shipping quotation unavailable: linked supplier (${supId}) not found.`,
        containsSandboxEstimate: false,
      };
    }
    if (sup.isSandboxMock) containsSandboxEstimate = true;
    supplierNames.push(sup.name);

    const quote = await adapterQuoteShipping(sup, marketCode, totalUnits, pids);
    if (!quote.available) {
      recordErrorAlert({
        supplierId: sup.id,
        supplierName: sup.name,
        category: "shipping_quote",
        severity: "warning",
        message: quote.reason,
      });
      return {
        available: false,
        marketCode,
        destinationCountry,
        methods: [],
        restrictions: [],
        supplierNames,
        reason: quote.reason,
        containsSandboxEstimate,
      };
    }

    const stdMethod = quote.methods[0];
    const expMethod = quote.methods.find((m) => m.id === "express");
    stdFeeTotal += stdMethod.feeUsd;
    stdEta = stdEta || stdMethod.estimatedDeliveryWindow;
    carrierLabel = carrierLabel || stdMethod.carrier;
    if (expMethod) {
      expFeeTotal += expMethod.feeUsd;
      expEta = expEta || expMethod.estimatedDeliveryWindow;
    } else {
      hasExpressAll = false;
    }
    restrictions.push(...quote.restrictions);
  }

  const estimatedWeightKg = Number((totalUnits * 0.65).toFixed(2));
  const weightSurchargeUsd = Number((Math.max(0, totalUnits - 1) * 3.5).toFixed(2));
  const methods: ShippingQuoteMethod[] = [
    {
      id: "standard",
      label: "Standard Tracked International",
      carrier: carrierLabel || "International Courier",
      feeUsd: Number(stdFeeTotal.toFixed(2)),
      estimatedDeliveryWindow: stdEta || "4–8 business days",
      serviceSpeed: "standard",
      estimatedWeightKg,
      weightSurchargeUsd,
      quoteSource: containsSandboxEstimate ? "sandbox_configured_rate" : "live_supplier_api",
      limitationNote: containsSandboxEstimate
        ? "Sandbox rate table estimate — connect a live supplier or carrier API key for binding carrier quotes."
        : undefined,
    },
  ];
  if (hasExpressAll) {
    methods.push({
      id: "express",
      label: "Express Air Courier (DHL / FedEx)",
      carrier: "DHL Express / FedEx Priority",
      feeUsd: Number(expFeeTotal.toFixed(2)),
      estimatedDeliveryWindow: expEta || "2–4 business days",
      serviceSpeed: "express",
      estimatedWeightKg,
      weightSurchargeUsd,
      quoteSource: containsSandboxEstimate ? "sandbox_configured_rate" : "live_supplier_api",
      limitationNote: containsSandboxEstimate
        ? "Sandbox rate table estimate — connect a live supplier or carrier API key for binding carrier quotes."
        : undefined,
    });
  }

  return {
    available: true,
    marketCode,
    destinationCountry,
    methods,
    restrictions,
    supplierNames,
    containsSandboxEstimate,
  };
}

export function ensurePhysicalFulfilmentRecordForVerifiedOrder(params: {
  orderRef: string;
  txRef: string;
  customerEmail: string;
  userId: string;
  countryCode: CurrencyCode;
  shippingMethod: string;
  shippingAddressSummary: string;
  items: { productId: string; title: string; qty: number; division?: string }[];
}): PhysicalOrderFulfilmentRecord | null {
  const existing = supplierLedger.fulfilmentOrders.find(
    (o) => o.orderRef === params.orderRef || o.txRef === params.txRef,
  );
  if (existing) {
    existing.paymentVerified = true;
    existing.updatedAt = new Date().toISOString();
    saveSupplierLedger();
    return existing;
  }

  const tx = getTransactionForFulfilmentCheck(params.txRef || params.orderRef);
  if (!tx || !tx.verifiedByServer || tx.status !== "succeeded") {
    return null;
  }

  const physicalItems = params.items.filter((i) => !i.division || i.division.toLowerCase() === "physical");
  if (physicalItems.length === 0) return null;

  const firstLinked = supplierLedger.imports.find((imp) =>
    physicalItems.some((pi) => pi.productId === imp.catalogProductId || pi.productId === imp.supplierProductId || pi.title === imp.title),
  );
  const defaultSupplier = supplierLedger.suppliers.find((s) => s.id === (firstLinked?.supplierId || "sup-sandbox-globaltech"));

  const now = new Date().toISOString();
  const record: PhysicalOrderFulfilmentRecord = {
    orderRef: params.orderRef,
    txRef: params.txRef,
    customerEmail: params.customerEmail,
    userId: params.userId,
    countryCode: params.countryCode,
    marketCode: CURRENCY_TO_MARKET[params.countryCode] || "US",
    shippingMethod: params.shippingMethod || "Standard Tracked International",
    shippingAddressSummary: params.shippingAddressSummary || "Customer Address",
    items: physicalItems.map((pi) => {
      const imp = supplierLedger.imports.find(
        (m) => m.catalogProductId === pi.productId || m.supplierProductId === pi.productId || m.title === pi.title,
      );
      return {
        productId: pi.productId,
        title: pi.title,
        qty: Math.max(1, Number(pi.qty || 1)),
        supplierId: imp?.supplierId || defaultSupplier?.id,
        supplierProductId: imp?.supplierProductId,
      };
    }),
    supplierId: defaultSupplier?.id,
    supplierName: defaultSupplier?.name,
    trackingStage: "awaiting_supplier_submission",
    paymentVerified: true,
    submissionAttempts: 0,
    maxRetries: 3,
    timeline: [
      {
        id: `EVT-${Date.now()}-1`,
        timestamp: tx.verifiedAt || now,
        stage: "payment_confirmed",
        actor: "payment-verifier",
        detail: `Server verified payment ${tx.txRef} (${tx.quote.transactionCurrency} ${tx.quote.transactionAmount}).`,
      },
      {
        id: `EVT-${Date.now()}-2`,
        timestamp: now,
        stage: "awaiting_supplier_submission",
        actor: "fulfilment-router",
        detail: `Queued for physical supplier dispatch (${defaultSupplier?.name || "Awaiting Supplier Assignment"}).`,
      },
    ],
    createdAt: now,
    updatedAt: now,
  };

  supplierLedger.fulfilmentOrders.unshift(record);
  saveSupplierLedger();
  return record;
}

export async function submitPhysicalOrderToSupplier(params: {
  orderRef: string;
  txRef?: string;
  supplierId?: string;
  customerEmail?: string;
  userId?: string;
  countryCode?: CurrencyCode;
  shippingMethod?: string;
  shippingAddressSummary?: string;
  items?: { productId: string; title: string; qty: number; division?: string }[];
  adminEmail: string;
}): Promise<{
  ok: boolean;
  statusCode: number;
  code?: string;
  duplicateBlocked?: boolean;
  record?: PhysicalOrderFulfilmentRecord;
  error?: string;
}> {
  // 1. MANDATORY SERVER-SIDE PAYMENT GATE
  const tx = getTransactionForFulfilmentCheck(params.txRef || params.orderRef);
  if (!tx || !tx.verifiedByServer || tx.status !== "succeeded") {
    const err = `Payment verification failed: order ${params.orderRef} is ${tx ? `${tx.status} (verifiedByServer=${tx.verifiedByServer})` : "unpaid / not found in verified ledger"}. Unpaid orders can NEVER be submitted to suppliers.`;
    recordErrorAlert({
      orderRef: params.orderRef,
      category: "order_submission",
      message: err,
    });
    return {
      ok: false,
      statusCode: 400,
      code: "UNPAID_ORDER_BLOCKED",
      error: err,
    };
  }

  // Ensure record exists in central fulfilment queue
  let order = supplierLedger.fulfilmentOrders.find(
    (o) => o.orderRef === params.orderRef || o.txRef === tx.txRef,
  );
  if (!order) {
    order = ensurePhysicalFulfilmentRecordForVerifiedOrder({
      orderRef: tx.orderRef,
      txRef: tx.txRef,
      customerEmail: params.customerEmail || tx.customerEmail,
      userId: params.userId || tx.userId,
      countryCode: params.countryCode || tx.countryCode,
      shippingMethod: params.shippingMethod || tx.shippingMethod,
      shippingAddressSummary: params.shippingAddressSummary || tx.shippingAddressSummary,
      items:
        params.items && params.items.length > 0
          ? params.items
          : tx.itemTitles.map((t) => ({ productId: t.toLowerCase().replace(/[^a-z0-9]+/g, "-"), title: t, qty: 1, division: "physical" })),
    }) || undefined;
  }

  if (!order) {
    return {
      ok: false,
      statusCode: 400,
      code: "NO_PHYSICAL_ITEMS",
      error: `Order ${params.orderRef} contains no physical items requiring supplier fulfilment.`,
    };
  }

  // 2. STRICT DUPLICATE-ORDER & RETRY BOUNDARY GUARD
  if (
    order.supplierOrderRef &&
    order.trackingStage !== "failed_fulfilment"
  ) {
    return {
      ok: false,
      statusCode: 409,
      code: "DUPLICATE_FULFILMENT_BLOCKED",
      duplicateBlocked: true,
      record: order,
      error: `Duplicate submission blocked: order ${order.orderRef} was already accepted by ${order.supplierName} (Supplier Ref: ${order.supplierOrderRef}).`,
    };
  }

  if (order.submissionAttempts >= order.maxRetries) {
    return {
      ok: false,
      statusCode: 429,
      code: "MAX_RETRIES_EXCEEDED",
      record: order,
      error: `Maximum automatic/manual submission attempts (${order.maxRetries}) reached for ${order.orderRef}. Review supplier API error logs before overriding.`,
    };
  }

  const targetSupId = params.supplierId || order.supplierId || "sup-sandbox-globaltech";
  const sup = supplierLedger.suppliers.find((s) => s.id === targetSupId);
  if (!sup || !sup.active) {
    return {
      ok: false,
      statusCode: 400,
      code: "SUPPLIER_INACTIVE",
      error: `Target supplier ${targetSupId} is missing or inactive.`,
    };
  }

  order.supplierId = sup.id;
  order.supplierName = sup.name;
  order.submissionAttempts += 1;

  const res = await adapterSubmitOrder(sup, order);
  const now = new Date().toISOString();

  if (!res.ok) {
    order.trackingStage = "failed_fulfilment";
    order.lastSubmissionError = res.error;
    order.updatedAt = now;
    order.timeline.push({
      id: `EVT-${Date.now()}`,
      timestamp: now,
      stage: "failed_fulfilment",
      actor: params.adminEmail,
      detail: `Attempt #${order.submissionAttempts}/${order.maxRetries} failed at ${sup.name}: ${res.error}`,
    });
    sup.lastError = res.error;
    sup.updatedAt = now;
    saveSupplierLedger();

    recordFailedJob({
      jobType: params.adminEmail === "auto-fulfilment" ? "auto_submit" : "manual_submit",
      orderRef: order.orderRef,
      supplierId: sup.id,
      error: res.error,
      retryable: order.submissionAttempts < order.maxRetries,
      attempts: order.submissionAttempts,
    });
    recordErrorAlert({
      supplierId: sup.id,
      supplierName: sup.name,
      category: "order_submission",
      orderRef: order.orderRef,
      message: `Order ${order.orderRef} submission failed: ${res.error}`,
    });
    recordSyncLog({
      supplierId: sup.id,
      supplierName: sup.name,
      action: "order_submit",
      outcome: "failed",
      detail: `Order ${order.orderRef} rejected/failed (attempt ${order.submissionAttempts}): ${res.error}`,
    });

    return {
      ok: false,
      statusCode: 502,
      code: "SUPPLIER_SUBMISSION_FAILED",
      record: order,
      error: res.error,
    };
  }

  order.supplierOrderRef = res.supplierOrderRef;
  order.carrierCode = res.carrierCode;
  order.carrierName = res.carrierName;
  order.trackingNumber = res.trackingNumber;
  order.trackingUrl = res.trackingUrl;
  order.estimatedDeliveryWindow = res.estimatedDeliveryWindow;
  order.trackingStage = "supplier_accepted";
  order.autoSubmitted = params.adminEmail === "auto-fulfilment";
  order.lastSubmissionError = undefined;
  order.submittedAt = now;
  order.originHub = sup.regionOrigin;
  order.updatedAt = now;
  order.timeline.push({
    id: `EVT-${Date.now()}-sub`,
    timestamp: now,
    stage: "order_submitted",
    actor: params.adminEmail,
    detail: `Order submitted to ${sup.name} via ${sup.adapterType} adapter.`,
  });
  order.timeline.push({
    id: `EVT-${Date.now()}-acc`,
    timestamp: now,
    stage: "supplier_accepted",
    actor: sup.name,
    detail: `Accepted by ${sup.name} (Supplier Ref: ${res.supplierOrderRef}, Tracking: ${res.trackingNumber}).`,
  });

  saveSupplierLedger();
  recordSyncLog({
    supplierId: sup.id,
    supplierName: sup.name,
    action: "order_submit",
    outcome: "success",
    detail: `Submitted verified order ${order.orderRef} -> ${res.supplierOrderRef} (${res.trackingNumber}).`,
  });

  void queueOrderNotification({
    order,
    event: "physical_supplier_accepted",
    dedupeKey: `${order.orderRef}:supplier_accepted:${res.supplierOrderRef}`,
    detailNote: `Accepted by ${sup.name}. Ref: ${res.supplierOrderRef}.`,
  });

  return { ok: true, statusCode: 200, record: order };
}

export function updateOrderCentralTracking(params: {
  orderRef: string;
  trackingStage: TrackingStage;
  carrierName?: string;
  trackingNumber?: string;
  trackingUrl?: string;
  estimatedDeliveryWindow?: string;
  note?: string;
  actor: string;
  deliveryConfirmedBy?: PhysicalOrderFulfilmentRecord["deliveryConfirmedBy"];
}): { ok: true; record: PhysicalOrderFulfilmentRecord } | { ok: false; statusCode: number; error: string } {
  if (!VALID_TRACKING_STAGES.includes(params.trackingStage)) {
    return { ok: false, statusCode: 400, error: `Invalid tracking stage: ${params.trackingStage}` };
  }

  let order = supplierLedger.fulfilmentOrders.find(
    (o) => o.orderRef === params.orderRef || o.txRef === params.orderRef,
  );

  if (!order) {
    const tx = getTransactionForFulfilmentCheck(params.orderRef);
    if (tx && tx.verifiedByServer && tx.status === "succeeded") {
      order =
        ensurePhysicalFulfilmentRecordForVerifiedOrder({
          orderRef: tx.orderRef,
          txRef: tx.txRef,
          customerEmail: tx.customerEmail,
          userId: tx.userId,
          countryCode: tx.countryCode,
          shippingMethod: tx.shippingMethod,
          shippingAddressSummary: tx.shippingAddressSummary,
          items: tx.itemTitles.map((t) => ({
            productId: t.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
            title: t,
            qty: 1,
            division: "physical",
          })),
        }) || undefined;
    }
  }

  if (!order) {
    return { ok: false, statusCode: 404, error: `Central tracking record for ${params.orderRef} not found.` };
  }

  const now = new Date().toISOString();
  order.trackingStage = params.trackingStage;
  if (typeof params.carrierName === "string" && params.carrierName.trim()) {
    order.carrierName = params.carrierName.trim().slice(0, 80);
  }
  if (typeof params.trackingNumber === "string" && params.trackingNumber.trim()) {
    order.trackingNumber = params.trackingNumber.trim().slice(0, 64);
  }
  const computedUrl = buildSafeCarrierTrackingUrl(order.carrierName, order.trackingNumber, params.trackingUrl);
  if (computedUrl) {
    order.trackingUrl = computedUrl;
  }
  if (typeof params.estimatedDeliveryWindow === "string" && params.estimatedDeliveryWindow.trim()) {
    order.estimatedDeliveryWindow = params.estimatedDeliveryWindow.trim().slice(0, 80);
  }
  if (params.trackingStage === "delivered") {
    order.deliveryConfirmedBy = params.deliveryConfirmedBy || "admin_verified_override";
    order.deliveryConfirmedAt = now;
  }
  if (params.trackingStage === "cancelled") {
    order.cancelledAt = now;
  }
  order.lastTrackingSyncAt = now;
  order.updatedAt = now;
  order.timeline.push({
    id: `EVT-${Date.now()}-${Math.floor(Math.random() * 999)}`,
    timestamp: now,
    stage: params.trackingStage,
    actor: params.actor,
    detail: String(params.note || `Stage updated to "${TRACKING_STAGE_LABELS[params.trackingStage]}".`).slice(0, 240),
  });
  saveSupplierLedger();

  const notifEvent = mapStageToNotificationEvent(params.trackingStage);
  if (notifEvent) {
    void queueOrderNotification({
      order,
      event: notifEvent,
      dedupeKey: `${order.orderRef}:stage:${params.trackingStage}:${order.timeline.length}`,
      detailNote: params.note,
    });
  }

  if (order.supplierId && order.supplierName) {
    recordSyncLog({
      supplierId: order.supplierId,
      supplierName: order.supplierName,
      action: "tracking_sync",
      outcome: params.trackingStage === "failed_fulfilment" || params.trackingStage === "delivery_failed" ? "failed" : "success",
      detail: `Order ${order.orderRef} tracking updated -> ${params.trackingStage}${order.trackingNumber ? ` (${order.trackingNumber})` : ""}.`,
    });
  }

  return { ok: true, record: order };
}

export function getCentralOrderTracking(orderRef: string): PhysicalOrderFulfilmentRecord | undefined {
  return supplierLedger.fulfilmentOrders.find(
    (o) => o.orderRef === orderRef || o.txRef === orderRef,
  );
}

export function getCustomerPhysicalOrders(params: {
  userId: string;
  email?: string;
}): PhysicalOrderFulfilmentRecord[] {
  const emailLower = (params.email || "").trim().toLowerCase();
  return supplierLedger.fulfilmentOrders.filter(
    (o) =>
      (o.userId && o.userId !== "guest" && o.userId === params.userId) ||
      (Boolean(emailLower) && o.customerEmail.toLowerCase() === emailLower),
  );
}

export function acknowledgeSupplierAlert(alertId: string) {
  const found = supplierLedger.errorLogs.find((e) => e.id === alertId);
  if (!found) return false;
  found.acknowledged = true;
  saveSupplierLedger();
  return true;
}

// =====================================================================
// PHASE 12: CARRIERS, NOTIFICATIONS, AUTO-SUBMIT, SIGNED WEBHOOKS,
// GUEST TRACKING, RETURNS/CANCELLATIONS/REFUNDS, AND RECONCILIATION
// =====================================================================

export interface CarrierIntegrationStatus {
  id: string;
  name: string;
  markets: SupportedMarketCode[];
  integrationStatus: "sandbox_adapter" | "awaiting_api_credentials" | "live_connected";
  trackingUrlSupported: boolean;
  webhookSupported: boolean;
  missingRequirement: string;
}

export function getCarrierIntegrationsStatus(): CarrierIntegrationStatus[] {
  const dhlLive = Boolean((process.env.DHL_API_KEY || "").trim());
  const fedexLive = Boolean((process.env.FEDEX_API_KEY || "").trim());
  const upsLive = Boolean((process.env.UPS_API_KEY || "").trim());
  return [
    {
      id: "dhl_express",
      name: "DHL Express",
      markets: ["NG", "UK", "US"],
      integrationStatus: dhlLive ? "live_connected" : "awaiting_api_credentials",
      trackingUrlSupported: true,
      webhookSupported: true,
      missingRequirement: dhlLive ? "Live DHL API key configured." : "Add DHL_API_KEY & DHL_WEBHOOK_SECRET in server secrets for live carrier API events.",
    },
    {
      id: "fedex",
      name: "FedEx International",
      markets: ["NG", "UK", "US"],
      integrationStatus: fedexLive ? "live_connected" : "awaiting_api_credentials",
      trackingUrlSupported: true,
      webhookSupported: true,
      missingRequirement: fedexLive ? "Live FedEx API key configured." : "Add FEDEX_API_KEY & FEDEX_API_SECRET for real-time rates and scans.",
    },
    {
      id: "ups",
      name: "UPS Worldwide",
      markets: ["UK", "US", "NG"],
      integrationStatus: upsLive ? "live_connected" : "awaiting_api_credentials",
      trackingUrlSupported: true,
      webhookSupported: true,
      missingRequirement: upsLive ? "Live UPS API key configured." : "Add UPS_API_KEY for live tracking & rates.",
    },
    {
      id: "dpd_royal_mail",
      name: "DPD / Royal Mail (UK)",
      markets: ["UK"],
      integrationStatus: "awaiting_api_credentials",
      trackingUrlSupported: true,
      webhookSupported: false,
      missingRequirement: "Configure via external supplier REST tracking webhook or carrier API.",
    },
    {
      id: "skynet_sandbox",
      name: "Skynet / Local Post (Sandbox Adapter)",
      markets: ["NG", "UK", "US"],
      integrationStatus: "sandbox_adapter",
      trackingUrlSupported: false,
      webhookSupported: true,
      missingRequirement: "Built-in deterministic sandbox adapter; does not connect to live courier hubs.",
    },
  ];
}

function recordFailedJob(params: {
  jobType: FailedFulfilmentJob["jobType"];
  orderRef?: string;
  supplierId?: string;
  error: string;
  retryable: boolean;
  attempts: number;
}) {
  supplierLedger.failedJobs.unshift({
    id: `JOB-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
    timestamp: new Date().toISOString(),
    jobType: params.jobType,
    orderRef: params.orderRef,
    supplierId: params.supplierId,
    error: params.error.slice(0, 320),
    retryable: params.retryable,
    attempts: params.attempts,
    resolved: false,
  });
  saveSupplierLedger();
}

function mapStageToNotificationEvent(stage: TrackingStage): PhysicalOrderNotificationEvent | null {
  switch (stage) {
    case "payment_confirmed":
      return "physical_order_confirmed";
    case "supplier_accepted":
      return "physical_supplier_accepted";
    case "shipped":
      return "physical_order_dispatched";
    case "in_transit":
    case "customs_processing":
    case "out_for_delivery":
      return "physical_tracking_updated";
    case "processing_delayed":
      return "physical_delivery_delayed";
    case "delivery_failed":
      return "physical_delivery_failed";
    case "delivered":
      return "physical_order_delivered";
    case "cancelled":
      return "physical_order_cancelled";
    case "return_requested":
    case "returned":
    case "refund_or_return_processing":
      return "physical_return_updated";
    case "refund_processing":
    case "refunded":
      return "physical_refund_updated";
    default:
      return null;
  }
}

export async function queueOrderNotification(params: {
  order: PhysicalOrderFulfilmentRecord;
  event: PhysicalOrderNotificationEvent;
  dedupeKey: string;
  detailNote?: string;
}): Promise<{ sent: boolean; deduplicated: boolean }> {
  const already = supplierLedger.notificationLogs.some((n) => n.dedupeKey === params.dedupeKey);
  if (already) {
    return { sent: false, deduplicated: true };
  }

  const now = new Date().toISOString();
  const stageLabel = TRACKING_STAGE_LABELS[params.order.trackingStage] || params.order.trackingStage;

  // Email channel (reuses existing Resend / HTTPS relay / audit log)
  const emailLog = await sendPhysicalOrderLifecycleEmail({
    event: params.event,
    customerEmail: params.order.customerEmail,
    orderRef: params.order.orderRef,
    stageLabel,
    carrierName: params.order.carrierName,
    trackingNumber: params.order.trackingNumber,
    trackingUrl: params.order.trackingUrl,
    estimatedDeliveryWindow: params.order.estimatedDeliveryWindow,
    detailNote: params.detailNote,
  });

  supplierLedger.notificationLogs.unshift({
    id: `NTF-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
    dedupeKey: params.dedupeKey,
    timestamp: now,
    orderRef: params.order.orderRef,
    recipientEmail: params.order.customerEmail,
    event: params.event,
    channel: "email",
    status: emailLog.status === "sent" ? "sent" : emailLog.status === "not_configured" ? "queued_sandbox" : "failed",
    summary: emailLog.detail.slice(0, 200),
    emailLogId: emailLog.id,
  });

  // WhatsApp channel status (honestly reports awaiting_provider_config when unset)
  const whatsappConfigured = Boolean((process.env.WHATSAPP_API_TOKEN || "").trim());
  supplierLedger.notificationLogs.unshift({
    id: `NTF-WA-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
    dedupeKey: `${params.dedupeKey}:whatsapp`,
    timestamp: now,
    orderRef: params.order.orderRef,
    recipientEmail: params.order.customerEmail,
    event: params.event,
    channel: "whatsapp",
    status: whatsappConfigured ? "queued_sandbox" : "awaiting_provider_config",
    summary: whatsappConfigured
      ? "WhatsApp token detected — queued via notification gateway."
      : "WhatsApp notifications awaiting WHATSAPP_API_TOKEN configuration.",
  });

  saveSupplierLedger();
  return { sent: true, deduplicated: false };
}

export async function autoSubmitVerifiedPhysicalOrder(params: {
  orderRef: string;
  txRef: string;
  customerEmail: string;
  userId: string;
  countryCode: CurrencyCode;
  shippingMethod: string;
  shippingAddressSummary: string;
  items: { productId: string; title: string; qty: number; division?: string }[];
}): Promise<{
  attempted: boolean;
  submitted: boolean;
  duplicateBlocked?: boolean;
  record: PhysicalOrderFulfilmentRecord | null;
  error?: string;
}> {
  const record = ensurePhysicalFulfilmentRecordForVerifiedOrder(params);
  if (!record) {
    return { attempted: false, submitted: false, record: null };
  }

  // Send payment confirmation notification once
  void queueOrderNotification({
    order: record,
    event: "physical_order_confirmed",
    dedupeKey: `${record.orderRef}:payment_confirmed:${record.txRef}`,
  });

  // Skip auto-submit if already accepted by supplier
  if (record.supplierOrderRef && record.trackingStage !== "failed_fulfilment") {
    return { attempted: false, submitted: true, duplicateBlocked: true, record };
  }

  const outcome = await submitPhysicalOrderToSupplier({
    orderRef: record.orderRef,
    txRef: record.txRef,
    supplierId: record.supplierId,
    customerEmail: record.customerEmail,
    userId: record.userId,
    countryCode: record.countryCode,
    shippingMethod: record.shippingMethod,
    shippingAddressSummary: record.shippingAddressSummary,
    items: params.items,
    adminEmail: "auto-fulfilment",
  });

  return {
    attempted: true,
    submitted: outcome.ok,
    duplicateBlocked: outcome.duplicateBlocked,
    record: outcome.record || record,
    error: outcome.error,
  };
}

export function verifySupplierWebhookSignature(
  supplierId: string,
  rawBody: Buffer,
  signatureHeader?: string,
): { ok: boolean; error?: string } {
  const sec = getEffectiveSecret(supplierId);
  const webhookSecret = (sec.webhookSecret || "").trim();
  if (!webhookSecret) {
    return {
      ok: false,
      error: `Webhook secret is not configured for supplier ${supplierId}. Rejecting unsigned webhook.`,
    };
  }
  const provided = String(signatureHeader || "").trim().replace(/^sha256=/i, "");
  if (!provided) {
    return { ok: false, error: "Missing X-Supplier-Signature header." };
  }
  const expectedHex = crypto.createHmac("sha256", webhookSecret).update(rawBody).digest("hex");
  const a = Buffer.from(expectedHex, "utf8");
  const b = Buffer.from(provided.toLowerCase(), "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: "Invalid webhook HMAC-SHA256 signature." };
  }
  return { ok: true };
}

export async function processSupplierTrackingWebhook(params: {
  supplierId: string;
  rawBody: Buffer;
  signatureHeader?: string;
  parsedBody: {
    eventId?: string;
    orderRef?: string;
    supplierOrderRef?: string;
    trackingStage?: TrackingStage;
    carrierName?: string;
    trackingNumber?: string;
    trackingUrl?: string;
    estimatedDeliveryWindow?: string;
    detail?: string;
    deliveryConfirmationProof?: string;
  };
}): Promise<{
  ok: boolean;
  statusCode: number;
  deduplicated?: boolean;
  record?: PhysicalOrderFulfilmentRecord;
  error?: string;
}> {
  const sup = supplierLedger.suppliers.find((s) => s.id === params.supplierId);
  if (!sup) {
    return { ok: false, statusCode: 404, error: `Supplier ${params.supplierId} not found.` };
  }

  const sigCheck = verifySupplierWebhookSignature(sup.id, params.rawBody, params.signatureHeader);
  if (!sigCheck.ok) {
    recordFailedJob({
      jobType: "tracking_webhook",
      supplierId: sup.id,
      orderRef: params.parsedBody.orderRef,
      error: sigCheck.error || "Signature check failed",
      retryable: false,
      attempts: 1,
    });
    recordErrorAlert({
      supplierId: sup.id,
      supplierName: sup.name,
      category: "tracking_webhook",
      orderRef: params.parsedBody.orderRef,
      message: sigCheck.error || "Rejected invalid tracking webhook signature.",
    });
    return { ok: false, statusCode: 401, error: sigCheck.error };
  }

  const eventId = String(params.parsedBody.eventId || "").trim();
  if (!eventId) {
    return { ok: false, statusCode: 400, error: "Webhook payload must include a unique eventId for deduplication." };
  }

  const order = supplierLedger.fulfilmentOrders.find(
    (o) =>
      (params.parsedBody.orderRef && o.orderRef === params.parsedBody.orderRef) ||
      (params.parsedBody.supplierOrderRef && o.supplierOrderRef === params.parsedBody.supplierOrderRef),
  );
  if (!order) {
    return { ok: false, statusCode: 404, error: "Matching physical order not found for tracking webhook." };
  }

  order.webhookEventIds = Array.isArray(order.webhookEventIds) ? order.webhookEventIds : [];
  if (order.webhookEventIds.includes(eventId)) {
    return { ok: true, statusCode: 200, deduplicated: true, record: order };
  }

  const stage = params.parsedBody.trackingStage;
  if (!stage || !VALID_TRACKING_STAGES.includes(stage)) {
    return { ok: false, statusCode: 400, error: `Invalid or missing trackingStage: ${String(stage)}` };
  }

  // Never mark delivered without reliable confirmation proof
  if (stage === "delivered" && !String(params.parsedBody.deliveryConfirmationProof || "").trim()) {
    return {
      ok: false,
      statusCode: 422,
      error: "Rejected delivered status: webhook must include deliveryConfirmationProof (e.g., POD/carrier scan ref).",
    };
  }

  const now = new Date().toISOString();
  order.webhookEventIds.push(eventId);
  if (order.webhookEventIds.length > 100) {
    order.webhookEventIds = order.webhookEventIds.slice(-100);
  }
  order.trackingStage = stage;
  if (params.parsedBody.carrierName) {
    order.carrierName = String(params.parsedBody.carrierName).trim().slice(0, 80);
  }
  if (params.parsedBody.trackingNumber) {
    order.trackingNumber = String(params.parsedBody.trackingNumber).trim().slice(0, 64);
  }
  const safeUrl = buildSafeCarrierTrackingUrl(order.carrierName, order.trackingNumber, params.parsedBody.trackingUrl);
  if (safeUrl) order.trackingUrl = safeUrl;
  if (params.parsedBody.estimatedDeliveryWindow) {
    order.estimatedDeliveryWindow = String(params.parsedBody.estimatedDeliveryWindow).trim().slice(0, 80);
  }
  if (stage === "delivered") {
    order.deliveryConfirmedBy = "carrier_webhook";
    order.deliveryConfirmedAt = now;
  }
  order.lastTrackingSyncAt = now;
  order.updatedAt = now;

  const detail = String(params.parsedBody.detail || `Webhook update (${eventId}): ${TRACKING_STAGE_LABELS[stage]}`).slice(0, 240);
  order.timeline.push({
    id: `WH-${eventId.slice(0, 20)}`,
    timestamp: now,
    stage,
    actor: `webhook:${sup.id}`,
    detail,
  });
  saveSupplierLedger();

  const event = mapStageToNotificationEvent(stage);
  if (event) {
    await queueOrderNotification({
      order,
      event,
      dedupeKey: `${order.orderRef}:wh:${eventId}`,
      detailNote: detail,
    });
  }

  recordSyncLog({
    supplierId: sup.id,
    supplierName: sup.name,
    action: "tracking_webhook",
    outcome: stage === "delivery_failed" || stage === "failed_fulfilment" ? "failed" : "success",
    detail: `Processed webhook ${eventId} for ${order.orderRef} -> ${stage}.`,
  });

  return { ok: true, statusCode: 200, deduplicated: false, record: order };
}

export async function refreshOrderTracking(params: {
  orderRef: string;
  actor: string;
}): Promise<{
  ok: boolean;
  source: "live_supplier_api" | "stored_record";
  message: string;
  record?: PhysicalOrderFulfilmentRecord;
}> {
  const order = getCentralOrderTracking(params.orderRef);
  if (!order) {
    return { ok: false, source: "stored_record", message: `Order ${params.orderRef} not found.` };
  }
  const sup = order.supplierId ? supplierLedger.suppliers.find((s) => s.id === order.supplierId) : undefined;
  if (sup && sup.adapterType === "rest_json" && order.supplierOrderRef) {
    const urlCheck = validateExternalSupplierUrl(sup.apiBaseUrl, false);
    const sec = getEffectiveSecret(sup.id);
    if (urlCheck.ok && sec.apiKey) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const res = await fetch(`${urlCheck.url}/orders/${encodeURIComponent(order.supplierOrderRef)}/tracking`, {
          method: "GET",
          headers: { Authorization: `Bearer ${sec.apiKey}`, "X-API-Key": sec.apiKey },
          redirect: "error",
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (res.ok) {
          const json = (await res.json()) as {
            trackingStage?: TrackingStage;
            carrierName?: string;
            trackingNumber?: string;
            trackingUrl?: string;
            estimatedDeliveryWindow?: string;
            detail?: string;
            deliveryConfirmationProof?: string;
          };
          if (json.trackingStage && VALID_TRACKING_STAGES.includes(json.trackingStage)) {
            if (json.trackingStage !== "delivered" || Boolean(json.deliveryConfirmationProof)) {
              const updated = updateOrderCentralTracking({
                orderRef: order.orderRef,
                trackingStage: json.trackingStage,
                carrierName: json.carrierName,
                trackingNumber: json.trackingNumber,
                trackingUrl: json.trackingUrl,
                estimatedDeliveryWindow: json.estimatedDeliveryWindow,
                note: json.detail || "Synced from supplier tracking API.",
                actor: `api:${sup.id}`,
                deliveryConfirmedBy: json.trackingStage === "delivered" ? "carrier_api" : undefined,
              });
              if (updated.ok) {
                return {
                  ok: true,
                  source: "live_supplier_api",
                  message: "Tracking synchronized from supplier API.",
                  record: updated.record,
                };
              }
            }
          }
        }
      } catch (err: unknown) {
        recordFailedJob({
          jobType: "tracking_sync",
          orderRef: order.orderRef,
          supplierId: sup.id,
          error: err instanceof Error ? err.message : "Failed to reach tracking endpoint.",
          retryable: true,
          attempts: 1,
        });
      }
    }
  }

  order.lastTrackingSyncAt = new Date().toISOString();
  saveSupplierLedger();
  return {
    ok: true,
    source: "stored_record",
    message: "Showing latest verified tracking state (no fabricated tracking events generated).",
    record: order,
  };
}

function maskShippingAddress(summary: string): string {
  const parts = String(summary || "").split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length <= 1) return "Destination verified (full street address masked for privacy)";
  return parts.slice(-2).join(", ");
}

export function getOrderEligibilityFlags(stage: TrackingStage) {
  const canCancelDirectly =
    stage === "payment_confirmed" ||
    stage === "awaiting_supplier_submission" ||
    stage === "failed_fulfilment";
  const isPostDispatch = POST_DISPATCH_STAGES.includes(stage);
  const canRequestReturn = [
    "delivered",
    "delivery_failed",
    "in_transit",
    "processing_delayed",
    "shipped",
    "customs_processing",
    "out_for_delivery",
  ].includes(stage);
  return {
    canCancelDirectly,
    isPostDispatch,
    canRequestReturn,
    policyNote: canCancelDirectly
      ? "Order has not been dispatched yet. Cancellation requests are eligible for review."
      : isPostDispatch
        ? "Order has already been dispatched or delivered. Immediate cancellation is not guaranteed — please submit a return or issue request for review."
        : "Cancellation or return eligibility depends on supplier fulfilment status.",
  };
}

export function verifyGuestOrderTracking(params: {
  orderRef: string;
  email: string;
}): {
  ok: true;
  tracking: {
    orderRef: string;
    marketCode: SupportedMarketCode;
    shippingMethod: string;
    maskedDestination: string;
    carrierName?: string;
    trackingNumber?: string;
    trackingUrl?: string;
    estimatedDeliveryWindow?: string;
    trackingStage: TrackingStage;
    stageLabel: string;
    paymentVerified: boolean;
    timeline: TrackingTimelineEvent[];
    eligibility: ReturnType<typeof getOrderEligibilityFlags>;
    updatedAt: string;
  };
} | {
  ok: false;
  error: string;
} {
  const orderRef = String(params.orderRef || "").trim();
  const email = String(params.email || "").trim().toLowerCase();
  if (!orderRef || !email || !email.includes("@")) {
    return { ok: false, error: "Order reference and matching email address are required." };
  }

  const order = getCentralOrderTracking(orderRef);
  if (!order) {
    return { ok: false, error: "No matching order found for that reference and email address." };
  }

  // Constant-time email comparison (never reveal whether orderRef exists on mismatch)
  const expectedBuf = Buffer.from(order.customerEmail.trim().toLowerCase(), "utf8");
  const actualBuf = Buffer.from(email, "utf8");
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    return { ok: false, error: "No matching order found for that reference and email address." };
  }

  return {
    ok: true,
    tracking: {
      orderRef: order.orderRef,
      marketCode: order.marketCode,
      shippingMethod: order.shippingMethod,
      maskedDestination: maskShippingAddress(order.shippingAddressSummary),
      carrierName: order.carrierName,
      trackingNumber: order.trackingNumber,
      trackingUrl: order.trackingUrl,
      estimatedDeliveryWindow: order.estimatedDeliveryWindow,
      trackingStage: order.trackingStage,
      stageLabel: TRACKING_STAGE_LABELS[order.trackingStage] || order.trackingStage,
      paymentVerified: order.paymentVerified,
      timeline: order.timeline,
      eligibility: getOrderEligibilityFlags(order.trackingStage),
      updatedAt: order.updatedAt,
    },
  };
}

export function createOrderRequest(params: {
  orderRef: string;
  userId: string;
  customerEmail: string;
  type: OrderRequestType;
  reason: string;
  supportingDetails?: string;
}): { ok: true; request: ReturnCancellationRequestRecord } | { ok: false; statusCode: number; error: string } {
  const validTypes: OrderRequestType[] = [
    "cancellation",
    "return",
    "damaged_item",
    "incorrect_item",
    "missing_delivery",
    "failed_delivery",
    "supplier_dispute",
  ];
  if (!validTypes.includes(params.type)) {
    return { ok: false, statusCode: 400, error: "Invalid request type." };
  }
  const reason = String(params.reason || "").trim().slice(0, 300);
  if (reason.length < 5) {
    return { ok: false, statusCode: 400, error: "Please provide a clear reason (at least 5 characters)." };
  }

  const order = getCentralOrderTracking(params.orderRef);
  if (!order) {
    return { ok: false, statusCode: 404, error: `Order ${params.orderRef} not found.` };
  }

  const tx = getTransactionForFulfilmentCheck(order.txRef || order.orderRef);
  const eligibility = getOrderEligibilityFlags(order.trackingStage);
  const now = new Date().toISOString();

  const request: ReturnCancellationRequestRecord = {
    id: `REQ-${Date.now()}-${Math.floor(Math.random() * 999)}`,
    orderRef: order.orderRef,
    txRef: order.txRef,
    userId: params.userId,
    customerEmail: params.customerEmail,
    type: params.type,
    status: "pending_review",
    reason,
    supportingDetails: String(params.supportingDetails || "").trim().slice(0, 800),
    stageAtSubmission: order.trackingStage,
    postDispatchNotice:
      params.type === "cancellation" && eligibility.isPostDispatch
        ? "Submitted after dispatch. Cancellation cannot be guaranteed; Admin will review return/recall options with the supplier."
        : undefined,
    requestedRefundUsd: tx?.totalUsd,
    refundStatus: "not_applicable",
    createdAt: now,
    updatedAt: now,
  };

  supplierLedger.returnRequests.unshift(request);
  if (params.type !== "cancellation" || eligibility.isPostDispatch) {
    order.trackingStage = "return_requested";
    order.updatedAt = now;
    order.timeline.push({
      id: `EVT-${Date.now()}-req`,
      timestamp: now,
      stage: "return_requested",
      actor: params.customerEmail,
      detail: `Customer submitted ${params.type.replace(/_/g, " ")} request (${request.id}).`,
    });
  }
  saveSupplierLedger();

  void queueOrderNotification({
    order,
    event: "physical_return_updated",
    dedupeKey: `${order.orderRef}:req_created:${request.id}`,
    detailNote: `Request ${request.id} (${params.type.replace(/_/g, " ")}) received and pending admin review.`,
  });

  if (order.supplierId && order.supplierName) {
    recordSyncLog({
      supplierId: order.supplierId,
      supplierName: order.supplierName,
      action: "return_request",
      outcome: "success",
      detail: `New ${params.type} request ${request.id} opened for ${order.orderRef}.`,
    });
  }

  return { ok: true, request };
}

export function listOrderRequests(orderRef?: string): ReturnCancellationRequestRecord[] {
  if (!orderRef) return supplierLedger.returnRequests;
  return supplierLedger.returnRequests.filter((r) => r.orderRef === orderRef || r.txRef === orderRef);
}

export async function decideOrderRequest(params: {
  requestId: string;
  decision: "approve" | "reject";
  adminEmail: string;
  adminNote?: string;
  supplierDisputeRef?: string;
  initiateRefund?: boolean;
  refundAmount?: number;
  markReturned?: boolean;
}): Promise<{
  ok: boolean;
  statusCode: number;
  request?: ReturnCancellationRequestRecord;
  order?: PhysicalOrderFulfilmentRecord;
  refundOutcome?: { ok: boolean; error?: string; status?: string };
  error?: string;
}> {
  const reqRec = supplierLedger.returnRequests.find((r) => r.id === params.requestId);
  if (!reqRec) {
    return { ok: false, statusCode: 404, error: `Request ${params.requestId} not found.` };
  }
  const order = getCentralOrderTracking(reqRec.orderRef);
  const now = new Date().toISOString();

  reqRec.reviewedBy = params.adminEmail;
  reqRec.reviewedAt = now;
  reqRec.adminNote = String(params.adminNote || "").trim().slice(0, 400) || undefined;
  if (params.supplierDisputeRef) {
    reqRec.supplierDisputeRef = String(params.supplierDisputeRef).trim().slice(0, 80);
  }
  reqRec.updatedAt = now;

  if (params.decision === "reject") {
    reqRec.status = "rejected";
    saveSupplierLedger();
    if (order) {
      order.timeline.push({
        id: `EVT-${Date.now()}-rej`,
        timestamp: now,
        stage: order.trackingStage,
        actor: params.adminEmail,
        detail: `Request ${reqRec.id} rejected: ${reqRec.adminNote || "Does not meet eligibility policy."}`,
      });
      saveSupplierLedger();
      void queueOrderNotification({
        order,
        event: "physical_return_updated",
        dedupeKey: `${order.orderRef}:req_rejected:${reqRec.id}`,
        detailNote: `Your request ${reqRec.id} was rejected. ${reqRec.adminNote || ""}`.trim(),
      });
    }
    return { ok: true, statusCode: 200, request: reqRec, order };
  }

  // Approve decision
  reqRec.status = "approved";
  let refundOutcome: { ok: boolean; error?: string; status?: string } | undefined;

  if (order) {
    if (reqRec.type === "cancellation" && !POST_DISPATCH_STAGES.includes(order.trackingStage)) {
      order.trackingStage = "cancelled";
      order.cancelledAt = now;
    } else if (params.markReturned) {
      order.trackingStage = "returned";
    }
    order.updatedAt = now;
    order.timeline.push({
      id: `EVT-${Date.now()}-app`,
      timestamp: now,
      stage: order.trackingStage,
      actor: params.adminEmail,
      detail: `Request ${reqRec.id} approved by Super Admin.${reqRec.adminNote ? ` Note: ${reqRec.adminNote}` : ""}`,
    });
  }

  if (params.initiateRefund) {
    reqRec.refundStatus = "pending";
    reqRec.status = "refund_initiated";
    if (order) {
      order.trackingStage = "refund_processing";
      order.timeline.push({
        id: `EVT-${Date.now()}-rproc`,
        timestamp: now,
        stage: "refund_processing",
        actor: params.adminEmail,
        detail: `Refund initiated for request ${reqRec.id}.`,
      });
    }
    saveSupplierLedger();

    const refRes = await refundPaymentTransaction({
      txRef: reqRec.txRef,
      adminEmail: params.adminEmail,
      reason: `Approved ${reqRec.type} (${reqRec.id}): ${reqRec.reason}`,
      amount: params.refundAmount,
    });

    if (refRes.ok && refRes.transaction) {
      reqRec.refundRef = refRes.refundEntry?.refundRef || refRes.transaction.refundRef;
      reqRec.refundStatus = refRes.isFullRefund ? "refunded" : "partially_refunded";
      reqRec.approvedRefundUsd = refRes.refundEntry?.amountUsd || reqRec.requestedRefundUsd;
      reqRec.status = "completed";
      if (order) {
        order.refundedAmountUsd = refRes.transaction.refundedAmountUsd || order.refundedAmountUsd;
        if (refRes.isFullRefund) {
          order.trackingStage = "refunded";
        }
        order.timeline.push({
          id: `EVT-${Date.now()}-refok`,
          timestamp: new Date().toISOString(),
          stage: refRes.isFullRefund ? "refunded" : "refund_processing",
          actor: "payment-verifier",
          detail: `Refund synchronized (${refRes.isFullRefund ? "full" : "partial"}, Ref: ${reqRec.refundRef || "recorded"}).`,
        });
        void queueOrderNotification({
          order,
          event: "physical_refund_updated",
          dedupeKey: `${order.orderRef}:refund:${reqRec.id}:${reqRec.refundStatus}`,
          detailNote: `Refund ${reqRec.refundStatus?.replace(/_/g, " ")} (Ref: ${reqRec.refundRef || "recorded"}).`,
        });
      }
      refundOutcome = { ok: true, status: reqRec.refundStatus };
    } else {
      reqRec.refundStatus = "failed";
      recordFailedJob({
        jobType: "refund_sync",
        orderRef: reqRec.orderRef,
        error: refRes.error || "Refund transaction failed.",
        retryable: true,
        attempts: 1,
      });
      refundOutcome = { ok: false, error: refRes.error };
    }
  } else if (order) {
    void queueOrderNotification({
      order,
      event: order.trackingStage === "cancelled" ? "physical_order_cancelled" : "physical_return_updated",
      dedupeKey: `${order.orderRef}:req_approved:${reqRec.id}`,
      detailNote: `Request ${reqRec.id} approved by OGS Market.`,
    });
  }

  saveSupplierLedger();
  return { ok: true, statusCode: 200, request: reqRec, order, refundOutcome };
}

export function runPhysicalFulfilmentReconciliation(adminEmail: string) {
  const paidTxList = listVerifiedPaidTransactions();
  const physicalPaid = paidTxList.filter((tx) => tx.fulfilment.hasPhysical);

  const missingFulfilmentOrders = physicalPaid
    .filter((tx) => !supplierLedger.fulfilmentOrders.some((o) => o.txRef === tx.txRef || o.orderRef === tx.orderRef))
    .map((tx) => ({ orderRef: tx.orderRef, txRef: tx.txRef, status: tx.status }));

  const awaitingSubmission = supplierLedger.fulfilmentOrders.filter(
    (o) => o.trackingStage === "awaiting_supplier_submission" || o.trackingStage === "payment_confirmed",
  );
  const failedSubmissions = supplierLedger.fulfilmentOrders.filter((o) => o.trackingStage === "failed_fulfilment");
  const delayedOrders = supplierLedger.fulfilmentOrders.filter((o) => o.trackingStage === "processing_delayed");
  const failedDeliveries = supplierLedger.fulfilmentOrders.filter((o) => o.trackingStage === "delivery_failed");
  const unconfirmedDelivered = supplierLedger.fulfilmentOrders.filter(
    (o) => o.trackingStage === "delivered" && !o.deliveryConfirmedBy,
  );
  const refundMismatches = supplierLedger.fulfilmentOrders
    .filter((o) => {
      const tx = getTransactionForFulfilmentCheck(o.txRef);
      return tx && tx.status === "refunded" && o.trackingStage !== "refunded";
    })
    .map((o) => ({ orderRef: o.orderRef, txRef: o.txRef, trackingStage: o.trackingStage }));

  return {
    checkedAt: new Date().toISOString(),
    checkedBy: adminEmail,
    totalPaidPhysicalTransactions: physicalPaid.length,
    totalTrackedOrders: supplierLedger.fulfilmentOrders.length,
    missingFulfilmentCount: missingFulfilmentOrders.length,
    missingFulfilmentOrders,
    awaitingSubmissionCount: awaitingSubmission.length,
    failedSubmissionCount: failedSubmissions.length,
    delayedCount: delayedOrders.length,
    failedDeliveryCount: failedDeliveries.length,
    unconfirmedDeliveredCount: unconfirmedDelivered.length,
    refundMismatchCount: refundMismatches.length,
    refundMismatches,
    pendingReturnRequestsCount: supplierLedger.returnRequests.filter((r) => r.status === "pending_review").length,
    openFailedJobsCount: supplierLedger.failedJobs.filter((j) => !j.resolved).length,
    healthy:
      missingFulfilmentOrders.length === 0 &&
      failedSubmissions.length === 0 &&
      unconfirmedDelivered.length === 0 &&
      refundMismatches.length === 0,
  };
}

export function getAdminShippingOverview(filters?: {
  status?: string;
  market?: string;
  search?: string;
}) {
  let orders = [...supplierLedger.fulfilmentOrders];
  if (filters?.status && filters.status !== "all") {
    orders = orders.filter((o) => o.trackingStage === filters.status);
  }
  if (filters?.market && filters.market !== "all") {
    orders = orders.filter((o) => o.marketCode === filters.market);
  }
  if (filters?.search && filters.search.trim()) {
    const q = filters.search.trim().toLowerCase();
    orders = orders.filter((o) =>
      `${o.orderRef} ${o.txRef} ${o.customerEmail} ${o.trackingNumber || ""} ${o.supplierOrderRef || ""} ${o.carrierName || ""}`
        .toLowerCase()
        .includes(q),
    );
  }

  const all = supplierLedger.fulfilmentOrders;
  const counts = {
    all: all.length,
    awaitingSubmission: all.filter((o) => o.trackingStage === "awaiting_supplier_submission" || o.trackingStage === "payment_confirmed").length,
    processing: all.filter((o) => ["order_submitted", "supplier_accepted", "processing"].includes(o.trackingStage)).length,
    dispatched: all.filter((o) => ["shipped", "in_transit", "customs_processing", "out_for_delivery"].includes(o.trackingStage)).length,
    delayed: all.filter((o) => o.trackingStage === "processing_delayed").length,
    failedDelivery: all.filter((o) => o.trackingStage === "delivery_failed" || o.trackingStage === "failed_fulfilment").length,
    delivered: all.filter((o) => o.trackingStage === "delivered").length,
    returns: supplierLedger.returnRequests.filter((r) => r.status === "pending_review").length,
  };

  return {
    counts,
    orders,
    carriers: getCarrierIntegrationsStatus(),
    supplierHealth: getSupplierHealthSummary(),
    suppliers: supplierLedger.suppliers.map(toPublicSupplier),
    returnRequests: supplierLedger.returnRequests.slice(0, 100),
    failedJobs: supplierLedger.failedJobs.slice(0, 100),
    notificationLogs: supplierLedger.notificationLogs.slice(0, 120),
    reconciliation: runPhysicalFulfilmentReconciliation("system-overview"),
  };
}

