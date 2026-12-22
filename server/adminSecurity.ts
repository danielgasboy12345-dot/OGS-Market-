import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDurableFirestoreReady, loadDurableStoreSnapshot, registerDurableHydrator, scheduleDurableStoreSave } from "./firebaseDurable.ts";
import type { Request, Response } from "express";
import type { DecodedIdToken } from "firebase-admin/auth";
import { addOrSyncAdminNotification } from "./assistant.ts";

// ============================================================================
// CONFIGURATION & EPHEMERAL KEY FALLBACKS (NO HARDCODED SECRETS)
// ============================================================================

const SECURITY_STORE_FILE = path.join(os.tmpdir(), "ogs-market-admin-security-v1.json");
const EPHEMERAL_PEPPER = crypto.randomBytes(32).toString("hex");
const EPHEMERAL_ENC_KEY = crypto.randomBytes(32);

export const ADMIN_SESSION_COOKIE = "ogs_admin_sid";
export const ADMIN_DEVICE_COOKIE = "ogs_admin_device";
export const ADMIN_CSRF_HEADER = "x-ogs-csrf";

const SESSION_IDLE_MS = 2 * 60 * 60 * 1000; // 2 hours sliding idle timeout
const SESSION_MAX_MS = 12 * 60 * 60 * 1000; // 12 hours absolute lifetime
const TRUSTED_DEVICE_MAX_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const STEP_UP_WINDOW_MS = 10 * 60 * 1000; // 10 minutes for high-risk actions
const FRESH_GOOGLE_AUTH_WINDOW_SEC = 5 * 60; // 5 minutes for PIN setup/reset
const CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes for WebAuthn challenges

const WEAK_PINS = new Set([
  "0000", "1111", "2222", "3333", "4444", "5555", "6666", "7777", "8888", "9999",
  "1234", "4321", "0123", "3210", "2580", "0852", "1212", "1122", "1004", "2000",
]);

function getPinPepper(): string {
  const configured = (process.env.ADMIN_PIN_PEPPER || "").trim();
  if (configured.length >= 16 && !configured.startsWith("MY_")) {
    return configured;
  }
  const serverSecret = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
  if (serverSecret.length >= 32 && !serverSecret.startsWith("MY_")) {
    return crypto.createHash("sha256").update(`ogs-pin-pepper:${serverSecret}`).digest("hex");
  }
  return EPHEMERAL_PEPPER;
}

function getEncryptionKey(): Buffer {
  const configured = (process.env.ADMIN_SECURITY_SECRET || process.env.ADMIN_PIN_PEPPER || "").trim();
  if (configured.length >= 16 && !configured.startsWith("MY_")) {
    return crypto.createHash("sha256").update(`ogs-enc:${configured}`).digest();
  }
  const serverSecret = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
  if (serverSecret.length >= 32 && !serverSecret.startsWith("MY_")) {
    return crypto.createHash("sha256").update(`ogs-enc-sa:${serverSecret}`).digest();
  }
  return EPHEMERAL_ENC_KEY;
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
  authMethod: "google_pin" | "google_pin_totp" | "google_pin_passkey" | "google_pin_recovery" | "google_pin_trusted_device";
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
  | "push_subscription_updated";
  severity: "info" | "warning" | "high" | "critical";
  actorEmail: string;
  ipMasked: string;
  detail: string;
}

interface StoredPinRateState {
  failedAttempts: number;
  lastFailedAt?: string;
  lockedUntil?: string;
  nextAllowedAt?: string;
}

interface PersistedAdminSecurityStore {
  version: 1;
  ownerUid?: string;
  ownerEmail?: string;
  pinVerifier?: ScryptVerifier;
  pinRate: StoredPinRateState;
  totpPending?: EncryptedSecret;
  totpEnabled: boolean;
  totpSecret?: EncryptedSecret;
  totpLastUsedStep?: number;
  recoveryCodeHashes: ScryptVerifier[];
  passkeys: AdminPasskeyRecord[];
  trustedDevices: AdminTrustedDeviceRecord[];
  sessions: AdminSessionRecord[];
  auditEvents: AdminSecurityAuditEvent[];
}

interface EphemeralChallenge {
  id: string;
  uid: string;
  purpose: "register" | "auth" | "step_up";
  challenge: string;
  rpId: string;
  origin: string;
  expiresAt: number;
}

const pendingChallenges = new Map<string, EphemeralChallenge>();

function defaultStore(): PersistedAdminSecurityStore {
  return {
    version: 1,
    pinRate: { failedAttempts: 0 },
    totpEnabled: false,
    recoveryCodeHashes: [],
    passkeys: [],
    trustedDevices: [],
    sessions: [],
    auditEvents: [],
  };
}

function loadStore(): PersistedAdminSecurityStore {
  try {
    if (fs.existsSync(SECURITY_STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SECURITY_STORE_FILE, "utf8")) as Partial<PersistedAdminSecurityStore>;
      return {
        ...defaultStore(),
        ...parsed,
        pinRate: parsed.pinRate || { failedAttempts: 0 },
        recoveryCodeHashes: Array.isArray(parsed.recoveryCodeHashes) ? parsed.recoveryCodeHashes : [],
        passkeys: Array.isArray(parsed.passkeys) ? parsed.passkeys : [],
        trustedDevices: Array.isArray(parsed.trustedDevices) ? parsed.trustedDevices : [],
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
        auditEvents: Array.isArray(parsed.auditEvents) ? parsed.auditEvents : [],
      };
    }
  } catch {
    // Fall back to fresh empty security store
  }
  return defaultStore();
}

const secStore: PersistedAdminSecurityStore = loadStore();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<PersistedAdminSecurityStore>>("admin_security");
  if (!snap || typeof snap !== "object") return;
  Object.assign(secStore, snap);
});

function saveStore() {
  try {
    if (secStore.auditEvents.length > 300) secStore.auditEvents.length = 300;
    if (secStore.sessions.length > 60) secStore.sessions.length = 60;
    if (secStore.trustedDevices.length > 40) secStore.trustedDevices.length = 40;
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("admin_security", secStore);
      return;
    }
    fs.writeFileSync(SECURITY_STORE_FILE, JSON.stringify(secStore, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
  } catch {
    // Best-effort tmp persistence only when FIREBASE_SERVICE_ACCOUNT_JSON is missing
  }
}

// ============================================================================
// CRYPTOGRAPHIC HELPERS
// ============================================================================

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function pepperSecretInput(raw: string): string {
  return crypto.createHmac("sha256", getPinPepper()).update(raw).digest("hex");
}

function pepperTag(): string {
  return crypto.createHash("sha256").update(getPinPepper()).digest("hex").slice(0, 10);
}

function deriveScryptVerifier(rawValue: string): ScryptVerifier {
  const saltHex = crypto.randomBytes(16).toString("hex");
  const peppered = pepperSecretInput(rawValue);
  const hashBuf = crypto.scryptSync(peppered, Buffer.from(saltHex, "hex"), 32, {
    N: 16384,
    r: 8,
    p: 1,
  });
  return {
    saltHex,
    hashHex: hashBuf.toString("hex"),
    pepperTag: pepperTag(),
    createdAt: new Date().toISOString(),
  };
}

function verifyScryptVerifier(rawValue: string, verifier: ScryptVerifier): boolean {
  try {
    const peppered = pepperSecretInput(rawValue);
    const derived = crypto.scryptSync(peppered, Buffer.from(verifier.saltHex, "hex"), 32, {
      N: 16384,
      r: 8,
      p: 1,
    });
    const expected = Buffer.from(verifier.hashHex, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function encryptSecret(plaintext: string): EncryptedSecret {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    ivHex: iv.toString("hex"),
    authTagHex: cipher.getAuthTag().toString("hex"),
    ciphertextHex: enc.toString("hex"),
  };
}

function decryptSecret(enc: EncryptedSecret): string | null {
  try {
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      getEncryptionKey(),
      Buffer.from(enc.ivHex, "hex"),
    );
    decipher.setAuthTag(Buffer.from(enc.authTagHex, "hex"));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(enc.ciphertextHex, "hex")),
      decipher.final(),
    ]);
    return dec.toString("utf8");
  } catch {
    return null;
  }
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

function verifyTotpCode(secretBase32: string, submittedCode: string, lastUsedStep?: number): {
  valid: boolean;
  step?: number;
} {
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
  // Cloud Run & preview iframes terminate TLS upstream even if req.protocol looks like http
  if (!host.startsWith("127.0.0.1") && !host.startsWith("localhost")) return true;
  return false;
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
    parts.push("Secure", "SameSite=None", "Partitioned");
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
  const raw = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown")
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

  // 1. If a custom anti-CSRF header is provided for a session, it MUST match (fail closed on mismatch)
  const csrfHeader = String(req.headers[ADMIN_CSRF_HEADER] || "").trim();
  if (session && csrfHeader) {
    if (csrfHeader.length !== session.csrfToken.length) {
      return false;
    }
    try {
      if (crypto.timingSafeEqual(Buffer.from(csrfHeader), Buffer.from(session.csrfToken))) {
        // Still verify Origin/Referer if present to defend against DNS rebinding / subdomain attacks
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

  // 2. Check Origin / Referer matches Host / X-Forwarded-Host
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

  // Non-browser Authorization: Bearer calls (no cookie-only mutation) are allowed if no mismatched Origin
  const authHeader = String(req.headers.authorization || "");
  if (!originHeader && /^Bearer\s+/i.test(authHeader)) {
    return true;
  }

  return false;
}

// ============================================================================
// AUDIT LOGGING & ALERTING
// ============================================================================

export function recordSecurityAudit(params: {
  eventType: AdminSecurityAuditEvent["eventType"];
  severity: AdminSecurityAuditEvent["severity"];
  actorEmail: string;
  req?: Request;
  detail: string;
  alertAdminCentre?: boolean;
}) {
  const event: AdminSecurityAuditEvent = {
    id: `SEC-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex")}`,
    timestamp: new Date().toISOString(),
    eventType: params.eventType,
    severity: params.severity,
    actorEmail: (params.actorEmail || "unknown").slice(0, 140),
    ipMasked: params.req ? maskClientIp(params.req) : "server",
    detail: params.detail.slice(0, 280),
  };
  secStore.auditEvents.unshift(event);
  saveStore();

  if (params.alertAdminCentre || params.severity === "high" || params.severity === "critical") {
    addOrSyncAdminNotification({
      sourceKey: `security:${event.id}`,
      severity: event.severity,
      category: "security",
      title: `Admin Security: ${event.eventType.replace(/_/g, " ")}`,
      message: `${event.detail} (Actor: ${event.actorEmail}, IP: ${event.ipMasked})`,
    });
  }
}

export function getAdminSecurityAuditEvents(limit = 60): AdminSecurityAuditEvent[] {
  return secStore.auditEvents.slice(0, limit);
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
  const hasSuperClaim =
    decoded.superAdmin === true ||
    decoded.role === "super_admin";

  if (!emailVerified) {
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
// PIN RATE LIMITING, SETUP, VERIFICATION & RESET
// ============================================================================

export function isPinConfigured(): boolean {
  return Boolean(secStore.pinVerifier);
}

export function isTotpEnabled(): boolean {
  return Boolean(secStore.totpEnabled && secStore.totpSecret);
}

export function getPinLockoutStatus(): {
  locked: boolean;
  retryAfterSeconds: number;
  failedAttempts: number;
} {
  const now = Date.now();
  const lockedUntilMs = secStore.pinRate.lockedUntil ? Date.parse(secStore.pinRate.lockedUntil) : 0;
  const nextAllowedMs = secStore.pinRate.nextAllowedAt ? Date.parse(secStore.pinRate.nextAllowedAt) : 0;
  const blockUntil = Math.max(lockedUntilMs, nextAllowedMs);
  if (blockUntil > now) {
    return {
      locked: true,
      retryAfterSeconds: Math.ceil((blockUntil - now) / 1000),
      failedAttempts: secStore.pinRate.failedAttempts,
    };
  }
  return {
    locked: false,
    retryAfterSeconds: 0,
    failedAttempts: secStore.pinRate.failedAttempts,
  };
}

function registerPinFailure(actorEmail: string, req: Request): {
  retryAfterSeconds: number;
  lockedOut: boolean;
  failedAttempts: number;
} {
  secStore.pinRate.failedAttempts += 1;
  const n = secStore.pinRate.failedAttempts;
  const now = Date.now();
  secStore.pinRate.lastFailedAt = new Date(now).toISOString();

  let delaySec = 0;
  let lockedOut = false;

  if (n >= 10) {
    delaySec = 60 * 60; // 60 min lockout
    lockedOut = true;
    secStore.pinRate.lockedUntil = new Date(now + delaySec * 1000).toISOString();
  } else if (n >= 8) {
    delaySec = 15 * 60; // 15 min lockout
    lockedOut = true;
    secStore.pinRate.lockedUntil = new Date(now + delaySec * 1000).toISOString();
  } else if (n >= 5) {
    delaySec = 2 * 60; // 2 min lockout
    lockedOut = true;
    secStore.pinRate.lockedUntil = new Date(now + delaySec * 1000).toISOString();
  } else if (n >= 3) {
    delaySec = Math.pow(2, n - 2) * 5; // 10s, 20s escalating backoff
    secStore.pinRate.nextAllowedAt = new Date(now + delaySec * 1000).toISOString();
  }

  saveStore();

  recordSecurityAudit({
    eventType: lockedOut ? "pin_locked_out" : "pin_failed",
    severity: lockedOut ? "critical" : n >= 3 ? "high" : "warning",
    actorEmail,
    req,
    detail: lockedOut
      ? `Super Admin PIN locked out for ${delaySec}s after ${n} consecutive failed attempts.`
      : `Failed Super Admin PIN attempt #${n}${delaySec > 0 ? ` (next attempt delayed ${delaySec}s)` : ""}.`,
    alertAdminCentre: n >= 3 || lockedOut,
  });

  return { retryAfterSeconds: delaySec, lockedOut, failedAttempts: n };
}

function clearPinFailures() {
  secStore.pinRate = { failedAttempts: 0 };
  saveStore();
}

export function validateNewFourDigitPin(pin: string): { ok: true; pin: string } | { ok: false; error: string } {
  const clean = String(pin || "").trim();
  if (!/^\d{4}$/.test(clean)) {
    return { ok: false, error: "PIN must be exactly 4 numeric digits (0-9)." };
  }
  if (WEAK_PINS.has(clean)) {
    return { ok: false, error: "Please choose a stronger 4-digit PIN (avoid repeated or sequential digits like 0000 or 1234)." };
  }
  return { ok: true, pin: clean };
}

export function setupInitialAdminPin(params: {
  pin: string;
  confirmPin: string;
  decoded: DecodedIdToken;
  req: Request;
}): { ok: boolean; statusCode: number; error?: string } {
  if (secStore.pinVerifier) {
    return {
      ok: false,
      statusCode: 409,
      error: "A Super Admin PIN is already configured. Use the secure PIN Reset flow to change it.",
    };
  }
  if (!isFreshGoogleAuth(params.decoded)) {
    return {
      ok: false,
      statusCode: 403,
      code: "REAUTH_REQUIRED",
      error: "Fresh Google authentication (within 5 minutes) is required to create your Super Admin PIN.",
    } as { ok: boolean; statusCode: number; error?: string };
  }
  if (params.pin !== params.confirmPin) {
    return { ok: false, statusCode: 400, error: "PIN confirmation does not match." };
  }
  const check = validateNewFourDigitPin(params.pin);
  if (!check.ok) {
    return { ok: false, statusCode: 400, error: check.error };
  }

  secStore.ownerUid = params.decoded.uid;
  secStore.ownerEmail = (params.decoded.email || "").toLowerCase();
  secStore.pinVerifier = deriveScryptVerifier(check.pin);
  clearPinFailures();
  saveStore();

  recordSecurityAudit({
    eventType: "pin_created",
    severity: "info",
    actorEmail: params.decoded.email || "super-admin",
    req: params.req,
    detail: "Private 4-digit Super Admin PIN created (stored solely as a peppered scrypt verifier).",
  });

  return { ok: true, statusCode: 201 };
}

export function verifyAdminPinAttempt(params: {
  pin: string;
  decoded: DecodedIdToken;
  req: Request;
}): {
  ok: boolean;
  statusCode: number;
  error?: string;
  retryAfterSeconds?: number;
  failedAttempts?: number;
} {
  if (!secStore.pinVerifier) {
    return {
      ok: false,
      statusCode: 409,
      error: "Super Admin PIN has not been set up yet. Complete initial PIN setup first.",
    };
  }

  const lock = getPinLockoutStatus();
  if (lock.locked) {
    return {
      ok: false,
      statusCode: 429,
      retryAfterSeconds: lock.retryAfterSeconds,
      failedAttempts: lock.failedAttempts,
      error: `Too many failed PIN attempts. Please wait ${lock.retryAfterSeconds} second(s) before trying again.`,
    };
  }

  const clean = String(params.pin || "").trim();
  if (!/^\d{4}$/.test(clean)) {
    return { ok: false, statusCode: 400, error: "Enter your 4-digit numeric PIN." };
  }

  const match = verifyScryptVerifier(clean, secStore.pinVerifier);
  if (!match) {
    const fail = registerPinFailure(params.decoded.email || "super-admin", params.req);
    return {
      ok: false,
      statusCode: fail.lockedOut ? 429 : 401,
      retryAfterSeconds: fail.retryAfterSeconds,
      failedAttempts: fail.failedAttempts,
      error: fail.lockedOut
        ? `Account temporarily locked for ${fail.retryAfterSeconds} seconds due to repeated failed PIN attempts.`
        : fail.retryAfterSeconds > 0
          ? `Incorrect PIN. Attempt ${fail.failedAttempts}. Wait ${fail.retryAfterSeconds} seconds before retrying.`
          : `Incorrect PIN (attempt ${fail.failedAttempts}).`,
    };
  }

  clearPinFailures();
  recordSecurityAudit({
    eventType: "pin_verified",
    severity: "info",
    actorEmail: params.decoded.email || "super-admin",
    req: params.req,
    detail: "4-digit Super Admin PIN verified server-side.",
  });

  return { ok: true, statusCode: 200 };
}

export function resetAdminPin(params: {
  newPin: string;
  confirmPin: string;
  decoded: DecodedIdToken;
  req: Request;
  strongFactorVerified: boolean;
}): { ok: boolean; statusCode: number; error?: string; code?: string } {
  if (!isFreshGoogleAuth(params.decoded)) {
    return {
      ok: false,
      statusCode: 403,
      code: "REAUTH_REQUIRED",
      error: "PIN reset requires fresh Google sign-in completed within the last 5 minutes.",
    };
  }
  if (isTotpEnabled() || secStore.passkeys.length > 0) {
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

  secStore.pinVerifier = deriveScryptVerifier(check.pin);
  secStore.ownerUid = params.decoded.uid;
  secStore.ownerEmail = (params.decoded.email || "").toLowerCase();
  clearPinFailures();
  // Invalidate all existing sessions on PIN reset
  revokeAllAdminSessions("PIN reset completed", params.decoded.email || "super-admin", params.req);
  saveStore();

  recordSecurityAudit({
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

export function startTotpEnrollment(email: string): {
  secretBase32: string;
  otpauthUri: string;
  issuer: string;
} {
  const secretBytes = crypto.randomBytes(20);
  const secretBase32 = base32Encode(secretBytes);
  secStore.totpPending = encryptSecret(secretBase32);
  saveStore();
  const issuer = "OGS Market Admin";
  const otpauthUri = `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}?secret=${secretBase32}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;
  return { secretBase32, otpauthUri, issuer };
}

export function confirmTotpEnrollment(params: {
  code: string;
  actorEmail: string;
  req: Request;
}): { ok: boolean; statusCode: number; recoveryCodes?: string[]; error?: string } {
  if (!secStore.totpPending) {
    return { ok: false, statusCode: 400, error: "Start Authenticator App setup first." };
  }
  const secretBase32 = decryptSecret(secStore.totpPending);
  if (!secretBase32) {
    return { ok: false, statusCode: 500, error: "Pending authenticator secret could not be decrypted. Restart setup." };
  }
  const check = verifyTotpCode(secretBase32, params.code);
  if (!check.valid) {
    return { ok: false, statusCode: 400, error: "Invalid 6-digit authenticator code. Check your app clock and try again." };
  }

  // Generate 8 one-time recovery codes (returned ONCE, stored solely as scrypt verifiers)
  const recoveryCodes: string[] = [];
  const hashes: ScryptVerifier[] = [];
  for (let i = 0; i < 8; i++) {
    const raw = `${crypto.randomBytes(2).toString("hex").toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
    recoveryCodes.push(raw);
    hashes.push(deriveScryptVerifier(raw));
  }

  secStore.totpSecret = encryptSecret(secretBase32);
  secStore.totpPending = undefined;
  secStore.totpEnabled = true;
  secStore.totpLastUsedStep = check.step;
  secStore.recoveryCodeHashes = hashes;
  saveStore();

  recordSecurityAudit({
    eventType: "totp_enrolled",
    severity: "high",
    actorEmail: params.actorEmail,
    req: params.req,
    detail: "Authenticator App (TOTP) multi-factor authentication enabled with 8 hashed recovery codes.",
    alertAdminCentre: true,
  });

  return { ok: true, statusCode: 200, recoveryCodes };
}

export function verifySecondFactorCode(params: {
  code: string;
  actorEmail: string;
  req: Request;
}): { ok: boolean; method?: "totp" | "recovery"; error?: string } {
  const raw = String(params.code || "").trim().toUpperCase();
  if (!raw) return { ok: false, error: "Enter a 6-digit Authenticator code or recovery code." };

  if (secStore.totpEnabled && secStore.totpSecret && /^\d{6}$/.test(raw.replace(/\s+/g, ""))) {
    const secretBase32 = decryptSecret(secStore.totpSecret);
    if (!secretBase32) {
      return { ok: false, error: "Stored authenticator key unavailable (server secret rotated). Use a recovery code or passkey." };
    }
    const res = verifyTotpCode(secretBase32, raw, secStore.totpLastUsedStep);
    if (res.valid) {
      secStore.totpLastUsedStep = res.step;
      saveStore();
      recordSecurityAudit({
        eventType: "totp_verified",
        severity: "info",
        actorEmail: params.actorEmail,
        req: params.req,
        detail: "Authenticator App (TOTP) code verified.",
      });
      return { ok: true, method: "totp" };
    }
    recordSecurityAudit({
      eventType: "totp_failed",
      severity: "warning",
      actorEmail: params.actorEmail,
      req: params.req,
      detail: "Incorrect or replayed Authenticator App (TOTP) code attempt.",
    });
    return { ok: false, error: "Invalid or already-used 6-digit code." };
  }

  // Fallback: single-use recovery code check
  const idx = secStore.recoveryCodeHashes.findIndex((v) => verifyScryptVerifier(raw, v));
  if (idx >= 0) {
    secStore.recoveryCodeHashes.splice(idx, 1);
    saveStore();
    recordSecurityAudit({
      eventType: "recovery_code_used",
      severity: "high",
      actorEmail: params.actorEmail,
      req: params.req,
      detail: `One-time recovery code consumed (${secStore.recoveryCodeHashes.length} remaining).`,
      alertAdminCentre: true,
    });
    return { ok: true, method: "recovery" };
  }

  return { ok: false, error: "Invalid authenticator or recovery code." };
}

export function disableTotp(actorEmail: string, req: Request) {
  secStore.totpEnabled = false;
  secStore.totpSecret = undefined;
  secStore.totpPending = undefined;
  secStore.totpLastUsedStep = undefined;
  secStore.recoveryCodeHashes = [];
  saveStore();
  recordSecurityAudit({
    eventType: "totp_disabled",
    severity: "critical",
    actorEmail,
    req,
    detail: "Authenticator App (TOTP) MFA was disabled by verified Super Administrator.",
    alertAdminCentre: true,
  });
}

// ============================================================================
// WEBAUTHN PASSKEYS (NATIVE P-256 / RS256 VERIFICATION, ZERO EXTRA DEPS)
// ============================================================================

function getRequestRpAndOrigin(req: Request): { rpId: string; origin: string } {
  const hostHeader = getExpectedRequestHost(req);
  const rpId = hostHeader.split(":")[0] || "localhost";
  const originHeader = String(req.headers.origin || "").trim();
  const origin = originHeader || `${isHttpsRequest(req) ? "https" : "http"}://${hostHeader || "localhost"}`;
  return { rpId, origin };
}

export function createPasskeyChallenge(params: {
  uid: string;
  email: string;
  purpose: "register" | "auth" | "step_up";
  req: Request;
}) {
  const now = Date.now();
  // Prune expired challenges
  for (const [k, ch] of pendingChallenges.entries()) {
    if (ch.expiresAt < now) pendingChallenges.delete(k);
  }
  const { rpId, origin } = getRequestRpAndOrigin(params.req);
  const challenge = crypto.randomBytes(32).toString("base64url");
  const challengeId = crypto.randomBytes(12).toString("base64url");
  pendingChallenges.set(challengeId, {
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
          { type: "public-key", alg: -7 }, // ES256 (P-256)
          { type: "public-key", alg: -257 }, // RS256
        ],
        timeout: 60000,
        authenticatorSelection: {
          residentKey: "preferred",
          userVerification: "preferred",
        },
        excludeCredentials: secStore.passkeys.map((pk) => ({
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
      allowCredentials: secStore.passkeys.map((pk) => ({
        type: "public-key",
        id: pk.id,
        ...(pk.transports ? { transports: pk.transports } : {}),
      })),
    },
  };
}

function consumeChallenge(challengeId: string, uid: string, purpose: "register" | "auth" | "step_up"): EphemeralChallenge | null {
  const rec = pendingChallenges.get(challengeId);
  if (!rec) return null;
  pendingChallenges.delete(challengeId); // Single-use strictly
  if (rec.expiresAt < Date.now() || rec.uid !== uid || rec.purpose !== purpose) {
    return null;
  }
  return rec;
}

export function registerPasskeyCredential(params: {
  challengeId: string;
  credentialId: string;
  label: string;
  clientDataJSON: string; // base64url
  spkiPublicKeyBase64Url: string; // exported via AuthenticatorAttestationResponse.getPublicKey()
  algorithm: number; // -7 = ES256, -257 = RS256
  transports?: string[];
  decoded: DecodedIdToken;
  req: Request;
}): { ok: boolean; statusCode: number; error?: string; passkey?: Omit<AdminPasskeyRecord, "publicKeyPem"> } {
  const ch = consumeChallenge(params.challengeId, params.decoded.uid, "register");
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

    if (secStore.passkeys.some((p) => p.id === params.credentialId)) {
      return { ok: false, statusCode: 409, error: "This passkey is already enrolled." };
    }

    const rec: AdminPasskeyRecord = {
      id: params.credentialId,
      label: (params.label || "Hardware / Device Passkey").trim().slice(0, 64),
      publicKeyPem,
      algorithm: alg,
      signCount: 0,
      transports: Array.isArray(params.transports) ? params.transports.slice(0, 5) : undefined,
      createdAt: new Date().toISOString(),
    };
    secStore.passkeys.push(rec);
    saveStore();

    recordSecurityAudit({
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

export function verifyPasskeyAssertion(params: {
  challengeId: string;
  purpose: "auth" | "step_up";
  credentialId: string;
  clientDataJSON: string; // base64url
  authenticatorData: string; // base64url
  signature: string; // base64url
  decoded: DecodedIdToken;
  req: Request;
}): { ok: boolean; statusCode: number; error?: string } {
  const ch = consumeChallenge(params.challengeId, params.decoded.uid, params.purpose);
  if (!ch) {
    return { ok: false, statusCode: 400, error: "Passkey challenge expired or invalid." };
  }
  const passkey = secStore.passkeys.find((p) => p.id === params.credentialId);
  if (!passkey) {
    recordSecurityAudit({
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
    const userPresent = (flags & 0x01) !== 0;
    if (!userPresent) {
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
      recordSecurityAudit({
        eventType: "passkey_failed",
        severity: "critical",
        actorEmail: params.decoded.email || "super-admin",
        req: params.req,
        detail: `Invalid cryptographic signature on passkey '${passkey.label}'.`,
        alertAdminCentre: true,
      });
      return { ok: false, statusCode: 401, error: "Passkey signature verification failed." };
    }

    passkey.signCount = Math.max(passkey.signCount, signCount);
    passkey.lastUsedAt = new Date().toISOString();
    saveStore();

    recordSecurityAudit({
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

export function removePasskey(passkeyId: string, actorEmail: string, req: Request): boolean {
  const idx = secStore.passkeys.findIndex((p) => p.id === passkeyId);
  if (idx < 0) return false;
  const [removed] = secStore.passkeys.splice(idx, 1);
  saveStore();
  recordSecurityAudit({
    eventType: "passkey_removed",
    severity: "high",
    actorEmail,
    req,
    detail: `Passkey '${removed.label}' removed from Super Admin account.`,
    alertAdminCentre: true,
  });
  return true;
}

export function hasStrongMfaEnrolled(): boolean {
  return isTotpEnabled() || secStore.passkeys.length > 0;
}

// ============================================================================
// TRUSTED DEVICES & HTTPONLY ADMIN SESSIONS
// ============================================================================

export function findValidTrustedDevice(req: Request): AdminTrustedDeviceRecord | null {
  const cookies = parseCookies(req);
  const rawToken = cookies[ADMIN_DEVICE_COOKIE];
  if (!rawToken) return null;
  const tokenHash = sha256Hex(rawToken);
  const now = Date.now();
  const device = secStore.trustedDevices.find((d) => d.tokenHash === tokenHash && !d.revoked);
  if (!device) return null;
  if (Date.parse(device.expiresAt) <= now) {
    device.revoked = true;
    device.revokedAt = new Date(now).toISOString();
    saveStore();
    return null;
  }
  device.lastUsedAt = new Date(now).toISOString();
  saveStore();
  return device;
}

export function issueTrustedDeviceCookie(req: Request, res: Response, actorEmail: string, customLabel?: string): AdminTrustedDeviceRecord {
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  const uaSummary = summarizeUserAgent(req);
  const device: AdminTrustedDeviceRecord = {
    id: `DEV-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex")}`,
    tokenHash: sha256Hex(rawToken),
    label: (customLabel || uaSummary).trim().slice(0, 80),
    userAgentSummary: uaSummary,
    createdAt: new Date(now).toISOString(),
    lastUsedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + TRUSTED_DEVICE_MAX_MS).toISOString(),
    revoked: false,
  };
  secStore.trustedDevices.unshift(device);
  saveStore();

  setHardenedCookie(req, res, ADMIN_DEVICE_COOKIE, rawToken, TRUSTED_DEVICE_MAX_MS / 1000);
  recordSecurityAudit({
    eventType: "device_trusted",
    severity: "warning",
    actorEmail,
    req,
    detail: `New trusted device registered: ${device.label} (30-day revocable trust).`,
  });
  return device;
}

export function createAdminSession(params: {
  req: Request;
  res: Response;
  decoded: DecodedIdToken;
  authMethod: AdminSessionRecord["authMethod"];
  trustDevice?: boolean;
  deviceLabel?: string;
  markMfaVerified?: boolean;
  existingDeviceId?: string;
}): AdminSessionRecord {
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const csrfToken = crypto.randomBytes(24).toString("base64url");
  const now = Date.now();
  let deviceId = params.existingDeviceId;

  if (params.trustDevice && !deviceId) {
    const dev = issueTrustedDeviceCookie(params.req, params.res, params.decoded.email || "super-admin", params.deviceLabel);
    deviceId = dev.id;
  }

  const session: AdminSessionRecord = {
    id: `SES-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex")}`,
    tokenHash: sha256Hex(rawToken),
    csrfToken,
    uid: params.decoded.uid,
    email: (params.decoded.email || "").toLowerCase(),
    authMethod: params.authMethod,
    deviceId,
    userAgentSummary: summarizeUserAgent(params.req),
    ipMasked: maskClientIp(params.req),
    createdAt: new Date(now).toISOString(),
    lastSeenAt: new Date(now).toISOString(),
    expiresAt: new Date(now + SESSION_IDLE_MS).toISOString(),
    absoluteExpiresAt: new Date(now + SESSION_MAX_MS).toISOString(),
    lastStepUpAt: new Date(now).toISOString(),
    mfaVerifiedAt: params.markMfaVerified ? new Date(now).toISOString() : undefined,
    revoked: false,
  };
  secStore.sessions.unshift(session);
  saveStore();

  setHardenedCookie(params.req, params.res, ADMIN_SESSION_COOKIE, rawToken, SESSION_MAX_MS / 1000);

  recordSecurityAudit({
    eventType: "session_created",
    severity: "info",
    actorEmail: session.email,
    req: params.req,
    detail: `Verified Super Admin session ${session.id} created via ${params.authMethod}${deviceId ? " (trusted device)" : ""}.`,
  });

  return session;
}

export function getActiveAdminSession(req: Request, uid: string, autoRenew = true): AdminSessionRecord | null {
  const cookies = parseCookies(req);
  const rawToken = cookies[ADMIN_SESSION_COOKIE];
  if (!rawToken) return null;
  const tokenHash = sha256Hex(rawToken);
  const now = Date.now();
  const session = secStore.sessions.find((s) => s.tokenHash === tokenHash && !s.revoked);
  if (!session) return null;
  if (session.uid !== uid) return null;
  if (Date.parse(session.expiresAt) <= now || Date.parse(session.absoluteExpiresAt) <= now) {
    session.revoked = true;
    session.revokedAt = new Date(now).toISOString();
    session.revokedReason = "Session expired";
    saveStore();
    return null;
  }
  // If linked to a trusted device that has been revoked, kill session too
  if (session.deviceId) {
    const dev = secStore.trustedDevices.find((d) => d.id === session.deviceId);
    if (!dev || dev.revoked) {
      session.revoked = true;
      session.revokedAt = new Date(now).toISOString();
      session.revokedReason = "Trusted device revoked";
      saveStore();
      return null;
    }
  }
  if (autoRenew) {
    session.lastSeenAt = new Date(now).toISOString();
    const nextIdle = Math.min(now + SESSION_IDLE_MS, Date.parse(session.absoluteExpiresAt));
    session.expiresAt = new Date(nextIdle).toISOString();
    saveStore();
  }
  return session;
}

export function markSessionStepUp(session: AdminSessionRecord, actorEmail: string, req: Request, methodLabel: string) {
  const now = new Date().toISOString();
  session.lastStepUpAt = now;
  if (methodLabel !== "pin") {
    session.mfaVerifiedAt = now;
  }
  saveStore();
  recordSecurityAudit({
    eventType: "step_up_verified",
    severity: "info",
    actorEmail,
    req,
    detail: `Immediate step-up reauthentication verified via ${methodLabel} (10-minute high-risk action window).`,
  });
}

export function isSessionStepUpFresh(session: AdminSessionRecord): boolean {
  if (!session.lastStepUpAt) return false;
  return Date.now() - Date.parse(session.lastStepUpAt) <= STEP_UP_WINDOW_MS;
}

export function revokeCurrentAdminSession(req: Request, res: Response, actorEmail: string) {
  const cookies = parseCookies(req);
  const rawToken = cookies[ADMIN_SESSION_COOKIE];
  if (rawToken) {
    const tokenHash = sha256Hex(rawToken);
    const session = secStore.sessions.find((s) => s.tokenHash === tokenHash && !s.revoked);
    if (session) {
      session.revoked = true;
      session.revokedAt = new Date().toISOString();
      session.revokedReason = "Manual sign out";
      saveStore();
      recordSecurityAudit({
        eventType: "session_revoked",
        severity: "info",
        actorEmail,
        req,
        detail: `Admin session ${session.id} signed out.`,
      });
    }
  }
  clearHardenedCookie(req, res, ADMIN_SESSION_COOKIE);
}

export function revokeTrustedDeviceById(deviceId: string, actorEmail: string, req: Request): boolean {
  const dev = secStore.trustedDevices.find((d) => d.id === deviceId && !d.revoked);
  if (!dev) return false;
  const now = new Date().toISOString();
  dev.revoked = true;
  dev.revokedAt = now;
  for (const s of secStore.sessions) {
    if (s.deviceId === deviceId && !s.revoked) {
      s.revoked = true;
      s.revokedAt = now;
      s.revokedReason = "Trusted device revoked";
    }
  }
  saveStore();
  recordSecurityAudit({
    eventType: "device_revoked",
    severity: "warning",
    actorEmail,
    req,
    detail: `Trusted device '${dev.label}' (${dev.id}) and linked sessions revoked.`,
  });
  return true;
}

export function revokeAllAdminSessions(reason: string, actorEmail: string, req?: Request, res?: Response) {
  const now = new Date().toISOString();
  let count = 0;
  for (const s of secStore.sessions) {
    if (!s.revoked) {
      s.revoked = true;
      s.revokedAt = now;
      s.revokedReason = reason;
      count += 1;
    }
  }
  for (const d of secStore.trustedDevices) {
    if (!d.revoked) {
      d.revoked = true;
      d.revokedAt = now;
    }
  }
  saveStore();
  if (req && res) {
    clearHardenedCookie(req, res, ADMIN_SESSION_COOKIE);
    clearHardenedCookie(req, res, ADMIN_DEVICE_COOKIE);
  }
  recordSecurityAudit({
    eventType: "logout_all_devices",
    severity: "high",
    actorEmail,
    req,
    detail: `Revoked ${count} active admin session(s) and all trusted devices. Reason: ${reason}.`,
    alertAdminCentre: true,
  });
  return count;
}

export function getAdminSecurityStatusSnapshot(req: Request, decoded: DecodedIdToken, configuredSuperAdminEmail: string) {
  const identity = evaluateSuperAdminIdentity(decoded, configuredSuperAdminEmail);
  const session = identity.authorized ? getActiveAdminSession(req, decoded.uid, false) : null;
  const trustedDevice = identity.authorized ? findValidTrustedDevice(req) : null;
  const lockout = getPinLockoutStatus();
  const mfaEnrolled = hasStrongMfaEnrolled();
  const mfaRequiredForThisLogin = mfaEnrolled && !trustedDevice;

  return {
    identityAuthorized: identity.authorized,
    identitySource: identity.source,
    customClaimPresent: identity.claimsPresent,
    freshGoogleAuth: isFreshGoogleAuth(decoded),
    pinConfigured: isPinConfigured(),
    pinLockout: lockout,
    totpEnabled: isTotpEnabled(),
    recoveryCodesRemaining: secStore.recoveryCodeHashes.length,
    passkeyCount: secStore.passkeys.length,
    mfaEnrolled,
    trustedDeviceActive: Boolean(trustedDevice),
    trustedDeviceLabel: trustedDevice?.label || null,
    mfaRequiredForThisLogin,
    sessionVerified: Boolean(session),
    sessionId: session?.id || null,
    sessionExpiresAt: session?.expiresAt || null,
    csrfToken: session?.csrfToken || null,
    stepUpFresh: session ? isSessionStepUpFresh(session) : false,
    authMethod: session?.authMethod || null,
  };
}

export function getDevicesAndSessionsSnapshot(currentSessionId?: string | null) {
  const now = Date.now();
  const activeSessions = secStore.sessions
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

  const trustedDevices = secStore.trustedDevices
    .filter((d) => !d.revoked && Date.parse(d.expiresAt) > now)
    .map((d) => ({
      id: d.id,
      label: d.label,
      userAgentSummary: d.userAgentSummary,
      createdAt: d.createdAt,
      lastUsedAt: d.lastUsedAt,
      expiresAt: d.expiresAt,
    }));

  const passkeys = secStore.passkeys.map(({ publicKeyPem: _omit, ...safe }) => safe);
  return { activeSessions, trustedDevices, passkeys };
}

// ============================================================================
// SLIDING-WINDOW RATE LIMITER
// ============================================================================

const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function checkRateLimit(bucketKey: string, maxRequests: number, windowMs: number): {
  allowed: boolean;
  retryAfterSeconds: number;
} {
  const now = Date.now();
  // Opportunistic pruning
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
