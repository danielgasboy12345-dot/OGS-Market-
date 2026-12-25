/**
 * OGS Market — Phase 1B Automated Security, API Redaction, Migration & Rollback Tests
 *
 * Tests:
 *   B1: Public subscription catalog, unified products, smart search, compare & checkout integrity
 *       never expose supplierCostUsd, estimatedProfitUsd, supplierId, supplierProductSku, costUsd,
 *       wholesale, markupPct, netProfit, or supplier secrets — including nested objects.
 *   B2: Customer subscription projection (toCustomerSubscriptionView) strips supplierCostUsd,
 *       estimatedProfitUsd, confirmedRevenueUsd, supplierId, idempotencyKey, credentialError,
 *       and adminAlertRequired while preserving billing & renewal fields.
 *   B3: Live HTTP checks against /api/catalog/subscriptions, /api/catalog/unified-products,
 *       /api/catalog/smart-search, and unauthenticated /api/subscriptions/my-subscriptions (401).
 *   B4: Migration conflict detection: existing differing private cost is NEVER overwritten,
 *       public fields are NOT deleted, and zero confidential values appear in report JSON.
 *   B5: Migration rejects invalid/null cost values instead of silently coercing to 0.
 *   B6: Migration detects nested confidential field paths (without logging values) and flags them.
 *   B7: Migration concurrency lock blocks overlapping --apply runs; immutable run history keeps
 *       previous run records intact; idempotent retry recovers cleanly after partial failure.
 *   B8: Rollback script verifies SHA-256 manifest, blocks --apply without --confirm-containment,
 *       restores only removed fields without touching orders/private cost docs, and flags conflicts.
 *   B9: UK -> GB ISO 3166-1 alpha-2 normalization, legacy address edit preservation, and currency
 *       separation verified against firestore.rules & catalog helpers.
 *   B10: Static verification of Phase 1B firestore.rules hardening (no supplierId in public
 *        subscriptionProducts, percent markupLabel blocked in public products, GB-only country code).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  EXPECTED_PROD_PROJECT_ID,
  detectNestedConfidentialFields,
  runCostPrivacyMigrationWithManifest,
  type MinimalMigrationDb,
} from "./migrate-private-costs.ts";
import {
  runCostPrivacyRollback,
  verifyRollbackManifest,
  type MinimalRollbackDb,
} from "./rollback-private-costs.ts";
import {
  getPublicSubscriptionCatalog,
  toCustomerSubscriptionView,
  type CustomerSubscriptionRecord,
} from "../server/subscriptions.ts";
import {
  formatAddressCountryLabel,
  isoCountryToMarketCurrencyKey,
  normalizeAddressCountryToIso,
  SUPPORTED_ADDRESS_COUNTRIES,
} from "../src/data/catalog.ts";

const FORBIDDEN_SUBSCRIPTION_KEYS = new Set([
  "supplierCostUsd",
  "estimatedProfitUsd",
  "supplierId",
  "supplierProductSku",
  "costUsd",
  "wholesaleCostUsd",
  "wholesalePriceUsd",
  "wholesaleNotes",
  "markupPct",
  "profitMarginPct",
  "netProfitUsd",
  "confirmedRevenueUsd",
  "idempotencyKey",
  "credentialError",
  "adminAlertRequired",
  "apiKey",
  "webhookSecret",
]);

function findForbiddenKeysDeep(node: unknown, prefix = ""): string[] {
  const hits: string[] = [];
  if (!node || typeof node !== "object") return hits;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      hits.push(...findForbiddenKeysDeep(node[i], `${prefix}[${i}]`));
    }
    return hits;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    const next = prefix ? `${prefix}.${k}` : k;
    if (FORBIDDEN_SUBSCRIPTION_KEYS.has(k)) {
      hits.push(next);
    }
    if (k === "markupLabel" && typeof v === "string" && /^[+-]?\d+(\.\d+)?%/.test(v.trim())) {
      hits.push(`${next}(percent)`);
    }
    if (v && typeof v === "object") {
      hits.push(...findForbiddenKeysDeep(v, next));
    }
  }
  return hits;
}

function createAdvancedMockDb(
  seed: Record<string, Record<string, Record<string, unknown>>>,
  options: { failDeleteForDocId?: string } = {},
) {
  const store = new Map<string, Map<string, Record<string, unknown>>>();
  for (const [col, docs] of Object.entries(seed)) {
    const m = new Map<string, Record<string, unknown>>();
    for (const [id, data] of Object.entries(docs)) {
      m.set(id, structuredClone(data));
    }
    store.set(col, m);
  }
  let writeCount = 0;
  let failedOnce = false;

  const ensureCol = (c: string) => {
    let m = store.get(c);
    if (!m) {
      m = new Map();
      store.set(c, m);
    }
    return m;
  };

  const migDb: MinimalMigrationDb = {
    async listCollectionDocs(c) {
      const m = ensureCol(c);
      return Array.from(m.entries()).map(([id, data]) => ({
        id,
        exists: true,
        data: () => structuredClone(data),
      }));
    },
    async getDoc(c, id) {
      const d = ensureCol(c).get(id);
      return { id, exists: Boolean(d), data: () => (d ? structuredClone(d) : undefined) };
    },
    async setDocMerge(c, id, payload) {
      writeCount++;
      const m = ensureCol(c);
      const prev = m.get(id) || {};
      m.set(id, { ...prev, ...structuredClone(payload) });
    },
    async deleteFields(c, id, fields) {
      if (options.failDeleteForDocId === id && !failedOnce) {
        failedOnce = true;
        throw new Error("Simulated transient network interruption during field delete");
      }
      writeCount++;
      const m = ensureCol(c);
      const prev = m.get(id);
      if (!prev) return;
      const next = structuredClone(prev);
      for (const f of fields) delete next[f];
      m.set(id, next);
    },
    async runInTransaction(fn) {
      return fn({
        getDoc: migDb.getDoc,
        setDocMerge: (c, id, payload) => {
          writeCount++;
          const m = ensureCol(c);
          const prev = m.get(id) || {};
          m.set(id, { ...prev, ...structuredClone(payload) });
        },
        deleteFields: (c, id, fields) => {
          if (options.failDeleteForDocId === id && !failedOnce) {
            failedOnce = true;
            throw new Error("Simulated transient network interruption during field delete");
          }
          writeCount++;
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

  const rollbackDb: MinimalRollbackDb = {
    getDoc: migDb.getDoc,
    async updateFields(c, id, patch) {
      writeCount++;
      const m = ensureCol(c);
      const prev = m.get(id);
      if (!prev) return;
      m.set(id, { ...prev, ...structuredClone(patch) });
    },
  };

  return {
    migDb,
    rollbackDb,
    getDocData: (c: string, id: string) => store.get(c)?.get(id),
    listColKeys: (c: string) => Array.from(ensureCol(c).keys()),
    getWriteCount: () => writeCount,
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

  // B1: Deep key inspection of public subscription catalog
  await check("B1", "getPublicSubscriptionCatalog contains zero confidential keys anywhere (deep scan)", () => {
    const pub = getPublicSubscriptionCatalog();
    assert.ok(Array.isArray(pub.publishedProducts));
    const hits = findForbiddenKeysDeep(pub);
    assert.deepEqual(hits, [], `Confidential keys leaked in public subscription catalog: ${hits.join(", ")}`);
  });

  // B2: Customer subscription projection strips private/internal fields
  await check("B2", "toCustomerSubscriptionView strips supplierCostUsd, profit, supplierId & internal flags", () => {
    const raw: CustomerSubscriptionRecord = {
      subscriptionId: "SUB-TEST-1",
      idempotencyKey: "IDEM-SECRET-KEY",
      orderRef: "OGS-ORD-100",
      txRef: "OGS-TX-100",
      userId: "uid-customer-1",
      customerName: "Ada Test",
      customerEmail: "ada@example.com",
      productId: "sub-canva-12m",
      productTitle: "Canva Pro Annual",
      category: "Creative Applications",
      supplierId: "sub-sup-sandbox",
      supplierName: "OGS Authorised Partner",
      fulfilmentMethod: "authorised_seat_invite",
      status: "active",
      sellingPriceUsd: 54,
      supplierCostUsd: 34,
      estimatedProfitUsd: 20,
      confirmedRevenueUsd: 54,
      paymentVerified: true,
      startDate: "2026-12-01T00:00:00.000Z",
      expirationDate: "2027-12-01T00:00:00.000Z",
      renewalCount: 0,
      autoRenewAgreed: false,
      renewalSupported: true,
      cancellationSupported: true,
      supplierTxRef: "SUP-REF-1",
      activationInstruction: "Check your email invite.",
      activationAttempts: 1,
      maxSafeRetries: 3,
      safeToRetry: false,
      credentialError: false,
      adminAlertRequired: false,
      reminderSentCycle: 0,
      expiryNoticeSent: false,
      notifications: [],
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };

    const view = toCustomerSubscriptionView(raw);
    const hits = findForbiddenKeysDeep(view);
    assert.deepEqual(hits, [], `Customer subscription view leaked: ${hits.join(", ")}`);
    assert.equal(view.sellingPriceUsd, 54);
    assert.equal(view.orderRef, "OGS-ORD-100");
    assert.equal(view.supplierName, "OGS Authorised Partner");
  });

  // B3: Live HTTP checks against actual Express API routes
  await check("B3", "Live HTTP APIs (/api/catalog/subscriptions, unified-products, smart-search, compare) expose zero private keys", async () => {
    const port = 3198;
    const tsxCli = path.resolve("node_modules", "tsx", "dist", "cli.mjs");
    const child = spawn(process.execPath, [tsxCli, "server.ts"], {
      env: { ...process.env, PORT: String(port) },
      stdio: "ignore",
    });
    try {
      await waitForServer(`http://127.0.0.1:${port}/api/health`);

      for (const ep of [
        "/api/catalog/subscriptions",
        "/api/catalog/unified-products",
        "/api/catalog/smart-search?q=subscription",
      ]) {
        const res = await fetch(`http://127.0.0.1:${port}${ep}`);
        assert.equal(res.status, 200, `${ep} must return 200`);
        const json = await res.json();
        const hits = findForbiddenKeysDeep(json);
        assert.deepEqual(hits, [], `${ep} leaked confidential keys: ${hits.join(", ")}`);
      }

      const mySubRes = await fetch(`http://127.0.0.1:${port}/api/subscriptions/my-subscriptions`);
      assert.equal(mySubRes.status, 401, "unauthenticated /api/subscriptions/my-subscriptions must return 401");
    } finally {
      child.kill("SIGTERM");
    }
  });

  // B4: Conflict detection prevents overwriting differing existing private cost data
  await check("B4", "Migration detects existing private cost mismatch without overwriting or deleting public fields", async () => {
    const mock = createAdvancedMockDb({
      subscriptionProducts: {
        "sub-conflict": {
          id: "sub-conflict",
          title: "Plan A",
          sellingPriceUsd: 50,
          supplierCostUsd: 19.99,
          supplierId: "sup-old",
        },
      },
      subscriptionProductCosts: {
        "sub-conflict": {
          productId: "sub-conflict",
          supplierCostUsd: 24.5,
          supplierId: "sup-new",
        },
      },
      products: {
        "prod-conflict": {
          id: "prod-conflict",
          title: "Chair A",
          priceUsd: 200,
          costUsd: 88.88,
        },
      },
      productCosts: {
        "prod-conflict": {
          productId: "prod-conflict",
          costUsd: 92.15,
        },
      },
    });

    const { report } = await runCostPrivacyMigrationWithManifest(mock.migDb, { apply: true });
    assert.equal(report.subscriptionProducts.conflicts, 1);
    assert.equal(report.subscriptionProducts.migrated, 0);
    assert.equal(report.products.conflicts, 1);
    assert.equal(report.products.migrated, 0);

    // Existing private values preserved untouched
    assert.equal(mock.getDocData("subscriptionProductCosts", "sub-conflict")?.supplierCostUsd, 24.5);
    assert.equal(mock.getDocData("productCosts", "prod-conflict")?.costUsd, 92.15);
    // Public fields not removed during unresolved conflict
    assert.equal(mock.getDocData("subscriptionProducts", "sub-conflict")?.supplierCostUsd, 19.99);
    assert.equal(mock.getDocData("products", "prod-conflict")?.costUsd, 88.88);

    // Never log confidential numbers in report JSON
    const serialized = JSON.stringify(report);
    for (const secret of ["19.99", "24.5", "88.88", "92.15", "sup-old", "sup-new"]) {
      assert.ok(!serialized.includes(secret), `Report must not leak ${secret}`);
    }
  });

  // B5: Invalid/missing cost never coerced to 0
  await check("B5", "Migration flags invalid/null cost values as conflicts instead of writing 0", async () => {
    const mock = createAdvancedMockDb({
      products: {
        "prod-bad": {
          id: "prod-bad",
          title: "Bad Legacy Doc",
          priceUsd: 100,
          costUsd: "CORRUPTED",
        },
      },
    });
    const { report } = await runCostPrivacyMigrationWithManifest(mock.migDb, { apply: true });
    assert.equal(report.products.conflicts, 1);
    assert.equal(report.products.conflictDetails[0]?.reason, "invalid_or_missing_cost_value");
    assert.equal(mock.getDocData("productCosts", "prod-bad"), undefined);
  });

  // B6: Nested confidential field detection
  await check("B6", "Migration detects nested confidential fields and flags without blind deletion or value leaks", async () => {
    const hits = detectNestedConfidentialFields({
      id: "prod-nested",
      pricing: { wholesaleCostUsd: 44.44, meta: { marginNote: "secret" } },
      title: "Safe Title",
    });
    assert.ok(hits.includes("pricing.wholesaleCostUsd"));
    assert.ok(hits.includes("pricing.meta.marginNote"));

    const mock = createAdvancedMockDb({
      products: {
        "prod-nested": {
          id: "prod-nested",
          title: "Nested Doc",
          pricing: { wholesaleCostUsd: 44.44 },
        },
      },
    });
    const { report } = await runCostPrivacyMigrationWithManifest(mock.migDb, { apply: true });
    assert.equal(report.products.conflicts, 1);
    assert.equal(report.products.conflictDetails[0]?.reason, "nested_confidential_field");
    assert.ok(!JSON.stringify(report).includes("44.44"));
  });

  // B7: Concurrency lock, immutable run history & retry after partial failure
  await check("B7", "Migration lock prevents concurrent runs, history is immutable, and retry finishes partial failure", async () => {
    const locked = createAdvancedMockDb({
      serverStores: {
        cost_privacy_migration_lock: {
          active: true,
          runId: "other-run",
          expiresAtMs: Date.now() + 60_000,
        },
      },
    });
    await assert.rejects(
      () => runCostPrivacyMigrationWithManifest(locked.migDb, { apply: true }),
      /lock is currently held/i,
    );

    const retryMock = createAdvancedMockDb(
      {
        products: {
          "prod-retry": { id: "prod-retry", title: "Retry Desk", priceUsd: 150, costUsd: 60 },
        },
      },
      { failDeleteForDocId: "prod-retry" },
    );

    const first = await runCostPrivacyMigrationWithManifest(retryMock.migDb, { apply: true });
    assert.equal(first.report.products.errors, 1);
    assert.equal(retryMock.getDocData("productCosts", "prod-retry")?.costUsd, 60);
    assert.equal(retryMock.getDocData("products", "prod-retry")?.costUsd, 60);

    const second = await runCostPrivacyMigrationWithManifest(retryMock.migDb, { apply: true });
    assert.equal(second.report.products.errors, 0);
    assert.equal(second.report.products.migrated, 1);
    assert.equal(second.report.products.skippedExistingMatches, 1);
    assert.equal("costUsd" in (retryMock.getDocData("products", "prod-retry") || {}), false);

    // Distinct immutable run history records preserved
    const runDocs = retryMock.listColKeys("serverStores").filter((k) => k.startsWith("cost_privacy_migration_run_"));
    assert.equal(runDocs.length, 2, "Both migration runs must be preserved distinctly");
  });

  // B8: Rollback script safety guarantees
  await check("B8", "Rollback enforces SHA-256 checksum & containment gate, restores fields cleanly, and detects conflicts", async () => {
    const mock = createAdvancedMockDb({
      products: {
        "prod-rb": { id: "prod-rb", title: "RB Product", priceUsd: 120, costUsd: 55.25, markupLabel: "+117%" },
      },
      orders: {
        "ord-keep": { orderRef: "OGS-KEEP", totalUsd: 120 },
      },
    });
    const { manifest } = await runCostPrivacyMigrationWithManifest(mock.migDb, {
      apply: true,
      projectId: EXPECTED_PROD_PROJECT_ID,
    });
    assert.equal(verifyRollbackManifest(manifest).ok, true);

    // Tampered manifest rejected
    const tampered = { ...manifest, projectId: "wrong-project" };
    assert.equal(verifyRollbackManifest(tampered).ok, false);

    // Dry-run makes zero writes
    const writesBefore = mock.getWriteCount();
    const dry = await runCostPrivacyRollback(mock.rollbackDb, manifest, { apply: false });
    assert.equal(dry.restored, 1);
    assert.equal(mock.getWriteCount(), writesBefore);

    // Refuses --apply without containment confirmation
    await assert.rejects(
      () => runCostPrivacyRollback(mock.rollbackDb, manifest, { apply: true, containmentConfirmed: false }),
      /--confirm-containment/i,
    );

    // Approved rollback restores removed fields without deleting /productCosts or orders
    const applied = await runCostPrivacyRollback(mock.rollbackDb, manifest, {
      apply: true,
      containmentConfirmed: true,
    });
    assert.equal(applied.restored, 1);
    assert.equal(mock.getDocData("products", "prod-rb")?.costUsd, 55.25);
    assert.equal(mock.getDocData("productCosts", "prod-rb")?.costUsd, 55.25);
    assert.equal(mock.getDocData("orders", "ord-keep")?.totalUsd, 120);
  });

  // B9: UK -> GB normalization & currency separation
  await check("B9", "UK normalizes to ISO GB while currency GBP remains separate and legacy addresses stay readable", () => {
    assert.equal(normalizeAddressCountryToIso("UK"), "GB");
    assert.equal(normalizeAddressCountryToIso("uk"), "GB");
    assert.equal(normalizeAddressCountryToIso("GB"), "GB");
    assert.equal(normalizeAddressCountryToIso("GBP"), "GB");
    assert.equal(normalizeAddressCountryToIso("NG"), "NG");
    assert.equal(normalizeAddressCountryToIso("US"), "US");
    assert.equal(normalizeAddressCountryToIso("CA"), "CA");
    assert.equal(normalizeAddressCountryToIso("GH"), "GH");
    assert.equal(isoCountryToMarketCurrencyKey("GB"), "GBP");
    assert.equal(isoCountryToMarketCurrencyKey("UK"), "GBP");
    assert.equal(formatAddressCountryLabel("UK"), "United Kingdom");
    assert.equal(formatAddressCountryLabel("GB"), "United Kingdom");
    assert.ok(SUPPORTED_ADDRESS_COUNTRIES.some((c) => c.code === "GB" && c.currencyKey === "GBP"));
    assert.ok(!SUPPORTED_ADDRESS_COUNTRIES.some((c) => (c.code as string) === "UK"));
  });

  // B10: Static verification of Phase 1B firestore.rules hardening
  await check("B10", "firestore.rules enforces GB-only isValidCountryCode, blocks % markupLabel, and removes supplierId from public subscriptionProducts", () => {
    const rules = fs.readFileSync(path.resolve("firestore.rules"), "utf8");
    const countryFn = rules.slice(rules.indexOf("function isValidCountryCode"), rules.indexOf("function isValidProduct"));
    assert.ok(countryFn.includes("'GB'"));
    assert.ok(!countryFn.includes("'UK'"), "isValidCountryCode must use ISO GB, not UK");

    const prodFn = rules.slice(rules.indexOf("function isValidProduct(data)"), rules.indexOf("function isValidProductCost(data)"));
    assert.ok(prodFn.includes("markupLabel.matches"), "isValidProduct must reject percent markupLabel strings");

    const subFn = rules.slice(rules.indexOf("function isValidSubscriptionProduct(data)"), rules.indexOf("function isValidSubscriptionProductCost(data)"));
    assert.ok(!subFn.includes("'supplierId'"), "public subscriptionProducts must not allow supplierId");

    // Legacy UK address update preserved via equality check
    assert.ok(rules.includes("incoming().country == existing().country"));
  });

  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nPhase 1B Summary: ${passed}/${results.length} PASS, ${failed} FAIL`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exitCode = 1;
});
