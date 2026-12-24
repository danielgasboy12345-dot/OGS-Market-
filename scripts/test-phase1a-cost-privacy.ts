import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  getAdminSubscriptionsOverview,
  getPublicSubscriptionCatalog,
  getSubscriptionAnalyticsSummary,
  toPrivateSubscriptionCostDoc,
  toPublicSubscriptionFirestoreDoc,
  upsertSubscriptionProduct,
} from "../server/subscriptions.ts";
import {
  runCostPrivacyMigration,
  type MinimalMigrationDb,
} from "./migrate-private-costs.ts";
import {
  INITIAL_ADDRESSES,
  formatAddressCountryLabel,
  isoCountryToMarketCurrencyKey,
  normalizeAddressCountryToIso,
} from "../src/data/catalog.ts";

function readFile(rel: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
}

function createMockMigrationDb(seed: Record<string, Record<string, Record<string, unknown>>>) {
  const store = new Map<string, Map<string, Record<string, unknown>>>();
  for (const [col, docs] of Object.entries(seed)) {
    const m = new Map<string, Record<string, unknown>>();
    for (const [id, data] of Object.entries(docs)) {
      m.set(id, JSON.parse(JSON.stringify(data)));
    }
    store.set(col, m);
  }
  let writeCount = 0;

  const db: MinimalMigrationDb = {
    async listCollectionDocs(collectionName) {
      const m = store.get(collectionName) || new Map();
      return Array.from(m.entries()).map(([id, data]) => ({
        id,
        exists: true,
        data: () => JSON.parse(JSON.stringify(data)),
      }));
    },
    async getDoc(collectionName, docId) {
      const m = store.get(collectionName);
      const doc = m?.get(docId);
      return {
        id: docId,
        exists: Boolean(doc),
        data: () => (doc ? JSON.parse(JSON.stringify(doc)) : undefined),
      };
    },
    async setDocMerge(collectionName, docId, payload) {
      writeCount++;
      if (!store.has(collectionName)) store.set(collectionName, new Map());
      const m = store.get(collectionName)!;
      const prev = m.get(docId) || {};
      m.set(docId, { ...prev, ...JSON.parse(JSON.stringify(payload)) });
    },
    async deleteFields(collectionName, docId, fields) {
      writeCount++;
      const m = store.get(collectionName);
      const prev = m?.get(docId);
      if (!prev) return;
      const next = { ...prev };
      for (const f of fields) delete next[f];
      m!.set(docId, next);
    },
  };

  return {
    db,
    getWriteCount: () => writeCount,
    getDocData: (col: string, id: string) => store.get(col)?.get(id),
  };
}

// Mirror of firestore.rules isValidCountryCode() for deterministic validation tests
function evalIsValidCountryCode(code: unknown): boolean {
  return (
    typeof code === "string" &&
    code.length === 2 &&
    /^[A-Z]{2}$/.test(code) &&
    ["NG", "GB", "US", "CA", "GH"].includes(code)
  );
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
      console.error(`FAIL [${id}] ${name}: ${detail}`);
    }
  };

  const overviewBefore = getAdminSubscriptionsOverview();
  const sampleSupplier = overviewBefore.suppliers[0];
  assert.ok(sampleSupplier, "expected at least one subscription supplier");
  let createdProductId = "";

  // 1. Public subscription catalog omits confidential cost & profit fields
  await check("P1", "Public subscription catalog excludes supplierCostUsd, estimatedProfitUsd & SKU", () => {
    const pub = getPublicSubscriptionCatalog();
    assert.ok(pub.publishedProducts.length > 0, "expected published subscription products");
    for (const item of pub.publishedProducts) {
      const rec = item as Record<string, unknown>;
      assert.equal("supplierCostUsd" in rec, false);
      assert.equal("estimatedProfitUsd" in rec, false);
      assert.equal("costUsd" in rec, false);
      assert.equal("supplierProductSku" in rec, false);
      assert.equal("supplierId" in rec, false);
      assert.ok(typeof item.priceUsd === "number" && item.priceUsd > 0);
    }
  });

  // 2–4. Firestore rules isolate /subscriptionProductCosts strictly to Super Admin & block cost fields on public docs
  await check("P2", "firestore.rules denies public & ordinary customers on /subscriptionProductCosts and allows Super Admin only", () => {
    const rules = readFile("firestore.rules");
    const subCostIdx = rules.indexOf("match /subscriptionProductCosts/{productId}");
    assert.ok(subCostIdx !== -1, "missing /subscriptionProductCosts rule block");
    const block = rules.slice(subCostIdx, rules.indexOf("match /subscriptionSuppliers/{supplierId}"));
    assert.ok(block.includes("allow get: if isValidId(productId) && isSuperAdmin();"));
    assert.ok(block.includes("allow list: if isSuperAdmin();"));
    assert.ok(block.includes("allow create, update: if isValidId(productId) && isSuperAdmin()"));
    assert.ok(block.includes("allow delete: if isValidId(productId) && isSuperAdmin();"));
    assert.ok(!block.includes("true"), "must never allow public access");
    assert.ok(!block.includes("isSignedIn()"), "must never allow ordinary signed-in customer access");

    // Public /subscriptionProducts schema must forbid confidential fields
    const fnStart = rules.indexOf("function isValidSubscriptionProduct(data)");
    const fnEnd = rules.indexOf("function isValidSubscriptionProductCost(data)");
    assert.ok(fnStart !== -1 && fnEnd > fnStart);
    const pubFn = rules.slice(fnStart, fnEnd);
    assert.ok(!pubFn.includes("supplierCostUsd"), "public subscriptionProducts must reject supplierCostUsd");
    assert.ok(!pubFn.includes("estimatedProfitUsd"), "public subscriptionProducts must reject estimatedProfitUsd");
    assert.ok(!pubFn.includes("supplierProductSku"), "public subscriptionProducts must reject supplierProductSku");

    // Blueprint matches rules
    const bp = JSON.parse(readFile("firebase-blueprint.json"));
    assert.ok(bp.entities?.SubscriptionProductCost);
    assert.ok(bp.firestore?.["/subscriptionProductCosts/{productId}"]);
    assert.ok(!bp.entities?.SubscriptionProduct?.properties?.supplierCostUsd);
    assert.ok(!bp.entities?.SubscriptionProduct?.properties?.estimatedProfitUsd);
  });

  // 5–8. Subscription product create/update split mapping, audit redaction, pricing & analytics preservation
  await check("P3", "Subscription product create & update separate public/private payloads and redact cost from audit logs", () => {
    const created = upsertSubscriptionProduct({
      title: "Phase1A Privacy Test Plan",
      brand: "OGS Test",
      category: "Productivity Tools",
      description: "Test subscription plan for cost-privacy verification.",
      supplierId: sampleSupplier.id,
      supplierProductSku: "PRIV-SKU-987",
      durationDays: 30,
      sellingPriceUsd: 45,
      supplierCostUsd: 21.5,
      published: false,
      authorisedResaleConfirmed: true,
      adminEmail: "olamidegraphicstudio@gmail.com",
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    createdProductId = created.product.id;

    const pubDoc = toPublicSubscriptionFirestoreDoc(created.product) as unknown as Record<string, unknown>;
    assert.equal("supplierCostUsd" in pubDoc, false);
    assert.equal("estimatedProfitUsd" in pubDoc, false);
    assert.equal("supplierProductSku" in pubDoc, false);
    assert.equal("supplierId" in pubDoc, false);
    assert.equal(pubDoc.sellingPriceUsd, 45);

    const privDoc = toPrivateSubscriptionCostDoc(created.product);
    assert.equal(privDoc.productId, createdProductId);
    assert.equal(privDoc.supplierCostUsd, 21.5);
    assert.equal(privDoc.estimatedProfitUsd, 23.5);
    assert.equal(privDoc.supplierProductSku, "PRIV-SKU-987");

    // Update product and confirm public doc & checkout pricing stay consistent while audit hides wholesale cost
    const updated = upsertSubscriptionProduct({
      id: createdProductId,
      title: "Phase1A Privacy Test Plan Updated",
      category: "Productivity Tools",
      supplierId: sampleSupplier.id,
      supplierProductSku: "PRIV-SKU-987-V2",
      durationDays: 30,
      sellingPriceUsd: 50,
      supplierCostUsd: 22.75,
      published: true,
      authorisedResaleConfirmed: true,
      adminEmail: "olamidegraphicstudio@gmail.com",
    });
    assert.equal(updated.ok, true);
    if (!updated.ok) return;

    const pubCatalog = getPublicSubscriptionCatalog().publishedProducts;
    const matchedPub = pubCatalog.find((p) => p.id === createdProductId) as Record<string, unknown> | undefined;
    if (matchedPub) {
      assert.equal(matchedPub.priceUsd, 50);
      assert.equal("supplierCostUsd" in matchedPub, false);
      assert.equal("estimatedProfitUsd" in matchedPub, false);
    }

    const overviewAfter = getAdminSubscriptionsOverview();
    const recentAudits = overviewAfter.auditLogs.slice(0, 5);
    for (const a of recentAudits) {
      assert.ok(!a.detail.includes("21.5"), "audit log must not leak supplierCostUsd");
      assert.ok(!a.detail.includes("22.75"), "audit log must not leak updated supplierCostUsd");
      assert.ok(!a.detail.includes("23.5"), "audit log must not leak estimatedProfitUsd");
    }

    const analytics = getSubscriptionAnalyticsSummary();
    assert.equal(typeof analytics.totalSupplierCostUsd, "number");
    assert.equal(typeof analytics.estimatedNetProfitUsd, "number");
  });

  // 9–10. Migration script dry-run, apply (copy -> verify -> delete), confidential redaction & idempotent retry
  await check("P4", "Migration script dry-run performs zero writes and never leaks confidential values", async () => {
    const mock = createMockMigrationDb({
      subscriptionProducts: {
        "sub-legacy-1": {
          id: "sub-legacy-1",
          title: "Legacy Cloud Suite",
          sellingPriceUsd: 40,
          supplierCostUsd: 18.25,
          estimatedProfitUsd: 21.75,
          supplierProductSku: "SECRET-SKU-1",
          published: true,
        },
      },
      products: {
        "prod-legacy-1": {
          id: "prod-legacy-1",
          title: "Legacy Gadget",
          priceUsd: 99,
          costUsd: 42.1,
          markupLabel: "+135%",
          status: "published",
        },
      },
    });

    const dryReport = await runCostPrivacyMigration(mock.db, { apply: false });
    assert.equal(dryReport.mode, "dry-run");
    assert.equal(dryReport.subscriptionProducts.affected, 1);
    assert.equal(dryReport.subscriptionProducts.migrated, 0);
    assert.equal(dryReport.products.affected, 1);
    assert.equal(dryReport.products.migrated, 0);
    assert.equal(mock.getWriteCount(), 0, "dry-run must perform ZERO writes");

    const serialized = JSON.stringify(dryReport);
    assert.ok(!serialized.includes("18.25"));
    assert.ok(!serialized.includes("21.75"));
    assert.ok(!serialized.includes("42.1"));
    assert.ok(!serialized.includes("SECRET-SKU-1"));

    // Apply mode
    const applyReport = await runCostPrivacyMigration(mock.db, { apply: true });
    assert.equal(applyReport.subscriptionProducts.migrated, 1);
    assert.equal(applyReport.subscriptionProducts.verifiedCopies, 1);
    assert.equal(applyReport.products.migrated, 1);
    assert.equal(applyReport.products.verifiedCopies, 1);

    const cleanSub = mock.getDocData("subscriptionProducts", "sub-legacy-1")!;
    assert.equal(cleanSub.title, "Legacy Cloud Suite");
    assert.equal(cleanSub.sellingPriceUsd, 40);
    assert.equal("supplierCostUsd" in cleanSub, false);
    assert.equal("estimatedProfitUsd" in cleanSub, false);
    assert.equal("supplierProductSku" in cleanSub, false);

    const privSub = mock.getDocData("subscriptionProductCosts", "sub-legacy-1")!;
    assert.equal(privSub.supplierCostUsd, 18.25);
    assert.equal(privSub.estimatedProfitUsd, 21.75);
    assert.equal(privSub.supplierProductSku, "SECRET-SKU-1");

    const cleanProd = mock.getDocData("products", "prod-legacy-1")!;
    assert.equal(cleanProd.priceUsd, 99);
    assert.equal("costUsd" in cleanProd, false);
    assert.equal("markupLabel" in cleanProd, false);

    const privProd = mock.getDocData("productCosts", "prod-legacy-1")!;
    assert.equal(privProd.costUsd, 42.1);
    assert.equal(privProd.marginLabel, "+135%");

    // Idempotent retry — second run detects 0 affected & 0 migrated
    const writesBeforeRetry = mock.getWriteCount();
    const retryReport = await runCostPrivacyMigration(mock.db, { apply: true });
    assert.equal(retryReport.subscriptionProducts.affected, 0);
    assert.equal(retryReport.subscriptionProducts.migrated, 0);
    assert.equal(retryReport.products.affected, 0);
    assert.equal(retryReport.products.migrated, 0);
    // Only lock acquire/release + immutable run history doc write to serverStores (zero product/cost writes)
    assert.ok(mock.getWriteCount() - writesBeforeRetry <= 3);
  });

  // 11–12. Country validation separated from currency validation + legacy compatibility
  await check("P5", "isValidCountryCode accepts supported ISO codes, rejects currency codes & invalid strings, and preserves legacy address helpers", () => {
    const rules = readFile("firestore.rules");
    assert.ok(rules.includes("function isValidCountryCode(code)"));
    assert.ok(rules.includes("isValidCountryCode(incoming().country)"));
    assert.ok(rules.includes("incoming().country == existing().country"), "existing legacy addresses must stay updatable");
    const addrFnStart = rules.indexOf("function isValidSavedAddress(data, userId)");
    const addrFnEnd = rules.indexOf("function isValidOrder(data)");
    assert.ok(!rules.slice(addrFnStart, addrFnEnd).includes("isValidCurrency(data.country)"));

    for (const valid of ["NG", "GB", "US", "CA", "GH"]) {
      assert.equal(evalIsValidCountryCode(valid), true, `${valid} must be valid`);
    }
    for (const invalid of ["UK", "NGN", "USD", "GBP", "CAD", "GHS", "", "XX", "ZZ", "ng", "Mars", "123", null]) {
      assert.equal(evalIsValidCountryCode(invalid), false, `${String(invalid)} must be rejected`);
    }

    // Legacy normalization helpers
    assert.equal(normalizeAddressCountryToIso("NGN"), "NG");
    assert.equal(normalizeAddressCountryToIso("GBP"), "GB");
    assert.equal(normalizeAddressCountryToIso("UK"), "GB");
    assert.equal(normalizeAddressCountryToIso("USD"), "US");
    assert.equal(normalizeAddressCountryToIso("CAD"), "CA");
    assert.equal(normalizeAddressCountryToIso("GHS"), "GH");
    assert.equal(isoCountryToMarketCurrencyKey("NG"), "NGN");
    assert.equal(isoCountryToMarketCurrencyKey("GB"), "GBP");
    assert.equal(isoCountryToMarketCurrencyKey("US"), "USD");
    assert.equal(formatAddressCountryLabel("NG"), "Nigeria");
    assert.equal(formatAddressCountryLabel("NGN"), "Nigeria");
    assert.equal(formatAddressCountryLabel("GB"), "United Kingdom");

    // Seed addresses use ISO country codes
    for (const addr of INITIAL_ADDRESSES) {
      assert.equal(evalIsValidCountryCode(addr.country), true);
    }
  });

  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nPhase 1A Summary: ${passed}/${results.length} PASS, ${failed} FAIL`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error("Fatal Phase 1A test error:", err);
  process.exit(1);
});
