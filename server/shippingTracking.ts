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

let cacheStore: Ship24CacheStore = defaultCacheStore();

function saveCacheStore(): void {
  // Keep cache bounded to 100 tracking records so snapshot stays tiny in Firestore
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
  }
});

export function resetShip24CacheForTesting(): void {
  if (process.env.NODE_ENV === "production" || process.env.VERCEL) {
    throw new Error("Cache reset is forbidden in production.");
  }
  cacheStore = defaultCacheStore();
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
  return {
    id: "ship24",
    name: "Ship24 Universal Tracking",
    configured,
    integrationStatus: !configured
      ? ("awaiting_api_credentials" as const)
      : used >= monthlyLimit
        ? ("quota_exhausted" as const)
        : ("live_connected" as const),
    freeTierVerifiedDate: "2026-12-25",
    freeTierLimitNote: "Free tier: 10 shipments/month ($0, no credit card, hard stop at quota, webhooks included).",
    monthlyQuotaUsed: used,
    monthlyQuotaLimit: monthlyLimit,
    supportsDhlAndUps: true,
    supportedTargetCountries: ["NG", "CA", "US", "GB", "GH"] as TargetShippingCountryCode[],
    missingRequirement: configured
      ? used >= monthlyLimit
        ? `Monthly Ship24 quota reached (${used}/${monthlyLimit}). Waiting for next UTC month reset or approved upgrade.`
        : "SHIP24_API_KEY configured (server-side only). Tracks DHL, UPS, and other parcels without direct carrier accounts."
      : "Optional: Add SHIP24_API_KEY in server environment variables to track DHL, UPS, and other parcels when a genuine tracking number exists.",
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

  const limit = getShip24MonthlyLimit();
  // Creating a *new* tracker consumes 1 shipment from the monthly quota
  if (!cachedEntry && cacheStore.monthlyCreatesUsed >= limit) {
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
// FedEx REST API OAuth 2.0 Readiness (Meter Number Deprecated in REST API)
// ============================================================================

export function getFedExIntegrationStatus() {
  const apiKey = (process.env.FEDEX_API_KEY || "").trim();
  const secretKey = (process.env.FEDEX_SECRET_KEY || "").trim();
  const accountNumber = (process.env.FEDEX_ACCOUNT_NUMBER || "").trim();
  const envMode = (process.env.FEDEX_ENV || "sandbox").trim().toLowerCase() === "production" ? "production" : "sandbox";

  let status: "awaiting_api_credentials" | "missing_secret" | "configured_sandbox" | "configured_production";
  let missingRequirement: string;

  if (!apiKey && !secretKey) {
    status = "awaiting_api_credentials";
    missingRequirement =
      "Optional: Add FEDEX_API_KEY + FEDEX_SECRET_KEY (and FEDEX_ACCOUNT_NUMBER for negotiated rates). Meter Number is deprecated in FedEx REST API.";
  } else if (apiKey && !secretKey) {
    status = "missing_secret";
    missingRequirement = "FEDEX_API_KEY is set, but FEDEX_SECRET_KEY is required for FedEx REST OAuth 2.0 token exchange.";
  } else if (!apiKey && secretKey) {
    status = "missing_secret";
    missingRequirement = "FEDEX_SECRET_KEY is set, but FEDEX_API_KEY (Client ID) is also required.";
  } else {
    status = envMode === "production" ? "configured_production" : "configured_sandbox";
    missingRequirement = accountNumber
      ? `FedEx REST OAuth credentials configured (${envMode}).`
      : `FedEx REST OAuth configured (${envMode}). Add FEDEX_ACCOUNT_NUMBER for account-specific rate quotes.`;
  }

  return {
    id: "fedex",
    name: "FedEx REST API (OAuth 2.0)",
    envMode,
    accountNumberConfigured: Boolean(accountNumber),
    meterNumberRequired: false,
    integrationStatus:
      status === "configured_production" || status === "configured_sandbox"
        ? ("live_connected" as const)
        : ("awaiting_api_credentials" as const),
    detailStatus: status,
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
      return {
        ok: false,
        code: "CJ_RATE_LIMITED",
        reason: "CJdropshipping rate limit reached during authentication (code 1600200). Please retry shortly.",
      };
    }
    const tok = String(authJson?.data?.accessToken || "").trim();
    if (!tok) {
      return { ok: false, code: "CJ_AUTH_INVALID", reason: "CJdropshipping did not return an access token." };
    }
    if (params.useCache) {
      const expMs = authJson?.data?.accessTokenExpiryDate
        ? Date.parse(authJson.data.accessTokenExpiryDate)
        : Date.now() + 23 * 60 * 60 * 1000;
      cachedCjToken = { token: tok, expiresAtMs: Number.isFinite(expMs) ? expMs : Date.now() + 23 * 60 * 60 * 1000 };
    }
    return { ok: true, token: tok };
  } catch (err: unknown) {
    clearTimeout(authTimer);
    const isAbort = err instanceof Error && err.name === "AbortError";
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

    return { available: true, destinationCountry: dest, options };
  } catch (err: unknown) {
    const isAbort = err instanceof Error && err.name === "AbortError";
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

export function getCjDropshippingIntegrationStatus() {
  const configured = Boolean((process.env.CJ_DROPSHIPPING_API_KEY || "").trim());
  return {
    id: "cjdropshipping",
    name: "CJdropshipping API v2.0 (Primary Supplier Quotes & Tracking)",
    configured,
    integrationStatus: configured ? ("live_connected" as const) : ("awaiting_api_credentials" as const),
    readOnlyMode: true,
    verifiedDate: "2026-12-25",
    trackingEndpoint: "/api2.0/v1/logistic/trackInfo",
    freightEndpoint: "/api2.0/v1/logistic/freightCalculate",
    missingRequirement: configured
      ? "CJ_DROPSHIPPING_API_KEY configured (primary source for supplier freight quotes & tracking; live order creation intentionally disabled during development)."
      : "Optional: Add CJ_DROPSHIPPING_API_KEY in server env vars to enable genuine supplier shipping quotations and tracking.",
  };
}
