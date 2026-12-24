import crypto from "node:crypto";
import type { Request, Response } from "express";
import type { DecodedIdToken } from "firebase-admin/auth";
import type { Firestore, Transaction } from "firebase-admin/firestore";
import { getDurableFirebaseResources, SERVER_COLLECTIONS } from "./firebaseDurable.ts";
import { addOrSyncAdminNotification } from "./assistant.ts";

// ============================================================================
// CONFIGURATION & ERRORS (NO /tmp FALLBACK, NO EPHEMERAL PIN PEPPER)
// ============================================================================

export const ADMIN_SESSION_COOKIE = "ogs_admin_sid";
export const ADMIN_DEVICE_COOKIE = "ogs_admin_device";
export const ADMIN_CSRF_HEADER = "x-ogs-csrf";

const ADMIN_SECURITY_DOC_ID = "admin_security";
const SUBCOL_SESSIONS = "sessions";
const SUBCOL_TRUSTED_DEVICES = "trustedDevices";
const SUBCOL_AUDIT_EVENTS = "auditEvents";
const SUBCOL_PASSKEY_CHALLENGES = "passkeyChallenges";
const SUBCOL_RATE_LIMITS = "rateLimits";

const SESSION_IDLE_MS = 2 * 60 * 60 * 1000; // 2 hours sliding idle timeout
const SESSION_MAX_MS = 12 * 60 * 60 * 1000; // 12 hours absolute lifetime
const SESSION_TOUCH_THROTTLE_MS = 5 * 60 * 1000; // Throttle lastSeenAt writes to every 5 min
const TRUSTED_DEVICE_MAX_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const TRUSTED_DEVICE_TOUCH_THROTTLE_MS = 15 * 60 * 1000; // Throttle lastUsedAt writes to every 15 min
const STEP_UP_WINDOW_MS = 10 * 60 * 1000; // 10 minutes for high-risk actions
const FRESH_GOOGLE_AUTH_WINDOW_SEC = 10 * 60; // 10 minutes fresh Google auth window for step-up reauthentication
const CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes for legacy WebAuthn challenges

const WEAK_PINS = new Set([
  "0000", "1111", "2222", "3333", "4444", "5555", "6666", "7777", "8888", "9999",
  "1234", "4321", "0123", "3210", "2580", "0852", "1212", "1122", "1004", "2000",
]);

export class AdminStorageUnavailableError extends Error {
  readonly statusCode = 503;
  readonly code = "ADMIN_STORAGE_UNAVAILABLE";
  constructor(message: string) {
    super(message);
    this.name = "AdminStorageUnavailableError";
  }
}

export class AdminPinPepperMismatchError extends Error {
  readonly statusCode = 500;
  readonly code = "PIN_PEPPER_MISMATCH";
  constructor(message: string) {
    super(message);
    this.name = "AdminPinPepperMismatchError";
  }
}

export function isAdminStorageError(err: unknown): err is AdminStorageUnavailableError {
  return (
    err instanceof AdminStorageUnavailableError ||
    (typeof err === "object" &&
      err !== null &&
      "code" in err &&
      (err as { code?: unknown }).code === "ADMIN_STORAGE_UNAVAILABLE")
  );
}

interface PepperCandidate {
  secret: string;
  tag: string;
  source: "env_admin_pin_pepper" | "service_account_fallback";
}

function computePepperTag(secret: string): string {
  return crypto.createHash("sha256").update(secret).digest("hex").slice(0, 10);
}

function getPepperCandidates(): PepperCandidate[] {
  const candidates: PepperCandidate[] = [];
  const configured = (process.env.ADMIN_PIN_PEPPER || "").trim();
  if (configured.length >= 16 && !configured.startsWith("MY_")) {
    candidates.push({
      secret: configured,
      tag: computePepperTag(configured),
      source: "env_admin_pin_pepper",
    });
  }
  const serverSecret = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
  if (serverSecret.length >= 32 && !serverSecret.startsWith("MY_")) {
    const derived = crypto.createHash("sha256").update(`ogs-pin-pepper:${serverSecret}`).digest("hex");
    const derivedTag = computePepperTag(derived);
    if (!candidates.some((c) => c.tag === derivedTag)) {
      candidates.push({
        secret: derived,
        tag: derivedTag,
        source: "service_account_fallback",
      });
    }
  }
  return candidates;
}

/**
 * Resolve the primary server-side PIN pepper strictly from persistent environment configuration.
 * Preserves compatibility with existing verifiers derived from FIREBASE_SERVICE_ACCOUNT_JSON
 * when ADMIN_PIN_PEPPER is not set, and FAILS CLOSED when neither is configured.
 * Never falls back to random ephemeral per-boot bytes for PIN or TOTP security.
 */
function requirePinPepper(): string {
  const primary = getPepperCandidates()[0];
  if (primary) return primary.secret;
  throw new AdminStorageUnavailableError(
    "Persistent server-side PIN secret is missing (configure ADMIN_PIN_PEPPER or valid FIREBASE_SERVICE_ACCOUNT_JSON). Failing closed without resetting credentials.",
  );
}

function getEncryptionKeyCandidates(): Buffer[] {
  const keys: Buffer[] = [];
  const configured = (process.env.ADMIN_SECURITY_SECRET || process.env.ADMIN_PIN_PEPPER || "").trim();
  if (configured.length >= 16 && !configured.startsWith("MY_")) {
    keys.push(crypto.createHash("sha256").update(`ogs-enc:${configured}`).digest());
  }
  const serverSecret = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
  if (serverSecret.length >= 32 && !serverSecret.startsWith("MY_")) {
    const saKey = crypto.createHash("sha256").update(`ogs-enc-sa:${serverSecret}`).digest();
    if (!keys.some((k) => k.equals(saKey))) {
      keys.push(saKey);
    }
  }
  return keys;
}

function requireEncryptionKey(): Buffer {
  const primary = getEncryptionKeyCandidates()[0];
  if (primary) return primary;
  throw new AdminStorageUnavailableError(
    "Persistent server-side encryption secret is missing (configure ADMIN_SECURITY_SECRET or ADMIN_PIN_PEPPER).",
  );
}

// ============================================================================
// DATA STRUCTURES
// ============================================================================

export interface ScryptVerifier {
  saltHex: string;
  hashHex: string;
  pepperTag: string;
  createdAt: string;
}

export interface EncryptedSecret {
  ivHex: string;
  authTagHex: string;
  ciphertextHex: string;
}

export interface AdminPasskeyRecord {
  id: string; // base64url credential ID
  label: string;
  publicKeyPem: string;
  algorithm: "ES256" | "RS256";
  signCount: number;
  transports?: string[];
  createdAt: string;
  lastUsedAt?: string;
}

export interface AdminTrustedDeviceRecord {
  id: string;
  tokenHash: string;
  uid?: string;
  email?: string;
  label: string;
  userAgentSummary: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  revoked: boolean;
  revokedAt?: string;
}

export interface AdminSessionRecord {
  id: string;
  tokenHash: string;
  csrfToken: string;
  uid: string;
  email: string;
  authMethod:
    | "google_only"
    | "google_pin"
    | "google_pin_totp"
    | "google_pin_passkey"
    | "google_pin_recovery"
    | "google_pin_trusted_device";
  deviceId?: string;
  userAgentSummary: string;
  ipMasked: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  absoluteExpiresAt: string;
  lastStepUpAt?: string;
  mfaVerifiedAt?: string;
  revoked: boolean;
  revokedAt?: string;
  revokedReason?: string;
}

export interface AdminSecurityAuditEvent {
  id: string;
  timestamp: string;
  eventType:
    | "google_identity_denied"
    | "pin_created"
    | "pin_verified"
    | "pin_failed"
    | "pin_locked_out"
    | "pin_pepper_mismatch"
    | "pin_reset"
    | "totp_enrolled"
    | "totp_verified"
    | "totp_failed"
    | "totp_disabled"
    | "recovery_code_used"
    | "passkey_registered"
    | "passkey_verified"
    | "passkey_failed"
    | "passkey_removed"
    | "step_up_verified"
    | "step_up_failed"
    | "device_trusted"
    | "device_revoked"
    | "session_created"
    | "session_revoked"
    | "logout_all_devices"
    | "csrf_blocked"
    | "bi_pii_viewed"
    | "bi_expense_recorded"
    | "bi_expense_deleted"
    | "bi_report_exported"
    | "marketing_campaign_updated"
    | "marketing_promo_updated"
    | "marketing_email_dispatched"
    | "marketing_social_updated"
    | "marketing_referral_reviewed"
    | "automation_workflow_executed"
    | "automation_workflow_configured"
    | "automation_retry_triggered"
    | "automation_approval_decided"
    | "international_market_updated"
    | "international_tax_updated"
    | "international_fx_refreshed"
    | "international_product_rule_updated"
    | "international_shipping_zone_updated"
    | "governance_brand_updated"
    | "governance_policy_updated"
    | "governance_compliance_updated"
    | "governance_privacy_resolved"
    | "governance_document_updated"
    | "governance_audit_verified"
    | "fraud_case_opened"
    | "fraud_case_updated"
    | "fraud_risk_assessed"
    | "fraud_appeal_resolved"
    | "owner_approval_created"
    | "owner_approval_decided"
    | "emergency_control_updated"
    | "launch_control_updated"
    | "beta_config_updated"
    | "beta_member_decided"
    | "beta_feedback_updated"
    | "beta_incident_updated"
    | "owner_widget_layout_updated"
    | "owner_ai_queried"
    | "owner_report_exported"
    | "support_kb_updated"
    | "support_reply_sent"
    | "support_channel_webhook"
    | "support_csat_recorded"
    | "support_thread_updated"
    | "support_injection_flagged"
    | "product_intel_created"
    | "product_intel_updated"
    | "product_intel_archived"
    | "product_intel_imported"
    | "product_intel_approved"
    | "product_intel_pricing_updated"
    | "product_intel_ai_generated"
    | "product_intel_category_approved"
    | "product_intel_media_updated"
    | "push_subscription_updated"
    | "refund_requested"
    | "refund_status_transition";
  severity: "info" | "warning" | "high" | "critical";
  actorEmail: string;
  ipMasked: string;
  detail: string;
}

export interface StoredPinRateState {
  failedAttempts: number;
  lastFailedAt?: string;
  lockedUntil?: string;
  nextAllowedAt?: string;
}

export interface PersistedAdminSecurityCore {
  version: 1;
  ownerUid?: string;
  ownerEmail?: string;
  pinVerifier?: ScryptVerifier;
  pinRate: StoredPinRateState;
  pinRatesByUid?: Record<string, StoredPinRateState>;
  totpPending?: EncryptedSecret;
  totpEnabled: boolean;
  totpSecret?: EncryptedSecret;
  totpLastUsedStep?: number;
  recoveryCodeHashes: ScryptVerifier[];
  passkeys: AdminPasskeyRecord[];
  // Legacy compatibility arrays preserved on read so existing deployments never lose records
  trustedDevices?: AdminTrustedDeviceRecord[];
  sessions?: AdminSessionRecord[];
  auditEvents?: AdminSecurityAuditEvent[];
}

interface StoredPasskeyChallenge {
  id: string;
  uid: string;
  purpose: "register" | "auth" | "step_up";
  challenge: string;
  rpId: string;
  origin: string;
  expiresAt: number;
}

interface StoredRateBucket {
  count: number;
  resetAt: number;
}

function defaultCoreDoc(): PersistedAdminSecurityCore {
  return {
    version: 1,
    pinRate: { failedAttempts: 0 },
    pinRatesByUid: {},
    totpEnabled: false,
    recoveryCodeHashes: [],
    passkeys: [],
  };
}

function normalizeCoreDoc(raw: unknown): PersistedAdminSecurityCore {
  const base = defaultCoreDoc();
  if (!raw || typeof raw !== "object") return base;
  const parsed = raw as Partial<PersistedAdminSecurityCore>;
  return {
    ...base,
    ...parsed,
    version: 1,
    pinRate:
      parsed.pinRate && typeof parsed.pinRate === "object"
        ? {
            failedAttempts: Number(parsed.pinRate.failedAttempts || 0),
            ...(parsed.pinRate.lastFailedAt ? { lastFailedAt: String(parsed.pinRate.lastFailedAt) } : {}),
            ...(parsed.pinRate.lockedUntil ? { lockedUntil: String(parsed.pinRate.lockedUntil) } : {}),
            ...(parsed.pinRate.nextAllowedAt ? { nextAllowedAt: String(parsed.pinRate.nextAllowedAt) } : {}),
          }
        : { failedAttempts: 0 },
    pinRatesByUid:
      parsed.pinRatesByUid && typeof parsed.pinRatesByUid === "object" ? { ...parsed.pinRatesByUid } : {},
    totpEnabled: Boolean(parsed.totpEnabled),
    recoveryCodeHashes: Array.isArray(parsed.recoveryCodeHashes) ? [...parsed.recoveryCodeHashes] : [],
    passkeys: Array.isArray(parsed.passkeys) ? [...parsed.passkeys] : [],
    ...(Array.isArray(parsed.trustedDevices) ? { trustedDevices: [...parsed.trustedDevices] } : {}),
    ...(Array.isArray(parsed.sessions) ? { sessions: [...parsed.sessions] } : {}),
    ...(Array.isArray(parsed.auditEvents) ? { auditEvents: [...parsed.auditEvents] } : {}),
  };
}

function stripUndefinedDeep<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((v) => stripUndefinedDeep(v)) as unknown as T;
  if (typeof value === "object" && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = stripUndefinedDeep(v);
    }
    return out as T;
  }
  return value;
}

// ============================================================================
// AUTHORITATIVE FIRESTORE STORAGE ADAPTER (NO IN-MEMORY OR /tmp FALLBACK)
// ============================================================================

export interface AdminSecurityStorageAdapter {
  getCore(): Promise<PersistedAdminSecurityCore>;
  runCoreTransaction<T>(
    mutator: (
      current: PersistedAdminSecurityCore,
    ) => Promise<{ next?: PersistedAdminSecurityCore; result: T }> | { next?: PersistedAdminSecurityCore; result: T },
  ): Promise<T>;

  getSession(tokenHash: string): Promise<AdminSessionRecord | null>;
  saveSession(session: AdminSessionRecord): Promise<void>;
  listSessions(): Promise<AdminSessionRecord[]>;
  revokeSessionByTokenHash(tokenHash: string, reason: string, revokedAt: string): Promise<AdminSessionRecord | null>;
  revokeSessionsByDeviceId(deviceId: string, reason: string, revokedAt: string): Promise<number>;
  revokeAllSessions(reason: string, revokedAt: string): Promise<number>;

  getTrustedDeviceByTokenHash(tokenHash: string): Promise<AdminTrustedDeviceRecord | null>;
  getTrustedDeviceById(deviceId: string): Promise<AdminTrustedDeviceRecord | null>;
  saveTrustedDevice(device: AdminTrustedDeviceRecord): Promise<void>;
  listTrustedDevices(): Promise<AdminTrustedDeviceRecord[]>;
  revokeAllTrustedDevices(revokedAt: string): Promise<number>;

  appendAuditEvent(event: AdminSecurityAuditEvent): Promise<void>;
  listAuditEvents(limit: number): Promise<AdminSecurityAuditEvent[]>;

  savePasskeyChallenge(challenge: StoredPasskeyChallenge): Promise<void>;
  consumePasskeyChallenge(
    challengeId: string,
    uid: string,
    purpose: StoredPasskeyChallenge["purpose"],
  ): Promise<StoredPasskeyChallenge | null>;

  checkAndIncrementRateLimit(bucketHash: string, maxRequests: number, windowMs: number): Promise<{
    allowed: boolean;
    retryAfterSeconds: number;
  }>;
}

function getRequiredFirestore(): Firestore {
  const res = getDurableFirebaseResources();
  if (!res.ready || !res.db) {
    throw new AdminStorageUnavailableError(
      res.error ||
        "Firestore Admin SDK is unavailable (check FIREBASE_SERVICE_ACCOUNT_JSON). Super Admin authentication fails closed.",
    );
  }
  return res.db;
}

function wrapFirestoreError(err: unknown, context: string): never {
  if (err instanceof AdminStorageUnavailableError || err instanceof AdminPinPepperMismatchError) {
    throw err;
  }
  const msg = err instanceof Error ? err.message : "unknown Firestore error";
  console.error(`[admin-security] Firestore ${context} failed: ${msg}`);
  throw new AdminStorageUnavailableError(
    `Administrator security storage unavailable during ${context}. Please verify Firestore connectivity and permissions.`,
  );
}

function createFirestoreAdminSecurityAdapter(): AdminSecurityStorageAdapter {
  const coreRef = (db: Firestore) => db.collection(SERVER_COLLECTIONS.stores).doc(ADMIN_SECURITY_DOC_ID);
  const sessionsCol = (db: Firestore) => coreRef(db).collection(SUBCOL_SESSIONS);
  const devicesCol = (db: Firestore) => coreRef(db).collection(SUBCOL_TRUSTED_DEVICES);
  const auditCol = (db: Firestore) => coreRef(db).collection(SUBCOL_AUDIT_EVENTS);
  const challengesCol = (db: Firestore) => coreRef(db).collection(SUBCOL_PASSKEY_CHALLENGES);
  const rateLimitsCol = (db: Firestore) => coreRef(db).collection(SUBCOL_RATE_LIMITS);

  const readCorePayload = (data: Record<string, unknown> | undefined): PersistedAdminSecurityCore => {
    if (!data || typeof data !== "object") {
      throw new AdminStorageUnavailableError(
        "Existing administrator security document could not be safely parsed. Refusing to treat it as unregistered or overwrite it.",
      );
    }
    // Existing schema wraps the store in { storeKey, payload, updatedAt }
    let rawPayload: unknown = data.payload !== undefined ? data.payload : data;
    if (typeof rawPayload === "string") {
      try {
        rawPayload = JSON.parse(rawPayload);
      } catch {
        throw new AdminStorageUnavailableError(
          "Existing administrator security payload is unreadable JSON. Refusing to reset or overwrite stored credentials.",
        );
      }
    }
    if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
      throw new AdminStorageUnavailableError(
        "Existing administrator security document has an invalid format. Refusing to treat it as unregistered or overwrite it.",
      );
    }
    return normalizeCoreDoc(rawPayload);
  };

  return {
    async getCore() {
      try {
        const db = getRequiredFirestore();
        const snap = await coreRef(db).get();
        if (!snap.exists) return defaultCoreDoc();
        return readCorePayload(snap.data() as Record<string, unknown> | undefined);
      } catch (err) {
        return wrapFirestoreError(err, "read");
      }
    },

    async runCoreTransaction<T>(
      mutator: (
        current: PersistedAdminSecurityCore,
      ) => Promise<{ next?: PersistedAdminSecurityCore; result: T }> | { next?: PersistedAdminSecurityCore; result: T },
    ): Promise<T> {
      try {
        const db = getRequiredFirestore();
        const ref = coreRef(db);
        return await db.runTransaction(async (tx: Transaction) => {
          const snap = await tx.get(ref);
          const current = snap.exists
            ? readCorePayload(snap.data() as Record<string, unknown> | undefined)
            : defaultCoreDoc();
          const outcome = await mutator(current);
          if (outcome.next) {
            tx.set(ref, {
              storeKey: ADMIN_SECURITY_DOC_ID,
              payload: stripUndefinedDeep(outcome.next),
              updatedAt: new Date().toISOString(),
            });
          }
          return outcome.result;
        });
      } catch (err) {
        return wrapFirestoreError(err, "transaction");
      }
    },

    async getSession(tokenHash) {
      try {
        const db = getRequiredFirestore();
        const snap = await sessionsCol(db).doc(tokenHash).get();
        if (snap.exists) {
          return snap.data() as AdminSessionRecord;
        }
        // Backward compatibility: check legacy array inside core doc
        const coreSnap = await coreRef(db).get();
        if (!coreSnap.exists) return null;
        const core = readCorePayload(coreSnap.data() as Record<string, unknown> | undefined);
        return core.sessions?.find((s) => s.tokenHash === tokenHash) || null;
      } catch (err) {
        return wrapFirestoreError(err, "session read");
      }
    },

    async saveSession(session) {
      try {
        const db = getRequiredFirestore();
        await sessionsCol(db).doc(session.tokenHash).set(stripUndefinedDeep(session));
      } catch (err) {
        wrapFirestoreError(err, "session save");
      }
    },

    async listSessions() {
      try {
        const db = getRequiredFirestore();
        const [subSnap, coreSnap] = await Promise.all([
          sessionsCol(db).limit(200).get(),
          coreRef(db).get(),
        ]);
        const byHash = new Map<string, AdminSessionRecord>();
        if (coreSnap.exists) {
          const core = readCorePayload(coreSnap.data() as Record<string, unknown> | undefined);
          for (const s of core.sessions || []) {
            if (s?.tokenHash) byHash.set(s.tokenHash, s);
          }
        }
        for (const doc of subSnap.docs) {
          const s = doc.data() as AdminSessionRecord;
          if (s?.tokenHash) byHash.set(s.tokenHash, s);
        }
        return Array.from(byHash.values()).sort(
          (a, b) => Date.parse(b.createdAt || "") - Date.parse(a.createdAt || ""),
        );
      } catch (err) {
        return wrapFirestoreError(err, "session list");
      }
    },

    async revokeSessionByTokenHash(tokenHash, reason, revokedAt) {
      try {
        const db = getRequiredFirestore();
        const sRef = sessionsCol(db).doc(tokenHash);
        const sSnap = await sRef.get();
        if (sSnap.exists) {
          const session = sSnap.data() as AdminSessionRecord;
          if (!session.revoked) {
            const updated: AdminSessionRecord = { ...session, revoked: true, revokedAt, revokedReason: reason };
            await sRef.set(stripUndefinedDeep(updated));
            return updated;
          }
          return null;
        }
        // Check legacy array in core doc
        return await this.runCoreTransaction((current) => {
          const list = current.sessions ? [...current.sessions] : [];
          const idx = list.findIndex((s) => s.tokenHash === tokenHash && !s.revoked);
          if (idx < 0) return { result: null };
          const updated: AdminSessionRecord = { ...list[idx], revoked: true, revokedAt, revokedReason: reason };
          list[idx] = updated;
          return { next: { ...current, sessions: list }, result: updated };
        });
      } catch (err) {
        return wrapFirestoreError(err, "session revoke");
      }
    },

    async revokeSessionsByDeviceId(deviceId, reason, revokedAt) {
      try {
        const db = getRequiredFirestore();
        let count = 0;
        const subSnap = await sessionsCol(db).where("deviceId", "==", deviceId).get();
        const batch = db.batch();
        for (const doc of subSnap.docs) {
          const s = doc.data() as AdminSessionRecord;
          if (!s.revoked) {
            batch.set(doc.ref, stripUndefinedDeep({ ...s, revoked: true, revokedAt, revokedReason: reason }));
            count += 1;
          }
        }
        if (count > 0) await batch.commit();

        const legacyRevoked = await this.runCoreTransaction((current) => {
          if (!Array.isArray(current.sessions) || current.sessions.length === 0) return { result: 0 };
          let lc = 0;
          const nextSessions = current.sessions.map((s) => {
            if (s.deviceId === deviceId && !s.revoked) {
              lc += 1;
              return { ...s, revoked: true, revokedAt, revokedReason: reason };
            }
            return s;
          });
          return lc > 0 ? { next: { ...current, sessions: nextSessions }, result: lc } : { result: 0 };
        });
        return count + legacyRevoked;
      } catch (err) {
        return wrapFirestoreError(err, "device session revoke");
      }
    },

    async revokeAllSessions(reason, revokedAt) {
      try {
        const db = getRequiredFirestore();
        let count = 0;
        const subSnap = await sessionsCol(db).where("revoked", "==", false).limit(400).get();
        const batch = db.batch();
        for (const doc of subSnap.docs) {
          const s = doc.data() as AdminSessionRecord;
          batch.set(doc.ref, stripUndefinedDeep({ ...s, revoked: true, revokedAt, revokedReason: reason }));
          count += 1;
        }
        if (count > 0) await batch.commit();

        const legacyRevoked = await this.runCoreTransaction((current) => {
          if (!Array.isArray(current.sessions) || current.sessions.length === 0) return { result: 0 };
          let lc = 0;
          const nextSessions = current.sessions.map((s) => {
            if (!s.revoked) {
              lc += 1;
              return { ...s, revoked: true, revokedAt, revokedReason: reason };
            }
            return s;
          });
          return lc > 0 ? { next: { ...current, sessions: nextSessions }, result: lc } : { result: 0 };
        });
        return count + legacyRevoked;
      } catch (err) {
        return wrapFirestoreError(err, "revoke all sessions");
      }
    },

    async getTrustedDeviceByTokenHash(tokenHash) {
      try {
        const db = getRequiredFirestore();
        const snap = await devicesCol(db).doc(tokenHash).get();
        if (snap.exists) {
          return snap.data() as AdminTrustedDeviceRecord;
        }
        const coreSnap = await coreRef(db).get();
        if (!coreSnap.exists) return null;
        const core = readCorePayload(coreSnap.data() as Record<string, unknown> | undefined);
        return core.trustedDevices?.find((d) => d.tokenHash === tokenHash) || null;
      } catch (err) {
        return wrapFirestoreError(err, "trusted device read");
      }
    },

    async getTrustedDeviceById(deviceId) {
      try {
        const db = getRequiredFirestore();
        const qSnap = await devicesCol(db).where("id", "==", deviceId).limit(1).get();
        if (!qSnap.empty) {
          return qSnap.docs[0].data() as AdminTrustedDeviceRecord;
        }
        const coreSnap = await coreRef(db).get();
        if (!coreSnap.exists) return null;
        const core = readCorePayload(coreSnap.data() as Record<string, unknown> | undefined);
        return core.trustedDevices?.find((d) => d.id === deviceId) || null;
      } catch (err) {
        return wrapFirestoreError(err, "trusted device lookup");
      }
    },

    async saveTrustedDevice(device) {
      try {
        const db = getRequiredFirestore();
        await devicesCol(db).doc(device.tokenHash).set(stripUndefinedDeep(device));
      } catch (err) {
        wrapFirestoreError(err, "trusted device save");
      }
    },

    async listTrustedDevices() {
      try {
        const db = getRequiredFirestore();
        const [subSnap, coreSnap] = await Promise.all([
          devicesCol(db).limit(200).get(),
          coreRef(db).get(),
        ]);
        const byHash = new Map<string, AdminTrustedDeviceRecord>();
        if (coreSnap.exists) {
          const core = readCorePayload(coreSnap.data() as Record<string, unknown> | undefined);
          for (const d of core.trustedDevices || []) {
            if (d?.tokenHash) byHash.set(d.tokenHash, d);
          }
        }
        for (const doc of subSnap.docs) {
          const d = doc.data() as AdminTrustedDeviceRecord;
          if (d?.tokenHash) byHash.set(d.tokenHash, d);
        }
        return Array.from(byHash.values()).sort(
          (a, b) => Date.parse(b.createdAt || "") - Date.parse(a.createdAt || ""),
        );
      } catch (err) {
        return wrapFirestoreError(err, "trusted device list");
      }
    },

    async revokeAllTrustedDevices(revokedAt) {
      try {
        const db = getRequiredFirestore();
        let count = 0;
        const subSnap = await devicesCol(db).where("revoked", "==", false).limit(400).get();
        const batch = db.batch();
        for (const doc of subSnap.docs) {
          const d = doc.data() as AdminTrustedDeviceRecord;
          batch.set(doc.ref, stripUndefinedDeep({ ...d, revoked: true, revokedAt }));
          count += 1;
        }
        if (count > 0) await batch.commit();

        const legacyCount = await this.runCoreTransaction((current) => {
          if (!Array.isArray(current.trustedDevices) || current.trustedDevices.length === 0) return { result: 0 };
          let lc = 0;
          const nextDevices = current.trustedDevices.map((d) => {
            if (!d.revoked) {
              lc += 1;
              return { ...d, revoked: true, revokedAt };
            }
            return d;
          });
          return lc > 0 ? { next: { ...current, trustedDevices: nextDevices }, result: lc } : { result: 0 };
        });
        return count + legacyCount;
      } catch (err) {
        return wrapFirestoreError(err, "revoke all trusted devices");
      }
    },

    async appendAuditEvent(event) {
      try {
        const db = getRequiredFirestore();
        await auditCol(db).doc(event.id).set(stripUndefinedDeep(event));
      } catch (err) {
        wrapFirestoreError(err, "audit event write");
      }
    },

    async listAuditEvents(limit) {
      try {
        const db = getRequiredFirestore();
        const safeLimit = Math.max(1, Math.min(limit, 200));
        const subSnap = await auditCol(db).orderBy("timestamp", "desc").limit(safeLimit).get();
        const events = subSnap.docs.map((d) => d.data() as AdminSecurityAuditEvent);
        if (events.length < safeLimit) {
          const coreSnap = await coreRef(db).get();
          if (coreSnap.exists) {
            const core = readCorePayload(coreSnap.data() as Record<string, unknown> | undefined);
            const seen = new Set(events.map((e) => e.id));
            for (const le of core.auditEvents || []) {
              if (le?.id && !seen.has(le.id)) {
                events.push(le);
                seen.add(le.id);
              }
            }
          }
        }
        return events
          .sort((a, b) => Date.parse(b.timestamp || "") - Date.parse(a.timestamp || ""))
          .slice(0, safeLimit);
      } catch (err) {
        return wrapFirestoreError(err, "audit event read");
      }
    },

    async savePasskeyChallenge(challenge) {
      try {
        const db = getRequiredFirestore();
        await challengesCol(db).doc(challenge.id).set(stripUndefinedDeep(challenge));
      } catch (err) {
        wrapFirestoreError(err, "passkey challenge write");
      }
    },

    async consumePasskeyChallenge(challengeId, uid, purpose) {
      try {
        const db = getRequiredFirestore();
        const ref = challengesCol(db).doc(challengeId);
        return await db.runTransaction(async (tx: Transaction) => {
          const snap = await tx.get(ref);
          if (!snap.exists) return null;
          const rec = snap.data() as StoredPasskeyChallenge;
          tx.delete(ref); // Strictly single-use
          if (rec.expiresAt < Date.now() || rec.uid !== uid || rec.purpose !== purpose) {
            return null;
          }
          return rec;
        });
      } catch (err) {
        return wrapFirestoreError(err, "passkey challenge consume");
      }
    },

    async checkAndIncrementRateLimit(bucketHash, maxRequests, windowMs) {
      try {
        const db = getRequiredFirestore();
        const ref = rateLimitsCol(db).doc(bucketHash);
        const now = Date.now();
        return await db.runTransaction(async (tx: Transaction) => {
          const snap = await tx.get(ref);
          const entry = snap.exists ? (snap.data() as StoredRateBucket) : null;
          if (!entry || entry.resetAt <= now) {
            tx.set(ref, { count: 1, resetAt: now + windowMs });
            return { allowed: true, retryAfterSeconds: 0 };
          }
          if (entry.count >= maxRequests) {
            return {
              allowed: false,
              retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
            };
          }
          tx.set(ref, { count: entry.count + 1, resetAt: entry.resetAt });
          return { allowed: true, retryAfterSeconds: 0 };
        });
      } catch (err) {
        return wrapFirestoreError(err, "rate limit update");
      }
    },
  };
}

let activeStorageAdapter: AdminSecurityStorageAdapter = createFirestoreAdminSecurityAdapter();

/**
 * Strictly for automated unit/integration testing of multi-instance serverless consistency,
 * concurrency, and fail-closed outage handling without modifying production code paths.
 */
export function __setAdminSecurityStorageAdapterForTests(adapter: AdminSecurityStorageAdapter | null) {
  activeStorageAdapter = adapter ?? createFirestoreAdminSecurityAdapter();
}

function getStorage(): AdminSecurityStorageAdapter {
  return activeStorageAdapter;
}

// Small non-authoritative ring buffer used ONLY by synchronous commandCentre overview snapshots.
// Never used for authentication, authorization, PIN status, lockout, or session checks.
const recentAuditRingCache: AdminSecurityAuditEvent[] = [];

// ============================================================================
// CRYPTOGRAPHIC HELPERS (ASYNC SCRYPT + PEPPER TAG CHECK + AES-256-GCM)
// ============================================================================

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function pepperSecretInput(raw: string, pepperSecret?: string): string {
  return crypto.createHmac("sha256", pepperSecret ?? requirePinPepper()).update(raw).digest("hex");
}

function pepperTag(): string {
  return computePepperTag(requirePinPepper());
}

function scryptAsync(password: string, salt: Buffer, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, { N: 16384, r: 8, p: 1 }, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

async function deriveScryptVerifierAsync(rawValue: string): Promise<ScryptVerifier> {
  const saltHex = crypto.randomBytes(16).toString("hex");
  const peppered = pepperSecretInput(rawValue);
  const hashBuf = await scryptAsync(peppered, Buffer.from(saltHex, "hex"), 32);
  return {
    saltHex,
    hashHex: hashBuf.toString("hex"),
    pepperTag: pepperTag(),
    createdAt: new Date().toISOString(),
  };
}

async function verifyScryptVerifierAsync(
  rawValue: string,
  verifier: ScryptVerifier,
): Promise<{ match: boolean; pepperMismatch: boolean; matchedLegacyFallback?: boolean }> {
  const candidates = getPepperCandidates();
  if (candidates.length === 0) {
    throw new AdminStorageUnavailableError(
      "Persistent server-side PIN secret is missing (configure ADMIN_PIN_PEPPER or valid FIREBASE_SERVICE_ACCOUNT_JSON). Failing closed without resetting credentials.",
    );
  }

  // Match stored pepperTag against primary pepper first, then non-destructive legacy server fallback
  const matchingCandidates = verifier.pepperTag
    ? candidates.filter((c) => c.tag === verifier.pepperTag)
    : candidates;

  if (matchingCandidates.length === 0) {
    return { match: false, pepperMismatch: true };
  }

  const expected = Buffer.from(verifier.hashHex, "hex");
  const salt = Buffer.from(verifier.saltHex, "hex");
  for (const candidate of matchingCandidates) {
    try {
      const peppered = pepperSecretInput(rawValue, candidate.secret);
      const derived = await scryptAsync(peppered, salt, 32);
      if (derived.length === expected.length && crypto.timingSafeEqual(derived, expected)) {
        const isLegacyFallback = candidate.tag !== candidates[0].tag;
        if (isLegacyFallback) {
          console.warn(
            "[admin-security] Verified existing PIN using legacy FIREBASE_SERVICE_ACCOUNT_JSON fallback pepper (ADMIN_PIN_PEPPER was added after PIN registration). Stored PIN was preserved untouched.",
          );
        }
        return { match: true, pepperMismatch: false, matchedLegacyFallback: isLegacyFallback };
      }
    } catch {
      // Try next candidate if present
    }
  }
  return { match: false, pepperMismatch: false };
}

function inspectPinPepperCompatibility(verifier?: ScryptVerifier): {
  compatible: boolean | null;
  source: "env_admin_pin_pepper" | "service_account_fallback" | "legacy_service_account_fallback" | "missing" | "mismatch";
} {
  const candidates = getPepperCandidates();
  if (candidates.length === 0) {
    return { compatible: verifier ? false : null, source: "missing" };
  }
  if (!verifier) {
    return { compatible: null, source: candidates[0].source };
  }
  if (!verifier.pepperTag) {
    return { compatible: true, source: candidates[0].source };
  }
  if (candidates[0].tag === verifier.pepperTag) {
    return { compatible: true, source: candidates[0].source };
  }
  const legacyMatch = candidates.slice(1).find((c) => c.tag === verifier.pepperTag);
  if (legacyMatch) {
    return { compatible: true, source: "legacy_service_account_fallback" };
  }
  return { compatible: false, source: "mismatch" };
}

function encryptSecret(plaintext: string): EncryptedSecret {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", requireEncryptionKey(), iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    ivHex: iv.toString("hex"),
    authTagHex: cipher.getAuthTag().toString("hex"),
    ciphertextHex: enc.toString("hex"),
  };
}

function decryptSecret(enc: EncryptedSecret): string | null {
  const keys = getEncryptionKeyCandidates();
  if (keys.length === 0) return null;
  const iv = Buffer.from(enc.ivHex, "hex");
  const authTag = Buffer.from(enc.authTagHex, "hex");
  const ciphertext = Buffer.from(enc.ciphertextHex, "hex");
  for (const key of keys) {
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(authTag);
      const dec = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return dec.toString("utf8");
    } catch {
      // Try next server-side key candidate (non-destructive legacy compatibility)
    }
  }
  return null;
}

// ============================================================================
// BASE32 & RFC 6238 TOTP (ZERO EXTERNAL DEPENDENCIES)
// ============================================================================

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function computeTotpCode(secretBase32: string, stepCounter: number): string {
  const key = base32Decode(secretBase32);
  const counterBuf = Buffer.alloc(8);
  let counter = stepCounter;
  for (let i = 7; i >= 0; i--) {
    counterBuf[i] = counter & 0xff;
    counter = Math.floor(counter / 256);
  }
  const hmac = crypto.createHmac("sha1", key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const codeInt =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(codeInt % 1_000_000).padStart(6, "0");
}

function verifyTotpCode(
  secretBase32: string,
  submittedCode: string,
  lastUsedStep?: number,
): { valid: boolean; step?: number } {
  const clean = submittedCode.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean)) return { valid: false };
  const currentStep = Math.floor(Date.now() / 30_000);
  for (const delta of [0, -1, 1]) {
    const step = currentStep + delta;
    if (typeof lastUsedStep === "number" && step <= lastUsedStep) continue;
    const expected = computeTotpCode(secretBase32, step);
    const a = Buffer.from(clean);
    const b = Buffer.from(expected);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return { valid: true, step };
    }
  }
  return { valid: false };
}

// ============================================================================
// COOKIE, ORIGIN/CSRF, IP & USER-AGENT HELPERS
// ============================================================================

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie || "";
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function isHttpsRequest(req: Request): boolean {
  const xfProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  if (xfProto === "https") return true;
  if (req.secure) return true;
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").toLowerCase();
  if (!host.startsWith("127.0.0.1") && !host.startsWith("localhost")) return true;
  return false;
}

function isCrossSiteIframeContext(req: Request): boolean {
  const secFetchDest = String(req.headers["sec-fetch-dest"] || "").toLowerCase();
  const secFetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").toLowerCase();
  return secFetchDest === "iframe" || secFetchSite === "cross-site" || host.includes(".run.app");
}

export function setHardenedCookie(req: Request, res: Response, name: string, value: string, maxAgeSec: number) {
  const secure = isHttpsRequest(req);
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  if (secure) {
    if (isCrossSiteIframeContext(req)) {
      parts.push("Secure", "SameSite=None", "Partitioned");
    } else {
      parts.push("Secure", "SameSite=Lax");
    }
  } else {
    parts.push("SameSite=Lax");
  }
  const existing = res.getHeader("Set-Cookie");
  const next = Array.isArray(existing)
    ? [...existing.map(String), parts.join("; ")]
    : existing
      ? [String(existing), parts.join("; ")]
      : [parts.join("; ")];
  res.setHeader("Set-Cookie", next);
}

export function clearHardenedCookie(req: Request, res: Response, name: string) {
  setHardenedCookie(req, res, name, "", 0);
}

export function maskClientIp(req: Request): string {
  const raw = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "unknown")
    .split(",")[0]
    .trim();
  if (raw.includes(".")) {
    const parts = raw.split(".");
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.x`;
  }
  if (raw.includes(":")) {
    return `${raw.split(":").slice(0, 3).join(":")}::`;
  }
  return "masked";
}

export function summarizeUserAgent(req: Request): string {
  const ua = String(req.headers["user-agent"] || "Unknown Browser").slice(0, 200);
  let browser = "Browser";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/Chrome\//i.test(ua)) browser = "Chrome";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Safari\//i.test(ua)) browser = "Safari";

  let osName = "Device";
  if (/Windows/i.test(ua)) osName = "Windows";
  else if (/Mac OS X|Macintosh/i.test(ua)) osName = "macOS";
  else if (/Android/i.test(ua)) osName = "Android";
  else if (/iPhone|iPad/i.test(ua)) osName = "iOS";
  else if (/Linux/i.test(ua)) osName = "Linux";

  return `${browser} on ${osName}`;
}

export function getExpectedRequestHost(req: Request): string {
  return String(req.headers["x-forwarded-host"] || req.headers.host || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
}

export function validateCsrfRequest(req: Request, session?: AdminSessionRecord | null): boolean {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;

  const csrfHeader = String(req.headers[ADMIN_CSRF_HEADER] || "").trim();
  if (session && csrfHeader) {
    if (csrfHeader.length !== session.csrfToken.length) {
      return false;
    }
    try {
      if (crypto.timingSafeEqual(Buffer.from(csrfHeader), Buffer.from(session.csrfToken))) {
        const originHeaderCheck = String(req.headers.origin || "").trim();
        if (originHeaderCheck) {
          try {
            if (new URL(originHeaderCheck).host.toLowerCase() !== getExpectedRequestHost(req)) {
              return false;
            }
          } catch {
            return false;
          }
        }
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  const expectedHost = getExpectedRequestHost(req);
  const originHeader = String(req.headers.origin || "").trim();
  const refererHeader = String(req.headers.referer || "").trim();
  let originMatches = false;
  if (originHeader) {
    try {
      originMatches = new URL(originHeader).host.toLowerCase() === expectedHost;
    } catch {
      return false;
    }
    if (!originMatches) return false;
  } else if (refererHeader) {
    try {
      originMatches = new URL(refererHeader).host.toLowerCase() === expectedHost;
    } catch {
      return false;
    }
    if (!originMatches) return false;
  }

  const xrw = String(req.headers["x-requested-with"] || "").trim();
  if (originMatches || xrw === "OGSMarket" || xrw === "XMLHttpRequest") {
    return true;
  }

  const authHeader = String(req.headers.authorization || "");
  if (!originHeader && /^Bearer\s+/i.test(authHeader)) {
    return true;
  }

  return false;
}

// ============================================================================
// AUDIT LOGGING & ALERTING (SUBCOLLECTION-BACKED)
// ============================================================================

function buildAuditEvent(params: {
  eventType: AdminSecurityAuditEvent["eventType"];
  severity: AdminSecurityAuditEvent["severity"];
  actorEmail: string;
  req?: Request;
  detail: string;
}): AdminSecurityAuditEvent {
  return {
    id: `SEC-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex")}`,
    timestamp: new Date().toISOString(),
    eventType: params.eventType,
    severity: params.severity,
    actorEmail: (params.actorEmail || "unknown").slice(0, 140),
    ipMasked: params.req ? maskClientIp(params.req) : "server",
    detail: params.detail.slice(0, 280),
  };
}

function pushAuditRingCache(event: AdminSecurityAuditEvent) {
  recentAuditRingCache.unshift(event);
  if (recentAuditRingCache.length > 100) {
    recentAuditRingCache.length = 100;
  }
}

export async function recordSecurityAuditAsync(params: {
  eventType: AdminSecurityAuditEvent["eventType"];
  severity: AdminSecurityAuditEvent["severity"];
  actorEmail: string;
  req?: Request;
  detail: string;
  alertAdminCentre?: boolean;
}): Promise<void> {
  const event = buildAuditEvent(params);
  pushAuditRingCache(event);

  if (params.alertAdminCentre || params.severity === "high" || params.severity === "critical") {
    addOrSyncAdminNotification({
      sourceKey: `security:${event.id}`,
      severity: event.severity,
      category: "security",
      title: `Admin Security: ${event.eventType.replace(/_/g, " ")}`,
      message: `${event.detail} (Actor: ${event.actorEmail}, IP: ${event.ipMasked})`,
    });
  }

  try {
    await getStorage().appendAuditEvent(event);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "unknown error";
    console.error(`[admin-security] Audit write failed (${event.eventType}): ${msg}`);
  }
}

/**
 * Synchronous wrapper preserved for non-auth operational routes in server.ts.
 * Writes append-only to the Firestore auditEvents subcollection without ever overwriting
 * the core admin_security document or writing to /tmp.
 */
export function recordSecurityAudit(params: {
  eventType: AdminSecurityAuditEvent["eventType"];
  severity: AdminSecurityAuditEvent["severity"];
  actorEmail: string;
  req?: Request;
  detail: string;
  alertAdminCentre?: boolean;
}) {
  void recordSecurityAuditAsync(params);
}

/**
 * Authoritative async audit reader backed directly by Firestore subcollection.
 */
export async function getAdminSecurityAuditEventsAsync(limit = 60): Promise<AdminSecurityAuditEvent[]> {
  return getStorage().listAuditEvents(limit);
}

/**
 * Non-authoritative recent ring cache for synchronous commandCentre overview widgets.
 */
export function getAdminSecurityAuditEvents(limit = 60): AdminSecurityAuditEvent[] {
  return recentAuditRingCache.slice(0, limit);
}

// ============================================================================
// IDENTITY CHECK (FIREBASE CUSTOM CLAIM OR VERIFIED SUPER ADMIN EMAIL)
// ============================================================================

export function evaluateSuperAdminIdentity(
  decoded: DecodedIdToken,
  configuredSuperAdminEmail: string,
): { authorized: boolean; source: "custom_claim" | "verified_email" | "denied"; claimsPresent: boolean } {
  const emailVerified = Boolean(decoded.email_verified);
  const tokenEmail = (decoded.email || "").trim().toLowerCase();
  const targetEmail = (configuredSuperAdminEmail || "").trim().toLowerCase();
  const hasSuperClaim = decoded.superAdmin === true || decoded.role === "super_admin";

  const signInProvider = decoded.firebase?.sign_in_provider;
  if (!emailVerified || (signInProvider && signInProvider !== "google.com")) {
    return { authorized: false, source: "denied", claimsPresent: hasSuperClaim };
  }
  if (hasSuperClaim) {
    return { authorized: true, source: "custom_claim", claimsPresent: true };
  }
  if (tokenEmail && targetEmail && tokenEmail === targetEmail) {
    return { authorized: true, source: "verified_email", claimsPresent: false };
  }
  return { authorized: false, source: "denied", claimsPresent: false };
}

export function isFreshGoogleAuth(decoded: DecodedIdToken): boolean {
  const authTime = typeof decoded.auth_time === "number" ? decoded.auth_time : 0;
  if (!authTime) return false;
  const ageSec = Math.floor(Date.now() / 1000) - authTime;
  return ageSec >= 0 && ageSec <= FRESH_GOOGLE_AUTH_WINDOW_SEC;
}

// ============================================================================
// AUTHORITATIVE PIN STATUS, LOCKOUT, SETUP, VERIFICATION & RESET
// ============================================================================

function getEffectivePinRate(core: PersistedAdminSecurityCore, uid?: string): StoredPinRateState {
  if (uid && core.pinRatesByUid?.[uid]) {
    return core.pinRatesByUid[uid];
  }
  // Fall back to legacy top-level pinRate when matching the owner (or unspecified)
  if (!uid || !core.ownerUid || core.ownerUid === uid) {
    return core.pinRate || { failedAttempts: 0 };
  }
  return { failedAttempts: 0 };
}

function setEffectivePinRate(
  core: PersistedAdminSecurityCore,
  uid: string,
  nextRate: StoredPinRateState,
): PersistedAdminSecurityCore {
  const nextMap = { ...(core.pinRatesByUid || {}), [uid]: nextRate };
  return {
    ...core,
    pinRate: !core.ownerUid || core.ownerUid === uid ? nextRate : core.pinRate,
    pinRatesByUid: nextMap,
  };
}

function computeLockoutSnapshot(rate: StoredPinRateState): {
  locked: boolean;
  retryAfterSeconds: number;
  failedAttempts: number;
} {
  const now = Date.now();
  const lockedUntilMs = rate.lockedUntil ? Date.parse(rate.lockedUntil) : 0;
  const nextAllowedMs = rate.nextAllowedAt ? Date.parse(rate.nextAllowedAt) : 0;
  const blockUntil = Math.max(lockedUntilMs, nextAllowedMs);
  if (blockUntil > now) {
    return {
      locked: true,
      retryAfterSeconds: Math.ceil((blockUntil - now) / 1000),
      failedAttempts: Number(rate.failedAttempts || 0),
    };
  }
  return {
    locked: false,
    retryAfterSeconds: 0,
    failedAttempts: Number(rate.failedAttempts || 0),
  };
}

function computeNextFailureRate(currentRate: StoredPinRateState): {
  nextRate: StoredPinRateState;
  retryAfterSeconds: number;
  lockedOut: boolean;
  failedAttempts: number;
} {
  const n = Number(currentRate.failedAttempts || 0) + 1;
  const now = Date.now();
  const nextRate: StoredPinRateState = {
    failedAttempts: n,
    lastFailedAt: new Date(now).toISOString(),
  };

  let delaySec = 0;
  let lockedOut = false;

  if (n >= 10) {
    delaySec = 60 * 60; // 60 min lockout
    lockedOut = true;
    nextRate.lockedUntil = new Date(now + delaySec * 1000).toISOString();
  } else if (n >= 8) {
    delaySec = 15 * 60; // 15 min lockout
    lockedOut = true;
    nextRate.lockedUntil = new Date(now + delaySec * 1000).toISOString();
  } else if (n >= 5) {
    delaySec = 2 * 60; // 120s lockout
    lockedOut = true;
    nextRate.lockedUntil = new Date(now + delaySec * 1000).toISOString();
  } else if (n >= 3) {
    delaySec = Math.pow(2, n - 2) * 5; // 10s, 20s escalating backoff
    nextRate.nextAllowedAt = new Date(now + delaySec * 1000).toISOString();
  }

  return { nextRate, retryAfterSeconds: delaySec, lockedOut, failedAttempts: n };
}

export async function isPinConfiguredAsync(): Promise<boolean> {
  const core = await getStorage().getCore();
  return Boolean(core.pinVerifier);
}

export async function isTotpEnabledAsync(): Promise<boolean> {
  const core = await getStorage().getCore();
  return Boolean(core.totpEnabled && core.totpSecret);
}

export async function hasStrongMfaEnrolledAsync(): Promise<boolean> {
  const core = await getStorage().getCore();
  return Boolean((core.totpEnabled && core.totpSecret) || core.passkeys.length > 0);
}

export async function getPinLockoutStatusAsync(uid?: string): Promise<{
  locked: boolean;
  retryAfterSeconds: number;
  failedAttempts: number;
}> {
  const core = await getStorage().getCore();
  return computeLockoutSnapshot(getEffectivePinRate(core, uid));
}

export async function clearPinFailuresAsync(uid: string): Promise<void> {
  await getStorage().runCoreTransaction((current) => ({
    next: setEffectivePinRate(current, uid, { failedAttempts: 0 }),
    result: undefined,
  }));
}

export function validateNewFourDigitPin(pin: string): { ok: true; pin: string } | { ok: false; error: string } {
  const clean = String(pin || "").trim();
  if (!/^\d{4}$/.test(clean)) {
    return { ok: false, error: "PIN must be exactly 4 numeric digits (0-9)." };
  }
  if (WEAK_PINS.has(clean)) {
    return {
      ok: false,
      error: "Please choose a stronger 4-digit PIN (avoid repeated or sequential digits like 0000 or 1234).",
    };
  }
  return { ok: true, pin: clean };
}

export async function setupInitialAdminPin(params: {
  pin: string;
  confirmPin: string;
  decoded: DecodedIdToken;
  req: Request;
}): Promise<{ ok: boolean; statusCode: number; code?: string; error?: string }> {
  if (!isFreshGoogleAuth(params.decoded)) {
    return {
      ok: false,
      statusCode: 403,
      code: "REAUTH_REQUIRED",
      error: "Fresh Google authentication (within 5 minutes) is required to create your Super Admin PIN.",
    };
  }
  if (params.pin !== params.confirmPin) {
    return { ok: false, statusCode: 400, error: "PIN confirmation does not match." };
  }
  const check = validateNewFourDigitPin(params.pin);
  if (!check.ok) {
    return { ok: false, statusCode: 400, error: check.error };
  }

  // Ensure persistent storage & persistent PIN pepper BEFORE writing
  const preCore = await getStorage().getCore();
  if (preCore.pinVerifier) {
    return {
      ok: false,
      statusCode: 409,
      code: "PIN_ALREADY_CONFIGURED",
      error: "A Super Admin PIN is already configured. Use the secure PIN Reset flow to change it.",
    };
  }

  const verifier = await deriveScryptVerifierAsync(check.pin);

  // Atomically register PIN only if no other instance registered one concurrently
  const txOutcome = await getStorage().runCoreTransaction<{
    ok: boolean;
    statusCode: number;
    code?: string;
    error?: string;
  }>((current) => {
    if (current.pinVerifier) {
      return {
        result: {
          ok: false,
          statusCode: 409,
          code: "PIN_ALREADY_CONFIGURED",
          error: "A Super Admin PIN is already configured. Use the secure PIN Reset flow to change it.",
        },
      };
    }
    if (current.ownerUid && current.ownerUid !== params.decoded.uid) {
      return {
        result: {
          ok: false,
          statusCode: 403,
          code: "ADMIN_OWNER_MISMATCH",
          error: "This administrator security record is already bound to a different Google UID.",
        },
      };
    }
    const next = setEffectivePinRate(
      {
        ...current,
        ownerUid: params.decoded.uid,
        ownerEmail: (params.decoded.email || "").toLowerCase(),
        pinVerifier: verifier,
      },
      params.decoded.uid,
      { failedAttempts: 0 },
    );
    return {
      next,
      result: { ok: true, statusCode: 201 },
    };
  });

  if (txOutcome.ok) {
    await recordSecurityAuditAsync({
      eventType: "pin_created",
      severity: "info",
      actorEmail: params.decoded.email || "super-admin",
      req: params.req,
      detail: "Private 4-digit Super Admin PIN created and persisted authoritatively in Firestore.",
    });
  }
  return txOutcome;
}

export async function verifyAdminPinAttempt(params: {
  pin: string;
  decoded: DecodedIdToken;
  req: Request;
  clearFailuresOnSuccess?: boolean;
}): Promise<{
  ok: boolean;
  statusCode: number;
  code?: string;
  error?: string;
  retryAfterSeconds?: number;
  failedAttempts?: number;
}> {
  const clearOnSuccess = params.clearFailuresOnSuccess !== false;
  const uid = params.decoded.uid;
  const email = (params.decoded.email || "").toLowerCase();

  // 1. Read authoritative core state from Firestore
  const core = await getStorage().getCore();
  if (!core.pinVerifier) {
    return {
      ok: false,
      statusCode: 409,
      code: "PIN_NOT_CONFIGURED",
      error: "Super Admin PIN has not been set up yet. Complete initial PIN setup first.",
    };
  }

  // 2. Enforce binding to the registered owner UID (or email if legacy record lacked UID)
  if (core.ownerUid && core.ownerUid !== uid) {
    await recordSecurityAuditAsync({
      eventType: "google_identity_denied",
      severity: "critical",
      actorEmail: email || uid,
      req: params.req,
      detail: "PIN verification rejected: signed-in Google UID does not match registered Super Admin ownerUid.",
      alertAdminCentre: true,
    });
    return {
      ok: false,
      statusCode: 403,
      code: "ADMIN_OWNER_MISMATCH",
      error: "This Google account does not match the registered Super Admin PIN owner.",
    };
  }
  if (!core.ownerUid && core.ownerEmail && email && core.ownerEmail.toLowerCase() !== email) {
    return {
      ok: false,
      statusCode: 403,
      code: "ADMIN_OWNER_MISMATCH",
      error: "This Google account email does not match the registered Super Admin PIN owner.",
    };
  }

  // 3. Fast pre-check of authoritative lockout state
  const preLock = computeLockoutSnapshot(getEffectivePinRate(core, uid));
  if (preLock.locked) {
    return {
      ok: false,
      statusCode: 429,
      code: "PIN_LOCKED_OUT",
      retryAfterSeconds: preLock.retryAfterSeconds,
      failedAttempts: preLock.failedAttempts,
      error: `Too many failed PIN attempts. Please wait ${preLock.retryAfterSeconds} second(s) before trying again.`,
    };
  }

  const clean = String(params.pin || "").trim();
  if (!/^\d{4}$/.test(clean)) {
    return { ok: false, statusCode: 400, code: "PIN_FORMAT_INVALID", error: "Enter your 4-digit numeric PIN." };
  }

  // 4. Async scrypt verification outside transaction lock so event loop & Firestore stay responsive
  const verifyRes = await verifyScryptVerifierAsync(clean, core.pinVerifier);
  if (verifyRes.pepperMismatch) {
    console.error("[admin-security] PIN pepper tag mismatch detected — refusing to lock out or reset PIN.");
    await recordSecurityAuditAsync({
      eventType: "pin_pepper_mismatch",
      severity: "critical",
      actorEmail: email || uid,
      req: params.req,
      detail:
        "Server PIN pepper configuration mismatch detected during PIN verification. Existing stored PIN was NOT modified or reset, and no failed attempt was recorded.",
      alertAdminCentre: true,
    }).catch(() => {});
    return {
      ok: false,
      statusCode: 500,
      code: "PIN_PEPPER_MISMATCH",
      error:
        "Server PIN pepper configuration mismatch (ADMIN_PIN_PEPPER changed or missing). Your stored PIN was NOT reset and no failed attempt was recorded.",
    };
  }

  const evaluatedCreatedAt = core.pinVerifier.createdAt;

  // 5. Atomically validate lockout window & commit failure/success counter in Firestore transaction
  const txResult = await getStorage().runCoreTransaction<{
    ok: boolean;
    statusCode: number;
    code?: string;
    error?: string;
    retryAfterSeconds?: number;
    failedAttempts?: number;
  }>((current) => {
    if (!current.pinVerifier) {
      return {
        result: {
          ok: false,
          statusCode: 409,
          code: "PIN_NOT_CONFIGURED",
          error: "Super Admin PIN has not been set up yet. Complete initial PIN setup first.",
        },
      };
    }
    if (current.ownerUid && current.ownerUid !== uid) {
      return {
        result: {
          ok: false,
          statusCode: 403,
          code: "ADMIN_OWNER_MISMATCH",
          error: "This Google account does not match the registered Super Admin PIN owner.",
        },
      };
    }
    if (current.pinVerifier.createdAt !== evaluatedCreatedAt) {
      return {
        result: {
          ok: false,
          statusCode: 409,
          code: "PIN_CHANGED_RETRY",
          error: "Super Admin PIN was updated concurrently. Please try again.",
        },
      };
    }

    const currentRate = getEffectivePinRate(current, uid);
    const liveLock = computeLockoutSnapshot(currentRate);
    if (liveLock.locked) {
      return {
        result: {
          ok: false,
          statusCode: 429,
          code: "PIN_LOCKED_OUT",
          retryAfterSeconds: liveLock.retryAfterSeconds,
          failedAttempts: liveLock.failedAttempts,
          error: `Too many failed PIN attempts. Please wait ${liveLock.retryAfterSeconds} second(s) before trying again.`,
        },
      };
    }

    if (!verifyRes.match) {
      const fail = computeNextFailureRate(currentRate);
      return {
        next: setEffectivePinRate(current, uid, fail.nextRate),
        result: {
          ok: false,
          statusCode: fail.lockedOut ? 429 : 401,
          code: fail.lockedOut ? "PIN_LOCKED_OUT" : "PIN_INCORRECT",
          retryAfterSeconds: fail.retryAfterSeconds,
          failedAttempts: fail.failedAttempts,
          error: fail.lockedOut
            ? `Account temporarily locked for ${fail.retryAfterSeconds} seconds due to repeated failed PIN attempts.`
            : fail.retryAfterSeconds > 0
              ? `Incorrect PIN. Attempt ${fail.failedAttempts}. Wait ${fail.retryAfterSeconds} seconds before retrying.`
              : `Incorrect PIN (attempt ${fail.failedAttempts}).`,
        },
      };
    }

    if (clearOnSuccess) {
      return {
        next: setEffectivePinRate(current, uid, { failedAttempts: 0 }),
        result: { ok: true, statusCode: 200 },
      };
    }
    return { result: { ok: true, statusCode: 200 } };
  });

  if (!txResult.ok && (txResult.code === "PIN_INCORRECT" || txResult.code === "PIN_LOCKED_OUT")) {
    const locked = txResult.code === "PIN_LOCKED_OUT";
    const attempts = txResult.failedAttempts || 0;
    await recordSecurityAuditAsync({
      eventType: locked ? "pin_locked_out" : "pin_failed",
      severity: locked ? "critical" : attempts >= 3 ? "high" : "warning",
      actorEmail: email || "super-admin",
      req: params.req,
      detail: locked
        ? `Super Admin PIN locked out for ${txResult.retryAfterSeconds}s after ${attempts} consecutive failed attempts.`
        : `Failed Super Admin PIN attempt #${attempts}${(txResult.retryAfterSeconds || 0) > 0 ? ` (next attempt delayed ${txResult.retryAfterSeconds}s)` : ""}.`,
      alertAdminCentre: attempts >= 3 || locked,
    });
  } else if (txResult.ok) {
    await recordSecurityAuditAsync({
      eventType: "pin_verified",
      severity: "info",
      actorEmail: email || "super-admin",
      req: params.req,
      detail: "4-digit Super Admin PIN verified server-side against authoritative Firestore verifier.",
    });
  }

  return txResult;
}

export async function resetAdminPin(params: {
  newPin: string;
  confirmPin: string;
  decoded: DecodedIdToken;
  req: Request;
  strongFactorVerified: boolean;
}): Promise<{ ok: boolean; statusCode: number; error?: string; code?: string }> {
  if (!isFreshGoogleAuth(params.decoded)) {
    return {
      ok: false,
      statusCode: 403,
      code: "REAUTH_REQUIRED",
      error: "PIN reset requires fresh Google sign-in completed within the last 5 minutes.",
    };
  }
  const core = await getStorage().getCore();
  if ((core.totpEnabled && core.totpSecret) || core.passkeys.length > 0) {
    if (!params.strongFactorVerified) {
      return {
        ok: false,
        statusCode: 403,
        code: "MFA_REQUIRED",
        error: "PIN reset requires Authenticator App code, recovery code, or Passkey verification.",
      };
    }
  }
  if (params.newPin !== params.confirmPin) {
    return { ok: false, statusCode: 400, error: "New PIN confirmation does not match." };
  }
  const check = validateNewFourDigitPin(params.newPin);
  if (!check.ok) {
    return { ok: false, statusCode: 400, error: check.error };
  }

  const verifier = await deriveScryptVerifierAsync(check.pin);
  const uid = params.decoded.uid;

  await getStorage().runCoreTransaction((current) => ({
    next: setEffectivePinRate(
      {
        ...current,
        pinVerifier: verifier,
        ownerUid: uid,
        ownerEmail: (params.decoded.email || "").toLowerCase(),
      },
      uid,
      { failedAttempts: 0 },
    ),
    result: undefined,
  }));

  await revokeAllAdminSessions("PIN reset completed", params.decoded.email || "super-admin", params.req);

  await recordSecurityAuditAsync({
    eventType: "pin_reset",
    severity: "high",
    actorEmail: params.decoded.email || "super-admin",
    req: params.req,
    detail: "Super Admin 4-digit PIN was reset after fresh Google reauthentication. All previous sessions revoked.",
    alertAdminCentre: true,
  });

  return { ok: true, statusCode: 200 };
}

// ============================================================================
// TOTP AUTHENTICATOR APP & ONE-TIME RECOVERY CODES
// ============================================================================

export async function startTotpEnrollment(email: string): Promise<{
  secretBase32: string;
  otpauthUri: string;
  issuer: string;
}> {
  const secretBytes = crypto.randomBytes(20);
  const secretBase32 = base32Encode(secretBytes);
  const encrypted = encryptSecret(secretBase32);
  await getStorage().runCoreTransaction((current) => ({
    next: { ...current, totpPending: encrypted },
    result: undefined,
  }));
  const issuer = "OGS Market Admin";
  const otpauthUri = `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}?secret=${secretBase32}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;
  return { secretBase32, otpauthUri, issuer };
}

export async function confirmTotpEnrollment(params: {
  code: string;
  actorEmail: string;
  req: Request;
}): Promise<{ ok: boolean; statusCode: number; recoveryCodes?: string[]; error?: string }> {
  const core = await getStorage().getCore();
  if (!core.totpPending) {
    return { ok: false, statusCode: 400, error: "Start Authenticator App setup first." };
  }
  const secretBase32 = decryptSecret(core.totpPending);
  if (!secretBase32) {
    return {
      ok: false,
      statusCode: 500,
      error: "Pending authenticator secret could not be decrypted. Restart setup.",
    };
  }
  const check = verifyTotpCode(secretBase32, params.code);
  if (!check.valid) {
    return {
      ok: false,
      statusCode: 400,
      error: "Invalid 6-digit authenticator code. Check your app clock and try again.",
    };
  }

  const recoveryCodes: string[] = [];
  const hashes: ScryptVerifier[] = [];
  for (let i = 0; i < 8; i++) {
    const raw = `${crypto.randomBytes(2).toString("hex").toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
    recoveryCodes.push(raw);
    hashes.push(await deriveScryptVerifierAsync(raw));
  }

  const encryptedSecret = encryptSecret(secretBase32);
  await getStorage().runCoreTransaction((current) => {
    const next: PersistedAdminSecurityCore = {
      ...current,
      totpSecret: encryptedSecret,
      totpEnabled: true,
      totpLastUsedStep: check.step,
      recoveryCodeHashes: hashes,
    };
    delete next.totpPending;
    return { next, result: undefined };
  });

  await recordSecurityAuditAsync({
    eventType: "totp_enrolled",
    severity: "high",
    actorEmail: params.actorEmail,
    req: params.req,
    detail: "Authenticator App (TOTP) multi-factor authentication enabled with 8 hashed recovery codes.",
    alertAdminCentre: true,
  });

  return { ok: true, statusCode: 200, recoveryCodes };
}

export async function verifySecondFactorCode(params: {
  code: string;
  actorEmail: string;
  req: Request;
}): Promise<{ ok: boolean; method?: "totp" | "recovery"; error?: string }> {
  const raw = String(params.code || "").trim().toUpperCase();
  if (!raw) return { ok: false, error: "Enter a 6-digit Authenticator code or recovery code." };

  const core = await getStorage().getCore();
  if (core.totpEnabled && core.totpSecret && /^\d{6}$/.test(raw.replace(/\s+/g, ""))) {
    const secretBase32 = decryptSecret(core.totpSecret);
    if (!secretBase32) {
      return {
        ok: false,
        error: "Stored authenticator key unavailable (server secret rotated). Use a recovery code or passkey.",
      };
    }
    const res = verifyTotpCode(secretBase32, raw, core.totpLastUsedStep);
    if (res.valid && typeof res.step === "number") {
      const accepted = await getStorage().runCoreTransaction((current) => {
        if (typeof current.totpLastUsedStep === "number" && res.step! <= current.totpLastUsedStep) {
          return { result: false };
        }
        return {
          next: { ...current, totpLastUsedStep: res.step },
          result: true,
        };
      });
      if (accepted) {
        await recordSecurityAuditAsync({
          eventType: "totp_verified",
          severity: "info",
          actorEmail: params.actorEmail,
          req: params.req,
          detail: "Authenticator App (TOTP) code verified.",
        });
        return { ok: true, method: "totp" };
      }
    }
    await recordSecurityAuditAsync({
      eventType: "totp_failed",
      severity: "warning",
      actorEmail: params.actorEmail,
      req: params.req,
      detail: "Incorrect or replayed Authenticator App (TOTP) code attempt.",
    });
    return { ok: false, error: "Invalid or already-used 6-digit code." };
  }

  // Fallback: single-use recovery code check (async scrypt outside transaction, consume atomically)
  let matchedIndex = -1;
  let matchedHash = "";
  for (let i = 0; i < core.recoveryCodeHashes.length; i++) {
    const check = await verifyScryptVerifierAsync(raw, core.recoveryCodeHashes[i]);
    if (check.match) {
      matchedIndex = i;
      matchedHash = core.recoveryCodeHashes[i].hashHex;
      break;
    }
  }
  if (matchedIndex >= 0) {
    const remaining = await getStorage().runCoreTransaction((current) => {
      const idx = current.recoveryCodeHashes.findIndex((v) => v.hashHex === matchedHash);
      if (idx < 0) return { result: -1 };
      const nextHashes = [...current.recoveryCodeHashes];
      nextHashes.splice(idx, 1);
      return { next: { ...current, recoveryCodeHashes: nextHashes }, result: nextHashes.length };
    });
    if (remaining >= 0) {
      await recordSecurityAuditAsync({
        eventType: "recovery_code_used",
        severity: "high",
        actorEmail: params.actorEmail,
        req: params.req,
        detail: `One-time recovery code consumed (${remaining} remaining).`,
        alertAdminCentre: true,
      });
      return { ok: true, method: "recovery" };
    }
  }

  return { ok: false, error: "Invalid authenticator or recovery code." };
}

export async function disableTotp(actorEmail: string, req: Request): Promise<void> {
  await getStorage().runCoreTransaction((current) => {
    const next: PersistedAdminSecurityCore = {
      ...current,
      totpEnabled: false,
      recoveryCodeHashes: [],
    };
    delete next.totpSecret;
    delete next.totpPending;
    delete next.totpLastUsedStep;
    return { next, result: undefined };
  });
  await recordSecurityAuditAsync({
    eventType: "totp_disabled",
    severity: "critical",
    actorEmail,
    req,
    detail: "Authenticator App (TOTP) MFA was disabled by verified Super Administrator.",
    alertAdminCentre: true,
  });
}

// ============================================================================
// WEBAUTHN PASSKEYS (CROSS-INSTANCE FIRESTORE CHALLENGES)
// ============================================================================

function getRequestRpAndOrigin(req: Request): { rpId: string; origin: string } {
  const hostHeader = getExpectedRequestHost(req);
  const rpId = hostHeader.split(":")[0] || "localhost";
  const originHeader = String(req.headers.origin || "").trim();
  const origin = originHeader || `${isHttpsRequest(req) ? "https" : "http"}://${hostHeader || "localhost"}`;
  return { rpId, origin };
}

export async function createPasskeyChallenge(params: {
  uid: string;
  email: string;
  purpose: "register" | "auth" | "step_up";
  req: Request;
}) {
  const core = await getStorage().getCore();
  const now = Date.now();
  const { rpId, origin } = getRequestRpAndOrigin(params.req);
  const challenge = crypto.randomBytes(32).toString("base64url");
  const challengeId = crypto.randomBytes(12).toString("base64url");

  await getStorage().savePasskeyChallenge({
    id: challengeId,
    uid: params.uid,
    purpose: params.purpose,
    challenge,
    rpId,
    origin,
    expiresAt: now + CHALLENGE_TTL_MS,
  });

  if (params.purpose === "register") {
    return {
      challengeId,
      options: {
        challenge,
        rp: { name: "OGS Market Super Admin", id: rpId },
        user: {
          id: Buffer.from(params.uid).toString("base64url"),
          name: params.email,
          displayName: "OGS Super Admin",
        },
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 },
        ],
        timeout: 60000,
        authenticatorSelection: {
          residentKey: "preferred",
          userVerification: "preferred",
        },
        excludeCredentials: core.passkeys.map((pk) => ({
          type: "public-key",
          id: pk.id,
        })),
      },
    };
  }

  return {
    challengeId,
    options: {
      challenge,
      rpId,
      timeout: 60000,
      userVerification: "preferred",
      allowCredentials: core.passkeys.map((pk) => ({
        type: "public-key",
        id: pk.id,
        ...(pk.transports ? { transports: pk.transports } : {}),
      })),
    },
  };
}

export async function registerPasskeyCredential(params: {
  challengeId: string;
  credentialId: string;
  label: string;
  clientDataJSON: string;
  spkiPublicKeyBase64Url: string;
  algorithm: number;
  transports?: string[];
  decoded: DecodedIdToken;
  req: Request;
}): Promise<{ ok: boolean; statusCode: number; error?: string; passkey?: Omit<AdminPasskeyRecord, "publicKeyPem"> }> {
  const ch = await getStorage().consumePasskeyChallenge(params.challengeId, params.decoded.uid, "register");
  if (!ch) {
    return { ok: false, statusCode: 400, error: "Passkey challenge expired or invalid. Please try again." };
  }

  try {
    const clientDataRaw = Buffer.from(params.clientDataJSON, "base64url").toString("utf8");
    const clientData = JSON.parse(clientDataRaw) as { type?: string; challenge?: string; origin?: string };
    if (clientData.type !== "webauthn.create" || clientData.challenge !== ch.challenge) {
      return { ok: false, statusCode: 400, error: "Passkey registration challenge mismatch." };
    }
    if (clientData.origin && new URL(clientData.origin).host.toLowerCase() !== new URL(ch.origin).host.toLowerCase()) {
      return { ok: false, statusCode: 400, error: "Passkey origin mismatch." };
    }

    const spkiBuf = Buffer.from(params.spkiPublicKeyBase64Url, "base64url");
    const keyObj = crypto.createPublicKey({ key: spkiBuf, format: "der", type: "spki" });
    const alg: "ES256" | "RS256" = params.algorithm === -257 ? "RS256" : "ES256";
    const publicKeyPem = keyObj.export({ format: "pem", type: "spki" }).toString();

    const rec: AdminPasskeyRecord = {
      id: params.credentialId,
      label: (params.label || "Hardware / Device Passkey").trim().slice(0, 64),
      publicKeyPem,
      algorithm: alg,
      signCount: 0,
      transports: Array.isArray(params.transports) ? params.transports.slice(0, 5) : undefined,
      createdAt: new Date().toISOString(),
    };

    const inserted = await getStorage().runCoreTransaction((current) => {
      if (current.passkeys.some((p) => p.id === params.credentialId)) {
        return { result: false };
      }
      return {
        next: { ...current, passkeys: [...current.passkeys, rec] },
        result: true,
      };
    });

    if (!inserted) {
      return { ok: false, statusCode: 409, error: "This passkey is already enrolled." };
    }

    await recordSecurityAuditAsync({
      eventType: "passkey_registered",
      severity: "high",
      actorEmail: params.decoded.email || "super-admin",
      req: params.req,
      detail: `Passkey '${rec.label}' (${rec.algorithm}) registered for Super Admin account.`,
      alertAdminCentre: true,
    });

    const { publicKeyPem: _omit, ...safeView } = rec;
    return { ok: true, statusCode: 201, passkey: safeView };
  } catch {
    return { ok: false, statusCode: 400, error: "Invalid passkey public key or attestation payload." };
  }
}

export async function verifyPasskeyAssertion(params: {
  challengeId: string;
  purpose: "auth" | "step_up";
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
  decoded: DecodedIdToken;
  req: Request;
}): Promise<{ ok: boolean; statusCode: number; error?: string }> {
  const ch = await getStorage().consumePasskeyChallenge(params.challengeId, params.decoded.uid, params.purpose);
  if (!ch) {
    return { ok: false, statusCode: 400, error: "Passkey challenge expired or invalid." };
  }
  const core = await getStorage().getCore();
  const passkey = core.passkeys.find((p) => p.id === params.credentialId);
  if (!passkey) {
    await recordSecurityAuditAsync({
      eventType: "passkey_failed",
      severity: "high",
      actorEmail: params.decoded.email || "super-admin",
      req: params.req,
      detail: "Unrecognised passkey assertion attempted.",
    });
    return { ok: false, statusCode: 401, error: "Passkey not recognised." };
  }

  try {
    const clientDataBuf = Buffer.from(params.clientDataJSON, "base64url");
    const clientData = JSON.parse(clientDataBuf.toString("utf8")) as {
      type?: string;
      challenge?: string;
      origin?: string;
    };
    if (clientData.type !== "webauthn.get" || clientData.challenge !== ch.challenge) {
      return { ok: false, statusCode: 401, error: "Passkey challenge verification failed." };
    }
    if (clientData.origin && new URL(clientData.origin).host.toLowerCase() !== new URL(ch.origin).host.toLowerCase()) {
      return { ok: false, statusCode: 401, error: "Passkey origin verification failed." };
    }

    const authDataBuf = Buffer.from(params.authenticatorData, "base64url");
    if (authDataBuf.length < 37) {
      return { ok: false, statusCode: 401, error: "Malformed authenticatorData." };
    }
    const rpIdHash = authDataBuf.subarray(0, 32);
    const expectedRpIdHash = crypto.createHash("sha256").update(ch.rpId).digest();
    if (!crypto.timingSafeEqual(rpIdHash, expectedRpIdHash)) {
      return { ok: false, statusCode: 401, error: "Passkey RP ID mismatch." };
    }
    const flags = authDataBuf[32];
    if ((flags & 0x01) === 0) {
      return { ok: false, statusCode: 401, error: "User presence flag missing in passkey assertion." };
    }

    const signCount = authDataBuf.readUInt32BE(33);
    if (passkey.signCount > 0 && signCount > 0 && signCount <= passkey.signCount) {
      return { ok: false, statusCode: 401, error: "Passkey signature counter regression detected (possible clone)." };
    }

    const clientDataHash = crypto.createHash("sha256").update(clientDataBuf).digest();
    const signedPayload = Buffer.concat([authDataBuf, clientDataHash]);
    const sigBuf = Buffer.from(params.signature, "base64url");
    const pubKey = crypto.createPublicKey(passkey.publicKeyPem);

    const verified = crypto.verify("sha256", signedPayload, pubKey, sigBuf);
    if (!verified) {
      await recordSecurityAuditAsync({
        eventType: "passkey_failed",
        severity: "critical",
        actorEmail: params.decoded.email || "super-admin",
        req: params.req,
        detail: `Invalid cryptographic signature on passkey '${passkey.label}'.`,
        alertAdminCentre: true,
      });
      return { ok: false, statusCode: 401, error: "Passkey signature verification failed." };
    }

    await getStorage().runCoreTransaction((current) => {
      const nextPasskeys = current.passkeys.map((p) =>
        p.id === passkey.id
          ? { ...p, signCount: Math.max(p.signCount, signCount), lastUsedAt: new Date().toISOString() }
          : p,
      );
      return { next: { ...current, passkeys: nextPasskeys }, result: undefined };
    });

    await recordSecurityAuditAsync({
      eventType: "passkey_verified",
      severity: "info",
      actorEmail: params.decoded.email || "super-admin",
      req: params.req,
      detail: `Passkey '${passkey.label}' verified successfully.`,
    });
    return { ok: true, statusCode: 200 };
  } catch {
    return { ok: false, statusCode: 401, error: "Failed to verify passkey assertion." };
  }
}

export async function removePasskey(passkeyId: string, actorEmail: string, req: Request): Promise<boolean> {
  const removed = await getStorage().runCoreTransaction((current) => {
    const idx = current.passkeys.findIndex((p) => p.id === passkeyId);
    if (idx < 0) return { result: null as AdminPasskeyRecord | null };
    const nextPasskeys = [...current.passkeys];
    const [item] = nextPasskeys.splice(idx, 1);
    return { next: { ...current, passkeys: nextPasskeys }, result: item };
  });
  if (!removed) return false;
  await recordSecurityAuditAsync({
    eventType: "passkey_removed",
    severity: "high",
    actorEmail,
    req,
    detail: `Passkey '${removed.label}' removed from Super Admin account.`,
    alertAdminCentre: true,
  });
  return true;
}

// ============================================================================
// TRUSTED DEVICES & HTTPONLY ADMIN SESSIONS (SUBCOLLECTION-BACKED, UID-BOUND)
// ============================================================================

export async function findValidTrustedDevice(
  req: Request,
  uid?: string,
): Promise<AdminTrustedDeviceRecord | null> {
  const cookies = parseCookies(req);
  const rawToken = cookies[ADMIN_DEVICE_COOKIE];
  if (!rawToken) return null;
  const tokenHash = sha256Hex(rawToken);
  const device = await getStorage().getTrustedDeviceByTokenHash(tokenHash);
  if (!device || device.revoked) return null;

  // Bind trusted device ownership to the authenticated administrator UID
  if (uid) {
    if (device.uid && device.uid !== uid) {
      return null;
    }
    if (!device.uid) {
      const core = await getStorage().getCore();
      if (core.ownerUid && core.ownerUid !== uid) {
        return null;
      }
    }
  }

  const now = Date.now();
  if (Date.parse(device.expiresAt) <= now) {
    const expired: AdminTrustedDeviceRecord = {
      ...device,
      revoked: true,
      revokedAt: new Date(now).toISOString(),
    };
    await getStorage().saveTrustedDevice(expired);
    return null;
  }

  // Throttle lastUsedAt updates so read-only polling doesn't hammer Firestore
  const lastUsedMs = device.lastUsedAt ? Date.parse(device.lastUsedAt) : 0;
  if (now - lastUsedMs >= TRUSTED_DEVICE_TOUCH_THROTTLE_MS) {
    const touched: AdminTrustedDeviceRecord = {
      ...device,
      lastUsedAt: new Date(now).toISOString(),
    };
    await getStorage().saveTrustedDevice(touched);
    return touched;
  }

  return device;
}

export async function issueTrustedDeviceCookie(
  req: Request,
  res: Response,
  actorUid: string,
  actorEmail: string,
  customLabel?: string,
): Promise<AdminTrustedDeviceRecord> {
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  const uaSummary = summarizeUserAgent(req);
  const device: AdminTrustedDeviceRecord = {
    id: `DEV-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex")}`,
    tokenHash: sha256Hex(rawToken),
    uid: actorUid,
    email: actorEmail.toLowerCase(),
    label: (customLabel || uaSummary).trim().slice(0, 80),
    userAgentSummary: uaSummary,
    createdAt: new Date(now).toISOString(),
    lastUsedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + TRUSTED_DEVICE_MAX_MS).toISOString(),
    revoked: false,
  };
  await getStorage().saveTrustedDevice(device);

  setHardenedCookie(req, res, ADMIN_DEVICE_COOKIE, rawToken, TRUSTED_DEVICE_MAX_MS / 1000);
  await recordSecurityAuditAsync({
    eventType: "device_trusted",
    severity: "warning",
    actorEmail,
    req,
    detail: `New trusted device registered: ${device.label} (30-day revocable trust).`,
  });
  return device;
}

export async function createAdminSession(params: {
  req: Request;
  res: Response;
  decoded: DecodedIdToken;
  authMethod: AdminSessionRecord["authMethod"];
  trustDevice?: boolean;
  deviceLabel?: string;
  markMfaVerified?: boolean;
  existingDeviceId?: string;
}): Promise<AdminSessionRecord> {
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const csrfToken = crypto.randomBytes(24).toString("base64url");
  const now = Date.now();
  let deviceId = params.existingDeviceId;

  if (params.trustDevice && !deviceId) {
    const dev = await issueTrustedDeviceCookie(
      params.req,
      params.res,
      params.decoded.uid,
      params.decoded.email || "super-admin",
      params.deviceLabel,
    );
    deviceId = dev.id;
  }

  const session: AdminSessionRecord = {
    id: `SES-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex")}`,
    tokenHash: sha256Hex(rawToken),
    csrfToken,
    uid: params.decoded.uid,
    email: (params.decoded.email || "").toLowerCase(),
    authMethod: params.authMethod,
    ...(deviceId ? { deviceId } : {}),
    userAgentSummary: summarizeUserAgent(params.req),
    ipMasked: maskClientIp(params.req),
    createdAt: new Date(now).toISOString(),
    lastSeenAt: new Date(now).toISOString(),
    expiresAt: new Date(now + SESSION_IDLE_MS).toISOString(),
    absoluteExpiresAt: new Date(now + SESSION_MAX_MS).toISOString(),
    lastStepUpAt: new Date(now).toISOString(),
    ...(params.markMfaVerified ? { mfaVerifiedAt: new Date(now).toISOString() } : {}),
    revoked: false,
  };
  await getStorage().saveSession(session);

  setHardenedCookie(params.req, params.res, ADMIN_SESSION_COOKIE, rawToken, SESSION_MAX_MS / 1000);

  await recordSecurityAuditAsync({
    eventType: "session_created",
    severity: "info",
    actorEmail: session.email,
    req: params.req,
    detail: `Verified Super Admin session ${session.id} created via ${params.authMethod}${deviceId ? " (trusted device)" : ""}.`,
  });

  return session;
}

export async function getActiveAdminSession(
  req: Request,
  uid: string,
  autoRenew = true,
): Promise<AdminSessionRecord | null> {
  const cookies = parseCookies(req);
  const rawToken = cookies[ADMIN_SESSION_COOKIE];
  if (!rawToken) return null;
  const tokenHash = sha256Hex(rawToken);
  const session = await getStorage().getSession(tokenHash);
  if (!session || session.revoked) return null;
  if (session.uid !== uid) return null;

  const now = Date.now();
  if (Date.parse(session.expiresAt) <= now || Date.parse(session.absoluteExpiresAt) <= now) {
    await getStorage().saveSession({
      ...session,
      revoked: true,
      revokedAt: new Date(now).toISOString(),
      revokedReason: "Session expired",
    });
    return null;
  }

  // If linked to a trusted device that has been revoked, invalidate session immediately
  if (session.deviceId) {
    const dev = await getStorage().getTrustedDeviceById(session.deviceId);
    if (!dev || dev.revoked) {
      await getStorage().saveSession({
        ...session,
        revoked: true,
        revokedAt: new Date(now).toISOString(),
        revokedReason: "Trusted device revoked",
      });
      return null;
    }
  }

  if (autoRenew) {
    const lastSeenMs = session.lastSeenAt ? Date.parse(session.lastSeenAt) : 0;
    if (now - lastSeenMs >= SESSION_TOUCH_THROTTLE_MS) {
      const nextIdle = Math.min(now + SESSION_IDLE_MS, Date.parse(session.absoluteExpiresAt));
      const renewed: AdminSessionRecord = {
        ...session,
        lastSeenAt: new Date(now).toISOString(),
        expiresAt: new Date(nextIdle).toISOString(),
      };
      await getStorage().saveSession(renewed);
      return renewed;
    }
  }
  return session;
}

export async function markSessionStepUp(
  session: AdminSessionRecord,
  actorEmail: string,
  req: Request,
  methodLabel: string,
): Promise<AdminSessionRecord> {
  const now = new Date().toISOString();
  const updated: AdminSessionRecord = {
    ...session,
    lastStepUpAt: now,
    ...(methodLabel !== "pin" ? { mfaVerifiedAt: now } : {}),
  };
  await getStorage().saveSession(updated);
  await recordSecurityAuditAsync({
    eventType: "step_up_verified",
    severity: "info",
    actorEmail,
    req,
    detail: `Immediate step-up reauthentication verified via ${methodLabel} (10-minute high-risk action window).`,
  });
  return updated;
}

export function isSessionStepUpFresh(session: AdminSessionRecord): boolean {
  if (!session.lastStepUpAt) return false;
  return Date.now() - Date.parse(session.lastStepUpAt) <= STEP_UP_WINDOW_MS;
}

export async function revokeCurrentAdminSession(req: Request, res: Response, actorEmail: string): Promise<void> {
  const cookies = parseCookies(req);
  const rawToken = cookies[ADMIN_SESSION_COOKIE];
  clearHardenedCookie(req, res, ADMIN_SESSION_COOKIE);
  if (!rawToken) return;
  try {
    const tokenHash = sha256Hex(rawToken);
    const revoked = await getStorage().revokeSessionByTokenHash(
      tokenHash,
      "Manual sign out",
      new Date().toISOString(),
    );
    if (revoked) {
      await recordSecurityAuditAsync({
        eventType: "session_revoked",
        severity: "info",
        actorEmail,
        req,
        detail: `Admin session ${revoked.id} signed out.`,
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "unknown error";
    console.error(`[admin-security] Session revoke failed on logout: ${msg}`);
  }
}

export async function revokeTrustedDeviceById(
  deviceId: string,
  actorEmail: string,
  req: Request,
): Promise<boolean> {
  const dev = await getStorage().getTrustedDeviceById(deviceId);
  if (!dev || dev.revoked) return false;
  const now = new Date().toISOString();
  await getStorage().saveTrustedDevice({ ...dev, revoked: true, revokedAt: now });
  await getStorage().revokeSessionsByDeviceId(deviceId, "Trusted device revoked", now);
  await recordSecurityAuditAsync({
    eventType: "device_revoked",
    severity: "warning",
    actorEmail,
    req,
    detail: `Trusted device '${dev.label}' (${dev.id}) and linked sessions revoked.`,
  });
  return true;
}

export async function revokeAllAdminSessions(
  reason: string,
  actorEmail: string,
  req?: Request,
  res?: Response,
): Promise<number> {
  const now = new Date().toISOString();
  const count = await getStorage().revokeAllSessions(reason, now);
  await getStorage().revokeAllTrustedDevices(now);
  if (req && res) {
    clearHardenedCookie(req, res, ADMIN_SESSION_COOKIE);
    clearHardenedCookie(req, res, ADMIN_DEVICE_COOKIE);
  }
  await recordSecurityAuditAsync({
    eventType: "logout_all_devices",
    severity: "high",
    actorEmail,
    req,
    detail: `Revoked ${count} active admin session(s) and all trusted devices. Reason: ${reason}.`,
    alertAdminCentre: true,
  });
  return count;
}

export async function revokeAdminSessionById(
  sessionId: string,
  actorEmail: string,
  req: Request,
): Promise<boolean> {
  const all = await getStorage().listSessions();
  const target = all.find((s) => s.id === sessionId && !s.revoked);
  if (!target) return false;
  await getStorage().revokeSessionByTokenHash(
    target.tokenHash,
    "Manually revoked by Super Admin",
    new Date().toISOString(),
  );
  await recordSecurityAuditAsync({
    eventType: "session_revoked",
    severity: "warning",
    actorEmail,
    req,
    detail: `Super Admin manually revoked session ${target.id} (${target.userAgentSummary}).`,
  });
  return true;
}

export async function getAdminSecurityStatusSnapshot(
  req: Request,
  decoded: DecodedIdToken,
  configuredSuperAdminEmail: string,
) {
  const identity = evaluateSuperAdminIdentity(decoded, configuredSuperAdminEmail);
  const session = identity.authorized ? await getActiveAdminSession(req, decoded.uid, false) : null;
  const freshGoogle = isFreshGoogleAuth(decoded);

  return {
    authMode: "google_only" as const,
    identityAuthorized: identity.authorized,
    identitySource: identity.source,
    customClaimPresent: identity.claimsPresent,
    freshGoogleAuth: freshGoogle,
    googleReauthFresh: freshGoogle,
    pinRequired: false,
    pinConfigured: false,
    totpEnabled: false,
    recoveryCodesRemaining: 0,
    passkeyCount: 0,
    mfaEnrolled: false,
    trustedDeviceActive: false,
    trustedDeviceLabel: null,
    mfaRequiredForThisLogin: false,
    sessionVerified: Boolean(session),
    sessionId: session?.id || null,
    sessionExpiresAt: session?.expiresAt || null,
    csrfToken: session?.csrfToken || null,
    stepUpFresh: Boolean(freshGoogle || (session ? isSessionStepUpFresh(session) : false)),
    authMethod: session?.authMethod || null,
  };
}

export async function getDevicesAndSessionsSnapshot(currentSessionId?: string | null) {
  const now = Date.now();
  const [allSessions, allDevices, core] = await Promise.all([
    getStorage().listSessions(),
    getStorage().listTrustedDevices(),
    getStorage().getCore(),
  ]);

  const activeSessions = allSessions
    .filter((s) => !s.revoked && Date.parse(s.expiresAt) > now && Date.parse(s.absoluteExpiresAt) > now)
    .map((s) => ({
      id: s.id,
      userAgentSummary: s.userAgentSummary,
      ipMasked: s.ipMasked,
      authMethod: s.authMethod,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      expiresAt: s.expiresAt,
      isCurrent: s.id === currentSessionId,
    }));

  const trustedDevices = allDevices
    .filter((d) => !d.revoked && Date.parse(d.expiresAt) > now)
    .map((d) => ({
      id: d.id,
      label: d.label,
      userAgentSummary: d.userAgentSummary,
      createdAt: d.createdAt,
      lastUsedAt: d.lastUsedAt,
      expiresAt: d.expiresAt,
    }));

  const passkeys = core.passkeys.map(({ publicKeyPem: _omit, ...safe }) => safe);
  return { activeSessions, trustedDevices, passkeys };
}

// ============================================================================
// RATE LIMITING (IN-MEMORY FOR GENERAL APIS, FIRESTORE-BACKED FOR ADMIN AUTH)
// ============================================================================

const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function checkRateLimit(
  bucketKey: string,
  maxRequests: number,
  windowMs: number,
): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets.entries()) {
      if (v.resetAt <= now) rateBuckets.delete(k);
    }
  }
  const entry = rateBuckets.get(bucketKey);
  if (!entry || entry.resetAt <= now) {
    rateBuckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (entry.count >= maxRequests) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  entry.count += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

/**
 * Shared Firestore-backed rate limit check for sensitive Super Admin PIN/MFA endpoints
 * so limits hold consistently across all Vercel serverless instances.
 */
export async function checkAdminAuthRateLimitAsync(
  bucketKey: string,
  maxRequests: number,
  windowMs: number,
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const bucketHash = `rl_${sha256Hex(bucketKey).slice(0, 40)}`;
  return getStorage().checkAndIncrementRateLimit(bucketHash, maxRequests, windowMs);
}
