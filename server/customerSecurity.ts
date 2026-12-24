import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDurableFirestoreReady, loadDurableStoreSnapshot, registerDurableHydrator, scheduleDurableStoreSave } from "./firebaseDurable.ts";
import { isEphemeralTmpAllowed } from "./durableCoordinator.ts";
import type { Request, Response } from "express";
import type { DecodedIdToken } from "firebase-admin/auth";
import {
  clearHardenedCookie,
  getExpectedRequestHost,
  maskClientIp,
  parseCookies,
  setHardenedCookie,
  summarizeUserAgent,
} from "./adminSecurity.ts";
import { addOrSyncAdminNotification } from "./assistant.ts";

// Strictly separated from Super Admin security constants & storage!
export const CUSTOMER_SESSION_COOKIE = "ogs_cust_sid";
export const CUSTOMER_DEVICE_COOKIE = "ogs_cust_device";
export const CUSTOMER_CSRF_HEADER = "x-ogs-cust-csrf";

const STORE_FILE = path.join(os.tmpdir(), "ogs-market-customer-security-v1.json");
const SESSION_IDLE_MS = 4 * 60 * 60 * 1000; // 4 hours sliding idle
const SESSION_MAX_MS = 24 * 60 * 60 * 1000; // 24 hours absolute
const DEVICE_COOKIE_MAX_AGE_SEC = 365 * 24 * 60 * 60; // 1 year installation ID
const FRESH_AUTH_WINDOW_SEC = 5 * 60; // 5 minutes for sensitive actions / PIN reset
const MAX_AUDIT_EVENTS = 400;

const WEAK_CUSTOMER_PINS = new Set([
  "0000", "1111", "2222", "3333", "4444", "5555", "6666", "7777", "8888", "9999",
  "1234", "4321", "1212", "2121", "0123", "3210", "1010", "2580", "1357", "2468",
  "1990", "2000", "2020", "2024", "2025", "2026", "6969",
]);

interface ScryptPinVerifier {
  algo: "scrypt-v1";
  saltHex: string;
  hashHex: string;
  n: number;
  r: number;
  p: number;
  createdAt: string;
}

interface PinLockState {
  failedAttempts: number;
  lockedUntilMs?: number;
  lastFailedAt?: string;
}

export interface CustomerDeviceRecord {
  deviceId: string;
  tokenHash: string;
  uid: string;
  email: string;
  label: string;
  userAgentSummary: string;
  ipMasked: string;
  registeredAt: string;
  lastSeenAt: string;
  revoked: boolean;
}

export interface CustomerSessionRecord {
  id: string;
  tokenHash: string;
  csrfToken: string;
  uid: string;
  email: string;
  deviceId: string;
  userAgentSummary: string;
  ipMasked: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  absoluteExpiresAt: string;
  pinVerifiedAt?: string;
  revoked: boolean;
  revokedReason?: string;
}

interface CustomerAccountSecurity {
  uid: string;
  email: string;
  pinVerifier?: ScryptPinVerifier;
  pinLock: PinLockState;
  phoneE164?: string;
  phoneVerified: boolean;
  phoneUpdatedAt?: string;
  tokensRevokedAtEpochSec?: number;
  lastPasswordResetAt?: string;
  updatedAt: string;
}

interface PhoneReservation {
  phoneHash: string;
  uid: string;
  verified: boolean;
  maskedPhone: string;
  reservedAt: string;
  updatedAt: string;
}

interface BrowserBinding {
  tokenHash: string;
  primaryUid: string;
  linkedUids: string[];
  suspiciousCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface RecoveryRequestRecord {
  id: string;
  createdAt: string;
  type: "lost_phone" | "device_replacement" | "compromise";
  emailMasked: string;
  emailHash: string;
  uid?: string;
  note: string;
  ipMasked: string;
  status: "pending_review" | "resolved";
}

export interface CustomerSecurityAuditEvent {
  id: string;
  timestamp: string;
  uid?: string;
  eventType: string;
  severity: "info" | "warning" | "high" | "critical";
  ipMasked: string;
  detail: string;
}

interface CustomerSecurityStore {
  version: 1;
  accounts: Record<string, CustomerAccountSecurity>;
  phoneRegistry: Record<string, PhoneReservation>;
  browserBindings: Record<string, BrowserBinding>;
  devices: CustomerDeviceRecord[];
  sessions: CustomerSessionRecord[];
  recoveryRequests: RecoveryRequestRecord[];
  auditEvents: CustomerSecurityAuditEvent[];
}

const EPHEMERAL_CUSTOMER_PEPPER = crypto.randomBytes(32);

function getCustomerPepper(): Buffer {
  const envPepper = (process.env.CUSTOMER_PIN_PEPPER || "").trim();
  if (envPepper.length >= 16 && !envPepper.startsWith("MY_")) {
    return crypto.createHash("sha256").update(envPepper).digest();
  }
  const saJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
  if (saJson.length >= 32 && !saJson.startsWith("MY_")) {
    return crypto.createHash("sha256").update(`ogs-customer-pepper:${saJson}`).digest();
  }
  if (process.env.NODE_ENV === "production" || process.env.VERCEL) {
    throw new Error("CUSTOMER_PIN_PEPPER is required in production.");
  }
  return EPHEMERAL_CUSTOMER_PEPPER;
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function hashPhoneKey(e164: string): string {
  return crypto
    .createHmac("sha256", getCustomerPepper())
    .update(`phone:${e164.trim()}`)
    .digest("hex");
}

function hashEmailForLog(email: string): string {
  return sha256Hex(`email:${email.trim().toLowerCase()}`).slice(0, 16);
}

function maskEmail(email: string): string {
  const clean = email.trim();
  const [local, domain] = clean.split("@");
  if (!local || !domain) return "***";
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

function maskPhone(e164: string): string {
  const clean = e164.trim();
  if (clean.length <= 6) return "****";
  return `${clean.slice(0, 4)}****${clean.slice(-3)}`;
}

function defaultStore(): CustomerSecurityStore {
  return {
    version: 1,
    accounts: {},
    phoneRegistry: {},
    browserBindings: {},
    devices: [],
    sessions: [],
    recoveryRequests: [],
    auditEvents: [],
  };
}

function loadStore(): CustomerSecurityStore {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8")) as Partial<CustomerSecurityStore>;
      if (parsed && parsed.version === 1) {
        return {
          version: 1,
          accounts: parsed.accounts && typeof parsed.accounts === "object" ? parsed.accounts : {},
          phoneRegistry: parsed.phoneRegistry && typeof parsed.phoneRegistry === "object" ? parsed.phoneRegistry : {},
          browserBindings: parsed.browserBindings && typeof parsed.browserBindings === "object" ? parsed.browserBindings : {},
          devices: Array.isArray(parsed.devices) ? parsed.devices : [],
          sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
          recoveryRequests: Array.isArray(parsed.recoveryRequests) ? parsed.recoveryRequests : [],
          auditEvents: Array.isArray(parsed.auditEvents) ? parsed.auditEvents : [],
        };
      }
    }
  } catch {
    // Fallback to clean store
  }
  return defaultStore();
}

const custStore: CustomerSecurityStore = loadStore();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<CustomerSecurityStore>>("customer_security");
  if (!snap || typeof snap !== "object") return;
  Object.assign(custStore, snap);
});

function saveStore() {
  try {
    // Prune stale sessions
    const cutoff = Date.now() - 48 * 60 * 60 * 1000;
    custStore.sessions = custStore.sessions.filter((s) => {
      const absMs = Date.parse(s.absoluteExpiresAt);
      return Number.isFinite(absMs) && absMs > cutoff;
    });
    custStore.auditEvents = custStore.auditEvents.slice(0, MAX_AUDIT_EVENTS);
    custStore.recoveryRequests = custStore.recoveryRequests.slice(0, 200);
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("customer_security", custStore);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[customerSecurity] Refusing ephemeral /tmp write in production because durable Firestore is unavailable.");
      return;
    }
    fs.writeFileSync(STORE_FILE, JSON.stringify(custStore, null, 2), { mode: 0o600 });
  } catch {
    // Best-effort temp persistence only in local non-production sandbox
  }
}

function getOrCreateAccount(uid: string, email: string): CustomerAccountSecurity {
  const existing = custStore.accounts[uid];
  if (existing) {
    if (email && existing.email !== email.toLowerCase()) {
      existing.email = email.toLowerCase();
    }
    return existing;
  }
  const created: CustomerAccountSecurity = {
    uid,
    email: (email || "").toLowerCase(),
    pinLock: { failedAttempts: 0 },
    phoneVerified: false,
    updatedAt: new Date().toISOString(),
  };
  custStore.accounts[uid] = created;
  return created;
}

export function recordCustomerSecurityEvent(params: {
  uid?: string;
  eventType: string;
  severity: CustomerSecurityAuditEvent["severity"];
  req?: Request;
  detail: string;
  notifyAdmin?: boolean;
  adminTitle?: string;
}) {
  const event: CustomerSecurityAuditEvent = {
    id: `CSE-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex")}`,
    timestamp: new Date().toISOString(),
    uid: params.uid,
    eventType: params.eventType,
    severity: params.severity,
    ipMasked: params.req ? maskClientIp(params.req) : "server",
    detail: params.detail.slice(0, 360),
  };
  custStore.auditEvents.unshift(event);
  saveStore();

  if (params.notifyAdmin && (params.severity === "high" || params.severity === "critical" || params.severity === "warning")) {
    try {
      addOrSyncAdminNotification({
        sourceKey: `CUST-SEC-${params.eventType}-${event.id}`,
        title: params.adminTitle || `Customer Security Event: ${params.eventType}`,
        message: event.detail,
        severity: params.severity === "critical" ? "critical" : params.severity === "high" ? "high" : "warning",
        category: "security",
      });
    } catch {
      // Never block auth flow on notification bus
    }
  }
}

export function getCustomerSecurityAuditEvents(limit = 50): CustomerSecurityAuditEvent[] {
  return custStore.auditEvents.slice(0, Math.min(200, Math.max(1, limit)));
}

export function isFreshCustomerAuth(decoded: DecodedIdToken): boolean {
  const authTime = Number(decoded.auth_time || 0);
  if (!authTime) return false;
  return Math.floor(Date.now() / 1000) - authTime <= FRESH_AUTH_WINDOW_SEC;
}

export function isCustomerTokenRevoked(decoded: DecodedIdToken): boolean {
  const acct = custStore.accounts[decoded.uid];
  if (!acct?.tokensRevokedAtEpochSec) return false;
  const authTime = Number(decoded.auth_time || 0);
  return authTime < acct.tokensRevokedAtEpochSec;
}

export function validateCustomerCsrf(req: Request, session?: CustomerSessionRecord | null): boolean {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;

  const expectedHost = getExpectedRequestHost(req);
  const originHeader = String(req.headers.origin || "").trim();
  const refererHeader = String(req.headers.referer || "").trim();

  if (originHeader) {
    try {
      if (new URL(originHeader).host.toLowerCase() !== expectedHost) return false;
    } catch {
      return false;
    }
  } else if (refererHeader) {
    try {
      if (new URL(refererHeader).host.toLowerCase() !== expectedHost) return false;
    } catch {
      return false;
    }
  }

  const csrfHeader = String(req.headers[CUSTOMER_CSRF_HEADER] || "").trim();
  if (session && csrfHeader) {
    if (csrfHeader.length !== session.csrfToken.length) return false;
    try {
      return crypto.timingSafeEqual(Buffer.from(csrfHeader), Buffer.from(session.csrfToken));
    } catch {
      return false;
    }
  }

  const xrw = String(req.headers["x-requested-with"] || "").trim();
  if (xrw === "OGSMarket" || xrw === "XMLHttpRequest") return true;
  if (!originHeader && /^Bearer\s+/i.test(String(req.headers.authorization || ""))) return true;
  return false;
}

// ============================================================================
// CUSTOMER 4-DIGIT SECURITY PIN (DISTINCT FROM SUPER ADMIN PIN)
// ============================================================================

function deriveCustomerPinVerifier(pin: string): ScryptPinVerifier {
  const salt = crypto.randomBytes(16);
  const peppered = crypto.createHmac("sha256", getCustomerPepper()).update(pin).digest();
  const derived = crypto.scryptSync(peppered, salt, 32, { N: 16384, r: 8, p: 1 });
  return {
    algo: "scrypt-v1",
    saltHex: salt.toString("hex"),
    hashHex: derived.toString("hex"),
    n: 16384,
    r: 8,
    p: 1,
    createdAt: new Date().toISOString(),
  };
}

function compareCustomerPin(pin: string, verifier: ScryptPinVerifier): boolean {
  try {
    const salt = Buffer.from(verifier.saltHex, "hex");
    const expected = Buffer.from(verifier.hashHex, "hex");
    const peppered = crypto.createHmac("sha256", getCustomerPepper()).update(pin).digest();
    const derived = crypto.scryptSync(peppered, salt, expected.length, {
      N: verifier.n,
      r: verifier.r,
      p: verifier.p,
    });
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function validateNewCustomerPin(pin: string): { ok: true; pin: string } | { ok: false; error: string } {
  const clean = String(pin || "").trim();
  if (!/^\d{4}$/.test(clean)) {
    return { ok: false, error: "Your security PIN must be exactly 4 numeric digits." };
  }
  if (WEAK_CUSTOMER_PINS.has(clean)) {
    return { ok: false, error: "Choose a stronger 4-digit PIN (avoid sequential or repeated digits like 1234 or 0000)." };
  }
  return { ok: true, pin: clean };
}

export function getCustomerPinLockout(uid: string): {
  locked: boolean;
  retryAfterSeconds: number;
  failedAttempts: number;
} {
  const acct = custStore.accounts[uid];
  const lock = acct?.pinLock || { failedAttempts: 0 };
  const now = Date.now();
  if (lock.lockedUntilMs && lock.lockedUntilMs > now) {
    return {
      locked: true,
      retryAfterSeconds: Math.ceil((lock.lockedUntilMs - now) / 1000),
      failedAttempts: lock.failedAttempts,
    };
  }
  return { locked: false, retryAfterSeconds: 0, failedAttempts: lock.failedAttempts };
}

function registerPinFailure(uid: string, req: Request): { retryAfterSeconds: number; failedAttempts: number } {
  const acct = custStore.accounts[uid];
  if (!acct) return { retryAfterSeconds: 0, failedAttempts: 0 };
  const nextCount = (acct.pinLock.failedAttempts || 0) + 1;
  let delaySec = 0;
  if (nextCount >= 10) delaySec = 60 * 60;
  else if (nextCount >= 8) delaySec = 15 * 60;
  else if (nextCount >= 5) delaySec = 2 * 60;
  else if (nextCount === 4) delaySec = 30;
  else if (nextCount === 3) delaySec = 10;

  acct.pinLock = {
    failedAttempts: nextCount,
    lastFailedAt: new Date().toISOString(),
    lockedUntilMs: delaySec > 0 ? Date.now() + delaySec * 1000 : undefined,
  };
  acct.updatedAt = new Date().toISOString();
  saveStore();

  if (nextCount === 5 || nextCount >= 8) {
    recordCustomerSecurityEvent({
      uid,
      eventType: "customer_pin_lockout",
      severity: nextCount >= 8 ? "high" : "warning",
      req,
      detail: `Customer account experienced ${nextCount} failed PIN attempts. Locked for ${delaySec}s.`,
      notifyAdmin: nextCount >= 8,
      adminTitle: "Repeated Failed Customer PIN Attempts",
    });
  } else {
    recordCustomerSecurityEvent({
      uid,
      eventType: "customer_pin_failed",
      severity: "info",
      req,
      detail: `Incorrect customer PIN attempt #${nextCount}.`,
    });
  }

  return { retryAfterSeconds: delaySec, failedAttempts: nextCount };
}

export function setupCustomerPin(params: {
  decoded: DecodedIdToken;
  pin: string;
  confirmPin: string;
  req: Request;
}): { ok: boolean; statusCode: number; error?: string; code?: string } {
  if (!params.decoded.email_verified) {
    return {
      ok: false,
      statusCode: 403,
      code: "EMAIL_NOT_VERIFIED",
      error: "Please verify your email address before setting a security PIN.",
    };
  }
  if (!isFreshCustomerAuth(params.decoded)) {
    return {
      ok: false,
      statusCode: 403,
      code: "REAUTH_REQUIRED",
      error: "Please sign in again (within the last 5 minutes) to create your security PIN.",
    };
  }
  const acct = getOrCreateAccount(params.decoded.uid, params.decoded.email || "");
  if (acct.pinVerifier) {
    return {
      ok: false,
      statusCode: 409,
      error: "A security PIN is already set. Use Reset PIN to change it.",
    };
  }
  if (params.pin !== params.confirmPin) {
    return { ok: false, statusCode: 400, error: "PIN entries do not match." };
  }
  const check = validateNewCustomerPin(params.pin);
  if (!check.ok) {
    return { ok: false, statusCode: 400, error: check.error };
  }

  acct.pinVerifier = deriveCustomerPinVerifier(check.pin);
  acct.pinLock = { failedAttempts: 0 };
  acct.updatedAt = new Date().toISOString();
  saveStore();

  // Also mark active session as PIN verified immediately
  const activeSession = getActiveCustomerSession(params.req, params.decoded.uid, true);
  if (activeSession) {
    activeSession.pinVerifiedAt = new Date().toISOString();
    saveStore();
  }

  recordCustomerSecurityEvent({
    uid: params.decoded.uid,
    eventType: "customer_pin_created",
    severity: "info",
    req: params.req,
    detail: "Customer created a 4-digit security PIN (stored as salted peppered scrypt hash).",
  });
  return { ok: true, statusCode: 201 };
}

export function verifyCustomerPin(params: {
  decoded: DecodedIdToken;
  pin: string;
  req: Request;
}): { ok: boolean; statusCode: number; error?: string; code?: string; retryAfterSeconds?: number; failedAttempts?: number } {
  const acct = custStore.accounts[params.decoded.uid];
  if (!acct?.pinVerifier) {
    return { ok: false, statusCode: 400, error: "No customer security PIN is configured yet." };
  }
  const lockout = getCustomerPinLockout(params.decoded.uid);
  if (lockout.locked) {
    return {
      ok: false,
      statusCode: 429,
      code: "PIN_LOCKED",
      retryAfterSeconds: lockout.retryAfterSeconds,
      failedAttempts: lockout.failedAttempts,
      error: `Too many failed PIN attempts. Try again in ${lockout.retryAfterSeconds} seconds.`,
    };
  }
  const clean = String(params.pin || "").trim();
  if (!/^\d{4}$/.test(clean)) {
    return { ok: false, statusCode: 400, error: "Enter your 4-digit numeric PIN." };
  }
  const valid = compareCustomerPin(clean, acct.pinVerifier);
  if (!valid) {
    const fail = registerPinFailure(params.decoded.uid, params.req);
    return {
      ok: false,
      statusCode: fail.retryAfterSeconds > 0 ? 429 : 401,
      code: fail.retryAfterSeconds > 0 ? "PIN_LOCKED" : "INVALID_PIN",
      retryAfterSeconds: fail.retryAfterSeconds,
      failedAttempts: fail.failedAttempts,
      error: fail.retryAfterSeconds > 0
        ? `Incorrect PIN. Please wait ${fail.retryAfterSeconds} seconds before trying again.`
        : "Incorrect PIN. Please try again.",
    };
  }

  acct.pinLock = { failedAttempts: 0 };
  acct.updatedAt = new Date().toISOString();
  const session = getActiveCustomerSession(params.req, params.decoded.uid, true);
  if (session) {
    session.pinVerifiedAt = new Date().toISOString();
  }
  saveStore();
  return { ok: true, statusCode: 200 };
}

export function resetCustomerPin(params: {
  decoded: DecodedIdToken;
  newPin: string;
  confirmPin: string;
  req: Request;
}): { ok: boolean; statusCode: number; error?: string; code?: string } {
  if (!params.decoded.email_verified) {
    return {
      ok: false,
      statusCode: 403,
      code: "EMAIL_NOT_VERIFIED",
      error: "Please verify your email address before resetting your PIN.",
    };
  }
  if (!isFreshCustomerAuth(params.decoded)) {
    return {
      ok: false,
      statusCode: 403,
      code: "REAUTH_REQUIRED",
      error: "For your protection, sign in again (within 5 minutes) before resetting your PIN.",
    };
  }
  if (params.newPin !== params.confirmPin) {
    return { ok: false, statusCode: 400, error: "New PIN entries do not match." };
  }
  const check = validateNewCustomerPin(params.newPin);
  if (!check.ok) {
    return { ok: false, statusCode: 400, error: check.error };
  }
  const acct = getOrCreateAccount(params.decoded.uid, params.decoded.email || "");
  acct.pinVerifier = deriveCustomerPinVerifier(check.pin);
  acct.pinLock = { failedAttempts: 0 };
  acct.updatedAt = new Date().toISOString();
  const session = getActiveCustomerSession(params.req, params.decoded.uid, true);
  if (session) {
    session.pinVerifiedAt = new Date().toISOString();
  }
  saveStore();

  recordCustomerSecurityEvent({
    uid: params.decoded.uid,
    eventType: "customer_pin_reset",
    severity: "warning",
    req: params.req,
    detail: "Customer reset their 4-digit security PIN after fresh account verification.",
  });
  return { ok: true, statusCode: 200 };
}

// ============================================================================
// ATOMIC PHONE-NUMBER UNIQUENESS REGISTRY
// ============================================================================

export function reserveCustomerPhone(params: {
  decoded: DecodedIdToken;
  phoneE164: string;
  req: Request;
}): { ok: boolean; statusCode: number; verified: boolean; maskedPhone?: string; error?: string; code?: string } {
  const clean = String(params.phoneE164 || "").trim();
  if (!/^\+[1-9]\d{6,14}$/.test(clean)) {
    return { ok: false, statusCode: 400, verified: false, error: "Enter a valid international phone number in E.164 format." };
  }

  // Only treat phone as VERIFIED if Firebase Auth ID token actually asserts it!
  const tokenPhone = typeof params.decoded.phone_number === "string" ? params.decoded.phone_number.trim() : "";
  const isVerifiedByFirebase = Boolean(tokenPhone && tokenPhone === clean);

  const phoneHash = hashPhoneKey(clean);
  const existing = custStore.phoneRegistry[phoneHash];

  // Atomic check-and-reserve in single synchronous JS turn
  if (existing && existing.uid !== params.decoded.uid) {
    if (existing.verified || isVerifiedByFirebase) {
      recordCustomerSecurityEvent({
        uid: params.decoded.uid,
        eventType: "duplicate_phone_blocked",
        severity: "warning",
        req: params.req,
        detail: `Blocked attempt to register phone ${maskPhone(clean)} already claimed by another verified account.`,
        notifyAdmin: true,
        adminTitle: "Duplicate Phone Registration Attempt",
      });
      return {
        ok: false,
        statusCode: 409,
        verified: false,
        code: "PHONE_ALREADY_IN_USE",
        error: "This phone number is already linked to another OGS Market account. If you lost access to your previous account, use Account Recovery.",
      };
    }
    // If the existing claim is unverified and caller is also unverified, block duplicate registration softly
    return {
      ok: false,
      statusCode: 409,
      verified: false,
      code: "PHONE_ALREADY_RESERVED",
      error: "This phone number is already reserved by another account. Verify your own number or contact Customer Support for recovery.",
    };
  }

  const acct = getOrCreateAccount(params.decoded.uid, params.decoded.email || "");
  // Release old reservation for this UID if phone changed
  if (acct.phoneE164 && acct.phoneE164 !== clean) {
    const oldHash = hashPhoneKey(acct.phoneE164);
    if (custStore.phoneRegistry[oldHash]?.uid === params.decoded.uid) {
      delete custStore.phoneRegistry[oldHash];
    }
  }

  const nowIso = new Date().toISOString();
  custStore.phoneRegistry[phoneHash] = {
    phoneHash,
    uid: params.decoded.uid,
    verified: isVerifiedByFirebase || Boolean(existing?.verified && existing.uid === params.decoded.uid),
    maskedPhone: maskPhone(clean),
    reservedAt: existing?.reservedAt || nowIso,
    updatedAt: nowIso,
  };
  acct.phoneE164 = clean;
  acct.phoneVerified = custStore.phoneRegistry[phoneHash].verified;
  acct.phoneUpdatedAt = nowIso;
  acct.updatedAt = nowIso;
  saveStore();

  return {
    ok: true,
    statusCode: 200,
    verified: acct.phoneVerified,
    maskedPhone: maskPhone(clean),
  };
}

// ============================================================================
// DEVICE REGISTRATION, SINGLE-ACTIVE-SESSION POLICY & REVOCATION
// ============================================================================

function getOrIssueDeviceCookieToken(req: Request, res?: Response): { rawToken: string; tokenHash: string; isNew: boolean } {
  const cookies = parseCookies(req);
  const existing = (cookies[CUSTOMER_DEVICE_COOKIE] || "").trim();
  if (existing && existing.length >= 24) {
    return { rawToken: existing, tokenHash: sha256Hex(existing), isNew: false };
  }
  const fresh = crypto.randomBytes(32).toString("base64url");
  if (res) {
    setHardenedCookie(req, res, CUSTOMER_DEVICE_COOKIE, fresh, DEVICE_COOKIE_MAX_AGE_SEC);
  }
  return { rawToken: fresh, tokenHash: sha256Hex(fresh), isNew: true };
}

export function getActiveCustomerSession(req: Request, uid: string, autoRenew = true): CustomerSessionRecord | null {
  const cookies = parseCookies(req);
  const raw = (cookies[CUSTOMER_SESSION_COOKIE] || "").trim();
  if (!raw || raw.length < 24) return null;
  const hash = sha256Hex(raw);
  const now = Date.now();
  const session = custStore.sessions.find((s) => s.tokenHash === hash && s.uid === uid && !s.revoked);
  if (!session) return null;
  if (Date.parse(session.expiresAt) <= now || Date.parse(session.absoluteExpiresAt) <= now) {
    session.revoked = true;
    session.revokedReason = "expired";
    saveStore();
    return null;
  }
  if (autoRenew) {
    const newIdle = Math.min(now + SESSION_IDLE_MS, Date.parse(session.absoluteExpiresAt));
    session.lastSeenAt = new Date(now).toISOString();
    session.expiresAt = new Date(newIdle).toISOString();
    saveStore();
  }
  return session;
}

export function hasAnyExpiredCustomerSessionCookie(req: Request, uid: string): boolean {
  const cookies = parseCookies(req);
  const raw = (cookies[CUSTOMER_SESSION_COOKIE] || "").trim();
  if (!raw) return false;
  const hash = sha256Hex(raw);
  const match = custStore.sessions.find((s) => s.tokenHash === hash && s.uid === uid);
  return Boolean(match && (match.revokedReason === "expired" || match.revokedReason === "replaced_by_new_device" || match.revokedReason === "password_reset" || Date.parse(match.expiresAt) <= Date.now()));
}

function getOtherActiveSession(uid: string, currentDeviceTokenHash: string): CustomerSessionRecord | null {
  const now = Date.now();
  for (const s of custStore.sessions) {
    if (s.uid !== uid || s.revoked) continue;
    if (Date.parse(s.expiresAt) <= now || Date.parse(s.absoluteExpiresAt) <= now) continue;
    const dev = custStore.devices.find((d) => d.deviceId === s.deviceId);
    if (dev && dev.tokenHash === currentDeviceTokenHash && !dev.revoked) continue;
    return s;
  }
  return null;
}

export function registerOrRefreshCustomerSession(params: {
  req: Request;
  res: Response;
  decoded: DecodedIdToken;
  confirmReplaceDevice?: boolean;
  deviceLabel?: string;
}):
  | { ok: true; session: CustomerSessionRecord; device: CustomerDeviceRecord; replacedPrevious: boolean; singleAccountWarning: string | null }
  | { ok: false; statusCode: number; code: string; error: string; currentDevice?: { label: string; userAgentSummary: string; ipMasked: string; lastSeenAt: string } } {
  if (isCustomerTokenRevoked(params.decoded)) {
    return {
      ok: false,
      statusCode: 401,
      code: "TOKEN_REVOKED",
      error: "Your previous sign-in was revoked (for example after a password reset or security action). Please sign in again.",
    };
  }

  const acct = getOrCreateAccount(params.decoded.uid, params.decoded.email || "");
  const deviceCookie = getOrIssueDeviceCookieToken(params.req, params.res);

  // Soft single-account-per-browser-installation check (never permanently locks genuine users)
  let singleAccountWarning: string | null = null;
  const binding = custStore.browserBindings[deviceCookie.tokenHash];
  if (!binding) {
    custStore.browserBindings[deviceCookie.tokenHash] = {
      tokenHash: deviceCookie.tokenHash,
      primaryUid: params.decoded.uid,
      linkedUids: [params.decoded.uid],
      suspiciousCount: 0,
      firstSeenAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
    };
  } else {
    binding.lastSeenAt = new Date().toISOString();
    if (!binding.linkedUids.includes(params.decoded.uid)) {
      binding.linkedUids.push(params.decoded.uid);
      binding.suspiciousCount += 1;
      singleAccountWarning = "This browser installation is already linked to another OGS Market account. Switching accounts is logged for abuse prevention.";
      recordCustomerSecurityEvent({
        uid: params.decoded.uid,
        eventType: "multi_account_browser_detected",
        severity: binding.suspiciousCount >= 3 ? "high" : "warning",
        req: params.req,
        detail: `Browser installation used by ${binding.linkedUids.length} distinct customer accounts (suspicious count: ${binding.suspiciousCount}).`,
        notifyAdmin: binding.suspiciousCount >= 3,
        adminTitle: "Multiple Accounts Detected on One Browser",
      });
    }
  }

  // Check if customer already has an active session on a DIFFERENT device
  const otherSession = getOtherActiveSession(params.decoded.uid, deviceCookie.tokenHash);
  if (otherSession && !params.confirmReplaceDevice) {
    const otherDev = custStore.devices.find((d) => d.deviceId === otherSession.deviceId);
    return {
      ok: false,
      statusCode: 409,
      code: "DEVICE_REPLACEMENT_REQUIRED",
      error: "Your account is already active on another trusted device. Confirm to replace the previous session and sign in here.",
      currentDevice: {
        label: otherDev?.label || "Previous Device",
        userAgentSummary: otherSession.userAgentSummary,
        ipMasked: otherSession.ipMasked,
        lastSeenAt: otherSession.lastSeenAt,
      },
    };
  }

  let replacedPrevious = false;
  if (otherSession && params.confirmReplaceDevice) {
    for (const s of custStore.sessions) {
      if (s.uid === params.decoded.uid && !s.revoked) {
        const dev = custStore.devices.find((d) => d.deviceId === s.deviceId);
        if (!dev || dev.tokenHash !== deviceCookie.tokenHash) {
          s.revoked = true;
          s.revokedReason = "replaced_by_new_device";
          replacedPrevious = true;
        }
      }
    }
    for (const d of custStore.devices) {
      if (d.uid === params.decoded.uid && d.tokenHash !== deviceCookie.tokenHash && !d.revoked) {
        d.revoked = true;
      }
    }
    recordCustomerSecurityEvent({
      uid: params.decoded.uid,
      eventType: "device_session_replaced",
      severity: "warning",
      req: params.req,
      detail: `Customer replaced previous active device session with a new device (${summarizeUserAgent(params.req)}).`,
    });
  }

  // Register or reactivate current device record
  const nowIso = new Date().toISOString();
  let device = custStore.devices.find((d) => d.uid === params.decoded.uid && d.tokenHash === deviceCookie.tokenHash);
  if (!device) {
    const safeLabel = String(params.deviceLabel || "").trim().slice(0, 60) || summarizeUserAgent(params.req);
    device = {
      deviceId: `DEV-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex")}`,
      tokenHash: deviceCookie.tokenHash,
      uid: params.decoded.uid,
      email: acct.email,
      label: safeLabel,
      userAgentSummary: summarizeUserAgent(params.req),
      ipMasked: maskClientIp(params.req),
      registeredAt: nowIso,
      lastSeenAt: nowIso,
      revoked: false,
    };
    custStore.devices.unshift(device);
  } else {
    device.revoked = false;
    device.lastSeenAt = nowIso;
    device.ipMasked = maskClientIp(params.req);
    device.userAgentSummary = summarizeUserAgent(params.req);
    if (params.deviceLabel?.trim()) device.label = params.deviceLabel.trim().slice(0, 60);
  }

  // Return existing active session on this same device if still valid
  const existingSession = getActiveCustomerSession(params.req, params.decoded.uid, true);
  if (existingSession && existingSession.deviceId === device.deviceId) {
    saveStore();
    return { ok: true, session: existingSession, device, replacedPrevious, singleAccountWarning };
  }

  // Issue fresh HttpOnly customer session cookie
  const rawSid = crypto.randomBytes(32).toString("base64url");
  const csrfToken = crypto.randomBytes(24).toString("base64url");
  const nowMs = Date.now();
  const session: CustomerSessionRecord = {
    id: `CSES-${nowMs.toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex")}`,
    tokenHash: sha256Hex(rawSid),
    csrfToken,
    uid: params.decoded.uid,
    email: acct.email,
    deviceId: device.deviceId,
    userAgentSummary: summarizeUserAgent(params.req),
    ipMasked: maskClientIp(params.req),
    createdAt: nowIso,
    lastSeenAt: nowIso,
    expiresAt: new Date(nowMs + SESSION_IDLE_MS).toISOString(),
    absoluteExpiresAt: new Date(nowMs + SESSION_MAX_MS).toISOString(),
    revoked: false,
  };
  custStore.sessions.unshift(session);
  saveStore();

  setHardenedCookie(params.req, params.res, CUSTOMER_SESSION_COOKIE, rawSid, SESSION_MAX_MS / 1000);
  recordCustomerSecurityEvent({
    uid: params.decoded.uid,
    eventType: "customer_session_created",
    severity: "info",
    req: params.req,
    detail: `Verified customer session ${session.id} started on ${device.label}.`,
  });

  return { ok: true, session, device, replacedPrevious, singleAccountWarning };
}

export function logoutCustomerSession(req: Request, res: Response, uid?: string) {
  const cookies = parseCookies(req);
  const raw = (cookies[CUSTOMER_SESSION_COOKIE] || "").trim();
  if (raw) {
    const hash = sha256Hex(raw);
    const session = custStore.sessions.find((s) => s.tokenHash === hash && (!uid || s.uid === uid));
    if (session && !session.revoked) {
      session.revoked = true;
      session.revokedReason = "logout";
      saveStore();
      recordCustomerSecurityEvent({
        uid: session.uid,
        eventType: "customer_logout",
        severity: "info",
        req,
        detail: `Customer signed out cleanly from session ${session.id}.`,
      });
    }
  }
  clearHardenedCookie(req, res, CUSTOMER_SESSION_COOKIE);
}

export function revokeOtherCustomerSessions(req: Request, uid: string): number {
  const active = getActiveCustomerSession(req, uid, false);
  let revokedCount = 0;
  for (const s of custStore.sessions) {
    if (s.uid !== uid || s.revoked) continue;
    if (active && s.id === active.id) continue;
    s.revoked = true;
    s.revokedReason = "revoked_other_devices";
    revokedCount += 1;
  }
  for (const d of custStore.devices) {
    if (d.uid !== uid || d.revoked) continue;
    if (active && d.deviceId === active.deviceId) continue;
    d.revoked = true;
  }
  saveStore();
  recordCustomerSecurityEvent({
    uid,
    eventType: "customer_revoked_other_devices",
    severity: "warning",
    req,
    detail: `Customer revoked ${revokedCount} other active session(s)/device(s).`,
  });
  return revokedCount;
}

export function revokeAllCustomerSessionsAndTokens(params: {
  uid: string;
  email?: string;
  reason: string;
  req?: Request;
  res?: Response;
}) {
  const acct = getOrCreateAccount(params.uid, params.email || "");
  acct.tokensRevokedAtEpochSec = Math.floor(Date.now() / 1000) + 1;
  if (params.reason === "password_reset") {
    acct.lastPasswordResetAt = new Date().toISOString();
  }
  acct.updatedAt = new Date().toISOString();

  for (const s of custStore.sessions) {
    if (s.uid === params.uid && !s.revoked) {
      s.revoked = true;
      s.revokedReason = params.reason;
    }
  }
  for (const d of custStore.devices) {
    if (d.uid === params.uid && !d.revoked) {
      d.revoked = true;
    }
  }
  saveStore();

  if (params.req && params.res) {
    clearHardenedCookie(params.req, params.res, CUSTOMER_SESSION_COOKIE);
  }

  recordCustomerSecurityEvent({
    uid: params.uid,
    eventType: "customer_revoke_all",
    severity: "warning",
    req: params.req,
    detail: `All sessions revoked for customer account (${params.reason}).`,
  });
}

export function createRecoveryRequest(params: {
  type: RecoveryRequestRecord["type"];
  email: string;
  uid?: string;
  note: string;
  req: Request;
}): RecoveryRequestRecord {
  const rec: RecoveryRequestRecord = {
    id: `REC-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex")}`,
    createdAt: new Date().toISOString(),
    type: params.type,
    emailMasked: maskEmail(params.email),
    emailHash: hashEmailForLog(params.email),
    uid: params.uid,
    note: String(params.note || "").trim().slice(0, 500),
    ipMasked: maskClientIp(params.req),
    status: "pending_review",
  };
  custStore.recoveryRequests.unshift(rec);
  saveStore();

  recordCustomerSecurityEvent({
    uid: params.uid,
    eventType: `recovery_${params.type}`,
    severity: params.type === "compromise" ? "high" : "warning",
    req: params.req,
    detail: `Account recovery request ${rec.id} (${params.type}) submitted for ${rec.emailMasked}.`,
    notifyAdmin: true,
    adminTitle: params.type === "lost_phone" ? "Customer Lost-Phone Recovery Request" : "Customer Account Recovery Request",
  });
  return rec;
}

export function getCustomerSecuritySnapshot(req: Request, decoded: DecodedIdToken) {
  const acct = custStore.accounts[decoded.uid];
  const session = getActiveCustomerSession(req, decoded.uid, false);
  const cookies = parseCookies(req);
  const deviceRaw = (cookies[CUSTOMER_DEVICE_COOKIE] || "").trim();
  const deviceHash = deviceRaw ? sha256Hex(deviceRaw) : "";
  const activeDevice = session ? custStore.devices.find((d) => d.deviceId === session.deviceId) || null : null;
  const otherSession = deviceHash ? getOtherActiveSession(decoded.uid, deviceHash) : getOtherActiveSession(decoded.uid, "__none__");
  const otherDevice = otherSession ? custStore.devices.find((d) => d.deviceId === otherSession.deviceId) || null : null;
  const binding = deviceHash ? custStore.browserBindings[deviceHash] : null;
  const now = Date.now();
  const activeSessions = custStore.sessions
    .filter((s) => s.uid === decoded.uid && !s.revoked && Date.parse(s.expiresAt) > now)
    .map((s) => ({
      id: s.id,
      userAgentSummary: s.userAgentSummary,
      ipMasked: s.ipMasked,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      expiresAt: s.expiresAt,
      absoluteExpiresAt: s.absoluteExpiresAt,
      isCurrent: Boolean(session && s.id === session.id),
      pinVerified: Boolean(s.pinVerifiedAt),
    }));

  const tokenPhone = typeof decoded.phone_number === "string" && decoded.phone_number.trim() ? decoded.phone_number.trim() : "";

  return {
    uid: decoded.uid,
    emailVerified: Boolean(decoded.email_verified),
    phoneVerified: Boolean(acct?.phoneVerified || (tokenPhone && acct?.phoneE164 === tokenPhone)),
    phoneMasked: acct?.phoneE164 ? maskPhone(acct.phoneE164) : tokenPhone ? maskPhone(tokenPhone) : null,
    pinConfigured: Boolean(acct?.pinVerifier),
    pinVerified: Boolean(session?.pinVerifiedAt),
    pinLockout: getCustomerPinLockout(decoded.uid),
    recentAuth: isFreshCustomerAuth(decoded),
    tokenRevoked: isCustomerTokenRevoked(decoded),
    sessionActive: Boolean(session),
    sessionExpired: !session && hasAnyExpiredCustomerSessionCookie(req, decoded.uid),
    csrfToken: session?.csrfToken || null,
    sessionExpiresAt: session?.expiresAt || null,
    sessionAbsoluteExpiresAt: session?.absoluteExpiresAt || null,
    activeDevice: activeDevice
      ? {
          deviceId: activeDevice.deviceId,
          label: activeDevice.label,
          userAgentSummary: activeDevice.userAgentSummary,
          ipMasked: activeDevice.ipMasked,
          registeredAt: activeDevice.registeredAt,
          lastSeenAt: activeDevice.lastSeenAt,
        }
      : null,
    otherDeviceConflict: otherSession
      ? {
          label: otherDevice?.label || "Previous Device",
          userAgentSummary: otherSession.userAgentSummary,
          ipMasked: otherSession.ipMasked,
          lastSeenAt: otherSession.lastSeenAt,
        }
      : null,
    activeSessions,
    browserAccountCount: binding ? binding.linkedUids.length : 1,
    lastPasswordResetAt: acct?.lastPasswordResetAt || null,
  };
}
