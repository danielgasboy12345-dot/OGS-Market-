/**
 * OGS Market — Phase 1C Final Security Gate Verification Suite
 *
 * Tests:
 *   C1: CLI --apply refuses to start without --manifest-out and refuses overwriting existing manifest.
 *   C2: Pre-delete manifest gate: if manifest write/verification fails, ZERO public fields are deleted.
 *   C3: HMAC-SHA256 integrity mode rejects missing/wrong key; plain SHA-256 detects tampering.
 *   C4: Concurrent public edit between Phase A copy and Phase C delete flags conflict and prevents data loss.
 *   C5: Transactional lock release ownership check never releases another migration's active lock.
 *   C6: Public synced catalog (/api/catalog/synced-products) omits supplierId & supplierProductId.
 *   C7: /api/orders/:orderRef/tracking enforces auth (401) and source strips internal supplier IDs for non-admin callers.
 *   C8: .gitignore excludes .tmp/ and rollback manifest patterns.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, spawn } from "node:child_process";
import {
  EXPECTED_PROD_PROJECT_ID,
  runCostPrivacyMigrationWithManifest,
  writeAndVerifyManifestExclusive,
  type MinimalMigrationDb,
} from "./migrate-private-costs.ts";
import { verifyRollbackManifest } from "./rollback-private-costs.ts";
import { getPublicSyncedCatalog } from "../server/suppliers.ts";

function createPhase1CMockDb(
  seed: Record<string, Record<string, Record<string, unknown>>>,
  onAfterPhaseA?: (mutate: (col: string, id: string, patch: Record<string, unknown>) => void) => void,
) {
  const store = new Map<string, Map<string, Record<string, unknown>>>();
  for (const [col, docs] of Object.entries(seed)) {
    const m = new Map<string, Record<string, unknown>>();
    for (const [id, d] of Object.entries(docs)) m.set(id, structuredClone(d));
    store.set(col, m);
  }
  const ensureCol = (c: string) => {
    let m = store.get(c);
    if (!m) {
      m = new Map();
      store.set(c, m);
    }
    return m;
  };
  let txCount = 0;
  let hookFired = false;

  const db: MinimalMigrationDb = {
    async listCollectionDocs(c) {
      return Array.from(ensureCol(c).entries()).map(([id, d]) => ({
        id,
        exists: true,
        data: () => structuredClone(d),
      }));
    },
    async getDoc(c, id) {
      const d = ensureCol(c).get(id);
      return { id, exists: Boolean(d), data: () => (d ? structuredClone(d) : undefined) };
    },
    async setDocMerge(c, id, payload) {
      const m = ensureCol(c);
      m.set(id, { ...(m.get(id) || {}), ...structuredClone(payload) });
    },
    async deleteFields(c, id, fields) {
      const m = ensureCol(c);
      const prev = m.get(id);
      if (!prev) return;
      const next = structuredClone(prev);
      for (const f of fields) delete next[f];
      m.set(id, next);
    },
    async runInTransaction(fn) {
      txCount++;
      if (!hookFired && onAfterPhaseA && txCount >= 3) {
        hookFired = true;
        onAfterPhaseA((c, id, patch) => {
          const m = ensureCol(c);
          m.set(id, { ...(m.get(id) || {}), ...structuredClone(patch) });
        });
      }
      return fn({
        getDoc: db.getDoc,
        setDocMerge: (c, id, payload) => {
          const m = ensureCol(c);
          m.set(id, { ...(m.get(id) || {}), ...structuredClone(payload) });
        },
        deleteFields: (c, id, fields) => {
          const m = ensureCol(c);
          const prev = m.get(id);
          if (!prev) return;
          const next = structuredClone(prev);
          for (const f of fields) delete next[f];
          m.set(id, next);
        },
      });
    },
  };

  return {
    db,
    getDocData: (c: string, id: string) => store.get(c)?.get(id),
    setDocDirect: (c: string, id: string, data: Record<string, unknown>) => ensureCol(c).set(id, structuredClone(data)),
  };
}

async function waitForServer(url: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  const results: Array<{ id: string; name: string; pass: boolean; detail?: string }> = [];
  const check = async (id: string, name: string, fn: () => Promise<void> | void) => {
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

  // C1: CLI refuses --apply without --manifest-out and refuses overwriting existing manifest
  await check("C1", "CLI --apply requires --manifest-out and refuses overwriting existing manifest file", () => {
    const tsxCli = path.resolve("node_modules", "tsx", "dist", "cli.mjs");
    const noManifest = spawnSync(process.execPath, [tsxCli, "scripts/migrate-private-costs.ts", "--apply", `--confirm-project=${EXPECTED_PROD_PROJECT_ID}`], {
      encoding: "utf8",
    });
    assert.notEqual(noManifest.status, 0);
    assert.ok(noManifest.stderr.includes("--manifest-out"), `Expected --manifest-out error, got: ${noManifest.stderr}`);

    const tmpFile = path.join(os.tmpdir(), `ogs-existing-manifest-${Date.now()}.json`);
    fs.writeFileSync(tmpFile, "{}", "utf8");
    try {
      const overwriteAttempt = spawnSync(
        process.execPath,
        [
          tsxCli,
          "scripts/migrate-private-costs.ts",
          "--apply",
          `--confirm-project=${EXPECTED_PROD_PROJECT_ID}`,
          `--manifest-out=${tmpFile}`,
        ],
        { encoding: "utf8" },
      );
      assert.notEqual(overwriteAttempt.status, 0);
      assert.ok(overwriteAttempt.stderr.includes("overwrit"), `Expected overwrite guard error, got: ${overwriteAttempt.stderr}`);
    } finally {
      fs.unlinkSync(tmpFile);
    }
  });

  // C2: Pre-delete manifest gate aborts BEFORE deleting any public fields
  await check("C2", "Failure to write/verify manifest stops migration before ANY public field deletion", async () => {
    const mock = createPhase1CMockDb({
      subscriptionProducts: {
        "sub-gate-1": { id: "sub-gate-1", title: "Gate Plan", sellingPriceUsd: 50, supplierCostUsd: 25 },
      },
    });
    await assert.rejects(
      () =>
        runCostPrivacyMigrationWithManifest(mock.db, {
          apply: true,
          onManifestReadyBeforeDelete: () => {
            throw new Error("Simulated disk full during manifest write");
          },
        }),
      /disk full/i,
    );
    // Private copy succeeded safely, public field was NOT deleted!
    assert.equal(mock.getDocData("subscriptionProductCosts", "sub-gate-1")?.supplierCostUsd, 25);
    assert.equal(mock.getDocData("subscriptionProducts", "sub-gate-1")?.supplierCostUsd, 25);
  });

  // C3: Exclusive manifest write + HMAC-SHA256 verification
  await check("C3", "Exclusive manifest write verifies integrity and HMAC-SHA256 rejects missing/wrong key", async () => {
    const tmpFile = path.join(os.tmpdir(), `ogs-hmac-manifest-${Date.now()}.json`);
    try {
      const mock = createPhase1CMockDb({
        products: {
          "prod-hmac": { id: "prod-hmac", title: "HMAC Desk", priceUsd: 100, costUsd: 40 },
        },
      });
      const hmacKey = "test-ephemeral-hmac-key-for-unit-test";
      const { manifest } = await runCostPrivacyMigrationWithManifest(mock.db, {
        apply: true,
        projectId: EXPECTED_PROD_PROJECT_ID,
        hmacKey,
        onManifestReadyBeforeDelete: (m) => writeAndVerifyManifestExclusive(tmpFile, m, hmacKey),
      });
      assert.equal(manifest.integrityMode, "hmac-sha256");
      assert.equal(verifyRollbackManifest(manifest, hmacKey).ok, true);
      assert.equal(verifyRollbackManifest(manifest).ok, false, "Missing HMAC key must fail");
      assert.equal(verifyRollbackManifest(manifest, "wrong-key").ok, false, "Wrong HMAC key must fail");
      // Second exclusive write to same path must throw
      assert.throws(() => writeAndVerifyManifestExclusive(tmpFile, manifest, hmacKey), /overwrit/i);
    } finally {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
  });

  // C4: Concurrent public doc edit between Phase A and Phase C blocks deletion
  await check("C4", "Concurrent edit to public doc between copy and delete flags conflict without data loss", async () => {
    const mock = createPhase1CMockDb(
      {
        products: {
          "prod-race": { id: "prod-race", title: "Race Chair", priceUsd: 200, costUsd: 80 },
        },
      },
      (mutate) => {
        mutate("products", "prod-race", { costUsd: 95 });
      },
    );
    const { report } = await runCostPrivacyMigrationWithManifest(mock.db, {
      apply: true,
      onManifestReadyBeforeDelete: () => undefined,
    });
    assert.equal(report.products.copiedAndVerified, 1);
    assert.equal(report.products.migrated, 0);
    assert.equal(report.products.conflicts, 1);
    assert.equal(report.products.conflictDetails[0]?.reason, "concurrent_public_doc_modified");
    // Updated public value preserved for human review
    assert.equal(mock.getDocData("products", "prod-race")?.costUsd, 95);
  });

  // C5: Transactional lock release cannot release another migration's active lock
  await check("C5", "Lock release ownership check cannot clear another run's active lock", async () => {
    const mock = createPhase1CMockDb({
      products: {
        "prod-lock": { id: "prod-lock", title: "Lock Test", priceUsd: 50, costUsd: 20 },
      },
    });
    await runCostPrivacyMigrationWithManifest(mock.db, {
      apply: true,
      onManifestReadyBeforeDelete: () => {
        // Simulate lock takeover by a separate run mid-flight
        mock.setDocDirect("serverStores", "cost_privacy_migration_lock", {
          active: true,
          runId: "foreign-run-id",
          expiresAtMs: Date.now() + 300_000,
        });
      },
    });
    const lock = mock.getDocData("serverStores", "cost_privacy_migration_lock");
    assert.equal(lock?.active, true, "Foreign run's lock must stay active");
    assert.equal(lock?.runId, "foreign-run-id", "Foreign run's runId must be preserved");
  });

  // C6: Public synced catalog strips supplierId and supplierProductId
  await check("C6", "getPublicSyncedCatalog omits supplierId and supplierProductId", () => {
    const synced = getPublicSyncedCatalog();
    for (const item of synced.publishedProducts) {
      assert.equal("supplierId" in item, false, "Public synced item must omit supplierId");
      assert.equal("supplierProductId" in item, false, "Public synced item must omit supplierProductId");
    }
  });

  // C7: Tracking route auth + internal supplierId stripping verification
  await check("C7", "GET /api/orders/:orderRef/tracking enforces auth (401) and strips internal supplier IDs for customers", async () => {
    const serverSrc = fs.readFileSync(path.resolve("server.ts"), "utf8");
    assert.ok(serverSrc.includes("supplierId: undefined"), "tracking response must strip supplierId for customers");
    assert.ok(serverSrc.includes("supplierProductId: _sp"), "tracking items must strip supplierProductId for customers");

    const port = 3197;
    const tsxCli = path.resolve("node_modules", "tsx", "dist", "cli.mjs");
    const child = spawn(process.execPath, [tsxCli, "server.ts"], {
      env: { ...process.env, PORT: String(port) },
      stdio: "ignore",
    });
    try {
      await waitForServer(`http://127.0.0.1:${port}/api/health`);
      const res = await fetch(`http://127.0.0.1:${port}/api/orders/OGS-ORD-TEST/tracking`);
      assert.equal(res.status, 401);
    } finally {
      child.kill("SIGTERM");
    }
  });

  // C8: .gitignore excludes manifests and .tmp/
  await check("C8", ".gitignore excludes .tmp/ and rollback manifest patterns", () => {
    const gi = fs.readFileSync(path.resolve(".gitignore"), "utf8");
    assert.ok(gi.includes(".tmp/"));
    assert.ok(gi.includes("*rollback-manifest*.json"));
    assert.ok(gi.includes("*cost-migration-manifest*.json"));
  });

  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nPhase 1C Gate Summary: ${passed}/${results.length} PASS, ${failed} FAIL`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exitCode = 1;
});
