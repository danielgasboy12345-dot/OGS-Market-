import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cert, getApps, initializeApp, type App, type ServiceAccount } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";

const __filename =
  typeof import.meta !== "undefined" && import.meta.url
    ? fileURLToPath(import.meta.url)
    : path.resolve(process.cwd(), "server", "firebaseDurable.ts");
const __dirname = path.dirname(__filename);

interface FirebaseAppletConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
}

function loadAppletConfig(): FirebaseAppletConfig {
  const candidates = [
    path.resolve(__dirname, "..", "firebase-applet-config.json"),
    path.resolve(process.cwd(), "firebase-applet-config.json"),
  ];
  for (const cfgPath of candidates) {
    try {
      if (fs.existsSync(cfgPath)) {
        return JSON.parse(fs.readFileSync(cfgPath, "utf8")) as FirebaseAppletConfig;
      }
    } catch {
      // Ignore unreadable config candidate and try next path
    }
  }
  return {};
}

const appletConfig = loadAppletConfig();

export interface DurableBackendStatus {
  configured: boolean;
  initialized: boolean;
  status: "READY" | "BLOCKED";
  label: "Durable ledger: READY" | "Durable ledger: BLOCKED";
  projectId: string | null;
  databaseId: string;
  storageBucket: null;
  storageReady: false;
  secretEnvName: "FIREBASE_SERVICE_ACCOUNT_JSON";
  reason: string;
  lastReachabilityOk: boolean | null;
  lastReachabilityCheckedAt: string | null;
  lastReachabilityError: string | null;
}

interface ParsedServiceAccountResult {
  ok: boolean;
  account?: ServiceAccount & { project_id?: string; client_email?: string; private_key?: string };
  error?: string;
}

let cachedApp: App | null = null;
let cachedDb: Firestore | null = null;
let cachedProjectId: string | null = null;
let cachedDatabaseId: string = "(default)";
let cachedInitError: string | null = null;
let lastReachabilityOk: boolean | null = null;
let lastReachabilityCheckedAt: string | null = null;
let lastReachabilityError: string | null = null;
let durableWriteCooldownUntil = 0;
let initAttempted = false;

function isFirestoreUnavailableError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("cloud firestore api has not been used") ||
    lower.includes("service_disabled") ||
    lower.includes("firestore.googleapis.com") ||
    lower.includes("permission_denied") ||
    lower.includes("database (default) does not exist") ||
    lower.includes("not_found")
  );
}

function recordDurableFailure(message: string): void {
  if (!isFirestoreUnavailableError(message)) return;
  lastReachabilityOk = false;
  lastReachabilityCheckedAt = new Date().toISOString();
  lastReachabilityError = message;
  // Back off background snapshot writes for 60s so logs aren't flooded while API/DB is being enabled
  durableWriteCooldownUntil = Date.now() + 60_000;
}

/**
 * Safely parse FIREBASE_SERVICE_ACCOUNT_JSON without ever logging or returning secret contents.
 */
function normalizeEscapedNewlines(value: string): string {
  return value
    .replace(/\\\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
}

function parseServiceAccountFromEnv(): ParsedServiceAccountResult {
  let raw = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
  if (!raw || raw.startsWith("MY_")) {
    return {
      ok: false,
      error: "FIREBASE_SERVICE_ACCOUNT_JSON is not set in server environment variables.",
    };
  }
  // Strip accidental single or double wrapping quotes from env UI copy/paste
  if (
    (raw.startsWith("'") && raw.endsWith("'")) ||
    (raw.startsWith('"') && raw.endsWith('"'))
  ) {
    const unwrapped = raw.slice(1, -1).trim();
    if (unwrapped.startsWith("{") && unwrapped.endsWith("}")) {
      raw = unwrapped;
    } else if (raw.startsWith('"') && raw.endsWith('"')) {
      try {
        const once = JSON.parse(raw);
        if (typeof once === "string") raw = once.trim();
      } catch {
        // Fall through to standard JSON.parse error below
      }
    }
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const projectId = typeof parsed.project_id === "string" ? parsed.project_id.trim() : "";
    const clientEmail = typeof parsed.client_email === "string" ? parsed.client_email.trim() : "";
    const privateKeyRaw = typeof parsed.private_key === "string" ? parsed.private_key : "";
    const privateKey = normalizeEscapedNewlines(privateKeyRaw);
    const credType = typeof parsed.type === "string" ? parsed.type : "";

    if (credType && credType !== "service_account") {
      return { ok: false, error: 'FIREBASE_SERVICE_ACCOUNT_JSON must have "type": "service_account".' };
    }
    if (!projectId || !clientEmail || !privateKey.includes("PRIVATE KEY")) {
      return {
        ok: false,
        error: "FIREBASE_SERVICE_ACCOUNT_JSON is missing required fields (project_id, client_email, private_key).",
      };
    }

    return {
      ok: true,
      account: {
        projectId,
        clientEmail,
        privateKey,
        project_id: projectId,
        client_email: clientEmail,
        private_key: privateKey,
      },
    };
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : "unknown JSON syntax error";
    return {
      ok: false,
      error: `FIREBASE_SERVICE_ACCOUNT_JSON failed to parse as valid JSON (${reason}). Check for unescaped newlines or wrapping quotes.`,
    };
  }
}

export function getConfiguredServiceAccountProjectId(): string | null {
  const parsed = parseServiceAccountFromEnv();
  return parsed.ok && parsed.account?.project_id ? parsed.account.project_id : null;
}

export function getDurableInitError(): string | null {
  return cachedInitError;
}

let lastFailedInitAt = 0;
let lastFailedEnvHash = "";

export function getDurableFirebaseResources(): {
  app: App | null;
  db: Firestore | null;
  projectId: string | null;
  databaseId: string;
  ready: boolean;
  error: string | null;
} {
  if (cachedApp && cachedDb) {
    return {
      app: cachedApp,
      db: cachedDb,
      projectId: cachedProjectId,
      databaseId: cachedDatabaseId,
      ready: true,
      error: null,
    };
  }
  const now = Date.now();
  const currentEnvHash = crypto
    .createHash("sha256")
    .update((process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim())
    .digest("hex");
  // Avoid hammering logs on consecutive requests within 2s when env has NOT changed
  if (initAttempted && cachedInitError && currentEnvHash === lastFailedEnvHash && now - lastFailedInitAt < 2_000) {
    return {
      app: null,
      db: null,
      projectId: cachedProjectId || appletConfig.projectId || null,
      databaseId: cachedDatabaseId,
      ready: false,
      error: cachedInitError,
    };
  }
  initAttempted = true;

  const parsed = parseServiceAccountFromEnv();
  if (!parsed.ok || !parsed.account) {
    cachedInitError = parsed.error || "FIREBASE_SERVICE_ACCOUNT_JSON is not configured.";
    cachedDatabaseId = (process.env.FIRESTORE_DATABASE_ID || appletConfig.firestoreDatabaseId || "(default)").trim() || "(default)";
    lastFailedInitAt = now;
    lastFailedEnvHash = currentEnvHash;
    console.error(`[firebase-admin] ${cachedInitError}`);
    return {
      app: null,
      db: null,
      projectId: appletConfig.projectId || null,
      databaseId: cachedDatabaseId,
      ready: false,
      error: cachedInitError,
    };
  }

  try {
    const projectId = parsed.account.project_id || appletConfig.projectId || "";
    const envDbId = (process.env.FIRESTORE_DATABASE_ID || "").trim();
    const cfgDbId = (appletConfig.firestoreDatabaseId || "").trim();
    // If the service account targets a different project than the legacy applet config, default to "(default)" unless FIRESTORE_DATABASE_ID is explicitly set.
    const sameProject = !appletConfig.projectId || appletConfig.projectId === projectId;
    const databaseId = envDbId || (sameProject && cfgDbId ? cfgDbId : "(default)");

    const appName = "ogs-durable-admin";
    const existing = getApps().find((a) => a.name === appName);
    cachedApp =
      existing ||
      initializeApp(
        {
          credential: cert(parsed.account),
          projectId,
        },
        appName,
      );

    cachedDb =
      databaseId && databaseId !== "(default)"
        ? getFirestore(cachedApp, databaseId)
        : getFirestore(cachedApp);

    // Avoid throwing on undefined optional properties in nested records
    try {
      cachedDb.settings({ ignoreUndefinedProperties: true });
    } catch {
      // Settings already locked if hot-reused
    }

    cachedProjectId = projectId || null;
    cachedDatabaseId = databaseId || "(default)";
    cachedInitError = null;
    return {
      app: cachedApp,
      db: cachedDb,
      projectId: cachedProjectId,
      databaseId: cachedDatabaseId,
      ready: true,
      error: null,
    };
  } catch (err: unknown) {
    cachedInitError =
      err instanceof Error ? `Firebase Admin initialization failed: ${err.message}` : "Firebase Admin initialization failed.";
    console.error(`[firebase-admin] ${cachedInitError}`);
    return {
      app: null,
      db: null,
      projectId: appletConfig.projectId || null,
      databaseId: "(default)",
      ready: false,
      error: cachedInitError,
    };
  }
}

export function getDurableBackendStatus(): DurableBackendStatus {
  const res = getDurableFirebaseResources();
  const projectId = res.projectId || appletConfig.projectId || null;
  const databaseId = res.databaseId || "(default)";
  if (!res.ready || !res.db) {
    return {
      configured: false,
      initialized: false,
      status: "BLOCKED",
      label: "Durable ledger: BLOCKED",
      projectId,
      databaseId,
      storageBucket: null,
      storageReady: false,
      secretEnvName: "FIREBASE_SERVICE_ACCOUNT_JSON",
      reason: res.error || "FIREBASE_SERVICE_ACCOUNT_JSON is missing; live mode remains blocked.",
      lastReachabilityOk,
      lastReachabilityCheckedAt,
      lastReachabilityError,
    };
  }
  const reachableBlocked = lastReachabilityOk === false;
  return {
    configured: true,
    initialized: true,
    status: reachableBlocked ? "BLOCKED" : "READY",
    label: reachableBlocked ? "Durable ledger: BLOCKED" : "Durable ledger: READY",
    projectId,
    databaseId,
    storageBucket: null,
    storageReady: false,
    secretEnvName: "FIREBASE_SERVICE_ACCOUNT_JSON",
    reason: reachableBlocked
      ? `Firestore database unreachable (${lastReachabilityError || "connection failed"}). Live payments remain blocked.`
      : "Firebase Admin SDK initialized from FIREBASE_SERVICE_ACCOUNT_JSON (value hidden; Firebase Storage disabled).",
    lastReachabilityOk,
    lastReachabilityCheckedAt,
    lastReachabilityError,
  };
}

export function isDurableFirestoreReady(): boolean {
  return getDurableFirebaseResources().ready;
}

/**
 * Performs a real server-side connectivity check against Firestore.
 * Used to fail closed and refuse live payments if the database is unavailable or unreachable.
 */
export async function verifyDurableDatabaseAvailable(): Promise<{ ok: boolean; reason?: string }> {
  const res = getDurableFirebaseResources();
  const nowIso = new Date().toISOString();
  if (!res.ready || !res.db) {
    lastReachabilityOk = false;
    lastReachabilityCheckedAt = nowIso;
    lastReachabilityError = res.error || "FIREBASE_SERVICE_ACCOUNT_JSON is not configured.";
    return { ok: false, reason: lastReachabilityError };
  }
  try {
    await res.db.collection(SERVER_COLLECTIONS.stores).doc("_health_ping").get();
    lastReachabilityOk = true;
    lastReachabilityCheckedAt = nowIso;
    lastReachabilityError = null;
    durableWriteCooldownUntil = 0;
    return { ok: true };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Database unreachable.";
    lastReachabilityOk = false;
    lastReachabilityCheckedAt = nowIso;
    lastReachabilityError = msg;
    if (isFirestoreUnavailableError(msg)) {
      durableWriteCooldownUntil = Date.now() + 60_000;
    }
    return { ok: false, reason: `Firestore unreachable: ${msg}` };
  }
}

/**
 * Recursively strips `undefined` so Firestore writes store clean native maps/lists.
 */
export function sanitizeForFirestore<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  if (typeof value === "object" && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = sanitizeForFirestore(v);
      }
    }
    return out as T;
  }
  return value;
}

/**
 * Convert arbitrary strings into safe Firestore document IDs (max 128 chars, [a-zA-Z0-9_-]).
 */
export function toSafeFirestoreDocId(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, "_");
  if (cleaned.length >= 1 && cleaned.length <= 120) return cleaned;
  return `h_${crypto.createHash("sha256").update(raw).digest("hex").slice(0, 48)}`;
}

// --- Server-only Durable Collection Names (all blocked from browser clients in firestore.rules) ---
export const SERVER_COLLECTIONS = {
  stores: "serverStores",
  secrets: "serverSecrets",
  paymentTransactions: "serverPaymentTransactions",
  webhookEvents: "serverWebhookEvents",
  webhookLogs: "serverWebhookLogs",
  paymentDisputes: "serverPaymentDisputes",
  paymentAuditLogs: "serverPaymentAuditLogs",
  pricing: "serverPricing",
  digitalProducts: "serverDigitalProducts",
  digitalDeliveries: "serverDigitalDeliveries",
  digitalDownloadEvents: "serverDigitalDownloadEvents",
  subscriptionProducts: "serverSubscriptionProducts",
  subscriptionProductCosts: "subscriptionProductCosts",
  publicSubscriptionProducts: "subscriptionProducts",
  subscriptionSuppliers: "serverSubscriptionSuppliers",
  customerSubscriptions: "serverCustomerSubscriptions",
  orderIdempotency: "serverOrderIdempotency",
  supplierInventory: "serverSupplierInventory",
  digitalBlobs: "serverDigitalBlobs",
  digitalBlobChunks: "serverDigitalBlobChunks",
  reviewIdempotency: "serverReviewKeys",
  scheduledJobRuns: "serverScheduledJobRuns",
  jobQueue: "serverJobQueue",
  reviews: "reviews",
  refunds: "refunds",
  orders: "orders",
} as const;

// Debounced write queue to avoid hammering Firestore quota during rapid in-memory test bursts
const pendingStoreWrites = new Map<string, { timer: NodeJS.Timeout; data: unknown }>();
const durableHydrators: Array<() => Promise<void>> = [];

export function registerDurableHydrator(fn: () => Promise<void>) {
  durableHydrators.push(fn);
}

export async function hydrateAllDurableStores(): Promise<{ hydrated: number; skipped: boolean }> {
  if (!isDurableFirestoreReady()) {
    return { hydrated: 0, skipped: true };
  }
  let count = 0;
  for (const fn of durableHydrators) {
    try {
      await fn();
      count += 1;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "unknown error";
      console.error(`[durable-firestore] Hydrator failed: ${msg}`);
    }
  }
  return { hydrated: count, skipped: false };
}

/**
 * Explicit persistence strategy registry for `serverStores/*`.
 * - `merge_append_lists`: Transactional read-merge-write unioning array records by `id` (or value)
 *   so concurrent serverless instances never drop newly appended logs, tickets, or alerts.
 * - `optimistic_version`: Transactional optimistic-concurrency check rejecting stale overwrites
 *   when another serverless instance advanced the document version.
 */
export const STORE_PERSISTENCE_STRATEGIES: Record<
  string,
  { mode: "merge_append_lists" | "optimistic_version"; mergeArrayKeys?: string[] }
> = {
  payments_ledger: {
    mode: "merge_append_lists",
    mergeArrayKeys: ["transactions", "disputes", "processedEventKeys", "webhookLogs", "auditLogs"],
  },
  supplier_ledger: {
    mode: "merge_append_lists",
    mergeArrayKeys: ["fulfilmentOrders", "returnRequests", "notificationLogs", "failedJobs", "errorLogs", "syncLogs"],
  },
  digital_store: {
    mode: "merge_append_lists",
    mergeArrayKeys: ["deliveries", "downloadEvents", "auditLogs"],
  },
  subscriptions_store: {
    mode: "merge_append_lists",
    mergeArrayKeys: ["records", "processedWebhookKeys", "processedRenewalTxRefs", "notificationDedupeKeys", "webhookLogs", "auditLogs"],
  },
  customer_security: {
    mode: "merge_append_lists",
    mergeArrayKeys: ["sessions", "auditEvents", "recoveryRequests"],
  },
  email_logs: { mode: "merge_append_lists" },
  assistant_store: {
    mode: "merge_append_lists",
    mergeArrayKeys: ["conversations", "tickets", "notifications", "proposals"],
  },
  analytics_expenses: {
    mode: "merge_append_lists",
    mergeArrayKeys: ["expenses"],
  },
  marketing_store: {
    mode: "merge_append_lists",
    mergeArrayKeys: ["campaigns", "coupons", "abandonedCarts", "subscribers", "events"],
  },
  automation_store: {
    mode: "merge_append_lists",
    mergeArrayKeys: ["executions", "failureQueue", "approvals"],
  },
  fraud_risk_store: {
    mode: "merge_append_lists",
    mergeArrayKeys: ["alerts", "events", "reviews"],
  },
  governance_store: {
    mode: "merge_append_lists",
    mergeArrayKeys: ["auditLogs", "approvals", "incidents", "policies"],
  },
  command_centre_store: {
    mode: "merge_append_lists",
    mergeArrayKeys: ["alerts", "notes", "actions"],
  },
  support_crm_store: {
    mode: "merge_append_lists",
    mergeArrayKeys: ["tickets", "contacts", "messages", "events"],
  },
  push_notifications_store: {
    mode: "merge_append_lists",
    mergeArrayKeys: ["subscriptions", "deliveryLogs", "campaigns"],
  },
  pricing: { mode: "optimistic_version" },
  international_store: { mode: "optimistic_version" },
  product_intel_store: { mode: "optimistic_version" },
  experience_store: { mode: "optimistic_version" },
  beta_launch_store: { mode: "optimistic_version" },
  launch_readiness_store: { mode: "optimistic_version" },
  ship24_tracking_cache: { mode: "optimistic_version" },
};

const knownStoreVersions = new Map<string, number>();
const FIRESTORE_SAFE_SNAPSHOT_BYTES = 850_000;
let testStoreDbOverride: Firestore | null = null;

/**
 * Strictly for isolated local OCC/merge persistence tests. Refused in production/Vercel.
 */
export function setDurableStoreDbOverrideForTesting(db: Firestore | null): void {
  if (db !== null && (process.env.NODE_ENV === "production" || process.env.VERCEL)) {
    throw new Error("Test store database override is forbidden in production.");
  }
  testStoreDbOverride = db;
  if (db === null) {
    knownStoreVersions.clear();
  }
}

export function resetTrackedStoreVersionForTesting(storeKey: string, version: number): void {
  if (process.env.NODE_ENV === "production" || process.env.VERCEL) {
    throw new Error("Version override is forbidden in production.");
  }
  knownStoreVersions.set(storeKey, version);
}

function unionRecordsByKey(incoming: unknown[], remote: unknown[]): unknown[] {
  const seen = new Set<string>();
  const out: unknown[] = [];
  for (const list of [incoming, remote]) {
    for (const item of list) {
      let key: string;
      if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        const idVal = obj.id ?? obj.txRef ?? obj.orderRef ?? obj.deliveryId ?? obj.subscriptionId ?? obj.disputeId ?? obj.eventId;
        key = typeof idVal === "string" || typeof idVal === "number" ? `id:${String(idVal)}` : `j:${JSON.stringify(item)}`;
      } else {
        key = `p:${String(item)}`;
      }
      if (!seen.has(key)) {
        seen.add(key);
        out.push(item);
      }
    }
  }
  return out;
}

/**
 * Load a server-only store snapshot document from `serverStores/{storeKey}` and track its OCC version.
 */
export async function loadDurableStoreSnapshot<T>(storeKey: string): Promise<T | null> {
  const db = testStoreDbOverride || getDurableFirebaseResources().db;
  if (!db) return null;
  const docId = toSafeFirestoreDocId(storeKey);
  const snap = await db.collection(SERVER_COLLECTIONS.stores).doc(docId).get();
  if (!snap.exists) {
    knownStoreVersions.set(storeKey, 0);
    return null;
  }
  const data = snap.data() as { payload?: T; version?: number } | undefined;
  knownStoreVersions.set(storeKey, Number(data?.version || 0));
  return data?.payload ?? null;
}

/**
 * Persist a server-only store snapshot document to `serverStores/{storeKey}`.
 * On serverless (Vercel), writes immediately to avoid losing debounced writes when the instance freezes.
 * Otherwise debounces 250ms to conserve Firestore quota during bursty local edits.
 */
export function scheduleDurableStoreSave(storeKey: string, payload: unknown): void {
  if (!isDurableFirestoreReady()) return;
  if (process.env.VERCEL) {
    void persistDurableStoreSnapshotNow(storeKey, payload);
    return;
  }
  const existing = pendingStoreWrites.get(storeKey);
  if (existing) clearTimeout(existing.timer);
  const timer = setTimeout(() => {
    pendingStoreWrites.delete(storeKey);
    void persistDurableStoreSnapshotNow(storeKey, payload);
  }, 250);
  if (typeof timer.unref === "function") timer.unref();
  pendingStoreWrites.set(storeKey, { timer, data: payload });
}

export async function flushPendingDurableWrites(): Promise<void> {
  if (!isDurableFirestoreReady() || pendingStoreWrites.size === 0) return;
  const entries = Array.from(pendingStoreWrites.entries());
  pendingStoreWrites.clear();
  await Promise.allSettled(
    entries.map(([storeKey, entry]) => {
      clearTimeout(entry.timer);
      return persistDurableStoreSnapshotNow(storeKey, entry.data);
    }),
  );
}

export async function persistDurableStoreSnapshotNow(storeKey: string, payload: unknown): Promise<boolean> {
  const db = testStoreDbOverride || getDurableFirebaseResources().db;
  if (!db) return false;
  if (Date.now() < durableWriteCooldownUntil) return false;
  try {
    const cleanPayload = sanitizeForFirestore(payload);
    const estBytes = Buffer.byteLength(JSON.stringify(cleanPayload), "utf8");
    if (estBytes > FIRESTORE_SAFE_SNAPSHOT_BYTES) {
      console.error(
        `[durable-firestore] Store "${storeKey}" exceeds safe 850 KB snapshot ceiling (${estBytes} bytes). Split into per-record documents.`,
      );
      return false;
    }

    const docId = toSafeFirestoreDocId(storeKey);
    const ref = db.collection(SERVER_COLLECTIONS.stores).doc(docId);
    const strategy = STORE_PERSISTENCE_STRATEGIES[storeKey] || { mode: "optimistic_version" as const };
    const expectedVersion = knownStoreVersions.get(storeKey) ?? 0;

    const committed = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const existingData = (snap.data() as { payload?: unknown; version?: number } | undefined) || {};
      const remoteVersion = Number(existingData.version || 0);
      let finalPayload: unknown = cleanPayload;

      if (snap.exists && remoteVersion !== expectedVersion) {
        if (strategy.mode === "merge_append_lists") {
          if (Array.isArray(cleanPayload) && Array.isArray(existingData.payload)) {
            finalPayload = unionRecordsByKey(cleanPayload, existingData.payload).slice(0, 500);
          } else if (
            cleanPayload &&
            typeof cleanPayload === "object" &&
            !Array.isArray(cleanPayload) &&
            existingData.payload &&
            typeof existingData.payload === "object" &&
            !Array.isArray(existingData.payload)
          ) {
            const remoteObj = existingData.payload as Record<string, unknown>;
            const localObj = cleanPayload as Record<string, unknown>;
            const merged: Record<string, unknown> = { ...remoteObj, ...localObj };
            for (const key of strategy.mergeArrayKeys || []) {
              if (Array.isArray(localObj[key]) && Array.isArray(remoteObj[key])) {
                merged[key] = unionRecordsByKey(localObj[key] as unknown[], remoteObj[key] as unknown[]).slice(0, 1000);
              }
            }
            finalPayload = merged;
          }
        } else {
          // Optimistic-concurrency conflict: refuse stale overwrite and refresh tracked version
          knownStoreVersions.set(storeKey, remoteVersion);
          console.warn(
            `[durable-firestore] OCC conflict on "${storeKey}" (expected v${expectedVersion}, remote v${remoteVersion}); stale overwrite blocked.`,
          );
          return { ok: false as const, version: remoteVersion };
        }
      }

      const nextVersion = remoteVersion + 1;
      tx.set(ref, {
        storeKey,
        version: nextVersion,
        strategy: strategy.mode,
        payload: sanitizeForFirestore(finalPayload),
        updatedAt: new Date().toISOString(),
      });
      return { ok: true as const, version: nextVersion };
    });

    knownStoreVersions.set(storeKey, committed.version);
    return committed.ok;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "unknown error";
    recordDurableFailure(msg);
    console.error(`[durable-firestore] Failed to save store "${storeKey}": ${msg}`);
    return false;
  }
}

export interface EncryptedSecretEnvelope {
  v: 1;
  alg: "aes-256-gcm";
  ivHex: string;
  tagHex: string;
  ciphertextHex: string;
  updatedAt: string;
}

function getSecretEncryptionKeyCandidates(): Buffer[] {
  const keys: Buffer[] = [];
  const primary = (process.env.ADMIN_SECURITY_SECRET || "").trim();
  if (primary.length >= 16 && !primary.startsWith("MY_")) {
    keys.push(crypto.createHash("sha256").update(`ogs-server-secrets:${primary}`).digest());
  }
  const saJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
  if (saJson.length >= 32 && !saJson.startsWith("MY_")) {
    const derived = crypto.createHash("sha256").update(`ogs-server-secrets-sa:${saJson}`).digest();
    if (!keys.some((k) => k.equals(derived))) {
      keys.push(derived);
    }
  }
  return keys;
}

export function encryptServerSecretPayload(payload: unknown): EncryptedSecretEnvelope {
  const key = getSecretEncryptionKeyCandidates()[0];
  if (!key) {
    throw new Error(
      "Missing persistent server secret key (configure ADMIN_SECURITY_SECRET or FIREBASE_SERVICE_ACCOUNT_JSON).",
    );
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = JSON.stringify(payload);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    alg: "aes-256-gcm",
    ivHex: iv.toString("hex"),
    tagHex: tag.toString("hex"),
    ciphertextHex: ciphertext.toString("hex"),
    updatedAt: new Date().toISOString(),
  };
}

export function decryptServerSecretPayload<T>(envelope: EncryptedSecretEnvelope): T | null {
  const keys = getSecretEncryptionKeyCandidates();
  if (!keys.length) return null;
  for (const key of keys) {
    try {
      const iv = Buffer.from(envelope.ivHex, "hex");
      const tag = Buffer.from(envelope.tagHex, "hex");
      const ciphertext = Buffer.from(envelope.ciphertextHex, "hex");
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
      return JSON.parse(plaintext) as T;
    } catch {
      // Try next candidate key
    }
  }
  return null;
}

export async function saveEncryptedServerSecret(secretKey: string, payload: unknown): Promise<boolean> {
  const { db } = getDurableFirebaseResources();
  if (!db) return false;
  if (Date.now() < durableWriteCooldownUntil) return false;
  try {
    const docId = toSafeFirestoreDocId(secretKey);
    const envelope = encryptServerSecretPayload(payload);
    await db.collection(SERVER_COLLECTIONS.secrets).doc(docId).set(envelope);
    return true;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "unknown error";
    recordDurableFailure(msg);
    console.error(`[durable-firestore] Failed to save encrypted secret "${secretKey}": ${msg}`);
    return false;
  }
}

export async function loadEncryptedServerSecret<T>(secretKey: string): Promise<T | null> {
  const { db } = getDurableFirebaseResources();
  if (!db) return null;
  const docId = toSafeFirestoreDocId(secretKey);
  const snap = await db.collection(SERVER_COLLECTIONS.secrets).doc(docId).get();
  if (snap.exists) {
    const data = snap.data() as Partial<EncryptedSecretEnvelope> | undefined;
    if (
      data &&
      data.v === 1 &&
      data.alg === "aes-256-gcm" &&
      typeof data.ivHex === "string" &&
      typeof data.tagHex === "string" &&
      typeof data.ciphertextHex === "string"
    ) {
      const decrypted = decryptServerSecretPayload<T>(data as EncryptedSecretEnvelope);
      if (decrypted !== null) return decrypted;
      console.error(`[durable-firestore] Unable to decrypt serverSecrets/${docId} with current keys.`);
      return null;
    }
  }
  // Read-only legacy migration fallback from unencrypted serverStores/{secretKey}
  const legacy = await loadDurableStoreSnapshot<T>(secretKey);
  if (legacy !== null) {
    return legacy;
  }
  return null;
}

export async function setDurableDoc(
  collectionName: string,
  docId: string,
  data: Record<string, unknown>,
  merge = true,
): Promise<boolean> {
  const { db } = getDurableFirebaseResources();
  if (!db) return false;
  if (Date.now() < durableWriteCooldownUntil) return false;
  try {
    await db
      .collection(collectionName)
      .doc(toSafeFirestoreDocId(docId))
      .set(sanitizeForFirestore(data), { merge });
    return true;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "unknown error";
    recordDurableFailure(msg);
    console.error(`[durable-firestore] Failed writing ${collectionName}/${docId}: ${msg}`);
    return false;
  }
}

export async function getDurableCollectionDocs<T>(
  collectionName: string,
  maxDocs = 500,
): Promise<T[] | null> {
  const { db } = getDurableFirebaseResources();
  if (!db) return null;
  try {
    const snap = await db.collection(collectionName).limit(maxDocs).get();
    return snap.docs.map((d) => d.data() as T);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "unknown error";
    console.error(`[durable-firestore] Failed reading ${collectionName}: ${msg}`);
    return null;
  }
}

/**
 * Atomically claim a unique webhook event / transaction reference key in Firestore
 * using a transaction + create(). Returns true if newly claimed, false if duplicate.
 * Returns null if durable Firestore is not configured (caller falls back to local dedup).
 */
export async function claimDurableWebhookEventKey(params: {
  dedupeKey: string;
  providerId: string;
  txRef: string;
  eventId: string;
  eventType: string;
}): Promise<boolean | null> {
  const { db } = getDurableFirebaseResources();
  if (!db) return null;
  const docId = `ev_${crypto.createHash("sha256").update(params.dedupeKey).digest("hex").slice(0, 48)}`;
  const ref = db.collection(SERVER_COLLECTIONS.webhookEvents).doc(docId);

  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists) {
        return false;
      }
      tx.create(ref, {
        dedupeKey: params.dedupeKey.slice(0, 240),
        providerId: params.providerId.slice(0, 40),
        txRef: params.txRef.slice(0, 120),
        eventId: params.eventId.slice(0, 160),
        eventType: params.eventType.slice(0, 80),
        claimedAt: new Date().toISOString(),
      });
      return true;
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    // Treat ALREADY_EXISTS race condition as duplicate
    if (msg.toLowerCase().includes("already exists") || msg.toLowerCase().includes("already_exists")) {
      return false;
    }
    console.error(`[durable-firestore] Webhook dedup check error: ${msg}`);
    return null;
  }
}

// Firebase Storage is intentionally disabled (Spark plan). Paid digital product binaries
// remain behind the private server-mediated HMAC-signed download vault (/api/digital/download)
// and can be backed by a private S3-compatible bucket (e.g. Cloudflare R2) when needed.

/**
 * Write authoritative order payment, status, fulfilment, and amount fields via Admin SDK.
 * Customers cannot modify these fields from the browser client once hardened firestore.rules are deployed.
 */
export async function syncAuthoritativeOrderToFirestore(orderData: {
  orderRef: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  countryCode: string;
  gatewayCurrency: string;
  subtotalUsd: number;
  shippingUsd: number;
  discountUsd: number;
  taxUsd: number;
  totalUsd: number;
  status: string;
  paymentStatus: string;
  paymentProvider: string;
  transactionRef: string;
  displayCurrency: string;
  transactionCurrency: string;
  transactionAmount: number;
  settlementCurrency: string;
  fulfilmentState: string;
  trackingStage?: string;
  shippingAddressSummary: string;
  itemTitles: string[];
  divisions: string[];
  createdAt?: string;
}): Promise<boolean> {
  const { db } = getDurableFirebaseResources();
  if (!db) return false;
  try {
    const ref = db.collection(SERVER_COLLECTIONS.orders).doc(toSafeFirestoreDocId(orderData.orderRef));
    const snap = await ref.get();
    const now = new Date();
    const baseFields = sanitizeForFirestore({
      orderRef: orderData.orderRef,
      userId: orderData.userId,
      customerName: orderData.customerName.slice(0, 120),
      customerEmail: orderData.customerEmail.slice(0, 160),
      countryCode: orderData.countryCode,
      gatewayCurrency: orderData.gatewayCurrency,
      subtotalUsd: Number(orderData.subtotalUsd.toFixed(2)),
      shippingUsd: Number(orderData.shippingUsd.toFixed(2)),
      discountUsd: Number(orderData.discountUsd.toFixed(2)),
      taxUsd: Number(orderData.taxUsd.toFixed(2)),
      totalUsd: Number(orderData.totalUsd.toFixed(2)),
      status: orderData.status,
      paymentStatus: orderData.paymentStatus,
      paymentProvider: orderData.paymentProvider,
      transactionRef: orderData.transactionRef.slice(0, 80),
      displayCurrency: orderData.displayCurrency,
      transactionCurrency: orderData.transactionCurrency,
      transactionAmount: Number(orderData.transactionAmount),
      settlementCurrency: orderData.settlementCurrency,
      fulfilmentState: orderData.fulfilmentState,
      ...(orderData.trackingStage ? { trackingStage: orderData.trackingStage } : {}),
      shippingAddressSummary: orderData.shippingAddressSummary.slice(0, 280),
      itemTitles: orderData.itemTitles.slice(0, 25),
      divisions: orderData.divisions.slice(0, 10),
      updatedAt: now,
    });
    if (!snap.exists) {
      await ref.set({ ...baseFields, createdAt: now });
    } else {
      await ref.set(baseFields, { merge: true });
    }
    return true;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "unknown error";
    console.error(`[durable-firestore] Authoritative order sync failed for ${orderData.orderRef}: ${msg}`);
    return false;
  }
}

/**
 * Customer-initiated cancellation request recorded strictly via server Admin SDK.
 * Does NOT alter paymentStatus, amounts, or fulfilmentState — flags order for admin review.
 */
export async function recordOrderCancellationRequest(params: {
  orderRef: string;
  userId: string;
  reason: string;
}): Promise<{ ok: boolean; statusCode: number; error?: string; durableSynced: boolean }> {
  const { db } = getDurableFirebaseResources();
  const cleanReason = params.reason.trim().slice(0, 300) || "Customer requested cancellation";
  if (!db) {
    return { ok: true, statusCode: 200, durableSynced: false };
  }
  try {
    const ref = db.collection(SERVER_COLLECTIONS.orders).doc(toSafeFirestoreDocId(params.orderRef));
    const snap = await ref.get();
    if (!snap.exists) {
      return { ok: false, statusCode: 404, error: "Order not found.", durableSynced: true };
    }
    const existing = snap.data() as { userId?: string; status?: string };
    if (existing.userId !== params.userId) {
      return { ok: false, statusCode: 403, error: "Not authorized to request cancellation for this order.", durableSynced: true };
    }
    if (!["pending_payment", "confirmed"].includes(String(existing.status || ""))) {
      return {
        ok: false,
        statusCode: 409,
        error: `Cancellation cannot be requested while order status is '${existing.status}'.`,
        durableSynced: true,
      };
    }
    await ref.update({
      cancellationRequested: true,
      cancellationReason: cleanReason,
      updatedAt: new Date(),
    });
    return { ok: true, statusCode: 200, durableSynced: true };
  } catch (err: unknown) {
    return {
      ok: false,
      statusCode: 500,
      error: err instanceof Error ? err.message : "Failed recording cancellation request.",
      durableSynced: true,
    };
  }
}
