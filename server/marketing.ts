import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDurableFirestoreReady, loadDurableStoreSnapshot, registerDurableHydrator, scheduleDurableStoreSave } from "./firebaseDurable.ts";
import { isEphemeralTmpAllowed } from "./durableCoordinator.ts";
import { evaluateProviders, getPaymentEnvironmentMode, listVerifiedPaidTransactions } from "./payments.ts";
import { getPublicDigitalCatalog } from "./digital.ts";
import { getPublicSubscriptionCatalog } from "./subscriptions.ts";
import { getPublicSyncedCatalog } from "./suppliers.ts";
import { getEmailLogs, getEmailServiceStatus, sendMarketingEmail } from "./email.ts";

export type TargetMarketCode = "NG" | "UK" | "US";
export type TrafficSourceChannel =
  | "organic"
  | "paid_search"
  | "paid_social"
  | "social_organic"
  | "email"
  | "referral"
  | "whatsapp"
  | "direct";

export type MarketingEventType =
  | "page_view"
  | "country_landing_view"
  | "product_view"
  | "add_to_cart"
  | "checkout_start"
  | "checkout_complete"
  | "share_click";

export interface MarketReadinessEntry {
  code: TargetMarketCode;
  slug: string;
  countryName: string;
  hreflang: string;
  displayCurrency: "NGN" | "GBP" | "USD";
  currencySymbol: string;
  language: string;
  paymentEnvironmentMode: "test";
  eligibleProvidersInTest: string[];
  livePaymentVerified: boolean;
  physicalFulfilmentVerified: boolean;
  digitalDeliveryVerified: boolean;
  subscriptionFulfilmentVerified: boolean;
  availabilityHeadline: string;
  availabilityNotice: string;
  privacyFramework: string;
  marketingConsentRule: string;
}

export interface MarketingCampaignRecord {
  id: string;
  name: string;
  channel: TrafficSourceChannel;
  targetMarket: TargetMarketCode | "ALL";
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  status: "draft" | "active" | "paused" | "completed";
  adSpendUsd: number;
  startDate: string;
  endDate?: string;
  landingPath: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MarketingPromoRecord {
  code: string;
  title: string;
  description: string;
  discountPercent: number;
  minSubtotalUsd: number;
  maxUses: number;
  maxUsesPerCustomer: number;
  firstPurchaseOnly: boolean;
  active: boolean;
  expiresAt?: string;
  usesCount: number;
  redeemedByKeys: string[]; // SHA-256 hashes of normalized customer email/uid (no plaintext PII)
  createdAt: string;
  updatedAt: string;
}

export interface ReferralProfileRecord {
  code: string;
  ownerUid: string;
  ownerEmailHash: string;
  ownerMaskedEmail: string;
  createdAt: string;
  maxRewards: number;
  referredCount: number;
  qualifiedCount: number;
  blockedAttempts: number;
  estimatedRewardUsd: number;
}

export interface ReferralRedemptionRecord {
  id: string;
  code: string;
  referrerUid: string;
  refereeUid: string;
  refereeEmailHash: string;
  orderRef?: string;
  status: "pending_order" | "qualified" | "blocked";
  reason?: string;
  rewardUsd: number;
  createdAt: string;
  qualifiedAt?: string;
}

export interface MarketingEventRecord {
  id: string;
  timestamp: string;
  sessionToken: string; // Opaque random token, NEVER PII
  eventType: MarketingEventType;
  channel: TrafficSourceChannel;
  marketCode?: TargetMarketCode;
  path: string;
  productId?: string;
  campaign?: string;
  utmSource?: string;
  utmMedium?: string;
  referralCode?: string;
  shareNetwork?: string;
  orderValueUsd?: number;
}

export interface NewsletterSubscriberRecord {
  id: string;
  email: string;
  name?: string;
  marketCode: TargetMarketCode | "ALL";
  status: "subscribed" | "unsubscribed";
  consentVersion: string;
  consentSource: string;
  consentTimestamp: string;
  unsubscribedAt?: string;
  unsubscribeToken: string;
  welcomeEmailStatus?: "sent" | "failed" | "not_configured";
}

export interface AbandonedCartRecord {
  id: string;
  sessionToken: string;
  customerEmail?: string;
  customerName?: string;
  consentGranted: boolean;
  marketCode: TargetMarketCode;
  itemCount: number;
  itemTitles: string[];
  subtotalUsd: number;
  status: "open" | "recovery_queued" | "recovery_sent" | "recovered";
  createdAt: string;
  updatedAt: string;
  lastRecoveryAttemptAt?: string;
  lastRecoveryStatus?: "sent" | "failed" | "not_configured";
}

export interface EmailCampaignRecord {
  id: string;
  template: "marketing_newsletter" | "marketing_retention" | "marketing_abandoned_cart";
  subject: string;
  heading: string;
  bodyText: string;
  targetMarket: TargetMarketCode | "ALL";
  ctaLabel?: string;
  ctaUrl?: string;
  sentCount: number;
  failedCount: number;
  notConfiguredCount: number;
  providerStatus: "sent" | "failed" | "not_configured" | "no_recipients";
  createdBy: string;
  createdAt: string;
}

export interface SocialProfilesConfig {
  facebookUrl: string;
  instagramUrl: string;
  tiktokUrl: string;
  whatsappUrl: string;
  xUrl: string;
  updatedAt: string;
  updatedBy: string;
}

interface MarketingStore {
  campaigns: MarketingCampaignRecord[];
  promos: MarketingPromoRecord[];
  referrals: ReferralProfileRecord[];
  referralRedemptions: ReferralRedemptionRecord[];
  events: MarketingEventRecord[];
  subscribers: NewsletterSubscriberRecord[];
  abandonedCarts: AbandonedCartRecord[];
  emailCampaigns: EmailCampaignRecord[];
  socialProfiles: SocialProfilesConfig;
}

const STORE_FILE = path.join(os.tmpdir(), "ogs-market-marketing-v1.json");
const CONSENT_VERSION = "2026-12-v1";
const REFERRAL_REWARD_USD = 5;
const MAX_EVENTS_STORED = 5000;

export const TARGET_MARKETS_META: Array<{
  code: TargetMarketCode;
  slug: string;
  countryName: string;
  hreflang: string;
  displayCurrency: "NGN" | "GBP" | "USD";
  currencySymbol: string;
  privacyFramework: string;
  marketingConsentRule: string;
}> = [
  {
    code: "NG",
    slug: "nigeria",
    countryName: "Nigeria",
    hreflang: "en-NG",
    displayCurrency: "NGN",
    currencySymbol: "₦",
    privacyFramework: "Nigeria Data Protection Act (NDPA 2023)",
    marketingConsentRule: "Obtain explicit opt-in consent before promotional email/SMS; honour opt-out promptly.",
  },
  {
    code: "UK",
    slug: "united-kingdom",
    countryName: "United Kingdom",
    hreflang: "en-GB",
    displayCurrency: "GBP",
    currencySymbol: "£",
    privacyFramework: "UK GDPR & Privacy and Electronic Communications Regulations (PECR)",
    marketingConsentRule: "Require affirmative cookie/analytics consent and clear electronic marketing opt-in & unsubscribe.",
  },
  {
    code: "US",
    slug: "united-states",
    countryName: "United States",
    hreflang: "en-US",
    displayCurrency: "USD",
    currencySymbol: "$",
    privacyFramework: "CAN-SPAM Act & applicable state privacy laws (e.g., CCPA/CPRA)",
    marketingConsentRule: "Include valid physical postal address, accurate headers, and functional one-click unsubscribe before launch.",
  },
];

function defaultStore(): MarketingStore {
  const now = new Date().toISOString();
  return {
    campaigns: [
      {
        id: "camp-launch-organic",
        name: "International Search & Organic Launch",
        channel: "organic",
        targetMarket: "ALL",
        utmSource: "organic",
        utmMedium: "search",
        utmCampaign: "ogs-intl-launch",
        status: "active",
        adSpendUsd: 0,
        startDate: now.slice(0, 10),
        landingPath: "/",
        notes: "Tracks organic search and country landing page visits. No paid ad spend allocated.",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "camp-welcome-first-order",
        name: "Welcome First-Purchase Offer",
        channel: "email",
        targetMarket: "ALL",
        utmSource: "newsletter",
        utmMedium: "email",
        utmCampaign: "welcome10",
        status: "active",
        adSpendUsd: 0,
        startDate: now.slice(0, 10),
        landingPath: "/catalog",
        notes: "Uses single-use-per-customer WELCOME10 promo (server-verified eligibility).",
        createdAt: now,
        updatedAt: now,
      },
    ],
    promos: [
      {
        code: "WELCOME10",
        title: "Welcome 10% First Order",
        description: "First-purchase offer for new verified customers. Limited to one redemption per customer.",
        discountPercent: 10,
        minSubtotalUsd: 20,
        maxUses: 1000,
        maxUsesPerCustomer: 1,
        firstPurchaseOnly: true,
        active: true,
        usesCount: 0,
        redeemedByKeys: [],
        createdAt: now,
        updatedAt: now,
      },
      {
        code: "OGS15",
        title: "Launch Banner 15% Offer",
        description: "Storefront launch campaign code for orders above $40 USD equivalent.",
        discountPercent: 15,
        minSubtotalUsd: 40,
        maxUses: 500,
        maxUsesPerCustomer: 1,
        firstPurchaseOnly: false,
        active: true,
        usesCount: 0,
        redeemedByKeys: [],
        createdAt: now,
        updatedAt: now,
      },
    ],
    referrals: [],
    referralRedemptions: [],
    events: [],
    subscribers: [],
    abandonedCarts: [],
    emailCampaigns: [],
    socialProfiles: {
      facebookUrl: "",
      instagramUrl: "",
      tiktokUrl: "",
      whatsappUrl: "",
      xUrl: "",
      updatedAt: now,
      updatedBy: "system",
    },
  };
}

function loadStore(): MarketingStore {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8")) as Partial<MarketingStore>;
      const base = defaultStore();
      return {
        campaigns: Array.isArray(parsed.campaigns) ? parsed.campaigns : base.campaigns,
        promos: Array.isArray(parsed.promos) ? parsed.promos : base.promos,
        referrals: Array.isArray(parsed.referrals) ? parsed.referrals : [],
        referralRedemptions: Array.isArray(parsed.referralRedemptions) ? parsed.referralRedemptions : [],
        events: Array.isArray(parsed.events) ? parsed.events : [],
        subscribers: Array.isArray(parsed.subscribers) ? parsed.subscribers : [],
        abandonedCarts: Array.isArray(parsed.abandonedCarts) ? parsed.abandonedCarts : [],
        emailCampaigns: Array.isArray(parsed.emailCampaigns) ? parsed.emailCampaigns : [],
        socialProfiles:
          parsed.socialProfiles && typeof parsed.socialProfiles === "object"
            ? { ...base.socialProfiles, ...parsed.socialProfiles }
            : base.socialProfiles,
      };
    }
  } catch {
    // Recreate clean default store if unreadable
  }
  return defaultStore();
}

const store: MarketingStore = loadStore();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<MarketingStore>>("marketing_store");
  if (!snap || typeof snap !== "object") return;
  Object.assign(store, snap);
});

function saveStore() {
  try {
    if (store.events.length > MAX_EVENTS_STORED) {
      store.events = store.events.slice(-MAX_EVENTS_STORED);
    }
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("marketing_store", store);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[marketing] Refusing ephemeral /tmp write in production because durable Firestore is not ready.");
      return;
    }
    fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), { mode: 0o600 });
  } catch {
    // Best-effort tmp persistence only when FIREBASE_SERVICE_ACCOUNT_JSON is missing
  }
}

function hashIdentifier(value: string): string {
  const norm = value.trim().toLowerCase();
  return crypto.createHash("sha256").update(`ogs-mkt:${norm}`).digest("hex").slice(0, 32);
}

function maskEmail(email: string): string {
  const parts = email.trim().toLowerCase().split("@");
  if (parts.length !== 2) return "***";
  const local = parts[0];
  return `${local.slice(0, 2)}***@${parts[1]}`;
}

function isValidHttpUrl(raw: string): boolean {
  if (!raw.trim()) return true;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function sanitizeCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 32);
}

function sanitizeTrackingToken(raw: string | undefined): string {
  const cleaned = (raw || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
  if (!cleaned || cleaned.includes("@")) {
    return `ogs_s_${crypto.randomBytes(8).toString("hex")}`;
  }
  return cleaned;
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

function isValidMarketCode(code: string | undefined): code is TargetMarketCode {
  return code === "NG" || code === "UK" || code === "US";
}

function getAppBaseUrl(): string {
  const raw = (process.env.APP_URL || "").trim().replace(/\/+$/, "");
  if (raw && /^https?:\/\//i.test(raw)) return raw;
  return "https://ogsmarket.example";
}

function classifyChannel(params: {
  utmSource?: string;
  utmMedium?: string;
  referrer?: string;
  referralCode?: string;
}): TrafficSourceChannel {
  const src = (params.utmSource || "").toLowerCase();
  const med = (params.utmMedium || "").toLowerCase();
  const ref = (params.referrer || "").toLowerCase();

  if (params.referralCode || med === "referral" || src === "referral") return "referral";
  if (med === "email" || src === "newsletter" || src === "email") return "email";
  if (src === "whatsapp" || ref.includes("wa.me") || ref.includes("whatsapp.com")) return "whatsapp";
  if (
    med === "cpc" ||
    med === "ppc" ||
    med === "paid_search" ||
    med === "sem"
  ) {
    return "paid_search";
  }
  if (med === "paid_social" || med === "paid") return "paid_social";
  if (
    src === "facebook" ||
    src === "instagram" ||
    src === "tiktok" ||
    src === "x" ||
    src === "twitter" ||
    ref.includes("facebook.com") ||
    ref.includes("instagram.com") ||
    ref.includes("tiktok.com") ||
    ref.includes("t.co") ||
    ref.includes("x.com")
  ) {
    return "social_organic";
  }
  if (
    src === "google" ||
    src === "bing" ||
    src === "organic" ||
    med === "organic" ||
    ref.includes("google.") ||
    ref.includes("bing.com") ||
    ref.includes("duckduckgo.com")
  ) {
    return "organic";
  }
  return "direct";
}

/**
 * Returns honest, server-verified market availability across NG, UK, US, CA, GH.
 * Never claims live payment or shipping support when credentials/suppliers are unconfigured.
 */
export function getVerifiedMarketReadiness(): MarketReadinessEntry[] {
  const mode = getPaymentEnvironmentMode();
  const providers = evaluateProviders();
  const physicalCount = getPublicSyncedCatalog().publishedProducts.length;
  const digitalCount = getPublicDigitalCatalog().publishedProducts.length;
  const subSupplierKeySet = Boolean((process.env.SUBSCRIPTION_SUPPLIER_PARTNER_KEY || "").trim());
  const physicalSupplierKeySet = Boolean(
    (process.env.SUPPLIER_DEFAULT_API_KEY || "").trim() ||
      (process.env.SUPPLIER_SANDBOX_API_KEY || "").trim(),
  );

  return TARGET_MARKETS_META.map((m) => {
    const eligibleProvidersInTest = providers
      .filter(
        (p) =>
          p.enabledInTestMode &&
          p.status === "test_mode_ready" &&
          p.supportedTransactionCurrencies.includes(m.displayCurrency),
      )
      .map((p) => p.name);

    const livePaymentVerified = false; // No live gateway secrets active in Phase 17 sandbox
    const physicalFulfilmentVerified = physicalSupplierKeySet && physicalCount > 0;
    const digitalDeliveryVerified = digitalCount > 0; // Digital catalog & signed vault exist (sandbox)
    const subscriptionFulfilmentVerified = subSupplierKeySet;

    const availabilityHeadline =
      eligibleProvidersInTest.length > 0
        ? `${m.countryName} storefront prepared (Test Mode)`
        : `${m.countryName} storefront preview (payment gateway onboarding pending)`;

    const availabilityNotice =
      eligibleProvidersInTest.length > 0
        ? `Local currency estimates (${m.displayCurrency}) are shown for browsing. Live payment settlement, courier contracts, and tax invoicing for ${m.countryName} remain subject to gateway approval and supplier activation.`
        : `Currency estimates (${m.displayCurrency}) are displayed for reference only. Direct ${m.displayCurrency} live payment processing and local carrier fulfilment are awaiting merchant/provider onboarding.`;

    return {
      code: m.code,
      slug: m.slug,
      countryName: m.countryName,
      hreflang: m.hreflang,
      displayCurrency: m.displayCurrency,
      currencySymbol: m.currencySymbol,
      language: "English",
      paymentEnvironmentMode: mode,
      eligibleProvidersInTest,
      livePaymentVerified,
      physicalFulfilmentVerified,
      digitalDeliveryVerified,
      subscriptionFulfilmentVerified,
      availabilityHeadline,
      availabilityNotice,
      privacyFramework: m.privacyFramework,
      marketingConsentRule: m.marketingConsentRule,
    };
  });
}

export function getPublicMarketingConfig() {
  const activeWelcome = store.promos.find((p) => p.code === "WELCOME10" && p.active);
  return {
    markets: getVerifiedMarketReadiness(),
    welcomeOffer: activeWelcome
      ? {
          code: activeWelcome.code,
          title: activeWelcome.title,
          discountPercent: activeWelcome.discountPercent,
          minSubtotalUsd: activeWelcome.minSubtotalUsd,
          firstPurchaseOnly: activeWelcome.firstPurchaseOnly,
        }
      : null,
    socialProfiles: {
      facebookUrl: store.socialProfiles.facebookUrl,
      instagramUrl: store.socialProfiles.instagramUrl,
      tiktokUrl: store.socialProfiles.tiktokUrl,
      whatsappUrl: store.socialProfiles.whatsappUrl,
      xUrl: store.socialProfiles.xUrl,
    },
    consentVersion: CONSENT_VERSION,
    emailProviderConfigured: getEmailServiceStatus().configured,
  };
}

export function recordMarketingEvent(input: {
  consentGranted: boolean;
  sessionToken?: string;
  eventType: MarketingEventType;
  path?: string;
  marketCode?: string;
  productId?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  referrer?: string;
  referralCode?: string;
  shareNetwork?: string;
  orderValueUsd?: number;
}): { ok: boolean; recorded: boolean; reason?: string; sessionToken?: string } {
  if (!input.consentGranted) {
    return { ok: true, recorded: false, reason: "consent_not_granted" };
  }
  const allowed: MarketingEventType[] = [
    "page_view",
    "country_landing_view",
    "product_view",
    "add_to_cart",
    "checkout_start",
    "checkout_complete",
    "share_click",
  ];
  if (!allowed.includes(input.eventType)) {
    return { ok: false, recorded: false, reason: "invalid_event_type" };
  }

  const sessionToken = sanitizeTrackingToken(input.sessionToken);
  const channel = classifyChannel({
    utmSource: input.utmSource,
    utmMedium: input.utmMedium,
    referrer: input.referrer,
    referralCode: input.referralCode,
  });
  const safePath = String(input.path || "/").split("?")[0].slice(0, 180);

  // Never log private admin/account paths
  if (/^\/(admin|account|reset-password)/i.test(safePath)) {
    return { ok: true, recorded: false, reason: "private_route_excluded" };
  }

  store.events.push({
    id: `evt_${crypto.randomBytes(6).toString("hex")}`,
    timestamp: new Date().toISOString(),
    sessionToken,
    eventType: input.eventType,
    channel,
    marketCode: isValidMarketCode(input.marketCode) ? input.marketCode : undefined,
    path: safePath || "/",
    productId: input.productId ? String(input.productId).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80) : undefined,
    campaign: input.utmCampaign ? String(input.utmCampaign).replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 64) : undefined,
    utmSource: input.utmSource ? String(input.utmSource).replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 48) : undefined,
    utmMedium: input.utmMedium ? String(input.utmMedium).replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 48) : undefined,
    referralCode: input.referralCode ? sanitizeCode(input.referralCode) : undefined,
    shareNetwork: input.shareNetwork ? String(input.shareNetwork).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) : undefined,
    orderValueUsd:
      typeof input.orderValueUsd === "number" && Number.isFinite(input.orderValueUsd) && input.orderValueUsd >= 0
        ? Number(input.orderValueUsd.toFixed(2))
        : undefined,
  });
  saveStore();
  return { ok: true, recorded: true, sessionToken };
}

export async function subscribeNewsletter(input: {
  email: string;
  name?: string;
  marketCode?: string;
  consentAccepted: boolean;
  consentSource?: string;
}): Promise<
  | {
      ok: true;
      status: "subscribed";
      alreadySubscribed: boolean;
      welcomeEmailStatus: "sent" | "failed" | "not_configured";
      message: string;
    }
  | { ok: false; statusCode: number; error: string }
> {
  if (!input.consentAccepted) {
    return {
      ok: false,
      statusCode: 400,
      error: "Explicit marketing consent is required before subscribing.",
    };
  }
  const email = (input.email || "").trim().toLowerCase();
  if (!isValidEmail(email)) {
    return { ok: false, statusCode: 400, error: "Please provide a valid email address." };
  }
  const marketCode: TargetMarketCode | "ALL" = isValidMarketCode(input.marketCode)
    ? input.marketCode
    : "ALL";
  const now = new Date().toISOString();

  const existing = store.subscribers.find((s) => s.email === email);
  if (existing && existing.status === "subscribed") {
    return {
      ok: true,
      status: "subscribed",
      alreadySubscribed: true,
      welcomeEmailStatus: existing.welcomeEmailStatus || "not_configured",
      message: "You are already subscribed to OGS Market updates.",
    };
  }

  const unsubToken = crypto.randomBytes(20).toString("hex");
  const record: NewsletterSubscriberRecord = existing
    ? {
        ...existing,
        name: input.name?.trim().slice(0, 80) || existing.name,
        marketCode,
        status: "subscribed",
        consentVersion: CONSENT_VERSION,
        consentSource: (input.consentSource || "footer_form").slice(0, 48),
        consentTimestamp: now,
        unsubscribedAt: undefined,
        unsubscribeToken: unsubToken,
      }
    : {
        id: `sub_${crypto.randomBytes(6).toString("hex")}`,
        email,
        name: input.name?.trim().slice(0, 80),
        marketCode,
        status: "subscribed",
        consentVersion: CONSENT_VERSION,
        consentSource: (input.consentSource || "footer_form").slice(0, 48),
        consentTimestamp: now,
        unsubscribeToken: unsubToken,
      };

  const baseUrl = getAppBaseUrl();
  const mailLog = await sendMarketingEmail({
    template: "marketing_welcome",
    recipientEmail: email,
    recipientName: record.name,
    subject: "Welcome to OGS Market Updates",
    heading: "Thanks for opting in to OGS Market",
    bodyText:
      "You will receive updates on new physical items, digital downloads, authorised subscriptions, and eligible promotions.\nIf this is your first order, check WELCOME10 at checkout (subject to eligibility terms).",
    ctaLabel: "Browse Marketplace",
    ctaUrl: `${baseUrl}/catalog`,
    unsubscribeUrl: `${baseUrl}/unsubscribe?token=${unsubToken}`,
    campaignId: "camp-welcome-first-order",
  });

  record.welcomeEmailStatus = mailLog.status;
  if (!existing) store.subscribers.push(record);
  saveStore();

  const message =
    mailLog.status === "sent"
      ? "Subscription confirmed and welcome email dispatched."
      : mailLog.status === "not_configured"
        ? "Subscription consent recorded. Email provider is not configured yet, so no welcome email was sent."
        : "Subscription consent recorded, but the welcome email could not be delivered.";

  return {
    ok: true,
    status: "subscribed",
    alreadySubscribed: false,
    welcomeEmailStatus: mailLog.status,
    message,
  };
}

export function unsubscribeNewsletter(input: {
  token?: string;
  email?: string;
}): { ok: boolean; statusCode: number; message: string } {
  const token = (input.token || "").trim();
  const email = (input.email || "").trim().toLowerCase();

  let sub: NewsletterSubscriberRecord | undefined;
  if (token) {
    sub = store.subscribers.find((s) => s.unsubscribeToken === token);
  } else if (email && isValidEmail(email)) {
    sub = store.subscribers.find((s) => s.email === email);
  } else {
    return { ok: false, statusCode: 400, error: undefined, message: "Provide a valid unsubscribe token or email address." } as {
      ok: boolean;
      statusCode: number;
      message: string;
    };
  }

  if (!sub) {
    // Generic message avoids email enumeration
    return {
      ok: true,
      statusCode: 200,
      message: "If that address or link was subscribed, it has been suppressed from future marketing emails.",
    };
  }
  sub.status = "unsubscribed";
  sub.unsubscribedAt = new Date().toISOString();
  saveStore();
  return {
    ok: true,
    statusCode: 200,
    message: "You have been unsubscribed from OGS Market promotional emails.",
  };
}

export function recordAbandonedCartSnapshot(input: {
  consentGranted: boolean;
  sessionToken?: string;
  customerEmail?: string;
  customerName?: string;
  marketCode?: string;
  itemTitles: string[];
  subtotalUsd: number;
}): { ok: boolean; recorded: boolean; cartId?: string } {
  if (!input.consentGranted) {
    return { ok: true, recorded: false };
  }
  if (!Array.isArray(input.itemTitles) || input.itemTitles.length === 0 || input.subtotalUsd <= 0) {
    return { ok: true, recorded: false };
  }
  const sessionToken = sanitizeTrackingToken(input.sessionToken);
  const marketCode: TargetMarketCode = isValidMarketCode(input.marketCode) ? input.marketCode : "US";
  const cleanTitles = input.itemTitles.slice(0, 12).map((t) => String(t).slice(0, 90));
  const email = input.customerEmail && isValidEmail(input.customerEmail) ? input.customerEmail.trim().toLowerCase() : undefined;
  const now = new Date().toISOString();

  let existing = store.abandonedCarts.find(
    (c) => (c.status === "open" || c.status === "recovery_queued") && c.sessionToken === sessionToken,
  );
  if (existing) {
    existing.customerEmail = email || existing.customerEmail;
    existing.customerName = input.customerName?.trim().slice(0, 80) || existing.customerName;
    existing.marketCode = marketCode;
    existing.itemCount = cleanTitles.length;
    existing.itemTitles = cleanTitles;
    existing.subtotalUsd = Number(input.subtotalUsd.toFixed(2));
    existing.updatedAt = now;
  } else {
    existing = {
      id: `cart_${crypto.randomBytes(6).toString("hex")}`,
      sessionToken,
      customerEmail: email,
      customerName: input.customerName?.trim().slice(0, 80),
      consentGranted: true,
      marketCode,
      itemCount: cleanTitles.length,
      itemTitles: cleanTitles,
      subtotalUsd: Number(input.subtotalUsd.toFixed(2)),
      status: "open",
      createdAt: now,
      updatedAt: now,
    };
    store.abandonedCarts.unshift(existing);
    if (store.abandonedCarts.length > 500) store.abandonedCarts.length = 500;
  }
  saveStore();
  return { ok: true, recorded: true, cartId: existing.id };
}

export function getOrCreateCustomerReferral(input: {
  uid: string;
  email: string;
}): ReferralProfileRecord {
  const existing = store.referrals.find((r) => r.ownerUid === input.uid);
  if (existing) return existing;

  const shortHash = crypto.randomBytes(3).toString("hex").toUpperCase();
  const code = `OGSREF-${shortHash}`;
  const profile: ReferralProfileRecord = {
    code,
    ownerUid: input.uid,
    ownerEmailHash: hashIdentifier(input.email),
    ownerMaskedEmail: maskEmail(input.email),
    createdAt: new Date().toISOString(),
    maxRewards: 20,
    referredCount: 0,
    qualifiedCount: 0,
    blockedAttempts: 0,
    estimatedRewardUsd: 0,
  };
  store.referrals.push(profile);
  saveStore();
  return profile;
}

export function applyCustomerReferralCode(input: {
  code: string;
  refereeUid: string;
  refereeEmail: string;
  orderRef?: string;
}): { ok: true; redemption: ReferralRedemptionRecord; discountUsd: number } | { ok: false; statusCode: number; error: string } {
  const cleanCode = sanitizeCode(input.code);
  const referrer = store.referrals.find((r) => r.code === cleanCode);
  if (!referrer) {
    return { ok: false, statusCode: 404, error: "Referral code not found." };
  }

  const refEmailHash = hashIdentifier(input.refereeEmail);

  // Anti-abuse 1: Prevent self-referral by UID or email hash
  if (referrer.ownerUid === input.refereeUid || referrer.ownerEmailHash === refEmailHash) {
    referrer.blockedAttempts += 1;
    store.referralRedemptions.unshift({
      id: `rr_${crypto.randomBytes(6).toString("hex")}`,
      code: cleanCode,
      referrerUid: referrer.ownerUid,
      refereeUid: input.refereeUid,
      refereeEmailHash: refEmailHash,
      orderRef: input.orderRef,
      status: "blocked",
      reason: "self_referral_blocked",
      rewardUsd: 0,
      createdAt: new Date().toISOString(),
    });
    saveStore();
    return { ok: false, statusCode: 400, error: "You cannot apply your own referral code." };
  }

  // Anti-abuse 2: Prevent duplicate redemption by the same referee
  const already = store.referralRedemptions.find(
    (r) =>
      r.status !== "blocked" &&
      (r.refereeUid === input.refereeUid || r.refereeEmailHash === refEmailHash),
  );
  if (already) {
    referrer.blockedAttempts += 1;
    saveStore();
    return { ok: false, statusCode: 409, error: "This account has already redeemed a referral offer." };
  }

  // Anti-abuse 3: Cap total rewards per referrer
  if (referrer.qualifiedCount >= referrer.maxRewards) {
    return { ok: false, statusCode: 400, error: "This referral code has reached its reward limit." };
  }

  const redemption: ReferralRedemptionRecord = {
    id: `rr_${crypto.randomBytes(6).toString("hex")}`,
    code: cleanCode,
    referrerUid: referrer.ownerUid,
    refereeUid: input.refereeUid,
    refereeEmailHash: refEmailHash,
    orderRef: input.orderRef,
    status: "pending_order",
    rewardUsd: REFERRAL_REWARD_USD,
    createdAt: new Date().toISOString(),
  };
  referrer.referredCount += 1;
  store.referralRedemptions.unshift(redemption);
  saveStore();
  return { ok: true, redemption, discountUsd: REFERRAL_REWARD_USD };
}

export function validatePromoCode(input: {
  code: string;
  subtotalUsd: number;
  customerUid?: string;
  customerEmail?: string;
}):
  | {
      ok: true;
      code: string;
      title: string;
      discountPercent: number;
      discountUsd: number;
      firstPurchaseOnly: boolean;
    }
  | { ok: false; statusCode: number; error: string } {
  const cleanCode = sanitizeCode(input.code);
  const promo = store.promos.find((p) => p.code === cleanCode);
  if (!promo || !promo.active) {
    return { ok: false, statusCode: 404, error: "Promo code is invalid or inactive." };
  }
  if (promo.expiresAt && Date.parse(promo.expiresAt) < Date.now()) {
    return { ok: false, statusCode: 400, error: "This promo code has expired." };
  }
  if (promo.usesCount >= promo.maxUses) {
    return { ok: false, statusCode: 400, error: "This promo code has reached its maximum redemptions." };
  }
  if (input.subtotalUsd < promo.minSubtotalUsd) {
    return {
      ok: false,
      statusCode: 400,
      error: `Minimum order of $${promo.minSubtotalUsd.toFixed(2)} USD required for ${promo.code}.`,
    };
  }

  const customerKey = input.customerEmail
    ? hashIdentifier(input.customerEmail)
    : input.customerUid
      ? hashIdentifier(input.customerUid)
      : "";

  if (customerKey) {
    const usesByCustomer = promo.redeemedByKeys.filter((k) => k === customerKey).length;
    if (usesByCustomer >= promo.maxUsesPerCustomer) {
      return {
        ok: false,
        statusCode: 409,
        error: `You have already used ${promo.code} the maximum allowed number of times.`,
      };
    }
    if (promo.firstPurchaseOnly) {
      const priorPaid = listVerifiedPaidTransactions().some(
        (t) =>
          (input.customerUid && t.userId === input.customerUid) ||
          (input.customerEmail && t.customerEmail.toLowerCase() === input.customerEmail.trim().toLowerCase()),
      );
      if (priorPaid) {
        return {
          ok: false,
          statusCode: 400,
          error: `${promo.code} is valid for first-time verified purchases only.`,
        };
      }
    }
  }

  const discountUsd = Number(((input.subtotalUsd * promo.discountPercent) / 100).toFixed(2));
  return {
    ok: true,
    code: promo.code,
    title: promo.title,
    discountPercent: promo.discountPercent,
    discountUsd,
    firstPurchaseOnly: promo.firstPurchaseOnly,
  };
}

// === ADMIN MUTATIONS ===

export function upsertMarketingCampaign(input: {
  id?: string;
  name: string;
  channel: TrafficSourceChannel;
  targetMarket: TargetMarketCode | "ALL";
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  status: MarketingCampaignRecord["status"];
  adSpendUsd: number;
  startDate: string;
  endDate?: string;
  landingPath: string;
  notes?: string;
}): { ok: true; campaign: MarketingCampaignRecord } | { ok: false; error: string } {
  const name = (input.name || "").trim().slice(0, 100);
  if (name.length < 3) return { ok: false, error: "Campaign name must be at least 3 characters." };
  const spend = Number(input.adSpendUsd);
  if (!Number.isFinite(spend) || spend < 0) {
    return { ok: false, error: "Advertising spend must be a non-negative number." };
  }
  const now = new Date().toISOString();
  const cleanLanding = input.landingPath?.startsWith("/") ? input.landingPath.slice(0, 120) : "/";
  const existing = input.id ? store.campaigns.find((c) => c.id === input.id) : undefined;
  if (existing) {
    existing.name = name;
    existing.channel = input.channel;
    existing.targetMarket = input.targetMarket;
    existing.utmSource = (input.utmSource || "").trim().slice(0, 48);
    existing.utmMedium = (input.utmMedium || "").trim().slice(0, 48);
    existing.utmCampaign = (input.utmCampaign || "").trim().replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 64);
    existing.status = input.status;
    existing.adSpendUsd = Number(spend.toFixed(2));
    existing.startDate = (input.startDate || now.slice(0, 10)).slice(0, 10);
    existing.endDate = input.endDate ? input.endDate.slice(0, 10) : undefined;
    existing.landingPath = cleanLanding;
    existing.notes = input.notes?.slice(0, 300);
    existing.updatedAt = now;
    saveStore();
    return { ok: true, campaign: existing };
  }
  const rec: MarketingCampaignRecord = {
    id: `camp_${crypto.randomBytes(5).toString("hex")}`,
    name,
    channel: input.channel,
    targetMarket: input.targetMarket,
    utmSource: (input.utmSource || input.channel).trim().slice(0, 48),
    utmMedium: (input.utmMedium || "campaign").trim().slice(0, 48),
    utmCampaign: (input.utmCampaign || name.toLowerCase().replace(/[^a-z0-9]+/g, "-")).slice(0, 64),
    status: input.status || "active",
    adSpendUsd: Number(spend.toFixed(2)),
    startDate: (input.startDate || now.slice(0, 10)).slice(0, 10),
    endDate: input.endDate ? input.endDate.slice(0, 10) : undefined,
    landingPath: cleanLanding,
    notes: input.notes?.slice(0, 300),
    createdAt: now,
    updatedAt: now,
  };
  store.campaigns.unshift(rec);
  saveStore();
  return { ok: true, campaign: rec };
}

export function deleteMarketingCampaign(id: string): boolean {
  const before = store.campaigns.length;
  store.campaigns = store.campaigns.filter((c) => c.id !== id);
  if (store.campaigns.length !== before) {
    saveStore();
    return true;
  }
  return false;
}

export function upsertMarketingPromo(input: {
  code: string;
  title: string;
  description: string;
  discountPercent: number;
  minSubtotalUsd: number;
  maxUses: number;
  maxUsesPerCustomer: number;
  firstPurchaseOnly: boolean;
  active: boolean;
  expiresAt?: string;
}): { ok: true; promo: MarketingPromoRecord } | { ok: false; error: string } {
  const code = sanitizeCode(input.code);
  if (code.length < 3) return { ok: false, error: "Promo code must be at least 3 alphanumeric characters." };
  const pct = Number(input.discountPercent);
  if (!Number.isFinite(pct) || pct < 1 || pct > 75) {
    return { ok: false, error: "Discount percent must be between 1 and 75." };
  }
  const now = new Date().toISOString();
  const existing = store.promos.find((p) => p.code === code);
  if (existing) {
    existing.title = (input.title || code).trim().slice(0, 80);
    existing.description = (input.description || "").trim().slice(0, 240);
    existing.discountPercent = pct;
    existing.minSubtotalUsd = Math.max(0, Number(input.minSubtotalUsd) || 0);
    existing.maxUses = Math.max(1, Math.floor(Number(input.maxUses) || 100));
    existing.maxUsesPerCustomer = Math.max(1, Math.floor(Number(input.maxUsesPerCustomer) || 1));
    existing.firstPurchaseOnly = Boolean(input.firstPurchaseOnly);
    existing.active = Boolean(input.active);
    existing.expiresAt = input.expiresAt ? input.expiresAt.slice(0, 24) : undefined;
    existing.updatedAt = now;
    saveStore();
    return { ok: true, promo: existing };
  }
  const rec: MarketingPromoRecord = {
    code,
    title: (input.title || code).trim().slice(0, 80),
    description: (input.description || "").trim().slice(0, 240),
    discountPercent: pct,
    minSubtotalUsd: Math.max(0, Number(input.minSubtotalUsd) || 0),
    maxUses: Math.max(1, Math.floor(Number(input.maxUses) || 100)),
    maxUsesPerCustomer: Math.max(1, Math.floor(Number(input.maxUsesPerCustomer) || 1)),
    firstPurchaseOnly: Boolean(input.firstPurchaseOnly),
    active: Boolean(input.active),
    expiresAt: input.expiresAt ? input.expiresAt.slice(0, 24) : undefined,
    usesCount: 0,
    redeemedByKeys: [],
    createdAt: now,
    updatedAt: now,
  };
  store.promos.unshift(rec);
  saveStore();
  return { ok: true, promo: rec };
}

export function updateSocialProfiles(
  input: Partial<Pick<SocialProfilesConfig, "facebookUrl" | "instagramUrl" | "tiktokUrl" | "whatsappUrl" | "xUrl">>,
  adminEmail: string,
): { ok: true; socialProfiles: SocialProfilesConfig } | { ok: false; error: string } {
  const fields: Array<keyof typeof input> = ["facebookUrl", "instagramUrl", "tiktokUrl", "whatsappUrl", "xUrl"];
  for (const f of fields) {
    const val = input[f];
    if (val !== undefined && !isValidHttpUrl(val)) {
      return { ok: false, error: `Invalid URL provided for ${f}. Must use https:// or http://.` };
    }
  }
  store.socialProfiles = {
    facebookUrl: (input.facebookUrl ?? store.socialProfiles.facebookUrl).trim().slice(0, 200),
    instagramUrl: (input.instagramUrl ?? store.socialProfiles.instagramUrl).trim().slice(0, 200),
    tiktokUrl: (input.tiktokUrl ?? store.socialProfiles.tiktokUrl).trim().slice(0, 200),
    whatsappUrl: (input.whatsappUrl ?? store.socialProfiles.whatsappUrl).trim().slice(0, 200),
    xUrl: (input.xUrl ?? store.socialProfiles.xUrl).trim().slice(0, 200),
    updatedAt: new Date().toISOString(),
    updatedBy: adminEmail,
  };
  saveStore();
  return { ok: true, socialProfiles: store.socialProfiles };
}

export async function triggerAbandonedCartRecovery(cartId: string): Promise<
  | { ok: true; status: "sent" | "failed" | "not_configured"; detail: string }
  | { ok: false; statusCode: number; error: string }
> {
  const cart = store.abandonedCarts.find((c) => c.id === cartId);
  if (!cart) return { ok: false, statusCode: 404, error: "Abandoned cart not found." };
  if (!cart.consentGranted || !cart.customerEmail) {
    return { ok: false, statusCode: 400, error: "Customer has not provided consented email for recovery." };
  }
  const suppressed = store.subscribers.find((s) => s.email === cart.customerEmail && s.status === "unsubscribed");
  if (suppressed) {
    return { ok: false, statusCode: 400, error: "Customer has unsubscribed from promotional emails." };
  }
  const baseUrl = getAppBaseUrl();
  const unsubToken =
    store.subscribers.find((s) => s.email === cart.customerEmail)?.unsubscribeToken ||
    crypto.randomBytes(16).toString("hex");
  const mail = await sendMarketingEmail({
    template: "marketing_abandoned_cart",
    recipientEmail: cart.customerEmail,
    recipientName: cart.customerName,
    subject: "Complete your OGS Market order",
    heading: "You left items in your cart",
    bodyText: `Your saved cart includes: ${cart.itemTitles.slice(0, 3).join(", ")}.\nEstimated subtotal: $${cart.subtotalUsd.toFixed(2)} USD. Prices and availability are confirmed at checkout.`,
    ctaLabel: "Return to Checkout",
    ctaUrl: `${baseUrl}/checkout?utm_source=email&utm_medium=email&utm_campaign=abandoned-cart`,
    unsubscribeUrl: `${baseUrl}/unsubscribe?token=${unsubToken}`,
    campaignId: cart.id,
  });

  cart.lastRecoveryAttemptAt = new Date().toISOString();
  cart.lastRecoveryStatus = mail.status;
  cart.status = mail.status === "sent" ? "recovery_sent" : "recovery_queued";
  saveStore();
  return { ok: true, status: mail.status, detail: mail.detail };
}

export async function dispatchEmailCampaign(input: {
  template: "marketing_newsletter" | "marketing_retention";
  subject: string;
  heading: string;
  bodyText: string;
  targetMarket: TargetMarketCode | "ALL";
  ctaLabel?: string;
  ctaUrl?: string;
  adminEmail: string;
}): Promise<{ ok: true; campaign: EmailCampaignRecord } | { ok: false; error: string }> {
  if (!input.subject?.trim() || !input.heading?.trim() || !input.bodyText?.trim()) {
    return { ok: false, error: "Subject, heading, and message body are required." };
  }
  const eligible = store.subscribers.filter(
    (s) =>
      s.status === "subscribed" &&
      (input.targetMarket === "ALL" || s.marketCode === input.targetMarket || s.marketCode === "ALL"),
  );
  const campaignId = `em_${crypto.randomBytes(5).toString("hex")}`;
  const baseUrl = getAppBaseUrl();
  let sentCount = 0;
  let failedCount = 0;
  let notConfiguredCount = 0;

  for (const sub of eligible) {
    const res = await sendMarketingEmail({
      template: input.template,
      recipientEmail: sub.email,
      recipientName: sub.name,
      subject: input.subject.trim(),
      heading: input.heading.trim(),
      bodyText: input.bodyText.trim(),
      ctaLabel: input.ctaLabel?.trim(),
      ctaUrl: input.ctaUrl?.trim(),
      unsubscribeUrl: `${baseUrl}/unsubscribe?token=${sub.unsubscribeToken}`,
      campaignId,
    });
    if (res.status === "sent") sentCount++;
    else if (res.status === "failed") failedCount++;
    else notConfiguredCount++;
  }

  const providerStatus: EmailCampaignRecord["providerStatus"] =
    eligible.length === 0
      ? "no_recipients"
      : sentCount > 0 && failedCount === 0
        ? "sent"
        : notConfiguredCount === eligible.length
          ? "not_configured"
          : "failed";

  const record: EmailCampaignRecord = {
    id: campaignId,
    template: input.template,
    subject: input.subject.trim().slice(0, 140),
    heading: input.heading.trim().slice(0, 140),
    bodyText: input.bodyText.trim().slice(0, 2000),
    targetMarket: input.targetMarket,
    ctaLabel: input.ctaLabel?.trim().slice(0, 60),
    ctaUrl: input.ctaUrl?.trim().slice(0, 200),
    sentCount,
    failedCount,
    notConfiguredCount,
    providerStatus,
    createdBy: input.adminEmail,
    createdAt: new Date().toISOString(),
  };
  store.emailCampaigns.unshift(record);
  saveStore();
  return { ok: true, campaign: record };
}

export function buildMarketingAnalytics() {
  const uniqueSessions = new Set(store.events.map((e) => e.sessionToken)).size;
  const pageViews = store.events.filter((e) => e.eventType === "page_view" || e.eventType === "country_landing_view").length;
  const productViews = store.events.filter((e) => e.eventType === "product_view").length;
  const addToCarts = store.events.filter((e) => e.eventType === "add_to_cart").length;
  const checkoutStarts = store.events.filter((e) => e.eventType === "checkout_start").length;
  const verifiedTxs = listVerifiedPaidTransactions();
  const checkoutCompletions = verifiedTxs.length;

  const uniqueBuyers = new Set(verifiedTxs.map((t) => t.userId || t.customerEmail.toLowerCase()));
  const buyerCounts = new Map<string, number>();
  for (const t of verifiedTxs) {
    const k = t.userId || t.customerEmail.toLowerCase();
    buyerCounts.set(k, (buyerCounts.get(k) || 0) + 1);
  }
  const repeatBuyers = Array.from(buyerCounts.values()).filter((c) => c >= 2).length;
  const repeatPurchaseRatePct =
    uniqueBuyers.size > 0 ? Number(((repeatBuyers / uniqueBuyers.size) * 100).toFixed(1)) : 0;

  const totalAdSpendUsd = Number(
    store.campaigns.reduce((sum, c) => sum + (c.adSpendUsd || 0), 0).toFixed(2),
  );
  const campaignRevenueUsd = Number(
    verifiedTxs.reduce((sum, t) => sum + (t.totalUsd || 0), 0).toFixed(2),
  );
  const conversionRatePct =
    uniqueSessions > 0 ? Number(((checkoutCompletions / uniqueSessions) * 100).toFixed(2)) : 0;
  const customerAcquisitionCostUsd =
    totalAdSpendUsd > 0 && uniqueBuyers.size > 0
      ? Number((totalAdSpendUsd / uniqueBuyers.size).toFixed(2))
      : null;

  const trafficMap: Record<TrafficSourceChannel, number> = {
    organic: 0,
    paid_search: 0,
    paid_social: 0,
    social_organic: 0,
    email: 0,
    referral: 0,
    whatsapp: 0,
    direct: 0,
  };
  for (const ev of store.events) {
    if (ev.eventType === "page_view" || ev.eventType === "country_landing_view" || ev.eventType === "product_view") {
      trafficMap[ev.channel] = (trafficMap[ev.channel] || 0) + 1;
    }
  }

  const campaignPerformance = store.campaigns.map((c) => {
    const matchingEvents = store.events.filter((e) => e.campaign && e.campaign === c.utmCampaign);
    const visits = new Set(matchingEvents.map((e) => e.sessionToken)).size;
    const productViewsCount = matchingEvents.filter((e) => e.eventType === "product_view").length;
    const attributedRevUsd = Number(
      matchingEvents
        .filter((e) => e.eventType === "checkout_complete" && typeof e.orderValueUsd === "number")
        .reduce((sum, e) => sum + (e.orderValueUsd || 0), 0)
        .toFixed(2),
    );
    return {
      ...c,
      recordedVisits: visits,
      productViews: productViewsCount,
      attributedRevenueUsd: attributedRevUsd,
    };
  });

  const marketVisitors: Record<TargetMarketCode, number> = { NG: 0, UK: 0, US: 0 };
  for (const ev of store.events) {
    if (ev.marketCode && marketVisitors[ev.marketCode] !== undefined) {
      marketVisitors[ev.marketCode] += 1;
    }
  }

  return {
    dataNotice:
      "All counts reflect recorded consented events and verified server-side transactions. No simulated traffic, fake conversions, or fabricated ad spend are included.",
    metrics: {
      uniqueVisitors: uniqueSessions,
      pageViews,
      productPageViews: productViews,
      addToCartEvents: addToCarts,
      checkoutStarts,
      checkoutCompletions,
      conversionRatePct,
      uniqueVerifiedBuyers: uniqueBuyers.size,
      repeatBuyers,
      repeatPurchaseRatePct,
      totalAdSpendUsd,
      customerAcquisitionCostUsd,
      verifiedRevenueUsd: campaignRevenueUsd,
      organicTrafficEvents: trafficMap.organic + trafficMap.social_organic,
      paidTrafficEvents: trafficMap.paid_search + trafficMap.paid_social,
      directTrafficEvents: trafficMap.direct,
    },
    trafficSources: Object.entries(trafficMap).map(([channel, events]) => ({ channel, events })),
    marketVisitors: TARGET_MARKETS_META.map((m) => ({
      code: m.code,
      countryName: m.countryName,
      events: marketVisitors[m.code],
    })),
    campaignPerformance,
    referralsSummary: {
      totalCodesIssued: store.referrals.length,
      totalReferralsRecorded: store.referralRedemptions.filter((r) => r.status !== "blocked").length,
      qualifiedReferrals: store.referralRedemptions.filter((r) => r.status === "qualified").length,
      blockedAbuseAttempts: store.referralRedemptions.filter((r) => r.status === "blocked").length,
    },
  };
}

export function getAdminMarketingOverview() {
  const emailProvider = getEmailServiceStatus();
  return {
    generatedAt: new Date().toISOString(),
    storageNotice:
      "Marketing ledger uses ephemeral local storage (/tmp JSON) in this sandbox environment. Migrate to durable database storage before live launch.",
    emailProvider,
    emailLogs: getEmailLogs(30).filter((l) => l.template.startsWith("marketing_")),
    analytics: buildMarketingAnalytics(),
    markets: getVerifiedMarketReadiness(),
    campaigns: store.campaigns,
    promos: store.promos.map((p) => ({
      ...p,
      redeemedByKeys: undefined, // Never send hashes unnecessarily to UI
      uniqueRedeemedCount: p.redeemedByKeys.length,
    })),
    referrals: store.referrals,
    recentReferralRedemptions: store.referralRedemptions.slice(0, 40),
    abandonedCarts: store.abandonedCarts.map((c) => ({
      ...c,
      customerEmail: c.customerEmail ? maskEmail(c.customerEmail) : undefined,
      hasEmail: Boolean(c.customerEmail),
    })),
    subscribersSummary: {
      total: store.subscribers.length,
      subscribed: store.subscribers.filter((s) => s.status === "subscribed").length,
      unsubscribed: store.subscribers.filter((s) => s.status === "unsubscribed").length,
      records: store.subscribers.slice(0, 100).map((s) => ({
        id: s.id,
        maskedEmail: maskEmail(s.email),
        marketCode: s.marketCode,
        status: s.status,
        consentVersion: s.consentVersion,
        consentSource: s.consentSource,
        consentTimestamp: s.consentTimestamp,
        unsubscribedAt: s.unsubscribedAt,
        welcomeEmailStatus: s.welcomeEmailStatus,
      })),
    },
    emailCampaigns: store.emailCampaigns,
    socialProfiles: store.socialProfiles,
  };
}

export function buildSubscribersCsv(): string {
  const esc = (v: string | number | undefined) => {
    const s = String(v ?? "");
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const header = ["id", "masked_email", "market", "status", "consent_version", "consent_source", "consent_timestamp", "unsubscribed_at"].join(",");
  const rows = store.subscribers.map((s) =>
    [s.id, maskEmail(s.email), s.marketCode, s.status, s.consentVersion, s.consentSource, s.consentTimestamp, s.unsubscribedAt || ""].map(esc).join(","),
  );
  return [header, ...rows].join("\n");
}

export function buildXmlSitemap(baseUrlOverride?: string): string {
  const baseUrl = (baseUrlOverride || getAppBaseUrl()).replace(/\/+$/, "");
  const today = new Date().toISOString().slice(0, 10);

  const staticPaths = [
    { loc: "/", changefreq: "daily", priority: "1.0" },
    { loc: "/catalog", changefreq: "daily", priority: "0.9" },
    { loc: "/catalog/physical", changefreq: "daily", priority: "0.8" },
    { loc: "/catalog/digital", changefreq: "daily", priority: "0.8" },
    { loc: "/catalog/subscriptions", changefreq: "daily", priority: "0.8" },
    { loc: "/support", changefreq: "monthly", priority: "0.5" },
    ...TARGET_MARKETS_META.map((m) => ({
      loc: `/markets/${m.slug}`,
      changefreq: "weekly",
      priority: "0.8",
    })),
  ];

  // Include published server-verified digital, subscription, and physical products only
  const productIds = new Set<string>([
    ...getPublicDigitalCatalog().publishedProducts.map((p) => p.id),
    ...getPublicSubscriptionCatalog().publishedProducts.map((p) => p.id),
    ...getPublicSyncedCatalog().publishedProducts.map((p) => p.productId),
  ]);

  const productUrls = Array.from(productIds).map((id) => ({
    loc: `/product/${encodeURIComponent(id)}`,
    changefreq: "weekly",
    priority: "0.7",
  }));

  const escXml = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const urlsXml = [...staticPaths, ...productUrls]
    .map(
      (u) =>
        `  <url>\n    <loc>${escXml(baseUrl + u.loc)}</loc>\n    <lastmod>${today}</lastmod>\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`,
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urlsXml}\n</urlset>\n`;
}
