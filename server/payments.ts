import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  claimDurableWebhookEventKey,
  getDurableBackendStatus,
  isDurableFirestoreReady,
  loadDurableStoreSnapshot,
  registerDurableHydrator,
  scheduleDurableStoreSave,
  SERVER_COLLECTIONS,
  setDurableDoc,
  syncAuthoritativeOrderToFirestore,
  verifyDurableDatabaseAvailable,
} from "./firebaseDurable.ts";
import {
  atomicTransitionPaymentSettlement,
  claimOrderIdempotencyAtomically,
  isEphemeralTmpAllowed,
} from "./durableCoordinator.ts";

export type CurrencyCode = "USD" | "NGN" | "GBP" | "CAD" | "GHS";
export type PaymentProviderId = "flutterwave";
export type HistoricalPaymentProviderId = PaymentProviderId | "paystack" | "stripe" | "paypal";
export type PaymentStatus =
  | "pending"
  | "processing"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "refunded"
  | "partially_refunded"
  | "currency_mismatch";

export type FulfilmentState =
  | "locked_unpaid"
  | "awaiting_supplier_fulfilment"
  | "digital_unlocked"
  | "awaiting_subscription_activation"
  | "fulfilled"
  | "cancelled"
  | "refunded";

export interface CurrencyRateConfig {
  code: CurrencyCode;
  symbol: string;
  rateFromUsd: number;
  country: string;
  decimals: number;
}

export const CURRENCY_RATES: Record<CurrencyCode, CurrencyRateConfig> = {
  USD: { code: "USD", symbol: "$", rateFromUsd: 1, country: "United States", decimals: 2 },
  NGN: { code: "NGN", symbol: "₦", rateFromUsd: 1620, country: "Nigeria", decimals: 0 },
  GBP: { code: "GBP", symbol: "£", rateFromUsd: 0.79, country: "United Kingdom", decimals: 2 },
  // Historical read-only entries retained solely so legacy CAD/GHS records remain readable.
  CAD: { code: "CAD", symbol: "CA$", rateFromUsd: 1.38, country: "Canada (Historical)", decimals: 2 },
  GHS: { code: "GHS", symbol: "GH₵", rateFromUsd: 15.4, country: "Ghana (Historical)", decimals: 2 },
};

export interface ProviderEvaluation {
  id: PaymentProviderId;
  name: string;
  priority: "initial_candidate" | "awaiting_merchant_approval";
  nigeriaBusinessEligible: boolean;
  eligibilitySummary: string;
  merchantOnboardingRequirements: string[];
  eligibleCountries: string[];
  supportedTransactionCurrencies: CurrencyCode[];
  settlementCurrencies: CurrencyCode[];
  settlementNotes: string;
  paymentMethods: string[];
  paymentOptionsByCurrency?: Record<string, string>;
  supportsRefunds: boolean;
  supportsRecurring: boolean;
  webhookSignatureHeader: string;
  requiredEnvVars: string[];
  credentialsConfigured: boolean;
  testModeAvailable: boolean;
  liveModeAllowed: boolean;
  enabledInTestMode: boolean;
  status: "test_mode_ready" | "awaiting_merchant_approval" | "disabled";
}

export interface CurrencyQuote {
  displayCurrency: CurrencyCode;
  displayAmount: number;
  displayRateFromUsd: number;
  transactionCurrency: CurrencyCode;
  transactionAmount: number;
  transactionRateFromUsd: number;
  settlementCurrency: CurrencyCode;
  settlementAmount: number;
  exchangeRateDisplayToTransaction: number;
  fxRateSource: "independent_admin_price" | "static_reference_sandbox" | "server_fx_fallback";
  fxRateDisclaimer: string;
  fxDisclosure: string;
  autoConverted?: boolean;
}

export interface RefundRecordEntry {
  refundRef: string;
  amountUsd: number;
  transactionAmount: number;
  currency: CurrencyCode;
  providerId: HistoricalPaymentProviderId;
  providerRefundId?: string;
  mode: "provider_sandbox" | "test_sandbox_harness";
  status: "confirmed" | "sandbox_simulated";
  reason: string;
  approvedBy: string;
  createdAt: string;
}

export interface OrderFulfilmentBreakdown {
  hasPhysical: boolean;
  hasDigital: boolean;
  hasSubscription: boolean;
  overallState: FulfilmentState;
  physicalQueueStatus: "locked_unpaid" | "awaiting_supplier_fulfilment" | "none" | "cancelled" | "refunded";
  digitalUnlockStatus: "locked_unpaid" | "digital_unlocked" | "none" | "revoked";
  subscriptionQueueStatus: "locked_unpaid" | "awaiting_activation" | "none" | "cancelled";
  fulfilmentDispatchedCount: number;
  lastFulfilmentAt?: string;
}

export interface PaymentTransactionRecord {
  txRef: string;
  idempotencyKey: string;
  orderRef: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  countryCode: CurrencyCode;
  providerId: HistoricalPaymentProviderId;
  providerName: string;
  mode: "provider_sandbox" | "test_sandbox_harness";
  status: PaymentStatus;
  verifiedByServer: boolean;
  verifiedVia?: "paystack_verify_api" | "flutterwave_verify_api" | "webhook_verified" | "test_sandbox_harness";
  webhookReceivedAt?: string;
  verifiedAt?: string;
  providerReference?: string;
  authorizationUrl?: string;
  subtotalUsd: number;
  shippingUsd: number;
  discountUsd: number;
  taxUsd: number;
  totalUsd: number;
  quote: CurrencyQuote;
  itemTitles: string[];
  divisions: string[];
  digitalItems?: { productId?: string; title?: string; qty?: number }[];
  subscriptionItems?: { productId?: string; title?: string; qty?: number; activationEmail?: string }[];
  shippingMethod: string;
  shippingAddressSummary: string;
  fulfilment: OrderFulfilmentBreakdown;
  failureReason?: string;
  refundRef?: string;
  refundedAt?: string;
  refundApprovedBy?: string;
  refundedAmountUsd?: number;
  refundedTransactionAmount?: number;
  refundHistory?: RefundRecordEntry[];
  orderSyncState?: "pending" | "synced" | "sync_failed";
  orderSyncError?: string;
  orderSyncAttempts?: number;
  lastOrderSyncAttemptAt?: string;
  createdAt: string;
  updatedAt: string;
  expiresAt?: string;
}

export type PaymentDisputeStatus = "open" | "under_review" | "evidence_submitted" | "won" | "lost" | "closed";

export interface PaymentDisputeRecord {
  disputeId: string;
  txRef: string;
  orderRef: string;
  providerId: HistoricalPaymentProviderId;
  providerDisputeId?: string;
  customerEmail: string;
  amountUsd: number;
  transactionAmount: number;
  currency: CurrencyCode;
  type: "chargeback" | "inquiry" | "fraud_alert" | "payment_dispute";
  status: PaymentDisputeStatus;
  reason: string;
  evidenceSummary?: string;
  resolutionNote?: string;
  source: "webhook" | "admin_manual";
  dueAt?: string;
  createdAt: string;
  updatedAt: string;
  resolvedBy?: string;
  resolvedAt?: string;
}

export interface WebhookLogEntry {
  id: string;
  timestamp: string;
  providerId: HistoricalPaymentProviderId;
  eventId: string;
  eventType: string;
  txRef: string;
  signatureValid: boolean;
  duplicate: boolean;
  outcome: "processed" | "duplicate_ignored" | "rejected_invalid_signature" | "unmatched_tx";
  detail: string;
}

export interface PaymentAuditEntry {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  txRef: string;
  providerId: HistoricalPaymentProviderId;
  outcome: string;
  detail: string;
}

export interface PersistedPaymentLedger {
  transactions: PaymentTransactionRecord[];
  disputes: PaymentDisputeRecord[];
  processedEventKeys: string[];
  webhookLogs: WebhookLogEntry[];
  auditLogs: PaymentAuditEntry[];
  providerTestToggles: Record<PaymentProviderId, boolean>;
}

const LEDGER_FILE = path.join(os.tmpdir(), "ogs-market-payment-ledger-v1.json");
const EPHEMERAL_DEV_SANDBOX_SECRET = crypto.randomBytes(32).toString("hex");
const FALLBACK_SANDBOX_SECRET =
  (process.env.PAYMENT_SANDBOX_SIGNING_SECRET || "").trim().length >= 16
    ? (process.env.PAYMENT_SANDBOX_SIGNING_SECRET || "").trim()
    : EPHEMERAL_DEV_SANDBOX_SECRET;

function getRawLedger(): PersistedPaymentLedger {
  try {
    if (fs.existsSync(LEDGER_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LEDGER_FILE, "utf8")) as Partial<PersistedPaymentLedger>;
      return {
        transactions: Array.isArray(parsed.transactions) ? parsed.transactions : [],
        disputes: Array.isArray(parsed.disputes) ? parsed.disputes : [],
        processedEventKeys: Array.isArray(parsed.processedEventKeys) ? parsed.processedEventKeys : [],
        webhookLogs: Array.isArray(parsed.webhookLogs) ? parsed.webhookLogs : [],
        auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
        providerTestToggles: {
          flutterwave: parsed.providerTestToggles?.flutterwave ?? true,
        },
      };
    }
  } catch {
    // Initialize fresh ledger if corrupted
  }
  return {
    transactions: [],
    disputes: [],
    processedEventKeys: [],
    webhookLogs: [],
    auditLogs: [],
    providerTestToggles: {
      flutterwave: true,
    },
  };
}

const ledger: PersistedPaymentLedger = getRawLedger();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<PersistedPaymentLedger>>("payments_ledger");
  if (!snap) return;
  if (Array.isArray(snap.transactions)) ledger.transactions = snap.transactions;
  if (Array.isArray(snap.disputes)) ledger.disputes = snap.disputes;
  if (Array.isArray(snap.processedEventKeys)) ledger.processedEventKeys = snap.processedEventKeys;
  if (Array.isArray(snap.webhookLogs)) ledger.webhookLogs = snap.webhookLogs;
  if (Array.isArray(snap.auditLogs)) ledger.auditLogs = snap.auditLogs;
  if (snap.providerTestToggles && typeof snap.providerTestToggles.flutterwave === "boolean") {
    ledger.providerTestToggles.flutterwave = snap.providerTestToggles.flutterwave;
  }
});

function persistTxDoc(tx: PaymentTransactionRecord) {
  if (!isDurableFirestoreReady()) return;
  void setDurableDoc(SERVER_COLLECTIONS.paymentTransactions, tx.txRef, tx as unknown as Record<string, unknown>);
}

function persistWebhookLogDoc(entry: WebhookLogEntry) {
  if (!isDurableFirestoreReady()) return;
  void setDurableDoc(SERVER_COLLECTIONS.webhookLogs, entry.id, entry as unknown as Record<string, unknown>);
}

function persistDisputeDoc(dispute: PaymentDisputeRecord) {
  if (!isDurableFirestoreReady()) return;
  void setDurableDoc(SERVER_COLLECTIONS.paymentDisputes, dispute.disputeId, dispute as unknown as Record<string, unknown>);
}

function mapPaymentToOrderStatus(tx: PaymentTransactionRecord): { status: string; trackingStage: string } {
  if (tx.status === "refunded") return { status: "refunded", trackingStage: "Refunded" };
  if (tx.status === "partially_refunded") return { status: "confirmed", trackingStage: "Partially Refunded" };
  if (tx.status === "cancelled") return { status: "cancelled", trackingStage: "Cancelled" };
  if (tx.status === "failed" || tx.status === "currency_mismatch") {
    return { status: "pending_payment", trackingStage: "Payment Failed" };
  }
  if (tx.status === "succeeded" && tx.verifiedByServer) {
    if (tx.fulfilment.overallState === "digital_unlocked") {
      return { status: "delivered", trackingStage: "Digital Access Unlocked" };
    }
    if (tx.fulfilment.overallState === "awaiting_subscription_activation") {
      return { status: "confirmed", trackingStage: "Awaiting Subscription Activation" };
    }
    return { status: "confirmed", trackingStage: "Order Confirmed — Preparing Fulfilment" };
  }
  return { status: "pending_payment", trackingStage: "Awaiting Payment Verification" };
}

function syncOrderFromPaymentTx(tx: PaymentTransactionRecord) {
  if (!isDurableFirestoreReady()) return;
  const mapped = mapPaymentToOrderStatus(tx);
  void syncAuthoritativeOrderToFirestore({
    orderRef: tx.orderRef,
    userId: tx.userId,
    customerName: tx.customerName,
    customerEmail: tx.customerEmail,
    countryCode: tx.countryCode,
    gatewayCurrency: tx.quote.transactionCurrency,
    subtotalUsd: tx.subtotalUsd,
    shippingUsd: tx.shippingUsd,
    discountUsd: tx.discountUsd,
    taxUsd: tx.taxUsd,
    totalUsd: tx.totalUsd,
    status: mapped.status,
    paymentStatus: tx.status,
    paymentProvider: tx.providerId,
    transactionRef: tx.txRef,
    displayCurrency: tx.quote.displayCurrency,
    transactionCurrency: tx.quote.transactionCurrency,
    transactionAmount: tx.quote.transactionAmount,
    settlementCurrency: tx.quote.settlementCurrency,
    fulfilmentState: tx.fulfilment.overallState,
    trackingStage: mapped.trackingStage,
    shippingAddressSummary: tx.shippingAddressSummary,
    itemTitles: tx.itemTitles,
    divisions: tx.divisions,
    createdAt: tx.createdAt,
  }).then((ok) => {
    tx.orderSyncAttempts = (tx.orderSyncAttempts || 0) + 1;
    tx.lastOrderSyncAttemptAt = new Date().toISOString();
    tx.orderSyncState = ok ? "synced" : "sync_failed";
    if (!ok) tx.orderSyncError = "Durable Firestore order sync failed.";
  });
}

function saveLedger() {
  try {
    if (ledger.transactions.length > 500) ledger.transactions.length = 500;
    if (ledger.disputes.length > 300) ledger.disputes.length = 300;
    if (ledger.processedEventKeys.length > 1000) ledger.processedEventKeys.length = 1000;
    if (ledger.webhookLogs.length > 250) ledger.webhookLogs.length = 250;
    if (ledger.auditLogs.length > 400) ledger.auditLogs.length = 400;
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("payments_ledger", ledger);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[payments] Refusing ephemeral /tmp write in production because durable Firestore is unavailable.");
      return;
    }
    fs.writeFileSync(LEDGER_FILE, JSON.stringify(ledger, null, 2), { encoding: "utf8", mode: 0o600 });
  } catch {
    // Best-effort tmp persistence only in local non-production sandbox
  }
}

function appendAudit(
  actor: string,
  action: string,
  txRef: string,
  providerId: HistoricalPaymentProviderId,
  outcome: string,
  detail: string,
) {
  const entry: PaymentAuditEntry = {
    id: `AUD-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
    timestamp: new Date().toISOString(),
    actor: actor.slice(0, 120),
    action,
    txRef,
    providerId,
    outcome,
    detail: detail.slice(0, 320),
  };
  ledger.auditLogs.unshift(entry);
  if (isDurableFirestoreReady()) {
    void setDurableDoc(SERVER_COLLECTIONS.paymentAuditLogs, entry.id, entry as unknown as Record<string, unknown>);
  }
  saveLedger();
}

export function getPaymentEnvironmentMode(): "test" {
  // Explicitly lock system to test mode unless live keys + explicit approval are provisioned.
  return "test";
}

function isPlaceholderValue(val: string): boolean {
  const upper = val.trim().toUpperCase();
  if (!upper) return true;
  if (
    upper.startsWith("MY_") ||
    upper.startsWith("YOUR_") ||
    upper.startsWith("REPLACE_") ||
    upper.startsWith("CHANGE_ME") ||
    upper.startsWith("CHANGEME") ||
    upper.startsWith("TODO") ||
    upper.startsWith("EXAMPLE") ||
    upper.startsWith("<") ||
    upper.includes("PLACEHOLDER") ||
    upper === "NULL" ||
    upper === "UNDEFINED"
  ) {
    return true;
  }
  return false;
}

function hasKey(envName: string): boolean {
  const val = (process.env[envName] || "").trim();
  return val.length > 6 && !isPlaceholderValue(val);
}

const ALL_FLW_ELIGIBLE_CURRENCIES: CurrencyCode[] = ["NGN", "USD", "GBP"];

export const FLW_PAYMENT_OPTIONS_BY_CURRENCY: Record<"NGN" | "USD" | "GBP", string> = {
  NGN: "card,banktransfer,ussd,account,internetbanking,opay,nqr",
  USD: "card,account",
  GBP: "card,account",
};

export function getFlutterwavePaymentOptionsForCurrency(currency: CurrencyCode): string {
  if (currency === "NGN" || currency === "USD" || currency === "GBP") {
    return FLW_PAYMENT_OPTIONS_BY_CURRENCY[currency];
  }
  return "card,account";
}

export type PaymentFetchLike = (url: string, init?: RequestInit) => Promise<Response>;
const DEFAULT_FLW_TIMEOUT_MS = 10_000;

function sanitizeProviderErrorMessage(raw: unknown, fallback: string): string {
  const text = String(raw || "").replace(/[\r\n\t]+/g, " ").trim();
  if (!text) return fallback;
  return text
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "Bearer [REDACTED]")
    .replace(/FLW(?:SECK|PUBK)(?:_TEST)?-[A-Za-z0-9_\-]+/gi, "[REDACTED_FLW_KEY]")
    .replace(/\b(?:sk|pk|whsec)_[A-Za-z0-9_\-]{10,}\b/gi, "[REDACTED_KEY]")
    .slice(0, 240);
}

async function fetchFlutterwaveWithTimeout(
  url: string,
  init: RequestInit,
  options?: { fetchImpl?: PaymentFetchLike; timeoutMs?: number },
): Promise<{ response: Response } | { error: string; isTimeout: boolean }> {
  const fetchFn: PaymentFetchLike = options?.fetchImpl || fetch;
  const timeoutMs = Math.max(25, Math.min(25_000, options?.timeoutMs ?? DEFAULT_FLW_TIMEOUT_MS));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(url, {
      ...init,
      redirect: "error",
      signal: controller.signal,
    });
    return { response };
  } catch (err: unknown) {
    const isTimeout = err instanceof Error && err.name === "AbortError";
    const msg = isTimeout
      ? `Flutterwave request timed out after ${timeoutMs}ms.`
      : sanitizeProviderErrorMessage(err instanceof Error ? err.message : "Network error", "Network error reaching Flutterwave API.");
    return { error: msg, isTimeout };
  } finally {
    clearTimeout(timer);
  }
}

export function isFlutterwaveCurrenciesExplicitlyConfigured(): boolean {
  const raw = (process.env.FLW_ENABLED_CURRENCIES || "").trim();
  return raw.length > 0 && !isPlaceholderValue(raw);
}

export function getEnabledFlutterwaveCurrencies(): CurrencyCode[] {
  // Strictly enforce the 3 approved OGS Market currencies in test mode so a missing
  // or stuck FLW_ENABLED_CURRENCIES secret (e.g. legacy "USD, GBP, CAD, GHS") can never
  // disable NGN or re-enable retired currencies. Live mode remains separately gated by
  // getVerifiedLiveFlutterwaveCurrencies() + FLW_MERCHANT_VERIFIED=true.
  return [...ALL_FLW_ELIGIBLE_CURRENCIES];
}

export function getVerifiedLiveFlutterwaveCurrencies(): CurrencyCode[] {
  // Never auto-enable currencies for live payments without explicit merchant verification.
  if ((process.env.FLW_MERCHANT_VERIFIED || "").trim().toLowerCase() !== "true") {
    return [];
  }
  const raw = (process.env.FLW_VERIFIED_LIVE_CURRENCIES || "").trim();
  if (!raw || isPlaceholderValue(raw)) return [];
  const parsed = raw
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter((c): c is CurrencyCode => ALL_FLW_ELIGIBLE_CURRENCIES.includes(c as CurrencyCode));
  return Array.from(new Set(parsed));
}

function classifyCredentialState(
  envName: string,
  expectedTestPrefix: string,
  expectedLivePrefix?: string,
): "missing" | "placeholder" | "test_key_configured" | "live_key_configured_blocked_in_test" | "configured_unrecognized_prefix" {
  const raw = (process.env[envName] || "").trim();
  if (!raw) return "missing";
  if (isPlaceholderValue(raw)) return "placeholder";
  if (raw.startsWith(expectedTestPrefix)) return "test_key_configured";
  if (expectedLivePrefix && raw.startsWith(expectedLivePrefix)) {
    return "live_key_configured_blocked_in_test";
  }
  return "configured_unrecognized_prefix";
}

function isEnvTrue(envName: string): boolean {
  return (process.env[envName] || "").trim().toLowerCase() === "true";
}

/**
 * Enforces strict separation between Flutterwave Test and Live credentials.
 * - In "test" mode: ONLY FLWPUBK_TEST / FLWSECK_TEST keys are permitted; live keys are blocked.
 * - In "live" mode (reserved for future owner-approved cutover): ONLY FLWPUBK- / FLWSECK- live keys are permitted; test keys are blocked.
 */
export function validateFlutterwaveKeyForMode(
  kind: "public" | "secret",
  targetMode: "test" | "live" = getPaymentEnvironmentMode(),
): { ok: boolean; state: "missing" | "placeholder" | "valid" | "wrong_environment" | "unrecognized_prefix"; reason?: string } {
  const envName = kind === "public" ? "FLW_PUBLIC_KEY" : "FLW_SECRET_KEY";
  const testPrefix = kind === "public" ? "FLWPUBK_TEST" : "FLWSECK_TEST";
  const livePrefix = kind === "public" ? "FLWPUBK-" : "FLWSECK-";
  const state = classifyCredentialState(envName, testPrefix, livePrefix);

  if (state === "missing") return { ok: false, state: "missing", reason: `${envName} is not configured.` };
  if (state === "placeholder") return { ok: false, state: "placeholder", reason: `${envName} contains a placeholder value.` };
  if (state === "configured_unrecognized_prefix") {
    return { ok: false, state: "unrecognized_prefix", reason: `${envName} does not match expected Flutterwave prefix (${testPrefix} or ${livePrefix}).` };
  }
  if (targetMode === "test" && state === "live_key_configured_blocked_in_test") {
    return { ok: false, state: "wrong_environment", reason: `Live ${envName} blocked while payment mode is locked to TEST.` };
  }
  if (targetMode === "live" && state === "test_key_configured") {
    return { ok: false, state: "wrong_environment", reason: `Test ${envName} (${testPrefix}) cannot be used in LIVE mode.` };
  }
  return { ok: true, state: "valid" };
}

/**
 * Returns the Flutterwave Public Key ONLY when it matches the active environment mode.
 * Secret keys and webhook hashes are never returned by this helper.
 */
export function getActiveFlutterwavePublicKey(): string | null {
  const mode = getPaymentEnvironmentMode();
  const check = validateFlutterwaveKeyForMode("public", mode);
  if (!check.ok) return null;
  return (process.env.FLW_PUBLIC_KEY || "").trim() || null;
}

export type ReadinessStatusLabel = "READY" | "BLOCKED" | "PENDING" | "NOT TESTED";

export interface CredentialConfigCheckItem {
  envName: string;
  requiredForLive: boolean;
  configured: boolean;
  formatValid: boolean;
  status: ReadinessStatusLabel;
  detail: string;
}

export interface MerchantVerificationChecklistItem {
  id: string;
  label: string;
  status: ReadinessStatusLabel;
  evidence: string;
  actionRequired: string;
}

export interface FirebaseDeploymentReadinessSummary {
  projectId: string;
  databaseId: string;
  status: ReadinessStatusLabel;
  firestoreRulesOrderCreateLocked: boolean;
  firestoreRulesClientPaymentSyncOpen: boolean;
  storageRulesDefaultDeny: boolean;
  durableLedgerConfigured: boolean;
  durableLedgerLabel: "Durable ledger: READY" | "Durable ledger: BLOCKED";
  storageReady: boolean;
  autoDeployEnabled: false;
  pendingBlockers: string[];
  approvalCommands: string[];
}

export interface CurrencyEligibilityDetail {
  currency: CurrencyCode;
  country: string;
  codeSupported: boolean;
  gatewayGenerallySupported: boolean;
  testEnabled: boolean;
  merchantAccountEnabled: boolean;
  liveVerified: boolean;
  settlementVerified: boolean;
  status: "live_verified" | "test_enabled_unverified" | "blocked_unverified" | "blocked_disabled" | "not_applicable";
  note: string;
}

export interface GatewayMerchantReadiness {
  id: PaymentProviderId;
  name: string;
  role: string;
  eligibleCountries: string[];
  mode: "test";
  readinessStatus: "blocked_for_live" | "ready_for_live";
  statusLabel: ReadinessStatusLabel;
  testAdapterEnabled: boolean;
  credentialState:
    | "missing"
    | "placeholder"
    | "test_key_configured"
    | "live_key_configured_blocked_in_test"
    | "configured_unrecognized_prefix";
  credentialChecks: CredentialConfigCheckItem[];
  lastSuccessfulTestAt: string | null;
  lastTestOutcome: string | null;
  lastSandboxApiTestAt: string | null;
  gates: {
    codeImplemented: boolean;
    credentialsConfigured: boolean;
    sandboxTested: boolean;
    harnessOnlyTested: boolean;
    merchantAccountVerified: boolean;
    currencyEnabled: boolean;
    livePaymentTested: boolean;
    settlementVerified: boolean;
  };
  merchantChecklist: MerchantVerificationChecklistItem[];
  currencies: CurrencyEligibilityDetail[];
  webhookStatus: {
    header: string;
    endpointPath: string;
    endpointUrl: string | null;
    httpsConfigured: boolean;
    statusLabel: ReadinessStatusLabel;
    secretConfigured: boolean;
    validProcessedCount: number;
    invalidRejectedCount: number;
    duplicateIgnoredCount: number;
    lastEventAt: string | null;
  };
  refundSupport: {
    supported: boolean;
    requiresProviderKey: boolean;
    liveVerified: boolean;
  };
  missingConfigNames: string[];
  outstandingVerificationRequirements: string[];
  settlementNotes: string;
}

export interface PaymentMerchantReadinessReport {
  checkedAt: string;
  paymentMode: "test";
  configuredPaymentModeEnv: string;
  overallStatus: "blocked_for_live" | "ready_for_live";
  overallStatusLabel: ReadinessStatusLabel;
  livePaymentsAllowed: false;
  betaGateNote: string;
  liveBlockedReasons: string[];
  liveModeApproval: {
    activeMode: "test";
    canActivateLiveNow: boolean;
    requiresStepUpSuperAdmin: true;
    hardLockedInServer: true;
    lastBlockedAttemptAt: string | null;
    lastBlockedAttemptBy: string | null;
  };
  firebaseDeployment: FirebaseDeploymentReadinessSummary;
  retiredGatewaysNote: string;
  gateways: {
    flutterwave: GatewayMerchantReadiness;
  };
}

export function validateCountryGatewayCurrencyRouting(params: {
  countryCode: string;
  providerId: string;
  transactionCurrency: string;
  targetMode?: "test" | "live";
}):
  | { ok: true; countryCode: CurrencyCode; providerId: PaymentProviderId; transactionCurrency: CurrencyCode }
  | {
      ok: false;
      code:
        | "COUNTRY_UNSUPPORTED"
        | "GATEWAY_UNSUPPORTED"
        | "GATEWAY_NOT_ALLOWED_FOR_COUNTRY"
        | "CURRENCY_NOT_ALLOWED_FOR_COUNTRY"
        | "CURRENCY_UNSUPPORTED_FOR_GATEWAY"
        | "MERCHANT_UNVERIFIED_FOR_LIVE"
        | "CURRENCY_UNVERIFIED_FOR_LIVE"
        | "DATABASE_UNAVAILABLE";
      error: string;
    } {
  const country = String(params.countryCode || "").trim().toUpperCase();
  const provider = String(params.providerId || "").trim().toLowerCase();
  const txCurrency = String(params.transactionCurrency || "").trim().toUpperCase();
  const mode = params.targetMode || getPaymentEnvironmentMode();

  if (!ALL_FLW_ELIGIBLE_CURRENCIES.includes(country as CurrencyCode)) {
    return {
      ok: false,
      code: "COUNTRY_UNSUPPORTED",
      error: `Selected country/market (${country || "unknown"}) is not supported for checkout. Active markets are NGN (Nigeria), USD (United States), and GBP (United Kingdom).`,
    };
  }
  if (provider !== "flutterwave") {
    return {
      ok: false,
      code: "GATEWAY_UNSUPPORTED",
      error: "Selected payment gateway is no longer accepted. OGS Market accepts only Flutterwave for all new payments.",
    };
  }
  if (!ALL_FLW_ELIGIBLE_CURRENCIES.includes(txCurrency as CurrencyCode)) {
    return {
      ok: false,
      code: "CURRENCY_UNSUPPORTED_FOR_GATEWAY",
      error: `Currency ${txCurrency || "unknown"} is not supported for new checkouts. Please manually select NGN, USD, or GBP.`,
    };
  }
  const flwCurrencies = getEnabledFlutterwaveCurrencies();
  if (flwCurrencies.length === 0) {
    return {
      ok: false,
      code: "CURRENCY_UNSUPPORTED_FOR_GATEWAY",
      error: "No supported currencies (NGN, USD, GBP) are currently enabled on the Flutterwave configuration.",
    };
  }
  if (!flwCurrencies.includes(txCurrency as CurrencyCode)) {
    return {
      ok: false,
      code: "CURRENCY_UNSUPPORTED_FOR_GATEWAY",
      error: `Currency ${txCurrency || "unknown"} is not enabled on Flutterwave. Available currencies: ${flwCurrencies.join(", ")}. OGS Market never silently converts currencies or switches gateways.`,
    };
  }
  if (mode === "live") {
    const dbStatus = getDurableBackendStatus();
    if (!dbStatus.configured || dbStatus.status !== "READY") {
      return {
        ok: false,
        code: "DATABASE_UNAVAILABLE",
        error: `Live payment processing refused: durable Firestore database is unavailable (${dbStatus.reason}).`,
      };
    }
    if (!isEnvTrue("FLW_MERCHANT_VERIFIED")) {
      return {
        ok: false,
        code: "MERCHANT_UNVERIFIED_FOR_LIVE",
        error: "Flutterwave live payment processing is blocked until the merchant account is verified.",
      };
    }
    const verifiedLiveCurrencies = getVerifiedLiveFlutterwaveCurrencies();
    if (!verifiedLiveCurrencies.includes(txCurrency as CurrencyCode)) {
      return {
        ok: false,
        code: "CURRENCY_UNVERIFIED_FOR_LIVE",
        error: `Currency ${txCurrency} is UNVERIFIED for live acceptance and settlement on this Flutterwave merchant account. Live charge blocked.`,
      };
    }
  }
  return {
    ok: true,
    countryCode: country as CurrencyCode,
    providerId: "flutterwave",
    transactionCurrency: txCurrency as CurrencyCode,
  };
}

function readFirebasePublicIds(): { projectId: string; databaseId: string } {
  const envProject = (process.env.FIREBASE_PROJECT_ID || "").trim();
  const envDb = (process.env.FIRESTORE_DATABASE_ID || "").trim();
  if (envProject && envDb && !isPlaceholderValue(envProject)) {
    return { projectId: envProject, databaseId: envDb };
  }
  try {
    const cfgPath = path.resolve(process.cwd(), "firebase-applet-config.json");
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as {
        projectId?: string;
        firestoreDatabaseId?: string;
      };
      return {
        projectId: envProject && !isPlaceholderValue(envProject) ? envProject : String(parsed.projectId || "unconfigured"),
        databaseId: envDb && !isPlaceholderValue(envDb) ? envDb : String(parsed.firestoreDatabaseId || "unconfigured"),
      };
    }
  } catch {
    // Non-fatal fallback
  }
  return {
    projectId: envProject || "unconfigured",
    databaseId: envDb || "unconfigured",
  };
}

export function getPaymentMerchantReadinessReport(): PaymentMerchantReadinessReport {
  const checkedAt = new Date().toISOString();
  const paymentMode = getPaymentEnvironmentMode();
  const configuredPaymentModeEnv = (process.env.PAYMENT_MODE || "").trim().toLowerCase() || "unset (defaults to test)";
  const canonicalBaseUrl = (process.env.CANONICAL_URL || process.env.APP_URL || "").trim().replace(/\/+$/, "");
  const httpsConfigured = canonicalBaseUrl.startsWith("https://");

  const flwPubState = classifyCredentialState("FLW_PUBLIC_KEY", "FLWPUBK_TEST", "FLWPUBK-");
  const flwCredState = classifyCredentialState("FLW_SECRET_KEY", "FLWSECK_TEST", "FLWSECK-");
  const flwEncConfigured = hasKey("FLW_ENCRYPTION_KEY");
  const flwHashConfigured = hasKey("FLW_SECRET_HASH");
  const flwCurrenciesExplicit = isFlutterwaveCurrenciesExplicitlyConfigured();
  const durableStatus = getDurableBackendStatus();

  const flwTestAudits = ledger.auditLogs.filter((a) => a.providerId === "flutterwave" && a.action === "GATEWAY_TEST");
  const flwSandboxApiAudit = flwTestAudits.find((a) => a.outcome === "connected_sandbox") || null;
  const flwSandboxConnected = Boolean(flwSandboxApiAudit);
  const flwHarnessTested =
    flwTestAudits.some((a) => a.outcome === "harness_only") ||
    ledger.transactions.some((t) => t.providerId === "flutterwave");

  const flwMerchantVerified = isEnvTrue("FLW_MERCHANT_VERIFIED");
  const flwLiveKeyReady = flwCredState === "live_key_configured_blocked_in_test";
  const flwLiveTested = isEnvTrue("FLW_LIVE_PAYMENT_TESTED") && flwLiveKeyReady;
  const flwSettlementVerified = isEnvTrue("FLW_SETTLEMENT_VERIFIED") && flwMerchantVerified;

  const flwTestEnabled = getEnabledFlutterwaveCurrencies();
  const flwLiveVerified = getVerifiedLiveFlutterwaveCurrencies();

  const flwLogs = ledger.webhookLogs.filter((w) => w.providerId === "flutterwave");
  const flwWh = {
    validProcessedCount: flwLogs.filter((w) => w.signatureValid && !w.duplicate).length,
    invalidRejectedCount: flwLogs.filter((w) => !w.signatureValid).length,
    duplicateIgnoredCount: flwLogs.filter((w) => w.duplicate).length,
    lastEventAt: flwLogs[0]?.timestamp || null,
  };

  const flwSecretValid =
    flwCredState === "test_key_configured" || flwCredState === "live_key_configured_blocked_in_test";
  const flwPubValid =
    flwPubState === "test_key_configured" || flwPubState === "live_key_configured_blocked_in_test";

  const flwCredentialChecks: CredentialConfigCheckItem[] = [
    {
      envName: "FLW_PUBLIC_KEY",
      requiredForLive: true,
      configured: flwPubState !== "missing" && flwPubState !== "placeholder",
      formatValid: flwPubValid,
      status: flwPubValid ? "PENDING" : "BLOCKED",
      detail:
        flwPubState === "missing"
          ? "Not set. Required for Flutterwave Inline/Standard checkout (FLWPUBK_TEST-... or FLWPUBK-...)."
          : flwPubState === "placeholder"
            ? "Contains placeholder text only."
            : flwPubState === "test_key_configured"
              ? "Sandbox public key format detected (FLWPUBK_TEST). Live key required for live mode."
              : flwPubState === "live_key_configured_blocked_in_test"
                ? "Live public key format detected (FLWPUBK-); blocked while server is in TEST mode."
                : "Value present but prefix does not match FLWPUBK_TEST or FLWPUBK-.",
    },
    {
      envName: "FLW_SECRET_KEY",
      requiredForLive: true,
      configured: flwCredState !== "missing" && flwCredState !== "placeholder",
      formatValid: flwSecretValid,
      status: flwSecretValid ? "PENDING" : "BLOCKED",
      detail:
        flwCredState === "missing"
          ? "Not set in server secrets. Required for server-side initialization, verification, and refunds."
          : flwCredState === "placeholder"
            ? "Contains placeholder text only."
            : flwCredState === "test_key_configured"
              ? "Sandbox secret key format detected (FLWSECK_TEST). Live key still required for live mode."
              : flwCredState === "live_key_configured_blocked_in_test"
                ? "Live secret key format detected (FLWSECK-); safely blocked while server is in TEST mode."
                : "Value present but prefix does not match FLWSECK_TEST or FLWSECK-.",
    },
    {
      envName: "FLW_SECRET_HASH",
      requiredForLive: true,
      configured: flwHashConfigured,
      formatValid: flwHashConfigured,
      status: flwHashConfigured ? "READY" : "BLOCKED",
      detail: flwHashConfigured
        ? "Webhook signing hash configured (value hidden)."
        : "Missing — required to verify verif-hash (v3) and flutterwave-signature (HMAC-SHA256) webhooks.",
    },
    {
      envName: "FLW_ENCRYPTION_KEY",
      requiredForLive: false,
      configured: flwEncConfigured,
      formatValid: flwEncConfigured,
      status: flwEncConfigured ? "READY" : "PENDING",
      detail: flwEncConfigured
        ? "Optional encryption key configured (only needed for direct card charges)."
        : "Optional — not required for Flutterwave v3 Standard Hosted Checkout.",
    },
    {
      envName: "FLW_ENABLED_CURRENCIES",
      requiredForLive: false,
      configured: true,
      formatValid: true,
      status: "READY",
      detail: flwCurrenciesExplicit
        ? `Test mode strictly enforces NGN, USD, GBP (ignoring env value "${(process.env.FLW_ENABLED_CURRENCIES || "").trim()}" so NGN cannot be disabled by a stale container secret). Live mode remains gated by FLW_VERIFIED_LIVE_CURRENCIES.`
        : "Test mode strictly enforces NGN, USD, GBP (env unset). Live mode remains gated by FLW_VERIFIED_LIVE_CURRENCIES.",
    },
    {
      envName: "FLW_VERIFIED_LIVE_CURRENCIES",
      requiredForLive: true,
      configured: flwLiveVerified.length > 0,
      formatValid: flwLiveVerified.length > 0,
      status: flwLiveVerified.length > 0 ? "READY" : "BLOCKED",
      detail:
        flwLiveVerified.length > 0
          ? `Live-approved currencies: ${flwLiveVerified.join(", ")}.`
          : "Empty or blocked until FLW_MERCHANT_VERIFIED=true and each approved currency is listed.",
    },
    {
      envName: "FLW_MERCHANT_VERIFIED",
      requiredForLive: true,
      configured: flwMerchantVerified,
      formatValid: flwMerchantVerified,
      status: flwMerchantVerified ? "READY" : "PENDING",
      detail: flwMerchantVerified ? "Marked true by owner." : "Unverified — complete Flutterwave merchant compliance.",
    },
    {
      envName: "FLW_LIVE_PAYMENT_TESTED",
      requiredForLive: true,
      configured: isEnvTrue("FLW_LIVE_PAYMENT_TESTED"),
      formatValid: flwLiveTested,
      status: flwLiveTested ? "READY" : "NOT TESTED",
      detail: flwLiveTested
        ? "Controlled live payment test verified."
        : "Not yet tested with an authorized low-value live payment.",
    },
    {
      envName: "FLW_SETTLEMENT_VERIFIED",
      requiredForLive: true,
      configured: isEnvTrue("FLW_SETTLEMENT_VERIFIED"),
      formatValid: flwSettlementVerified,
      status: flwSettlementVerified ? "READY" : "PENDING",
      detail: flwSettlementVerified ? "Settlement payout confirmed." : "Pending bank/FX settlement payout confirmation.",
    },
    {
      envName: "FIREBASE_SERVICE_ACCOUNT_JSON",
      requiredForLive: true,
      configured: durableStatus.configured,
      formatValid: durableStatus.initialized,
      status: durableStatus.configured ? "READY" : "BLOCKED",
      detail: durableStatus.configured
        ? `Durable ledger: READY — Admin SDK connected to Firestore database "${durableStatus.databaseId}" (credentials hidden).`
        : `Durable ledger: BLOCKED — ${durableStatus.reason}`,
    },
  ];

  const flwMissing: string[] = [];
  if (!flwPubValid) flwMissing.push("FLW_PUBLIC_KEY");
  if (!flwSecretValid) flwMissing.push("FLW_SECRET_KEY");
  if (!flwHashConfigured) flwMissing.push("FLW_SECRET_HASH");
  if (!flwMerchantVerified) flwMissing.push("FLW_MERCHANT_VERIFIED");
  if (flwLiveVerified.length === 0) flwMissing.push("FLW_VERIFIED_LIVE_CURRENCIES");
  if (!flwLiveTested) flwMissing.push("FLW_LIVE_PAYMENT_TESTED");
  if (!flwSettlementVerified) flwMissing.push("FLW_SETTLEMENT_VERIFIED");

  const flwCurrencyMeta: Record<CurrencyCode, { country: string; generalNote: string }> = {
    NGN: {
      country: "Nigeria",
      generalNote: "Primary local currency for Nigerian Flutterwave merchant accounts (Card, Bank Transfer, USSD).",
    },
    USD: {
      country: "United States",
      generalNote: "Generally supported by Flutterwave for approved international collection accounts; verify merchant settlement rules.",
    },
    GBP: {
      country: "United Kingdom",
      generalNote: "Generally supported by Flutterwave for approved international collection accounts; requires merchant currency activation.",
    },
    // Historical read-only entries preserved strictly for TypeScript exhaustiveness and legacy record display.
    CAD: {
      country: "Canada (Historical)",
      generalNote: "Retired from active checkout. Retained for read-only historical record display only.",
    },
    GHS: {
      country: "Ghana (Historical)",
      generalNote: "Retired from active checkout. Retained for read-only historical record display only.",
    },
  };

  const flwCurrencies: CurrencyEligibilityDetail[] = ALL_FLW_ELIGIBLE_CURRENCIES.map((code) => {
    const testEnabled = ledger.providerTestToggles.flutterwave && flwTestEnabled.includes(code);
    const liveEnabled = flwMerchantVerified && flwLiveVerified.includes(code);
    const liveVerified = liveEnabled && flwLiveTested && flwSettlementVerified;
    const meta = flwCurrencyMeta[code];
    return {
      currency: code,
      country: meta.country,
      codeSupported: true,
      gatewayGenerallySupported: true,
      testEnabled,
      merchantAccountEnabled: liveEnabled,
      liveVerified,
      settlementVerified: liveEnabled && flwSettlementVerified,
      status: !ledger.providerTestToggles.flutterwave
        ? "blocked_disabled"
        : !testEnabled
          ? "blocked_disabled"
          : liveVerified
            ? "live_verified"
            : liveEnabled
              ? "test_enabled_unverified"
              : "blocked_unverified",
      note: liveVerified
        ? `Verified for live Flutterwave acceptance & settlement (${code}).`
        : `${meta.generalNote} Status: UNVERIFIED for live charges on this merchant account.`,
    };
  });

  const flwChecklist: MerchantVerificationChecklistItem[] = [
    {
      id: "flw_merchant_approval",
      label: "Merchant account approval",
      status: flwMerchantVerified ? "READY" : "PENDING",
      evidence: flwMerchantVerified ? "FLW_MERCHANT_VERIFIED=true recorded." : "No merchant compliance approval evidence recorded.",
      actionRequired: flwMerchantVerified ? "None" : "Complete Flutterwave compliance KYC and set FLW_MERCHANT_VERIFIED=true.",
    },
    {
      id: "flw_live_credentials",
      label: "Test & live API credentials",
      status: flwLiveKeyReady && flwHashConfigured && flwPubValid ? "PENDING" : flwCredState === "test_key_configured" ? "PENDING" : "BLOCKED",
      evidence: flwLiveKeyReady
        ? `Live secret key prefix (FLWSECK-) detected; FLW_PUBLIC_KEY ${flwPubValid ? "configured" : "MISSING"}; FLW_SECRET_HASH ${flwHashConfigured ? "configured" : "MISSING"}.`
        : flwCredState === "test_key_configured"
          ? `Sandbox key (FLWSECK_TEST) present; FLW_PUBLIC_KEY ${flwPubValid ? "configured" : "MISSING"}; FLW_SECRET_HASH ${flwHashConfigured ? "configured" : "MISSING"}.`
          : "FLW_SECRET_KEY is not configured.",
      actionRequired: "Provision fresh Flutterwave test keys first (FLWPUBK_TEST, FLWSECK_TEST, FLW_SECRET_HASH), then live keys in server secrets only.",
    },
    {
      id: "flw_domestic_intl_activation",
      label: "Domestic (NGN) & international activation",
      status: flwLiveTested ? "READY" : flwMerchantVerified ? "PENDING" : "BLOCKED",
      evidence: flwLiveTested
        ? "Live payment acceptance test confirmed."
        : flwMerchantVerified
          ? "Merchant verified flag set; live payment tests not yet executed."
          : "Merchant payment activation not verified.",
      actionRequired: "Confirm NGN and international card/bank/mobile-money collection is active in Flutterwave Dashboard.",
    },
    {
      id: "flw_currencies_eligibility",
      label: "NGN, USD and GBP eligibility",
      status: flwLiveVerified.length === ALL_FLW_ELIGIBLE_CURRENCIES.length ? "READY" : flwLiveVerified.length > 0 ? "PENDING" : "BLOCKED",
      evidence:
        flwLiveVerified.length > 0
          ? `Approved for live: ${flwLiveVerified.join(", ")}. Unverified: ${ALL_FLW_ELIGIBLE_CURRENCIES.filter((c) => !flwLiveVerified.includes(c)).join(", ") || "None"}.`
          : "All 3 active currencies (NGN, USD, GBP) remain UNVERIFIED for live charges.",
      actionRequired: "Confirm each approved currency in Flutterwave Dashboard and list only approved ones in FLW_VERIFIED_LIVE_CURRENCIES.",
    },
    {
      id: "flw_settlement_config",
      label: "Settlement configuration",
      status: flwSettlementVerified ? "READY" : "PENDING",
      evidence: flwSettlementVerified
        ? "FLW_SETTLEMENT_VERIFIED=true recorded."
        : "No NGN/foreign-currency settlement payout confirmation recorded.",
      actionRequired: "Verify corporate bank / domiciliary settlement rules and confirm live payout receipt.",
    },
    {
      id: "flw_webhook_config",
      label: "Webhook configuration",
      status: !flwHashConfigured || !httpsConfigured ? "BLOCKED" : flwWh.validProcessedCount > 0 ? "READY" : "PENDING",
      evidence: !flwHashConfigured
        ? "FLW_SECRET_HASH missing; live webhooks fail closed (503)."
        : !httpsConfigured
          ? "CANONICAL_URL/APP_URL is not HTTPS yet."
          : flwWh.validProcessedCount > 0
            ? `Verified ${flwWh.validProcessedCount} signed webhook event(s).`
            : "Webhook handler ready; awaiting verified HTTPS Flutterwave callback delivery.",
      actionRequired: "Register HTTPS URL /api/payments/webhook/flutterwave and matching secret hash in Flutterwave Dashboard.",
    },
  ];

  const flwOutstanding: string[] = [];
  if (!flwPubValid) flwOutstanding.push("Provision valid FLW_PUBLIC_KEY (FLWPUBK_TEST first for sandbox).");
  if (!flwSecretValid) flwOutstanding.push("Provision valid FLW_SECRET_KEY (FLWSECK_TEST first for sandbox).");
  if (!flwHashConfigured) flwOutstanding.push("Provision FLW_SECRET_HASH matching your Flutterwave Dashboard webhook secret hash.");
  if (!flwSandboxConnected) flwOutstanding.push("Run live Flutterwave sandbox API connection test with FLWSECK_TEST key.");
  if (!flwMerchantVerified) flwOutstanding.push("Complete Flutterwave merchant compliance & NGN/international collection approval.");
  if (flwLiveVerified.length === 0) {
    flwOutstanding.push("Explicitly confirm which of NGN/USD/GBP are enabled on the live merchant account and set FLW_VERIFIED_LIVE_CURRENCIES.");
  }
  if (!flwLiveTested) flwOutstanding.push("Verify controlled live payment(s) & server Verify API callback.");
  if (!flwSettlementVerified) flwOutstanding.push("Confirm NGN/foreign currency settlement payout.");

  const fbIds = readFirebasePublicIds();
  const firebasePendingBlockers: string[] = [];
  if (!durableStatus.configured) {
    firebasePendingBlockers.push(
      `Durable ledger: BLOCKED — ${durableStatus.reason} Add FIREBASE_SERVICE_ACCOUNT_JSON to server secrets before enabling live payments.`,
    );
  }
  firebasePendingBlockers.push(
    "Hardened firestore.rules (blocking client writes to order payment/status/fulfilment/amount fields and sealing all server-only collections) is prepared locally and awaits manual owner review & deployment.",
    "Do NOT enable live payments until both FIREBASE_SERVICE_ACCOUNT_JSON is configured and the hardened firestore.rules are deployed.",
  );

  const firebaseDeployment: FirebaseDeploymentReadinessSummary = {
    projectId: durableStatus.projectId || fbIds.projectId,
    databaseId: durableStatus.databaseId || fbIds.databaseId,
    status: durableStatus.status === "READY" ? "PENDING" : "BLOCKED",
    firestoreRulesOrderCreateLocked: true,
    firestoreRulesClientPaymentSyncOpen: false,
    storageRulesDefaultDeny: true,
    durableLedgerConfigured: durableStatus.configured && durableStatus.status === "READY",
    durableLedgerLabel: durableStatus.label,
    storageReady: false,
    autoDeployEnabled: false,
    pendingBlockers: firebasePendingBlockers,
    approvalCommands: [
      `firebase deploy --only firestore:rules --project ${durableStatus.projectId || fbIds.projectId}`,
      `firebase deploy --only firestore:indexes --project ${durableStatus.projectId || fbIds.projectId}`,
    ],
  };

  const liveBlockedReasons: string[] = [
    "Payment engine is explicitly locked to TEST MODE in server/payments.ts until fresh Flutterwave credentials are verified and owner approves live cutover.",
  ];
  if (!durableStatus.configured) {
    liveBlockedReasons.push(
      "Durable ledger: BLOCKED — FIREBASE_SERVICE_ACCOUNT_JSON is missing from server secrets. Live mode cannot start on temporary storage.",
    );
  }
  if (!httpsConfigured) {
    liveBlockedReasons.push("Canonical production HTTPS domain (CANONICAL_URL / APP_URL) is not configured for live webhooks.");
  }
  if (flwMissing.length > 0) liveBlockedReasons.push(`Flutterwave missing/unverified: ${flwMissing.join(", ")}.`);
  if (flwLiveVerified.length === 0) {
    liveBlockedReasons.push("All 3 active Flutterwave currencies (NGN, USD, GBP) are UNVERIFIED for live processing.");
  }
  if (flwCurrenciesExplicit && !flwTestEnabled.includes("NGN")) {
    liveBlockedReasons.push(
      `WARNING: NGN is missing from FLW_ENABLED_CURRENCIES (currently ${flwTestEnabled.join(", ") || "none"}). Add NGN to enable Nigerian checkout.`
    );
  }
  liveBlockedReasons.push("Hardened firestore.rules deployment remains pending manual owner approval.");

  const lastBlockedAudit = ledger.auditLogs.find((a) => a.action === "LIVE_MODE_ACTIVATION_BLOCKED") || null;
  const flwWebhookEndpointUrl = httpsConfigured ? `${canonicalBaseUrl}/api/payments/webhook/flutterwave` : null;

  return {
    checkedAt,
    paymentMode,
    configuredPaymentModeEnv,
    overallStatus: "blocked_for_live",
    overallStatusLabel: "BLOCKED",
    livePaymentsAllowed: false,
    betaGateNote: "Phase 30 controlled beta access gate remains enforced on POST /api/payments/initialize.",
    liveBlockedReasons,
    liveModeApproval: {
      activeMode: "test",
      canActivateLiveNow: false,
      requiresStepUpSuperAdmin: true,
      hardLockedInServer: true,
      lastBlockedAttemptAt: lastBlockedAudit?.timestamp || null,
      lastBlockedAttemptBy: lastBlockedAudit?.actor || null,
    },
    firebaseDeployment,
    retiredGatewaysNote:
      "Paystack, Stripe, PayPal, and DPO Pay / Network International are permanently disabled for new payments. Historical transactions remain readable.",
    gateways: {
      flutterwave: {
        id: "flutterwave",
        name: "Flutterwave",
        role: "Sole payment gateway for all new transactions (Nigeria & International)",
        eligibleCountries: ["Nigeria (NG)", "United States (US)", "United Kingdom (UK)"],
        mode: paymentMode,
        readinessStatus: "blocked_for_live",
        statusLabel: "BLOCKED",
        testAdapterEnabled: ledger.providerTestToggles.flutterwave,
        credentialState: flwCredState,
        credentialChecks: flwCredentialChecks,
        lastSuccessfulTestAt:
          flwTestAudits.find((a) => a.outcome === "connected_sandbox" || a.outcome === "harness_only")?.timestamp || null,
        lastTestOutcome: flwTestAudits[0]?.outcome || null,
        lastSandboxApiTestAt: flwSandboxApiAudit?.timestamp || null,
        gates: {
          codeImplemented: true,
          credentialsConfigured: flwPubValid && flwSecretValid && flwHashConfigured,
          sandboxTested: flwSandboxConnected,
          harnessOnlyTested: flwHarnessTested,
          merchantAccountVerified: flwMerchantVerified,
          currencyEnabled: flwTestEnabled.length > 0,
          livePaymentTested: flwLiveTested,
          settlementVerified: flwSettlementVerified,
        },
        merchantChecklist: flwChecklist,
        currencies: flwCurrencies,
        webhookStatus: {
          header: "verif-hash (v3) / flutterwave-signature (HMAC-SHA256)",
          endpointPath: "/api/payments/webhook/flutterwave",
          endpointUrl: flwWebhookEndpointUrl,
          httpsConfigured,
          statusLabel: !flwHashConfigured || !httpsConfigured ? "BLOCKED" : flwWh.validProcessedCount > 0 ? "READY" : "PENDING",
          secretConfigured: flwHashConfigured,
          ...flwWh,
        },
        refundSupport: {
          supported: true,
          requiresProviderKey: true,
          liveVerified: flwMerchantVerified && flwLiveTested,
        },
        missingConfigNames: flwMissing,
        outstandingVerificationRequirements: flwOutstanding,
        settlementNotes:
          "NGN/USD/GBP are active independent-price checkout currencies; each remains unverified for live charges until confirmed in your live Flutterwave dashboard and listed in FLW_VERIFIED_LIVE_CURRENCIES.",
      },
    },
  };
}

export function evaluateLiveModeActivationRequest(params: {
  requestedMode: "test" | "live";
  ownerConfirmed: boolean;
  adminEmail: string;
}): {
  ok: boolean;
  statusCode: number;
  activeMode: "test";
  liveActivated: false;
  blockedReasons: string[];
  message: string;
} {
  if (params.requestedMode === "test") {
    appendAudit(
      params.adminEmail,
      "LIVE_MODE_LOCKED_TEST",
      "PAYMENT_MODE",
      "flutterwave",
      "test",
      "Super Admin confirmed TEST MODE lock remains active.",
    );
    return {
      ok: true,
      statusCode: 200,
      activeMode: "test",
      liveActivated: false,
      blockedReasons: [],
      message: "OGS Market remains safely locked in TEST MODE.",
    };
  }

  const report = getPaymentMerchantReadinessReport();
  if (!params.ownerConfirmed) {
    return {
      ok: false,
      statusCode: 400,
      activeMode: "test",
      liveActivated: false,
      blockedReasons: report.liveBlockedReasons,
      message: "Explicit Super Admin confirmation checkbox is required before requesting live mode.",
    };
  }

  appendAudit(
    params.adminEmail,
    "LIVE_MODE_ACTIVATION_BLOCKED",
    "PAYMENT_MODE",
    "flutterwave",
    "blocked_409",
    `Live payment activation denied: ${report.liveBlockedReasons.length} server-side readiness blocker(s) remain unmet.`,
  );

  return {
    ok: false,
    statusCode: 409,
    activeMode: "test",
    liveActivated: false,
    blockedReasons: report.liveBlockedReasons,
    message:
      "Live payment activation is BLOCKED by server-side safety gates. Resolve every listed blocker and complete owner-approved cutover before enabling live charges.",
  };
}

export function evaluateProviders(): ProviderEvaluation[] {
  const flwConfigured = hasKey("FLW_SECRET_KEY");
  const flwEnabled = ledger.providerTestToggles.flutterwave;
  const flwCurrencies = getEnabledFlutterwaveCurrencies();

  return [
    {
      id: "flutterwave",
      name: "Flutterwave",
      priority: "initial_candidate",
      nigeriaBusinessEligible: true,
      eligibilitySummary:
        "Sole active payment gateway for all OGS Market checkouts (Nigeria and international). Live currencies must match your verified Flutterwave merchant account (configure FLW_ENABLED_CURRENCIES).",
      merchantOnboardingRequirements: [
        "Nigeria CAC Corporate Documents, TIN & compliance approval",
        "Corporate NGN / Domiciliary bank settlement account",
        "Payment collection approval for each enabled currency (NGN, USD, GBP)",
      ],
      eligibleCountries: ["Nigeria (NG)", "United States (US)", "United Kingdom (UK)"],
      supportedTransactionCurrencies: flwCurrencies,
      settlementCurrencies: ["NGN", "USD"],
      settlementNotes:
        "Sole payment gateway for Nigerian and international customers. Buyers in any country can freely choose NGN, USD, or GBP (explicit Admin-managed prices preferred; verified server-side conversion fallback when a currency price is missing).",
      paymentMethods: [
        "Card (Visa, Mastercard, Verve — International)",
        "Bank Transfer",
        "USSD (NG)",
        "Account",
        "Internet Banking",
        "OPay",
        "NQR",
      ],
      paymentOptionsByCurrency: { ...FLW_PAYMENT_OPTIONS_BY_CURRENCY },
      supportsRefunds: true,
      supportsRecurring: true,
      webhookSignatureHeader: "verif-hash (v3) / flutterwave-signature (HMAC-SHA256)",
      requiredEnvVars: ["FLW_PUBLIC_KEY", "FLW_SECRET_KEY", "FLW_SECRET_HASH"],
      credentialsConfigured: flwConfigured,
      testModeAvailable: true,
      liveModeAllowed: false,
      enabledInTestMode: flwEnabled,
      status: flwEnabled ? "test_mode_ready" : "disabled",
    },
  ];
}

export function roundCurrencyAmount(amount: number, currency: CurrencyCode): number {
  const cfg = CURRENCY_RATES[currency];
  if (cfg.decimals === 0) return Math.round(amount);
  return Number(amount.toFixed(2));
}

export function resolveCurrencyQuote(params: {
  totalUsd: number;
  displayCurrency: CurrencyCode;
  transactionCurrency: CurrencyCode;
  providerId: PaymentProviderId;
  countryCode?: CurrencyCode;
  authoritativeAmount?: number;
  authoritativeCurrency?: CurrencyCode;
  authoritativeAutoConverted?: boolean;
}): { ok: true; quote: CurrencyQuote } | { ok: false; code: string; error: string } {
  const providers = evaluateProviders();
  const provider = providers.find((p) => p.id === params.providerId);
  if (!provider) {
    return {
      ok: false,
      code: "GATEWAY_UNSUPPORTED",
      error: "Selected payment gateway is not supported. OGS Market accepts only Flutterwave for all new payments.",
    };
  }
  if (!ALL_FLW_ELIGIBLE_CURRENCIES.includes(params.transactionCurrency)) {
    return {
      ok: false,
      code: "CURRENCY_UNSUPPORTED_FOR_GATEWAY",
      error: `Currency ${params.transactionCurrency} is not supported. Please manually select NGN, USD, or GBP.`,
    };
  }
  if (params.countryCode) {
    const routing = validateCountryGatewayCurrencyRouting({
      countryCode: params.countryCode,
      providerId: params.providerId,
      transactionCurrency: params.transactionCurrency,
    });
    if (!routing.ok) {
      return { ok: false, code: routing.code, error: routing.error };
    }
  }
  if (provider.status !== "test_mode_ready") {
    return {
      ok: false,
      code: "PROVIDER_UNAVAILABLE",
      error: `${provider.name} is currently disabled by Super Admin. Please try again once reactivated.`,
    };
  }
  if (!provider.supportedTransactionCurrencies.includes(params.transactionCurrency)) {
    return {
      ok: false,
      code: "CURRENCY_MISMATCH",
      error: `${provider.name} does not support charging in ${params.transactionCurrency}. Enabled currencies: ${provider.supportedTransactionCurrencies.join(", ")}. OGS Market never silently switches your charge currency.`,
    };
  }

  // Direct independent Admin-managed pricing (NO automatic currency conversion)
  if (
    typeof params.authoritativeAmount === "number" &&
    Number.isFinite(params.authoritativeAmount) &&
    params.authoritativeAmount > 0 &&
    params.authoritativeCurrency === params.transactionCurrency
  ) {
    const exactAmount = roundCurrencyAmount(params.authoritativeAmount, params.transactionCurrency);
    const settlementCurrency: CurrencyCode = params.transactionCurrency === "USD" ? "USD" : "NGN";
    const wasConverted = Boolean(params.authoritativeAutoConverted);
    return {
      ok: true,
      quote: {
        displayCurrency: params.transactionCurrency,
        displayAmount: exactAmount,
        displayRateFromUsd: 1,
        transactionCurrency: params.transactionCurrency,
        transactionAmount: exactAmount,
        transactionRateFromUsd: 1,
        settlementCurrency,
        settlementAmount: exactAmount,
        exchangeRateDisplayToTransaction: 1,
        fxRateSource: wasConverted ? "server_fx_fallback" : "independent_admin_price",
        fxRateDisclaimer: wasConverted
          ? "Converted server-side from the product's configured base currency using OGS Market's verified rate because no explicit price was set for this currency."
          : "Exact independent retail price configured by the store administrator. No automatic currency conversion was applied.",
        fxDisclosure: wasConverted
          ? `Charged in ${params.transactionCurrency} via Flutterwave using OGS Market's server-verified conversion from the product's base price.`
          : params.transactionCurrency === "NGN"
            ? "Charged directly in Nigerian Naira (NGN) via Flutterwave using the configured NGN product price."
            : params.transactionCurrency === "USD"
              ? "Charged directly in US Dollars (USD) via Flutterwave using the configured USD product price."
              : "Charged directly in British Pounds (GBP) via Flutterwave using the configured GBP product price.",
        autoConverted: wasConverted,
      },
    };
  }

  const displayCfg = CURRENCY_RATES[params.displayCurrency];
  const txCfg = CURRENCY_RATES[params.transactionCurrency];
  const displayAmount = roundCurrencyAmount(params.totalUsd * displayCfg.rateFromUsd, params.displayCurrency);
  const transactionAmount = roundCurrencyAmount(params.totalUsd * txCfg.rateFromUsd, params.transactionCurrency);
  const exchangeRateDisplayToTransaction = Number((txCfg.rateFromUsd / displayCfg.rateFromUsd).toFixed(6));

  let settlementCurrency: CurrencyCode = "NGN";
  let fxDisclosure = "";
  if (params.transactionCurrency === "NGN") {
    settlementCurrency = "NGN";
    fxDisclosure = "Charged and settled directly in Nigerian Naira (NGN) via Flutterwave with zero hidden currency switch.";
  } else if (params.transactionCurrency === "USD") {
    settlementCurrency = "USD";
    fxDisclosure = "Charged in USD ($) via Flutterwave; settles into approved USD or NGN Nigerian merchant payout balance.";
  } else {
    settlementCurrency = "NGN";
    fxDisclosure = `Charged strictly in ${params.transactionCurrency} via Flutterwave; proceeds convert and settle to the approved merchant payout account at gateway FX rate.`;
  }

  const settlementCfg = CURRENCY_RATES[settlementCurrency];
  const settlementAmount = roundCurrencyAmount(params.totalUsd * settlementCfg.rateFromUsd, settlementCurrency);

  return {
    ok: true,
    quote: {
      displayCurrency: params.displayCurrency,
      displayAmount,
      displayRateFromUsd: displayCfg.rateFromUsd,
      transactionCurrency: params.transactionCurrency,
      transactionAmount,
      transactionRateFromUsd: txCfg.rateFromUsd,
      settlementCurrency,
      settlementAmount,
      exchangeRateDisplayToTransaction,
      fxRateSource: "static_reference_sandbox",
      fxRateDisclaimer:
        "Indicative reference exchange rate used for sandbox estimates only — not a live bank or FX feed.",
      fxDisclosure,
      autoConverted: false,
    },
  };
}

const PROVIDER_DISPLAY_NAMES: Record<HistoricalPaymentProviderId, string> = {
  flutterwave: "Flutterwave",
  paystack: "Paystack (Legacy)",
  stripe: "Stripe (Legacy)",
  paypal: "PayPal (Legacy)",
};

const VALID_CURRENCIES = new Set<string>(ALL_FLW_ELIGIBLE_CURRENCIES);

function buildInitialFulfilment(divisionsRaw: string[]): OrderFulfilmentBreakdown {
  const norm = divisionsRaw.map((d) => d.toLowerCase());
  const hasPhysical = norm.some((d) => d.includes("physical"));
  const hasDigital = norm.some((d) => d.includes("digital"));
  const hasSubscription = norm.some((d) => d.includes("subscription"));
  return {
    hasPhysical,
    hasDigital,
    hasSubscription,
    overallState: "locked_unpaid",
    physicalQueueStatus: hasPhysical ? "locked_unpaid" : "none",
    digitalUnlockStatus: hasDigital ? "locked_unpaid" : "none",
    subscriptionQueueStatus: hasSubscription ? "locked_unpaid" : "none",
    fulfilmentDispatchedCount: 0,
  };
}

function triggerFulfilmentOnce(tx: PaymentTransactionRecord): boolean {
  if (tx.fulfilment.fulfilmentDispatchedCount > 0) {
    return false;
  }
  const f = tx.fulfilment;
  if (f.hasPhysical) f.physicalQueueStatus = "awaiting_supplier_fulfilment";
  if (f.hasDigital) f.digitalUnlockStatus = "digital_unlocked";
  if (f.hasSubscription) f.subscriptionQueueStatus = "awaiting_activation";

  if (f.hasPhysical) {
    f.overallState = "awaiting_supplier_fulfilment";
  } else if (f.hasSubscription) {
    f.overallState = "awaiting_subscription_activation";
  } else if (f.hasDigital) {
    f.overallState = "digital_unlocked";
  } else {
    f.overallState = "fulfilled";
  }
  f.fulfilmentDispatchedCount = 1;
  f.lastFulfilmentAt = new Date().toISOString();
  return true;
}

export async function initializePaymentTransaction(input: {
  idempotencyKey?: string;
  orderRef?: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  countryCode: CurrencyCode;
  displayCurrency: CurrencyCode;
  transactionCurrency: CurrencyCode;
  expectedTransactionCurrency?: CurrencyCode;
  expectedTransactionAmount?: number;
  providerId: PaymentProviderId;
  subtotalUsd: number;
  shippingUsd: number;
  discountUsd: number;
  taxUsd: number;
  totalUsd: number;
  itemTitles: string[];
  divisions: string[];
  digitalItems?: { productId?: string; title?: string; qty?: number }[];
  subscriptionItems?: { productId?: string; title?: string; qty?: number; activationEmail?: string }[];
  shippingMethod: string;
  shippingAddressSummary: string;
  callbackUrl?: string;
  authoritativeAmount?: number;
  authoritativeCurrency?: CurrencyCode;
  authoritativeAutoConverted?: boolean;
  flutterwavePaymentPlanId?: number;
  /** Explicit non-production opt-in for offline synthetic harness tests only. Ignored in production/Vercel. */
  useOfflineHarness?: boolean;
  fetchImpl?: PaymentFetchLike;
  timeoutMs?: number;
}): Promise<
  | { ok: true; duplicateIdempotent: boolean; transaction: PaymentTransactionRecord }
  | { ok: false; status: number; code: string; error: string }
> {
  // Check idempotency key to prevent duplicate charges/initializations for same checkout submission
  const cleanIdem = (input.idempotencyKey || "").trim().slice(0, 96);
  if (cleanIdem) {
    const existing = ledger.transactions.find((t) => t.idempotencyKey === cleanIdem);
    if (existing) {
      return { ok: true, duplicateIdempotent: true, transaction: existing };
    }
  }

  if (input.expectedTransactionCurrency && input.expectedTransactionCurrency !== input.transactionCurrency) {
    return {
      ok: false,
      status: 400,
      code: "CURRENCY_MISMATCH",
      error: `Confirmed checkout currency (${input.expectedTransactionCurrency}) does not match initialization currency (${input.transactionCurrency}). Aborting to prevent silent currency switching.`,
    };
  }

  if (
    !VALID_CURRENCIES.has(input.countryCode) ||
    !VALID_CURRENCIES.has(input.displayCurrency) ||
    !VALID_CURRENCIES.has(input.transactionCurrency)
  ) {
    return {
      ok: false,
      status: 400,
      code: "CURRENCY_INVALID",
      error: "Unsupported country or currency code selected.",
    };
  }

  if (
    ![input.subtotalUsd, input.shippingUsd, input.discountUsd, input.taxUsd, input.totalUsd].every(
      (n) => typeof n === "number" && Number.isFinite(n) && n >= 0,
    )
  ) {
    return {
      ok: false,
      status: 400,
      code: "AMOUNT_INVALID",
      error: "Payment amounts must be valid non-negative numbers.",
    };
  }

  if (input.discountUsd > input.subtotalUsd + 0.01) {
    return {
      ok: false,
      status: 400,
      code: "AMOUNT_TAMPERED",
      error: "Discount cannot exceed order subtotal.",
    };
  }

  if (input.subtotalUsd <= 0 && input.totalUsd <= 0) {
    return {
      ok: false,
      status: 400,
      code: "AMOUNT_INVALID",
      error: "Order total must be greater than zero to initialize payment.",
    };
  }

  const computedTotalUsd = Math.max(
    0,
    Number((input.subtotalUsd - input.discountUsd + input.shippingUsd + input.taxUsd).toFixed(2)),
  );
  if (Math.abs(computedTotalUsd - input.totalUsd) > 0.05) {
    return {
      ok: false,
      status: 400,
      code: "AMOUNT_TAMPERED",
      error: "Order pricing totals do not match line calculations. Please refresh checkout.",
    };
  }

  // Fail closed: even if PAYMENT_MODE=live is ever set in env, refuse live payments whenever durable Firestore is unavailable.
  const envRequestedMode = (process.env.PAYMENT_MODE || "test").trim().toLowerCase();
  if (envRequestedMode === "live") {
    const dbCheck = await verifyDurableDatabaseAvailable();
    if (!dbCheck.ok) {
      return {
        ok: false,
        status: 503,
        code: "DATABASE_UNAVAILABLE",
        error: `Live payment refused: durable database is unavailable (${dbCheck.reason || "Firestore not ready"}).`,
      };
    }
  }

  const routingCheck = validateCountryGatewayCurrencyRouting({
    countryCode: input.countryCode,
    providerId: input.providerId,
    transactionCurrency: input.transactionCurrency,
  });
  if (!routingCheck.ok) {
    return {
      ok: false,
      status: routingCheck.code === "DATABASE_UNAVAILABLE" ? 503 : 400,
      code: routingCheck.code,
      error: routingCheck.error,
    };
  }

  const quoteResult = resolveCurrencyQuote({
    totalUsd: computedTotalUsd,
    displayCurrency: input.displayCurrency,
    transactionCurrency: routingCheck.transactionCurrency,
    providerId: routingCheck.providerId,
    countryCode: routingCheck.countryCode,
    authoritativeAmount: input.authoritativeAmount,
    authoritativeCurrency: input.authoritativeCurrency,
    authoritativeAutoConverted: input.authoritativeAutoConverted,
  });

  if (!quoteResult.ok) {
    return {
      ok: false,
      status: 400,
      code: quoteResult.code,
      error: quoteResult.error,
    };
  }

  if (
    typeof input.expectedTransactionAmount === "number" &&
    Math.abs(input.expectedTransactionAmount - quoteResult.quote.transactionAmount) > 0.02
  ) {
    return {
      ok: false,
      status: 400,
      code: "CURRENCY_MISMATCH",
      error: `Confirmed transaction amount (${input.expectedTransactionAmount} ${input.transactionCurrency}) mismatches server quote (${quoteResult.quote.transactionAmount} ${quoteResult.quote.transactionCurrency}).`,
    };
  }

  const orderRef =
    input.orderRef && /^OGS-2026-[0-9]{4,8}$/.test(input.orderRef)
      ? input.orderRef
      : `OGS-2026-${Math.floor(10000 + Math.random() * 89999)}`;
  const txRef = `OGS-TX-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const idempotencyKey = cleanIdem || `IDEM-${txRef}`;
  const now = new Date().toISOString();

  let mode: PaymentTransactionRecord["mode"] = "test_sandbox_harness";
  let authorizationUrl: string | undefined;
  let providerReference: string | undefined;

  // Use real Flutterwave Test API when FLW_SECRET_KEY is configured (unless explicitly opted into offline test harness in non-prod)
  const flwKey = (process.env.FLW_SECRET_KEY || "").trim();
  const hasConfiguredFlwKey = hasKey("FLW_SECRET_KEY");
  const isProdOrVercel = process.env.NODE_ENV === "production" || Boolean(process.env.VERCEL);
  const offlineHarnessRequested = Boolean(input.useOfflineHarness) && !isProdOrVercel;
  const safeRedirectUrl = (() => {
    const canonicalBase = (process.env.CANONICAL_URL || process.env.APP_URL || "").trim().replace(/\/+$/, "");
    const fallbackUrl = canonicalBase ? `${canonicalBase}/#/checkout` : "http://localhost:3000/#/checkout";
    const allowedHosts = new Set<string>();
    if (canonicalBase) {
      try {
        allowedHosts.add(new URL(canonicalBase).host.toLowerCase());
      } catch {
        // Ignore malformed canonical URL env
      }
    }
    if (!isProdOrVercel) {
      allowedHosts.add("localhost:3000");
      allowedHosts.add("127.0.0.1:3000");
    }
    const raw = String(input.callbackUrl || fallbackUrl).trim();
    try {
      const u = new URL(raw);
      const isHttp = u.protocol === "https:" || (u.protocol === "http:" && !isProdOrVercel);
      if (isHttp && allowedHosts.has(u.host.toLowerCase())) {
        return u.toString();
      }
      return fallbackUrl;
    } catch {
      return fallbackUrl;
    }
  })();

  if (input.providerId === "flutterwave" && hasConfiguredFlwKey && !offlineHarnessRequested) {
    if (getPaymentEnvironmentMode() === "test" && !flwKey.startsWith("FLWSECK_TEST")) {
      appendAudit(
        input.customerEmail,
        "FLW_LIVE_KEY_BLOCKED",
        txRef,
        "flutterwave",
        "blocked_403",
        "Non-test Flutterwave secret key blocked while OGS Market is locked to TEST MODE.",
      );
      return {
        ok: false,
        status: 403,
        code: "LIVE_KEY_BLOCKED",
        error: "Non-test Flutterwave secret key is blocked while OGS Market is locked to test mode.",
      };
    }

    const fetchOut = await fetchFlutterwaveWithTimeout(
      "https://api.flutterwave.com/v3/payments",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${flwKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          tx_ref: txRef,
          amount: quoteResult.quote.transactionAmount,
          currency: quoteResult.quote.transactionCurrency,
          payment_options: getFlutterwavePaymentOptionsForCurrency(quoteResult.quote.transactionCurrency),
          redirect_url: safeRedirectUrl,
          ...(typeof input.flutterwavePaymentPlanId === "number" &&
          Number.isInteger(input.flutterwavePaymentPlanId) &&
          input.flutterwavePaymentPlanId > 0
            ? { payment_plan: input.flutterwavePaymentPlanId }
            : {}),
          customer: {
            email: input.customerEmail,
            name: input.customerName,
          },
          customizations: {
            title: "OGS Market Test Checkout",
            description: `Order ${orderRef}`,
          },
        }),
      },
      { fetchImpl: input.fetchImpl, timeoutMs: input.timeoutMs },
    );

    if ("error" in fetchOut) {
      appendAudit(
        input.customerEmail,
        fetchOut.isTimeout ? "FLW_INIT_TIMEOUT" : "FLW_INIT_API_ERROR",
        txRef,
        "flutterwave",
        fetchOut.isTimeout ? "timeout" : "network_error",
        fetchOut.error,
      );
      return {
        ok: false,
        status: fetchOut.isTimeout ? 504 : 502,
        code: fetchOut.isTimeout ? "FLW_INIT_TIMEOUT" : "FLW_INIT_NETWORK_ERROR",
        error: fetchOut.error,
      };
    }

    let json: { status?: string; message?: string; data?: { link?: string } } = {};
    try {
      json = (await fetchOut.response.json()) as { status?: string; message?: string; data?: { link?: string } };
    } catch {
      const parseErr = `Flutterwave returned an invalid response (HTTP ${fetchOut.response.status}).`;
      appendAudit(input.customerEmail, "FLW_INIT_API_ERROR", txRef, "flutterwave", "invalid_json", parseErr);
      return { ok: false, status: 502, code: "FLW_INIT_API_ERROR", error: parseErr };
    }

    if (fetchOut.response.ok && json.status === "success" && json.data?.link) {
      mode = "provider_sandbox";
      authorizationUrl = json.data.link;
      providerReference = txRef;
    } else {
      const safeMsg = sanitizeProviderErrorMessage(
        json.message,
        `Flutterwave failed to initialize test checkout (HTTP ${fetchOut.response.status}).`,
      );
      appendAudit(
        input.customerEmail,
        "FLW_INIT_API_ERROR",
        txRef,
        "flutterwave",
        `http_${fetchOut.response.status}`,
        safeMsg,
      );
      return {
        ok: false,
        status: fetchOut.response.status === 429 ? 429 : 502,
        code: fetchOut.response.status === 429 ? "FLW_RATE_LIMITED" : "FLW_INIT_API_ERROR",
        error: safeMsg,
      };
    }
  }

  const record: PaymentTransactionRecord = {
    txRef,
    idempotencyKey,
    orderRef,
    userId: input.userId,
    customerName: input.customerName.slice(0, 120),
    customerEmail: input.customerEmail.slice(0, 160),
    countryCode: input.countryCode,
    providerId: input.providerId,
    providerName: PROVIDER_DISPLAY_NAMES[input.providerId] || input.providerId,
    mode,
    status: "pending",
    verifiedByServer: false,
    providerReference,
    authorizationUrl,
    subtotalUsd: Number(input.subtotalUsd.toFixed(2)),
    shippingUsd: Number(input.shippingUsd.toFixed(2)),
    discountUsd: Number(input.discountUsd.toFixed(2)),
    taxUsd: Number(input.taxUsd.toFixed(2)),
    totalUsd: computedTotalUsd,
    quote: quoteResult.quote,
    itemTitles: input.itemTitles.slice(0, 25),
    divisions: input.divisions.slice(0, 10),
    digitalItems: Array.isArray(input.digitalItems) ? input.digitalItems.slice(0, 25) : undefined,
    subscriptionItems: Array.isArray(input.subscriptionItems) ? input.subscriptionItems.slice(0, 25) : undefined,
    shippingMethod: input.shippingMethod.slice(0, 80),
    shippingAddressSummary: input.shippingAddressSummary.slice(0, 280),
    fulfilment: buildInitialFulfilment(input.divisions),
    refundedAmountUsd: 0,
    refundedTransactionAmount: 0,
    refundHistory: [],
    orderSyncState: "pending",
    orderSyncAttempts: 0,
    createdAt: now,
    updatedAt: now,
    expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
  };

  if (cleanIdem) {
    const idemClaim = await claimOrderIdempotencyAtomically({
      idempotencyKey: cleanIdem,
      orderRef: record.orderRef,
      txRef: record.txRef,
      userId: record.userId,
    });
    if (idemClaim.mode === "duplicate") {
      const matchedExisting =
        ledger.transactions.find((t) => t.txRef === idemClaim.existingTxRef) ||
        ledger.transactions.find((t) => t.orderRef === idemClaim.existingOrderRef);
      if (matchedExisting) {
        return { ok: true, duplicateIdempotent: true, transaction: matchedExisting };
      }
      return {
        ok: false,
        status: 409,
        code: "IDEMPOTENCY_DUPLICATE",
        error: `Checkout submission already initialized on another server instance (orderRef=${idemClaim.existingOrderRef}).`,
      };
    }
    if (idemClaim.mode === "error") {
      return {
        ok: false,
        status: 503,
        code: "IDEMPOTENCY_STORE_ERROR",
        error: `Could not verify durable checkout idempotency lock: ${idemClaim.error}`,
      };
    }
  }

  ledger.transactions.unshift(record);
  persistTxDoc(record);
  syncOrderFromPaymentTx(record);
  appendAudit(
    input.customerEmail || input.userId,
    "PAYMENT_INITIALIZED",
    txRef,
    input.providerId,
    "pending",
    `Initialized ${record.providerName} (${mode}) for ${record.quote.transactionCurrency} ${record.quote.transactionAmount} (Displayed: ${record.quote.displayCurrency} ${record.quote.displayAmount}).`,
  );

  return { ok: true, duplicateIdempotent: false, transaction: record };
}

export function getWebhookSigningSecret(providerId: PaymentProviderId): string {
  if (providerId === "flutterwave") {
    const flwHash = (process.env.FLW_SECRET_HASH || "").trim();
    if (hasKey("FLW_SECRET_KEY")) {
      // When real Flutterwave keys are active, require explicit FLW_SECRET_HASH (no fallback to API key or dummy secret).
      return flwHash && !isPlaceholderValue(flwHash) ? flwHash : "";
    }
    return flwHash && !isPlaceholderValue(flwHash) ? flwHash : FALLBACK_SANDBOX_SECRET;
  }
  return "";
}

export function computeProviderSignature(
  providerId: PaymentProviderId,
  rawBody: Buffer | string,
): { headerName: string; signatureValue: string } {
  const secret = getWebhookSigningSecret(providerId);
  const payload = typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody;

  if (providerId === "flutterwave") {
    if (!secret) {
      throw new Error("FLW_SECRET_HASH is required to compute flutterwave-signature.");
    }
    return {
      headerName: "flutterwave-signature",
      signatureValue: crypto.createHmac("sha256", secret).update(payload).digest("base64"),
    };
  }
  throw new Error(`Unsupported payment webhook provider: ${String(providerId)}`);
}

function timingSafeEqualsHex(a: string, b: string): boolean {
  try {
    const cleanA = a.trim().toLowerCase();
    const cleanB = b.trim().toLowerCase();
    if (!cleanA || !cleanB || cleanA.length !== cleanB.length) return false;
    if (/^[0-9a-f]+$/.test(cleanA) && /^[0-9a-f]+$/.test(cleanB) && cleanA.length % 2 === 0) {
      const bytesA = Buffer.from(cleanA, "hex");
      const bytesB = Buffer.from(cleanB, "hex");
      if (bytesA.length !== bytesB.length || bytesA.length === 0) return false;
      return crypto.timingSafeEqual(bytesA, bytesB);
    }
    const bufA = Buffer.from(cleanA, "utf8");
    const bufB = Buffer.from(cleanB, "utf8");
    if (bufA.length !== bufB.length || bufA.length === 0) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

function timingSafeEqualsSecret(a: string, b: string): boolean {
  try {
    const bufA = Buffer.from(a.trim(), "utf8");
    const bufB = Buffer.from(b.trim(), "utf8");
    if (bufA.length !== bufB.length || bufA.length === 0) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

export function verifyWebhookSignature(
  providerId: PaymentProviderId,
  rawBody: Buffer | string,
  headers: Record<string, string | string[] | undefined>,
): boolean {
  const getHeader = (name: string): string => {
    const target = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === target) {
        return Array.isArray(v) ? v[0] || "" : v || "";
      }
    }
    return "";
  };

  const payload = typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody;
  if (!payload || payload.length === 0) return false;

  const secret = getWebhookSigningSecret(providerId);
  if (!secret) return false;

  if (providerId === "flutterwave") {
    const verifHash = getHeader("verif-hash");
    const hmacSig = getHeader("flutterwave-signature");
    if (verifHash && timingSafeEqualsSecret(verifHash, secret)) return true;
    const expectedBase64 = crypto.createHmac("sha256", secret).update(payload).digest("base64");
    return hmacSig ? timingSafeEqualsSecret(hmacSig, expectedBase64) : false;
  }

  // Fail closed for any unsupported or retired gateway provider
  return false;
}

async function verifyWithFlutterwaveTransactionApi(
  tx: PaymentTransactionRecord,
  actor: string,
  options?: { fetchImpl?: PaymentFetchLike; timeoutMs?: number },
): Promise<{
  apiReachable: boolean;
  confirmedPaid: boolean;
  fulfilmentTriggered: boolean;
  error?: string;
}> {
  const flwKey = (process.env.FLW_SECRET_KEY || "").trim();
  if (!flwKey || flwKey.startsWith("MY_")) {
    return {
      apiReachable: false,
      confirmedPaid: false,
      fulfilmentTriggered: false,
      error: "FLW_SECRET_KEY is not configured on the server to verify transaction with Flutterwave API.",
    };
  }
  if (getPaymentEnvironmentMode() === "test" && !flwKey.startsWith("FLWSECK_TEST")) {
    return {
      apiReachable: false,
      confirmedPaid: false,
      fulfilmentTriggered: false,
      error: "Live or non-test Flutterwave secret key blocked while OGS Market is in TEST MODE.",
    };
  }
  try {
    const ref = encodeURIComponent(tx.txRef);
    const fetchOut = await fetchFlutterwaveWithTimeout(
      `https://api.flutterwave.com/v3/transactions/verify_by_reference?tx_ref=${ref}`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${flwKey}` },
      },
      options,
    );
    if ("error" in fetchOut) {
      appendAudit(
        actor,
        fetchOut.isTimeout ? "FLW_VERIFY_TIMEOUT" : "FLW_VERIFY_API_ERROR",
        tx.txRef,
        "flutterwave",
        fetchOut.isTimeout ? "timeout" : "pending",
        `${fetchOut.error} Payment remains unverified.`,
      );
      return {
        apiReachable: false,
        confirmedPaid: false,
        fulfilmentTriggered: false,
        error: `${fetchOut.error} Payment remains locked until verified.`,
      };
    }
    const res = fetchOut.response;
    const json = (await res.json()) as {
      status?: string;
      message?: string;
      data?: {
        id?: number | string;
        status?: string;
        tx_ref?: string;
        currency?: string;
        amount?: number;
        processor_response?: string;
      };
    };

    if (!res.ok || json.status !== "success" || !json.data) {
      tx.verifiedByServer = false;
      tx.updatedAt = new Date().toISOString();
      appendAudit(
        actor,
        "FLW_VERIFY_API_UNCONFIRMED",
        tx.txRef,
        "flutterwave",
        "unverified",
        `Flutterwave Verify API returned HTTP ${res.status}: ${json.message || "unverified"}. Fulfilment remains locked.`,
      );
      return {
        apiReachable: true,
        confirmedPaid: false,
        fulfilmentTriggered: false,
        error: json.message || "Flutterwave Verify API did not confirm this transaction.",
      };
    }

    const gatewayStatus = String(json.data.status || "").toLowerCase();
    const apiRef = String(json.data.tx_ref || "").trim();
    if (apiRef && apiRef !== tx.txRef) {
      tx.verifiedByServer = false;
      tx.failureReason = `Flutterwave reference mismatch: expected ${tx.txRef}, received ${apiRef}.`;
      tx.updatedAt = new Date().toISOString();
      appendAudit(actor, "FLW_VERIFY_REF_MISMATCH", tx.txRef, "flutterwave", "blocked", tx.failureReason);
      return { apiReachable: true, confirmedPaid: false, fulfilmentTriggered: false, error: tx.failureReason };
    }

    if (gatewayStatus === "failed") {
      tx.status = "failed";
      tx.verifiedByServer = false;
      tx.failureReason = json.data.processor_response || "Flutterwave reported payment failed.";
      tx.updatedAt = new Date().toISOString();
      appendAudit(actor, "PAYMENT_FAILED", tx.txRef, "flutterwave", "failed", tx.failureReason);
      return { apiReachable: true, confirmedPaid: false, fulfilmentTriggered: false, error: tx.failureReason };
    }

    if (gatewayStatus === "pending") {
      tx.status = "processing";
      tx.verifiedByServer = false;
      tx.updatedAt = new Date().toISOString();
      return {
        apiReachable: true,
        confirmedPaid: false,
        fulfilmentTriggered: false,
        error: "Flutterwave payment is still processing; fulfilment remains locked.",
      };
    }

    if (gatewayStatus !== "successful") {
      tx.verifiedByServer = false;
      tx.updatedAt = new Date().toISOString();
      return {
        apiReachable: true,
        confirmedPaid: false,
        fulfilmentTriggered: false,
        error: `Flutterwave Verify API reported status '${gatewayStatus}'. Order remains unpaid.`,
      };
    }

    const apiCurrency = String(json.data.currency || "").toUpperCase() as CurrencyCode;
    const apiAmount = Number(json.data.amount || 0);
    if (
      apiCurrency !== tx.quote.transactionCurrency ||
      Math.abs(apiAmount - tx.quote.transactionAmount) > 0.05
    ) {
      tx.status = "currency_mismatch";
      tx.verifiedByServer = false;
      tx.failureReason = `Flutterwave Verify API mismatch: expected ${tx.quote.transactionCurrency} ${tx.quote.transactionAmount}, verified ${apiCurrency} ${apiAmount}.`;
      tx.updatedAt = new Date().toISOString();
      appendAudit(actor, "CURRENCY_MISMATCH_BLOCKED", tx.txRef, "flutterwave", "currency_mismatch", tx.failureReason);
      return { apiReachable: true, confirmedPaid: false, fulfilmentTriggered: false, error: tx.failureReason };
    }

    const txSettledKey = `txref:flutterwave:${tx.txRef}:settled`;
    const mappedPreview = mapPaymentToOrderStatus({ ...tx, status: "succeeded", verifiedByServer: true });
    const atomicOutcome = await atomicTransitionPaymentSettlement({
      txRef: tx.txRef,
      orderRef: tx.orderRef,
      providerId: "flutterwave",
      eventId: actor,
      verifiedVia: "flutterwave_verify_api",
      providerReference: json.data.id ? String(json.data.id) : undefined,
      txPatch: {
        txRef: tx.txRef,
        orderRef: tx.orderRef,
        providerId: tx.providerId,
        userId: tx.userId,
      },
      orderPatch: {
        orderRef: tx.orderRef,
        userId: tx.userId,
        status: mappedPreview.status,
        trackingStage: mappedPreview.trackingStage,
        transactionRef: tx.txRef,
        paymentProvider: tx.providerId,
      },
    });
    if (atomicOutcome.mode === "error") {
      return {
        apiReachable: true,
        confirmedPaid: false,
        fulfilmentTriggered: false,
        error: `Durable payment settlement transaction failed: ${atomicOutcome.error}`,
      };
    }

    if (atomicOutcome.mode === "local_only") {
      const durableTxClaim = await claimDurableWebhookEventKey({
        dedupeKey: txSettledKey,
        providerId: "flutterwave",
        txRef: tx.txRef,
        eventId: actor,
        eventType: "verify_api_confirmed",
      });
      tx.status = "succeeded";
      tx.verifiedByServer = true;
      tx.verifiedVia = "flutterwave_verify_api";
      if (json.data.id) tx.providerReference = String(json.data.id);
      tx.verifiedAt = tx.verifiedAt || new Date().toISOString();
      tx.failureReason = undefined;
      tx.updatedAt = tx.verifiedAt;
      if (durableTxClaim === false || ledger.processedEventKeys.includes(txSettledKey)) {
        return { apiReachable: true, confirmedPaid: true, fulfilmentTriggered: false };
      }
      ledger.processedEventKeys.unshift(txSettledKey);
    } else {
      tx.status = "succeeded";
      tx.verifiedByServer = true;
      tx.verifiedVia = "flutterwave_verify_api";
      if (json.data.id) tx.providerReference = String(json.data.id);
      tx.verifiedAt = tx.verifiedAt || new Date().toISOString();
      tx.failureReason = undefined;
      tx.updatedAt = tx.verifiedAt;
      if (!atomicOutcome.won || ledger.processedEventKeys.includes(txSettledKey)) {
        return { apiReachable: true, confirmedPaid: true, fulfilmentTriggered: false };
      }
      ledger.processedEventKeys.unshift(txSettledKey);
    }

    const fulfilmentTriggered = triggerFulfilmentOnce(tx);
    persistTxDoc(tx);
    syncOrderFromPaymentTx(tx);
    appendAudit(
      actor,
      "PAYMENT_VERIFIED_FLW_API",
      tx.txRef,
      "flutterwave",
      "succeeded",
      `Independently verified via Flutterwave Verify API (${apiCurrency} ${apiAmount}). Fulfilment state -> ${tx.fulfilment.overallState}.`,
    );
    return { apiReachable: true, confirmedPaid: true, fulfilmentTriggered };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Network error contacting Flutterwave Verify API.";
    appendAudit(
      actor,
      "FLW_VERIFY_API_ERROR",
      tx.txRef,
      "flutterwave",
      "pending",
      `Could not reach Flutterwave Verify API (${msg}); payment kept unverified.`,
    );
    return {
      apiReachable: false,
      confirmedPaid: false,
      fulfilmentTriggered: false,
      error: `Could not reach Flutterwave Verify API (${msg}). Payment remains locked until verified.`,
    };
  }
}

export async function processWebhookEvent(params: {
  providerId: PaymentProviderId;
  rawBody: Buffer | string;
  headers: Record<string, string | string[] | undefined>;
  parsedBody: Record<string, unknown>;
}): Promise<{
  statusCode: number;
  ok: boolean;
  duplicate: boolean;
  fulfilmentTriggered: boolean;
  error?: string;
  tx?: PaymentTransactionRecord;
}> {
  const rawData =
    params.parsedBody.data && typeof params.parsedBody.data === "object"
      ? (params.parsedBody.data as Record<string, unknown>)
      : params.parsedBody.resource && typeof params.parsedBody.resource === "object"
        ? (params.parsedBody.resource as Record<string, unknown>)
        : params.parsedBody;
  const txRef = String(
    rawData.txRef ||
      rawData.tx_ref ||
      rawData.reference ||
      rawData.custom_id ||
      params.parsedBody.txRef ||
      "",
  ).trim();
  const eventType = String(
    params.parsedBody.event ||
      params.parsedBody.event_type ||
      params.parsedBody.type ||
      rawData.eventType ||
      "charge.unknown",
  ).trim();
  const eventId = String(
    params.parsedBody.eventId ||
      params.parsedBody.id ||
      rawData.id ||
      `${params.providerId}:${eventType}:${txRef || "unknown"}`,
  ).trim();

  if (params.providerId !== "flutterwave") {
    return {
      statusCode: 400,
      ok: false,
      duplicate: false,
      fulfilmentTriggered: false,
      error: "Retired or unsupported payment webhook provider. Only Flutterwave webhooks are active.",
    };
  }

  if (hasKey("FLW_SECRET_KEY") && !getWebhookSigningSecret("flutterwave")) {
    const missingEnv = "FLW_SECRET_HASH";
    ledger.webhookLogs.unshift({
      id: `WH-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
      timestamp: new Date().toISOString(),
      providerId: params.providerId,
      eventId,
      eventType,
      txRef: txRef || "UNKNOWN",
      signatureValid: false,
      duplicate: false,
      outcome: "rejected_invalid_signature",
      detail: `Rejected ${params.providerId} webhook: ${missingEnv} is not configured on the server.`,
    });
    appendAudit(
      `webhook:${params.providerId}`,
      "WEBHOOK_SECRET_MISSING",
      txRef || "UNKNOWN",
      params.providerId,
      "rejected_503",
      `${params.providerId} webhook rejected because ${missingEnv} is not configured on backend.`,
    );
    return {
      statusCode: 503,
      ok: false,
      duplicate: false,
      fulfilmentTriggered: false,
      error: `${missingEnv} is not configured on the server.`,
    };
  }

  const sigValid = verifyWebhookSignature(params.providerId, params.rawBody, params.headers);

  if (!sigValid) {
    ledger.webhookLogs.unshift({
      id: `WH-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
      timestamp: new Date().toISOString(),
      providerId: params.providerId,
      eventId,
      eventType,
      txRef: txRef || "UNKNOWN",
      signatureValid: false,
      duplicate: false,
      outcome: "rejected_invalid_signature",
      detail: `Rejected ${params.providerId} webhook due to invalid cryptographic signature.`,
    });
    appendAudit(
      `webhook:${params.providerId}`,
      "WEBHOOK_SIGNATURE_INVALID",
      txRef || "UNKNOWN",
      params.providerId,
      "rejected_401",
      `Invalid webhook signature rejected for event ${eventType}.`,
    );
    return {
      statusCode: 401,
      ok: false,
      duplicate: false,
      fulfilmentTriggered: false,
      error: "Invalid webhook signature.",
    };
  }

  const dedupeKey = `${params.providerId}:${eventId}`;
  const tx = ledger.transactions.find((t) => t.txRef === txRef || t.providerReference === txRef);

  const durableEventClaim = await claimDurableWebhookEventKey({
    dedupeKey,
    providerId: params.providerId,
    txRef: txRef || "UNKNOWN",
    eventId,
    eventType,
  });
  const isDuplicateEvent =
    durableEventClaim === false || ledger.processedEventKeys.includes(dedupeKey);

  if (isDuplicateEvent) {
    const dupLog: WebhookLogEntry = {
      id: `WH-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
      timestamp: new Date().toISOString(),
      providerId: params.providerId,
      eventId,
      eventType,
      txRef: txRef || "UNKNOWN",
      signatureValid: true,
      duplicate: true,
      outcome: "duplicate_ignored",
      detail: `Duplicate webhook ${eventId} ignored cleanly by durable idempotency guard.`,
    };
    ledger.webhookLogs.unshift(dupLog);
    persistWebhookLogDoc(dupLog);
    saveLedger();
    return {
      statusCode: 200,
      ok: true,
      duplicate: true,
      fulfilmentTriggered: false,
      tx,
    };
  }

  if (!tx) {
    const unmatchedLog: WebhookLogEntry = {
      id: `WH-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
      timestamp: new Date().toISOString(),
      providerId: params.providerId,
      eventId,
      eventType,
      txRef: txRef || "UNKNOWN",
      signatureValid: true,
      duplicate: false,
      outcome: "unmatched_tx",
      detail: `Signed webhook received for unknown txRef ${txRef}.`,
    };
    ledger.webhookLogs.unshift(unmatchedLog);
    persistWebhookLogDoc(unmatchedLog);
    saveLedger();
    return {
      statusCode: 404,
      ok: false,
      duplicate: false,
      fulfilmentTriggered: false,
      error: `Transaction ${txRef} not found.`,
    };
  }

  ledger.processedEventKeys.unshift(dedupeKey);
  tx.webhookReceivedAt = new Date().toISOString();

  // Extract reported amount/currency to guard against currency mismatch / underpayment
  const reportedCurrency = String(
    rawData.currency || tx.quote.transactionCurrency,
  ).toUpperCase() as CurrencyCode;
  const reportedAmountRaw =
    typeof rawData.amount === "number"
      ? rawData.amount
      : typeof rawData.charged_amount === "number"
        ? rawData.charged_amount
        : tx.quote.transactionAmount;
  const reportedAmount =
    rawData.amountUnit === "minor"
      ? Number((reportedAmountRaw / 100).toFixed(2))
      : Number(reportedAmountRaw);

  let fulfilmentTriggered = false;
  const normalizedEvent = eventType.toLowerCase();
  const dataStatus = String(rawData.status || "").trim().toLowerCase();
  const isChargeCompletedV3 = normalizedEvent === "charge.completed";
  const isSuccessEvent =
    normalizedEvent === "charge.success" ||
    normalizedEvent === "payment.succeeded" ||
    (isChargeCompletedV3 && (dataStatus === "successful" || dataStatus === "succeeded" || dataStatus === ""));
  const isProcessingEvent =
    normalizedEvent === "charge.pending" ||
    normalizedEvent === "payment.processing" ||
    (isChargeCompletedV3 && dataStatus === "pending");
  const isCancelledEvent =
    normalizedEvent === "charge.cancelled" ||
    normalizedEvent === "payment.cancelled" ||
    (isChargeCompletedV3 && dataStatus === "cancelled");
  const isFailedEvent =
    normalizedEvent === "charge.failed" ||
    normalizedEvent === "payment.failed" ||
    (isChargeCompletedV3 && dataStatus === "failed");
  const isDisputeEvent =
    normalizedEvent.includes("dispute") || normalizedEvent.includes("chargeback");

  // Capture signed chargeback/dispute webhooks even when the underlying payment is already succeeded
  if (isDisputeEvent) {
    const providerDisputeId = String(
      rawData.dispute_id || rawData.disputeId || rawData.id || eventId,
    ).slice(0, 120);
    const reasonText = String(rawData.reason || rawData.message || `Gateway reported ${eventType}`).slice(0, 260);
    const disputeStatus: PaymentDisputeStatus =
      normalizedEvent.includes("won")
        ? "won"
        : normalizedEvent.includes("lost")
          ? "lost"
          : normalizedEvent.includes("closed") || normalizedEvent.includes("resolved")
            ? "closed"
            : normalizedEvent.includes("review")
              ? "under_review"
              : "open";
    const existingDispute = ledger.disputes.find(
      (d) => d.txRef === tx.txRef && d.providerDisputeId === providerDisputeId,
    );
    const nowIso = new Date().toISOString();
    let targetDispute: PaymentDisputeRecord;
    if (existingDispute) {
      existingDispute.status = disputeStatus;
      existingDispute.reason = reasonText || existingDispute.reason;
      existingDispute.updatedAt = nowIso;
      targetDispute = existingDispute;
    } else {
      targetDispute = {
        disputeId: `DSP-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
        txRef: tx.txRef,
        orderRef: tx.orderRef,
        providerId: params.providerId,
        providerDisputeId,
        customerEmail: tx.customerEmail,
        amountUsd: tx.totalUsd,
        transactionAmount: tx.quote.transactionAmount,
        currency: tx.quote.transactionCurrency,
        type: normalizedEvent.includes("fraud") ? "fraud_alert" : "chargeback",
        status: disputeStatus,
        reason: reasonText,
        source: "webhook",
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      ledger.disputes.unshift(targetDispute);
    }
    persistDisputeDoc(targetDispute);
    appendAudit(
      `webhook:${params.providerId}`,
      "PAYMENT_DISPUTE_WEBHOOK",
      tx.txRef,
      params.providerId,
      disputeStatus,
      `Dispute event ${eventType} (${providerDisputeId}) recorded with status=${disputeStatus}; no automatic refund issued.`,
    );
    const disputeWhLog: WebhookLogEntry = {
      id: `WH-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
      timestamp: nowIso,
      providerId: params.providerId,
      eventId,
      eventType,
      txRef: tx.txRef,
      signatureValid: true,
      duplicate: false,
      outcome: "processed",
      detail: `Recorded dispute event ${eventType} -> ${disputeStatus} (manual admin review required before any refund).`,
    };
    ledger.webhookLogs.unshift(disputeWhLog);
    persistWebhookLogDoc(disputeWhLog);
    saveLedger();
    return { statusCode: 200, ok: true, duplicate: false, fulfilmentTriggered: false, tx };
  }

  if (
    tx.status === "succeeded" ||
    tx.status === "refunded" ||
    tx.status === "partially_refunded"
  ) {
    // Terminal guard: do NOT downgrade or re-trigger fulfilment
    ledger.webhookLogs.unshift({
      id: `WH-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
      timestamp: new Date().toISOString(),
      providerId: params.providerId,
      eventId,
      eventType,
      txRef: tx.txRef,
      signatureValid: true,
      duplicate: true,
      outcome: "duplicate_ignored",
      detail: `Transaction ${tx.txRef} already in terminal state (${tx.status}); duplicate fulfilment prevented.`,
    });
    saveLedger();
    return { statusCode: 200, ok: true, duplicate: true, fulfilmentTriggered: false, tx };
  }

  if (isProcessingEvent) {
    tx.status = "processing";
    tx.verifiedByServer = false;
    tx.updatedAt = new Date().toISOString();
    appendAudit(
      `webhook:${params.providerId}`,
      "PAYMENT_PROCESSING",
      tx.txRef,
      params.providerId,
      "processing",
      `Gateway reported ${eventType}; fulfilment remains locked until settled confirmation.`,
    );
  } else if (isSuccessEvent) {
    const txSettledKey = `txref:${params.providerId}:${tx.txRef}:settled`;
    if (ledger.processedEventKeys.includes(txSettledKey)) {
      const dupRefLog: WebhookLogEntry = {
        id: `WH-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
        timestamp: new Date().toISOString(),
        providerId: params.providerId,
        eventId,
        eventType,
        txRef: tx.txRef,
        signatureValid: true,
        duplicate: true,
        outcome: "duplicate_ignored",
        detail: `Duplicate settlement webhook ignored by unique transaction reference lock (${tx.txRef}).`,
      };
      ledger.webhookLogs.unshift(dupRefLog);
      persistWebhookLogDoc(dupRefLog);
      saveLedger();
      return { statusCode: 200, ok: true, duplicate: true, fulfilmentTriggered: false, tx };
    }

    if (
      reportedCurrency !== tx.quote.transactionCurrency ||
      Math.abs(reportedAmount - tx.quote.transactionAmount) > 0.05
    ) {
      tx.status = "currency_mismatch";
      tx.verifiedByServer = false;
      tx.failureReason = `Currency or amount mismatch: expected ${tx.quote.transactionCurrency} ${tx.quote.transactionAmount}, gateway reported ${reportedCurrency} ${reportedAmount}.`;
      tx.updatedAt = new Date().toISOString();
      appendAudit(
        `webhook:${params.providerId}`,
        "CURRENCY_MISMATCH_BLOCKED",
        tx.txRef,
        params.providerId,
        "currency_mismatch",
        tx.failureReason,
      );
    } else if (params.providerId === "flutterwave" && hasKey("FLW_SECRET_KEY")) {
      // Independently confirm via Flutterwave Verify API (which atomically claims
      // txSettledKey only after confirmation before triggering fulfilment).
      const apiVerify = await verifyWithFlutterwaveTransactionApi(tx, "webhook:flutterwave");
      fulfilmentTriggered = apiVerify.fulfilmentTriggered;
    } else {
      // Claim durable unique transaction-reference lock atomically before unlocking fulfilment
      const durableTxClaim = await claimDurableWebhookEventKey({
        dedupeKey: txSettledKey,
        providerId: params.providerId,
        txRef: tx.txRef,
        eventId,
        eventType,
      });
      if (durableTxClaim === false || ledger.processedEventKeys.includes(txSettledKey)) {
        const dupRefLog: WebhookLogEntry = {
          id: `WH-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
          timestamp: new Date().toISOString(),
          providerId: params.providerId,
          eventId,
          eventType,
          txRef: tx.txRef,
          signatureValid: true,
          duplicate: true,
          outcome: "duplicate_ignored",
          detail: `Duplicate settlement webhook ignored by durable unique transaction reference lock (${tx.txRef}).`,
        };
        ledger.webhookLogs.unshift(dupRefLog);
        persistWebhookLogDoc(dupRefLog);
        saveLedger();
        return { statusCode: 200, ok: true, duplicate: true, fulfilmentTriggered: false, tx };
      }
      ledger.processedEventKeys.unshift(txSettledKey);
      tx.status = "succeeded";
      tx.verifiedByServer = true;
      tx.verifiedVia = "webhook_verified";
      tx.verifiedAt = new Date().toISOString();
      tx.failureReason = undefined;
      tx.updatedAt = tx.verifiedAt;
      fulfilmentTriggered = triggerFulfilmentOnce(tx);
      appendAudit(
        `webhook:${params.providerId}`,
        "PAYMENT_VERIFIED_WEBHOOK",
        tx.txRef,
        params.providerId,
        "succeeded",
        `Verified ${tx.quote.transactionCurrency} ${tx.quote.transactionAmount}. Fulfilment state -> ${tx.fulfilment.overallState}.`,
      );
    }
  } else if (isCancelledEvent) {
    tx.status = "cancelled";
    tx.verifiedByServer = false;
    tx.failureReason = String(rawData.reason || "Customer cancelled payment at gateway.");
    tx.fulfilment.overallState = "cancelled";
    tx.updatedAt = new Date().toISOString();
    appendAudit(
      `webhook:${params.providerId}`,
      "PAYMENT_CANCELLED",
      tx.txRef,
      params.providerId,
      "cancelled",
      tx.failureReason,
    );
  } else if (isFailedEvent) {
    tx.status = "failed";
    tx.verifiedByServer = false;
    tx.failureReason = String(rawData.reason || "Card/bank authorization declined in test mode.");
    tx.updatedAt = new Date().toISOString();
    appendAudit(
      `webhook:${params.providerId}`,
      "PAYMENT_FAILED",
      tx.txRef,
      params.providerId,
      "failed",
      tx.failureReason,
    );
  }

  const processedLog: WebhookLogEntry = {
    id: `WH-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
    timestamp: new Date().toISOString(),
    providerId: params.providerId,
    eventId,
    eventType,
    txRef: tx.txRef,
    signatureValid: true,
    duplicate: false,
    outcome: "processed",
    detail: `Processed ${eventType} -> status=${tx.status}, verifiedByServer=${tx.verifiedByServer}, fulfilmentTriggered=${fulfilmentTriggered}`,
  };
  ledger.webhookLogs.unshift(processedLog);
  persistTxDoc(tx);
  persistWebhookLogDoc(processedLog);
  syncOrderFromPaymentTx(tx);
  saveLedger();

  return {
    statusCode: 200,
    ok: true,
    duplicate: false,
    fulfilmentTriggered,
    tx,
  };
}

export async function completeSandboxTestTransaction(params: {
  txRef: string;
  outcome: "succeeded" | "failed" | "cancelled" | "currency_mismatch";
  simulatedCurrencyOverride?: CurrencyCode;
}): Promise<{
  ok: boolean;
  statusCode: number;
  transaction?: PaymentTransactionRecord;
  error?: string;
}> {
  const tx = ledger.transactions.find((t) => t.txRef === params.txRef);
  if (!tx) {
    return { ok: false, statusCode: 404, error: `Transaction ${params.txRef} not found.` };
  }
  if (
    tx.status === "pending" &&
    tx.expiresAt &&
    Date.parse(tx.expiresAt) < Date.now() &&
    params.outcome === "succeeded"
  ) {
    tx.status = "cancelled";
    tx.failureReason = "Payment session expired before confirmation.";
    tx.updatedAt = new Date().toISOString();
    appendAudit("payment-guard", "PAYMENT_SESSION_EXPIRED", tx.txRef, tx.providerId, "expired", tx.failureReason);
    saveLedger();
    return { ok: false, statusCode: 410, error: "This payment session has expired. Please start a new checkout session." };
  }

  // When a real Flutterwave provider_sandbox session is active, never allow sandbox-complete to fake success.
  if (
    tx.providerId === "flutterwave" &&
    (tx.mode === "provider_sandbox" || hasKey("FLW_SECRET_KEY")) &&
    params.outcome === "succeeded"
  ) {
    return {
      ok: false,
      statusCode: 400,
      error:
        "Flutterwave sandbox key is active: complete test payment in Flutterwave's checkout window and verify via Flutterwave Verify Transaction API.",
    };
  }

  if (tx.providerId !== "flutterwave") {
    return {
      ok: false,
      statusCode: 400,
      error: "Legacy payment gateway transactions are read-only and cannot process new sandbox confirmations.",
    };
  }

  const eventType =
    params.outcome === "succeeded" || params.outcome === "currency_mismatch"
      ? "charge.success"
      : params.outcome === "cancelled"
        ? "charge.cancelled"
        : "charge.failed";

  const eventPayload = {
    event: eventType,
    eventId: `SBX-${tx.txRef}-${params.outcome}-${Date.now()}`,
    data: {
      txRef: tx.txRef,
      reference: tx.txRef,
      currency:
        params.outcome === "currency_mismatch"
          ? params.simulatedCurrencyOverride || (tx.quote.transactionCurrency === "USD" ? "GBP" : "USD")
          : tx.quote.transactionCurrency,
      amount: tx.quote.transactionAmount,
      amountUnit: "major",
      reason:
        params.outcome === "failed"
          ? "Simulated test card decline (insufficient funds / issuer decline)."
          : params.outcome === "cancelled"
            ? "Customer closed sandbox checkout before authorization."
            : undefined,
    },
  };

  if (tx.providerId !== "flutterwave") {
    return {
      ok: false,
      statusCode: 400,
      error: "Legacy payment gateway transactions are read-only and cannot process new sandbox confirmations.",
    };
  }

  const rawBody = JSON.stringify(eventPayload);
  const { headerName, signatureValue } = computeProviderSignature(tx.providerId, rawBody);
  const result = await processWebhookEvent({
    providerId: tx.providerId,
    rawBody,
    headers: { [headerName]: signatureValue },
    parsedBody: eventPayload,
  });

  return {
    ok: result.ok,
    statusCode: result.statusCode,
    transaction: result.tx,
    error: result.error,
  };
}

export async function verifyPaymentTransaction(params: {
  txRef: string;
  fetchImpl?: PaymentFetchLike;
  timeoutMs?: number;
}): Promise<{
  verified: boolean;
  status: PaymentStatus;
  transaction?: PaymentTransactionRecord;
  error?: string;
}> {
  const tx = ledger.transactions.find((t) => t.txRef === params.txRef);
  if (!tx) {
    return {
      verified: false,
      status: "failed",
      error: `Unrecognized transaction reference ${params.txRef}.`,
    };
  }

  // Legacy Paystack, Stripe, and PayPal transactions remain read-only without invoking retired gateway APIs.

  // Independently verify Flutterwave payments when FLWSECK_TEST key is configured
  const flwKey = (process.env.FLW_SECRET_KEY || "").trim();
  if (
    tx.providerId === "flutterwave" &&
    flwKey.startsWith("FLWSECK_TEST") &&
    tx.status !== "refunded" &&
    tx.status !== "partially_refunded" &&
    tx.status !== "cancelled" &&
    tx.status !== "failed" &&
    tx.status !== "currency_mismatch" &&
    tx.verifiedVia !== "flutterwave_verify_api"
  ) {
    const verifyOut = await verifyWithFlutterwaveTransactionApi(tx, "server:verify", {
      fetchImpl: params.fetchImpl,
      timeoutMs: params.timeoutMs,
    });
    saveLedger();
    if (!verifyOut.confirmedPaid && verifyOut.error && (tx.status === "pending" || tx.status === "processing")) {
      return {
        verified: false,
        status: tx.status,
        transaction: tx,
        error: sanitizeProviderErrorMessage(verifyOut.error, "Payment has not been verified by Flutterwave yet."),
      };
    }
  }

  if (tx.status === "pending" || tx.status === "processing") {
    appendAudit(
      "server:verify",
      "UNVERIFIED_PAYMENT_CHECK",
      tx.txRef,
      tx.providerId,
      "blocked_unverified",
      `Verification checked while payment ${tx.txRef} is still ${tx.status}; fulfilment remains locked.`,
    );
    return {
      verified: false,
      status: tx.status,
      transaction: tx,
      error:
        tx.status === "processing"
          ? "Payment is currently processing with the gateway. Fulfilment remains locked until final confirmation."
          : "Payment has not been confirmed by gateway verification yet. Digital and physical fulfilment remain locked.",
    };
  }

  if (tx.status === "currency_mismatch" || tx.status === "failed" || tx.status === "cancelled") {
    return {
      verified: false,
      status: tx.status,
      transaction: tx,
      error: tx.failureReason || `Transaction status is ${tx.status}.`,
    };
  }

  // Legacy transactions retain their recorded server verification status (read-only)

  return {
    verified:
      tx.verifiedByServer &&
      (tx.status === "succeeded" || tx.status === "partially_refunded" || tx.status === "refunded"),
    status: tx.status,
    transaction: tx,
  };
}

export async function refundPaymentTransaction(params: {
  txRef: string;
  adminEmail: string;
  reason: string;
  amount?: number;
  idempotencyKey?: string;
  fetchImpl?: PaymentFetchLike;
  timeoutMs?: number;
}): Promise<{
  ok: boolean;
  statusCode: number;
  duplicateIdempotent?: boolean;
  isFullRefund?: boolean;
  refundEntry?: RefundRecordEntry;
  transaction?: PaymentTransactionRecord;
  customerNotification?: string;
  error?: string;
}> {
  const tx = ledger.transactions.find((t) => t.txRef === params.txRef);
  if (!tx) {
    return { ok: false, statusCode: 404, error: `Transaction ${params.txRef} not found.` };
  }
  const cleanRefundIdem = String(params.idempotencyKey || "").trim().slice(0, 96);
  if (cleanRefundIdem && Array.isArray(tx.refundHistory)) {
    const existingEntry = tx.refundHistory.find(
      (entry) => (entry as RefundRecordEntry & { idempotencyKey?: string }).idempotencyKey === cleanRefundIdem,
    );
    if (existingEntry) {
      return {
        ok: true,
        statusCode: 200,
        duplicateIdempotent: true,
        isFullRefund: tx.status === "refunded",
        refundEntry: existingEntry,
        transaction: tx,
        customerNotification: `Duplicate refund request ignored. Refund ${existingEntry.refundRef} was already recorded for order ${tx.orderRef}.`,
      };
    }
  }
  if (tx.status === "refunded") {
    return {
      ok: false,
      statusCode: 400,
      transaction: tx,
      error: `Transaction ${tx.txRef} has already been fully refunded.`,
    };
  }
  if ((tx.status !== "succeeded" && tx.status !== "partially_refunded") || !tx.verifiedByServer) {
    return {
      ok: false,
      statusCode: 400,
      error: `Only verified succeeded or partially refunded payments can be refunded (current status: ${tx.status}).`,
    };
  }

  const alreadyRefundedTxAmt = Number(tx.refundedTransactionAmount || 0);
  const remainingTxAmt = roundCurrencyAmount(
    Math.max(0, tx.quote.transactionAmount - alreadyRefundedTxAmt),
    tx.quote.transactionCurrency,
  );
  if (remainingTxAmt <= 0) {
    return {
      ok: false,
      statusCode: 400,
      error: "No refundable balance remains on this transaction.",
    };
  }

  const requestedAmt =
    typeof params.amount === "number" && Number.isFinite(params.amount)
      ? roundCurrencyAmount(params.amount, tx.quote.transactionCurrency)
      : remainingTxAmt;

  if (requestedAmt <= 0 || requestedAmt > remainingTxAmt + 0.01) {
    return {
      ok: false,
      statusCode: 400,
      error: `Refund amount must be between 0.01 and ${remainingTxAmt} ${tx.quote.transactionCurrency}.`,
    };
  }

  const clampedTxAmt = Math.min(requestedAmt, remainingTxAmt);
  const ratio = tx.quote.transactionAmount > 0 ? clampedTxAmt / tx.quote.transactionAmount : 1;
  const refundAmountUsd = Number((tx.totalUsd * ratio).toFixed(2));
  const isFullRefund = alreadyRefundedTxAmt + clampedTxAmt >= tx.quote.transactionAmount - 0.01;
  const cleanReason = String(params.reason || "Super Admin approved refund").trim().slice(0, 200);

  let providerRefundId: string | undefined;
  let refundMode: RefundRecordEntry["mode"] = "test_sandbox_harness";
  let refundStatus: RefundRecordEntry["status"] = "sandbox_simulated";

  // When a real Flutterwave sandbox key is configured, require explicit provider refund confirmation (fail closed!)
  if (tx.providerId === "flutterwave" && hasKey("FLW_SECRET_KEY")) {
    const flwKey = (process.env.FLW_SECRET_KEY || "").trim();
    if (getPaymentEnvironmentMode() === "test" && !flwKey.startsWith("FLWSECK_TEST")) {
      return {
        ok: false,
        statusCode: 403,
        error: "Non-test Flutterwave secret key blocked while OGS Market is in TEST MODE.",
      };
    }
    const flwTxId = tx.providerReference && /^\d+$/.test(tx.providerReference) ? tx.providerReference : "";
    if (!flwTxId) {
      return {
        ok: false,
        statusCode: 400,
        error: "Missing Flutterwave numeric transaction ID required to issue a provider refund. Verify transaction first.",
      };
    }
    try {
      const fetchOut = await fetchFlutterwaveWithTimeout(
        `https://api.flutterwave.com/v3/transactions/${flwTxId}/refund`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${flwKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            amount: clampedTxAmt,
            comments: cleanReason,
          }),
        },
        { fetchImpl: params.fetchImpl, timeoutMs: params.timeoutMs },
      );
      if ("error" in fetchOut) {
        appendAudit(
          params.adminEmail,
          fetchOut.isTimeout ? "REFUND_TIMEOUT" : "REFUND_NETWORK_ERROR",
          tx.txRef,
          "flutterwave",
          "error",
          `${fetchOut.error} Transaction status unchanged.`,
        );
        return {
          ok: false,
          statusCode: fetchOut.isTimeout ? 504 : 502,
          error: `${fetchOut.error} Refund was NOT marked successful.`,
        };
      }
      const res = fetchOut.response;
      const json = (await res.json()) as {
        status?: string;
        message?: string;
        data?: { id?: number | string; status?: string };
      };
      if (!res.ok || json.status !== "success") {
        const safeMsg = sanitizeProviderErrorMessage(json.message, `HTTP ${res.status}`);
        appendAudit(
          params.adminEmail,
          "REFUND_PROVIDER_REJECTED",
          tx.txRef,
          "flutterwave",
          "failed",
          `Flutterwave refund API rejected refund (${res.status}): ${safeMsg}. Status unchanged.`,
        );
        return {
          ok: false,
          statusCode: 502,
          error: `Flutterwave did not confirm the refund: ${safeMsg}. Transaction status remains unchanged.`,
        };
      }
      providerRefundId = json.data?.id ? String(json.data.id) : undefined;
      refundMode = "provider_sandbox";
      refundStatus = "confirmed";
    } catch (err: unknown) {
      const msg = sanitizeProviderErrorMessage(err instanceof Error ? err.message : "Network error", "Network error");
      appendAudit(
        params.adminEmail,
        "REFUND_NETWORK_ERROR",
        tx.txRef,
        "flutterwave",
        "error",
        `Could not reach Flutterwave refund API (${msg}). Transaction status unchanged.`,
      );
      return {
        ok: false,
        statusCode: 502,
        error: `Could not reach Flutterwave refund API (${msg}). Refund was NOT marked successful.`,
      };
    }
  } else if (tx.mode === "provider_sandbox") {
    return {
      ok: false,
      statusCode: 400,
      error: `${tx.providerName} provider credentials are missing; cannot confirm refund with gateway.`,
    };
  }

  const now = new Date().toISOString();
  const refundRef = `RF-TX-${Date.now().toString(36).toUpperCase()}`;
  const entry: RefundRecordEntry & { idempotencyKey?: string } = {
    refundRef,
    amountUsd: refundAmountUsd,
    transactionAmount: clampedTxAmt,
    currency: tx.quote.transactionCurrency,
    providerId: tx.providerId,
    providerRefundId,
    mode: refundMode,
    status: refundStatus,
    reason: cleanReason,
    approvedBy: params.adminEmail,
    createdAt: now,
    ...(cleanRefundIdem ? { idempotencyKey: cleanRefundIdem } : {}),
  };

  if (!Array.isArray(tx.refundHistory)) tx.refundHistory = [];
  tx.refundHistory.unshift(entry);
  tx.refundedTransactionAmount = roundCurrencyAmount(
    alreadyRefundedTxAmt + clampedTxAmt,
    tx.quote.transactionCurrency,
  );
  tx.refundedAmountUsd = Number(((tx.refundedAmountUsd || 0) + refundAmountUsd).toFixed(2));
  tx.status = isFullRefund ? "refunded" : "partially_refunded";
  tx.refundRef = refundRef;
  tx.refundedAt = now;
  tx.refundApprovedBy = params.adminEmail;

  if (isFullRefund) {
    tx.fulfilment.overallState = "refunded";
    if (tx.fulfilment.hasPhysical) tx.fulfilment.physicalQueueStatus = "refunded";
    if (tx.fulfilment.hasDigital) tx.fulfilment.digitalUnlockStatus = "revoked";
    if (tx.fulfilment.hasSubscription) tx.fulfilment.subscriptionQueueStatus = "cancelled";
  }
  tx.updatedAt = now;
  persistTxDoc(tx);
  syncOrderFromPaymentTx(tx);

  const customerNotification = `Your ${isFullRefund ? "full" : "partial"} refund (${refundRef}) of ${tx.quote.transactionCurrency} ${clampedTxAmt} for order ${tx.orderRef} has been ${refundStatus === "confirmed" ? "confirmed by Flutterwave" : "recorded in sandbox test mode"}.`;

  appendAudit(
    params.adminEmail,
    isFullRefund ? "REFUND_EXECUTED" : "PARTIAL_REFUND_EXECUTED",
    tx.txRef,
    tx.providerId,
    tx.status,
    `Super Admin approved ${isFullRefund ? "full" : "partial"} refund ${refundRef} (${tx.quote.transactionCurrency} ${clampedTxAmt}, mode=${refundMode}, status=${refundStatus}). Reason: ${cleanReason.slice(0, 120)}`,
  );

  return {
    ok: true,
    statusCode: 200,
    isFullRefund,
    refundEntry: entry,
    transaction: tx,
    customerNotification,
  };
}

export async function testGatewayConnection(
  providerId: PaymentProviderId,
  adminEmail: string,
  options?: { fetchImpl?: PaymentFetchLike; timeoutMs?: number },
): Promise<{
  ok: boolean;
  providerId: PaymentProviderId;
  mode: "provider_sandbox" | "test_sandbox_harness" | "not_configured";
  status: "connected_sandbox" | "harness_only" | "awaiting_merchant_approval" | "auth_failed" | "network_error" | "timeout" | "blocked_live_key";
  latencyMs: number;
  message: string;
  checkedAt: string;
}> {
  const checkedAt = new Date().toISOString();
  const started = Date.now();

  if (providerId !== "flutterwave") {
    return {
      ok: false,
      providerId,
      mode: "not_configured",
      status: "auth_failed",
      latencyMs: Date.now() - started,
      message: "Unsupported or retired payment gateway. OGS Market uses Flutterwave exclusively.",
      checkedAt,
    };
  }

  // Flutterwave
  const flwKey = (process.env.FLW_SECRET_KEY || "").trim();
  if (!flwKey || flwKey.startsWith("MY_")) {
    appendAudit(adminEmail, "GATEWAY_TEST", "PROVIDER_CONFIG", "flutterwave", "harness_only", "No FLW_SECRET_KEY configured; local sandbox harness active.");
    return {
      ok: true,
      providerId,
      mode: "test_sandbox_harness",
      status: "harness_only",
      latencyMs: Date.now() - started,
      message: "FLW_SECRET_KEY is not configured yet. Running safe local sandbox harness (add FLWSECK_TEST key + FLW_SECRET_HASH in Secrets to connect Flutterwave Sandbox API).",
      checkedAt,
    };
  }
  if (getPaymentEnvironmentMode() === "test" && !flwKey.startsWith("FLWSECK_TEST")) {
    return {
      ok: false,
      providerId,
      mode: "provider_sandbox",
      status: "blocked_live_key",
      latencyMs: Date.now() - started,
      message: "Non-test Flutterwave key detected and blocked while OGS Market is in TEST MODE.",
      checkedAt,
    };
  }
  const fetchOut = await fetchFlutterwaveWithTimeout(
    "https://api.flutterwave.com/v3/balances",
    {
      method: "GET",
      headers: { Authorization: `Bearer ${flwKey}` },
    },
    options,
  );
  if ("error" in fetchOut) {
    const latencyMs = Date.now() - started;
    appendAudit(
      adminEmail,
      "GATEWAY_TEST",
      "PROVIDER_CONFIG",
      "flutterwave",
      fetchOut.isTimeout ? "timeout" : "network_error",
      fetchOut.error,
    );
    return {
      ok: false,
      providerId,
      mode: "provider_sandbox",
      status: fetchOut.isTimeout ? "timeout" : "network_error",
      latencyMs,
      message: fetchOut.error,
      checkedAt,
    };
  }
  try {
    const res = fetchOut.response;
    const json = (await res.json()) as { status?: string; message?: string };
    const latencyMs = Date.now() - started;
    if (!res.ok || json.status !== "success") {
      const safeMsg = sanitizeProviderErrorMessage(json.message, "invalid credentials");
      appendAudit(adminEmail, "GATEWAY_TEST", "PROVIDER_CONFIG", "flutterwave", "auth_failed", `Flutterwave connection failed (HTTP ${res.status}): ${safeMsg}`);
      return {
        ok: false,
        providerId,
        mode: "provider_sandbox",
        status: "auth_failed",
        latencyMs,
        message: `Flutterwave Sandbox authentication failed (HTTP ${res.status}): ${safeMsg}`,
        checkedAt,
      };
    }
    const hashMissing = !hasKey("FLW_SECRET_HASH");
    appendAudit(adminEmail, "GATEWAY_TEST", "PROVIDER_CONFIG", "flutterwave", "connected_sandbox", `Flutterwave Sandbox API reachable (${latencyMs}ms).`);
    return {
      ok: true,
      providerId,
      mode: "provider_sandbox",
      status: "connected_sandbox",
      latencyMs,
      message: hashMissing
        ? `Connected to Flutterwave Test API (${latencyMs}ms), but FLW_SECRET_HASH is missing — add it to enable verified webhooks.`
        : `Connected to Flutterwave Test API (${latencyMs}ms). Balance check & FLW_SECRET_HASH webhook verification ready.`,
      checkedAt,
    };
  } catch (err: unknown) {
    const latencyMs = Date.now() - started;
    const msg = sanitizeProviderErrorMessage(err instanceof Error ? err.message : "Network error", "Invalid response");
    return {
      ok: false,
      providerId,
      mode: "provider_sandbox",
      status: "network_error",
      latencyMs,
      message: `Could not reach Flutterwave API (${msg}).`,
      checkedAt,
    };
  }
}

export function recordOrderSyncOutcome(params: {
  ref: string;
  synced: boolean;
  errorMessage?: string;
  actor: string;
}): { ok: boolean; transaction?: PaymentTransactionRecord; error?: string } {
  const clean = params.ref.trim();
  const tx = ledger.transactions.find((t) => t.txRef === clean || t.orderRef === clean);
  if (!tx) {
    return { ok: false, error: `Transaction or order reference ${clean} not found.` };
  }
  const now = new Date().toISOString();
  tx.orderSyncState = params.synced ? "synced" : "sync_failed";
  tx.orderSyncError = params.synced ? undefined : (params.errorMessage || "Firestore order update failed.").slice(0, 280);
  tx.orderSyncAttempts = Number(tx.orderSyncAttempts || 0) + 1;
  tx.lastOrderSyncAttemptAt = now;
  tx.updatedAt = now;
  appendAudit(
    params.actor,
    params.synced ? "ORDER_SYNC_CONFIRMED" : "ORDER_SYNC_FAILED",
    tx.txRef,
    tx.providerId,
    tx.orderSyncState,
    params.synced
      ? `Order ${tx.orderRef} synchronized cleanly after verified payment.`
      : `Payment succeeded for ${tx.orderRef}, but order record sync failed: ${tx.orderSyncError}`,
  );
  return { ok: true, transaction: tx };
}

export function setProviderTestToggle(
  providerId: PaymentProviderId,
  enabled: boolean,
  adminEmail: string,
): { ok: boolean; providers: ProviderEvaluation[]; error?: string } {
  if (providerId !== "flutterwave") {
    return {
      ok: false,
      providers: evaluateProviders(),
      error: "Unsupported or retired payment gateway. Only Flutterwave can be configured.",
    };
  }
  ledger.providerTestToggles[providerId] = enabled;
  appendAudit(
    adminEmail,
    "PROVIDER_TOGGLED",
    "PROVIDER_CONFIG",
    providerId,
    enabled ? "enabled_test_mode" : "disabled",
    `${providerId} set to ${enabled ? "Test Mode Ready" : "Disabled"} by Super Admin.`,
  );
  return { ok: true, providers: evaluateProviders() };
}

export function runFinancialReconciliation(adminEmail: string): {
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
} {
  const anomalies: { txRef: string; issue: string }[] = [];
  let succeededCount = 0;
  let processingCount = 0;
  let pendingCount = 0;
  let failedOrCancelledCount = 0;
  let currencyMismatchCount = 0;
  let refundedCount = 0;
  let partiallyRefundedCount = 0;
  let syncFailedCount = 0;

  for (const tx of ledger.transactions) {
    if (tx.status === "succeeded" || tx.status === "partially_refunded") {
      if (tx.status === "succeeded") succeededCount++;
      else partiallyRefundedCount++;
      if (!tx.verifiedByServer || tx.fulfilment.overallState === "locked_unpaid") {
        anomalies.push({ txRef: tx.txRef, issue: "Paid transaction missing fulfilment unlock or verification timestamp." });
      }
      if (tx.orderSyncState === "sync_failed") {
        syncFailedCount++;
        anomalies.push({
          txRef: tx.txRef,
          issue: `Payment succeeded but order update failed (${tx.orderSyncError || "needs retry sync"}).`,
        });
      }
    } else if (tx.status === "processing") {
      processingCount++;
    } else if (tx.status === "pending") {
      pendingCount++;
    } else if (tx.status === "currency_mismatch") {
      currencyMismatchCount++;
      anomalies.push({ txRef: tx.txRef, issue: tx.failureReason || "Currency mismatch flagged." });
    } else if (tx.status === "refunded") {
      refundedCount++;
    } else {
      failedOrCancelledCount++;
    }
  }

  const duplicateWebhooksBlocked = ledger.webhookLogs.filter((w) => w.duplicate).length;
  const invalidSignaturesRejected = ledger.webhookLogs.filter((w) => !w.signatureValid).length;

  appendAudit(
    adminEmail,
    "RECONCILIATION_RUN",
    "LEDGER",
    "flutterwave",
    anomalies.length === 0 ? "clean" : "anomalies_found",
    `Reconciled ${ledger.transactions.length} transactions (${succeededCount} paid, ${partiallyRefundedCount} partial refunds, ${processingCount} processing, ${pendingCount} pending, ${currencyMismatchCount} mismatches, ${syncFailedCount} order-sync failures).`,
  );

  return {
    checkedAt: new Date().toISOString(),
    totalTransactions: ledger.transactions.length,
    succeededCount,
    processingCount,
    pendingCount,
    failedOrCancelledCount,
    currencyMismatchCount,
    refundedCount,
    partiallyRefundedCount,
    syncFailedCount,
    duplicateWebhooksBlocked,
    invalidSignaturesRejected,
    anomalies,
  };
}

export function getAdminPaymentOverview(filters?: {
  status?: string;
  currency?: string;
  provider?: string;
  search?: string;
  fromDate?: string;
  toDate?: string;
}) {
  const q = (filters?.search || "").trim().toLowerCase();
  const statusFilter = (filters?.status || "all").toLowerCase();
  const currencyFilter = (filters?.currency || "ALL").toUpperCase();
  const providerFilter = (filters?.provider || "all").toLowerCase();
  const fromMs = filters?.fromDate ? Date.parse(filters.fromDate) : NaN;
  const toMs = filters?.toDate ? Date.parse(filters.toDate) + 86400000 : NaN;

  const filtered = ledger.transactions.filter((tx) => {
    if (statusFilter !== "all" && tx.status !== statusFilter) return false;
    if (currencyFilter !== "ALL" && tx.quote.transactionCurrency !== currencyFilter && tx.quote.displayCurrency !== currencyFilter) {
      return false;
    }
    if (providerFilter !== "all" && tx.providerId !== providerFilter) return false;
    const createdMs = Date.parse(tx.createdAt);
    if (!Number.isNaN(fromMs) && createdMs < fromMs) return false;
    if (!Number.isNaN(toMs) && createdMs > toMs) return false;
    if (q) {
      const hay = `${tx.txRef} ${tx.orderRef} ${tx.customerName} ${tx.customerEmail} ${tx.providerName}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const byCountryMap = new Map<CurrencyCode, { countryCode: CurrencyCode; country: string; count: number; succeededCount: number; volumeUsd: number }>();
  for (const code of ALL_FLW_ELIGIBLE_CURRENCIES) {
    byCountryMap.set(code, {
      countryCode: code,
      country: CURRENCY_RATES[code].country,
      count: 0,
      succeededCount: 0,
      volumeUsd: 0,
    });
  }
  const byProviderMap = new Map<
    HistoricalPaymentProviderId,
    { providerId: HistoricalPaymentProviderId; providerName: string; count: number; succeededCount: number; failedCount: number; volumeUsd: number }
  >();
  for (const pid of ["flutterwave"] as PaymentProviderId[]) {
    byProviderMap.set(pid, {
      providerId: pid,
      providerName: PROVIDER_DISPLAY_NAMES[pid],
      count: 0,
      succeededCount: 0,
      failedCount: 0,
      volumeUsd: 0,
    });
  }

  let totalSettledUsd = 0;
  let totalRefundedUsd = 0;
  let syncFailedCount = 0;

  for (const t of ledger.transactions) {
    let cEntry = byCountryMap.get(t.countryCode);
    if (!cEntry && CURRENCY_RATES[t.countryCode]) {
      // Only surface historical CAD/GHS markets if legacy transactions actually exist.
      cEntry = {
        countryCode: t.countryCode,
        country: CURRENCY_RATES[t.countryCode].country,
        count: 0,
        succeededCount: 0,
        volumeUsd: 0,
      };
      byCountryMap.set(t.countryCode, cEntry);
    }
    if (cEntry) {
      cEntry.count += 1;
      if (t.status === "succeeded" || t.status === "partially_refunded") {
        cEntry.succeededCount += 1;
        cEntry.volumeUsd = Number((cEntry.volumeUsd + t.totalUsd).toFixed(2));
      }
    }
    let pEntry = byProviderMap.get(t.providerId);
    if (!pEntry) {
      pEntry = {
        providerId: t.providerId,
        providerName: PROVIDER_DISPLAY_NAMES[t.providerId] || String(t.providerId),
        count: 0,
        succeededCount: 0,
        failedCount: 0,
        volumeUsd: 0,
      };
      byProviderMap.set(t.providerId, pEntry);
    }
    if (pEntry) {
      pEntry.count += 1;
      if (t.status === "succeeded" || t.status === "partially_refunded") {
        pEntry.succeededCount += 1;
        pEntry.volumeUsd = Number((pEntry.volumeUsd + t.totalUsd).toFixed(2));
      } else if (t.status === "failed" || t.status === "cancelled" || t.status === "currency_mismatch") {
        pEntry.failedCount += 1;
      }
    }
    if (t.status === "succeeded" || t.status === "partially_refunded") {
      totalSettledUsd += t.totalUsd;
    }
    if (t.status === "refunded") {
      totalRefundedUsd += typeof t.refundedAmountUsd === "number" && t.refundedAmountUsd > 0 ? t.refundedAmountUsd : t.totalUsd;
    } else if (t.status === "partially_refunded") {
      totalRefundedUsd += Number(t.refundedAmountUsd || 0);
    }
    if (t.orderSyncState === "sync_failed") {
      syncFailedCount += 1;
    }
  }

  const openDisputesCount = ledger.disputes.filter(
    (d) => d.status === "open" || d.status === "under_review" || d.status === "evidence_submitted",
  ).length;
  const disputedVolumeUsd = Number(
    ledger.disputes
      .filter((d) => d.status === "open" || d.status === "under_review" || d.status === "evidence_submitted" || d.status === "lost")
      .reduce((sum, d) => sum + d.amountUsd, 0)
      .toFixed(2),
  );

  const stats = {
    total: ledger.transactions.length,
    succeeded: ledger.transactions.filter((t) => t.status === "succeeded").length,
    processing: ledger.transactions.filter((t) => t.status === "processing").length,
    pending: ledger.transactions.filter((t) => t.status === "pending").length,
    failed: ledger.transactions.filter((t) => t.status === "failed" || t.status === "cancelled" || t.status === "currency_mismatch").length,
    refunded: ledger.transactions.filter((t) => t.status === "refunded").length,
    partiallyRefunded: ledger.transactions.filter((t) => t.status === "partially_refunded").length,
    syncFailedCount,
    openDisputesCount,
    totalDisputesCount: ledger.disputes.length,
    disputedVolumeUsd,
    totalSettledUsd: Number(totalSettledUsd.toFixed(2)),
    totalRefundedUsd: Number(totalRefundedUsd.toFixed(2)),
  };

  // Strictly currency-segregated financial summary (NEVER sums NGN + USD + GBP together)
  const byCurrencyMap = new Map<
    CurrencyCode,
    {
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
    }
  >();
  const ensureCurrencyBucket = (code: CurrencyCode) => {
    let bucket = byCurrencyMap.get(code);
    if (!bucket) {
      bucket = {
        currency: code,
        isActiveCheckoutCurrency: ALL_FLW_ELIGIBLE_CURRENCIES.includes(code),
        totalTransactions: 0,
        succeededCount: 0,
        processingCount: 0,
        pendingCount: 0,
        failedCount: 0,
        refundedCount: 0,
        partiallyRefundedCount: 0,
        settledVolume: 0,
        pendingVolume: 0,
        refundedVolume: 0,
        netSettledVolume: 0,
      };
      byCurrencyMap.set(code, bucket);
    }
    return bucket;
  };
  for (const activeCurr of ALL_FLW_ELIGIBLE_CURRENCIES) {
    ensureCurrencyBucket(activeCurr);
  }
  for (const t of ledger.transactions) {
    const curr = t.quote.transactionCurrency;
    const bucket = ensureCurrencyBucket(curr);
    bucket.totalTransactions += 1;
    const txAmt = Number(t.quote.transactionAmount || 0);
    const refAmt = Number(t.refundedTransactionAmount || 0);
    if (t.status === "succeeded") {
      bucket.succeededCount += 1;
      bucket.settledVolume = roundCurrencyAmount(bucket.settledVolume + txAmt, curr);
    } else if (t.status === "partially_refunded") {
      bucket.partiallyRefundedCount += 1;
      bucket.settledVolume = roundCurrencyAmount(bucket.settledVolume + txAmt, curr);
      bucket.refundedVolume = roundCurrencyAmount(bucket.refundedVolume + refAmt, curr);
    } else if (t.status === "refunded") {
      bucket.refundedCount += 1;
      bucket.settledVolume = roundCurrencyAmount(bucket.settledVolume + txAmt, curr);
      bucket.refundedVolume = roundCurrencyAmount(bucket.refundedVolume + (refAmt > 0 ? refAmt : txAmt), curr);
    } else if (t.status === "processing") {
      bucket.processingCount += 1;
      bucket.pendingVolume = roundCurrencyAmount(bucket.pendingVolume + txAmt, curr);
    } else if (t.status === "pending") {
      bucket.pendingCount += 1;
      bucket.pendingVolume = roundCurrencyAmount(bucket.pendingVolume + txAmt, curr);
    } else {
      bucket.failedCount += 1;
    }
    bucket.netSettledVolume = roundCurrencyAmount(
      Math.max(0, bucket.settledVolume - bucket.refundedVolume),
      curr,
    );
  }

  return {
    environmentMode: getPaymentEnvironmentMode(),
    merchantReadiness: getPaymentMerchantReadinessReport(),
    providers: evaluateProviders(),
    stats,
    byCurrency: Array.from(byCurrencyMap.values()),
    byCountry: Array.from(byCountryMap.values()),
    byProvider: Array.from(byProviderMap.values()),
    transactions: filtered,
    disputes: ledger.disputes.slice(0, 100),
    webhookHealth: {
      totalReceived: ledger.webhookLogs.length,
      validProcessed: ledger.webhookLogs.filter((w) => w.signatureValid && !w.duplicate).length,
      duplicatesIgnored: ledger.webhookLogs.filter((w) => w.duplicate).length,
      invalidSignaturesRejected: ledger.webhookLogs.filter((w) => !w.signatureValid).length,
      recentLogs: ledger.webhookLogs.slice(0, 30),
    },
    auditLogs: ledger.auditLogs.slice(0, 50),
  };
}

/**
 * Official Flutterwave v3 Recurring Payment Plans API integration.
 * Fails closed when FLW_SECRET_KEY is missing or non-test in TEST MODE.
 * Never fabricates recurring billing capability when the merchant account has no plan.
 */
export async function listFlutterwavePaymentPlans(options?: {
  fetchImpl?: PaymentFetchLike;
  timeoutMs?: number;
}): Promise<{
  ok: boolean;
  statusCode: number;
  recurringSupportedByRuntime: boolean;
  plans: { id: number; name: string; amount: number; currency: string; interval: string; status: string }[];
  message: string;
}> {
  const flwKey = (process.env.FLW_SECRET_KEY || "").trim();
  if (!flwKey || flwKey.startsWith("MY_")) {
    return {
      ok: false,
      statusCode: 503,
      recurringSupportedByRuntime: false,
      plans: [],
      message: "FLW_SECRET_KEY is not configured. Subscriptions currently process as one-time payments only.",
    };
  }
  if (getPaymentEnvironmentMode() === "test" && !flwKey.startsWith("FLWSECK_TEST")) {
    return {
      ok: false,
      statusCode: 403,
      recurringSupportedByRuntime: false,
      plans: [],
      message: "Non-test Flutterwave secret key blocked while OGS Market is in TEST MODE.",
    };
  }
  const fetchOut = await fetchFlutterwaveWithTimeout(
    "https://api.flutterwave.com/v3/payment-plans",
    {
      method: "GET",
      headers: { Authorization: `Bearer ${flwKey}` },
    },
    options,
  );
  if ("error" in fetchOut) {
    return {
      ok: false,
      statusCode: fetchOut.isTimeout ? 504 : 502,
      recurringSupportedByRuntime: false,
      plans: [],
      message: fetchOut.error,
    };
  }
  try {
    const res = fetchOut.response;
    const json = (await res.json()) as {
      status?: string;
      message?: string;
      data?: { id?: number; name?: string; amount?: number; currency?: string; interval?: string; status?: string }[];
    };
    if (!res.ok || json.status !== "success") {
      return {
        ok: false,
        statusCode: 502,
        recurringSupportedByRuntime: false,
        plans: [],
        message: `Flutterwave /v3/payment-plans returned HTTP ${res.status}: ${sanitizeProviderErrorMessage(json.message, "Unable to fetch plans.")}`,
      };
    }
    const plans = (Array.isArray(json.data) ? json.data : [])
      .filter((p) => typeof p.id === "number")
      .map((p) => ({
        id: Number(p.id),
        name: String(p.name || ""),
        amount: Number(p.amount || 0),
        currency: String(p.currency || "").toUpperCase(),
        interval: String(p.interval || ""),
        status: String(p.status || "active"),
      }));
    return {
      ok: true,
      statusCode: 200,
      recurringSupportedByRuntime: true,
      plans,
      message: `Loaded ${plans.length} recurring payment plan(s) from Flutterwave Test API.`,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      statusCode: 502,
      recurringSupportedByRuntime: false,
      plans: [],
      message: `Unable to reach Flutterwave payment plans API: ${sanitizeProviderErrorMessage(err instanceof Error ? err.message : "Network error", "Invalid response")}.`,
    };
  }
}

export async function createFlutterwavePaymentPlan(params: {
  name: string;
  amount: number;
  currency: "NGN" | "USD" | "GBP";
  interval: "daily" | "weekly" | "monthly" | "quarterly" | "yearly";
  duration?: number;
  adminEmail: string;
  fetchImpl?: PaymentFetchLike;
  timeoutMs?: number;
}): Promise<{
  ok: boolean;
  statusCode: number;
  plan?: { id: number; name: string; amount: number; currency: string; interval: string; status: string };
  error?: string;
}> {
  const flwKey = (process.env.FLW_SECRET_KEY || "").trim();
  if (!flwKey || flwKey.startsWith("MY_")) {
    return {
      ok: false,
      statusCode: 503,
      error: "FLW_SECRET_KEY is not configured. Cannot create a Flutterwave recurring payment plan.",
    };
  }
  if (getPaymentEnvironmentMode() === "test" && !flwKey.startsWith("FLWSECK_TEST")) {
    return {
      ok: false,
      statusCode: 403,
      error: "Non-test Flutterwave secret key blocked while OGS Market is in TEST MODE.",
    };
  }
  if (!ALL_FLW_ELIGIBLE_CURRENCIES.includes(params.currency)) {
    return { ok: false, statusCode: 400, error: "Currency must be NGN, USD, or GBP." };
  }
  if (!Number.isFinite(params.amount) || params.amount <= 0) {
    return { ok: false, statusCode: 400, error: "Plan amount must be a positive number." };
  }
  const fetchOut = await fetchFlutterwaveWithTimeout(
    "https://api.flutterwave.com/v3/payment-plans",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${flwKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: params.name.trim().slice(0, 120),
        amount: roundCurrencyAmount(params.amount, params.currency),
        currency: params.currency,
        interval: params.interval,
        ...(typeof params.duration === "number" && Number.isInteger(params.duration) && params.duration > 0
          ? { duration: params.duration }
          : {}),
      }),
    },
    { fetchImpl: params.fetchImpl, timeoutMs: params.timeoutMs },
  );
  if ("error" in fetchOut) {
    return {
      ok: false,
      statusCode: fetchOut.isTimeout ? 504 : 502,
      error: fetchOut.error,
    };
  }
  try {
    const res = fetchOut.response;
    const json = (await res.json()) as {
      status?: string;
      message?: string;
      data?: { id?: number; name?: string; amount?: number; currency?: string; interval?: string; status?: string };
    };
    if (!res.ok || json.status !== "success" || !json.data?.id) {
      const safeMsg = sanitizeProviderErrorMessage(json.message, `HTTP ${res.status}`);
      appendAudit(
        params.adminEmail,
        "FLW_PLAN_CREATE_FAILED",
        params.name,
        "flutterwave",
        `http_${res.status}`,
        `Flutterwave failed to create recurring plan (${params.currency} ${params.amount}/${params.interval}): ${safeMsg}.`,
      );
      return {
        ok: false,
        statusCode: 502,
        error: `Flutterwave rejected recurring plan creation: ${safeMsg}.`,
      };
    }
    const plan = {
      id: Number(json.data.id),
      name: String(json.data.name || params.name),
      amount: Number(json.data.amount || params.amount),
      currency: String(json.data.currency || params.currency).toUpperCase(),
      interval: String(json.data.interval || params.interval),
      status: String(json.data.status || "active"),
    };
    appendAudit(
      params.adminEmail,
      "FLW_PLAN_CREATED",
      String(plan.id),
      "flutterwave",
      "active",
      `Created Flutterwave recurring payment plan #${plan.id} (${plan.currency} ${plan.amount}/${plan.interval}).`,
    );
    return { ok: true, statusCode: 201, plan };
  } catch (err: unknown) {
    return {
      ok: false,
      statusCode: 502,
      error: `Unable to reach Flutterwave API: ${sanitizeProviderErrorMessage(err instanceof Error ? err.message : "Network error", "Invalid response")}.`,
    };
  }
}

export function recordPaymentDispute(params: {
  txRef: string;
  type: PaymentDisputeRecord["type"];
  reason: string;
  providerDisputeId?: string;
  evidenceSummary?: string;
  dueAt?: string;
  adminEmail: string;
}): { ok: true; dispute: PaymentDisputeRecord } | { ok: false; statusCode: number; error: string } {
  const tx = ledger.transactions.find((t) => t.txRef === params.txRef.trim() || t.orderRef === params.txRef.trim());
  if (!tx) {
    return { ok: false, statusCode: 404, error: `Transaction "${params.txRef}" not found.` };
  }
  const cleanReason = params.reason.trim().slice(0, 260);
  if (!cleanReason) {
    return { ok: false, statusCode: 400, error: "Dispute reason is required." };
  }
  const nowIso = new Date().toISOString();
  const dispute: PaymentDisputeRecord = {
    disputeId: `DSP-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
    txRef: tx.txRef,
    orderRef: tx.orderRef,
    providerId: tx.providerId,
    providerDisputeId: params.providerDisputeId?.trim().slice(0, 120) || undefined,
    customerEmail: tx.customerEmail,
    amountUsd: tx.totalUsd,
    transactionAmount: tx.quote.transactionAmount,
    currency: tx.quote.transactionCurrency,
    type: params.type,
    status: "open",
    reason: cleanReason,
    evidenceSummary: params.evidenceSummary?.trim().slice(0, 400) || undefined,
    source: "admin_manual",
    dueAt: params.dueAt?.trim().slice(0, 40) || undefined,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  ledger.disputes.unshift(dispute);
  persistDisputeDoc(dispute);
  appendAudit(
    params.adminEmail,
    "PAYMENT_DISPUTE_OPENED",
    tx.txRef,
    tx.providerId,
    "open",
    `Recorded ${dispute.type} (${dispute.disputeId}): ${cleanReason}`,
  );
  saveLedger();
  return { ok: true, dispute };
}

export function updatePaymentDisputeStatus(params: {
  disputeId: string;
  status: PaymentDisputeStatus;
  evidenceSummary?: string;
  resolutionNote?: string;
  adminEmail: string;
}): { ok: true; dispute: PaymentDisputeRecord } | { ok: false; statusCode: number; error: string } {
  const dispute = ledger.disputes.find((d) => d.disputeId === params.disputeId.trim());
  if (!dispute) {
    return { ok: false, statusCode: 404, error: `Dispute "${params.disputeId}" not found.` };
  }
  const allowed: PaymentDisputeStatus[] = ["open", "under_review", "evidence_submitted", "won", "lost", "closed"];
  if (!allowed.includes(params.status)) {
    return { ok: false, statusCode: 400, error: "Invalid dispute status." };
  }
  const nowIso = new Date().toISOString();
  dispute.status = params.status;
  if (params.evidenceSummary !== undefined) {
    dispute.evidenceSummary = params.evidenceSummary.trim().slice(0, 400);
  }
  if (params.resolutionNote !== undefined) {
    dispute.resolutionNote = params.resolutionNote.trim().slice(0, 400);
  }
  if (params.status === "won" || params.status === "lost" || params.status === "closed") {
    dispute.resolvedAt = nowIso;
    dispute.resolvedBy = params.adminEmail.slice(0, 120);
  }
  dispute.updatedAt = nowIso;
  persistDisputeDoc(dispute);
  appendAudit(
    params.adminEmail,
    "PAYMENT_DISPUTE_UPDATED",
    dispute.txRef,
    dispute.providerId,
    params.status,
    `Updated dispute ${dispute.disputeId} to ${params.status}.${dispute.resolutionNote ? " Note: " + dispute.resolutionNote : ""}`,
  );
  saveLedger();
  return { ok: true, dispute };
}

function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? "");
  // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR)
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function buildFinancialReportCsv(filters?: {
  status?: string;
  currency?: string;
  provider?: string;
  search?: string;
  fromDate?: string;
  toDate?: string;
}): string {
  const overview = getAdminPaymentOverview(filters);
  const headers = [
    "txRef",
    "orderRef",
    "createdAt",
    "verifiedAt",
    "provider",
    "mode",
    "status",
    "verifiedByServer",
    "countryCode",
    "displayCurrency",
    "displayAmount",
    "chargedCurrency",
    "chargedAmount",
    "settlementCurrency",
    "settlementAmount",
    "totalUsd",
    "refundedAmountUsd",
    "customerEmail",
    "fulfilmentState",
    "orderSyncState",
  ];
  const rows = overview.transactions.map((t) => [
    t.txRef,
    t.orderRef,
    t.createdAt,
    t.verifiedAt || "",
    t.providerName,
    t.mode,
    t.status,
    t.verifiedByServer ? "YES" : "NO",
    t.countryCode,
    t.quote.displayCurrency,
    t.quote.displayAmount,
    t.quote.transactionCurrency,
    t.quote.transactionAmount,
    t.quote.settlementCurrency,
    t.quote.settlementAmount,
    t.totalUsd.toFixed(2),
    Number(t.refundedAmountUsd || 0).toFixed(2),
    t.customerEmail,
    t.fulfilment.overallState,
    t.orderSyncState || "pending",
  ]);
  return [headers, ...rows].map((row) => row.map(escapeCsvCell).join(",")).join("\r\n");
}

export function getCustomerVerifiedPayments(userId: string): PaymentTransactionRecord[] {
  return ledger.transactions.filter((t) => t.userId === userId);
}

export function getTransactionForFulfilmentCheck(ref: string): PaymentTransactionRecord | undefined {
  const clean = ref.trim();
  if (!clean) return undefined;
  return ledger.transactions.find((t) => t.txRef === clean || t.orderRef === clean);
}

export function listVerifiedPaidTransactions(): PaymentTransactionRecord[] {
  return ledger.transactions.filter(
    (t) => t.verifiedByServer && (t.status === "succeeded" || t.status === "partially_refunded"),
  );
}

