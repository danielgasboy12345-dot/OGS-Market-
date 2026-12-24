import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  atomicGrantDigitalDelivery,
  atomicRedeemDigitalDownloadQuota,
  atomicReleaseInventoryReservation,
  atomicReserveInventory,
  atomicTransitionPaymentSettlement,
  claimOrderIdempotencyAtomically,
  isEphemeralTmpAllowed,
  makeDigitalDeliveryDocId,
  runAtomicTransactionWithRetry,
  saveVersionedStoreSnapshot,
  setDurableCoordinatorDbOverride,
  type DurableDbClient,
  type DurableDocRef,
  type DurableDocSnapshot,
  type DurableTransaction,
} from "../server/durableCoordinator.ts";
import {
  DIGITAL_BLOB_CHUNK_RAW_BYTES,
  MAX_SPARK_FIRESTORE_BLOB_BYTES,
  readPrivateDigitalBlob,
  savePrivateDigitalBlob,
} from "../server/digitalObjectStore.ts";
import {
  issueSignedDownloadToken,
  verifySignedDownloadToken,
  type DigitalDeliveryRecord,
} from "../server/digital.ts";
import { SERVER_COLLECTIONS } from "../server/firebaseDurable.ts";

/**
 * Isolated in-memory transactional Firestore simulator with optimistic version checks,
 * mutex-serialized commits, and injectable ABORTED conflict simulation.
 * Tests genuine concurrent serverless-instance contention without touching production Firebase.
 */
function createSimulatedFirestore(): DurableDbClient & {
  docs: Map<string, { data: Record<string, unknown>; version: number }>;
  injectConflicts: (count: number) => void;
  cloneStateSnapshot: () => Map<string, { data: Record<string, unknown>; version: number }>;
  restoreStateSnapshot: (snap: Map<string, { data: Record<string, unknown>; version: number }>) => void;
} {
  const docs = new Map<string, { data: Record<string, unknown>; version: number }>();
  let remainingConflicts = 0;

  // Deep clone helper matching Firestore wire serialization
  const clone = <T>(val: T): T => JSON.parse(JSON.stringify(val)) as T;

  const makeDocRef = (collectionName: string, docId: string): DurableDocRef => {
    const fullPath = `${collectionName}/${docId}`;
    return {
      path: fullPath,
      async get(): Promise<DurableDocSnapshot> {
        const entry = docs.get(fullPath);
        return {
          exists: Boolean(entry),
          data: () => (entry ? clone(entry.data) : undefined),
        };
      },
      async set(data: Record<string, unknown>, options?: { merge?: boolean }) {
        const existing = docs.get(fullPath);
        const nextData = options?.merge && existing ? { ...clone(existing.data), ...clone(data) } : clone(data);
        docs.set(fullPath, { data: nextData, version: (existing?.version || 0) + 1 });
      },
      async delete() {
        docs.delete(fullPath);
      },
    };
  };

  // Serialize transaction commits like Firestore OCC validation
  let txLock = Promise.resolve();

  const db: DurableDbClient & {
    docs: Map<string, { data: Record<string, unknown>; version: number }>;
    injectConflicts: (count: number) => void;
    cloneStateSnapshot: () => Map<string, { data: Record<string, unknown>; version: number }>;
    restoreStateSnapshot: (snap: Map<string, { data: Record<string, unknown>; version: number }>) => void;
  } = {
    docs,
    injectConflicts(count: number) {
      remainingConflicts = count;
    },
    cloneStateSnapshot() {
      const copy = new Map<string, { data: Record<string, unknown>; version: number }>();
      for (const [k, v] of docs.entries()) copy.set(k, { data: clone(v.data), version: v.version });
      return copy;
    },
    restoreStateSnapshot(snap) {
      docs.clear();
      for (const [k, v] of snap.entries()) docs.set(k, { data: clone(v.data), version: v.version });
    },
    collection(name: string) {
      return {
        doc(id: string) {
          return makeDocRef(name, id);
        },
      };
    },
    async runTransaction<T>(fn: (tx: DurableTransaction) => Promise<T>): Promise<T> {
      const readVersions = new Map<string, number>();
      const pendingOps: Array<() => void> = [];

      // Inject simulated Firestore ABORTED conflict before commit if configured
      const tx: DurableTransaction = {
        async get(ref: DurableDocRef): Promise<DurableDocSnapshot> {
          const p = ref.path || "";
          const entry = docs.get(p);
          readVersions.set(p, entry?.version || 0);
          // Introduce tiny async jitter so concurrent callers genuinely interleave
          await new Promise((resolve) => setTimeout(resolve, 1));
          return {
            exists: Boolean(entry),
            data: () => (entry ? clone(entry.data) : undefined),
          };
        },
        set(ref: DurableDocRef, data: Record<string, unknown>, options?: { merge?: boolean }) {
          const p = ref.path || "";
          pendingOps.push(() => {
            const existing = docs.get(p);
            const nextData = options?.merge && existing ? { ...clone(existing.data), ...clone(data) } : clone(data);
            docs.set(p, { data: nextData, version: (existing?.version || 0) + 1 });
          });
        },
        create(ref: DurableDocRef, data: Record<string, unknown>) {
          const p = ref.path || "";
          pendingOps.push(() => {
            if (docs.has(p)) {
              throw new Error(`ALREADY_EXISTS: Document ${p} already exists`);
            }
            docs.set(p, { data: clone(data), version: 1 });
          });
        },
        update(ref: DurableDocRef, data: Record<string, unknown>) {
          const p = ref.path || "";
          pendingOps.push(() => {
            const existing = docs.get(p);
            if (!existing) {
              throw new Error(`NOT_FOUND: Document ${p} does not exist`);
            }
            docs.set(p, { data: { ...clone(existing.data), ...clone(data) }, version: existing.version + 1 });
          });
        },
        delete(ref: DurableDocRef) {
          const p = ref.path || "";
          pendingOps.push(() => {
            docs.delete(p);
          });
        },
      };

      const result = await fn(tx);

      // Atomic commit phase with OCC conflict detection
      let release!: () => void;
      const prevLock = txLock;
      txLock = new Promise<void>((r) => {
        release = r;
      });
      await prevLock;
      try {
        if (remainingConflicts > 0) {
          remainingConflicts -= 1;
          const err = new Error("ABORTED: Simulated Firestore transaction contention");
          (err as unknown as { code: number }).code = 10;
          throw err;
        }
        for (const [p, expectedVer] of readVersions.entries()) {
          const currentVer = docs.get(p)?.version || 0;
          if (currentVer !== expectedVer) {
            const err = new Error(`ABORTED: Transaction conflict on ${p}`);
            (err as unknown as { code: number }).code = 10;
            throw err;
          }
        }
        for (const op of pendingOps) {
          op();
        }
      } finally {
        release();
      }
      return result;
    },
  };
  return db;
}

let passed = 0;
let failed = 0;

async function test(label: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS ${label}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL ${label}:`, err instanceof Error ? err.message : err);
  }
}

async function run() {
  const prevSecret = process.env.DIGITAL_DOWNLOAD_SIGNING_SECRET;
  const prevEncKey = process.env.DIGITAL_FILE_ENCRYPTION_KEY;
  process.env.DIGITAL_DOWNLOAD_SIGNING_SECRET = "phase1g-synthetic-test-secret-key-32bytes!!";
  process.env.DIGITAL_FILE_ENCRYPTION_KEY = "phase1g-dedicated-file-enc-key-32-bytes!!";
  const simDb = createSimulatedFirestore();
  setDurableCoordinatorDbOverride(simDb);

  try {
    await test("[G1] Concurrent checkout idempotency allows strictly 1 claim across 8 instances", async () => {
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, idx) =>
          claimOrderIdempotencyAtomically({
            idempotencyKey: "checkout-idem-shared-1g",
            orderRef: `OGS-1G-ORD-${idx}`,
            txRef: `TX-1G-${idx}`,
            userId: "user-1",
          }),
        ),
      );
      const claimed = results.filter((r) => r.mode === "claimed");
      const dupes = results.filter((r) => r.mode === "duplicate");
      assert.equal(claimed.length, 1, `expected 1 claim, got ${claimed.length}`);
      assert.equal(dupes.length, 7, `expected 7 duplicates, got ${dupes.length}`);
    });

    await test("[G2] Concurrent duplicate webhook settlement elects strictly 1 winner and syncs order atomically", async () => {
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, idx) =>
          atomicTransitionPaymentSettlement({
            txRef: "TX-1G-SETTLE-1",
            orderRef: "OGS-1G-SETTLE-1",
            providerId: "flutterwave",
            eventId: `evt-concurrent-${idx}`,
            verifiedVia: "flutterwave_verify_api",
            providerReference: `flw-ref-${idx}`,
            txPatch: { amount: 42 },
            orderPatch: { status: "confirmed", trackingStage: "Order Confirmed" },
          }),
        ),
      );
      const winners = results.filter((r) => r.mode === "committed" && r.won);
      const losers = results.filter((r) => r.mode === "committed" && !r.won);
      assert.equal(winners.length, 1, `expected 1 winner, got ${winners.length}`);
      assert.equal(losers.length, 5, `expected 5 deduplicated, got ${losers.length}`);
      const storedOrder = simDb.docs.get(`${SERVER_COLLECTIONS.orders}/OGS-1G-SETTLE-1`);
      assert.equal(storedOrder?.data.paymentStatus, "succeeded");
      assert.equal(storedOrder?.data.status, "confirmed");
    });

    await test("[G3] Payment settlement retries cleanly through simulated Firestore ABORTED conflicts", async () => {
      simDb.injectConflicts(3);
      const res = await atomicTransitionPaymentSettlement({
        txRef: "TX-1G-RETRY-1",
        orderRef: "OGS-1G-RETRY-1",
        providerId: "flutterwave",
        eventId: "evt-retry-ok",
        verifiedVia: "flutterwave_verify_api",
        txPatch: {},
        orderPatch: { status: "confirmed" },
      });
      assert.equal(res.mode, "committed");
      assert.equal(res.won, true);
    });

    await test("[G4] Concurrent inventory race (stock=2, 6 buyers) prevents overselling and negative stock", async () => {
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, idx) =>
          atomicReserveInventory({
            productKey: "sku-last-two",
            orderRef: `OGS-RACE-${idx}`,
            qty: 1,
            initialStockIfMissing: 2,
          }),
        ),
      );
      const successes = results.filter((r) => r.mode === "committed" && r.ok);
      const failures = results.filter((r) => r.mode === "committed" && !r.ok);
      assert.equal(successes.length, 2, `expected 2 reserved, got ${successes.length}`);
      assert.equal(failures.length, 4, `expected 4 rejected, got ${failures.length}`);

      const inv = simDb.docs.get(`${SERVER_COLLECTIONS.supplierInventory}/inv_sku-last-two`);
      assert.equal(inv?.data.availableStock, 0, "final stock must be 0, never negative");

      // Idempotent retry for winning orderRef must NOT double-decrement
      const winningOrderIdx = results.findIndex((r) => r.mode === "committed" && r.ok);
      const retry = await atomicReserveInventory({
        productKey: "sku-last-two",
        orderRef: `OGS-RACE-${winningOrderIdx}`,
        qty: 1,
      });
      assert.equal(retry.mode, "committed");
      assert.equal(retry.ok && retry.alreadyReserved, true);
      assert.equal(simDb.docs.get(`${SERVER_COLLECTIONS.supplierInventory}/inv_sku-last-two`)?.data.availableStock, 0);
    });

    await test("[G5] Atomic inventory release restores stock strictly once on interrupted checkout", async () => {
      await atomicReserveInventory({
        productKey: "sku-release-check",
        orderRef: "OGS-REL-1",
        qty: 3,
        initialStockIfMissing: 5,
      });
      const r1 = await atomicReleaseInventoryReservation({
        productKey: "sku-release-check",
        orderRef: "OGS-REL-1",
        reason: "payment_failed",
      });
      const r2 = await atomicReleaseInventoryReservation({
        productKey: "sku-release-check",
        orderRef: "OGS-REL-1",
        reason: "duplicate_cancel",
      });
      assert.equal(r1.mode !== "local_only" && r1.ok && r1.releasedQty, 3);
      assert.equal(r1.mode !== "local_only" && r1.ok && r1.availableStock, 5);
      assert.equal(r2.mode !== "local_only" && r2.ok && r2.releasedQty, 0);
      assert.equal(r2.mode !== "local_only" && r2.ok && r2.availableStock, 5);
    });

    await test("[G6] Simulated server restart & instance isolation preserves durable encrypted state", async () => {
      const payload = Buffer.from("%PDF-1.4\nSynthetic durable PDF content across server restart!\n", "utf8");
      const saved = await savePrivateDigitalBlob({
        productId: "pdf-restart",
        version: "1.0.0",
        fileName: "guide.pdf",
        mimeType: "application/pdf",
        buffer: payload,
      });
      assert.equal(saved.ok, true);
      const persistentSnap = simDb.cloneStateSnapshot();

      // Simulate cold boot of a brand-new serverless instance with empty memory
      const restartedDb = createSimulatedFirestore();
      restartedDb.restoreStateSnapshot(persistentSnap);
      setDurableCoordinatorDbOverride(restartedDb);

      const readBack = await readPrivateDigitalBlob({ blobId: saved.blobId });
      assert.ok(readBack, "expected decrypted blob after restart");
      assert.equal(readBack.equals(payload), true);

      // Keep active pointer on restartedDb
      simDb.restoreStateSnapshot(restartedDb.cloneStateSnapshot());
      setDurableCoordinatorDbOverride(simDb);
    });

    await test("[G7] Expired and tampered digital download tokens are rejected cleanly", async () => {
      const fakeDelivery: DigitalDeliveryRecord = {
        deliveryId: "del_fake_1g",
        orderRef: "OGS-DL-1",
        txRef: "TX-DL-1",
        userId: "user-a",
        customerName: "Alice",
        customerEmail: "alice@example.com",
        productId: "notion-kit",
        productTitle: "Notion Kit",
        category: "Templates",
        status: "active",
        versionGranted: "1.0.0",
        downloadsUsed: 0,
        maxDownloads: 2,
        linkTtlMinutes: 15,
        emailStatus: "not_configured",
        emailDetail: "",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const expired = issueSignedDownloadToken({ delivery: fakeDelivery, ttlMsOverride: -1000 });
      const checkExp = verifySignedDownloadToken(expired.token);
      assert.equal(checkExp.ok, false);
      assert.equal(!checkExp.ok && checkExp.code, "TOKEN_EXPIRED");

      const valid = issueSignedDownloadToken({ delivery: fakeDelivery, ttlMsOverride: 60_000 });
      const tampered = `${valid.token.slice(0, -4)}XXXX`;
      const checkTamper = verifySignedDownloadToken(tampered);
      assert.equal(checkTamper.ok, false);
      assert.equal(!checkTamper.ok && checkTamper.code, "INVALID_TOKEN");

      // Revoked delivery cannot redeem quota
      await simDb.collection(SERVER_COLLECTIONS.digitalDeliveries).doc("del_revoked_1g").set({
        ...fakeDelivery,
        deliveryId: "del_revoked_1g",
        status: "revoked",
        revokedReason: "Order refunded",
      });
      const revokedRes = await atomicRedeemDigitalDownloadQuota({ deliveryId: "del_revoked_1g" });
      assert.equal(revokedRes.mode, "committed");
      assert.equal(!revokedRes.ok && revokedRes.code, "ACCESS_REVOKED");
    });

    await test("[G8] Concurrent digital download quota (maxDownloads=2, 6 requests) allows strictly 2 downloads", async () => {
      await simDb.collection(SERVER_COLLECTIONS.digitalDeliveries).doc("del_quota_race").set({
        deliveryId: "del_quota_race",
        status: "active",
        downloadsUsed: 0,
        maxDownloads: 2,
      });
      const results = await Promise.all(
        Array.from({ length: 6 }, () => atomicRedeemDigitalDownloadQuota({ deliveryId: "del_quota_race" })),
      );
      const allowed = results.filter((r) => r.mode === "committed" && r.ok);
      const blocked = results.filter((r) => r.mode === "committed" && !r.ok);
      assert.equal(allowed.length, 2, `expected 2 allowed, got ${allowed.length}`);
      assert.equal(blocked.length, 4, `expected 4 blocked, got ${blocked.length}`);
      const stored = simDb.docs.get(`${SERVER_COLLECTIONS.digitalDeliveries}/del_quota_race`);
      assert.equal(stored?.data.downloadsUsed, 2);
    });

    await test("[G9] Encrypted multi-chunk blob storage hides plaintext, detects tampering, and enforces 5 MB Spark cap", async () => {
      const marker = Buffer.from("SECRET_PLAIN_MARKER_PHASE_1G", "utf8");
      const largeBuf = Buffer.concat([marker, crypto.randomBytes(DIGITAL_BLOB_CHUNK_RAW_BYTES * 2 + 1234)]);
      const saved = await savePrivateDigitalBlob({
        productId: "big-kit",
        version: "2.0.0",
        fileName: "bundle.zip",
        mimeType: "application/zip",
        buffer: largeBuf,
      });
      assert.equal(saved.ok, true);
      assert.ok(saved.ok && saved.chunkCount >= 3);

      // Verify raw chunk does NOT contain plaintext marker
      const chunk0 = simDb.docs.get(`${SERVER_COLLECTIONS.digitalBlobChunks}/${saved.blobId}_c0000`);
      const chunk0Bytes = Buffer.from(String(chunk0?.data.dataBase64 || ""), "base64");
      assert.equal(chunk0Bytes.includes(marker), false, "ciphertext chunk must not leak plaintext");

      const intact = await readPrivateDigitalBlob({ blobId: saved.blobId });
      assert.ok(intact && intact.equals(largeBuf));

      // Tamper 1 byte inside chunk 0 -> GCM authentication tag must reject cleanly
      const tamperedChunk = Buffer.from(chunk0Bytes);
      tamperedChunk[0] ^= 0xff;
      await simDb.collection(SERVER_COLLECTIONS.digitalBlobChunks).doc(`${saved.blobId}_c0000`).set(
        { dataBase64: tamperedChunk.toString("base64") },
        { merge: true },
      );
      const afterTamper = await readPrivateDigitalBlob({ blobId: saved.blobId });
      assert.equal(afterTamper, null, "tampered encrypted blob must fail closed");

      // Over 5 MB Spark cap must reject cleanly
      const tooBig = Buffer.alloc(MAX_SPARK_FIRESTORE_BLOB_BYTES + 1024, 0x41);
      const rejected = await savePrivateDigitalBlob({
        productId: "huge-video",
        version: "1.0.0",
        fileName: "course.mp4",
        mimeType: "video/mp4",
        buffer: tooBig,
      });
      assert.equal(rejected.ok, false);
      assert.equal(!rejected.ok && rejected.code, "FILE_TOO_LARGE_FOR_SPARK");
    });

    await test("[G10] Transaction conflict retry & optimistic versioned store snapshot block stale overwrites", async () => {
      simDb.injectConflicts(2);
      const retryRes = await runAtomicTransactionWithRetry(simDb, async (tx) => {
        const ref = simDb.collection(SERVER_COLLECTIONS.stores).doc("occ_test");
        const snap = await tx.get(ref);
        tx.set(ref, { ok: true, count: Number(snap.data()?.count || 0) + 1 });
        return true;
      });
      assert.equal(retryRes.ok, true);
      assert.equal(retryRes.attempts, 3);

      const v1 = await saveVersionedStoreSnapshot({ storeKey: "ver_store_1g", expectedVersion: 0, payload: { step: 1 } });
      assert.equal(v1.mode !== "local_only" && v1.ok && v1.version, 1);
      const stale = await saveVersionedStoreSnapshot({ storeKey: "ver_store_1g", expectedVersion: 0, payload: { step: 99 } });
      assert.equal(stale.mode !== "local_only" && !stale.ok && stale.conflict, true);
      const v2 = await saveVersionedStoreSnapshot({ storeKey: "ver_store_1g", expectedVersion: 1, payload: { step: 2 } });
      assert.equal(v2.mode !== "local_only" && v2.ok && v2.version, 2);
    });

    await test("[G11] Production /tmp fallback guardrail blocks ephemeral writes in production & Vercel", async () => {
      const prevNodeEnv = process.env.NODE_ENV;
      const prevVercel = process.env.VERCEL;
      try {
        delete process.env.VERCEL;
        process.env.NODE_ENV = "development";
        assert.equal(isEphemeralTmpAllowed(), true);

        process.env.NODE_ENV = "production";
        assert.equal(isEphemeralTmpAllowed(), false);

        process.env.NODE_ENV = "development";
        process.env.VERCEL = "1";
        assert.equal(isEphemeralTmpAllowed(), false);
      } finally {
        if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prevNodeEnv;
        if (prevVercel === undefined) delete process.env.VERCEL;
        else process.env.VERCEL = prevVercel;
      }
    });

    await test("[G12] Atomic digital delivery deduplication creates strictly 1 deterministic entitlement", async () => {
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          atomicGrantDigitalDelivery({
            orderRef: "OGS-DIG-DUP-1",
            productId: "notion-kit",
            deliveryRecord: {
              deliveryId: `DEL-RAND-${idx}`,
              orderRef: "OGS-DIG-DUP-1",
              productId: "notion-kit",
              status: "active",
            },
          }),
        ),
      );
      const created = results.filter((r) => r.mode === "committed" && r.created);
      const skipped = results.filter((r) => r.mode === "committed" && !r.created);
      assert.equal(created.length, 1);
      assert.equal(skipped.length, 4);
      const expectedId = makeDigitalDeliveryDocId("OGS-DIG-DUP-1", "notion-kit");
      assert.equal(simDb.docs.has(`${SERVER_COLLECTIONS.digitalDeliveries}/${expectedId}`), true);
    });
  } finally {
    setDurableCoordinatorDbOverride(null);
    if (prevSecret === undefined) delete process.env.DIGITAL_DOWNLOAD_SIGNING_SECRET;
    else process.env.DIGITAL_DOWNLOAD_SIGNING_SECRET = prevSecret;
    if (prevEncKey === undefined) delete process.env.DIGITAL_FILE_ENCRYPTION_KEY;
    else process.env.DIGITAL_FILE_ENCRYPTION_KEY = prevEncKey;
  }

  console.log(`Phase 1G Architecture Summary: ${passed}/${passed + failed} PASS, ${failed} FAIL`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
