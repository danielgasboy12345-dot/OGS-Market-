import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getDurableCollectionDocs,
  isDurableFirestoreReady,
  loadDurableStoreSnapshot,
  loadEncryptedServerSecret,
  registerDurableHydrator,
  saveEncryptedServerSecret,
  scheduleDurableStoreSave,
  SERVER_COLLECTIONS,
  setDurableDoc,
} from "./firebaseDurable.ts";
import { isEphemeralTmpAllowed } from "./durableCoordinator.ts";
import {
  getEmailLogs,
  getEmailServiceStatus,
  sendSubscriptionLifecycleEmail,
} from "./email.ts";
import type { EmailDispatchLog, EmailDispatchStatus, SubscriptionNotificationEvent } from "./email.ts";
import { getTransactionForFulfilmentCheck } from "./payments.ts";

export type SubscriptionSupplierAdapterType = "sandbox_mock" | "rest_json";
export type SubscriptionSupplierConnectionStatus =
  | "untested"
  | "connected_sandbox"
  | "connected_live"
  | "awaiting_credentials"
  | "error";

export type SubscriptionSandboxScenario =
  | "normal"
  | "pending_async"
  | "api_error"
  | "out_of_stock"
  | "renewal_fail";

export type SubscriptionFulfilmentMethod =
  | "authorised_seat_invite"
  | "authorised_license_key"
  | "authorised_voucher_code"
  | "partner_api_provisioning";

export type CustomerSubscriptionStatus =
  | "pending_activation"
  | "active"
  | "expiring_soon"
  | "expired"
  | "failed_activation"
  | "cancelled"
  | "revoked";

export interface SubscriptionSupplierRecord {
  id: string;
  name: string;
  adapterType: SubscriptionSupplierAdapterType;
  isSandboxMock: boolean;
  sandboxScenario: SubscriptionSandboxScenario;
  apiBaseUrl: string;
  supportedCategories: string[];
  supportsActivation: boolean;
  supportsRenewal: boolean;
  supportsCancellation: boolean;
  supportsAvailabilityCheck: boolean;
  authorisedResaleVerified: boolean;
  commercialAuthorizationNote: string;
  active: boolean;
  connectionStatus: SubscriptionSupplierConnectionStatus;
  lastTestedAt?: string;
  lastLatencyMs?: number;
  lastError?: string;
  stats: {
    requestsCount: number;
    activationsSucceeded: number;
    activationsFailed: number;
    renewalsSucceeded: number;
    renewalsFailed: number;
    avgLatencyMs: number | null;
  };
  createdAt: string;
  updatedAt: string;
}

export interface SubscriptionSupplierPublicView extends SubscriptionSupplierRecord {
  hasApiKey: boolean;
  maskedApiKey: string;
  apiKeySource: "supplier_override" | "env_shared" | "none";
  hasWebhookSecret: boolean;
  modeLabel: string;
}

interface StoredSubscriptionSupplierSecrets {
  apiKey?: string;
  webhookSecret?: string;
  updatedAt: string;
}

export interface SubscriptionProductRecord {
  id: string;
  title: string;
  brand: string;
  category:
    | "Authorised"
    | "Productivity Tools"
    | "Creative Applications"
    | "Software Subscriptions"
    | "Educational Platforms";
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
  availability: "available" | "out_of_stock" | "paused";
  published: boolean;
  fulfilmentMethod: SubscriptionFulfilmentMethod;
  authorisedResaleConfirmed: boolean;
  termsSummary: string;
  createdAt: string;
  updatedAt: string;
}

export interface SubscriptionCustomerNotification {
  id: string;
  timestamp: string;
  event: SubscriptionNotificationEvent;
  title: string;
  message: string;
  detail: string;
  dedupeKey?: string;
  emailStatus: EmailDispatchStatus;
  emailDetail: string;
  whatsappStatus: "not_configured" | "queued_provider_pending";
}

export interface CustomerSubscriptionRecord {
  subscriptionId: string;
  idempotencyKey: string;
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
  fulfilmentMethod: SubscriptionFulfilmentMethod;
  status: CustomerSubscriptionStatus;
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
  renewalAgreementAt?: string;
  renewalAgreementText?: string;
  renewalSupported: boolean;
  cancellationSupported: boolean;
  supplierTxRef?: string;
  activationInstruction?: string;
  activationAttempts: number;
  maxSafeRetries: number;
  safeToRetry: boolean;
  credentialError?: boolean;
  activationMode?: "automatic" | "awaiting_manual_supplier";
  lastError?: string;
  adminAlertRequired: boolean;
  reminderSentCycle: number;
  expiryNoticeSent: boolean;
  cancelledAt?: string;
  cancellationReason?: string;
  notifications: SubscriptionCustomerNotification[];
  createdAt: string;
  updatedAt: string;
}

export interface SubscriptionAuditEntry {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  targetId: string;
  outcome: "success" | "blocked" | "pending" | "error";
  detail: string;
}

export interface SubscriptionWebhookLog {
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
}

interface PersistedSubscriptionStore {
  suppliers: SubscriptionSupplierRecord[];
  products: SubscriptionProductRecord[];
  records: CustomerSubscriptionRecord[];
  processedWebhookKeys: string[];
  processedRenewalTxRefs: string[];
  notificationDedupeKeys: string[];
  webhookLogs: SubscriptionWebhookLog[];
  auditLogs: SubscriptionAuditEntry[];
}

const STORE_FILE = path.join(os.tmpdir(), "ogs-market-subscriptions-store-v1.json");

export const CANONICAL_SUBSCRIPTION_API_KEY_ENV = "SUBSCRIPTION_SUPPLIER_PARTNER_KEY";
const LEGACY_SUBSCRIPTION_API_KEY_ENVS = [
  "SUBSCRIPTION_SUPPLIER_SANDBOX_KEY",
  "SUBSCRIPTION_SUPPLIER_PARTNER_SECRET",
  "SUBSCRIPTION_SUPPLIER_API_KEY",
] as const;

function isUsableSecret(val?: string): string {
  const clean = (val || "").trim();
  if (!clean || clean.startsWith("MY_")) return "";
  return clean;
}

function describeSecretState(val?: string): string {
  return isUsableSecret(val) ? "Configured (Server-Only)" : "Not configured";
}

export function resolveConfiguredSubscriptionApiKey(): {
  apiKey: string;
  configured: boolean;
  sourceEnvVar: string | null;
} {
  const primary = isUsableSecret(process.env[CANONICAL_SUBSCRIPTION_API_KEY_ENV]);
  if (primary) {
    return { apiKey: primary, configured: true, sourceEnvVar: CANONICAL_SUBSCRIPTION_API_KEY_ENV };
  }
  for (const envName of LEGACY_SUBSCRIPTION_API_KEY_ENVS) {
    const val = isUsableSecret(process.env[envName]);
    if (val) {
      return { apiKey: val, configured: true, sourceEnvVar: envName };
    }
  }
  return { apiKey: "", configured: false, sourceEnvVar: null };
}

const secretsMap: Record<string, StoredSubscriptionSupplierSecrets> = {};

export function getSupplierApiKey(supplierId: string): {
  apiKey: string;
  source: "supplier_override" | "env_shared" | "none";
} {
  const override = isUsableSecret(secretsMap[supplierId]?.apiKey);
  if (override) {
    return { apiKey: override, source: "supplier_override" };
  }
  const envResolved = resolveConfiguredSubscriptionApiKey();
  if (envResolved.apiKey) {
    return { apiKey: envResolved.apiKey, source: "env_shared" };
  }
  return { apiKey: "", source: "none" };
}

export function resolveSubscriptionWebhookSecret(supplierId: string): string {
  const perSupplier = isUsableSecret(secretsMap[supplierId]?.webhookSecret);
  if (perSupplier) return perSupplier;
  // Optional separate webhook signing secret ONLY; never falls back to the supplier API key.
  return isUsableSecret(process.env.SUBSCRIPTION_WEBHOOK_SECRET);
}

function saveSecretsMap() {
  if (isDurableFirestoreReady()) {
    void saveEncryptedServerSecret("subscription_secrets", secretsMap);
    return;
  }
  // Never write plaintext subscription supplier secrets to /tmp
  if (process.env.NODE_ENV === "production" || process.env.VERCEL) {
    console.error("[subscriptions] Cannot persist subscription secrets without configured Firestore & ADMIN_SECURITY_SECRET.");
  }
}

export function isSafeHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    const h = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
    if (!h) return false;
    if (
      h === "localhost" ||
      h.endsWith(".localhost") ||
      h === "metadata.google.internal" ||
      h === "metadata.goog" ||
      h.endsWith(".local") ||
      h.endsWith(".internal")
    ) {
      return false;
    }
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
        return false;
      }
      return true;
    }
    if (/^(?:0x[0-9a-f]+|\d+)$/.test(h)) return false;
    const parts = h.split(".");
    if (parts.length >= 2 && parts.length <= 4 && parts.every((p) => /^(?:0x[0-9a-f]+|\d+)$/.test(p))) {
      if (parts.length !== 4) return false;
      const octets = parts.map((p) => (p.startsWith("0x") ? Number.parseInt(p, 16) : p.startsWith("0") && p.length > 1 ? Number.parseInt(p, 8) : Number.parseInt(p, 10)));
      if (octets.some((o) => !Number.isFinite(o) || o < 0 || o > 255)) return false;
      const [a, b] = octets;
      if (a === 0 || a === 10 || a === 127) return false;
      if (a === 100 && b >= 64 && b <= 127) return false;
      if (a === 169 && b === 254) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 192 && b === 168) return false;
      if (a === 192 && b === 0 && (octets[2] === 0 || octets[2] === 2)) return false;
      if (a === 198 && (b === 18 || b === 19)) return false;
      if (a === 198 && b === 51 && octets[2] === 100) return false;
      if (a === 203 && b === 0 && octets[2] === 113) return false;
      if (a >= 224) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function seedDefaultSuppliers(now: string): SubscriptionSupplierRecord[] {
  return [
    {
      id: "sub-sup-sandbox",
      name: "OGS Authorised SaaS Sandbox Adapter",
      adapterType: "sandbox_mock",
      isSandboxMock: true,
      sandboxScenario: "normal",
      apiBaseUrl: "sandbox://ogs-authorised-subscriptions",
      supportedCategories: [
        "Authorised",
        "Productivity Tools",
        "Creative Applications",
        "Software Subscriptions",
        "Educational Platforms",
      ],
      supportsActivation: true,
      supportsRenewal: true,
      supportsCancellation: true,
      supportsAvailabilityCheck: true,
      authorisedResaleVerified: true,
      commercialAuthorizationNote:
        "Sandbox simulation adapter for verifying automated payment-gated activation, renewals, async webhooks, and error handling. Does not issue live consumer seats.",
      active: true,
      connectionStatus: "connected_sandbox",
      lastTestedAt: now,
      lastLatencyMs: 18,
      stats: {
        requestsCount: 0,
        activationsSucceeded: 0,
        activationsFailed: 0,
        renewalsSucceeded: 0,
        renewalsFailed: 0,
        avgLatencyMs: 18,
      },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "sub-sup-partner-rest",
      name: "Authorised B2B Distributor API (Partner Pending)",
      adapterType: "rest_json",
      isSandboxMock: false,
      sandboxScenario: "normal",
      apiBaseUrl: "https://partner-licensing.example.com/v1",
      supportedCategories: ["Productivity Tools", "Creative Applications", "Software Subscriptions"],
      supportsActivation: true,
      supportsRenewal: true,
      supportsCancellation: true,
      supportsAvailabilityCheck: true,
      authorisedResaleVerified: false,
      commercialAuthorizationNote:
        "Canva, CapCut, Netflix, and major SaaS brands do not offer open public reseller APIs. Keep inactive until commercial partner contract, verified reseller authorization, and live API credentials are provisioned.",
      active: false,
      connectionStatus: "awaiting_credentials",
      stats: {
        requestsCount: 0,
        activationsSucceeded: 0,
        activationsFailed: 0,
        renewalsSucceeded: 0,
        renewalsFailed: 0,
        avgLatencyMs: null,
      },
      createdAt: now,
      updatedAt: now,
    },
  ];
}

function seedDefaultProducts(now: string): SubscriptionProductRecord[] {
  return [
    {
      id: "canva-pro",
      title: "Canva Pro Annual Seat",
      brand: "Canva",
      category: "Creative Applications",
      description:
        "Full brand kits, background remover, magic resize, and 100M+ stock assets provisioned via authorised commercial team invitation.",
      supplierId: "sub-sup-sandbox",
      supplierProductSku: "AUTH-CANVA-12M",
      durationDays: 365,
      durationLabel: "12 Months (365 Days)",
      sellingPriceUsd: 54.0,
      supplierCostUsd: 34.0,
      estimatedProfitUsd: 20.0,
      renewalSupported: true,
      autoRenewEligible: true,
      cancellationSupported: true,
      availability: "available",
      published: true,
      fulfilmentMethod: "authorised_seat_invite",
      authorisedResaleConfirmed: true,
      termsSummary:
        "Provisioned strictly to customer-owned email via authorised distributor seat allocation. No shared or compromised accounts. Renewal requires explicit customer consent and verified payment.",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "capcut-pro",
      title: "CapCut Pro (6-Month Plan)",
      brand: "CapCut",
      category: "Creative Applications",
      description:
        "4K HDR export, AI auto-captions, vocal isolation, and pro transitions delivered as an authorised single-user activation key.",
      supplierId: "sub-sup-sandbox",
      supplierProductSku: "AUTH-CAPCUT-6M",
      durationDays: 180,
      durationLabel: "6 Months (180 Days)",
      sellingPriceUsd: 38.0,
      supplierCostUsd: 24.0,
      estimatedProfitUsd: 14.0,
      renewalSupported: true,
      autoRenewEligible: true,
      cancellationSupported: true,
      availability: "available",
      published: true,
      fulfilmentMethod: "authorised_license_key",
      authorisedResaleConfirmed: true,
      termsSummary:
        "Single-subscriber authorised license code valid for 180 days from activation. Reminders dispatched 7 days prior to expiration.",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "netflix-4k",
      title: "Netflix Premium 4K (1-Month)",
      brand: "Netflix",
      category: "Authorised",
      description:
        "Official single-use authorised streaming gift voucher / top-up code with transparent expiry tracking inside your OGS account.",
      supplierId: "sub-sup-sandbox",
      supplierProductSku: "AUTH-NFLX-30D",
      durationDays: 30,
      durationLabel: "1 Month (30 Days • Renewable)",
      sellingPriceUsd: 19.5,
      supplierCostUsd: 13.0,
      estimatedProfitUsd: 6.5,
      renewalSupported: true,
      autoRenewEligible: false,
      cancellationSupported: true,
      availability: "available",
      published: true,
      fulfilmentMethod: "authorised_voucher_code",
      authorisedResaleConfirmed: true,
      termsSummary:
        "Authorised prepaid voucher redemption applied to the customer's own account. OGS Market never resells shared logins.",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "notion-plus-annual",
      title: "Notion Plus Team Workspace (Annual)",
      brand: "Notion",
      category: "Productivity Tools",
      description:
        "Authorised Notion Plus workspace subscription for startups and distributed creators with unlimited blocks and version history.",
      supplierId: "sub-sup-sandbox",
      supplierProductSku: "AUTH-NOTION-12M",
      durationDays: 365,
      durationLabel: "12 Months (365 Days)",
      sellingPriceUsd: 96.0,
      supplierCostUsd: 72.0,
      estimatedProfitUsd: 24.0,
      renewalSupported: true,
      autoRenewEligible: true,
      cancellationSupported: true,
      availability: "available",
      published: true,
      fulfilmentMethod: "partner_api_provisioning",
      authorisedResaleConfirmed: true,
      termsSummary: "Annual authorised workspace allocation. Renewable with explicit customer approval.",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "coursera-plus-annual",
      title: "Global Tech Skills Academy (12-Month Pass)",
      brand: "EduLearn",
      category: "Educational Platforms",
      description:
        "Authorised 12-month educational platform seat covering software engineering, analytics, and commerce certificates.",
      supplierId: "sub-sup-sandbox",
      supplierProductSku: "AUTH-EDU-12M",
      durationDays: 365,
      durationLabel: "12 Months (365 Days)",
      sellingPriceUsd: 129.0,
      supplierCostUsd: 95.0,
      estimatedProfitUsd: 34.0,
      renewalSupported: true,
      autoRenewEligible: true,
      cancellationSupported: true,
      availability: "available",
      published: true,
      fulfilmentMethod: "authorised_seat_invite",
      authorisedResaleConfirmed: true,
      termsSummary: "Issued to verified student email via authorised institutional distribution agreement.",
      createdAt: now,
      updatedAt: now,
    },
  ];
}

function loadStore(): PersistedSubscriptionStore {
  const now = new Date().toISOString();
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8")) as Partial<PersistedSubscriptionStore>;
      if (parsed && Array.isArray(parsed.suppliers) && Array.isArray(parsed.products)) {
        return {
          suppliers: parsed.suppliers,
          products: parsed.products,
          records: Array.isArray(parsed.records) ? parsed.records : [],
          processedWebhookKeys: Array.isArray(parsed.processedWebhookKeys) ? parsed.processedWebhookKeys : [],
          processedRenewalTxRefs: Array.isArray(parsed.processedRenewalTxRefs) ? parsed.processedRenewalTxRefs : [],
          notificationDedupeKeys: Array.isArray(parsed.notificationDedupeKeys) ? parsed.notificationDedupeKeys : [],
          webhookLogs: Array.isArray(parsed.webhookLogs) ? parsed.webhookLogs : [],
          auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
        };
      }
    }
  } catch {
    // Re-seed clean store if cache is corrupted
  }
  return {
    suppliers: seedDefaultSuppliers(now),
    products: seedDefaultProducts(now),
    records: [],
    processedWebhookKeys: [],
    processedRenewalTxRefs: [],
    notificationDedupeKeys: [],
    webhookLogs: [],
    auditLogs: [
      {
        id: `SUB-AUD-BOOT`,
        timestamp: now,
        actor: "system",
        action: "SUBSCRIPTION_ENGINE_INITIALIZED",
        targetId: "sub-sup-sandbox",
        outcome: "success",
        detail: "Authorised subscription catalog & payment-gated fulfilment engine initialized in test-mode sandbox.",
      },
    ],
  };
}

const subStore: PersistedSubscriptionStore = loadStore();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<PersistedSubscriptionStore>>("subscriptions_store");
  if (snap) {
    if (Array.isArray(snap.suppliers)) subStore.suppliers = snap.suppliers;
    if (Array.isArray(snap.products)) subStore.products = snap.products;
    if (Array.isArray(snap.records)) subStore.records = snap.records;
    if (Array.isArray(snap.processedWebhookKeys)) subStore.processedWebhookKeys = snap.processedWebhookKeys;
    if (Array.isArray(snap.processedRenewalTxRefs)) subStore.processedRenewalTxRefs = snap.processedRenewalTxRefs;
    if (Array.isArray(snap.notificationDedupeKeys)) subStore.notificationDedupeKeys = snap.notificationDedupeKeys;
    if (Array.isArray(snap.webhookLogs)) subStore.webhookLogs = snap.webhookLogs;
    if (Array.isArray(snap.auditLogs)) subStore.auditLogs = snap.auditLogs;
  }
  const secretSnap = await loadEncryptedServerSecret<Record<string, StoredSubscriptionSupplierSecrets>>("subscription_secrets");
  if (secretSnap && typeof secretSnap === "object") {
    for (const [k, v] of Object.entries(secretSnap)) {
      if (v && typeof v === "object") secretsMap[k] = v;
    }
  }
  const privateCostDocs = await getDurableCollectionDocs<{
    productId?: string;
    supplierCostUsd?: number;
    estimatedProfitUsd?: number;
    supplierProductSku?: string;
    supplierId?: string;
  }>(SERVER_COLLECTIONS.subscriptionProductCosts, 500);
  if (Array.isArray(privateCostDocs) && privateCostDocs.length > 0) {
    const costById = new Map(privateCostDocs.map((c) => [c.productId || "", c]));
    for (const prod of subStore.products) {
      const priv = costById.get(prod.id);
      if (!priv) continue;
      if (typeof priv.supplierCostUsd === "number" && Number.isFinite(priv.supplierCostUsd) && priv.supplierCostUsd >= 0) {
        prod.supplierCostUsd = Number(priv.supplierCostUsd.toFixed(2));
        prod.estimatedProfitUsd = Number(
          (typeof priv.estimatedProfitUsd === "number" && Number.isFinite(priv.estimatedProfitUsd)
            ? priv.estimatedProfitUsd
            : prod.sellingPriceUsd - prod.supplierCostUsd
          ).toFixed(2),
        );
      }
      if (typeof priv.supplierProductSku === "string" && priv.supplierProductSku.trim()) {
        prod.supplierProductSku = priv.supplierProductSku.trim().slice(0, 64);
      }
    }
  }
});

export interface PublicSubscriptionFirestoreDoc {
  id: string;
  title: string;
  brand: string;
  category: SubscriptionProductRecord["category"];
  description: string;
  durationDays: number;
  durationLabel: string;
  sellingPriceUsd: number;
  renewalSupported: boolean;
  cancellationSupported: boolean;
  availability: SubscriptionProductRecord["availability"];
  published: boolean;
  authorisedResaleConfirmed: boolean;
  fulfilmentMethod: SubscriptionFulfilmentMethod;
  termsSummary: string;
  createdAt: string;
  updatedAt: string;
}

export interface PrivateSubscriptionCostDoc {
  productId: string;
  supplierId: string;
  supplierProductSku: string;
  supplierCostUsd: number;
  estimatedProfitUsd: number;
  updatedAt: string;
}

export function toPublicSubscriptionFirestoreDoc(p: SubscriptionProductRecord): PublicSubscriptionFirestoreDoc {
  return {
    id: p.id,
    title: p.title,
    brand: p.brand,
    category: p.category,
    description: p.description,
    durationDays: p.durationDays,
    durationLabel: p.durationLabel,
    sellingPriceUsd: p.sellingPriceUsd,
    renewalSupported: p.renewalSupported,
    cancellationSupported: p.cancellationSupported,
    availability: p.availability,
    published: p.published,
    authorisedResaleConfirmed: p.authorisedResaleConfirmed,
    fulfilmentMethod: p.fulfilmentMethod,
    termsSummary: p.termsSummary,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

export function toPrivateSubscriptionCostDoc(p: SubscriptionProductRecord): PrivateSubscriptionCostDoc {
  return {
    productId: p.id,
    supplierId: p.supplierId,
    supplierProductSku: p.supplierProductSku,
    supplierCostUsd: Number(p.supplierCostUsd.toFixed(2)),
    estimatedProfitUsd: Number(p.estimatedProfitUsd.toFixed(2)),
    updatedAt: p.updatedAt,
  };
}

function persistSubscriptionProductSplit(product: SubscriptionProductRecord) {
  if (!isDurableFirestoreReady()) return;
  const publicDoc = toPublicSubscriptionFirestoreDoc(product);
  const privateCostDoc = toPrivateSubscriptionCostDoc(product);
  void setDurableDoc(
    SERVER_COLLECTIONS.publicSubscriptionProducts,
    product.id,
    publicDoc as unknown as Record<string, unknown>,
  );
  void setDurableDoc(
    SERVER_COLLECTIONS.subscriptionProductCosts,
    product.id,
    privateCostDoc as unknown as Record<string, unknown>,
  );
}

function saveStore() {
  try {
    if (subStore.records.length > 500) subStore.records.length = 500;
    if (subStore.processedWebhookKeys.length > 1000) subStore.processedWebhookKeys.length = 1000;
    if (subStore.processedRenewalTxRefs.length > 1000) subStore.processedRenewalTxRefs.length = 1000;
    if (subStore.notificationDedupeKeys.length > 2000) subStore.notificationDedupeKeys.length = 2000;
    if (subStore.webhookLogs.length > 300) subStore.webhookLogs.length = 300;
    if (subStore.auditLogs.length > 400) subStore.auditLogs.length = 400;
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("subscriptions_store", subStore);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[subscriptions] Refusing ephemeral /tmp write in production because durable Firestore is unavailable.");
      return;
    }
    fs.writeFileSync(STORE_FILE, JSON.stringify(subStore, null, 2), { encoding: "utf8", mode: 0o600 });
  } catch {
    // Best-effort tmp persistence only in local non-production sandbox
  }
}

function appendAudit(
  actor: string,
  action: string,
  targetId: string,
  outcome: SubscriptionAuditEntry["outcome"],
  detail: string,
) {
  subStore.auditLogs.unshift({
    id: `SAUD-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
    timestamp: new Date().toISOString(),
    actor: actor.slice(0, 120),
    action,
    targetId,
    outcome,
    detail: detail.slice(0, 360),
  });
  saveStore();
}

function toPublicSupplierView(s: SubscriptionSupplierRecord): SubscriptionSupplierPublicView {
  const resolvedKey = getSupplierApiKey(s.id);
  const hasApiKey = Boolean(resolvedKey.apiKey);
  const hasWebhookSecret = Boolean(resolveSubscriptionWebhookSecret(s.id));
  const effectiveStatus: SubscriptionSupplierConnectionStatus =
    !s.isSandboxMock && s.connectionStatus === "awaiting_credentials" && hasApiKey ? "untested" : s.connectionStatus;
  return {
    ...s,
    connectionStatus: effectiveStatus,
    hasApiKey,
    maskedApiKey: hasApiKey
      ? resolvedKey.source === "env_shared"
        ? "Shared Env Secret (Configured)"
        : "Supplier Override (Configured)"
      : "Not configured",
    apiKeySource: resolvedKey.source,
    hasWebhookSecret,
    modeLabel: s.isSandboxMock
      ? `Sandbox Adapter (${s.sandboxScenario})`
      : hasApiKey && s.authorisedResaleVerified
        ? "Authorised Partner API (Configured)"
        : hasApiKey
          ? "API Key Ready (Awaiting Partner Approval)"
          : "Awaiting Partner Approval / API Key",
  };
}

function updateSupplierMetrics(
  supplier: SubscriptionSupplierRecord,
  kind: "activation_ok" | "activation_fail" | "renewal_ok" | "renewal_fail",
  latencyMs: number,
  errorMsg?: string,
) {
  supplier.stats.requestsCount += 1;
  if (kind === "activation_ok") supplier.stats.activationsSucceeded += 1;
  if (kind === "activation_fail") supplier.stats.activationsFailed += 1;
  if (kind === "renewal_ok") supplier.stats.renewalsSucceeded += 1;
  if (kind === "renewal_fail") supplier.stats.renewalsFailed += 1;
  const prev = supplier.stats.avgLatencyMs;
  supplier.stats.avgLatencyMs = prev === null ? latencyMs : Math.round((prev * 0.7) + (latencyMs * 0.3));
  supplier.lastLatencyMs = latencyMs;
  supplier.lastError = errorMsg;
  supplier.updatedAt = new Date().toISOString();
}

export function getPublicSubscriptionCatalog() {
  const supplierMap = new Map(subStore.suppliers.map((s) => [s.id, s]));
  const publishedProducts: Array<{
    id: string;
    title: string;
    division: "subscription";
    category: string;
    subcategory: string;
    brand: string;
    inventorySource: "supplier" | "sample";
    priceUsd: number;
    markupLabel: string;
    rating: number;
    reviewsCount: number;
    badge: string;
    badgeTone: "success" | "primary";
    availabilityLabel: string;
    availabilityTone: "success" | "primary";
    iconName: string;
    subtitle: string;
    description: string;
    specs: { label: string; value: string }[];
    status: "active";
    stockCount: number;
    durationDays: number;
    durationLabel: string;
    renewalSupported: boolean;
    cancellationSupported: boolean;
    fulfilmentMethod: SubscriptionFulfilmentMethod;
    termsSummary: string;
  }> = [];
  const hiddenIds: string[] = [];

  for (const p of subStore.products) {
    const sup = supplierMap.get(p.supplierId);
    const isSellable =
      p.published &&
      p.authorisedResaleConfirmed &&
      p.availability === "available" &&
      Boolean(sup?.active && sup?.authorisedResaleVerified);

    if (!isSellable) {
      hiddenIds.push(p.id);
      continue;
    }

    publishedProducts.push({
      id: p.id,
      title: p.title,
      division: "subscription",
      category: p.category,
      subcategory: p.brand || p.category,
      brand: p.brand,
      inventorySource: sup?.isSandboxMock ? "sample" : "supplier",
      priceUsd: p.sellingPriceUsd,
      // Public-safe view: never expose wholesale supplier costs or internal margins
      markupLabel: "Authorised",
      rating: 4.9,
      reviewsCount: 180,
      badge: p.renewalSupported ? "Authorised • Renewable" : "Authorised Pass",
      badgeTone: "success",
      availabilityLabel: `${p.durationDays} Days`,
      availabilityTone: "primary",
      iconName: p.category === "Creative Applications" ? "design_services" : "subscriptions",
      subtitle: `${p.durationLabel} • Authorised ${p.fulfilmentMethod.replace(/_/g, " ")}`,
      description: p.description,
      specs: [
        { label: "Duration", value: p.durationLabel },
        { label: "Fulfilment", value: p.fulfilmentMethod.replace(/_/g, " ") },
        { label: "Renewals", value: p.renewalSupported ? "Supported (explicit approval required)" : "Non-recurring" },
        { label: "Terms", value: p.termsSummary },
      ],
      status: "active",
      stockCount: 999,
      durationDays: p.durationDays,
      durationLabel: p.durationLabel,
      renewalSupported: p.renewalSupported,
      cancellationSupported: p.cancellationSupported,
      fulfilmentMethod: p.fulfilmentMethod,
      termsSummary: p.termsSummary,
    });
  }

  return { publishedProducts, hiddenIds };
}

// =========================================================================
// 1. SUPPLIER MANAGEMENT & AUTHORISATION CONTROLS
// =========================================================================

export function upsertSubscriptionSupplier(params: {
  id?: string;
  name: string;
  adapterType: SubscriptionSupplierAdapterType;
  sandboxScenario?: SubscriptionSandboxScenario;
  apiBaseUrl: string;
  supportedCategories?: string[];
  supportsActivation?: boolean;
  supportsRenewal?: boolean;
  supportsCancellation?: boolean;
  supportsAvailabilityCheck?: boolean;
  authorisedResaleVerified: boolean;
  commercialAuthorizationNote?: string;
  active?: boolean;
  adminEmail: string;
}): { ok: true; supplier: SubscriptionSupplierPublicView } | { ok: false; error: string } {
  const name = params.name.trim().slice(0, 120);
  if (!name) return { ok: false, error: "Supplier name is required." };

  const adapterType = params.adapterType === "rest_json" ? "rest_json" : "sandbox_mock";
  const isSandboxMock = adapterType === "sandbox_mock";
  const apiBaseUrl = params.apiBaseUrl.trim().slice(0, 240);

  if (!isSandboxMock && !isSafeHttpsUrl(apiBaseUrl)) {
    return { ok: false, error: "Live REST subscription suppliers must use a valid public HTTPS API base URL." };
  }
  if (params.active && !params.authorisedResaleVerified) {
    return {
      ok: false,
      error: "Cannot activate a subscription supplier without verified commercial resale authorization.",
    };
  }

  const now = new Date().toISOString();
  const existing = params.id ? subStore.suppliers.find((s) => s.id === params.id) : undefined;
  if (existing) {
    existing.name = name;
    existing.adapterType = adapterType;
    existing.isSandboxMock = isSandboxMock;
    if (params.sandboxScenario) existing.sandboxScenario = params.sandboxScenario;
    existing.apiBaseUrl = apiBaseUrl || existing.apiBaseUrl;
    if (Array.isArray(params.supportedCategories)) existing.supportedCategories = params.supportedCategories.slice(0, 10);
    if (typeof params.supportsActivation === "boolean") existing.supportsActivation = params.supportsActivation;
    if (typeof params.supportsRenewal === "boolean") existing.supportsRenewal = params.supportsRenewal;
    if (typeof params.supportsCancellation === "boolean") existing.supportsCancellation = params.supportsCancellation;
    if (typeof params.supportsAvailabilityCheck === "boolean") {
      existing.supportsAvailabilityCheck = params.supportsAvailabilityCheck;
    }
    existing.authorisedResaleVerified = Boolean(params.authorisedResaleVerified);
    if (params.commercialAuthorizationNote !== undefined) {
      existing.commercialAuthorizationNote = params.commercialAuthorizationNote.trim().slice(0, 400);
    }
    if (typeof params.active === "boolean") {
      existing.active = params.active;
    }
    existing.updatedAt = now;
    appendAudit(
      params.adminEmail,
      "SUB_SUPPLIER_UPDATED",
      existing.id,
      "success",
      `Updated supplier "${existing.name}" (mode=${adapterType}, authorised=${existing.authorisedResaleVerified}, active=${existing.active}).`,
    );
    saveStore();
    return { ok: true, supplier: toPublicSupplierView(existing) };
  }

  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "sub-sup";
  const newSupplier: SubscriptionSupplierRecord = {
    id: `sub-sup-${slug}-${crypto.randomBytes(2).toString("hex")}`,
    name,
    adapterType,
    isSandboxMock,
    sandboxScenario: params.sandboxScenario || "normal",
    apiBaseUrl: apiBaseUrl || "sandbox://ogs-authorised-subscriptions",
    supportedCategories:
      Array.isArray(params.supportedCategories) && params.supportedCategories.length > 0
        ? params.supportedCategories.slice(0, 10)
        : ["Software Subscriptions", "Productivity Tools"],
    supportsActivation: params.supportsActivation ?? true,
    supportsRenewal: params.supportsRenewal ?? true,
    supportsCancellation: params.supportsCancellation ?? true,
    supportsAvailabilityCheck: params.supportsAvailabilityCheck ?? true,
    authorisedResaleVerified: Boolean(params.authorisedResaleVerified),
    commercialAuthorizationNote:
      (params.commercialAuthorizationNote || "").trim().slice(0, 400) ||
      (isSandboxMock
        ? "Sandbox simulation adapter."
        : "Requires verified B2B commercial agreement and server-side API credentials before activation."),
    active: Boolean(params.active && params.authorisedResaleVerified),
    connectionStatus: isSandboxMock ? "connected_sandbox" : "awaiting_credentials",
    stats: {
      requestsCount: 0,
      activationsSucceeded: 0,
      activationsFailed: 0,
      renewalsSucceeded: 0,
      renewalsFailed: 0,
      avgLatencyMs: null,
    },
    createdAt: now,
    updatedAt: now,
  };

  subStore.suppliers.unshift(newSupplier);
  appendAudit(
    params.adminEmail,
    "SUB_SUPPLIER_CREATED",
    newSupplier.id,
    "success",
    `Registered subscription supplier "${newSupplier.name}" (${newSupplier.adapterType}).`,
  );
  saveStore();
  return { ok: true, supplier: toPublicSupplierView(newSupplier) };
}

export function saveSubscriptionSupplierCredentials(params: {
  supplierId: string;
  apiKey?: string;
  webhookSecret?: string;
  adminEmail: string;
}): { ok: true; supplier: SubscriptionSupplierPublicView } | { ok: false; statusCode: number; error: string } {
  const supplier = subStore.suppliers.find((s) => s.id === params.supplierId);
  if (!supplier) return { ok: false, statusCode: 404, error: `Supplier "${params.supplierId}" not found.` };

  const prev = secretsMap[supplier.id] || { updatedAt: new Date().toISOString() };
  secretsMap[supplier.id] = {
    apiKey: params.apiKey !== undefined ? isUsableSecret(params.apiKey) || prev.apiKey : prev.apiKey,
    webhookSecret:
      params.webhookSecret !== undefined ? isUsableSecret(params.webhookSecret) || prev.webhookSecret : prev.webhookSecret,
    updatedAt: new Date().toISOString(),
  };
  saveSecretsMap();

  const resolvedKey = getSupplierApiKey(supplier.id);
  if (!supplier.isSandboxMock && resolvedKey.apiKey) {
    supplier.connectionStatus = "untested";
    supplier.updatedAt = new Date().toISOString();
  }
  appendAudit(
    params.adminEmail,
    "SUB_SUPPLIER_CREDENTIALS_SAVED",
    supplier.id,
    "success",
    `Updated server-only API credentials for "${supplier.name}" (API key: ${describeSecretState(resolvedKey.apiKey)}, webhook secret: ${describeSecretState(resolveSubscriptionWebhookSecret(supplier.id))}).`,
  );
  saveStore();
  return { ok: true, supplier: toPublicSupplierView(supplier) };
}

export async function testSubscriptionSupplierConnection(params: {
  supplierId: string;
  adminEmail: string;
}): Promise<{ ok: boolean; latencyMs: number; message: string; supplier?: SubscriptionSupplierPublicView }> {
  const supplier = subStore.suppliers.find((s) => s.id === params.supplierId);
  if (!supplier) {
    return { ok: false, latencyMs: 0, message: `Subscription supplier "${params.supplierId}" not found.` };
  }

  const started = Date.now();
  const now = new Date().toISOString();

  if (supplier.isSandboxMock) {
    const latency = 14 + Math.floor(Math.random() * 18);
    if (supplier.sandboxScenario === "api_error") {
      supplier.connectionStatus = "error";
      supplier.lastTestedAt = now;
      supplier.lastLatencyMs = latency;
      supplier.lastError = "Simulated sandbox gateway timeout (api_error scenario active).";
      appendAudit(params.adminEmail, "SUB_SUPPLIER_TEST", supplier.id, "error", supplier.lastError);
      saveStore();
      return { ok: false, latencyMs: latency, message: supplier.lastError, supplier: toPublicSupplierView(supplier) };
    }
    supplier.connectionStatus = "connected_sandbox";
    supplier.lastTestedAt = now;
    supplier.lastLatencyMs = latency;
    supplier.lastError = undefined;
    appendAudit(
      params.adminEmail,
      "SUB_SUPPLIER_TEST",
      supplier.id,
      "success",
      `Sandbox subscription adapter verified (${latency}ms, scenario=${supplier.sandboxScenario}).`,
    );
    saveStore();
    return {
      ok: true,
      latencyMs: latency,
      message: `Sandbox connection OK (${latency}ms, scenario: ${supplier.sandboxScenario}).`,
      supplier: toPublicSupplierView(supplier),
    };
  }

  const { apiKey } = getSupplierApiKey(supplier.id);
  if (!apiKey) {
    supplier.connectionStatus = "awaiting_credentials";
    supplier.lastTestedAt = now;
    supplier.lastError = `Missing server-side API key (${CANONICAL_SUBSCRIPTION_API_KEY_ENV}). Configure it in Settings > Secrets before testing live API.`;
    appendAudit(params.adminEmail, "SUB_SUPPLIER_TEST", supplier.id, "blocked", supplier.lastError);
    saveStore();
    return { ok: false, latencyMs: 0, message: supplier.lastError, supplier: toPublicSupplierView(supplier) };
  }

  if (!isSafeHttpsUrl(supplier.apiBaseUrl)) {
    supplier.connectionStatus = "error";
    supplier.lastTestedAt = now;
    supplier.lastError = "Invalid or restricted supplier API URL.";
    saveStore();
    return { ok: false, latencyMs: 0, message: supplier.lastError, supplier: toPublicSupplierView(supplier) };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(`${supplier.apiBaseUrl.replace(/\/$/, "")}/health`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      redirect: "error",
      signal: controller.signal,
    });
    clearTimeout(timer);
    const latency = Date.now() - started;
    if (!resp.ok) {
      supplier.connectionStatus = "error";
      supplier.lastTestedAt = now;
      supplier.lastLatencyMs = latency;
      supplier.lastError = `Partner endpoint returned HTTP ${resp.status}.`;
      appendAudit(params.adminEmail, "SUB_SUPPLIER_TEST", supplier.id, "error", supplier.lastError);
      saveStore();
      return { ok: false, latencyMs: latency, message: supplier.lastError, supplier: toPublicSupplierView(supplier) };
    }
    supplier.connectionStatus = "connected_live";
    supplier.lastTestedAt = now;
    supplier.lastLatencyMs = latency;
    supplier.lastError = undefined;
    appendAudit(params.adminEmail, "SUB_SUPPLIER_TEST", supplier.id, "success", `Live partner health check HTTP ${resp.status} (${latency}ms).`);
    saveStore();
    return {
      ok: true,
      latencyMs: latency,
      message: `Authorised partner API reachable (HTTP ${resp.status}, ${latency}ms).`,
      supplier: toPublicSupplierView(supplier),
    };
  } catch (err: unknown) {
    const latency = Date.now() - started;
    const msg = err instanceof Error ? err.message : "Network error contacting partner API.";
    supplier.connectionStatus = "error";
    supplier.lastTestedAt = now;
    supplier.lastLatencyMs = latency;
    supplier.lastError = msg;
    appendAudit(params.adminEmail, "SUB_SUPPLIER_TEST", supplier.id, "error", msg);
    saveStore();
    return { ok: false, latencyMs: latency, message: msg, supplier: toPublicSupplierView(supplier) };
  }
}

// =========================================================================
// 2. SUBSCRIPTION PRODUCT MANAGEMENT
// =========================================================================

export function upsertSubscriptionProduct(params: {
  id?: string;
  title: string;
  brand?: string;
  category: SubscriptionProductRecord["category"];
  description?: string;
  supplierId: string;
  supplierProductSku?: string;
  durationDays: number;
  durationLabel?: string;
  sellingPriceUsd: number;
  supplierCostUsd: number;
  renewalSupported?: boolean;
  autoRenewEligible?: boolean;
  cancellationSupported?: boolean;
  availability?: SubscriptionProductRecord["availability"];
  published?: boolean;
  fulfilmentMethod?: SubscriptionFulfilmentMethod;
  authorisedResaleConfirmed?: boolean;
  termsSummary?: string;
  adminEmail: string;
}): { ok: true; product: SubscriptionProductRecord } | { ok: false; error: string } {
  const title = params.title.trim().slice(0, 140);
  if (!title) return { ok: false, error: "Subscription product title is required." };

  const supplier = subStore.suppliers.find((s) => s.id === params.supplierId);
  if (!supplier) return { ok: false, error: `Selected supplier "${params.supplierId}" does not exist.` };

  const sellingPriceUsd = Number(params.sellingPriceUsd);
  const supplierCostUsd = Number(params.supplierCostUsd);
  const durationDays = Math.max(1, Math.min(3650, Math.round(Number(params.durationDays || 30))));
  if (!Number.isFinite(sellingPriceUsd) || sellingPriceUsd < 0) {
    return { ok: false, error: "Valid non-negative selling price is required." };
  }
  if (!Number.isFinite(supplierCostUsd) || supplierCostUsd < 0) {
    return { ok: false, error: "Valid non-negative supplier cost is required." };
  }

  // Enforce commercial authorisation check; never allow publishing unauthorised/shared credentials
  const lowerCombined = `${title} ${params.description || ""} ${params.termsSummary || ""}`.toLowerCase();
  if (/(cracked|stolen|shared login|hacked|pirated|nulled)/.test(lowerCombined)) {
    return {
      ok: false,
      error: "Policy violation: OGS Market strictly prohibits shared logins, cracked, or unauthorised subscription credentials.",
    };
  }

  const authorisedResaleConfirmed = Boolean(params.authorisedResaleConfirmed);
  if (params.published && !authorisedResaleConfirmed) {
    return {
      ok: false,
      error: "You must confirm authorised commercial supply before publishing a subscription product.",
    };
  }

  const estimatedProfitUsd = Number((sellingPriceUsd - supplierCostUsd).toFixed(2));
  const durationLabel =
    (params.durationLabel || "").trim().slice(0, 64) ||
    (durationDays === 365 ? "12 Months (365 Days)" : durationDays === 180 ? "6 Months (180 Days)" : `${durationDays} Days`);
  const now = new Date().toISOString();

  const existing = params.id ? subStore.products.find((p) => p.id === params.id) : undefined;
  if (existing) {
    existing.title = title;
    existing.brand = (params.brand || existing.brand || title.split(" ")[0]).trim().slice(0, 64);
    existing.category = params.category || existing.category;
    existing.description = (params.description ?? existing.description).trim().slice(0, 600);
    existing.supplierId = supplier.id;
    existing.supplierProductSku = (params.supplierProductSku || existing.supplierProductSku).trim().slice(0, 64);
    existing.durationDays = durationDays;
    existing.durationLabel = durationLabel;
    existing.sellingPriceUsd = Number(sellingPriceUsd.toFixed(2));
    existing.supplierCostUsd = Number(supplierCostUsd.toFixed(2));
    existing.estimatedProfitUsd = estimatedProfitUsd;
    if (typeof params.renewalSupported === "boolean") existing.renewalSupported = params.renewalSupported;
    if (typeof params.autoRenewEligible === "boolean") existing.autoRenewEligible = params.autoRenewEligible;
    if (typeof params.cancellationSupported === "boolean") existing.cancellationSupported = params.cancellationSupported;
    if (params.availability) existing.availability = params.availability;
    if (typeof params.published === "boolean") existing.published = params.published;
    if (params.fulfilmentMethod) existing.fulfilmentMethod = params.fulfilmentMethod;
    existing.authorisedResaleConfirmed = authorisedResaleConfirmed;
    if (params.termsSummary !== undefined) existing.termsSummary = params.termsSummary.trim().slice(0, 400);
    existing.updatedAt = now;

    appendAudit(
      params.adminEmail,
      "SUB_PRODUCT_UPDATED",
      existing.id,
      "success",
      `Updated "${existing.title}" (sell=$${existing.sellingPriceUsd}, private cost updated, published=${existing.published}).`,
    );
    saveStore();
    persistSubscriptionProductSplit(existing);
    return { ok: true, product: existing };
  }

  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 36) || "sub-plan";
  const record: SubscriptionProductRecord = {
    id: `${slug}-${crypto.randomBytes(2).toString("hex")}`,
    title,
    brand: (params.brand || title.split(" ")[0] || "OGS Partner").trim().slice(0, 64),
    category: params.category || "Productivity Tools",
    description: (params.description || "Authorised subscription plan provisioned to verified customers.").trim().slice(0, 600),
    supplierId: supplier.id,
    supplierProductSku: (params.supplierProductSku || `AUTH-${slug.toUpperCase()}`).trim().slice(0, 64),
    durationDays,
    durationLabel,
    sellingPriceUsd: Number(sellingPriceUsd.toFixed(2)),
    supplierCostUsd: Number(supplierCostUsd.toFixed(2)),
    estimatedProfitUsd,
    renewalSupported: params.renewalSupported ?? true,
    autoRenewEligible: params.autoRenewEligible ?? false,
    cancellationSupported: params.cancellationSupported ?? true,
    availability: params.availability || "available",
    published: Boolean(params.published && authorisedResaleConfirmed),
    fulfilmentMethod: params.fulfilmentMethod || "authorised_seat_invite",
    authorisedResaleConfirmed,
    termsSummary:
      (params.termsSummary || "").trim().slice(0, 400) ||
      "Authorised commercial subscription license. Requires verified payment before activation.",
    createdAt: now,
    updatedAt: now,
  };

  subStore.products.unshift(record);
  appendAudit(
    params.adminEmail,
    "SUB_PRODUCT_CREATED",
    record.id,
    "success",
    `Created subscription "${record.title}" via ${supplier.name} (sell=$${record.sellingPriceUsd}, private cost stored).`,
  );
  saveStore();
  persistSubscriptionProductSplit(record);
  return { ok: true, product: record };
}

// =========================================================================
// 3. SUPPLIER ADAPTER DISPATCH (AVAILABILITY, ACTIVATION, RENEWAL, CANCEL)
// =========================================================================

async function callSupplierAvailability(
  supplier: SubscriptionSupplierRecord,
  product: SubscriptionProductRecord,
): Promise<{ available: boolean; reason?: string; credentialError?: boolean }> {
  if (!supplier.active || !supplier.authorisedResaleVerified) {
    return {
      available: false,
      reason: `Supplier "${supplier.name}" is inactive or awaiting commercial resale approval.`,
    };
  }
  if (product.availability !== "available") {
    return {
      available: false,
      reason: `Plan "${product.title}" is currently ${product.availability}.`,
    };
  }
  if (supplier.isSandboxMock) {
    if (supplier.sandboxScenario === "out_of_stock") {
      return { available: false, reason: "Sandbox supplier reported zero remaining commercial license quota." };
    }
    return { available: true };
  }
  const { apiKey } = getSupplierApiKey(supplier.id);
  if (!apiKey) {
    return {
      available: false,
      credentialError: true,
      reason: `Live API key (${CANONICAL_SUBSCRIPTION_API_KEY_ENV}) missing for "${supplier.name}".`,
    };
  }
  if (!isSafeHttpsUrl(supplier.apiBaseUrl)) {
    return { available: false, reason: `Live supplier "${supplier.name}" requires a valid public HTTPS base URL.` };
  }
  if (!supplier.supportsAvailabilityCheck) {
    return { available: true };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const url = `${supplier.apiBaseUrl.replace(/\/$/, "")}/subscriptions/availability?sku=${encodeURIComponent(product.supplierProductSku)}`;
    const resp = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      redirect: "error",
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (resp.status === 401 || resp.status === 403) {
      supplier.connectionStatus = "error";
      supplier.lastError = `HTTP ${resp.status}: Subscription supplier rejected ${CANONICAL_SUBSCRIPTION_API_KEY_ENV}.`;
      return {
        available: false,
        credentialError: true,
        reason: `Supplier rejected configured API key (${CANONICAL_SUBSCRIPTION_API_KEY_ENV}, HTTP ${resp.status}). Verify credentials in Settings → Secrets.`,
      };
    }
    if (!resp.ok) {
      return { available: false, reason: `Supplier availability check returned HTTP ${resp.status}.` };
    }
    const json = (await resp.json().catch(() => ({}))) as { available?: boolean; inStock?: boolean; reason?: string };
    if (json.available === false || json.inStock === false) {
      return { available: false, reason: json.reason || `Supplier reports SKU "${product.supplierProductSku}" unavailable.` };
    }
    return { available: true };
  } catch (err: unknown) {
    return {
      available: false,
      reason: `Could not verify live supplier availability: ${err instanceof Error ? err.message : "network error"}.`,
    };
  }
}

async function dispatchSupplierActivation(params: {
  supplier: SubscriptionSupplierRecord;
  product: SubscriptionProductRecord;
  customerEmail: string;
  customerName: string;
  idempotencyKey: string;
  orderRef: string;
}): Promise<{
  outcome: "active" | "pending" | "failed";
  supplierTxRef?: string;
  activationInstruction?: string;
  activationMode?: "automatic" | "awaiting_manual_supplier";
  credentialError?: boolean;
  safeToRetry: boolean;
  error?: string;
}> {
  const started = Date.now();
  const { supplier, product } = params;

  const avail = await callSupplierAvailability(supplier, product);
  if (!avail.available) {
    updateSupplierMetrics(supplier, "activation_fail", Date.now() - started, avail.reason);
    const transient =
      !avail.credentialError &&
      supplier.active &&
      product.availability === "available" &&
      /network|timeout|abort|5\d\d|429/i.test(avail.reason || "");
    return {
      outcome: "failed",
      safeToRetry: transient,
      credentialError: avail.credentialError,
      activationMode: supplier.active ? "automatic" : "awaiting_manual_supplier",
      error: avail.reason || "Supplier plan unavailable.",
    };
  }

  if (supplier.isSandboxMock) {
    const latency = 22 + Math.floor(Math.random() * 25);
    const ref = `SBX-SUB-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

    if (supplier.sandboxScenario === "api_error") {
      const err = `Supplier "${supplier.name}" API temporarily unavailable (simulated 503 timeout). Safe to retry.`;
      updateSupplierMetrics(supplier, "activation_fail", latency, err);
      return { outcome: "failed", safeToRetry: true, activationMode: "automatic", error: err };
    }

    if (supplier.sandboxScenario === "pending_async") {
      updateSupplierMetrics(supplier, "activation_ok", latency);
      return {
        outcome: "pending",
        supplierTxRef: ref,
        safeToRetry: false,
        activationMode: "automatic",
        activationInstruction: `Queued with ${supplier.name} (${ref}). Awaiting asynchronous supplier confirmation webhook before marking active.`,
      };
    }

    updateSupplierMetrics(supplier, "activation_ok", latency);
    const methodLabel =
      product.fulfilmentMethod === "authorised_seat_invite"
        ? `Authorised team seat invite dispatched to ${params.customerEmail}`
        : product.fulfilmentMethod === "authorised_license_key"
          ? `Authorised license provisioned for ${params.customerEmail} (Key Ref: ${ref})`
          : product.fulfilmentMethod === "authorised_voucher_code"
            ? `Authorised single-use redemption voucher assigned (Ref: ${ref})`
            : `Partner API seat active for ${params.customerEmail} (Ref: ${ref})`;

    return {
      outcome: "active",
      supplierTxRef: ref,
      safeToRetry: false,
      activationMode: "automatic",
      activationInstruction: `${methodLabel} • Sandbox Mode Verification Ref: ${ref}`,
    };
  }

  const { apiKey } = getSupplierApiKey(supplier.id);
  if (!apiKey || !isSafeHttpsUrl(supplier.apiBaseUrl)) {
    const err = `Live supplier "${supplier.name}" lacks configured server API key (${CANONICAL_SUBSCRIPTION_API_KEY_ENV}) or HTTPS URL.`;
    updateSupplierMetrics(supplier, "activation_fail", 0, err);
    return {
      outcome: "failed",
      safeToRetry: false,
      credentialError: !apiKey,
      activationMode: "awaiting_manual_supplier",
      error: err,
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(`${supplier.apiBaseUrl.replace(/\/$/, "")}/subscriptions/activate`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": params.idempotencyKey,
      },
      body: JSON.stringify({
        sku: product.supplierProductSku,
        customerEmail: params.customerEmail,
        customerName: params.customerName,
        orderRef: params.orderRef,
        durationDays: product.durationDays,
      }),
      redirect: "error",
      signal: controller.signal,
    });
    clearTimeout(timer);
    const latency = Date.now() - started;
    const data = (await resp.json().catch(() => ({}))) as {
      status?: string;
      transactionRef?: string;
      instruction?: string;
      error?: string;
    };

    if (!resp.ok) {
      const isAuthError = resp.status === 401 || resp.status === 403;
      const isClientSkuError = resp.status === 400 || resp.status === 404 || resp.status === 422;
      const err = isAuthError
        ? `Supplier authentication failed (HTTP ${resp.status}). Verify your single ${CANONICAL_SUBSCRIPTION_API_KEY_ENV} secret on the server.`
        : data.error || `Supplier API activation failed (HTTP ${resp.status}).`;
      if (isAuthError) {
        supplier.connectionStatus = "error";
      }
      updateSupplierMetrics(supplier, "activation_fail", latency, err);
      return {
        outcome: "failed",
        credentialError: isAuthError,
        activationMode: "automatic",
        safeToRetry: !isAuthError && !isClientSkuError && (resp.status >= 500 || resp.status === 429),
        error: err,
      };
    }

    const st = String(data.status || "").toLowerCase();
    updateSupplierMetrics(supplier, "activation_ok", latency);
    if (st === "manual" || st === "manual_review" || st === "awaiting_manual") {
      return {
        outcome: "pending",
        supplierTxRef: data.transactionRef || `PRT-${Date.now().toString(36).toUpperCase()}`,
        safeToRetry: false,
        activationMode: "awaiting_manual_supplier",
        activationInstruction:
          data.instruction || "Awaiting manual processing by the authorised supplier. Not active yet.",
      };
    }
    if (st === "pending" || st === "processing") {
      return {
        outcome: "pending",
        supplierTxRef: data.transactionRef || `PRT-${Date.now().toString(36).toUpperCase()}`,
        safeToRetry: false,
        activationMode: "automatic",
        activationInstruction: data.instruction || "Processing asynchronously with authorised partner.",
      };
    }

    return {
      outcome: "active",
      supplierTxRef: data.transactionRef || `PRT-${Date.now().toString(36).toUpperCase()}`,
      safeToRetry: false,
      activationMode: "automatic",
      activationInstruction: data.instruction || `Activated for ${params.customerEmail}.`,
    };
  } catch (err: unknown) {
    const latency = Date.now() - started;
    const msg = err instanceof Error ? err.message : "Network timeout calling subscription supplier.";
    updateSupplierMetrics(supplier, "activation_fail", latency, msg);
    return { outcome: "failed", safeToRetry: true, activationMode: "automatic", error: msg };
  }
}

async function dispatchSupplierRenewal(params: {
  supplier: SubscriptionSupplierRecord;
  product: SubscriptionProductRecord;
  subscription: CustomerSubscriptionRecord;
  renewalIdempotencyKey: string;
}): Promise<{ ok: boolean; supplierTxRef?: string; credentialError?: boolean; error?: string }> {
  const started = Date.now();
  const { supplier, product, subscription } = params;
  if (!supplier.active || !supplier.authorisedResaleVerified || !supplier.supportsRenewal) {
    const err = `Supplier "${supplier.name}" does not support automated renewal or is inactive.`;
    updateSupplierMetrics(supplier, "renewal_fail", 0, err);
    return { ok: false, error: err };
  }

  if (supplier.isSandboxMock) {
    const latency = 20;
    if (supplier.sandboxScenario === "renewal_fail" || supplier.sandboxScenario === "api_error") {
      const err = `Sandbox supplier rejected renewal request (${supplier.sandboxScenario}).`;
      updateSupplierMetrics(supplier, "renewal_fail", latency, err);
      return { ok: false, error: err };
    }
    const ref = `SBX-REN-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    updateSupplierMetrics(supplier, "renewal_ok", latency);
    return { ok: true, supplierTxRef: ref };
  }

  const { apiKey } = getSupplierApiKey(supplier.id);
  if (!apiKey || !isSafeHttpsUrl(supplier.apiBaseUrl)) {
    const err = `Live API key (${CANONICAL_SUBSCRIPTION_API_KEY_ENV}) missing for supplier "${supplier.name}".`;
    updateSupplierMetrics(supplier, "renewal_fail", 0, err);
    return { ok: false, credentialError: !apiKey, error: err };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(`${supplier.apiBaseUrl.replace(/\/$/, "")}/subscriptions/renew`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": params.renewalIdempotencyKey,
      },
      body: JSON.stringify({
        supplierTxRef: subscription.supplierTxRef,
        sku: product.supplierProductSku,
        customerEmail: subscription.customerEmail,
        durationDays: product.durationDays,
      }),
      redirect: "error",
      signal: controller.signal,
    });
    clearTimeout(timer);
    const latency = Date.now() - started;
    const json = (await resp.json().catch(() => ({}))) as { transactionRef?: string; error?: string };
    if (!resp.ok) {
      const isAuthError = resp.status === 401 || resp.status === 403;
      const err = isAuthError
        ? `Supplier authentication failed during renewal (HTTP ${resp.status}). Verify ${CANONICAL_SUBSCRIPTION_API_KEY_ENV}.`
        : json.error || `Supplier renewal HTTP ${resp.status}.`;
      if (isAuthError) {
        supplier.connectionStatus = "error";
      }
      updateSupplierMetrics(supplier, "renewal_fail", latency, err);
      return { ok: false, credentialError: isAuthError, error: err };
    }
    updateSupplierMetrics(supplier, "renewal_ok", latency);
    return { ok: true, supplierTxRef: json.transactionRef || subscription.supplierTxRef };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Network error during renewal.";
    updateSupplierMetrics(supplier, "renewal_fail", Date.now() - started, msg);
    return { ok: false, error: msg };
  }
}

async function dispatchSupplierCancellation(params: {
  supplier: SubscriptionSupplierRecord;
  subscription: CustomerSubscriptionRecord;
}): Promise<{ ok: boolean; error?: string }> {
  const { supplier, subscription } = params;
  if (!supplier.supportsCancellation) {
    return { ok: true }; // Record local cancellation & halt renewals cleanly
  }
  if (supplier.isSandboxMock) {
    return { ok: true };
  }
  const { apiKey } = getSupplierApiKey(supplier.id);
  if (!apiKey || !isSafeHttpsUrl(supplier.apiBaseUrl)) {
    return { ok: true };
  }
  try {
    const resp = await fetch(`${supplier.apiBaseUrl.replace(/\/$/, "")}/subscriptions/cancel`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        subscriptionId: subscription.subscriptionId,
        supplierTxRef: subscription.supplierTxRef,
        customerEmail: subscription.customerEmail,
      }),
      redirect: "error",
    });
    if (!resp.ok) {
      return { ok: false, error: `Partner cancel returned HTTP ${resp.status}.` };
    }
    return { ok: true };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error cancelling at supplier." };
  }
}

function isWhatsAppConfigured(): boolean {
  return Boolean(isUsableSecret(process.env.WHATSAPP_API_TOKEN));
}

async function recordCustomerNotification(
  sub: CustomerSubscriptionRecord,
  supplierName: string,
  event: SubscriptionNotificationEvent,
  title: string,
  message: string,
  dedupeKey?: string,
): Promise<EmailDispatchLog | null> {
  const effectiveKey = dedupeKey || `${sub.subscriptionId}::${event}::${sub.renewalCount}`;
  if (subStore.notificationDedupeKeys.includes(effectiveKey)) {
    return null;
  }
  subStore.notificationDedupeKeys.unshift(effectiveKey);

  const emailLog = await sendSubscriptionLifecycleEmail({
    event,
    customerEmail: sub.customerEmail,
    customerName: sub.customerName,
    orderRef: sub.orderRef,
    productId: sub.productId,
    productTitle: sub.productTitle,
    subscriptionId: sub.subscriptionId,
    supplierName,
    supplierTxRef: sub.supplierTxRef,
    startDate: sub.startDate,
    expirationDate: sub.expirationDate,
    detailNote: message,
  });

  const whatsappStatus: SubscriptionCustomerNotification["whatsappStatus"] = isWhatsAppConfigured()
    ? "queued_provider_pending"
    : "not_configured";

  sub.notifications.unshift({
    id: `SNOT-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
    timestamp: new Date().toISOString(),
    event,
    title,
    message,
    detail: message,
    dedupeKey: effectiveKey,
    emailStatus: emailLog.status,
    emailDetail: emailLog.detail,
    whatsappStatus,
  });
  if (sub.notifications.length > 40) sub.notifications.length = 40;
  return emailLog;
}

// =========================================================================
// 4. PAYMENT-GATED AUTOMATIC ACTIVATION (IDEMPOTENT)
// =========================================================================

export async function activateSubscriptionsForVerifiedOrder(params: {
  orderRef: string;
  txRef: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  verifiedByServer: boolean;
  paymentStatus: string;
  itemTitles: string[];
  subscriptionItems?: { productId?: string; title?: string; qty?: number; activationEmail?: string }[];
}): Promise<{
  processed: CustomerSubscriptionRecord[];
  duplicateSkipped: number;
  deniedReason?: string;
}> {
  if (!params.verifiedByServer || params.paymentStatus !== "succeeded") {
    appendAudit(
      "payment-gate",
      "SUB_ACTIVATION_BLOCKED_UNPAID",
      params.orderRef,
      "blocked",
      `Blocked subscription activation for ${params.orderRef}: verifiedByServer=${params.verifiedByServer}, status=${params.paymentStatus}.`,
    );
    return {
      processed: [],
      duplicateSkipped: 0,
      deniedReason: `Payment is not server-verified (status=${params.paymentStatus}). Subscriptions remain locked.`,
    };
  }

  // Resolve requested subscription products
  const matchedEntries: { product: SubscriptionProductRecord; activationEmail?: string }[] = [];
  if (Array.isArray(params.subscriptionItems) && params.subscriptionItems.length > 0) {
    for (const item of params.subscriptionItems) {
      const found =
        subStore.products.find((p) => p.id === item.productId) ||
        subStore.products.find((p) => item.title && p.title.toLowerCase() === item.title.toLowerCase());
      if (found && !matchedEntries.some((m) => m.product.id === found.id)) {
        matchedEntries.push({ product: found, activationEmail: item.activationEmail });
      }
    }
  }
  if (matchedEntries.length === 0) {
    for (const title of params.itemTitles) {
      const found = subStore.products.find((p) => p.title.toLowerCase() === title.toLowerCase());
      if (found && !matchedEntries.some((m) => m.product.id === found.id)) {
        matchedEntries.push({ product: found });
      }
    }
  }

  if (matchedEntries.length === 0) {
    return { processed: [], duplicateSkipped: 0 };
  }

  const processed: CustomerSubscriptionRecord[] = [];
  let duplicateSkipped = 0;

  for (const entry of matchedEntries) {
    const prod = entry.product;
    const idemKey = `${params.orderRef}::${prod.id}`;
    const existing = subStore.records.find(
      (r) => r.idempotencyKey === idemKey || (r.orderRef === params.orderRef && r.productId === prod.id),
    );
    if (existing) {
      duplicateSkipped += 1;
      appendAudit(
        "idempotency-guard",
        "SUB_DUPLICATE_PREVENTED",
        existing.subscriptionId,
        "blocked",
        `Skipped duplicate activation request for Order ${params.orderRef} (${prod.title}); current status=${existing.status}.`,
      );
      continue;
    }

    const supplier = subStore.suppliers.find((s) => s.id === prod.supplierId);
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const subId = `SUB-${nowMs.toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
    const targetEmail = (entry.activationEmail || params.customerEmail).trim().slice(0, 160);

    const record: CustomerSubscriptionRecord = {
      subscriptionId: subId,
      idempotencyKey: idemKey,
      orderRef: params.orderRef,
      txRef: params.txRef,
      userId: params.userId,
      customerName: params.customerName.slice(0, 120),
      customerEmail: targetEmail,
      productId: prod.id,
      productTitle: prod.title,
      category: prod.category,
      supplierId: prod.supplierId,
      supplierName: supplier?.name || "Unknown Supplier",
      fulfilmentMethod: prod.fulfilmentMethod,
      status: "pending_activation",
      sellingPriceUsd: prod.sellingPriceUsd,
      supplierCostUsd: prod.supplierCostUsd,
      estimatedProfitUsd: prod.estimatedProfitUsd,
      confirmedRevenueUsd: prod.sellingPriceUsd,
      paymentVerified: true,
      renewalCount: 0,
      autoRenewAgreed: false,
      renewalSupported: prod.renewalSupported,
      cancellationSupported: prod.cancellationSupported,
      activationAttempts: 1,
      maxSafeRetries: 3,
      safeToRetry: false,
      adminAlertRequired: false,
      reminderSentCycle: -1,
      expiryNoticeSent: false,
      notifications: [],
      createdAt: now,
      updatedAt: now,
    };

    if (!supplier || !prod.authorisedResaleConfirmed) {
      record.status = "failed_activation";
      record.activationMode = "awaiting_manual_supplier";
      record.lastError = !supplier
        ? `Assigned supplier "${prod.supplierId}" not found.`
        : "Product is missing confirmed commercial resale authorization.";
      record.adminAlertRequired = true;
      record.safeToRetry = false;
      await recordCustomerNotification(
        record,
        record.supplierName,
        "subscription_order_confirmed",
        "Subscription Order Confirmed",
        `Payment verified (Ref: ${params.txRef}) for ${prod.title}. Fulfilment queued for review.`,
        `${idemKey}::order_confirmed`,
      );
      await recordCustomerNotification(
        record,
        record.supplierName,
        "subscription_failed",
        "Activation Issue — Support Alerted",
        record.lastError,
        `${idemKey}::failed::initial`,
      );
      appendAudit("subscription-fulfilment", "SUB_ACTIVATION_FAILED", subId, "error", record.lastError);
      subStore.records.unshift(record);
      processed.push(record);
      continue;
    }

    await recordCustomerNotification(
      record,
      supplier.name,
      "subscription_order_confirmed",
      "Subscription Order Confirmed",
      `Payment verified (Ref: ${params.txRef}) for ${prod.title}. Submitted to ${supplier.name} for authorised activation.`,
      `${idemKey}::order_confirmed`,
    );

    const res = await dispatchSupplierActivation({
      supplier,
      product: prod,
      customerEmail: targetEmail,
      customerName: params.customerName,
      idempotencyKey: idemKey,
      orderRef: params.orderRef,
    });

    record.supplierTxRef = res.supplierTxRef;
    record.activationInstruction = res.activationInstruction;
    record.activationMode = res.activationMode || "automatic";
    record.credentialError = res.credentialError;
    record.safeToRetry = res.safeToRetry;

    if (res.outcome === "active") {
      const startIso = new Date(nowMs).toISOString();
      const expMs = nowMs + prod.durationDays * 86_400_000;
      const expIso = new Date(expMs).toISOString();
      const remIso = new Date(Math.max(nowMs, expMs - 7 * 86_400_000)).toISOString();
      record.status = "active";
      record.startDate = startIso;
      record.expirationDate = expIso;
      record.nextRenewalReminderDate = remIso;
      record.adminAlertRequired = false;
      await recordCustomerNotification(
        record,
        supplier.name,
        "subscription_activated",
        "Subscription Active",
        res.activationInstruction || `Activated through ${expIso.slice(0, 10)}.`,
        `${idemKey}::activated`,
      );
      appendAudit(
        "subscription-fulfilment",
        "SUB_ACTIVATED",
        subId,
        "success",
        `Activated ${prod.title} for ${targetEmail} via ${supplier.name} (Supplier Ref: ${res.supplierTxRef}).`,
      );
    } else if (res.outcome === "pending") {
      record.status = "pending_activation";
      record.adminAlertRequired = res.activationMode === "awaiting_manual_supplier";
      await recordCustomerNotification(
        record,
        supplier.name,
        "subscription_pending",
        res.activationMode === "awaiting_manual_supplier" ? "Awaiting Supplier Processing" : "Activation In Progress",
        res.activationInstruction || "Queued with authorised supplier; awaiting confirmation webhook.",
        `${idemKey}::pending`,
      );
      appendAudit(
        "subscription-fulfilment",
        "SUB_PENDING_SUPPLIER",
        subId,
        "pending",
        `Queued ${prod.title} for ${targetEmail} with ${supplier.name} (Ref: ${res.supplierTxRef}, mode=${record.activationMode}).`,
      );
    } else {
      record.status = "failed_activation";
      record.lastError = res.error || "Supplier rejected subscription activation.";
      record.adminAlertRequired = true;
      await recordCustomerNotification(
        record,
        supplier.name,
        "subscription_failed",
        "Activation Failed — Admin Notified",
        record.lastError,
        `${idemKey}::failed::attempt-1`,
      );
      appendAudit(
        "subscription-fulfilment",
        "SUB_ACTIVATION_FAILED",
        subId,
        "error",
        `Activation failed for ${prod.title} (${targetEmail}): ${record.lastError}`,
      );
    }

    subStore.records.unshift(record);
    processed.push(record);
  }

  saveStore();
  return { processed, duplicateSkipped };
}

// =========================================================================
// 5. LIFECYCLE SWEEPER (EXPIRATION + 7-DAY RENEWAL REMINDERS)
// =========================================================================

export async function evaluateSubscriptionLifecycle(params?: {
  nowOverrideMs?: number;
  actor?: string;
}): Promise<{ expiredCount: number; remindersSent: number }> {
  const nowMs = params?.nowOverrideMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  let expiredCount = 0;
  let remindersSent = 0;

  for (const sub of subStore.records) {
    if (!sub.expirationDate) continue;
    const expMs = Date.parse(sub.expirationDate);
    if (Number.isNaN(expMs)) continue;

    if ((sub.status === "active" || sub.status === "expiring_soon") && nowMs >= expMs) {
      sub.status = "expired";
      sub.updatedAt = nowIso;
      if (!sub.expiryNoticeSent) {
        sub.expiryNoticeSent = true;
        await recordCustomerNotification(
          sub,
          sub.supplierName,
          "subscription_expired",
          "Subscription Expired",
          `Your billing term for ${sub.productTitle} ended on ${sub.expirationDate.slice(0, 10)}.`,
        );
        appendAudit(
          params?.actor || "lifecycle-monitor",
          "SUB_EXPIRED",
          sub.subscriptionId,
          "success",
          `Marked ${sub.productTitle} (${sub.subscriptionId}) expired as of ${sub.expirationDate.slice(0, 10)}.`,
        );
      }
      expiredCount += 1;
      continue;
    }

    const daysRemaining = (expMs - nowMs) / 86_400_000;
    if (sub.status === "active" && daysRemaining > 0 && daysRemaining <= 7) {
      sub.status = "expiring_soon";
      sub.updatedAt = nowIso;
      if (sub.reminderSentCycle !== sub.renewalCount) {
        sub.reminderSentCycle = sub.renewalCount;
        await recordCustomerNotification(
          sub,
          sub.supplierName,
          "subscription_expiring_soon",
          "Upcoming Expiration Reminder",
          `Expires on ${sub.expirationDate.slice(0, 10)}. ${
            sub.autoRenewAgreed
              ? "Auto-renewal preference is enabled; payment verification will be required at renewal."
              : "Visit My Account > Subscriptions to renew anytime."
          }`,
        );
        remindersSent += 1;
      }
    }
  }

  saveStore();
  return { expiredCount, remindersSent };
}

// =========================================================================
// 6. RENEWALS, CANCELLATIONS, RETRIES & REFUND REVOCATION
// =========================================================================

export function updateCustomerRenewalAgreement(params: {
  subscriptionId: string;
  requesterUid: string;
  requesterEmail: string;
  isSuperAdmin: boolean;
  agreed: boolean;
  agreementDisclosureAccepted?: boolean;
}): { ok: true; subscription: CustomerSubscriptionRecord } | { ok: false; statusCode: number; error: string } {
  const sub = subStore.records.find((r) => r.subscriptionId === params.subscriptionId);
  if (!sub) return { ok: false, statusCode: 404, error: "Subscription not found." };

  const owns =
    params.isSuperAdmin ||
    (sub.userId !== "guest" && sub.userId === params.requesterUid) ||
    (Boolean(params.requesterEmail) && sub.customerEmail.toLowerCase() === params.requesterEmail.toLowerCase());
  if (!owns) return { ok: false, statusCode: 403, error: "Forbidden: You do not own this subscription." };

  if (params.agreed && !params.agreementDisclosureAccepted) {
    return {
      ok: false,
      statusCode: 400,
      error: "Explicit customer renewal consent acknowledgement is required before enabling renewal authorization.",
    };
  }
  if (params.agreed && !sub.renewalSupported) {
    return { ok: false, statusCode: 400, error: "This subscription plan does not support renewals." };
  }

  const now = new Date().toISOString();
  sub.autoRenewAgreed = Boolean(params.agreed);
  sub.renewalAgreementAt = params.agreed ? now : undefined;
  sub.renewalAgreementText = params.agreed
    ? "Customer explicitly authorized renewal eligibility and verified payment per cycle."
    : undefined;
  sub.updatedAt = now;

  appendAudit(
    params.requesterEmail || params.requesterUid,
    params.agreed ? "SUB_RENEWAL_AUTHORIZED" : "SUB_RENEWAL_OPT_OUT",
    sub.subscriptionId,
    "success",
    params.agreed
      ? `Customer accepted renewal terms for ${sub.productTitle}.`
      : `Customer opted out of renewal authorization for ${sub.productTitle}.`,
  );
  saveStore();
  return { ok: true, subscription: sub };
}

export async function renewCustomerSubscription(params: {
  subscriptionId: string;
  requesterUid: string;
  requesterEmail: string;
  isSuperAdmin: boolean;
  renewalTxRef: string;
}): Promise<{ ok: true; subscription: CustomerSubscriptionRecord } | { ok: false; statusCode: number; error: string }> {
  const sub = subStore.records.find((r) => r.subscriptionId === params.subscriptionId);
  if (!sub) return { ok: false, statusCode: 404, error: "Subscription not found." };

  const owns =
    params.isSuperAdmin ||
    (sub.userId !== "guest" && sub.userId === params.requesterUid) ||
    (Boolean(params.requesterEmail) && sub.customerEmail.toLowerCase() === params.requesterEmail.toLowerCase());
  if (!owns) return { ok: false, statusCode: 403, error: "Forbidden: You do not own this subscription." };

  if (!sub.renewalSupported) {
    return { ok: false, statusCode: 400, error: "This product plan does not support renewal." };
  }
  if (sub.status === "cancelled" || sub.status === "revoked" || sub.status === "failed_activation") {
    return { ok: false, statusCode: 400, error: `Cannot renew a subscription in status "${sub.status}".` };
  }
  if (!sub.autoRenewAgreed) {
    return {
      ok: false,
      statusCode: 400,
      error: "Explicit renewal authorization agreement is required before processing renewal.",
    };
  }

  // Verify the renewal payment transaction on the server (zero silent / unverified renewals)
  const tx = getTransactionForFulfilmentCheck(params.renewalTxRef);
  if (!tx || !tx.verifiedByServer || tx.status !== "succeeded") {
    return {
      ok: false,
      statusCode: 400,
      error: "Verified server payment is required before executing subscription renewal.",
    };
  }

  // Local idempotency guard: prevent reusing the same renewal payment reference twice
  if (subStore.processedRenewalTxRefs.includes(tx.txRef)) {
    appendAudit(
      "idempotency-guard",
      "SUB_RENEWAL_DUPLICATE_BLOCKED",
      sub.subscriptionId,
      "blocked",
      `Blocked duplicate renewal attempt using already-processed payment ref ${tx.txRef}.`,
    );
    saveStore();
    return {
      ok: false,
      statusCode: 409,
      error: `Payment reference ${tx.txRef} has already been processed for a subscription renewal.`,
    };
  }

  const product = subStore.products.find((p) => p.id === sub.productId);
  const supplier = subStore.suppliers.find((s) => s.id === sub.supplierId);
  if (!product || !supplier) {
    return { ok: false, statusCode: 400, error: "Associated subscription product or supplier is no longer configured." };
  }

  const renewalCycleKey = `${sub.subscriptionId}::renew-${sub.renewalCount + 1}::${tx.txRef}`;
  const outcome = await dispatchSupplierRenewal({
    supplier,
    product,
    subscription: sub,
    renewalIdempotencyKey: renewalCycleKey,
  });

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  if (!outcome.ok) {
    sub.lastError = outcome.error || "Supplier renewal failed.";
    sub.credentialError = outcome.credentialError;
    sub.adminAlertRequired = true;
    sub.updatedAt = nowIso;
    await recordCustomerNotification(
      sub,
      supplier.name,
      "subscription_renewal_failed",
      "Renewal Unsuccessful",
      sub.lastError,
      `${renewalCycleKey}::failed`,
    );
    appendAudit(
      params.requesterEmail || params.requesterUid,
      "SUB_RENEWAL_FAILED",
      sub.subscriptionId,
      "error",
      `Renewal failed for ${sub.productTitle}: ${sub.lastError}`,
    );
    saveStore();
    return { ok: false, statusCode: 502, error: sub.lastError };
  }

  subStore.processedRenewalTxRefs.unshift(tx.txRef);
  const baseMs = sub.expirationDate ? Math.max(nowMs, Date.parse(sub.expirationDate)) : nowMs;
  const nextExpMs = baseMs + product.durationDays * 86_400_000;
  const nextExpIso = new Date(nextExpMs).toISOString();
  sub.status = "active";
  sub.expirationDate = nextExpIso;
  sub.nextRenewalReminderDate = new Date(Math.max(nowMs, nextExpMs - 7 * 86_400_000)).toISOString();
  sub.renewalCount += 1;
  sub.expiryNoticeSent = false;
  sub.supplierTxRef = outcome.supplierTxRef || sub.supplierTxRef;
  sub.confirmedRevenueUsd = Number((sub.confirmedRevenueUsd + product.sellingPriceUsd).toFixed(2));
  sub.lastError = undefined;
  sub.credentialError = false;
  sub.adminAlertRequired = false;
  sub.updatedAt = nowIso;

  await recordCustomerNotification(
    sub,
    supplier.name,
    "subscription_renewed",
    "Subscription Renewed",
    `Extended until ${nextExpIso.slice(0, 10)} (Payment Ref: ${tx.txRef}, Supplier Ref: ${sub.supplierTxRef}).`,
    `${renewalCycleKey}::renewed`,
  );
  appendAudit(
    params.requesterEmail || params.requesterUid,
    "SUB_RENEWED",
    sub.subscriptionId,
    "success",
    `Renewed ${sub.productTitle} (#${sub.renewalCount}) through ${nextExpIso.slice(0, 10)} using verified payment ${tx.txRef}.`,
  );
  saveStore();
  return { ok: true, subscription: sub };
}

export async function cancelCustomerSubscription(params: {
  subscriptionId: string;
  requesterUid: string;
  requesterEmail: string;
  isSuperAdmin: boolean;
  reason?: string;
}): Promise<{ ok: true; subscription: CustomerSubscriptionRecord } | { ok: false; statusCode: number; error: string }> {
  const sub = subStore.records.find((r) => r.subscriptionId === params.subscriptionId);
  if (!sub) return { ok: false, statusCode: 404, error: "Subscription not found." };

  const owns =
    params.isSuperAdmin ||
    (sub.userId !== "guest" && sub.userId === params.requesterUid) ||
    (Boolean(params.requesterEmail) && sub.customerEmail.toLowerCase() === params.requesterEmail.toLowerCase());
  if (!owns) return { ok: false, statusCode: 403, error: "Forbidden: You do not own this subscription." };

  if (!params.isSuperAdmin && !sub.cancellationSupported) {
    return {
      ok: false,
      statusCode: 400,
      error: "Self-service cancellation is not supported for this plan. Please contact support.",
    };
  }
  if (sub.status === "cancelled" || sub.status === "revoked") {
    return { ok: true, subscription: sub };
  }

  const supplier = subStore.suppliers.find((s) => s.id === sub.supplierId);
  if (supplier) {
    const cancelRes = await dispatchSupplierCancellation({ supplier, subscription: sub });
    if (!cancelRes.ok && !params.isSuperAdmin) {
      return { ok: false, statusCode: 502, error: cancelRes.error || "Supplier rejected cancellation." };
    }
  }

  const now = new Date().toISOString();
  sub.status = "cancelled";
  sub.autoRenewAgreed = false;
  sub.cancelledAt = now;
  sub.cancellationReason = (params.reason || "Cancelled upon customer request").slice(0, 240);
  sub.updatedAt = now;

  await recordCustomerNotification(
    sub,
    sub.supplierName,
    "subscription_cancelled",
    "Subscription Cancelled",
    sub.cancellationReason,
  );
  appendAudit(
    params.requesterEmail || params.requesterUid,
    "SUB_CANCELLED",
    sub.subscriptionId,
    "success",
    `Cancelled ${sub.productTitle}: ${sub.cancellationReason}`,
  );
  saveStore();
  return { ok: true, subscription: sub };
}

export async function adminRetryFailedSubscription(params: {
  subscriptionId: string;
  adminEmail: string;
}): Promise<{ ok: true; subscription: CustomerSubscriptionRecord } | { ok: false; statusCode: number; error: string }> {
  const sub = subStore.records.find((r) => r.subscriptionId === params.subscriptionId);
  if (!sub) return { ok: false, statusCode: 404, error: "Subscription record not found." };
  if (!sub.paymentVerified) {
    return { ok: false, statusCode: 400, error: "Cannot retry activation for an unverified payment." };
  }
  if (sub.status === "active" || sub.status === "revoked" || sub.status === "cancelled") {
    return { ok: false, statusCode: 400, error: `Cannot retry subscription in state "${sub.status}".` };
  }
  if (sub.activationAttempts >= sub.maxSafeRetries) {
    return {
      ok: false,
      statusCode: 400,
      error: `Maximum safe retry attempts (${sub.maxSafeRetries}) reached. Process a refund or inspect supplier manually.`,
    };
  }

  const prod = subStore.products.find((p) => p.id === sub.productId);
  const sup = subStore.suppliers.find((s) => s.id === sub.supplierId);
  if (!prod || !sup) return { ok: false, statusCode: 400, error: "Missing supplier or product configuration." };

  sub.activationAttempts += 1;
  const retryIdemKey = `${sub.idempotencyKey}::retry-${sub.activationAttempts}`;
  const res = await dispatchSupplierActivation({
    supplier: sup,
    product: prod,
    customerEmail: sub.customerEmail,
    customerName: sub.customerName,
    idempotencyKey: retryIdemKey,
    orderRef: sub.orderRef,
  });

  const nowMs = Date.now();
  sub.updatedAt = new Date(nowMs).toISOString();
  sub.supplierTxRef = res.supplierTxRef || sub.supplierTxRef;
  sub.safeToRetry = res.safeToRetry;
  sub.credentialError = res.credentialError;
  sub.activationMode = res.activationMode || sub.activationMode;

  if (res.outcome === "active") {
    const startIso = new Date(nowMs).toISOString();
    const expMs = nowMs + prod.durationDays * 86_400_000;
    const expIso = new Date(expMs).toISOString();
    sub.status = "active";
    sub.startDate = startIso;
    sub.expirationDate = expIso;
    sub.nextRenewalReminderDate = new Date(Math.max(nowMs, expMs - 7 * 86_400_000)).toISOString();
    sub.activationInstruction = res.activationInstruction;
    sub.lastError = undefined;
    sub.credentialError = false;
    sub.adminAlertRequired = false;
    await recordCustomerNotification(
      sub,
      sup.name,
      "subscription_activated",
      "Subscription Activated After Retry",
      res.activationInstruction || `Activated through ${expIso.slice(0, 10)}.`,
      `${sub.idempotencyKey}::activated`,
    );
    appendAudit(params.adminEmail, "SUB_ADMIN_RETRY_OK", sub.subscriptionId, "success", `Retry #${sub.activationAttempts} succeeded.`);
  } else if (res.outcome === "pending") {
    sub.status = "pending_activation";
    sub.activationInstruction = res.activationInstruction;
    sub.adminAlertRequired = res.activationMode === "awaiting_manual_supplier";
    appendAudit(params.adminEmail, "SUB_ADMIN_RETRY_PENDING", sub.subscriptionId, "pending", "Retry queued asynchronously.");
  } else {
    sub.status = "failed_activation";
    sub.lastError = res.error || "Retry failed at supplier.";
    sub.adminAlertRequired = true;
    await recordCustomerNotification(
      sub,
      sup.name,
      "subscription_failed",
      "Activation Retry Unsuccessful",
      sub.lastError,
      `${sub.idempotencyKey}::failed::attempt-${sub.activationAttempts}`,
    );
    appendAudit(params.adminEmail, "SUB_ADMIN_RETRY_FAILED", sub.subscriptionId, "error", sub.lastError);
  }

  saveStore();
  return { ok: true, subscription: sub };
}

export async function refreshSubscriptionActivationStatus(params: {
  subscriptionId: string;
  requesterUid: string;
  requesterEmail: string;
  isSuperAdmin: boolean;
}): Promise<
  | { ok: true; subscription: CustomerSubscriptionRecord; checkedLiveSupplier: boolean; message: string }
  | { ok: false; statusCode: number; error: string }
> {
  const sub = subStore.records.find((r) => r.subscriptionId === params.subscriptionId);
  if (!sub) return { ok: false, statusCode: 404, error: "Subscription not found." };

  const owns =
    params.isSuperAdmin ||
    (sub.userId !== "guest" && sub.userId === params.requesterUid) ||
    (Boolean(params.requesterEmail) && sub.customerEmail.toLowerCase() === params.requesterEmail.toLowerCase());
  if (!owns) return { ok: false, statusCode: 403, error: "Forbidden: You do not own this subscription." };

  if (sub.status !== "pending_activation") {
    return {
      ok: true,
      subscription: sub,
      checkedLiveSupplier: false,
      message: `Subscription is already in status "${sub.status}".`,
    };
  }

  const supplier = subStore.suppliers.find((s) => s.id === sub.supplierId);
  const product = subStore.products.find((p) => p.id === sub.productId);
  if (!supplier || supplier.isSandboxMock) {
    return {
      ok: true,
      subscription: sub,
      checkedLiveSupplier: false,
      message: "Still awaiting confirmation from the authorised supplier. No active status is assumed.",
    };
  }

  const { apiKey } = getSupplierApiKey(supplier.id);
  if (!apiKey || !isSafeHttpsUrl(supplier.apiBaseUrl) || !sub.supplierTxRef) {
    return {
      ok: true,
      subscription: sub,
      checkedLiveSupplier: false,
      message: "Awaiting supplier webhook or manual confirmation; live status polling is unavailable for this supplier.",
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const url = `${supplier.apiBaseUrl.replace(/\/$/, "")}/subscriptions/status?supplierTxRef=${encodeURIComponent(sub.supplierTxRef)}`;
    const resp = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      redirect: "error",
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) {
      return {
        ok: false,
        statusCode: 502,
        error: `Supplier status check failed (HTTP ${resp.status}). Subscription remains pending.`,
      };
    }
    const data = (await resp.json().catch(() => ({}))) as {
      status?: string;
      instruction?: string;
      error?: string;
    };
    const st = String(data.status || "").toLowerCase();
    const nowMs = Date.now();
    if (st === "active" || st === "succeeded" || st === "completed") {
      const startIso = sub.startDate || new Date(nowMs).toISOString();
      const expMs = nowMs + (product?.durationDays || 30) * 86_400_000;
      sub.status = "active";
      sub.startDate = startIso;
      sub.expirationDate = new Date(expMs).toISOString();
      sub.nextRenewalReminderDate = new Date(Math.max(nowMs, expMs - 7 * 86_400_000)).toISOString();
      sub.activationInstruction =
        typeof data.instruction === "string"
          ? data.instruction.slice(0, 240)
          : sub.activationInstruction || "Confirmed active by supplier status check.";
      sub.adminAlertRequired = false;
      sub.lastError = undefined;
      sub.credentialError = false;
      sub.updatedAt = new Date(nowMs).toISOString();
      await recordCustomerNotification(
        sub,
        supplier.name,
        "subscription_activated",
        "Subscription Confirmed Active",
        sub.activationInstruction,
        `${sub.idempotencyKey}::activated`,
      );
      appendAudit(params.requesterEmail || params.requesterUid, "SUB_STATUS_POLL_ACTIVE", sub.subscriptionId, "success", "Confirmed active via supplier status endpoint.");
      saveStore();
      return { ok: true, subscription: sub, checkedLiveSupplier: true, message: "Supplier confirmed activation is now active." };
    }
    if (st === "failed" || st === "rejected") {
      sub.status = "failed_activation";
      sub.lastError = data.error || "Supplier reported activation failed.";
      sub.adminAlertRequired = true;
      sub.updatedAt = new Date(nowMs).toISOString();
      await recordCustomerNotification(
        sub,
        supplier.name,
        "subscription_failed",
        "Activation Failed",
        sub.lastError,
        `${sub.idempotencyKey}::failed::status-poll`,
      );
      appendAudit(params.requesterEmail || params.requesterUid, "SUB_STATUS_POLL_FAILED", sub.subscriptionId, "error", sub.lastError);
      saveStore();
      return { ok: true, subscription: sub, checkedLiveSupplier: true, message: "Supplier reported activation failed." };
    }
    return {
      ok: true,
      subscription: sub,
      checkedLiveSupplier: true,
      message: "Supplier reports activation is still processing.",
    };
  } catch (err: unknown) {
    return {
      ok: false,
      statusCode: 502,
      error: `Supplier status check error: ${err instanceof Error ? err.message : "network error"}.`,
    };
  }
}

export async function revokeSubscriptionsForOrder(params: {
  orderRef: string;
  reason: string;
  adminEmail: string;
}): Promise<{ revokedCount: number; subscriptions: CustomerSubscriptionRecord[] }> {
  const matches = subStore.records.filter(
    (r) => r.orderRef === params.orderRef && r.status !== "revoked" && r.status !== "cancelled",
  );
  const now = new Date().toISOString();
  for (const sub of matches) {
    const sup = subStore.suppliers.find((s) => s.id === sub.supplierId);
    if (sup) {
      await dispatchSupplierCancellation({ supplier: sup, subscription: sub });
    }
    sub.status = "revoked";
    sub.autoRenewAgreed = false;
    sub.cancelledAt = now;
    sub.cancellationReason = params.reason.slice(0, 240);
    sub.adminAlertRequired = false;
    sub.updatedAt = now;

    await recordCustomerNotification(
      sub,
      sub.supplierName,
      "subscription_cancelled",
      "Subscription Revoked (Refund Approved)",
      params.reason,
    );
    appendAudit(
      params.adminEmail,
      "SUB_REVOKED_REFUND",
      sub.subscriptionId,
      "success",
      `Revoked subscription for order ${params.orderRef}: ${sub.cancellationReason}`,
    );
  }
  saveStore();
  return { revokedCount: matches.length, subscriptions: matches };
}

// =========================================================================
// 7. SUPPLIER ASYNC WEBHOOK HANDLER (HMAC-SHA256 ON RAW BODY)
// =========================================================================

export async function processSubscriptionSupplierWebhook(params: {
  supplierId: string;
  rawBody: Buffer;
  signatureHeader?: string;
  parsedBody: Record<string, unknown>;
}): Promise<{ statusCode: number; ok: boolean; duplicate?: boolean; error?: string; subscription?: CustomerSubscriptionRecord }> {
  const supplier = subStore.suppliers.find((s) => s.id === params.supplierId);
  if (!supplier) {
    return { statusCode: 404, ok: false, error: `Unknown subscription supplier "${params.supplierId}".` };
  }

  const secret = resolveSubscriptionWebhookSecret(supplier.id);
  if (!secret) {
    return {
      statusCode: 503,
      ok: false,
      error: "Optional subscription supplier webhook secret (SUBSCRIPTION_WEBHOOK_SECRET) is not configured on the server.",
    };
  }

  const sigClean = (params.signatureHeader || "").trim().replace(/^sha256=/i, "");
  const expectedSig = crypto.createHmac("sha256", secret).update(params.rawBody).digest("hex");
  const bufA = Buffer.from(sigClean, "utf8");
  const bufB = Buffer.from(expectedSig, "utf8");
  const sigValid = bufA.length > 0 && bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);

  const eventId = String(params.parsedBody.eventId || crypto.createHash("sha256").update(params.rawBody).digest("hex").slice(0, 16));
  const eventType = String(params.parsedBody.event || "activation.update");
  const supplierTxRef = String(params.parsedBody.supplierTxRef || "");

  if (!sigValid) {
    subStore.webhookLogs.unshift({
      id: `SWH-${Date.now()}`,
      timestamp: new Date().toISOString(),
      supplierId: supplier.id,
      eventId,
      eventType,
      supplierTxRef,
      signatureValid: false,
      duplicate: false,
      outcome: "rejected_invalid_signature",
      detail: "Rejected webhook with invalid or missing HMAC-SHA256 signature.",
    });
    saveStore();
    return { statusCode: 401, ok: false, error: "Invalid subscription supplier webhook signature." };
  }

  const dedupKey = `${supplier.id}:${eventId}`;
  if (subStore.processedWebhookKeys.includes(dedupKey)) {
    subStore.webhookLogs.unshift({
      id: `SWH-${Date.now()}`,
      timestamp: new Date().toISOString(),
      supplierId: supplier.id,
      eventId,
      eventType,
      supplierTxRef,
      signatureValid: true,
      duplicate: true,
      outcome: "duplicate_ignored",
      detail: `Duplicate webhook event ${eventId} ignored cleanly.`,
    });
    saveStore();
    return { statusCode: 200, ok: true, duplicate: true };
  }
  subStore.processedWebhookKeys.unshift(dedupKey);

  const sub = subStore.records.find(
    (r) =>
      r.supplierId === supplier.id &&
      (r.supplierTxRef === supplierTxRef || r.subscriptionId === String(params.parsedBody.subscriptionId || "")),
  );

  if (!sub) {
    subStore.webhookLogs.unshift({
      id: `SWH-${Date.now()}`,
      timestamp: new Date().toISOString(),
      supplierId: supplier.id,
      eventId,
      eventType,
      supplierTxRef,
      signatureValid: true,
      duplicate: false,
      outcome: "unmatched_subscription",
      detail: `No subscription matched supplierTxRef="${supplierTxRef}".`,
    });
    saveStore();
    return { statusCode: 200, ok: true };
  }

  const nowMs = Date.now();
  const prod = subStore.products.find((p) => p.id === sub.productId);
  const statusVal = String(params.parsedBody.status || "").toLowerCase();

  // Never allow stale webhooks to overwrite terminal cancelled/revoked states
  if (sub.status === "cancelled" || sub.status === "revoked") {
    subStore.webhookLogs.unshift({
      id: `SWH-${Date.now()}`,
      timestamp: new Date(nowMs).toISOString(),
      supplierId: supplier.id,
      eventId,
      eventType,
      supplierTxRef,
      signatureValid: true,
      duplicate: false,
      outcome: "ignored_terminal_state",
      detail: `Ignored ${eventType} for ${sub.subscriptionId} because subscription is in terminal state "${sub.status}".`,
    });
    saveStore();
    return { statusCode: 200, ok: true, subscription: sub };
  }

  if (statusVal === "active" || eventType === "activation.succeeded") {
    if (sub.status === "active" || sub.status === "expiring_soon") {
      subStore.webhookLogs.unshift({
        id: `SWH-${Date.now()}`,
        timestamp: new Date(nowMs).toISOString(),
        supplierId: supplier.id,
        eventId,
        eventType,
        supplierTxRef,
        signatureValid: true,
        duplicate: false,
        outcome: "ignored_already_active",
        detail: `Subscription ${sub.subscriptionId} is already active; expiration date preserved.`,
      });
      saveStore();
      return { statusCode: 200, ok: true, subscription: sub };
    }
    const startIso = sub.startDate || new Date(nowMs).toISOString();
    const expMs = nowMs + (prod?.durationDays || 30) * 86_400_000;
    const expIso = new Date(expMs).toISOString();
    sub.status = "active";
    sub.startDate = startIso;
    sub.expirationDate = expIso;
    sub.nextRenewalReminderDate = new Date(Math.max(nowMs, expMs - 7 * 86_400_000)).toISOString();
    sub.activationInstruction =
      typeof params.parsedBody.instruction === "string"
        ? params.parsedBody.instruction.slice(0, 240)
        : sub.activationInstruction || "Confirmed via authorised supplier webhook.";
    sub.adminAlertRequired = false;
    sub.credentialError = false;
    sub.lastError = undefined;
    sub.updatedAt = new Date(nowMs).toISOString();
    await recordCustomerNotification(
      sub,
      supplier.name,
      "subscription_activated",
      "Subscription Confirmed Active",
      sub.activationInstruction,
      `${sub.idempotencyKey}::activated`,
    );
  } else if (statusVal === "failed" || eventType === "activation.failed") {
    sub.status = "failed_activation";
    sub.lastError = String(params.parsedBody.reason || "Supplier async activation failed.");
    sub.adminAlertRequired = true;
    sub.safeToRetry = true;
    sub.updatedAt = new Date(nowMs).toISOString();
    await recordCustomerNotification(
      sub,
      supplier.name,
      "subscription_failed",
      "Activation Failed",
      sub.lastError,
      `${sub.idempotencyKey}::failed::webhook-${eventId}`,
    );
  }

  subStore.webhookLogs.unshift({
    id: `SWH-${Date.now()}`,
    timestamp: new Date().toISOString(),
    supplierId: supplier.id,
    eventId,
    eventType,
    supplierTxRef,
    signatureValid: true,
    duplicate: false,
    outcome: "processed",
    detail: `Processed ${eventType} -> subscription ${sub.subscriptionId} (${sub.status}).`,
  });
  saveStore();
  return { statusCode: 200, ok: true, subscription: sub };
}

// =========================================================================
// 8. CUSTOMER & ADMIN QUERIES + ANALYTICS
// =========================================================================

export interface CustomerSubscriptionPublicView {
  subscriptionId: string;
  orderRef: string;
  txRef: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  productId: string;
  productTitle: string;
  category: string;
  supplierName: string;
  fulfilmentMethod: SubscriptionFulfilmentMethod;
  status: CustomerSubscriptionStatus;
  sellingPriceUsd: number;
  startDate?: string;
  expirationDate?: string;
  nextRenewalReminderDate?: string;
  renewalCount: number;
  autoRenewAgreed: boolean;
  renewalAgreementAt?: string;
  renewalAgreementText?: string;
  renewalSupported: boolean;
  cancellationSupported: boolean;
  supplierTxRef?: string;
  activationInstruction?: string;
  activationMode?: "automatic" | "awaiting_manual_supplier";
  lastError?: string;
  cancelledAt?: string;
  cancellationReason?: string;
  notifications: SubscriptionCustomerNotification[];
  createdAt: string;
  updatedAt: string;
}

export function toCustomerSubscriptionView(r: CustomerSubscriptionRecord): CustomerSubscriptionPublicView {
  return {
    subscriptionId: r.subscriptionId,
    orderRef: r.orderRef,
    txRef: r.txRef,
    userId: r.userId,
    customerName: r.customerName,
    customerEmail: r.customerEmail,
    productId: r.productId,
    productTitle: r.productTitle,
    category: r.category,
    supplierName: r.supplierName,
    fulfilmentMethod: r.fulfilmentMethod,
    status: r.status,
    sellingPriceUsd: r.sellingPriceUsd,
    startDate: r.startDate,
    expirationDate: r.expirationDate,
    nextRenewalReminderDate: r.nextRenewalReminderDate,
    renewalCount: r.renewalCount,
    autoRenewAgreed: r.autoRenewAgreed,
    renewalAgreementAt: r.renewalAgreementAt,
    renewalAgreementText: r.renewalAgreementText,
    renewalSupported: r.renewalSupported,
    cancellationSupported: r.cancellationSupported,
    supplierTxRef: r.supplierTxRef,
    activationInstruction: r.activationInstruction,
    activationMode: r.activationMode,
    lastError: r.lastError,
    cancelledAt: r.cancelledAt,
    cancellationReason: r.cancellationReason,
    notifications: r.notifications,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export function getCustomerSubscriptions(params: { userId: string; email?: string }): CustomerSubscriptionPublicView[] {
  const emailLower = (params.email || "").toLowerCase();
  return subStore.records
    .filter(
      (r) =>
        (r.userId !== "guest" && r.userId === params.userId) ||
        (Boolean(emailLower) && r.customerEmail.toLowerCase() === emailLower),
    )
    .map(toCustomerSubscriptionView);
}

export function getSubscriptionAnalyticsSummary() {
  const totalSold = subStore.records.length;
  const active = subStore.records.filter((r) => r.status === "active").length;
  const expiringSoon = subStore.records.filter((r) => r.status === "expiring_soon").length;
  const expired = subStore.records.filter((r) => r.status === "expired").length;
  const pending = subStore.records.filter((r) => r.status === "pending_activation").length;
  const failed = subStore.records.filter((r) => r.status === "failed_activation").length;
  const cancelledOrRevoked = subStore.records.filter((r) => r.status === "cancelled" || r.status === "revoked").length;

  const totalRenewals = subStore.records.reduce((sum, r) => sum + r.renewalCount, 0);
  const renewedRecords = subStore.records.filter((r) => r.renewalCount > 0).length;
  const renewableEligibleCount = subStore.records.filter((r) => r.renewalSupported && r.status !== "revoked").length;

  const settledSubs = subStore.records.filter((r) => r.status !== "revoked");
  const grossConfirmedRevenueUsd = Number(settledSubs.reduce((sum, r) => sum + r.confirmedRevenueUsd, 0).toFixed(2));
  const totalSupplierCostUsd = Number(
    settledSubs.reduce((sum, r) => sum + r.supplierCostUsd * (1 + r.renewalCount), 0).toFixed(2),
  );
  const estimatedNetProfitUsd = Number((grossConfirmedRevenueUsd - totalSupplierCostUsd).toFixed(2));

  const activationSuccessRatePct =
    totalSold > 0 ? Number((((totalSold - failed) / totalSold) * 100).toFixed(1)) : 100;
  const renewalRatePct =
    renewableEligibleCount > 0 ? Number(((renewedRecords / renewableEligibleCount) * 100).toFixed(1)) : 0;
  const expirationRatePct = totalSold > 0 ? Number(((expired / totalSold) * 100).toFixed(1)) : 0;

  return {
    totalSold,
    active,
    expiringSoon,
    expired,
    pending,
    failed,
    cancelledOrRevoked,
    totalRenewals,
    renewalRatePct,
    expirationRatePct,
    activationSuccessRatePct,
    grossConfirmedRevenueUsd,
    totalSupplierCostUsd,
    estimatedNetProfitUsd,
    profitDisclaimer:
      "Estimated profit deducts configured supplier unit costs per verified term from confirmed subscription revenue; verify final gateway fees and commercial distributor invoices in Accounting.",
  };
}

export function getAdminSubscriptionsOverview(filters?: {
  search?: string;
  productId?: string;
  supplierId?: string;
  status?: string;
  fromDate?: string;
  toDate?: string;
  sort?: string;
}) {
  const q = (filters?.search || "").trim().toLowerCase();
  const productFilter = (filters?.productId || "all").trim();
  const supplierFilter = (filters?.supplierId || "all").trim();
  const statusFilter = (filters?.status || "all").toLowerCase();
  const sort = filters?.sort || "newest";
  const fromMs = filters?.fromDate ? Date.parse(filters.fromDate) : NaN;
  const toMs = filters?.toDate ? Date.parse(filters.toDate) + 86_400_000 : NaN;

  let filteredRecords = subStore.records.filter((r) => {
    if (productFilter !== "all" && r.productId !== productFilter) return false;
    if (supplierFilter !== "all" && r.supplierId !== supplierFilter) return false;
    if (statusFilter !== "all" && r.status !== statusFilter) return false;
    const ms = Date.parse(r.createdAt);
    if (!Number.isNaN(fromMs) && ms < fromMs) return false;
    if (!Number.isNaN(toMs) && ms > toMs) return false;
    if (q) {
      const hay = `${r.subscriptionId} ${r.orderRef} ${r.txRef} ${r.customerEmail} ${r.customerName} ${r.productTitle} ${r.supplierName}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  filteredRecords = [...filteredRecords].sort((a, b) => {
    if (sort === "expiring_soon") {
      return (Date.parse(a.expirationDate || "2099-01-01") || 0) - (Date.parse(b.expirationDate || "2099-01-01") || 0);
    }
    if (sort === "revenue_desc") return b.confirmedRevenueUsd - a.confirmedRevenueUsd;
    if (sort === "oldest") return Date.parse(a.createdAt) - Date.parse(b.createdAt);
    return Date.parse(b.createdAt) - Date.parse(a.createdAt);
  });

  const envKeyState = resolveConfiguredSubscriptionApiKey();
  const webhookConfigured = Boolean(
    isUsableSecret(process.env.SUBSCRIPTION_WEBHOOK_SECRET) ||
      subStore.suppliers.some((s) => Boolean(isUsableSecret(secretsMap[s.id]?.webhookSecret))),
  );
  const liveConnected = subStore.suppliers.filter((s) => !s.isSandboxMock && s.active && s.connectionStatus === "connected_live").length;
  const whatsappConfigured = isWhatsAppConfigured();

  return {
    analytics: getSubscriptionAnalyticsSummary(),
    credentialConfig: {
      canonicalEnvVar: CANONICAL_SUBSCRIPTION_API_KEY_ENV,
      singleApiKeyConfigured: envKeyState.configured,
      sourceEnvVar: envKeyState.sourceEnvVar,
      webhookEnvVar: "SUBSCRIPTION_WEBHOOK_SECRET",
      webhookSecretOptional: true,
      webhookSecretConfigured: webhookConfigured,
      liveActivationConnected: liveConnected > 0,
      whatsappConfigured,
      processedRenewalCount: subStore.processedRenewalTxRefs.length,
      manualInterventionCount: subStore.records.filter(
        (r) => r.status === "pending_activation" && r.activationMode === "awaiting_manual_supplier",
      ).length,
    },
    suppliers: subStore.suppliers.map(toPublicSupplierView),
    products: subStore.products,
    records: filteredRecords.slice(0, 150),
    failedQueue: subStore.records.filter((r) => r.status === "failed_activation" || r.adminAlertRequired),
    emailStatus: getEmailServiceStatus(),
    whatsappStatus: {
      configured: whatsappConfigured,
      detail: whatsappConfigured
        ? "WHATSAPP_API_TOKEN present (outbound template dispatch pending provider integration)."
        : "Not configured (add WHATSAPP_API_TOKEN to enable WhatsApp lifecycle reminders).",
    },
    emailLogs: getEmailLogs(40).filter((l) => l.template.startsWith("subscription_")),
    webhookLogs: subStore.webhookLogs.slice(0, 40),
    auditLogs: subStore.auditLogs.slice(0, 60),
  };
}

export function getSubscriptionHealthSummary() {
  const analytics = getSubscriptionAnalyticsSummary();
  const envKeyState = resolveConfiguredSubscriptionApiKey();
  const liveConnected = subStore.suppliers.filter((s) => !s.isSandboxMock && s.connectionStatus === "connected_live").length;
  const sandboxConnected = subStore.suppliers.filter((s) => s.isSandboxMock && s.connectionStatus === "connected_sandbox").length;
  const webhookConfigured = Boolean(
    isUsableSecret(process.env.SUBSCRIPTION_WEBHOOK_SECRET) ||
      subStore.suppliers.some((s) => Boolean(isUsableSecret(secretsMap[s.id]?.webhookSecret))),
  );
  const keyBadge = envKeyState.configured
    ? `single server API key configured via ${envKeyState.sourceEnvVar || CANONICAL_SUBSCRIPTION_API_KEY_ENV}`
    : `awaiting single server API key (${CANONICAL_SUBSCRIPTION_API_KEY_ENV})`;
  const hookBadge = webhookConfigured ? "webhook secret configured" : "webhook secret optional/unset";

  return {
    analytics,
    singleApiKeyConfigured: envKeyState.configured,
    sourceEnvVar: envKeyState.sourceEnvVar,
    webhookSecretConfigured: webhookConfigured,
    whatsappConfigured: isWhatsAppConfigured(),
    liveSupplierCount: liveConnected,
    sandboxSupplierCount: sandboxConnected,
    publishedProductsCount: subStore.products.filter((p) => p.published).length,
    processedRenewalCount: subStore.processedRenewalTxRefs.length,
    notificationDedupeCount: subStore.notificationDedupeKeys.length,
    summaryLine: `${subStore.products.filter((p) => p.published).length}/${subStore.products.length} published authorised plans (${keyBadge}; ${hookBadge}; ${sandboxConnected} sandbox adapter ready, ${liveConnected} live commercial partner API connected); ${analytics.active} active subscriptions, ${analytics.expiringSoon} expiring <=7d, ${analytics.pending} pending, ${analytics.failed} failed; Estimated net profit $${analytics.estimatedNetProfitUsd.toFixed(2)}.`,
  };
}
