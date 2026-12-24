import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { Request, Response } from "express";
import type { DecodedIdToken } from "firebase-admin/auth";
import {
  __setAdminSecurityStorageAdapterForTests,
  ADMIN_CSRF_HEADER,
  ADMIN_SESSION_COOKIE,
  AdminStorageUnavailableError,
  createAdminSession,
  evaluateSuperAdminIdentity,
  getActiveAdminSession,
  getAdminSecurityAuditEventsAsync,
  getAdminSecurityStatusSnapshot,
  getDevicesAndSessionsSnapshot,
  isAdminStorageError,
  isFreshGoogleAuth,
  isSessionStepUpFresh,
  markSessionStepUp,
  revokeAdminSessionById,
  revokeAllAdminSessions,
  revokeCurrentAdminSession,
  validateCsrfRequest,
} from "../server/adminSecurity.ts";
import type {
  AdminSecurityAuditEvent,
  AdminSecurityStorageAdapter,
  AdminSessionRecord,
  AdminTrustedDeviceRecord,
  PersistedAdminSecurityCore,
} from "../server/adminSecurity.ts";
import {
  decryptServerSecretPayload,
  encryptServerSecretPayload,
  getDurableFirebaseResources,
} from "../server/firebaseDurable.ts";
import { getPublicDigitalCatalog } from "../server/digital.ts";
import { getPublicSubscriptionCatalog } from "../server/subscriptions.ts";
import { getPublicSyncedCatalog } from "../server/suppliers.ts";

// ============================================================================
// SHARED SIMULATED TRANSACTIONAL FIRESTORE STORE
// ============================================================================

interface SharedMockFirestoreState {
  core: PersistedAdminSecurityCore | null;
  sessions: Map<string, AdminSessionRecord>;
  devices: Map<string, AdminTrustedDeviceRecord>;
  audit: AdminSecurityAuditEvent[];
  challenges: Map<string, unknown>;
  rates: Map<string, { count: number; resetAt: number }>;
  outage: boolean;
  txQueue: Promise<unknown>;
}

function createSharedFirestoreState(): SharedMockFirestoreState {
  return {
    core: null,
    sessions: new Map(),
    devices: new Map(),
    audit: [],
    challenges: new Map(),
    rates: new Map(),
    outage: false,
    txQueue: Promise.resolve(),
  };
}

function clone<T>(v: T): T {
  return v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);
}

function defaultCore(): PersistedAdminSecurityCore {
  return {
    version: 1,
    pinRate: { failedAttempts: 0 },
    pinRatesByUid: {},
    totpEnabled: false,
    recoveryCodeHashes: [],
    passkeys: [],
  };
}

function createSimulatedFirestoreAdapter(
  state: SharedMockFirestoreState,
): AdminSecurityStorageAdapter {
  const assertOnline = () => {
    if (state.outage) {
      throw new AdminStorageUnavailableError(
        "Simulated Firestore outage: database unreachable.",
      );
    }
  };

  return {
    async getCore() {
      assertOnline();
      return clone(state.core || defaultCore());
    },
    async runCoreTransaction(mutator) {
      const run = state.txQueue.then(async () => {
        assertOnline();
        const current = clone(state.core || defaultCore());
        const out = await mutator(current);
        if (out.next) {
          state.core = clone(out.next);
        }
        return out.result;
      });
      state.txQueue = run.catch(() => {});
      return run;
    },
    async getSession(tokenHash) {
      assertOnline();
      const s = state.sessions.get(tokenHash);
      return s ? clone(s) : null;
    },
    async saveSession(session) {
      assertOnline();
      state.sessions.set(session.tokenHash, clone(session));
    },
    async listSessions() {
      assertOnline();
      return Array.from(state.sessions.values()).map((s) => clone(s));
    },
    async revokeSessionByTokenHash(tokenHash, reason, revokedAt) {
      assertOnline();
      const existing = state.sessions.get(tokenHash);
      if (!existing || existing.revoked) return null;
      const updated: AdminSessionRecord = {
        ...clone(existing),
        revoked: true,
        revokedAt,
        revokedReason: reason,
      };
      state.sessions.set(tokenHash, updated);
      return clone(updated);
    },
    async revokeSessionsByDeviceId(deviceId, reason, revokedAt) {
      assertOnline();
      let count = 0;
      for (const [k, v] of state.sessions.entries()) {
        if (v.deviceId === deviceId && !v.revoked) {
          state.sessions.set(k, { ...clone(v), revoked: true, revokedAt, revokedReason: reason });
          count++;
        }
      }
      return count;
    },
    async revokeAllSessions(reason, revokedAt) {
      assertOnline();
      let count = 0;
      for (const [k, v] of state.sessions.entries()) {
        if (!v.revoked) {
          state.sessions.set(k, { ...clone(v), revoked: true, revokedAt, revokedReason: reason });
          count++;
        }
      }
      return count;
    },
    async getTrustedDeviceByTokenHash(tokenHash) {
      assertOnline();
      const d = state.devices.get(tokenHash);
      return d ? clone(d) : null;
    },
    async getTrustedDeviceById(deviceId) {
      assertOnline();
      for (const d of state.devices.values()) {
        if (d.id === deviceId) return clone(d);
      }
      return null;
    },
    async saveTrustedDevice(device) {
      assertOnline();
      state.devices.set(device.tokenHash, clone(device));
    },
    async listTrustedDevices() {
      assertOnline();
      return Array.from(state.devices.values()).map((d) => clone(d));
    },
    async revokeAllTrustedDevices(revokedAt) {
      assertOnline();
      let count = 0;
      for (const [k, v] of state.devices.entries()) {
        if (!v.revoked) {
          state.devices.set(k, { ...clone(v), revoked: true, revokedAt });
          count++;
        }
      }
      return count;
    },
    async appendAuditEvent(event) {
      assertOnline();
      state.audit.unshift(clone(event));
      if (state.audit.length > 500) state.audit.length = 500;
    },
    async listAuditEvents(limit) {
      assertOnline();
      return state.audit.slice(0, limit).map((e) => clone(e));
    },
    async savePasskeyChallenge(challenge) {
      assertOnline();
      state.challenges.set(challenge.id, clone(challenge));
    },
    async consumePasskeyChallenge(challengeId, uid, purpose) {
      assertOnline();
      const ch = state.challenges.get(challengeId) as
        | { id: string; uid: string; purpose: string; expiresAt: number }
        | undefined;
      if (!ch) return null;
      state.challenges.delete(challengeId);
      if (ch.uid !== uid || ch.purpose !== purpose || ch.expiresAt < Date.now()) return null;
      return clone(ch) as never;
    },
    async checkAndIncrementRateLimit(bucketHash, maxRequests, windowMs) {
      assertOnline();
      const now = Date.now();
      const cur = state.rates.get(bucketHash);
      if (!cur || cur.resetAt <= now) {
        state.rates.set(bucketHash, { count: 1, resetAt: now + windowMs });
        return { allowed: true, retryAfterSeconds: 0 };
      }
      cur.count++;
      if (cur.count > maxRequests) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((cur.resetAt - now) / 1000)),
        };
      }
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
}

// ============================================================================
// HTTP MOCK HELPERS
// ============================================================================

function makeReq(
  cookies: Record<string, string> = {},
  headers: Record<string, string> = {},
  method = "POST",
  reqPath = "/api/admin/auth/google/session",
): Request {
  const cookieHeader = Object.entries(cookies)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("; ");
  return {
    headers: {
      host: "ogs-market.vercel.app",
      "user-agent": "Mozilla/5.0 TestRunner/1.0",
      "x-forwarded-for": "198.51.100.42",
      "x-forwarded-proto": "https",
      origin: "https://ogs-market.vercel.app",
      ...(cookieHeader ? { cookie: cookieHeader } : {}),
      ...headers,
    },
    socket: { remoteAddress: "198.51.100.42" },
    secure: true,
    method,
    path: reqPath,
  } as unknown as Request;
}

function makeRes() {
  const setCookies: string[] = [];
  const res = {
    getHeader(name: string) {
      if (name.toLowerCase() === "set-cookie") return setCookies;
      return undefined;
    },
    setHeader(name: string, value: string | string[]) {
      if (name.toLowerCase() === "set-cookie") {
        setCookies.length = 0;
        if (Array.isArray(value)) setCookies.push(...value);
        else setCookies.push(value);
      }
    },
  } as unknown as Response;
  const parseCookieJar = () => {
    const jar: Record<string, string> = {};
    for (const line of setCookies) {
      const first = line.split(";")[0];
      const eq = first.indexOf("=");
      if (eq === -1) continue;
      const k = first.slice(0, eq).trim();
      const v = decodeURIComponent(first.slice(eq + 1).trim());
      if (v) jar[k] = v;
      else delete jar[k];
    }
    return { jar, raw: setCookies.slice() };
  };
  return { res, parseCookieJar };
}

function makeToken(overrides: Partial<DecodedIdToken> = {}): DecodedIdToken {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    uid: "owner-uid-001",
    email: "admin-owner@example.com",
    email_verified: true,
    auth_time: nowSec - 30,
    iat: nowSec - 30,
    exp: nowSec + 3600,
    aud: "ogs-test",
    iss: "https://securetoken.google.com/ogs-test",
    sub: "owner-uid-001",
    firebase: {
      identities: {},
      sign_in_provider: "google.com",
    },
    ...overrides,
  } as DecodedIdToken;
}

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

// ============================================================================
// TEST RUNNER
// ============================================================================

async function runTests() {
  const results: Array<{ id: string; name: string; pass: boolean; detail?: string }> = [];
  const check = async (id: string, name: string, fn: () => Promise<void>) => {
    try {
      await fn();
      results.push({ id, name, pass: true });
      console.log(`PASS [${id}] ${name}`);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      results.push({ id, name, pass: false, detail });
      console.error(`FAIL [${id}] ${name}: ${detail}`);
    }
  };

  const SUPER_ADMIN_EMAIL = "admin-owner@example.com";
  const PREV_ENC = process.env.ADMIN_SECURITY_SECRET;
  const PREV_SA = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const PREV_NODE_ENV = process.env.NODE_ENV;

  process.env.ADMIN_SECURITY_SECRET = "test-only-persistent-enc-secret-32chars";
  delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

  const sharedDb = createSharedFirestoreState();
  const instanceA = createSimulatedFirestoreAdapter(sharedDb);
  const instanceB = createSimulatedFirestoreAdapter(sharedDb);
  const ownerToken = makeToken();

  try {
    // T1: Google-only identity authorization
    await check("T1", "Google-only identity allows verified Super Admin / claim and rejects unauthorized accounts", async () => {
      assert.equal(evaluateSuperAdminIdentity(ownerToken, SUPER_ADMIN_EMAIL).authorized, true);

      const wrongEmail = makeToken({ email: "stranger@example.com" });
      assert.equal(evaluateSuperAdminIdentity(wrongEmail, SUPER_ADMIN_EMAIL).authorized, false);

      const unverified = makeToken({ email_verified: false });
      assert.equal(evaluateSuperAdminIdentity(unverified, SUPER_ADMIN_EMAIL).authorized, false);

      const passwordProvider = makeToken({
        firebase: { identities: {}, sign_in_provider: "password" },
      });
      assert.equal(evaluateSuperAdminIdentity(passwordProvider, SUPER_ADMIN_EMAIL).authorized, false);

      const claimOnly = makeToken({
        email: "delegate@example.com",
        email_verified: true,
        superAdmin: true,
      } as Partial<DecodedIdToken>);
      assert.equal(evaluateSuperAdminIdentity(claimOnly, SUPER_ADMIN_EMAIL).authorized, true);
    });

    // T2: Google-only status snapshot reports zero PIN/TOTP/passkey requirements
    await check("T2", "Status snapshot reports authMode='google_only' with PIN/TOTP/passkey disabled", async () => {
      __setAdminSecurityStorageAdapterForTests(instanceA);
      const status = await getAdminSecurityStatusSnapshot(makeReq(), ownerToken, SUPER_ADMIN_EMAIL);
      assert.equal(status.authMode, "google_only");
      assert.equal(status.pinRequired, false);
      assert.equal(status.pinConfigured, false);
      assert.equal(status.totpEnabled, false);
      assert.equal(status.recoveryCodesRemaining, 0);
      assert.equal(status.passkeyCount, 0);
      assert.equal(status.mfaEnrolled, false);
      assert.equal(status.trustedDeviceActive, false);
      assert.equal(status.mfaRequiredForThisLogin, false);
      assert.equal(status.googleReauthFresh, true);
      assert.equal(status.stepUpFresh, true);
    });

    // T3: google_only session creation, hardened cookies, cross-instance sync & UID binding
    let sessionA!: AdminSessionRecord;
    let cookiesA: Record<string, string> = {};
    await check("T3", "google_only session sets HttpOnly/Secure/SameSite=Lax cookie and syncs across instances", async () => {
      __setAdminSecurityStorageAdapterForTests(instanceA);
      const { res, parseCookieJar } = makeRes();
      sessionA = await createAdminSession({
        req: makeReq(),
        res,
        decoded: ownerToken,
        authMethod: "google_only",
        deviceLabel: "Test Browser",
      });
      const { jar, raw } = parseCookieJar();
      cookiesA = jar;
      assert.equal(sessionA.authMethod, "google_only");
      assert.ok(jar[ADMIN_SESSION_COOKIE], "session cookie must be set");
      assert.ok(raw.every((c) => /HttpOnly/i.test(c) && /Secure/i.test(c) && /SameSite=Lax/i.test(c)));

      // Read on cold instance B
      __setAdminSecurityStorageAdapterForTests(instanceB);
      const readOnB = await getActiveAdminSession(makeReq(cookiesA), ownerToken.uid, false);
      assert.equal(readOnB?.id, sessionA.id);

      // Mismatched UID rejected
      const wrongUid = await getActiveAdminSession(makeReq(cookiesA), "attacker-uid-999", false);
      assert.equal(wrongUid, null);

      const audit = await getAdminSecurityAuditEventsAsync(10);
      assert.ok(audit.length >= 1, "audit log event must persist");
    });

    // T4: CSRF protection rejects missing/invalid token and mismatched origin
    await check("T4", "CSRF validation enforces matching x-ogs-csrf token and origin", async () => {
      assert.equal(
        validateCsrfRequest(makeReq(cookiesA, { [ADMIN_CSRF_HEADER]: sessionA.csrfToken }), sessionA),
        true,
      );
      // Without origin/referer/custom header -> rejected
      assert.equal(
        validateCsrfRequest(makeReq(cookiesA, { origin: "" }), sessionA),
        false,
      );
      assert.equal(
        validateCsrfRequest(makeReq(cookiesA, { [ADMIN_CSRF_HEADER]: "wrong-token" }), sessionA),
        false,
      );
      assert.equal(
        validateCsrfRequest(
          makeReq(cookiesA, {
            [ADMIN_CSRF_HEADER]: sessionA.csrfToken,
            origin: "https://evil.example.com",
          }),
          sessionA,
        ),
        false,
      );
    });

    // T5: Fresh Google auth 10-minute step-up window
    await check("T5", "isFreshGoogleAuth enforces 10-minute window and markSessionStepUp updates session", async () => {
      const fresh = makeToken({ auth_time: Math.floor(Date.now() / 1000) - 60 });
      const stale = makeToken({ auth_time: Math.floor(Date.now() / 1000) - 11 * 60 });
      assert.equal(isFreshGoogleAuth(fresh), true);
      assert.equal(isFreshGoogleAuth(stale), false);

      const backdatedSession: AdminSessionRecord = {
        ...sessionA,
        lastStepUpAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
      };
      assert.equal(isSessionStepUpFresh(backdatedSession), false);

      const updated = await markSessionStepUp(sessionA, SUPER_ADMIN_EMAIL, makeReq(), "google");
      assert.equal(isSessionStepUpFresh(updated), true);
    });

    // T6: Session revocation (individual, current, all) across instances
    await check("T6", "Individual, current, and global session revocation propagate across instances", async () => {
      __setAdminSecurityStorageAdapterForTests(instanceA);
      const { res: r2, parseCookieJar: p2 } = makeRes();
      const sessionB = await createAdminSession({
        req: makeReq(),
        res: r2,
        decoded: ownerToken,
        authMethod: "google_only",
        deviceLabel: "Second Device",
      });
      const cookiesB = p2().jar;

      const snapBefore = await getDevicesAndSessionsSnapshot(sessionA.id);
      assert.ok(snapBefore.activeSessions.length >= 2);
      assert.deepEqual(snapBefore.trustedDevices, []);

      // Revoke individual sessionB from instance B
      __setAdminSecurityStorageAdapterForTests(instanceB);
      const okRevoke = await revokeAdminSessionById(sessionB.id, SUPER_ADMIN_EMAIL, makeReq());
      assert.equal(okRevoke, true);
      assert.equal(await getActiveAdminSession(makeReq(cookiesB), ownerToken.uid, false), null);
      assert.ok(await getActiveAdminSession(makeReq(cookiesA), ownerToken.uid, false));

      // Revoke current sessionA
      await revokeCurrentAdminSession(makeReq(cookiesA), makeRes().res, SUPER_ADMIN_EMAIL);
      assert.equal(await getActiveAdminSession(makeReq(cookiesA), ownerToken.uid, false), null);

      // Revoke all sessions
      const { res: r3, parseCookieJar: p3 } = makeRes();
      await createAdminSession({
        req: makeReq(),
        res: r3,
        decoded: ownerToken,
        authMethod: "google_only",
      });
      const count = await revokeAllAdminSessions("test_revoke_all", SUPER_ADMIN_EMAIL, makeReq(), makeRes().res);
      assert.ok(count >= 1);
      assert.equal(await getActiveAdminSession(makeReq(p3().jar), ownerToken.uid, false), null);
    });

    // T7: Firestore outage and unconfigured default adapter fail closed with 503
    await check("T7", "Firestore outage and unconfigured adapter fail closed with 503", async () => {
      __setAdminSecurityStorageAdapterForTests(instanceA);
      sharedDb.outage = true;
      try {
        await assert.rejects(
          () => getAdminSecurityStatusSnapshot(makeReq(cookiesA), ownerToken, SUPER_ADMIN_EMAIL),
          (err: unknown) => isAdminStorageError(err) && err.statusCode === 503 && err.code === "ADMIN_STORAGE_UNAVAILABLE",
        );
      } finally {
        sharedDb.outage = false;
      }

      __setAdminSecurityStorageAdapterForTests(null);
      await assert.rejects(
        () => getAdminSecurityStatusSnapshot(makeReq(cookiesA), ownerToken, SUPER_ADMIN_EMAIL),
        (err: unknown) => isAdminStorageError(err) && err.statusCode === 503 && err.code === "ADMIN_STORAGE_UNAVAILABLE",
      );
    });

    // T8: AES-256-GCM secret encryption round-trip, tamper rejection & prod fail-closed
    await check("T8", "Server secret AES-256-GCM encryption hides plaintext, rejects tampering & fails closed in prod", async () => {
      const secretPayload = { apiKey: "sup_live_secret_value_abc123", webhookSecret: "whsec_xyz789" };
      const env = encryptServerSecretPayload(secretPayload);
      assert.equal(env.alg, "aes-256-gcm");
      assert.equal(env.v, 1);
      const serialized = JSON.stringify(env);
      assert.ok(!serialized.includes("sup_live_secret_value_abc123"), "ciphertext envelope must not leak plaintext apiKey");
      assert.ok(!serialized.includes("whsec_xyz789"), "ciphertext envelope must not leak plaintext webhookSecret");

      const dec = decryptServerSecretPayload<typeof secretPayload>(env);
      assert.deepEqual(dec, secretPayload);

      // Tamper with auth tag -> must return null
      const tamperedTag = { ...env, tagHex: Buffer.alloc(16, 0).toString("hex") };
      assert.equal(decryptServerSecretPayload(tamperedTag), null);

      // Tamper with ciphertext -> must return null
      const ctBuf = Buffer.from(env.ciphertextHex, "hex");
      ctBuf[0] ^= 0xff;
      assert.equal(decryptServerSecretPayload({ ...env, ciphertextHex: ctBuf.toString("hex") }), null);

      // Wrong key -> must return null
      process.env.ADMIN_SECURITY_SECRET = "completely-different-key-32chars-long";
      assert.equal(decryptServerSecretPayload(env), null);

      // Missing key in production -> encrypt must throw
      delete process.env.ADMIN_SECURITY_SECRET;
      delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      process.env.NODE_ENV = "production";
      assert.throws(() => encryptServerSecretPayload({ a: 1 }), /secret|key/i);

      process.env.ADMIN_SECURITY_SECRET = "test-only-persistent-enc-secret-32chars";
      if (PREV_NODE_ENV !== undefined) process.env.NODE_ENV = PREV_NODE_ENV;
      else delete process.env.NODE_ENV;
    });

    // T9: firebaseDurable reports malformed JSON cleanly without latching
    await check("T9", "firebaseDurable reports malformed FIREBASE_SERVICE_ACCOUNT_JSON cleanly", async () => {
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON = "{not-valid-json";
      const res = getDurableFirebaseResources();
      assert.equal(res.ready, false);
      assert.ok(res.error && res.error.includes("FIREBASE_SERVICE_ACCOUNT_JSON"));
      delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    });

    // T10: Public catalog APIs omit costUsd completely
    await check("T10", "Public digital, subscription, and supplier catalogs omit costUsd completely", async () => {
      for (const item of getPublicDigitalCatalog().publishedProducts) {
        assert.equal("costUsd" in item, false, `digital item ${item.id} must not expose costUsd`);
      }
      for (const item of getPublicSubscriptionCatalog().publishedProducts) {
        assert.equal("costUsd" in item, false, `subscription item ${item.id} must not expose costUsd`);
      }
      for (const item of getPublicSyncedCatalog().publishedProducts) {
        assert.equal("costUsd" in item, false, `supplier item ${item.productId} must not expose costUsd`);
      }
    });

    // T11: Route & UI static checks — PIN, TOTP, Passkey removed from active Super Admin auth
    await check("T11", "Removed PIN/TOTP/passkey routes and UI are absent; Google-only endpoints are registered", async () => {
      const serverSrc = readWorkspaceFile("server.ts");
      for (const removed of [
        "/api/admin/auth/pin/setup",
        "/api/admin/auth/pin/verify",
        "/api/admin/auth/pin/reset",
        "/api/admin/auth/totp/setup",
        "/api/admin/auth/totp/verify",
        "/api/admin/auth/passkey/register",
        "/api/admin/auth/passkey/verify",
      ]) {
        assert.ok(!serverSrc.includes(`"${removed}"`), `Removed route ${removed} must not be registered`);
      }
      for (const required of [
        "/api/admin/auth/google/session",
        "/api/admin/auth/step-up",
        "/api/admin/auth/sessions/:sessionId/revoke",
        "/api/admin/auth/logout-all",
        "/api/admin/verify-session",
      ]) {
        assert.ok(serverSrc.includes(`"${required}"`), `Required route ${required} must be registered`);
      }

      const loginUi = readWorkspaceFile("src/components/AdminLoginView.tsx");
      assert.ok(!/pin\s*setup|enter\s*super\s*admin\s*pin|trust\s*this\s*device|totp|passkey/i.test(loginUi), "AdminLoginView must not render PIN/TOTP/passkey/trusted-device UI");

      const secUi = readWorkspaceFile("src/components/AdminSecuritySection.tsx");
      assert.ok(!/onOpenPinReset|totp|passkey|trust\s*this\s*device/i.test(secUi), "AdminSecuritySection must not render PIN/TOTP/passkey/trusted-device UI");

      const headerSrc = readWorkspaceFile("src/components/MarketplaceHeader.tsx");
      assert.ok(!headerSrc.includes("olamidegraphicstudio@gmail.com"), "MarketplaceHeader must not hardcode admin email");
      assert.ok(!headerSrc.includes("isOwnerAdminFallback"), "isOwnerAdminFallback must be removed");
    });

    // T12: Static secret-hygiene & fail-closed checks across server modules
    await check("T12", "Zero plaintext /tmp secret files or weak hardcoded secret fallbacks remain in server/", async () => {
      const adminSec = readWorkspaceFile("server/adminSecurity.ts");
      assert.ok(!adminSec.includes("os.tmpdir"), "adminSecurity.ts must not use os.tmpdir()");
      assert.ok(!adminSec.includes("ogs-market-admin-security-v1.json"));
      assert.ok(!adminSec.includes("EPHEMERAL_PEPPER"));

      const suppliers = readWorkspaceFile("server/suppliers.ts");
      assert.ok(!suppliers.includes("ogs-market-supplier-secrets-v1.json"), "suppliers.ts must not reference plaintext tmp secrets file");
      assert.ok(suppliers.includes("loadEncryptedServerSecret") && suppliers.includes("saveEncryptedServerSecret"));

      const subs = readWorkspaceFile("server/subscriptions.ts");
      assert.ok(!subs.includes("ogs-market-sub-secrets-v1.json"), "subscriptions.ts must not reference plaintext tmp secrets file");
      assert.ok(subs.includes("loadEncryptedServerSecret") && subs.includes("saveEncryptedServerSecret"));

      const push = readWorkspaceFile("server/pushNotifications.ts");
      assert.ok(!push.includes("ogs-local-ephemeral-push-enc"), "pushNotifications.ts must not contain hardcoded push key fallback");

      const payments = readWorkspaceFile("server/payments.ts");
      assert.ok(!payments.includes("ogs-market-test-sandbox-key"), "payments.ts must not contain predictable sandbox secret fallback");

      const digital = readWorkspaceFile("server/digital.ts");
      assert.ok(digital.includes('process.env.NODE_ENV === "production"') || digital.includes("isProduction"), "digital.ts must fail closed in production");

      const customer = readWorkspaceFile("server/customerSecurity.ts");
      assert.ok(customer.includes('process.env.NODE_ENV === "production"') || customer.includes("isProduction"), "customerSecurity.ts must fail closed in production");
    });

    // T13: Firestore rules, blueprint, and static catalog protect costUsd and profit margins
    await check("T13", "firestore.rules, firebase-blueprint.json & catalog.ts isolate costUsd and profit margins", async () => {
      const rules = readWorkspaceFile("firestore.rules");
      assert.ok(rules.includes("match /productCosts/{productId}"), "firestore.rules must define /productCosts/{productId}");
      const costBlock = rules.slice(rules.indexOf("match /productCosts/{productId}"));
      assert.ok(costBlock.includes("isAdmin()"), "productCosts must be restricted to isAdmin()");
      const productFnStart = rules.indexOf("function isValidProduct(");
      const productFnEnd = rules.indexOf("function isValidProductCost(");
      assert.ok(productFnStart !== -1 && productFnEnd > productFnStart);
      assert.ok(!rules.slice(productFnStart, productFnEnd).includes("costUsd"), "isValidProduct must not allow costUsd on public /products");
      assert.ok(rules.includes("match /serverSecrets/{docId}") && rules.includes("match /serverStores/{docId}") || rules.includes("match /serverSecrets/"), "serverSecrets must be closed to clients");

      const blueprint = JSON.parse(readWorkspaceFile("firebase-blueprint.json"));
      assert.ok(blueprint.entities?.ProductCost, "blueprint must define ProductCost entity");
      assert.ok(blueprint.firestore?.["/productCosts/{productId}"], "blueprint must define /productCosts/{productId}");
      assert.ok(!blueprint.entities?.Product?.properties?.costUsd, "Product entity must not include costUsd");

      const catalog = readWorkspaceFile("src/data/catalog.ts");
      assert.ok(!/costUsd:\s*\d/.test(catalog), "catalog.ts must not contain literal costUsd values");
      assert.ok(!/markupLabel:\s*['"][+-]\d+%/.test(catalog), "catalog.ts must not expose percentage markupLabel values");
      assert.ok(!catalog.includes("olamidegraphicstudio@gmail.com"), "catalog.ts must not hardcode admin email");
    });
  } finally {
    __setAdminSecurityStorageAdapterForTests(null);
    if (PREV_ENC !== undefined) process.env.ADMIN_SECURITY_SECRET = PREV_ENC;
    else delete process.env.ADMIN_SECURITY_SECRET;
    if (PREV_SA !== undefined) process.env.FIREBASE_SERVICE_ACCOUNT_JSON = PREV_SA;
    else delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (PREV_NODE_ENV !== undefined) process.env.NODE_ENV = PREV_NODE_ENV;
    else delete process.env.NODE_ENV;
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nSummary: ${passed}/${results.length} PASS, ${failed} FAIL`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

runTests().catch((err) => {
  console.error("Fatal test runner error:", err);
  process.exit(1);
});
