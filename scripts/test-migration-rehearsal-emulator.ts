/**
 * OGS Market — Phase 1D Real Firestore Emulator Migration & Rollback Rehearsal
 *
 * Runs the ACTUAL `runCostPrivacyMigrationWithManifest` and `runCostPrivacyRollback`
 * flows against a REAL local Firebase Firestore Emulator instance using firebase-admin
 * strictly isolated to project "demo-ogs-market-rehearsal" on 127.0.0.1:8080.
 *
 * HARD SAFETY GUARD: Refuses to run unless FIRESTORE_EMULATOR_HOST is set to localhost/127.0.0.1.
 * CANNOT connect to or touch production Firestore.
 *
 * Run via:
 *   export PATH="$HOME/.local/jre21/bin:$PATH" JAVA_HOME="$HOME/.local/jre21"
 *   firebase emulators:exec --project demo-ogs-market-rehearsal --only firestore "npx tsx scripts/test-migration-rehearsal-emulator.ts"
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore, type Firestore } from "firebase-admin/firestore";
import {
  runCostPrivacyMigrationWithManifest,
  writeAndVerifyManifestExclusive,
  type MinimalMigrationDb,
} from "./migrate-private-costs.ts";
import {
  runCostPrivacyRollback,
  verifyRollbackManifest,
  type MinimalRollbackDb,
} from "./rollback-private-costs.ts";

const DEMO_PROJECT_ID = "demo-ogs-market-rehearsal";
const MANIFEST_TEST_PROJECT_ID = "ogs-market---live"; // Used only inside synthetic manifest metadata check

function assertLocalEmulatorOnly() {
  const emuHost = (process.env.FIRESTORE_EMULATOR_HOST || "").trim();
  if (!emuHost || !/^(127\.0\.0\.1|localhost):\d+$/.test(emuHost)) {
    throw new Error(
      `SAFETY STOP: FIRESTORE_EMULATOR_HOST must point to 127.0.0.1:<port> or localhost:<port> (got "${emuHost}").`,
    );
  }
}

function wrapAdminFirestoreForMigration(firestore: Firestore): MinimalMigrationDb {
  return {
    async listCollectionDocs(collectionName) {
      const snap = await firestore.collection(collectionName).get();
      return snap.docs.map((d) => ({
        id: d.id,
        exists: d.exists,
        data: () => d.data() as Record<string, unknown>,
      }));
    },
    async getDoc(collectionName, docId) {
      const snap = await firestore.collection(collectionName).doc(docId).get();
      return {
        id: snap.id,
        exists: snap.exists,
        data: () => (snap.exists ? (snap.data() as Record<string, unknown>) : undefined),
      };
    },
    async setDocMerge(collectionName, docId, payload) {
      const sanitized = { ...payload };
      if (typeof sanitized.updatedAt === "string") {
        sanitized.updatedAt = FieldValue.serverTimestamp();
      }
      await firestore.collection(collectionName).doc(docId).set(sanitized, { merge: true });
    },
    async deleteFields(collectionName, docId, fields) {
      const patch: Record<string, unknown> = { updatedAt: FieldValue.serverTimestamp() };
      for (const f of fields) patch[f] = FieldValue.delete();
      await firestore.collection(collectionName).doc(docId).update(patch);
    },
    async runInTransaction(fn) {
      return firestore.runTransaction(async (tx) =>
        fn({
          async getDoc(collectionName, docId) {
            const snap = await tx.get(firestore.collection(collectionName).doc(docId));
            return {
              id: snap.id,
              exists: snap.exists,
              data: () => (snap.exists ? (snap.data() as Record<string, unknown>) : undefined),
            };
          },
          setDocMerge(collectionName, docId, payload) {
            const sanitized = { ...payload };
            if (typeof sanitized.updatedAt === "string") {
              sanitized.updatedAt = FieldValue.serverTimestamp();
            }
            tx.set(firestore.collection(collectionName).doc(docId), sanitized, { merge: true });
          },
          deleteFields(collectionName, docId, fields) {
            const patch: Record<string, unknown> = { updatedAt: FieldValue.serverTimestamp() };
            for (const f of fields) patch[f] = FieldValue.delete();
            tx.update(firestore.collection(collectionName).doc(docId), patch);
          },
        }),
      );
    },
  };
}

function wrapAdminFirestoreForRollback(firestore: Firestore): MinimalRollbackDb {
  return {
    async getDoc(collectionName, docId) {
      const snap = await firestore.collection(collectionName).doc(docId).get();
      return {
        id: snap.id,
        exists: snap.exists,
        data: () => (snap.exists ? (snap.data() as Record<string, unknown>) : undefined),
      };
    },
    async updateFields(collectionName, docId, patch) {
      await firestore.collection(collectionName).doc(docId).update({
        ...patch,
        updatedAt: FieldValue.serverTimestamp(),
      });
    },
  };
}

async function main() {
  assertLocalEmulatorOnly();

  const app = initializeApp({ projectId: DEMO_PROJECT_ID }, `rehearsal-${Date.now()}`);
  const db = getFirestore(app);
  const migDb = wrapAdminFirestoreForMigration(db);
  const rbDb = wrapAdminFirestoreForRollback(db);
  const manifestPath = path.join(os.tmpdir(), `ogs-rehearsal-manifest-${Date.now()}.json`);
  const hmacKey = "rehearsal-only-hmac-key-not-a-prod-secret";

  const results: Array<{ id: string; name: string; pass: boolean; detail?: string }> = [];
  const check = async (id: string, name: string, fn: () => Promise<void>) => {
    try {
      await fn();
      results.push({ id, name, pass: true });
      console.log(`PASS [${id}] ${name}`);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      results.push({ id, name, pass: false, detail });
      console.error(`FAIL [${id}] ${name} — ${detail}`);
    }
  };

  try {
    // Seed representative legacy marketplace records into real emulator Firestore
    const now = FieldValue.serverTimestamp();
    await db.collection("products").doc("prod-legacy-clean").set({
      id: "prod-legacy-clean",
      title: "Studio Monitor Arm",
      division: "physical",
      category: "Hardware",
      priceUsd: 149,
      costUsd: 68.5,
      markupLabel: "+117%",
      status: "published",
      stockCount: 12,
      createdAt: now,
      updatedAt: now,
    });
    await db.collection("products").doc("prod-conflict").set({
      id: "prod-conflict",
      title: "Mechanical Keyboard",
      division: "physical",
      category: "Hardware",
      priceUsd: 120,
      costUsd: 50,
      status: "published",
      stockCount: 8,
      createdAt: now,
      updatedAt: now,
    });
    await db.collection("productCosts").doc("prod-conflict").set({
      productId: "prod-conflict",
      costUsd: 55.25, // intentionally differs from stale public value
      updatedAt: now,
    });
    await db.collection("products").doc("prod-nested").set({
      id: "prod-nested",
      title: "Acoustic Panel Pack",
      division: "physical",
      category: "Studio",
      priceUsd: 89,
      pricingMeta: { wholesaleCostUsd: 31.1 },
      status: "published",
      stockCount: 20,
      createdAt: now,
      updatedAt: now,
    });
    await db.collection("subscriptionProducts").doc("sub-legacy-clean").set({
      id: "sub-legacy-clean",
      title: "Canva Pro Annual",
      brand: "Canva",
      category: "Creative Applications",
      supplierId: "sub-sup-sandbox",
      supplierProductSku: "CANVA-PRO-12M",
      durationDays: 365,
      sellingPriceUsd: 54,
      supplierCostUsd: 34,
      estimatedProfitUsd: 20,
      renewalSupported: true,
      availability: "available",
      published: true,
      authorisedResaleConfirmed: true,
      createdAt: now,
      updatedAt: now,
    });
    await db.collection("subscriptionProducts").doc("sub-invalid-cost").set({
      id: "sub-invalid-cost",
      title: "Corrupted Legacy Plan",
      category: "Productivity Tools",
      durationDays: 30,
      sellingPriceUsd: 19,
      supplierCostUsd: "BAD_VALUE",
      renewalSupported: false,
      availability: "available",
      published: false,
      authorisedResaleConfirmed: false,
      createdAt: now,
      updatedAt: now,
    });

    // Unrelated protected marketplace records that must stay 100% intact
    await db.collection("users").doc("cust-1").set({
      uid: "cust-1",
      displayName: "Ada Rehearsal",
      email: "ada@example.com",
      preferredCurrency: "NGN",
      createdAt: now,
      updatedAt: now,
    });
    await db.collection("orders").doc("ord-1").set({
      orderRef: "OGS-REHEARSAL-1",
      userId: "cust-1",
      totalUsd: 203,
      currency: "USD",
      status: "confirmed",
      createdAt: now,
      updatedAt: now,
    });
    await db.collection("subscriptions").doc("sub-rec-1").set({
      subscriptionId: "SUB-REH-1",
      userId: "cust-1",
      productId: "sub-legacy-clean",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    await db.collection("digitalProducts").doc("dig-1").set({
      id: "dig-1",
      title: "Brand Kit Template",
      priceUsd: 29,
      status: "published",
      createdAt: now,
      updatedAt: now,
    });

    // R1: Dry-run against real emulator Firestore makes zero writes & logs zero secrets
    await check("R1", "Dry-run scans legacy docs, detects conflicts & nested fields, makes zero writes & leaks zero values", async () => {
      const dry = await runCostPrivacyMigrationWithManifest(migDb, { apply: false, hmacKey });
      assert.equal(dry.report.products.scanned, 3);
      assert.equal(dry.report.products.affected, 3);
      assert.equal(dry.report.products.conflicts, 2); // prod-conflict + prod-nested
      assert.equal(dry.report.subscriptionProducts.scanned, 2);
      assert.equal(dry.report.subscriptionProducts.affected, 2);
      assert.equal(dry.report.subscriptionProducts.conflicts, 1); // sub-invalid-cost
      assert.equal(dry.report.products.migrated, 0);
      assert.equal(dry.report.subscriptionProducts.migrated, 0);
      assert.equal((await db.collection("productCosts").doc("prod-legacy-clean").get()).exists, false);
      assert.equal((await db.collection("subscriptionProductCosts").doc("sub-legacy-clean").get()).exists, false);

      const reportJson = JSON.stringify(dry.report);
      for (const secret of ["68.5", "55.25", "31.1", "CANVA-PRO-12M", "BAD_VALUE"]) {
        assert.ok(!reportJson.includes(secret), `Dry-run report leaked ${secret}`);
      }
    });

    // R2: Lock expiration recovery & active lock blocking
    await check("R2", "Active lock blocks migration; expired lock is safely reclaimed", async () => {
      await db.collection("serverStores").doc("cost_privacy_migration_lock").set({
        active: true,
        runId: "active-other-run",
        expiresAtMs: Date.now() + 120_000,
      });
      await assert.rejects(
        () => runCostPrivacyMigrationWithManifest(migDb, { apply: true, projectId: MANIFEST_TEST_PROJECT_ID, hmacKey }),
        /lock is currently held/i,
      );

      // Expire the lock and verify normal recovery works
      await db.collection("serverStores").doc("cost_privacy_migration_lock").set({
        active: true,
        runId: "stale-expired-run",
        expiresAtMs: Date.now() - 5_000,
      });
    });

    // R3: Full apply with mandatory pre-delete HMAC manifest against real emulator transactions
    let savedManifestRaw = "";
    await check("R3", "Emulator apply migrates clean docs atomically, writes mode-0600 HMAC manifest, preserves conflicts & unrelated data", async () => {
      const { report, manifest } = await runCostPrivacyMigrationWithManifest(migDb, {
        apply: true,
        projectId: MANIFEST_TEST_PROJECT_ID,
        hmacKey,
        onManifestReadyBeforeDelete: (m) => writeAndVerifyManifestExclusive(manifestPath, m, hmacKey),
      });

      assert.equal(report.manifestVerified, true);
      assert.equal(report.products.migrated, 1);
      assert.equal(report.products.conflicts, 2);
      assert.equal(report.subscriptionProducts.migrated, 1);
      assert.equal(report.subscriptionProducts.conflicts, 1);

      // Verify manifest on disk (mode 0600, valid HMAC-SHA256)
      const stat = fs.statSync(manifestPath);
      assert.equal(stat.mode & 0o777, 0o600);
      savedManifestRaw = fs.readFileSync(manifestPath, "utf8");
      assert.equal(verifyRollbackManifest(manifest, hmacKey).ok, true);

      // Migrated product public doc stripped; selling price & customer fields intact
      const pubProd = (await db.collection("products").doc("prod-legacy-clean").get()).data()!;
      assert.equal(pubProd.title, "Studio Monitor Arm");
      assert.equal(pubProd.priceUsd, 149);
      assert.equal("costUsd" in pubProd, false);
      assert.equal("markupLabel" in pubProd, false);

      // Private product cost created cleanly
      const privProd = (await db.collection("productCosts").doc("prod-legacy-clean").get()).data()!;
      assert.equal(privProd.costUsd, 68.5);
      assert.equal(privProd.marginLabel, "+117%");

      // Conflicting private cost NOT overwritten; public field left untouched
      assert.equal((await db.collection("productCosts").doc("prod-conflict").get()).data()?.costUsd, 55.25);
      assert.equal((await db.collection("products").doc("prod-conflict").get()).data()?.costUsd, 50);

      // Migrated subscription public doc stripped; private doc created cleanly
      const pubSub = (await db.collection("subscriptionProducts").doc("sub-legacy-clean").get()).data()!;
      assert.equal(pubSub.title, "Canva Pro Annual");
      assert.equal(pubSub.sellingPriceUsd, 54);
      assert.equal("supplierCostUsd" in pubSub, false);
      assert.equal("estimatedProfitUsd" in pubSub, false);
      assert.equal("supplierId" in pubSub, false);
      assert.equal("supplierProductSku" in pubSub, false);

      const privSub = (await db.collection("subscriptionProductCosts").doc("sub-legacy-clean").get()).data()!;
      assert.equal(privSub.supplierCostUsd, 34);
      assert.equal(privSub.estimatedProfitUsd, 20);
      assert.equal(privSub.supplierProductSku, "CANVA-PRO-12M");

      // Invalid cost NOT coerced to 0
      assert.equal((await db.collection("subscriptionProductCosts").doc("sub-invalid-cost").get()).exists, false);

      // Unrelated customer, order, subscription, and digitalProduct 100% preserved
      assert.equal((await db.collection("users").doc("cust-1").get()).data()?.displayName, "Ada Rehearsal");
      assert.equal((await db.collection("orders").doc("ord-1").get()).data()?.totalUsd, 203);
      assert.equal((await db.collection("subscriptions").doc("sub-rec-1").get()).data()?.status, "active");
      assert.equal((await db.collection("digitalProducts").doc("dig-1").get()).data()?.priceUsd, 29);

      // Lock released cleanly after run
      const lock = (await db.collection("serverStores").doc("cost_privacy_migration_lock").get()).data();
      assert.equal(lock?.active, false);
    });

    // R4: Idempotent retry on real emulator Firestore
    await check("R4", "Second migration run is idempotent (0 newly migrated) and writes separate immutable run doc", async () => {
      const retry = await runCostPrivacyMigrationWithManifest(migDb, {
        apply: true,
        projectId: MANIFEST_TEST_PROJECT_ID,
        hmacKey,
        onManifestReadyBeforeDelete: () => undefined,
      });
      assert.equal(retry.report.products.migrated, 0);
      assert.equal(retry.report.subscriptionProducts.migrated, 0);
      const storesSnap = await db.collection("serverStores").get();
      const runDocs = storesSnap.docs.filter((d) => d.id.startsWith("cost_privacy_migration_run_"));
      assert.equal(runDocs.length, 2, "Both immutable migration runs must be preserved");
    });

    // R5: Rollback restoration rehearsal against real emulator Firestore
    await check("R5", "Rollback dry-run makes zero writes; approved rollback restores exact fields without deleting private costs or orders", async () => {
      const manifest = JSON.parse(savedManifestRaw);

      const dryRb = await runCostPrivacyRollback(rbDb, manifest, { apply: false, hmacKey });
      assert.equal(dryRb.restored, 2);
      assert.equal("costUsd" in ((await db.collection("products").doc("prod-legacy-clean").get()).data() || {}), false);

      await assert.rejects(
        () => runCostPrivacyRollback(rbDb, manifest, { apply: true, containmentConfirmed: false, hmacKey }),
        /--confirm-containment/i,
      );

      const appliedRb = await runCostPrivacyRollback(rbDb, manifest, {
        apply: true,
        containmentConfirmed: true,
        hmacKey,
      });
      assert.equal(appliedRb.restored, 2);

      // Restored fields back on public docs
      assert.equal((await db.collection("products").doc("prod-legacy-clean").get()).data()?.costUsd, 68.5);
      assert.equal((await db.collection("subscriptionProducts").doc("sub-legacy-clean").get()).data()?.supplierCostUsd, 34);

      // Private cost docs, customer, and order STILL preserved!
      assert.equal((await db.collection("productCosts").doc("prod-legacy-clean").get()).data()?.costUsd, 68.5);
      assert.equal((await db.collection("subscriptionProductCosts").doc("sub-legacy-clean").get()).data()?.supplierCostUsd, 34);
      assert.equal((await db.collection("orders").doc("ord-1").get()).data()?.totalUsd, 203);
    });
  } finally {
    if (fs.existsSync(manifestPath)) fs.unlinkSync(manifestPath);
    await deleteApp(app);
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nEmulator Migration Rehearsal Summary: ${passed}/${results.length} PASS, ${failed} FAIL`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error("Fatal rehearsal error:", err);
  process.exitCode = 1;
});
