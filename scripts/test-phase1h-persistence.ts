/**
 * Phase 1H — Isolated Synthetic Tests (Transactional OCC Simulator)
 *
 * NOTE: Runs against an in-memory transactional Firestore simulator with optimistic
 * concurrency conflict detection (abort + retry). This is NOT a JVM Firestore Emulator
 * run because Java/JVM is not installed in this Linux container.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { Firestore } from "firebase-admin/firestore";
import {
  isEphemeralTmpAllowed,
  setDurableCoordinatorDbOverride,
  type DurableDbClient,
  type DurableDocRef,
  type DurableDocSnapshot,
  type DurableTransaction,
} from "../server/durableCoordinator.ts";
import {
  loadDurableStoreSnapshot,
  persistDurableStoreSnapshotNow,
  resetTrackedStoreVersionForTesting,
  SERVER_COLLECTIONS,
  setDurableStoreDbOverrideForTesting,
} from "../server/firebaseDurable.ts";
import {
  createAuthoritativeRefundRequest,
  submitAuthoritativeReview,
  transitionRefundStatusAtomic,
} from "../server/reviewsAndRefunds.ts";
import {
  enqueueDurableJob,
  processQueuedJobAtomically,
  runScheduledJobWithLock,
  verifyCronSecretHeader,
} from "../server/cronScheduler.ts";
import {
  isDigitalBlobEncryptionKeyConfigured,
  savePrivateDigitalBlob,
} from "../server/digitalObjectStore.ts";

interface StoredEntry {
  data: Record<string, unknown>;
  version: number;
}

function createOccFirestoreSimulator(): DurableDbClient & { dump(col: string, id: string): Record<string, unknown> | undefined } {
  const store = new Map<string, StoredEntry>();
  const keyOf = (col: string, id: string) => `${col}/${id}`;
  const clone = (obj: Record<string, unknown>) => JSON.parse(JSON.stringify(obj)) as Record<string, unknown>;

  const makeSnap = (entry: StoredEntry | undefined): DurableDocSnapshot => ({
    exists: Boolean(entry),
    data: () => (entry ? clone(entry.data) : undefined),
  });

  const makeDocRef = (col: string, id: string): DurableDocRef => {
    const k = keyOf(col, id);
    return {
      path: k,
      async get() {
        return makeSnap(store.get(k));
      },
      async set(data, options) {
        const prev = store.get(k);
        const merged = options?.merge && prev ? { ...clone(prev.data), ...clone(data) } : clone(data);
        store.set(k, { data: merged, version: (prev?.version ?? 0) + 1 });
      },
      async delete() {
        store.delete(k);
      },
    };
  };

  return {
    collection(name: string) {
      return {
        doc(id: string) {
          return makeDocRef(name, id);
        },
      };
    },
    async runTransaction<T>(fn: (tx: DurableTransaction) => Promise<T>): Promise<T> {
      const readVersions = new Map<string, number>();
      const writes: Array<() => void> = [];
      const pendingData = new Map<string, StoredEntry | null>();

      const tx: DurableTransaction = {
        async get(ref) {
          const k = ref.path || "";
          // Yield to let concurrent callers race on the same doc
          await new Promise((r) => setImmediate(r));
          const live = store.get(k);
          if (!readVersions.has(k)) {
            readVersions.set(k, live?.version ?? 0);
          }
          if (pendingData.has(k)) {
            const p = pendingData.get(k);
            return makeSnap(p || undefined);
          }
          return makeSnap(live);
        },
        set(ref, data, options) {
          const k = ref.path || "";
          const prev = pendingData.has(k) ? pendingData.get(k) || undefined : store.get(k);
          const merged = options?.merge && prev ? { ...clone(prev.data), ...clone(data) } : clone(data);
          const nextEntry = { data: merged, version: (prev?.version ?? 0) + 1 };
          pendingData.set(k, nextEntry);
          writes.push(() => {
            const cur = store.get(k);
            const finalData = options?.merge && cur ? { ...clone(cur.data), ...clone(data) } : clone(data);
            store.set(k, { data: finalData, version: (cur?.version ?? 0) + 1 });
          });
        },
        create(ref, data) {
          const k = ref.path || "";
          const cur = store.get(k);
          if (cur) {
            const err = new Error(`Document already exists: ${k}`);
            (err as unknown as { code: number }).code = 6;
            throw err;
          }
          const nextEntry = { data: clone(data), version: 1 };
          pendingData.set(k, nextEntry);
          writes.push(() => {
            if (store.has(k)) {
              const err = new Error(`Document already exists: ${k}`);
              (err as unknown as { code: number }).code = 6;
              throw err;
            }
            store.set(k, { data: clone(data), version: 1 });
          });
        },
        update(ref, data) {
          const k = ref.path || "";
          const cur = store.get(k);
          if (!cur) {
            throw new Error(`Document not found: ${k}`);
          }
          const nextEntry = { data: { ...clone(cur.data), ...clone(data) }, version: cur.version + 1 };
          pendingData.set(k, nextEntry);
          writes.push(() => {
            const live = store.get(k);
            if (!live) throw new Error(`Document not found: ${k}`);
            store.set(k, { data: { ...clone(live.data), ...clone(data) }, version: live.version + 1 });
          });
        },
        delete(ref) {
          const k = ref.path || "";
          pendingData.set(k, null);
          writes.push(() => {
            store.delete(k);
          });
        },
      };

      const result = await fn(tx);
      for (const [k, expectedV] of readVersions.entries()) {
        const liveV = store.get(k)?.version ?? 0;
        if (liveV !== expectedV) {
          const err = new Error(`ABORTED: Transaction conflict on ${k} (expected v${expectedV}, got v${liveV})`);
          (err as unknown as { code: number }).code = 10;
          throw err;
        }
      }
      for (const apply of writes) apply();
      return result;
    },
    dump(col: string, id: string) {
      return store.get(keyOf(col, id))?.data;
    },
  };
}

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    console.log(`PASS ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`FAIL ${name}:`, err instanceof Error ? err.message : err);
    failed += 1;
  }
}

async function main() {
  console.log("=== Phase 1H Persistence & Operational Security Tests (OCC Simulator) ===");

  const simDb = createOccFirestoreSimulator();
  setDurableCoordinatorDbOverride(simDb);
  setDurableStoreDbOverrideForTesting(simDb as unknown as Firestore);

  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    VERCEL: process.env.VERCEL,
    CRON_SECRET: process.env.CRON_SECRET,
    DIGITAL_FILE_ENCRYPTION_KEY: process.env.DIGITAL_FILE_ENCRYPTION_KEY,
    DIGITAL_DOWNLOAD_SIGNING_SECRET: process.env.DIGITAL_DOWNLOAD_SIGNING_SECRET,
    ADMIN_SECURITY_SECRET: process.env.ADMIN_SECURITY_SECRET,
  };

  try {
    await test("[H1] merge_append_lists preserves records from concurrent stale instances", async () => {
      // Seed v1 with ticket T1
      resetTrackedStoreVersionForTesting("support_crm_store", 0);
      const ok1 = await persistDurableStoreSnapshotNow("support_crm_store", {
        tickets: [{ id: "T1", subject: "First" }],
        contacts: [],
        messages: [],
        events: [],
      });
      assert.equal(ok1, true);

      // Instance A appends T2 and advances remote to v2
      const ok2 = await persistDurableStoreSnapshotNow("support_crm_store", {
        tickets: [
          { id: "T1", subject: "First" },
          { id: "T2", subject: "From A" },
        ],
        contacts: [],
        messages: [],
        events: [],
      });
      assert.equal(ok2, true);

      // Instance B (stale at v1) appends T3 without seeing T2
      resetTrackedStoreVersionForTesting("support_crm_store", 1);
      const ok3 = await persistDurableStoreSnapshotNow("support_crm_store", {
        tickets: [
          { id: "T1", subject: "First" },
          { id: "T3", subject: "From B" },
        ],
        contacts: [],
        messages: [],
        events: [],
      });
      assert.equal(ok3, true);

      const loaded = await loadDurableStoreSnapshot<{ tickets: Array<{ id: string }> }>("support_crm_store");
      assert.ok(loaded);
      const ids = new Set(loaded.tickets.map((t) => t.id));
      assert.deepEqual(ids.has("T1") && ids.has("T2") && ids.has("T3"), true);
    });

    await test("[H2] optimistic_version blocks stale snapshot overwrite on pricing config", async () => {
      resetTrackedStoreVersionForTesting("pricing", 0);
      assert.equal(await persistDurableStoreSnapshotNow("pricing", { fxUsdNgn: 1600 }), true);
      assert.equal(await persistDurableStoreSnapshotNow("pricing", { fxUsdNgn: 1650 }), true);

      // Simulate stale instance stuck at v1 trying to overwrite v2
      resetTrackedStoreVersionForTesting("pricing", 1);
      const staleSave = await persistDurableStoreSnapshotNow("pricing", { fxUsdNgn: 999 });
      assert.equal(staleSave, false);

      const loaded = await loadDurableStoreSnapshot<{ fxUsdNgn: number }>("pricing");
      assert.equal(loaded?.fxUsdNgn, 1650);
    });

    await test("[H3] submitAuthoritativeReview computes verifiedPurchase server-side and blocks duplicates", async () => {
      const results = await Promise.all([
        submitAuthoritativeReview({
          userId: "user-rev-1",
          userEmail: "buyer@example.com",
          authorName: "Buyer One",
          productId: "prod-alpha",
          rating: 5,
          title: "Great product",
          comment: "Delivered quickly and worked well.",
          checkServerPurchaseEligibility: async () => true,
        }),
        submitAuthoritativeReview({
          userId: "user-rev-1",
          userEmail: "buyer@example.com",
          authorName: "Buyer One",
          productId: "prod-alpha",
          rating: 4,
          title: "Duplicate attempt",
          comment: "Should be blocked atomically.",
          checkServerPurchaseEligibility: async () => true,
        }),
      ]);

      const successes = results.filter((r) => r.ok);
      const conflicts = results.filter((r) => !r.ok && r.statusCode === 409 && r.code === "DUPLICATE_REVIEW");
      assert.equal(successes.length, 1);
      assert.equal(conflicts.length, 1);
      if (successes[0].ok) {
        assert.equal(successes[0].review.verifiedPurchase, true);
      }

      // Non-buyer gets verifiedPurchase=false
      const nonBuyer = await submitAuthoritativeReview({
        userId: "user-rev-2",
        userEmail: "visitor@example.com",
        authorName: "Visitor",
        productId: "prod-alpha",
        rating: 3,
        title: "Just asking",
        comment: "Looks nice.",
        checkServerPurchaseEligibility: async () => false,
      });
      assert.equal(nonBuyer.ok, true);
      if (nonBuyer.ok) {
        assert.equal(nonBuyer.review.verifiedPurchase, false);
      }
    });

    await test("[H4] createAuthoritativeRefundRequest enforces ownership, cap, and single active refund", async () => {
      await simDb.collection(SERVER_COLLECTIONS.orders).doc("ORD-1001").set({
        orderRef: "ORD-1001",
        userId: "owner-uid",
        customerEmail: "owner@example.com",
        totalUsd: 50,
        paymentStatus: "paid",
      });

      const foreign = await createAuthoritativeRefundRequest({
        userId: "attacker-uid",
        userEmail: "attacker@example.com",
        customerName: "Attacker",
        orderRef: "ORD-1001",
        itemTitle: "Item",
        market: "USD",
        reason: "Unauthorized attempt",
        amountUsd: 10,
      });
      assert.equal(foreign.ok, false);
      if (!foreign.ok) assert.equal(foreign.statusCode, 403);

      const overCap = await createAuthoritativeRefundRequest({
        userId: "owner-uid",
        userEmail: "owner@example.com",
        customerName: "Owner",
        orderRef: "ORD-1001",
        itemTitle: "Item",
        market: "USD",
        reason: "Too much",
        amountUsd: 120,
      });
      assert.equal(overCap.ok, false);
      if (!overCap.ok) assert.equal(overCap.statusCode, 400);

      // 5 concurrent refund requests for the same order -> strictly 1 succeeds
      const race = await Promise.all(
        Array.from({ length: 5 }, () =>
          createAuthoritativeRefundRequest({
            userId: "owner-uid",
            userEmail: "owner@example.com",
            customerName: "Owner",
            orderRef: "ORD-1001",
            itemTitle: "Item",
            market: "USD",
            reason: "Damaged item",
            amountUsd: 25,
          }),
        ),
      );
      const created = race.filter((r) => r.ok);
      const dupes = race.filter((r) => !r.ok && r.statusCode === 409);
      assert.equal(created.length, 1);
      assert.equal(dupes.length, 4);
    });

    await test("[H5] transitionRefundStatusAtomic enforces lifecycle state machine and terminal lock", async () => {
      await simDb.collection(SERVER_COLLECTIONS.orders).doc("ORD-1002").set({
        orderRef: "ORD-1002",
        userId: "owner-2",
        customerEmail: "owner2@example.com",
        totalUsd: 40,
        paymentStatus: "paid",
      });
      const created = await createAuthoritativeRefundRequest({
        userId: "owner-2",
        userEmail: "owner2@example.com",
        customerName: "Owner 2",
        orderRef: "ORD-1002",
        itemTitle: "Headset",
        market: "USD",
        reason: "Defective",
        amountUsd: 40,
      });
      assert.equal(created.ok, true);
      if (!created.ok) return;

      // Invalid direct jump pending -> processed blocked
      const skip = await transitionRefundStatusAtomic({
        refundRef: created.refund.refundRef,
        targetStatus: "processed",
        adminEmail: "olamidegraphicstudio@gmail.com",
      });
      assert.equal(skip.ok, false);
      if (!skip.ok) assert.equal(skip.statusCode, 409);

      // Valid pending -> approved -> processed
      const approved = await transitionRefundStatusAtomic({
        refundRef: created.refund.refundRef,
        targetStatus: "approved",
        adminEmail: "olamidegraphicstudio@gmail.com",
      });
      assert.equal(approved.ok, true);
      const processed = await transitionRefundStatusAtomic({
        refundRef: created.refund.refundRef,
        targetStatus: "processed",
        adminEmail: "olamidegraphicstudio@gmail.com",
      });
      assert.equal(processed.ok, true);
      if (processed.ok) assert.equal(processed.refund.auditTrail.length, 3);

      // Reverting terminal processed -> rejected blocked
      const revert = await transitionRefundStatusAtomic({
        refundRef: created.refund.refundRef,
        targetStatus: "rejected",
        adminEmail: "olamidegraphicstudio@gmail.com",
      });
      assert.equal(revert.ok, false);
      if (!revert.ok) assert.equal(revert.code, "INVALID_REFUND_TRANSITION");
    });

    await test("[H6] verifyCronSecretHeader fails closed when unset and verifies via constant-time compare", () => {
      delete process.env.CRON_SECRET;
      assert.equal(verifyCronSecretHeader("Bearer anything").statusCode, 503);

      process.env.CRON_SECRET = "short";
      assert.equal(verifyCronSecretHeader("Bearer short").statusCode, 503);

      process.env.CRON_SECRET = "MY_CRON_SECRET_PLACEHOLDER_123";
      assert.equal(verifyCronSecretHeader("Bearer MY_CRON_SECRET_PLACEHOLDER_123").statusCode, 503);

      process.env.CRON_SECRET = "real-cron-secret-value-at-least-32-chars!!";
      assert.equal(verifyCronSecretHeader(undefined).statusCode, 401);
      assert.equal(verifyCronSecretHeader("Bearer wrong-token").statusCode, 401);
      assert.equal(verifyCronSecretHeader("Bearer real-cron-secret-value-at-least-32-chars!!").ok, true);
      assert.equal(verifyCronSecretHeader("real-cron-secret-value-at-least-32-chars!!").ok, true);
    });

    await test("[H7] runScheduledJobWithLock prevents duplicates, recovers expired lease, retries & dead-letters", async () => {
      let runs = 0;
      const baseNow = Date.now();
      const first = await runScheduledJobWithLock({
        jobName: "subscription_renewals",
        windowBucket: "b-ok",
        nowMs: baseNow,
        handler: async () => {
          runs += 1;
          return { expiredCount: 1 };
        },
      });
      assert.equal(first.ok, true);
      assert.equal(first.skipped, false);

      const second = await runScheduledJobWithLock({
        jobName: "subscription_renewals",
        windowBucket: "b-ok",
        nowMs: baseNow + 1000,
        handler: async () => {
          runs += 1;
          return { expiredCount: 99 };
        },
      });
      assert.equal(second.skipped, true);
      assert.equal(second.reason, "already_completed");
      assert.equal(runs, 1);

      // Lease recovery after crash
      await simDb.collection(SERVER_COLLECTIONS.scheduledJobRuns).doc("cron_abandoned_carts_b-stale").set({
        status: "running",
        attempts: 1,
        leaseExpiresAtMs: baseNow - 5000,
      });
      const recovered = await runScheduledJobWithLock({
        jobName: "abandoned_carts",
        windowBucket: "b-stale",
        nowMs: baseNow,
        handler: async () => ({ recovered: true }),
      });
      assert.equal(recovered.ok, true);
      assert.equal(recovered.attempts, 2);

      // Bounded retries -> dead-letter
      for (let i = 1; i <= 2; i++) {
        const failRun = await runScheduledJobWithLock({
          jobName: "automation_workflows",
          windowBucket: "b-retry",
          maxAttempts: 2,
          nowMs: baseNow + i * 1000,
          handler: async () => {
            throw new Error("Transient failure");
          },
        });
        assert.equal(failRun.ok, false);
      }
      const blockedAfterMax = await runScheduledJobWithLock({
        jobName: "automation_workflows",
        windowBucket: "b-retry",
        maxAttempts: 2,
        nowMs: baseNow + 5000,
        handler: async () => ({ shouldNotRun: true }),
      });
      assert.equal(blockedAfterMax.skipped, true);
      assert.equal(blockedAfterMax.reason, "max_attempts_exhausted");
    });

    await test("[H8] enqueueDurableJob & processQueuedJobAtomically dedupe and handle retry/dead-letter", async () => {
      const enq1 = await enqueueDurableJob({
        jobType: "email",
        dedupeKey: "order-1001-receipt",
        payload: { recipientEmail: "buyer@example.com" },
        maxAttempts: 2,
      });
      const enq2 = await enqueueDurableJob({
        jobType: "email",
        dedupeKey: "order-1001-receipt",
        payload: { recipientEmail: "buyer@example.com" },
        maxAttempts: 2,
      });
      assert.equal(enq1.ok && !enq1.duplicate, true);
      assert.equal(enq2.ok && enq2.duplicate, true);
      if (!enq1.ok) return;

      const attempt1 = await processQueuedJobAtomically({
        jobId: enq1.id,
        handler: async () => {
          throw new Error("SMTP timeout");
        },
      });
      assert.equal(attempt1.status, "failed_retryable");

      const attempt2 = await processQueuedJobAtomically({
        jobId: enq1.id,
        handler: async () => {
          throw new Error("SMTP timeout again");
        },
      });
      assert.equal(attempt2.status, "failed_permanent");

      const attempt3 = await processQueuedJobAtomically({
        jobId: enq1.id,
        handler: async () => {},
      });
      assert.equal(attempt3.status, "failed_permanent");
      assert.equal(attempt3.attempts, 2);
    });

    await test("[H9] Digital blob encryption strictly requires dedicated DIGITAL_FILE_ENCRYPTION_KEY in production", async () => {
      process.env.NODE_ENV = "production";
      delete process.env.DIGITAL_FILE_ENCRYPTION_KEY;
      process.env.DIGITAL_DOWNLOAD_SIGNING_SECRET = "signing-secret-only-not-encryption-key-32b";
      process.env.ADMIN_SECURITY_SECRET = "admin-secret-only-not-encryption-key-32b";

      assert.equal(isDigitalBlobEncryptionKeyConfigured(), false);
      const saveRes = await savePrivateDigitalBlob({
        productId: "dp-key-test",
        version: "1.0.0",
        fileName: "guide.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from("synthetic pdf bytes"),
        dbOverride: simDb,
      });
      assert.equal(saveRes.ok, false, "Expected production savePrivateDigitalBlob to fail closed without DIGITAL_FILE_ENCRYPTION_KEY");
      if (!saveRes.ok) {
        assert.equal(saveRes.code, "STORAGE_WRITE_FAILED");
        assert.equal(saveRes.error.includes("DIGITAL_FILE_ENCRYPTION_KEY"), true);
      }

      process.env.DIGITAL_FILE_ENCRYPTION_KEY = "dedicated-digital-blob-enc-key-32-bytes!!";
      assert.equal(isDigitalBlobEncryptionKeyConfigured(), true);
    });

    await test("[H10] All 21 store modules block ephemeral /tmp writes in production/Vercel", () => {
      process.env.NODE_ENV = "production";
      assert.equal(isEphemeralTmpAllowed(), false);
      delete process.env.NODE_ENV;
      process.env.VERCEL = "1";
      assert.equal(isEphemeralTmpAllowed(), false);

      const storeFiles = [
        "analytics.ts",
        "assistant.ts",
        "automation.ts",
        "betaLaunch.ts",
        "commandCentre.ts",
        "customerSecurity.ts",
        "digital.ts",
        "email.ts",
        "experience.ts",
        "fraudRisk.ts",
        "governance.ts",
        "international.ts",
        "launchReadiness.ts",
        "marketing.ts",
        "payments.ts",
        "pricing.ts",
        "productIntelligence.ts",
        "pushNotifications.ts",
        "subscriptions.ts",
        "suppliers.ts",
        "supportCrm.ts",
      ];
      for (const file of storeFiles) {
        const src = fs.readFileSync(path.resolve(process.cwd(), "server", file), "utf8");
        assert.equal(
          src.includes("isEphemeralTmpAllowed"),
          true,
          `server/${file} is missing isEphemeralTmpAllowed production /tmp guardrail`,
        );
      }
    });
  } finally {
    // Restore environment cleanly before teardown
    if (savedEnv.NODE_ENV === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedEnv.NODE_ENV;
    if (savedEnv.VERCEL === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = savedEnv.VERCEL;
    if (savedEnv.CRON_SECRET === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = savedEnv.CRON_SECRET;
    if (savedEnv.DIGITAL_FILE_ENCRYPTION_KEY === undefined) delete process.env.DIGITAL_FILE_ENCRYPTION_KEY;
    else process.env.DIGITAL_FILE_ENCRYPTION_KEY = savedEnv.DIGITAL_FILE_ENCRYPTION_KEY;
    if (savedEnv.DIGITAL_DOWNLOAD_SIGNING_SECRET === undefined) delete process.env.DIGITAL_DOWNLOAD_SIGNING_SECRET;
    else process.env.DIGITAL_DOWNLOAD_SIGNING_SECRET = savedEnv.DIGITAL_DOWNLOAD_SIGNING_SECRET;
    if (savedEnv.ADMIN_SECURITY_SECRET === undefined) delete process.env.ADMIN_SECURITY_SECRET;
    else process.env.ADMIN_SECURITY_SECRET = savedEnv.ADMIN_SECURITY_SECRET;

    setDurableCoordinatorDbOverride(null);
    setDurableStoreDbOverrideForTesting(null);
  }

  console.log(`Phase 1H Summary: ${passed}/${passed + failed} PASS, ${failed} FAIL`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("Fatal Phase 1H test error:", err);
  process.exit(1);
});
