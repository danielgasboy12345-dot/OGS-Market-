/**
 * OGS Market — Phase 1C Real Firebase Firestore Emulator Security Rules Suite
 *
 * Uses @firebase/rules-unit-testing against an ISOLATED demo project
 * ("demo-ogs-market-security") on 127.0.0.1:8080 — CANNOT connect to production.
 *
 * Run via:
 *   export PATH="$HOME/.local/jre21/bin:$PATH" JAVA_HOME="$HOME/.local/jre21"
 *   firebase emulators:exec --project demo-ogs-market-security --only firestore "npx tsx scripts/test-firestore-emulator.ts"
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";

const DEMO_PROJECT_ID = "demo-ogs-market-security";
const SUPER_ADMIN_EMAIL = "olamidegraphicstudio@gmail.com";

function parseHostPort(): { host: string; port: number } {
  const raw = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
  const [host, portStr] = raw.split(":");
  const port = Number(portStr || "8080");
  if (!["127.0.0.1", "localhost"].includes(host)) {
    throw new Error(`Refusing non-local emulator host "${host}" — tests must remain strictly isolated.`);
  }
  return { host, port };
}

async function main() {
  const { host, port } = parseHostPort();
  const rules = fs.readFileSync(path.resolve("firestore.rules"), "utf8");

  const testEnv: RulesTestEnvironment = await initializeTestEnvironment({
    projectId: DEMO_PROJECT_ID,
    firestore: {
      rules,
      host,
      port,
    },
  });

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
    await testEnv.clearFirestore();

    // Seed baseline data using rules-disabled admin context
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      const now = serverTimestamp();

      await setDoc(doc(db, "products", "prod-pub-1"), {
        id: "prod-pub-1",
        title: "Ergonomic Desk",
        division: "physical",
        category: "Office",
        priceUsd: 249,
        markupLabel: "Standard",
        status: "published",
        stockCount: 5,
        createdAt: now,
        updatedAt: now,
      });

      await setDoc(doc(db, "productCosts", "prod-pub-1"), {
        productId: "prod-pub-1",
        costUsd: 112.5,
        marginLabel: "+121%",
        updatedAt: now,
      });

      await setDoc(doc(db, "subscriptionProducts", "sub-pub-1"), {
        id: "sub-pub-1",
        title: "Canva Pro Annual",
        brand: "Canva",
        category: "Creative Applications",
        durationDays: 365,
        sellingPriceUsd: 54,
        renewalSupported: true,
        availability: "available",
        published: true,
        authorisedResaleConfirmed: true,
        createdAt: now,
        updatedAt: now,
      });

      await setDoc(doc(db, "subscriptionProductCosts", "sub-pub-1"), {
        productId: "sub-pub-1",
        supplierId: "sub-sup-sandbox",
        supplierProductSku: "CANVA-SKU-12M",
        supplierCostUsd: 34,
        estimatedProfitUsd: 20,
        updatedAt: now,
      });

      // Ordinary staff admin (in /admins) — NOT Super Admin
      await setDoc(doc(db, "admins", "uid-staff-admin"), {
        uid: "uid-staff-admin",
        email: "staff@ogsmarket.example",
        role: "admin",
        createdAt: now,
      });

      // Legacy UK customer address (created before ISO GB enforcement)
      await setDoc(doc(db, "users", "uid-cust-1", "addresses", "addr-legacy-uk"), {
        userId: "uid-cust-1",
        label: "London Legacy",
        country: "UK",
        street: "10 Downing Street",
        city: "London",
        postal: "SW1A 2AA",
        phone: "+44 20 7946 0000",
        isPrimary: false,
        createdAt: now,
        updatedAt: now,
      });

      // Customer orders for isolation testing
      await setDoc(doc(db, "orders", "ord-cust-1"), {
        orderRef: "OGS-ORD-C1",
        userId: "uid-cust-1",
        customerName: "Customer One",
        customerEmail: "cust1@example.com",
        totalUsd: 54,
        currency: "USD",
        status: "confirmed",
        createdAt: now,
        updatedAt: now,
      });
      await setDoc(doc(db, "orders", "ord-cust-2"), {
        orderRef: "OGS-ORD-C2",
        userId: "uid-cust-2",
        customerName: "Customer Two",
        customerEmail: "cust2@example.com",
        totalUsd: 249,
        currency: "USD",
        status: "confirmed",
        createdAt: now,
        updatedAt: now,
      });
    });

    const anonDb = testEnv.unauthenticatedContext().firestore();
    const cust1Db = testEnv
      .authenticatedContext("uid-cust-1", {
        email: "cust1@example.com",
        email_verified: true,
      })
      .firestore();
    const unauthAdminDb = testEnv
      .authenticatedContext("uid-fake-admin", {
        email: "fakeadmin@example.com",
        email_verified: true,
        admin: true, // arbitrary claim must NOT grant admin/superAdmin access
      })
      .firestore();
    const staffAdminDb = testEnv
      .authenticatedContext("uid-staff-admin", {
        email: "staff@ogsmarket.example",
        email_verified: true,
      })
      .firestore();
    const superAdminDb = testEnv
      .authenticatedContext("uid-super-admin", {
        email: SUPER_ADMIN_EMAIL,
        email_verified: true,
      })
      .firestore();

    // 1. Anonymous product catalog reads
    await check("E1", "Anonymous can read public /products catalog", async () => {
      const snap = await assertSucceeds(getDoc(doc(anonDb, "products", "prod-pub-1")));
      assert.equal(snap.data()?.title, "Ergonomic Desk");
      await assertSucceeds(getDocs(collection(anonDb, "products")));
    });

    // 2. Anonymous subscription catalog reads
    await check("E2", "Anonymous can read published /subscriptionProducts catalog", async () => {
      const snap = await assertSucceeds(getDoc(doc(anonDb, "subscriptionProducts", "sub-pub-1")));
      assert.equal(snap.data()?.title, "Canva Pro Annual");
      await assertSucceeds(
        getDocs(query(collection(anonDb, "subscriptionProducts"), where("published", "==", true))),
      );
    });

    // 3. Anonymous private cost collection reads
    await check("E3", "Anonymous denied read on /productCosts and /subscriptionProductCosts", async () => {
      await assertFails(getDoc(doc(anonDb, "productCosts", "prod-pub-1")));
      await assertFails(getDocs(collection(anonDb, "productCosts")));
      await assertFails(getDoc(doc(anonDb, "subscriptionProductCosts", "sub-pub-1")));
      await assertFails(getDocs(collection(anonDb, "subscriptionProductCosts")));
    });

    // 4. Authenticated ordinary customer private cost reads
    await check("E4", "Ordinary customer denied read on /productCosts and /subscriptionProductCosts", async () => {
      await assertFails(getDoc(doc(cust1Db, "productCosts", "prod-pub-1")));
      await assertFails(getDocs(collection(cust1Db, "productCosts")));
      await assertFails(getDoc(doc(cust1Db, "subscriptionProductCosts", "sub-pub-1")));
      await assertFails(getDocs(collection(cust1Db, "subscriptionProductCosts")));
    });

    // 5. Authorised Super Admin private cost reads
    await check("E5", "Verified Super Admin can read /productCosts and /subscriptionProductCosts", async () => {
      const pc = await assertSucceeds(getDoc(doc(superAdminDb, "productCosts", "prod-pub-1")));
      assert.equal(pc.data()?.costUsd, 112.5);
      const sc = await assertSucceeds(getDoc(doc(superAdminDb, "subscriptionProductCosts", "sub-pub-1")));
      assert.equal(sc.data()?.supplierCostUsd, 34);
    });

    // 6. Unauthorised administrator attempts (fake claim & ordinary staff admin on Super Admin only)
    await check("E6", "Unauthorised admin claim denied on private costs & catalog writes", async () => {
      await assertFails(getDoc(doc(unauthAdminDb, "productCosts", "prod-pub-1")));
      await assertFails(getDoc(doc(unauthAdminDb, "subscriptionProductCosts", "sub-pub-1")));
      await assertFails(
        updateDoc(doc(unauthAdminDb, "products", "prod-pub-1"), {
          priceUsd: 1,
          updatedAt: serverTimestamp(),
        }),
      );
      // Staff admin (/admins) cannot grant themselves Super Admin access to /subscriptionProductCosts
      await assertFails(getDoc(doc(staffAdminDb, "subscriptionProductCosts", "sub-pub-1")));
    });

    // 7. Public document creation containing supplierCostUsd
    await check("E7", "Even Super Admin cannot create public /subscriptionProducts with supplierCostUsd or supplierId", async () => {
      await assertFails(
        setDoc(doc(superAdminDb, "subscriptionProducts", "sub-leak-test"), {
          id: "sub-leak-test",
          title: "Leaky Plan",
          category: "Creative Applications",
          durationDays: 30,
          sellingPriceUsd: 20,
          supplierCostUsd: 10,
          renewalSupported: true,
          availability: "available",
          published: true,
          authorisedResaleConfirmed: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        setDoc(doc(superAdminDb, "subscriptionProducts", "sub-supid-test"), {
          id: "sub-supid-test",
          title: "SupplierId Plan",
          category: "Creative Applications",
          supplierId: "sub-sup-sandbox",
          durationDays: 30,
          sellingPriceUsd: 20,
          renewalSupported: true,
          availability: "available",
          published: true,
          authorisedResaleConfirmed: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
    });

    // 8. Public document updates containing estimatedProfitUsd
    await check("E8", "Public /subscriptionProducts update with estimatedProfitUsd is denied", async () => {
      await assertFails(
        updateDoc(doc(superAdminDb, "subscriptionProducts", "sub-pub-1"), {
          estimatedProfitUsd: 20,
          updatedAt: serverTimestamp(),
        }),
      );
    });

    // 9. Public product writes containing confidential markup percentages
    await check("E9", "Public /products write with percent markupLabel (+135%) or costUsd is denied; 'Standard' succeeds", async () => {
      await assertFails(
        updateDoc(doc(superAdminDb, "products", "prod-pub-1"), {
          markupLabel: "+135%",
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(doc(superAdminDb, "products", "prod-pub-1"), {
          costUsd: 99,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        updateDoc(doc(superAdminDb, "products", "prod-pub-1"), {
          markupLabel: "Standard",
          updatedAt: serverTimestamp(),
        }),
      );
    });

    // 10. Nested confidential field attempts on public documents
    await check("E10", "Public /products and /subscriptionProducts reject arbitrary nested pricing objects", async () => {
      await assertFails(
        updateDoc(doc(superAdminDb, "products", "prod-pub-1"), {
          pricing: { wholesaleCostUsd: 80 },
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(doc(superAdminDb, "subscriptionProducts", "sub-pub-1"), {
          internalMeta: { supplierCostUsd: 30 },
          updatedAt: serverTimestamp(),
        }),
      );
    });

    // 11. Customer address creation using GB, NG, US, CA, GH
    await check("E11", "Customer can create addresses with ISO country codes GB, NG, US, CA, GH", async () => {
      for (const code of ["GB", "NG", "US", "CA", "GH"]) {
        await assertSucceeds(
          setDoc(doc(cust1Db, "users", "uid-cust-1", "addresses", `addr-${code.toLowerCase()}`), {
            userId: "uid-cust-1",
            label: `${code} Home`,
            country: code,
            street: "123 Market St",
            city: "Test City",
            postal: "10001",
            phone: "+1 555 010 1000",
            isPrimary: false,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
        );
      }
    });

    // 12. New address creation using UK, USD, GBP, and invalid country values
    await check("E12", "New address creation rejects UK, USD, GBP, NGN, and invalid country codes", async () => {
      for (const bad of ["UK", "USD", "GBP", "NGN", "XX", "gb", ""]) {
        await assertFails(
          setDoc(doc(cust1Db, "users", "uid-cust-1", "addresses", `addr-bad-${bad || "empty"}`), {
            userId: "uid-cust-1",
            label: "Bad Country",
            country: bad,
            street: "123 Bad St",
            city: "Test City",
            postal: "10001",
            phone: "+1 555 010 1000",
            isPrimary: false,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
        );
      }
    });

    // 13. Existing legacy UK address updates
    await check("E13", "Legacy UK address remains readable and editable when country stays unchanged or upgrades to GB", async () => {
      const snap = await assertSucceeds(getDoc(doc(cust1Db, "users", "uid-cust-1", "addresses", "addr-legacy-uk")));
      assert.equal(snap.data()?.country, "UK");

      // Edit street while keeping legacy 'UK' country unchanged
      await assertSucceeds(
        updateDoc(doc(cust1Db, "users", "uid-cust-1", "addresses", "addr-legacy-uk"), {
          street: "11 Downing Street",
          updatedAt: serverTimestamp(),
        }),
      );

      // Upgrade legacy 'UK' -> ISO 'GB'
      await assertSucceeds(
        updateDoc(doc(cust1Db, "users", "uid-cust-1", "addresses", "addr-legacy-uk"), {
          country: "GB",
          updatedAt: serverTimestamp(),
        }),
      );
    });

    // 14. Customer order access isolation
    await check("E14", "Customer order access strictly isolated to owner; cross-customer read and client create denied", async () => {
      await assertSucceeds(getDoc(doc(cust1Db, "orders", "ord-cust-1")));
      await assertFails(getDoc(doc(cust1Db, "orders", "ord-cust-2")));
      await assertFails(getDoc(doc(anonDb, "orders", "ord-cust-1")));
      await assertFails(
        setDoc(doc(cust1Db, "orders", "ord-forged"), {
          orderRef: "OGS-FORGED",
          userId: "uid-cust-1",
          customerName: "Attacker",
          customerEmail: "cust1@example.com",
          totalUsd: 0,
          currency: "USD",
          status: "confirmed",
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(getDoc(doc(superAdminDb, "orders", "ord-cust-2")));
    });

    // 15. Subscription cost access isolation (including unauthenticated, customer, fake admin, staff admin, super admin writes)
    await check("E15", "Subscription cost writes restricted strictly to Super Admin with valid schema", async () => {
      await assertFails(
        setDoc(doc(cust1Db, "subscriptionProductCosts", "sub-pub-1"), {
          productId: "sub-pub-1",
          supplierCostUsd: 0,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        setDoc(doc(staffAdminDb, "subscriptionProductCosts", "sub-pub-1"), {
          productId: "sub-pub-1",
          supplierCostUsd: 1,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        setDoc(doc(superAdminDb, "subscriptionProductCosts", "sub-pub-1"), {
          productId: "sub-pub-1",
          supplierId: "sub-sup-sandbox",
          supplierProductSku: "CANVA-SKU-12M",
          supplierCostUsd: 35,
          estimatedProfitUsd: 19,
          updatedAt: serverTimestamp(),
        }),
      );
    });
  } finally {
    await testEnv.cleanup();
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nFirestore Emulator Rules Summary: ${passed}/${results.length} PASS, ${failed} FAIL`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error("Fatal emulator test error:", err);
  process.exitCode = 1;
});
