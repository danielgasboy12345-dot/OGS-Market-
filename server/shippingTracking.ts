/**
 * OGS Market — Real Shipping Rates & Multi-Carrier Tracking Module
 *
 * Official docs verified 2026-12-25:
 * - CJdropshipping API v2.0 (https://developers.cjdropshipping.com/api2.0/v1)
 *   Primary optional supplier source for read-only freight quotes and shipment tracking
 *   (POST /logistic/freightCalculate, GET /logistic/trackInfo — never places live orders).
 * - Ship24 Universal Tracking API (https://api.ship24.com/public/v1)
 *   Optional universal tracking for DHL, UPS, and other parcels when a genuine tracking number exists.
 *   Free tier: 10 shipments/month ($0, no credit card, hard stop at quota, webhooks included).
 * - FedEx REST API OAuth 2.0 (https://apis-sandbox.fedex.com / https://apis.fedex.com)
 *   Optional carrier: requires FEDEX_API_KEY + FEDEX_SECRET_KEY (+ FEDEX_ACCOUNT_NUMBER for negotiated rates).
 *   Meter Number is deprecated/obsolete in REST API.
 * - Direct DHL and UPS accounts/API keys are NOT required.
 *
 * Strict data integrity guarantees:
 * - NEVER fabricates shipping prices, delivery fees, tracking numbers, locations, or events.
 * - Protects against SSRF, CRLF/HTML injection, malformed tracking URLs, and quota exhaustion.
 * - Uses durable Firestore caching (`serverStores/ship24_tracking_cache`) with production /tmp guardrail.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  isDurableFirestoreReady,
  loadDurableStoreSnapshot,
  registerDurableHydrator,
  scheduleDurableStoreSave,
} from "./firebaseDurable.ts";
import { isEphemeralTmpAllowed } from "./durableCoordinator.ts";

export type TargetShippingCountryCode = "NG" | "CA" | "US" | "GB" | "GH";

export type ProviderIntegrationStatus =
  | "not_configured"
  | "configured_unverified"
  | "verified"
  | "degraded"
  | "unavailable";

type TrackedProviderId = "cjdropshipping" | "ship24" | "fedex";

const providerHealthState: Record<
  TrackedProviderId,
  { state?: "verified" | "degraded" | "unavailable"; lastVerifiedAt?: string; lastCheckedAt?: string; lastReason?: string }
> = {
  cjdropshipping: {},
  ship24: {},
  fedex: {},
};

function sanitizeShippingErrorText(raw: unknown, fallback: string): string {
  const cleaned = String(raw || "").replace(/[\r\n\t]+/g, " ").trim();
  if (!cleaned) return fallback;
  return cleaned
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "Bearer [REDACTED]")
    .replace(/CJ-Access-Token:\s*[^\s,;]+/gi, "CJ-Access-Token: [REDACTED]")
    .replace(/\b(?:s24|cj|fedex)_[A-Za-z0-9_\-]{8,}\b/gi, "[REDACTED_KEY]")
    .slice(0, 220);
}

function recordProviderHealth(
  provider: TrackedProviderId,
  state: "verified" | "degraded" | "unavailable",
  reason?: string,
): void {
  const now = new Date().toISOString();
  providerHealthState[provider] = {
    state,
    lastCheckedAt: now,
    lastVerifiedAt: state === "verified" ? now : providerHealthState[provider].lastVerifiedAt,
    lastReason: reason ? sanitizeShippingErrorText(reason, "") : undefined,
  };
}

export function resetProviderHealthForTesting(): void {
  if (process.env.NODE_ENV === "production" || process.env.VERCEL) {
    throw new Error("Provider health reset is forbidden in production.");
  }
  providerHealthState.cjdropshipping = {};
  providerHealthState.ship24 = {};
  providerHealthState.fedex = {};
}

function resolveIntegrationStatus(
  provider: TrackedProviderId,
  configured: boolean,
  unavailableOverride?: boolean,
): ProviderIntegrationStatus {
  if (!configured) return "not_configured";
  if (unavailableOverride) return "unavailable";
  return providerHealthState[provider].state || "configured_unverified";
}

export interface TargetCountryMetadata {
  code: TargetShippingCountryCode;
  name: string;
  primaryCurrency: "NGN" | "CAD" | "USD" | "GBP" | "GHS";
  supportedCheckoutCurrencies: Array<"NGN" | "USD" | "GBP">;
  ship24Supported: boolean;
}

export const TARGET_SHIPPING_COUNTRIES: Record<TargetShippingCountryCode, TargetCountryMetadata> = {
  NG: {
    code: "NG",
    name: "Nigeria",
    primaryCurrency: "NGN",
    supportedCheckoutCurrencies: ["NGN", "USD", "GBP"],
    ship24Supported: true,
  },
  CA: {
    code: "CA",
    name: "Canada",
    primaryCurrency: "CAD",
    supportedCheckoutCurrencies: ["USD", "GBP", "NGN"],
    ship24Supported: true,
  },
  US: {
    code: "US",
    name: "United States",
    primaryCurrency: "USD",
    supportedCheckoutCurrencies: ["USD", "GBP", "NGN"],
    ship24Supported: true,
  },
  GB: {
    code: "GB",
    name: "United Kingdom",
    primaryCurrency: "GBP",
    supportedCheckoutCurrencies: ["GBP", "USD", "NGN"],
    ship24Supported: true,
  },
  GH: {
    code: "GH",
    name: "Ghana",
    primaryCurrency: "GHS",
    supportedCheckoutCurrencies: ["USD", "GBP", "NGN"],
    ship24Supported: true,
  },
};

export function normalizeShippingCountryCode(raw: string | undefined | null): TargetShippingCountryCode | null {
  const clean = String(raw || "").trim().toUpperCase();
  if (!clean) return null;
  if (clean === "UK") return "GB";
  if (clean === "NGN") return "NG";
  if (clean === "USD") return "US";
  if (clean === "GBP") return "GB";
  if (clean === "CAD") return "CA";
  if (clean === "GHS") return "GH";
  if (clean === "NG" || clean === "CA" || clean === "US" || clean === "GB" || clean === "GH") {
    return clean;
  }
  return null;
}

export function sanitizeTrackingNumber(raw: string | undefined | null): { ok: true; value: string } | { ok: false; error: string } {
  const cleaned = String(raw || "").trim().toUpperCase();
  if (!cleaned) return { ok: false, error: "Tracking number is required." };
  if (cleaned.length < 6 || cleaned.length > 40) {
    return { ok: false, error: "Tracking number length must be between 6 and 40 characters." };
  }
  if (!/^[A-Z0-9-]+$/.test(cleaned)) {
    return { ok: false, error: "Tracking number contains invalid characters (only A–Z, 0–9, and hyphens allowed)." };
  }
  if (/^(0+|1+|TEST|FAKE|DEMO|SAMPLE|NONE|N\/A)$/.test(cleaned)) {
    return { ok: false, error: "Placeholder or invalid tracking number rejected." };
  }
  return { ok: true, value: cleaned };
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  if (
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "::1" ||
    h === "0.0.0.0" ||
    h.endsWith(".local") ||
    h.endsWith(".internal")
  ) {
    return true;
  }
  // Reject IPv4 private/link-local ranges
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

export function sanitizeExternalTrackingUrl(raw: string | undefined | null): string | undefined {
  const s = String(raw || "").trim();
  if (!s || /[\r\n\t\0<>]/.test(s)) return undefined;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:") return undefined;
    if (!u.hostname || isPrivateOrLocalHostname(u.hostname)) return undefined;
    if (u.username || u.password) return undefined;
    return u.toString();
  } catch {
    return undefined;
  }
}

// ============================================================================
// Durable Cache & Quota Guard for Ship24 (protects 10 shipments/month free tier)
// ============================================================================

export interface NormalizedTrackingEvent {
  eventId: string;
  occurrenceDatetime: string;
  status: string;
  statusMilestone: string;
  location: string;
  courierCode: string;
}

export interface Ship24TrackingResult {
  ok: boolean;
  status:
    | "found"
    | "not_found"
    | "invalid_tracking_number"
    | "not_configured"
    | "quota_exhausted"
    | "quota_persistence_unavailable"
    | "rate_limited"
    | "provider_error"
    | "timeout";
  provider: "ship24";
  cached: boolean;
  trackingNumber?: string;
  trackerId?: string;
  courierCode?: string;
  statusMilestone?: string;
  events: NormalizedTrackingEvent[];
  message: string;
  checkedAt: string;
}

interface CachedShip24Entry {
  trackingNumber: string;
  destinationCountry?: string;
  trackerId?: string;
  courierCode?: string;
  statusMilestone?: string;
  events: NormalizedTrackingEvent[];
  status: "found" | "not_found";
  cachedAtMs: number;
}

interface Ship24CacheStore {
  monthKey: string;
  monthlyCreatesUsed: number;
  entries: Record<string, CachedShip24Entry>;
}

const CACHE_FILE = path.join(os.tmpdir(), "ogs-ship24-cache-v1.json");
const SHIP24_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes per tracking number
const DEFAULT_SHIP24_MONTHLY_LIMIT = 10; // Official Ship24 free tier hard cap

function currentMonthKey(nowMs = Date.now()): string {
  const d = new Date(nowMs);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function defaultCacheStore(): Ship24CacheStore {
  return {
    monthKey: currentMonthKey(),
    monthlyCreatesUsed: 0,
    entries: {},
  };
}

function loadLocalCacheStore(): Ship24CacheStore {
  if (!isEphemeralTmpAllowed()) {
    return defaultCacheStore();
  }
  try {
    if (!fs.existsSync(CACHE_FILE)) return defaultCacheStore();
    const raw = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8")) as Partial<Ship24CacheStore>;
    const curMonth = currentMonthKey();
    if (!raw || typeof raw !== "object" || !raw.entries || typeof raw.entries !== "object") {
      return defaultCacheStore();
    }
    if (raw.monthKey !== curMonth) {
      return defaultCacheStore();
    }
    const used = Number(raw.monthlyCreatesUsed);
    return {
      monthKey: curMonth,
      monthlyCreatesUsed: Number.isFinite(used) && used >= 0 ? Math.floor(used) : 0,
      entries: raw.entries,
    };
  } catch {
    return defaultCacheStore();
  }
}

let cacheStore: Ship24CacheStore = loadLocalCacheStore();
let cacheHydratedFromDurable = false;

export function getShip24QuotaPersistenceMode(): "durable_firestore" | "ephemeral_local_file" | "unpersisted_memory" {
  if (isDurableFirestoreReady()) return "durable_firestore";
  if (isEphemeralTmpAllowed()) return "ephemeral_local_file";
  return "unpersisted_memory";
}

function saveCacheStore(): void {
  // Keep cache bounded to 100 tracking records so snapshot stays tiny in Firestore.
  // Note: `monthlyCreatesUsed` is stored separately and is NEVER decremented on record eviction.
  const keys = Object.keys(cacheStore.entries);
  if (keys.length > 100) {
    keys
      .sort((a, b) => (cacheStore.entries[a]?.cachedAtMs || 0) - (cacheStore.entries[b]?.cachedAtMs || 0))
      .slice(0, keys.length - 100)
      .forEach((k) => {
        delete cacheStore.entries[k];
      });
  }
  if (isDurableFirestoreReady()) {
    scheduleDurableStoreSave("ship24_tracking_cache", cacheStore);
    return;
  }
  if (!isEphemeralTmpAllowed()) {
    return;
  }
  try {
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cacheStore, null, 2), { mode: 0o600 });
  } catch {
    // Non-fatal in read-only dev containers
  }
}

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Ship24CacheStore>("ship24_tracking_cache");
  if (snap && typeof snap === "object" && snap.entries && typeof snap.entries === "object") {
    const curMonth = currentMonthKey();
    cacheStore =
      snap.monthKey === curMonth
        ? { monthKey: snap.monthKey, monthlyCreatesUsed: Number(snap.monthlyCreatesUsed || 0), entries: snap.entries }
        : defaultCacheStore();
    cacheHydratedFromDurable = true;
  }
});

export function resetShip24CacheForTesting(options?: { reloadFromDisk?: boolean }): void {
  if (process.env.NODE_ENV === "production" || process.env.VERCEL) {
    throw new Error("Cache reset is forbidden in production.");
  }
  cacheStore = options?.reloadFromDisk ? loadLocalCacheStore() : defaultCacheStore();
  cacheHydratedFromDurable = false;
}

export function getShip24MonthlyLimit(): number {
  const raw = Number((process.env.SHIP24_MONTHLY_LIMIT || "").trim());
  if (Number.isFinite(raw) && raw >= 1 && raw <= 1_000_000) return Math.floor(raw);
  return DEFAULT_SHIP24_MONTHLY_LIMIT;
}

export function getShip24IntegrationStatus() {
  const configured = Boolean((process.env.SHIP24_API_KEY || "").trim());
  const curMonth = currentMonthKey();
  const used = cacheStore.monthKey === curMonth ? cacheStore.monthlyCreatesUsed : 0;
  const monthlyLimit = getShip24MonthlyLimit();
  const persistenceMode = getShip24QuotaPersistenceMode();
  const isQuotaExhausted = configured && used >= monthlyLimit;
  const integrationStatus: ProviderIntegrationStatus = !configured
    ? "not_configured"
    : isQuotaExhausted || persistenceMode === "unpersisted_memory"
      ? "degraded"
      : resolveIntegrationStatus("ship24", configured);

  return {
    id: "ship24",
    name: "Ship24 Universal Tracking",
    configured,
    integrationStatus,
    webhookSupported: false,
    webhookDeferralReason:
      "Deferred: requires SHIP24_WEBHOOK_SECRET (Bearer token), a verified public HTTPS webhook endpoint, and Ship24 dashboard setup before enabling.",
    quotaPersistenceMode: persistenceMode,
    durableHydrated: cacheHydratedFromDurable,
    lastVerifiedAt: providerHealthState.ship24.lastVerifiedAt,
    lastCheckedAt: providerHealthState.ship24.lastCheckedAt,
    freeTierVerifiedDate: "2026-12-25",
    freeTierLimitNote: "Free tier: 10 shipments/month ($0, no credit card, hard stop at quota, webhooks included).",
    monthlyQuotaUsed: used,
    monthlyQuotaLimit: monthlyLimit,
    supportsDhlAndUps: true,
    supportedTargetCountries: ["NG", "CA", "US", "GB", "GH"] as TargetShippingCountryCode[],
    missingRequirement: !configured
      ? "Optional: Add SHIP24_API_KEY in server environment variables to track DHL, UPS, and other parcels when a genuine tracking number exists."
      : isQuotaExhausted
        ? `Monthly Ship24 quota reached (${used}/${monthlyLimit}). Waiting for next UTC month reset or approved upgrade.`
        : persistenceMode === "unpersisted_memory"
          ? "Durable Firestore is unavailable in this production environment; new Ship24 tracker creation is paused to prevent unsafe monthly quota resets."
          : integrationStatus === "verified"
            ? "SHIP24_API_KEY verified (server-side only). Tracks DHL, UPS, and other parcels within monthly quota."
            : "SHIP24_API_KEY configured (unverified until first approved tracking check). Tracks DHL, UPS, and other parcels without direct carrier accounts.",
  };
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export async function trackParcelWithShip24(params: {
  trackingNumber: string;
  destinationCountry?: string;
  destinationPostCode?: string;
  forceRefresh?: boolean;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}): Promise<Ship24TrackingResult> {
  const nowMs = Date.now();
  const checkedAt = new Date(nowMs).toISOString();

  const san = sanitizeTrackingNumber(params.trackingNumber);
  if (!san.ok) {
    return {
      ok: false,
      status: "invalid_tracking_number",
      provider: "ship24",
      cached: false,
      events: [],
      message: san.error,
      checkedAt,
    };
  }
  const trackingNumber = san.value;

  const apiKey = (process.env.SHIP24_API_KEY || "").trim();
  if (!apiKey || apiKey.startsWith("MY_")) {
    return {
      ok: false,
      status: "not_configured",
      provider: "ship24",
      cached: false,
      trackingNumber,
      events: [],
      message: "Tracking unavailable: SHIP24_API_KEY is not configured on the server.",
      checkedAt,
    };
  }

  // Rotate month counter cleanly
  const curMonth = currentMonthKey(nowMs);
  if (cacheStore.monthKey !== curMonth) {
    cacheStore.monthKey = curMonth;
    cacheStore.monthlyCreatesUsed = 0;
  }

  const destIso = normalizeShippingCountryCode(params.destinationCountry) || undefined;
  const cacheKey = `${trackingNumber}::${destIso || "ANY"}`;
  const cachedEntry = cacheStore.entries[cacheKey];

  // Serve fresh cache to prevent duplicate Ship24 requests and conserve free-tier quota
  if (cachedEntry && !params.forceRefresh && nowMs - cachedEntry.cachedAtMs < SHIP24_CACHE_TTL_MS) {
    return {
      ok: cachedEntry.status === "found",
      status: cachedEntry.status,
      provider: "ship24",
      cached: true,
      trackingNumber,
      trackerId: cachedEntry.trackerId,
      courierCode: cachedEntry.courierCode,
      statusMilestone: cachedEntry.statusMilestone,
      events: cachedEntry.events,
      message:
        cachedEntry.status === "found"
          ? "Showing cached verified Ship24 tracking events."
          : "No tracking events found yet (cached result).",
      checkedAt,
    };
  }

  // Fail closed in production/Vercel when durable Firestore is unavailable so restarts cannot reset the free-tier quota
  const persistenceMode = getShip24QuotaPersistenceMode();
  if (!cachedEntry && persistenceMode === "unpersisted_memory") {
    recordProviderHealth("ship24", "degraded", "Durable Firestore unavailable for Ship24 monthly quota tracking.");
    return {
      ok: false,
      status: "quota_persistence_unavailable",
      provider: "ship24",
      cached: false,
      trackingNumber,
      events: [],
      message: "Ship24 tracking paused: durable quota storage is unavailable in production, preventing unsafe monthly quota resets.",
      checkedAt,
    };
  }

  const limit = getShip24MonthlyLimit();
  // Creating a *new* tracker consumes 1 shipment from the monthly quota
  if (!cachedEntry && cacheStore.monthlyCreatesUsed >= limit) {
    recordProviderHealth("ship24", "degraded", "Monthly quota reached.");
    return {
      ok: false,
      status: "quota_exhausted",
      provider: "ship24",
      cached: false,
      trackingNumber,
      events: [],
      message: `Ship24 monthly tracking quota reached (${cacheStore.monthlyCreatesUsed}/${limit}). No paid overage requested.`,
      checkedAt,
    };
  }

  // Note: Inbound Ship24 webhook receiver is intentionally DEFERRED until SHIP24_WEBHOOK_SECRET
  // and a verified public HTTPS endpoint are configured and approved.

  const fetchFn: FetchLike = params.fetchImpl || fetch;
  const timeoutMs = Math.max(1000, Math.min(12_000, params.timeoutMs ?? 6000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const payload: Record<string, string> = { trackingNumber };
    if (destIso) payload.destinationCountryCode = destIso;
    if (params.destinationPostCode) {
      const cleanPost = String(params.destinationPostCode).trim().slice(0, 20);
      if (/^[A-Za-z0-9 -]+$/.test(cleanPost)) payload.destinationPostCode = cleanPost;
    }

    const res = await fetchFn("https://api.ship24.com/public/v1/trackers/track", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (res.status === 429) {
      recordProviderHealth("ship24", "degraded", "Rate limited (HTTP 429).");
      return {
        ok: false,
        status: "rate_limited",
        provider: "ship24",
        cached: false,
        trackingNumber,
        events: [],
        message: "Ship24 rate limit reached (HTTP 429). Please retry shortly.",
        checkedAt,
      };
    }

    if (res.status === 402 || res.status === 403) {
      const lowerBody = (await res.text().catch(() => "")).toLowerCase();
      const isQuota = res.status === 402 || lowerBody.includes("quota") || lowerBody.includes("limit");
      recordProviderHealth("ship24", isQuota ? "degraded" : "unavailable", isQuota ? "Quota exhausted." : "Auth failed.");
      return {
        ok: false,
        status: isQuota ? "quota_exhausted" : "provider_error",
        provider: "ship24",
        cached: false,
        trackingNumber,
        events: [],
        message: isQuota
          ? "Ship24 plan quota exhausted. Tracking disabled gracefully without billing."
          : "Ship24 authentication/authorization failed. Verify SHIP24_API_KEY on server.",
        checkedAt,
      };
    }

    if (res.status === 404) {
      cacheStore.entries[cacheKey] = {
        trackingNumber,
        destinationCountry: destIso,
        events: [],
        status: "not_found",
        cachedAtMs: nowMs,
      };
      saveCacheStore();
      return {
        ok: false,
        status: "not_found",
        provider: "ship24",
        cached: false,
        trackingNumber,
        events: [],
        message: "Tracking number was not recognized or has no carrier scans yet.",
        checkedAt,
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        status: "provider_error",
        provider: "ship24",
        cached: false,
        trackingNumber,
        events: [],
        message: `Ship24 returned HTTP ${res.status}. No tracking events generated.`,
        checkedAt,
      };
    }

    const json = (await res.json()) as {
      data?: {
        trackings?: Array<{
          tracker?: { trackerId?: string; trackingNumber?: string };
          shipment?: { statusMilestone?: string };
          events?: Array<{
            eventId?: string;
            occurrenceDatetime?: string;
            status?: string;
            statusMilestone?: string;
            location?: string;
            courierCode?: string;
          }>;
        }>;
      };
    };

    const first = json?.data?.trackings?.[0];
    if (!first || !Array.isArray(first.events)) {
      return {
        ok: false,
        status: "not_found",
        provider: "ship24",
        cached: false,
        trackingNumber,
        events: [],
        message: "Ship24 returned no tracking events for this number yet.",
        checkedAt,
      };
    }

    const events: NormalizedTrackingEvent[] = first.events
      .filter((e) => e && typeof e === "object" && (e.status || e.statusMilestone))
      .map((e, idx) => ({
        eventId: String(e.eventId || `${trackingNumber}-${idx}`).slice(0, 80),
        occurrenceDatetime: String(e.occurrenceDatetime || checkedAt).slice(0, 40),
        status: String(e.status || e.statusMilestone || "update").slice(0, 160),
        statusMilestone: String(e.statusMilestone || "in_transit").slice(0, 60),
        location: String(e.location || "").slice(0, 120),
        courierCode: String(e.courierCode || "").slice(0, 40),
      }))
      .sort((a, b) => Date.parse(b.occurrenceDatetime) - Date.parse(a.occurrenceDatetime));

    const statusMilestone = first.shipment?.statusMilestone
      ? String(first.shipment.statusMilestone).slice(0, 60)
      : events[0]?.statusMilestone;
    const courierCode = events[0]?.courierCode || undefined;
    const trackerId = first.tracker?.trackerId ? String(first.tracker.trackerId).slice(0, 80) : undefined;

    if (!cachedEntry) {
      cacheStore.monthlyCreatesUsed += 1;
    }
    cacheStore.entries[cacheKey] = {
      trackingNumber,
      destinationCountry: destIso,
      trackerId,
      courierCode,
      statusMilestone,
      events,
      status: events.length > 0 ? "found" : "not_found",
      cachedAtMs: nowMs,
    };
    saveCacheStore();

    recordProviderHealth("ship24", "verified");
    return {
      ok: events.length > 0,
      status: events.length > 0 ? "found" : "not_found",
      provider: "ship24",
      cached: false,
      trackingNumber,
      trackerId,
      courierCode,
      statusMilestone,
      events,
      message:
        events.length > 0
          ? `Retrieved ${events.length} verified tracking event(s) from Ship24.`
          : "Tracker created on Ship24; awaiting first carrier scan.",
      checkedAt,
    };
  } catch (err: unknown) {
    clearTimeout(timer);
    const isAbort = err instanceof Error && err.name === "AbortError";
    recordProviderHealth("ship24", "degraded", isAbort ? "Timeout." : "Network error.");
    return {
      ok: false,
      status: isAbort ? "timeout" : "provider_error",
      provider: "ship24",
      cached: false,
      trackingNumber,
      events: [],
      message: isAbort
        ? "Ship24 request timed out. Please retry shortly."
        : "Unable to reach Ship24 tracking service. Showing no fabricated events.",
      checkedAt,
    };
  }
}

// ============================================================================
// FedEx REST API OAuth 2.0 — Sandbox ONLY (Meter Number Deprecated)
// Defaults strictly to https://apis-sandbox.fedex.com.
// NEVER creates shipments, purchases labels, or hits production endpoints.
// ============================================================================

const FEDEX_SANDBOX_BASE_URL = "https://apis-sandbox.fedex.com";
let cachedFedExToken: { token: string; expiresAtMs: number } | null = null;

export function clearFedExTokenCacheForTesting(): void {
  if (process.env.NODE_ENV === "production" || process.env.VERCEL) {
    throw new Error("FedEx token cache reset is forbidden in production.");
  }
  cachedFedExToken = null;
}

export interface FedExSandboxRateOption {
  serviceType: string;
  serviceName: string;
  totalNetCharge: number;
  currency: string;
  deliveryTimestamp?: string;
  quoteSource: "fedex_sandbox_api";
}

export interface FedExTrackingResult {
  ok: boolean;
  status:
    | "found"
    | "not_found"
    | "invalid_tracking_number"
    | "not_configured"
    | "production_blocked"
    | "rate_limited"
    | "provider_error"
    | "timeout";
  provider: "fedex_sandbox";
  trackingNumber?: string;
  latestStatus?: string;
  events: NormalizedTrackingEvent[];
  message: string;
  checkedAt: string;
}

async function getFedExSandboxOAuthToken(params: {
  apiKey: string;
  secretKey: string;
  timeoutMs: number;
  fetchFn: FetchLike;
  useCache: boolean;
}): Promise<{ ok: true; token: string } | { ok: false; code: string; reason: string }> {
  if (params.useCache && cachedFedExToken && Date.now() < cachedFedExToken.expiresAtMs - 60_000) {
    return { ok: true, token: cachedFedExToken.token };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), params.timeoutMs);
  try {
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: params.apiKey,
      client_secret: params.secretKey,
    }).toString();
    const res = await params.fetchFn(`${FEDEX_SANDBOX_BASE_URL}/oauth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body,
      redirect: "error",
      signal: ctrl.signal,
    });
    if (res.status === 429) {
      recordProviderHealth("fedex", "degraded", "FedEx sandbox OAuth rate limited (HTTP 429).");
      return { ok: false, code: "FEDEX_RATE_LIMITED", reason: "FedEx sandbox rate limit reached during OAuth (HTTP 429)." };
    }
    if (!res.ok) {
      recordProviderHealth("fedex", "unavailable", `FedEx sandbox OAuth rejected (HTTP ${res.status}).`);
      return { ok: false, code: "FEDEX_AUTH_FAILED", reason: `FedEx sandbox authentication failed (HTTP ${res.status}).` };
    }
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    const token = String(json.access_token || "").trim();
    if (!token) {
      recordProviderHealth("fedex", "unavailable", "FedEx sandbox OAuth did not return an access token.");
      return { ok: false, code: "FEDEX_AUTH_INVALID", reason: "FedEx sandbox did not return an OAuth access token." };
    }
    if (params.useCache) {
      const ttlSec = Number.isFinite(Number(json.expires_in)) && Number(json.expires_in) > 120 ? Number(json.expires_in) : 3600;
      cachedFedExToken = { token, expiresAtMs: Date.now() + ttlSec * 1000 };
    }
    recordProviderHealth("fedex", "verified");
    return { ok: true, token };
  } catch (err: unknown) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    recordProviderHealth("fedex", "degraded", isAbort ? "FedEx sandbox OAuth timeout." : "FedEx sandbox OAuth network error.");
    return {
      ok: false,
      code: isAbort ? "FEDEX_TIMEOUT" : "FEDEX_NETWORK_ERROR",
      reason: isAbort
        ? "FedEx sandbox OAuth request timed out."
        : "Unable to reach FedEx sandbox OAuth service.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function quoteFedExSandboxRates(params: {
  shipperCountryCode: string;
  shipperPostalCode?: string;
  recipientCountryCode: TargetShippingCountryCode;
  recipientPostalCode?: string;
  weightKg: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}): Promise<
  | { available: true; environment: "sandbox"; destinationCountry: TargetShippingCountryCode; options: FedExSandboxRateOption[] }
  | { available: false; code: string; reason: string }
> {
  const apiKey = (process.env.FEDEX_API_KEY || "").trim();
  const secretKey = (process.env.FEDEX_SECRET_KEY || "").trim();
  const accountNumber = (process.env.FEDEX_ACCOUNT_NUMBER || "").trim();
  const envMode = (process.env.FEDEX_ENV || "sandbox").trim().toLowerCase();

  if (envMode === "production") {
    return {
      available: false,
      code: "FEDEX_PRODUCTION_BLOCKED",
      reason: "FedEx production endpoint is disabled during sandbox verification. Set FEDEX_ENV=sandbox.",
    };
  }
  if (!apiKey || !secretKey || apiKey.startsWith("MY_") || secretKey.startsWith("MY_")) {
    return {
      available: false,
      code: "FEDEX_NOT_CONFIGURED",
      reason: "Shipping quotation unavailable: optional FEDEX_API_KEY and FEDEX_SECRET_KEY are not both configured.",
    };
  }
  const dest = normalizeShippingCountryCode(params.recipientCountryCode);
  if (!dest) {
    return {
      available: false,
      code: "UNSUPPORTED_COUNTRY",
      reason: `Shipping quotation unavailable: unsupported destination country (${params.recipientCountryCode}).`,
    };
  }
  const weightKg = Number(params.weightKg);
  if (!Number.isFinite(weightKg) || weightKg <= 0 || weightKg > 150) {
    return { available: false, code: "INVALID_WEIGHT", reason: "Package weight must be between 0 and 150 kg." };
  }

  const fetchFn: FetchLike = params.fetchImpl || fetch;
  const timeoutMs = Math.max(25, Math.min(12_000, params.timeoutMs ?? 8000));
  const auth = await getFedExSandboxOAuthToken({
    apiKey,
    secretKey,
    timeoutMs,
    fetchFn,
    useCache: !params.fetchImpl,
  });
  if (!auth.ok) {
    return { available: false, code: auth.code, reason: `Shipping quotation unavailable: ${auth.reason}` };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const shipperIso = params.shipperCountryCode.trim().toUpperCase().slice(0, 2) || "US";
    const ratePayload: Record<string, unknown> = {
      ...(accountNumber ? { accountNumber: { value: accountNumber } } : {}),
      requestedShipment: {
        shipper: {
          address: {
            countryCode: shipperIso,
            ...(params.shipperPostalCode ? { postalCode: String(params.shipperPostalCode).trim().slice(0, 20) } : {}),
          },
        },
        recipient: {
          address: {
            countryCode: dest,
            ...(params.recipientPostalCode ? { postalCode: String(params.recipientPostalCode).trim().slice(0, 20) } : {}),
          },
        },
        pickupType: "DROPOFF_AT_FEDEX_LOCATION",
        rateRequestType: accountNumber ? ["ACCOUNT", "LIST"] : ["LIST"],
        requestedPackageLineItems: [
          {
            weight: { units: "KG", value: Number(weightKg.toFixed(2)) },
            ...(params.lengthCm && params.widthCm && params.heightCm
              ? {
                  dimensions: {
                    length: Math.max(1, Math.round(params.lengthCm)),
                    width: Math.max(1, Math.round(params.widthCm)),
                    height: Math.max(1, Math.round(params.heightCm)),
                    units: "CM",
                  },
                }
              : {}),
          },
        ],
      },
    };

    const res = await fetchFn(`${FEDEX_SANDBOX_BASE_URL}/rate/v1/rates/quotes`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${auth.token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(ratePayload),
      redirect: "error",
      signal: ctrl.signal,
    });
    if (res.status === 429) {
      recordProviderHealth("fedex", "degraded", "FedEx sandbox rate limit (HTTP 429).");
      return { available: false, code: "FEDEX_RATE_LIMITED", reason: "Shipping quotation unavailable: FedEx sandbox rate limit reached (HTTP 429)." };
    }
    if (!res.ok) {
      recordProviderHealth("fedex", "degraded", `FedEx sandbox rate API HTTP ${res.status}.`);
      return { available: false, code: "FEDEX_RATE_ERROR", reason: `Shipping quotation unavailable: FedEx sandbox rate API returned HTTP ${res.status}.` };
    }

    const json = (await res.json()) as {
      output?: {
        rateReplyDetails?: Array<{
          serviceType?: string;
          serviceName?: string;
          operationalDetail?: { deliveryDate?: string };
          ratedShipmentDetails?: Array<{
            totalNetCharge?: number | string;
            currency?: string;
          }>;
        }>;
      };
    };
    const details = Array.isArray(json.output?.rateReplyDetails) ? json.output!.rateReplyDetails : [];
    const options: FedExSandboxRateOption[] = [];
    for (const row of details) {
      const rateDetail = row.ratedShipmentDetails?.[0];
      const charge = Number(rateDetail?.totalNetCharge);
      const currency = String(rateDetail?.currency || "USD").toUpperCase().slice(0, 5);
      const serviceName = String(row.serviceName || row.serviceType || "").trim().slice(0, 100);
      if (!serviceName || !Number.isFinite(charge) || charge <= 0) continue;
      options.push({
        serviceType: String(row.serviceType || serviceName).slice(0, 60),
        serviceName,
        totalNetCharge: Number(charge.toFixed(2)),
        currency,
        ...(row.operationalDetail?.deliveryDate ? { deliveryTimestamp: String(row.operationalDetail.deliveryDate).slice(0, 40) } : {}),
        quoteSource: "fedex_sandbox_api",
      });
    }
    if (options.length === 0) {
      return {
        available: false,
        code: "FEDEX_NO_OPTIONS",
        reason: `Shipping quotation unavailable: FedEx sandbox returned no valid quotes to ${TARGET_SHIPPING_COUNTRIES[dest].name} (${dest}).`,
      };
    }
    recordProviderHealth("fedex", "verified");
    return { available: true, environment: "sandbox", destinationCountry: dest, options };
  } catch (err: unknown) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    recordProviderHealth("fedex", "degraded", isAbort ? "FedEx sandbox rate timeout." : "FedEx sandbox rate network error.");
    return {
      available: false,
      code: isAbort ? "FEDEX_TIMEOUT" : "FEDEX_NETWORK_ERROR",
      reason: isAbort
        ? "Shipping quotation unavailable: FedEx sandbox rate request timed out."
        : "Shipping quotation unavailable: unable to reach FedEx sandbox rate API.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function trackParcelWithFedExSandbox(params: {
  trackingNumber: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}): Promise<FedExTrackingResult> {
  const checkedAt = new Date().toISOString();
  const san = sanitizeTrackingNumber(params.trackingNumber);
  if (!san.ok) {
    return { ok: false, status: "invalid_tracking_number", provider: "fedex_sandbox", events: [], message: san.error, checkedAt };
  }
  const trackingNumber = san.value;
  const envMode = (process.env.FEDEX_ENV || "sandbox").trim().toLowerCase();
  if (envMode === "production") {
    return {
      ok: false,
      status: "production_blocked",
      provider: "fedex_sandbox",
      trackingNumber,
      events: [],
      message: "FedEx production endpoint is disabled during sandbox verification. Set FEDEX_ENV=sandbox.",
      checkedAt,
    };
  }
  const apiKey = (process.env.FEDEX_API_KEY || "").trim();
  const secretKey = (process.env.FEDEX_SECRET_KEY || "").trim();
  if (!apiKey || !secretKey || apiKey.startsWith("MY_") || secretKey.startsWith("MY_")) {
    return {
      ok: false,
      status: "not_configured",
      provider: "fedex_sandbox",
      trackingNumber,
      events: [],
      message: "Tracking unavailable: optional FEDEX_API_KEY and FEDEX_SECRET_KEY are not both configured.",
      checkedAt,
    };
  }

  const fetchFn: FetchLike = params.fetchImpl || fetch;
  const timeoutMs = Math.max(25, Math.min(12_000, params.timeoutMs ?? 8000));
  const auth = await getFedExSandboxOAuthToken({
    apiKey,
    secretKey,
    timeoutMs,
    fetchFn,
    useCache: !params.fetchImpl,
  });
  if (!auth.ok) {
    return {
      ok: false,
      status: auth.code === "FEDEX_RATE_LIMITED" ? "rate_limited" : auth.code === "FEDEX_TIMEOUT" ? "timeout" : "provider_error",
      provider: "fedex_sandbox",
      trackingNumber,
      events: [],
      message: auth.reason,
      checkedAt,
    };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(`${FEDEX_SANDBOX_BASE_URL}/track/v1/trackingnumbers`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${auth.token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        includeDetailedScans: true,
        trackingInfo: [{ trackingNumberInfo: { trackingNumber } }],
      }),
      redirect: "error",
      signal: ctrl.signal,
    });
    if (res.status === 429) {
      recordProviderHealth("fedex", "degraded", "FedEx sandbox tracking rate limit (HTTP 429).");
      return { ok: false, status: "rate_limited", provider: "fedex_sandbox", trackingNumber, events: [], message: "FedEx sandbox rate limit reached (HTTP 429).", checkedAt };
    }
    if (!res.ok) {
      recordProviderHealth("fedex", "degraded", `FedEx sandbox tracking HTTP ${res.status}.`);
      return { ok: false, status: "provider_error", provider: "fedex_sandbox", trackingNumber, events: [], message: `FedEx sandbox tracking API returned HTTP ${res.status}.`, checkedAt };
    }

    const json = (await res.json()) as {
      output?: {
        completeTrackResults?: Array<{
          trackResults?: Array<{
            latestStatusDetail?: { description?: string; statusByLocale?: string; code?: string };
            scanEvents?: Array<{
              date?: string;
              eventDescription?: string;
              derivedStatus?: string;
              scanLocation?: { city?: string; countryCode?: string };
            }>;
          }>;
        }>;
      };
    };
    const trackResult = json.output?.completeTrackResults?.[0]?.trackResults?.[0];
    const latestStatus = trackResult?.latestStatusDetail?.description || trackResult?.latestStatusDetail?.statusByLocale;
    const rawScans = Array.isArray(trackResult?.scanEvents) ? trackResult!.scanEvents : [];
    const events: NormalizedTrackingEvent[] = rawScans
      .filter((e) => e && (e.eventDescription || e.derivedStatus))
      .map((e, idx) => ({
        eventId: `${trackingNumber}-fdx-${idx}`.slice(0, 80),
        occurrenceDatetime: String(e.date || "").trim().slice(0, 40),
        status: String(e.eventDescription || e.derivedStatus || "update").trim().slice(0, 160),
        statusMilestone: String(e.derivedStatus || latestStatus || "in_transit").trim().slice(0, 60),
        location: [e.scanLocation?.city, e.scanLocation?.countryCode].filter(Boolean).join(", ").slice(0, 120),
        courierCode: "fedex",
      }))
      .sort((a, b) => (Date.parse(b.occurrenceDatetime) || 0) - (Date.parse(a.occurrenceDatetime) || 0));

    if (!latestStatus && events.length === 0) {
      return {
        ok: false,
        status: "not_found",
        provider: "fedex_sandbox",
        trackingNumber,
        events: [],
        message: "No tracking scans returned by FedEx sandbox for this number.",
        checkedAt,
      };
    }

    recordProviderHealth("fedex", "verified");
    return {
      ok: true,
      status: "found",
      provider: "fedex_sandbox",
      trackingNumber,
      latestStatus: latestStatus ? String(latestStatus).slice(0, 120) : undefined,
      events,
      message: events.length > 0 ? `Retrieved ${events.length} FedEx sandbox scan event(s).` : `FedEx sandbox status: ${latestStatus}.`,
      checkedAt,
    };
  } catch (err: unknown) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    recordProviderHealth("fedex", "degraded", isAbort ? "FedEx sandbox tracking timeout." : "FedEx sandbox tracking network error.");
    return {
      ok: false,
      status: isAbort ? "timeout" : "provider_error",
      provider: "fedex_sandbox",
      trackingNumber,
      events: [],
      message: isAbort
        ? "Tracking unavailable: FedEx sandbox tracking request timed out."
        : "Tracking unavailable: unable to reach FedEx sandbox tracking API.",
      checkedAt,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function getFedExIntegrationStatus() {
  const apiKey = (process.env.FEDEX_API_KEY || "").trim();
  const secretKey = (process.env.FEDEX_SECRET_KEY || "").trim();
  const accountNumber = (process.env.FEDEX_ACCOUNT_NUMBER || "").trim();
  const envMode = (process.env.FEDEX_ENV || "sandbox").trim().toLowerCase() === "production" ? "production" : "sandbox";

  let status: "not_configured" | "missing_secret" | "configured_sandbox" | "configured_production_blocked";
  let integrationStatus: ProviderIntegrationStatus;
  let missingRequirement: string;

  if (!apiKey && !secretKey) {
    status = "not_configured";
    integrationStatus = "not_configured";
    missingRequirement =
      "Optional: Add FEDEX_API_KEY + FEDEX_SECRET_KEY (and FEDEX_ACCOUNT_NUMBER for negotiated rates). Meter Number is deprecated in FedEx REST API.";
  } else if (apiKey && !secretKey) {
    status = "missing_secret";
    integrationStatus = "unavailable";
    missingRequirement = "FEDEX_API_KEY is set, but FEDEX_SECRET_KEY is required for FedEx REST OAuth 2.0 token exchange.";
  } else if (!apiKey && secretKey) {
    status = "missing_secret";
    integrationStatus = "unavailable";
    missingRequirement = "FEDEX_SECRET_KEY is set, but FEDEX_API_KEY (Client ID) is also required.";
  } else if (envMode === "production") {
    status = "configured_production_blocked";
    integrationStatus = "unavailable";
    missingRequirement = "FEDEX_ENV=production is blocked during sandbox verification. Set FEDEX_ENV=sandbox.";
  } else {
    status = "configured_sandbox";
    integrationStatus = resolveIntegrationStatus("fedex", true);
    missingRequirement = accountNumber
      ? integrationStatus === "verified"
        ? "FedEx REST OAuth sandbox verified (apis-sandbox.fedex.com)."
        : "FedEx REST OAuth credentials configured for sandbox (unverified until handshake succeeds)."
      : "FedEx REST OAuth configured for sandbox (unverified). Add FEDEX_ACCOUNT_NUMBER for account-specific rate quotes.";
  }

  return {
    id: "fedex",
    name: "FedEx REST API (Sandbox OAuth 2.0)",
    envMode,
    sandboxBaseUrl: FEDEX_SANDBOX_BASE_URL,
    accountNumberConfigured: Boolean(accountNumber),
    meterNumberRequired: false,
    shipmentCreationEnabled: false,
    integrationStatus,
    detailStatus: status,
    lastVerifiedAt: providerHealthState.fedex.lastVerifiedAt,
    lastCheckedAt: providerHealthState.fedex.lastCheckedAt,
    missingRequirement,
  };
}

// ============================================================================
// CJdropshipping API v2.0 — Read-Only Freight Quotes & Tracking (NO Live Orders)
// Official endpoints verified 2026-12-25:
//   - POST /api2.0/v1/authentication/getAccessToken
//   - POST /api2.0/v1/logistic/freightCalculate
//   - GET  /api2.0/v1/logistic/trackInfo?trackNumber=... (replaces deprecated getTrackInfo)
// ============================================================================

let cachedCjToken: { token: string; expiresAtMs: number } | null = null;

export function clearCjTokenCacheForTesting(): void {
  if (process.env.NODE_ENV === "production" || process.env.VERCEL) {
    throw new Error("CJ token cache reset is forbidden in production.");
  }
  cachedCjToken = null;
}

export interface CjFreightQuoteOption {
  logisticName: string;
  priceUsd: number;
  priceCny?: number;
  estimatedDeliveryWindow: string;
  destinationCountry: TargetShippingCountryCode;
  startCountryCode: string;
  quoteSource: "live_supplier_api";
}

export interface CjTrackingResult {
  ok: boolean;
  status:
    | "found"
    | "not_found"
    | "invalid_tracking_number"
    | "not_configured"
    | "rate_limited"
    | "provider_error"
    | "timeout";
  provider: "cjdropshipping";
  trackingNumber?: string;
  carrierName?: string;
  shipmentStatus?: string;
  transitCountry?: string;
  signed?: boolean;
  events: NormalizedTrackingEvent[];
  message: string;
  checkedAt: string;
}

async function getCjAccessToken(params: {
  apiKey: string;
  timeoutMs: number;
  fetchFn: FetchLike;
  useCache: boolean;
}): Promise<{ ok: true; token: string } | { ok: false; code: string; reason: string }> {
  if (params.useCache && cachedCjToken && Date.now() < cachedCjToken.expiresAtMs - 60_000) {
    return { ok: true, token: cachedCjToken.token };
  }
  const authCtrl = new AbortController();
  const authTimer = setTimeout(() => authCtrl.abort(), params.timeoutMs);
  try {
    const authRes = await params.fetchFn("https://developers.cjdropshipping.com/api2.0/v1/authentication/getAccessToken", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKey: params.apiKey }),
      redirect: "error",
      signal: authCtrl.signal,
    });
    clearTimeout(authTimer);
    if (!authRes.ok) {
      recordProviderHealth("cjdropshipping", "unavailable", `CJ auth HTTP ${authRes.status}.`);
      return {
        ok: false,
        code: "CJ_AUTH_FAILED",
        reason: `CJdropshipping authentication failed (HTTP ${authRes.status}).`,
      };
    }
    const authJson = (await authRes.json()) as {
      result?: boolean;
      code?: number;
      data?: { accessToken?: string; accessTokenExpiryDate?: string };
    };
    if (authJson.code === 1600200) {
      recordProviderHealth("cjdropshipping", "degraded", "CJ auth rate limited (code 1600200).");
      return {
        ok: false,
        code: "CJ_RATE_LIMITED",
        reason: "CJdropshipping rate limit reached during authentication (code 1600200). Please retry shortly.",
      };
    }
    const tok = String(authJson?.data?.accessToken || "").trim();
    if (!tok) {
      recordProviderHealth("cjdropshipping", "unavailable", "CJ auth returned no access token.");
      return { ok: false, code: "CJ_AUTH_INVALID", reason: "CJdropshipping did not return an access token." };
    }
    if (params.useCache) {
      const expMs = authJson?.data?.accessTokenExpiryDate
        ? Date.parse(authJson.data.accessTokenExpiryDate)
        : Date.now() + 23 * 60 * 60 * 1000;
      cachedCjToken = { token: tok, expiresAtMs: Number.isFinite(expMs) ? expMs : Date.now() + 23 * 60 * 60 * 1000 };
    }
    recordProviderHealth("cjdropshipping", "verified");
    return { ok: true, token: tok };
  } catch (err: unknown) {
    clearTimeout(authTimer);
    const isAbort = err instanceof Error && err.name === "AbortError";
    recordProviderHealth("cjdropshipping", "degraded", isAbort ? "CJ auth timeout." : "CJ auth network error.");
    return {
      ok: false,
      code: isAbort ? "CJ_TIMEOUT" : "CJ_NETWORK_ERROR",
      reason: isAbort
        ? "CJdropshipping authentication timed out."
        : "Unable to reach CJdropshipping authentication service.",
    };
  }
}

export async function quoteCjDropshippingFreight(params: {
  startCountryCode: string;
  endCountryCode: TargetShippingCountryCode;
  products: Array<{ vid: string; quantity: number }>;
  zip?: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}): Promise<
  | { available: true; destinationCountry: TargetShippingCountryCode; options: CjFreightQuoteOption[] }
  | { available: false; code: string; reason: string }
> {
  const apiKey = (process.env.CJ_DROPSHIPPING_API_KEY || "").trim();
  if (!apiKey || apiKey.startsWith("MY_")) {
    return {
      available: false,
      code: "CJ_NOT_CONFIGURED",
      reason: "Shipping quotation unavailable: optional CJ_DROPSHIPPING_API_KEY is not configured on the server.",
    };
  }
  if (!Array.isArray(params.products) || params.products.length === 0) {
    return {
      available: false,
      code: "EMPTY_PRODUCTS",
      reason: "Shipping quotation unavailable: at least one supplier variant ID (vid) is required.",
    };
  }
  const dest = normalizeShippingCountryCode(params.endCountryCode);
  if (!dest) {
    return {
      available: false,
      code: "UNSUPPORTED_COUNTRY",
      reason: `Shipping quotation unavailable: unsupported destination country (${params.endCountryCode}).`,
    };
  }

  const startIso = params.startCountryCode.trim().toUpperCase().slice(0, 2) || "CN";
  const fetchFn: FetchLike = params.fetchImpl || fetch;
  const timeoutMs = Math.max(1000, Math.min(12_000, params.timeoutMs ?? 6000));

  const auth = await getCjAccessToken({
    apiKey,
    timeoutMs,
    fetchFn,
    useCache: !params.fetchImpl,
  });
  if (!auth.ok) {
    return { available: false, code: auth.code, reason: `Shipping quotation unavailable: ${auth.reason}` };
  }

  try {
    // Read-only freight calculation (zero orders placed)
    const bodyPayload: Record<string, unknown> = {
      startCountryCode: startIso,
      endCountryCode: dest,
      products: params.products.map((p) => ({
        vid: String(p.vid).trim().slice(0, 80),
        quantity: Math.max(1, Math.floor(Number(p.quantity || 1))),
      })),
    };
    if (params.zip) {
      const cleanZip = String(params.zip).trim().slice(0, 20);
      if (/^[A-Za-z0-9 -]+$/.test(cleanZip)) bodyPayload.zip = cleanZip;
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await fetchFn("https://developers.cjdropshipping.com/api2.0/v1/logistic/freightCalculate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CJ-Access-Token": auth.token,
      },
      body: JSON.stringify(bodyPayload),
      redirect: "error",
      signal: ctrl.signal,
    });
    clearTimeout(timer);

    if (res.status === 429) {
      return {
        available: false,
        code: "CJ_RATE_LIMITED",
        reason: "Shipping quotation unavailable: CJdropshipping QPS rate limit reached (HTTP 429). Please retry shortly.",
      };
    }
    if (!res.ok) {
      return {
        available: false,
        code: "CJ_FREIGHT_ERROR",
        reason: `Shipping quotation unavailable: CJdropshipping freight API failed (HTTP ${res.status}).`,
      };
    }

    const json = (await res.json()) as {
      result?: boolean;
      code?: number;
      data?: Array<{
        logisticName?: string;
        logisticPrice?: number | string;
        logisticPriceCn?: number | string;
        logisticAging?: string;
      }>;
    };
    if (json.code === 1600200) {
      return {
        available: false,
        code: "CJ_RATE_LIMITED",
        reason: "Shipping quotation unavailable: CJdropshipping rate limit reached (code 1600200). Please retry shortly.",
      };
    }
    if (!Array.isArray(json.data) || json.data.length === 0) {
      return {
        available: false,
        code: "CJ_NO_OPTIONS",
        reason: `Shipping quotation unavailable: CJdropshipping returned no verified shipping methods to ${TARGET_SHIPPING_COUNTRIES[dest].name} (${dest}).`,
      };
    }

    const options: CjFreightQuoteOption[] = [];
    for (const row of json.data) {
      const name = String(row.logisticName || "").trim().slice(0, 100);
      const price = Number(row.logisticPrice);
      const priceCnRaw = row.logisticPriceCn !== undefined ? Number(row.logisticPriceCn) : NaN;
      const aging = String(row.logisticAging || "").trim().slice(0, 60);
      if (!name || !Number.isFinite(price) || price <= 0) continue;
      options.push({
        logisticName: name,
        priceUsd: Number(price.toFixed(2)),
        ...(Number.isFinite(priceCnRaw) && priceCnRaw > 0 ? { priceCny: Number(priceCnRaw.toFixed(2)) } : {}),
        estimatedDeliveryWindow: aging || "Delivery window unavailable",
        destinationCountry: dest,
        startCountryCode: startIso,
        quoteSource: "live_supplier_api",
      });
    }

    if (options.length === 0) {
      return {
        available: false,
        code: "CJ_INVALID_PRICES",
        reason: "Shipping quotation unavailable: CJdropshipping did not return valid positive shipping prices.",
      };
    }

    recordProviderHealth("cjdropshipping", "verified");
    return { available: true, destinationCountry: dest, options };
  } catch (err: unknown) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    recordProviderHealth("cjdropshipping", "degraded", isAbort ? "CJ freight timeout." : "CJ freight network error.");
    return {
      available: false,
      code: isAbort ? "CJ_TIMEOUT" : "CJ_NETWORK_ERROR",
      reason: isAbort
        ? "Shipping quotation unavailable: CJdropshipping freight request timed out."
        : "Shipping quotation unavailable: unable to reach CJdropshipping freight API.",
    };
  }
}

export async function trackParcelWithCjDropshipping(params: {
  trackingNumber: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}): Promise<CjTrackingResult> {
  const checkedAt = new Date().toISOString();
  const san = sanitizeTrackingNumber(params.trackingNumber);
  if (!san.ok) {
    return {
      ok: false,
      status: "invalid_tracking_number",
      provider: "cjdropshipping",
      events: [],
      message: san.error,
      checkedAt,
    };
  }
  const trackingNumber = san.value;

  const apiKey = (process.env.CJ_DROPSHIPPING_API_KEY || "").trim();
  if (!apiKey || apiKey.startsWith("MY_")) {
    return {
      ok: false,
      status: "not_configured",
      provider: "cjdropshipping",
      trackingNumber,
      events: [],
      message: "Tracking unavailable: CJ_DROPSHIPPING_API_KEY is not configured on the server.",
      checkedAt,
    };
  }

  const fetchFn: FetchLike = params.fetchImpl || fetch;
  const timeoutMs = Math.max(1000, Math.min(12_000, params.timeoutMs ?? 6000));
  const auth = await getCjAccessToken({
    apiKey,
    timeoutMs,
    fetchFn,
    useCache: !params.fetchImpl,
  });
  if (!auth.ok) {
    return {
      ok: false,
      status: auth.code === "CJ_RATE_LIMITED" ? "rate_limited" : auth.code === "CJ_TIMEOUT" ? "timeout" : "provider_error",
      provider: "cjdropshipping",
      trackingNumber,
      events: [],
      message: auth.reason,
      checkedAt,
    };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    // Current official CJ API v2.0 tracking endpoint (replaces deprecated /logistic/getTrackInfo)
    const url = `https://developers.cjdropshipping.com/api2.0/v1/logistic/trackInfo?trackNumber=${encodeURIComponent(trackingNumber)}`;
    const res = await fetchFn(url, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
        "CJ-Access-Token": auth.token,
      },
      redirect: "error",
      signal: ctrl.signal,
    });
    clearTimeout(timer);

    if (res.status === 429) {
      return {
        ok: false,
        status: "rate_limited",
        provider: "cjdropshipping",
        trackingNumber,
        events: [],
        message: "Tracking unavailable: CJdropshipping rate limit reached (HTTP 429). Please retry shortly.",
        checkedAt,
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        status: "provider_error",
        provider: "cjdropshipping",
        trackingNumber,
        events: [],
        message: `Tracking unavailable: CJdropshipping tracking API returned HTTP ${res.status}.`,
        checkedAt,
      };
    }

    const json = (await res.json()) as {
      result?: boolean;
      code?: number;
      data?: Array<{
        trackNumber?: string;
        logisticName?: string;
        status?: string;
        transitCountry?: string;
        signStatus?: number;
        trackDetailList?: Array<{ date?: string; content?: string; location?: string }>;
      }>;
    };

    if (json.code === 1600200) {
      return {
        ok: false,
        status: "rate_limited",
        provider: "cjdropshipping",
        trackingNumber,
        events: [],
        message: "Tracking unavailable: CJdropshipping rate limit reached (code 1600200). Please retry shortly.",
        checkedAt,
      };
    }

    const first = Array.isArray(json.data) ? json.data[0] : undefined;
    if (!first) {
      return {
        ok: false,
        status: "not_found",
        provider: "cjdropshipping",
        trackingNumber,
        events: [],
        message: "Awaiting supplier tracking information.",
        checkedAt,
      };
    }

    const carrierName = first.logisticName ? String(first.logisticName).trim().slice(0, 100) : undefined;
    const shipmentStatus = first.status ? String(first.status).trim().slice(0, 80) : undefined;
    const transitCountry = first.transitCountry ? String(first.transitCountry).trim().slice(0, 10) : undefined;
    const rawDetails = Array.isArray(first.trackDetailList) ? first.trackDetailList : [];

    const events: NormalizedTrackingEvent[] = rawDetails
      .filter((e) => e && typeof e === "object" && (e.content || e.location))
      .map((e, idx) => ({
        eventId: `${trackingNumber}-cj-${idx}`.slice(0, 80),
        occurrenceDatetime: String(e.date || "").trim().slice(0, 40),
        status: String(e.content || shipmentStatus || "update").trim().slice(0, 160),
        statusMilestone: String(shipmentStatus || "in_transit").trim().slice(0, 60),
        location: String(e.location || "").trim().slice(0, 120),
        courierCode: carrierName || "cjdropshipping",
      }))
      .sort((a, b) => {
        const ta = Date.parse(a.occurrenceDatetime);
        const tb = Date.parse(b.occurrenceDatetime);
        if (!Number.isFinite(ta) && !Number.isFinite(tb)) return 0;
        if (!Number.isFinite(ta)) return 1;
        if (!Number.isFinite(tb)) return -1;
        return tb - ta;
      });

    if (events.length === 0 && !shipmentStatus) {
      return {
        ok: false,
        status: "not_found",
        provider: "cjdropshipping",
        trackingNumber,
        carrierName,
        transitCountry,
        events: [],
        message: "Awaiting supplier tracking information.",
        checkedAt,
      };
    }

    recordProviderHealth("cjdropshipping", "verified");
    return {
      ok: true,
      status: "found",
      provider: "cjdropshipping",
      trackingNumber,
      carrierName,
      shipmentStatus,
      transitCountry,
      signed: first.signStatus === 1,
      events,
      message:
        events.length > 0
          ? `Retrieved ${events.length} verified tracking event(s) from CJdropshipping.`
          : `CJdropshipping shipment status: ${shipmentStatus}.`,
      checkedAt,
    };
  } catch (err: unknown) {
    clearTimeout(timer);
    const isAbort = err instanceof Error && err.name === "AbortError";
    recordProviderHealth("cjdropshipping", "degraded", isAbort ? "CJ tracking timeout." : "CJ tracking network error.");
    return {
      ok: false,
      status: isAbort ? "timeout" : "provider_error",
      provider: "cjdropshipping",
      trackingNumber,
      events: [],
      message: isAbort
        ? "Tracking unavailable: CJdropshipping tracking request timed out."
        : "Tracking unavailable: unable to reach CJdropshipping tracking API.",
      checkedAt,
    };
  }
}

export interface CjProductVariantInfo {
  vid: string;
  variantSku?: string;
  variantName: string;
  variantKey?: string;
  variantSellPriceUsd?: number;
  variantWeightGrams?: number;
}

export interface CjProductInfo {
  pid: string;
  productSku?: string;
  productNameEn: string;
  productImage?: string;
  categoryName?: string;
  sellPriceUsd?: number;
  productWeightGrams?: number;
  variants: CjProductVariantInfo[];
}

export async function lookupCjDropshippingProduct(params: {
  pid?: string;
  productSku?: string;
  keyword?: string;
  pageNum?: number;
  pageSize?: number;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}): Promise<
  | { ok: true; source: "cjdropshipping_api_v2"; products: CjProductInfo[] }
  | { ok: false; code: string; reason: string }
> {
  const apiKey = (process.env.CJ_DROPSHIPPING_API_KEY || "").trim();
  if (!apiKey || apiKey.startsWith("MY_")) {
    return {
      ok: false,
      code: "CJ_NOT_CONFIGURED",
      reason: "CJdropshipping product lookup unavailable: optional CJ_DROPSHIPPING_API_KEY is not configured on the server.",
    };
  }

  const pid = String(params.pid || "").trim().slice(0, 80);
  const productSku = String(params.productSku || "").trim().slice(0, 80);
  const keyword = String(params.keyword || "").trim().slice(0, 100);
  if (!pid && !productSku && !keyword) {
    return {
      ok: false,
      code: "MISSING_QUERY",
      reason: "Provide a CJ product pid, productSku, or keyword to look up product and variant IDs.",
    };
  }

  const fetchFn: FetchLike = params.fetchImpl || fetch;
  const timeoutMs = Math.max(25, Math.min(12_000, params.timeoutMs ?? 8000));
  const auth = await getCjAccessToken({
    apiKey,
    timeoutMs,
    fetchFn,
    useCache: !params.fetchImpl,
  });
  if (!auth.ok) {
    recordProviderHealth("cjdropshipping", auth.code === "CJ_RATE_LIMITED" || auth.code === "CJ_TIMEOUT" ? "degraded" : "unavailable", auth.reason);
    return { ok: false, code: auth.code, reason: auth.reason };
  }

  let endpointUrl: string;
  const isDetailQuery = Boolean(pid || productSku);
  if (pid) {
    endpointUrl = `https://developers.cjdropshipping.com/api2.0/v1/product/query?pid=${encodeURIComponent(pid)}`;
  } else if (productSku) {
    endpointUrl = `https://developers.cjdropshipping.com/api2.0/v1/product/query?productSku=${encodeURIComponent(productSku)}`;
  } else {
    const pageNum = Math.max(1, Math.floor(Number(params.pageNum || 1)));
    const pageSize = Math.max(1, Math.min(20, Math.floor(Number(params.pageSize || 10))));
    endpointUrl = `https://developers.cjdropshipping.com/api2.0/v1/product/list?productNameEn=${encodeURIComponent(keyword)}&pageNum=${pageNum}&pageSize=${pageSize}`;
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(endpointUrl, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
        "CJ-Access-Token": auth.token,
      },
      redirect: "error",
      signal: ctrl.signal,
    });
    if (res.status === 429) {
      recordProviderHealth("cjdropshipping", "degraded", "CJ product API rate limited (HTTP 429).");
      return { ok: false, code: "CJ_RATE_LIMITED", reason: "CJdropshipping product rate limit reached (HTTP 429). Please retry shortly." };
    }
    if (!res.ok) {
      recordProviderHealth("cjdropshipping", "degraded", `CJ product API HTTP ${res.status}.`);
      return { ok: false, code: "CJ_PRODUCT_ERROR", reason: `CJdropshipping product API returned HTTP ${res.status}.` };
    }

    type RawVariant = {
      vid?: string;
      variantSku?: string;
      variantNameEn?: string;
      variantName?: string;
      variantKey?: string;
      variantSellPrice?: number | string;
      variantWeight?: number | string;
    };
    type RawProduct = {
      pid?: string;
      productSku?: string;
      productNameEn?: string;
      productName?: string;
      productImage?: string;
      categoryName?: string;
      sellPrice?: number | string;
      productWeight?: number | string;
      variants?: RawVariant[];
    };

    const json = (await res.json()) as {
      result?: boolean;
      code?: number;
      data?: RawProduct | { list?: RawProduct[] };
    };
    if (json.code === 1600200) {
      recordProviderHealth("cjdropshipping", "degraded", "CJ product API rate limited (code 1600200).");
      return { ok: false, code: "CJ_RATE_LIMITED", reason: "CJdropshipping product rate limit reached (code 1600200). Please retry shortly." };
    }

    const rawProducts: RawProduct[] = isDetailQuery
      ? json.data && typeof json.data === "object" && !Array.isArray(json.data) && "pid" in json.data
        ? [json.data as RawProduct]
        : []
      : json.data && typeof json.data === "object" && "list" in json.data && Array.isArray((json.data as { list?: RawProduct[] }).list)
        ? (json.data as { list: RawProduct[] }).list
        : [];

    const products: CjProductInfo[] = [];
    for (const p of rawProducts) {
      const pId = String(p.pid || "").trim().slice(0, 80);
      const name = String(p.productNameEn || p.productName || "").trim().slice(0, 200);
      if (!pId || !name) continue;
      const sellPriceRaw = Number(p.sellPrice);
      const weightRaw = Number(p.productWeight);
      const variants: CjProductVariantInfo[] = [];
      for (const v of Array.isArray(p.variants) ? p.variants : []) {
        const vid = String(v.vid || "").trim().slice(0, 80);
        if (!vid) continue;
        const vPrice = Number(v.variantSellPrice);
        const vWeight = Number(v.variantWeight);
        variants.push({
          vid,
          ...(v.variantSku ? { variantSku: String(v.variantSku).trim().slice(0, 80) } : {}),
          variantName: String(v.variantNameEn || v.variantName || v.variantKey || vid).trim().slice(0, 160),
          ...(v.variantKey ? { variantKey: String(v.variantKey).trim().slice(0, 80) } : {}),
          ...(Number.isFinite(vPrice) && vPrice > 0 ? { variantSellPriceUsd: Number(vPrice.toFixed(2)) } : {}),
          ...(Number.isFinite(vWeight) && vWeight > 0 ? { variantWeightGrams: Number(vWeight.toFixed(2)) } : {}),
        });
      }
      products.push({
        pid: pId,
        ...(p.productSku ? { productSku: String(p.productSku).trim().slice(0, 80) } : {}),
        productNameEn: name,
        ...(sanitizeExternalTrackingUrl(p.productImage) ? { productImage: sanitizeExternalTrackingUrl(p.productImage) } : {}),
        ...(p.categoryName ? { categoryName: String(p.categoryName).trim().slice(0, 100) } : {}),
        ...(Number.isFinite(sellPriceRaw) && sellPriceRaw > 0 ? { sellPriceUsd: Number(sellPriceRaw.toFixed(2)) } : {}),
        ...(Number.isFinite(weightRaw) && weightRaw > 0 ? { productWeightGrams: Number(weightRaw.toFixed(2)) } : {}),
        variants,
      });
    }

    if (products.length === 0) {
      return { ok: false, code: "CJ_PRODUCT_NOT_FOUND", reason: "No matching products found on CJdropshipping API v2.0." };
    }
    recordProviderHealth("cjdropshipping", "verified");
    return { ok: true, source: "cjdropshipping_api_v2", products };
  } catch (err: unknown) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    recordProviderHealth("cjdropshipping", "degraded", isAbort ? "CJ product lookup timeout." : "CJ product lookup network error.");
    return {
      ok: false,
      code: isAbort ? "CJ_TIMEOUT" : "CJ_NETWORK_ERROR",
      reason: isAbort
        ? "CJdropshipping product lookup timed out."
        : "Unable to reach CJdropshipping product API.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export function getCjDropshippingIntegrationStatus() {
  const configured = Boolean((process.env.CJ_DROPSHIPPING_API_KEY || "").trim());
  const integrationStatus = resolveIntegrationStatus("cjdropshipping", configured);
  return {
    id: "cjdropshipping",
    name: "CJdropshipping API v2.0 (Primary Supplier Products, Quotes & Tracking)",
    configured,
    integrationStatus,
    readOnlyMode: true,
    verifiedDate: "2026-12-25",
    productEndpoint: "/api2.0/v1/product/query",
    productListEndpoint: "/api2.0/v1/product/list",
    trackingEndpoint: "/api2.0/v1/logistic/trackInfo",
    freightEndpoint: "/api2.0/v1/logistic/freightCalculate",
    lastVerifiedAt: providerHealthState.cjdropshipping.lastVerifiedAt,
    lastCheckedAt: providerHealthState.cjdropshipping.lastCheckedAt,
    missingRequirement: !configured
      ? "Optional: Add CJ_DROPSHIPPING_API_KEY in server env vars to enable genuine supplier product lookup, shipping quotations, and tracking."
      : integrationStatus === "verified"
        ? "CJ_DROPSHIPPING_API_KEY verified (read-only product lookup, freight quotes & tracking; live order creation disabled)."
        : "CJ_DROPSHIPPING_API_KEY configured (unverified until first successful API handshake; live order creation intentionally disabled).",
  };
}
