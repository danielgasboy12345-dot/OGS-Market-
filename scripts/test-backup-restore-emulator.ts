/**
 * OGS Market — Real Firestore Emulator Encrypted Backup, Integrity & Restore Test Suite
 *
 * Strictly isolated to local emulator demo projects on 127.0.0.1:8080:
 *   - Source project: "demo-ogs-market-backup-src"
 *   - Target project: "demo-ogs-market-restore-dst"
 * CANNOT connect to or touch production Firestore (`ogs-market---live`).
 *
 * Run via:
 *   export PATH="$HOME/.local/jre21/bin:$PATH" JAVA_HOME="$HOME/.local/jre21"
 *   firebase emulators:exec --project demo-ogs-market-backup-src --only firestore "npx tsx scripts/test-backup-restore-emulator.ts"
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { DocumentReference, GeoPoint, Timestamp, getFirestore } from "firebase-admin/firestore";
import {
  EXPECTED_PROD_PROJECT_ID,
  canonicalJson,
  encodeFirestoreDocData,
  isLocalEmulatorHost,
  sha256Hex,
  type EncryptedBackupEnvelope,
} from "./backup-crypto.ts";
import {
  estimateCollectionReads,
  runEncryptedFirestoreBackup,
} from "./backup-firestore-encrypted.ts";
import { verifyEncryptedBackupFile } from "./verify-firestore-backup.ts";
import {
  assertNonProductionTarget,
  runIsolatedRestore,
} from "./restore-firestore-backup.ts";

const SRC_PROJECT = "demo-ogs-market-backup-src";
const DST_PROJECT = "demo-ogs-market-restore-dst";
const SYNTH_PASSPHRASE = "SyntheticTestPassphrase!#987654321-OGS";

function assertLocalEmulator() {
  if (!isLocalEmulatorHost(process.env.FIRESTORE_EMULATOR_HOST)) {
    throw new Error(
      `SAFETY STOP: FIRESTORE_EMULATOR_HOST must be localhost/127.0.0.1:<port> (got "${process.env.FIRESTORE_EMULATOR_HOST || ""}").`,
    );
  }
}

async function runTests() {
  assertLocalEmulator();
  let passed = 0;

  const srcApp = initializeApp({ projectId: SRC_PROJECT }, `backup-src-${Date.now()}`);
  const dstApp = initializeApp({ projectId: DST_PROJECT }, `restore-dst-${Date.now()}`);
  const srcDb = getFirestore(srcApp);
  const dstDb = getFirestore(dstApp);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ogs-backup-test-"));
  const backupOutDir = path.join(tmpRoot, "backups");

  const secretCostCanary = 41.37;
  const secretProfitCanary = 19.88;
  const secretSupplierCanary = "SUP_CONFIDENTIAL_CANARY_8842";
  const secretSkuCanary = "SKU-HIDDEN-WHOLESALE-991";

  const sampleTimestamp = new Timestamp(1766563200, 456000000);
  const sampleGeo = new GeoPoint(6.5244, 3.3792);
  const sampleBytes = Buffer.from("OGS-BINARY-TEST-BYTES-0123456789", "utf8");

  try {
    // Seed rich source documents (products + subscriptionProducts)
    const prodRef1 = srcDb.collection("products").doc("prod-rich-1");
    const prodRef2 = srcDb.collection("products").doc("prod-clean-2");
    const subRef1 = srcDb.collection("subscriptionProducts").doc("sub-rich-1");

    await prodRef1.set({
      title: "Ergonomic Chair Pro",
      priceUsd: 249.99,
      costUsd: secretCostCanary,
      markupLabel: "+42%",
      active: true,
      note: null,
      stockCount: 15,
      negativeZeroTest: -0,
      createdAt: sampleTimestamp,
      warehouseLocation: sampleGeo,
      rawSignature: sampleBytes,
      relatedRef: prodRef2,
      literalUserTypeObj: { __ogsType: "custom-user-tag", label: "must-not-collide" },
      variants: [
        { sku: "BLK-01", priceUsd: 249.99, tags: ["office", "ergonomic"] },
        { sku: "GRY-02", priceUsd: 259.99, tags: ["mesh"] },
      ],
    });

    await prodRef2.set({
      title: "USB-C Hub",
      priceUsd: 39.5,
      active: true,
      createdAt: new Timestamp(1766563210, 123000000),
    });

    await subRef1.set({
      name: "Cloud Pro Annual",
      priceUsd: 61.25,
      supplierCostUsd: secretCostCanary,
      estimatedProfitUsd: secretProfitCanary,
      supplierId: secretSupplierCanary,
      supplierProductSku: secretSkuCanary,
      tiers: [{ months: 12, active: true }],
      createdAt: sampleTimestamp,
      rawMetaBytes: sampleBytes,
    });

    // Snapshot source SHA before backup to prove backup is 100% read-only
    const srcProd1Before = sha256Hex(canonicalJson(encodeFirestoreDocData((await prodRef1.get()).data()!)));
    const srcSub1Before = sha256Hex(canonicalJson(encodeFirestoreDocData((await subRef1.get()).data()!)));

    // Test 1: Read-only estimate
    {
      const est = await estimateCollectionReads(srcDb, ["products", "subscriptionProducts"]);
      assert.equal(est.counts.products, 2);
      assert.equal(est.counts.subscriptionProducts, 1);
      assert.equal(est.totalDocs, 3);
      assert.equal(est.estimatedAggregationReads, 2);
      passed += 1;
      console.log("PASS 1: Read-only count estimate accurate (2 products + 1 subscription, 2 aggregation reads)");
    }

    // Test 2: Full encrypted backup + zero plaintext leakage + restrictive file permissions
    let encFilePath = "";
    let metaFilePath = "";
    {
      const summary = await runEncryptedFirestoreBackup(srcDb, {
        projectId: SRC_PROJECT,
        databaseId: "(default)",
        outDir: backupOutDir,
        passphrase: SYNTH_PASSPHRASE,
        pageSize: 10, // Exercises pagination cleanly
      });

      assert.equal(summary.mode, "backup");
      assert.equal(summary.totalDocCount, 3);
      assert.equal(summary.readBackVerified, true);
      assert.ok(summary.encryptedFilePath && summary.sidecarFilePath);
      encFilePath = summary.encryptedFilePath!;
      metaFilePath = summary.sidecarFilePath!;

      const encRaw = fs.readFileSync(encFilePath, "utf8");
      const metaRaw = fs.readFileSync(metaFilePath, "utf8");
      for (const secret of [
        String(secretCostCanary),
        String(secretProfitCanary),
        secretSupplierCanary,
        secretSkuCanary,
        "Ergonomic Chair Pro",
        "Cloud Pro Annual",
        "OGS-BINARY-TEST-BYTES",
        SYNTH_PASSPHRASE,
      ]) {
        assert.equal(encRaw.includes(secret), false, `Plaintext leaked into encrypted backup: ${secret}`);
        assert.equal(metaRaw.includes(secret), false, `Plaintext leaked into sidecar meta: ${secret}`);
      }

      if (process.platform !== "win32") {
        const encMode = fs.statSync(encFilePath).mode & 0o777;
        const metaMode = fs.statSync(metaFilePath).mode & 0o777;
        assert.equal(encMode, 0o600, `Expected 0o600 on backup file, got ${encMode.toString(8)}`);
        assert.equal(metaMode, 0o600, `Expected 0o600 on meta file, got ${metaMode.toString(8)}`);
      }

      // Source docs remain untouched
      const srcProd1After = sha256Hex(canonicalJson(encodeFirestoreDocData((await prodRef1.get()).data()!)));
      const srcSub1After = sha256Hex(canonicalJson(encodeFirestoreDocData((await subRef1.get()).data()!)));
      assert.equal(srcProd1After, srcProd1Before);
      assert.equal(srcSub1After, srcSub1Before);

      passed += 1;
      console.log("PASS 2: Encrypted backup created (mode 0600), zero plaintext leakage, source untouched");
    }

    // Test 3: Offline integrity verification passes
    {
      const verified = verifyEncryptedBackupFile(encFilePath, SYNTH_PASSPHRASE, {
        expectedProjectId: SRC_PROJECT,
      });
      assert.equal(verified.ok, true);
      assert.equal(verified.sidecarChecked, true);
      assert.equal(verified.sidecarMatched, true);
      assert.equal(verified.requiredCollectionsPresent, true);
      assert.equal(verified.totalDocCount, 3);
      passed += 1;
      console.log("PASS 3: Offline integrity verification passed (sidecar + AAD + collection/payload SHA-256)");
    }

    // Test 4: Tamper & wrong-passphrase rejection
    {
      // Wrong passphrase
      assert.throws(() => verifyEncryptedBackupFile(encFilePath, "WrongPassphrase!!123456"), /Decryption failed/);

      // Short passphrase
      assert.throws(() => verifyEncryptedBackupFile(encFilePath, "short"), /at least 16/);

      // Flip 1 byte in ciphertext
      const origEnv = JSON.parse(fs.readFileSync(encFilePath, "utf8")) as EncryptedBackupEnvelope;
      const flippedEnv: EncryptedBackupEnvelope = JSON.parse(JSON.stringify(origEnv));
      const ctBuf = Buffer.from(flippedEnv.ciphertextBase64, "base64");
      ctBuf[0] ^= 0xff;
      flippedEnv.ciphertextBase64 = ctBuf.toString("base64");
      const flippedFile = path.join(tmpRoot, "tampered-ct.ogsbackup.enc");
      fs.writeFileSync(flippedFile, JSON.stringify(flippedEnv));
      assert.throws(() => verifyEncryptedBackupFile(flippedFile, SYNTH_PASSPHRASE), /Decryption failed/);

      // Tamper AAD header (projectId)
      const headerTampered: EncryptedBackupEnvelope = JSON.parse(JSON.stringify(origEnv));
      headerTampered.header.projectId = "demo-tampered-project";
      const headerFile = path.join(tmpRoot, "tampered-aad.ogsbackup.enc");
      fs.writeFileSync(headerFile, JSON.stringify(headerTampered));
      assert.throws(() => verifyEncryptedBackupFile(headerFile, SYNTH_PASSPHRASE), /Decryption failed/);

      // Tamper sidecar checksum
      const origMeta = JSON.parse(fs.readFileSync(metaFilePath, "utf8"));
      const badMeta = { ...origMeta, ciphertextSha256: "0".repeat(64) };
      const badMetaFile = path.join(tmpRoot, "tampered.meta.json");
      fs.writeFileSync(badMetaFile, JSON.stringify(badMeta));
      assert.throws(
        () => verifyEncryptedBackupFile(encFilePath, SYNTH_PASSPHRASE, { metaPath: badMetaFile }),
        /checksum mismatch/,
      );

      passed += 1;
      console.log("PASS 4: Wrong passphrase, short passphrase, ciphertext flip, AAD tamper & sidecar tamper all rejected");
    }

    // Test 5: Hard production safety guards
    {
      // Restore refuses production project ID
      assert.throws(() => assertNonProductionTarget(EXPECTED_PROD_PROJECT_ID, true), /HARD SAFETY BLOCK/);
      assert.throws(() => assertNonProductionTarget(EXPECTED_PROD_PROJECT_ID, false), /HARD SAFETY BLOCK/);
      assert.throws(() => assertNonProductionTarget("non-demo-project", true), /demo-/);

      // CLI backup refuses single-hyphen typo without touching network/production
      const tsxCli = path.resolve("node_modules", "tsx", "dist", "cli.mjs");
      const cliFail = spawnSync(
        process.execPath,
        [tsxCli, "scripts/backup-firestore-encrypted.ts", "--confirm-project=ogs-market-live"],
        { encoding: "utf8" },
      );
      assert.notEqual(cliFail.status, 0);
      assert.ok(cliFail.stderr.includes("Safety stop"));

      passed += 1;
      console.log("PASS 5: Production safety blocks enforced (restore hard-blocks prod, backup checks project ID)");
    }

    // Test 6: Isolated restore dry-run writes ZERO docs
    {
      const drySummary = await runIsolatedRestore(dstDb, {
        filePath: encFilePath,
        passphrase: SYNTH_PASSPHRASE,
        targetProjectId: DST_PROJECT,
        isEmulator: true,
        apply: false,
      });
      assert.equal(drySummary.mode, "dry-run");
      assert.equal(drySummary.totalDocs, 3);
      assert.equal(drySummary.readBackVerified, false);
      const dstProducts = await dstDb.collection("products").get();
      assert.equal(dstProducts.empty, true);
      passed += 1;
      console.log("PASS 6: Isolated restore dry-run validated payload & wrote 0 docs");
    }

    // Test 7: Isolated restore --apply preserves EVERY doc ID and Firestore native data type
    {
      const applySummary = await runIsolatedRestore(dstDb, {
        filePath: encFilePath,
        passphrase: SYNTH_PASSPHRASE,
        targetProjectId: DST_PROJECT,
        isEmulator: true,
        apply: true,
      });
      assert.equal(applySummary.mode, "apply");
      assert.equal(applySummary.totalDocs, 3);
      assert.equal(applySummary.readBackVerified, true);
      assert.equal(applySummary.readBackMismatches, 0);

      const restoredProd1 = (await dstDb.collection("products").doc("prod-rich-1").get()).data()!;
      assert.equal(restoredProd1.title, "Ergonomic Chair Pro");
      assert.equal(restoredProd1.costUsd, secretCostCanary);
      assert.equal(restoredProd1.markupLabel, "+42%");
      assert.equal(restoredProd1.note, null);
      assert.ok(restoredProd1.createdAt instanceof Timestamp);
      assert.equal(restoredProd1.createdAt.seconds, sampleTimestamp.seconds);
      assert.equal(restoredProd1.createdAt.nanoseconds, sampleTimestamp.nanoseconds);
      assert.ok(restoredProd1.warehouseLocation instanceof GeoPoint);
      assert.equal(restoredProd1.warehouseLocation.latitude, sampleGeo.latitude);
      assert.equal(restoredProd1.warehouseLocation.longitude, sampleGeo.longitude);
      assert.ok(Buffer.isBuffer(restoredProd1.rawSignature) || restoredProd1.rawSignature instanceof Uint8Array);
      assert.equal(Buffer.from(restoredProd1.rawSignature).toString("utf8"), sampleBytes.toString("utf8"));
      assert.ok(restoredProd1.relatedRef instanceof DocumentReference);
      assert.equal(restoredProd1.relatedRef.path, "products/prod-clean-2");
      assert.equal(restoredProd1.relatedRef.firestore, dstDb);
      assert.deepEqual(restoredProd1.literalUserTypeObj, { __ogsType: "custom-user-tag", label: "must-not-collide" });
      assert.deepEqual(restoredProd1.variants[0].tags, ["office", "ergonomic"]);

      const restoredSub1 = (await dstDb.collection("subscriptionProducts").doc("sub-rich-1").get()).data()!;
      assert.equal(restoredSub1.supplierCostUsd, secretCostCanary);
      assert.equal(restoredSub1.estimatedProfitUsd, secretProfitCanary);
      assert.equal(restoredSub1.supplierId, secretSupplierCanary);
      assert.equal(restoredSub1.supplierProductSku, secretSkuCanary);

      passed += 1;
      console.log("PASS 7: Isolated restore --apply lossless round-trip verified (Timestamp, GeoPoint, Bytes, Ref, __ogsType, nested)");
    }

    console.log(`\nALL ${passed}/7 BACKUP, INTEGRITY & RESTORE EMULATOR TESTS PASSED.`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    await deleteApp(srcApp);
    await deleteApp(dstApp);
  }
}

void runTests().catch((err) => {
  console.error("EMULATOR TEST FAILED:", err);
  process.exitCode = 1;
});
