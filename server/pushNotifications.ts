import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDurableFirestoreReady, loadDurableStoreSnapshot, registerDurableHydrator, scheduleDurableStoreSave } from "./firebaseDurable.ts";
import { isEphemeralTmpAllowed } from "./durableCoordinator.ts";

// ============================================================================
// PHASE 27: SECURE WEB PUSH NOTIFICATION ARCHITECTURE
// ============================================================================
// Provider keys (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT) stay
// strictly server-side. Until configured and live-tested with a real Web Push
// provider/service, status honestly reports "not_configured".

const STORE_FILE = path.join(os.tmpdir(), "ogs-market-push-v1.json");

export type PushEventCategory =
  | "orders"
  | "payments"
  | "shipping"
  | "delivery"
  | "digital"
  | "subscriptions"
  | "support"
  | "security";

export interface PushPreferences {
  orders: boolean;
  payments: boolean;
  shipping: boolean;
  delivery: boolean;
  digital: boolean;
  subscriptions: boolean;
  support: boolean;
  security: boolean;
}

export const DEFAULT_PUSH_PREFERENCES: PushPreferences = {
  orders: true,
  payments: true,
  shipping: true,
  delivery: true,
  digital: true,
  subscriptions: true,
  support: true,
  security: true,
};

interface StoredSubscription {
  id: string;
  userId: string;
  endpointHash: string;
  endpointOrigin: string;
  endpointEncrypted: string;
  keysPresent: { p256dh: boolean; auth: boolean };
  enabled: boolean;
  preferences: PushPreferences;
  userAgentSummary: string;
  createdAt: string;
  updatedAt: string;
}

interface PushStore {
  version: 1;
  subscriptions: StoredSubscription[];
  queuedEvents: {
    id: string;
    userId: string;
    category: PushEventCategory;
    title: string;
    url: string;
    deliveryStatus: "not_sent_provider_unconfigured" | "skipped_disabled_by_user";
    createdAt: string;
  }[];
}

const ALLOWED_PUSH_HOST_PATTERNS = [
  "fcm.googleapis.com",
  "push.services.mozilla.com",
  "web.push.apple.com",
  "notify.windows.com",
  "push.api.opera.com",
  "android.googleapis.com",
];

const EPHEMERAL_DEV_PUSH_KEY = crypto.randomBytes(32);

function getEncKey(): Buffer {
  const configured = (process.env.PUSH_SUB_ENC_KEY || process.env.ADMIN_SECURITY_SECRET || "").trim();
  if (configured.length >= 16 && !configured.startsWith("MY_")) {
    return crypto.createHash("sha256").update(`ogs-push:${configured}`).digest();
  }
  const saJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
  if (saJson.length >= 32 && !saJson.startsWith("MY_")) {
    return crypto.createHash("sha256").update(`ogs-push-sa:${saJson}`).digest();
  }
  if (process.env.NODE_ENV === "production" || process.env.VERCEL) {
    throw new Error("PUSH_SUB_ENC_KEY or ADMIN_SECURITY_SECRET is required in production.");
  }
  return EPHEMERAL_DEV_PUSH_KEY;
}

function encryptEndpoint(endpoint: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncKey(), iv);
  const ct = Buffer.concat([cipher.update(endpoint, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${ct.toString("hex")}`;
}

function loadStore(): PushStore {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8")) as Partial<PushStore>;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.subscriptions)) {
        return {
          version: 1,
          subscriptions: parsed.subscriptions,
          queuedEvents: Array.isArray(parsed.queuedEvents) ? parsed.queuedEvents : [],
        };
      }
    }
  } catch {
    // fallback
  }
  return { version: 1, subscriptions: [], queuedEvents: [] };
}

let store: PushStore = loadStore();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<PushStore>>("push_notifications_store");
  if (!snap || typeof snap !== "object") return;
  store = {
    version: 1,
    subscriptions: Array.isArray(snap.subscriptions) ? snap.subscriptions : store.subscriptions,
    queuedEvents: Array.isArray(snap.queuedEvents) ? snap.queuedEvents : store.queuedEvents,
  };
});

function saveStore(): void {
  try {
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("push_notifications_store", store);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[pushNotifications] Refusing ephemeral /tmp write in production because durable Firestore is not ready.");
      return;
    }
    const tmp = `${STORE_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, STORE_FILE);
  } catch (err) {
    console.error("Push store save error:", err instanceof Error ? err.message : err);
  }
}

export function getPushProviderStatus() {
  const pub = (process.env.VAPID_PUBLIC_KEY || "").trim();
  const priv = (process.env.VAPID_PRIVATE_KEY || "").trim();
  const subject = (process.env.VAPID_SUBJECT || "").trim();
  const configured = pub.length >= 20 && priv.length >= 20 && (subject.startsWith("mailto:") || subject.startsWith("https://"));

  return {
    configured,
    providerStatus: configured ? "credentials_present_live_test_required" : "not_configured",
    publicKey: configured ? pub : null,
    missingEnvVars: [
      ...(pub.length < 20 ? ["VAPID_PUBLIC_KEY"] : []),
      ...(priv.length < 20 ? ["VAPID_PRIVATE_KEY"] : []),
      ...(!(subject.startsWith("mailto:") || subject.startsWith("https://")) ? ["VAPID_SUBJECT"] : []),
    ],
    note: configured
      ? "VAPID credentials are present server-side. Real browser delivery must still be verified end-to-end before claiming live status."
      : "Web Push provider credentials are not configured yet. Browser subscriptions and notification preferences are stored securely server-side, ready for activation once VAPID keys and a push delivery worker (e.g., web-push) are configured.",
  };
}

export function validatePushEndpoint(rawEndpoint: unknown): { ok: true; url: URL } | { ok: false; error: string } {
  if (typeof rawEndpoint !== "string" || rawEndpoint.length < 20 || rawEndpoint.length > 2048) {
    return { ok: false, error: "Invalid push subscription endpoint URL." };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawEndpoint);
  } catch {
    return { ok: false, error: "Malformed push endpoint URL." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: "Push endpoints must strictly use HTTPS." };
  }
  const host = parsed.hostname.toLowerCase();
  const allowed = ALLOWED_PUSH_HOST_PATTERNS.some((p) => host === p || host.endsWith(`.${p}`));
  if (!allowed) {
    return { ok: false, error: `Unrecognized push service host '${host}'.` };
  }
  return { ok: true, url: parsed };
}

function sanitizePrefs(raw: unknown): PushPreferences {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    orders: src.orders !== false,
    payments: src.payments !== false,
    shipping: src.shipping !== false,
    delivery: src.delivery !== false,
    digital: src.digital !== false,
    subscriptions: src.subscriptions !== false,
    support: src.support !== false,
    security: src.security !== false,
  };
}

export function upsertUserPushSubscription(params: {
  userId: string;
  endpoint: unknown;
  keys?: { p256dh?: unknown; auth?: unknown };
  preferences?: unknown;
  userAgent?: string;
}): { ok: true; subscriptionId: string; enabled: boolean; preferences: PushPreferences; providerStatus: string } | { ok: false; statusCode: number; error: string } {
  if (!params.userId) return { ok: false, statusCode: 401, error: "Authentication required." };

  const ep = validatePushEndpoint(params.endpoint);
  if (!ep.ok) return { ok: false, statusCode: 400, error: ep.error };

  const p256dh = typeof params.keys?.p256dh === "string" ? params.keys.p256dh.trim() : "";
  const auth = typeof params.keys?.auth === "string" ? params.keys.auth.trim() : "";
  if (p256dh.length < 20 || auth.length < 8) {
    return { ok: false, statusCode: 400, error: "Valid Web Push encryption keys (p256dh and auth) are required." };
  }

  const endpointHash = crypto.createHash("sha256").update(ep.url.href).digest("hex");
  const now = new Date().toISOString();
  const prefs = sanitizePrefs(params.preferences);
  const existing = store.subscriptions.find((s) => s.endpointHash === endpointHash);

  if (existing && existing.userId !== params.userId) {
    // Reassign endpoint strictly after authentication so shared device logout/login cannot leak alerts
    existing.userId = params.userId;
  }

  if (existing) {
    existing.enabled = true;
    existing.preferences = prefs;
    existing.updatedAt = now;
    existing.endpointEncrypted = encryptEndpoint(ep.url.href);
    existing.keysPresent = { p256dh: true, auth: true };
    saveStore();
    return {
      ok: true,
      subscriptionId: existing.id,
      enabled: true,
      preferences: existing.preferences,
      providerStatus: getPushProviderStatus().providerStatus,
    };
  }

  const created: StoredSubscription = {
    id: `psub_${crypto.randomBytes(5).toString("hex")}`,
    userId: params.userId,
    endpointHash,
    endpointOrigin: ep.url.origin,
    endpointEncrypted: encryptEndpoint(ep.url.href),
    keysPresent: { p256dh: true, auth: true },
    enabled: true,
    preferences: prefs,
    userAgentSummary: String(params.userAgent || "Browser").slice(0, 80),
    createdAt: now,
    updatedAt: now,
  };
  store.subscriptions.push(created);
  saveStore();
  return {
    ok: true,
    subscriptionId: created.id,
    enabled: true,
    preferences: created.preferences,
    providerStatus: getPushProviderStatus().providerStatus,
  };
}

export function getUserPushSettings(userId: string) {
  const subs = store.subscriptions.filter((s) => s.userId === userId);
  const active = subs.filter((s) => s.enabled);
  const prefs = active[0]?.preferences || subs[0]?.preferences || DEFAULT_PUSH_PREFERENCES;
  return {
    enabled: active.length > 0,
    deviceCount: active.length,
    preferences: prefs,
    provider: getPushProviderStatus(),
  };
}

export function updateUserPushPreferences(params: {
  userId: string;
  enabled?: boolean;
  preferences?: Partial<PushPreferences>;
}) {
  const subs = store.subscriptions.filter((s) => s.userId === params.userId);
  const now = new Date().toISOString();
  for (const s of subs) {
    if (typeof params.enabled === "boolean") s.enabled = params.enabled;
    if (params.preferences) {
      s.preferences = sanitizePrefs({ ...s.preferences, ...params.preferences });
    }
    s.updatedAt = now;
  }
  saveStore();
  return getUserPushSettings(params.userId);
}

export function disableAllUserPushSubscriptions(userId: string) {
  const subs = store.subscriptions.filter((s) => s.userId === userId);
  const now = new Date().toISOString();
  let disabledCount = 0;
  for (const s of subs) {
    if (s.enabled) {
      s.enabled = false;
      s.updatedAt = now;
      disabledCount++;
    }
  }
  saveStore();
  return { ok: true, disabledCount };
}

export function queueUserPushEvent(params: {
  userId: string;
  category: PushEventCategory;
  title: string;
  url: string;
}) {
  const safeUrl = typeof params.url === "string" && params.url.startsWith("/") && !params.url.startsWith("//")
    ? params.url
    : "/";
  const subs = store.subscriptions.filter((s) => s.userId === params.userId && s.enabled);
  const wantsEvent = subs.some((s) => s.preferences[params.category]);

  const status = !wantsEvent
    ? "skipped_disabled_by_user"
    : "not_sent_provider_unconfigured";

  const entry = {
    id: `pevt_${crypto.randomBytes(4).toString("hex")}`,
    userId: params.userId,
    category: params.category,
    title: String(params.title).slice(0, 80),
    url: safeUrl,
    deliveryStatus: status as "not_sent_provider_unconfigured" | "skipped_disabled_by_user",
    createdAt: new Date().toISOString(),
  };
  store.queuedEvents.unshift(entry);
  store.queuedEvents = store.queuedEvents.slice(0, 100);
  saveStore();
  return entry;
}

export function getAdminPushOverview() {
  const activeSubs = store.subscriptions.filter((s) => s.enabled);
  const uniqueUsers = new Set(activeSubs.map((s) => s.userId));
  return {
    provider: getPushProviderStatus(),
    totalSubscriptions: store.subscriptions.length,
    activeSubscriptions: activeSubs.length,
    uniqueSubscribedUsers: uniqueUsers.size,
    recentEventsCount: store.queuedEvents.length,
    honestyNote: "No encrypted endpoints or encryption keys are exposed in this overview. Real Web Push delivery remains inactive until VAPID credentials and live delivery tests are completed.",
  };
}
