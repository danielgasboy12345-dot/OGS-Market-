/**
 * OGS Market — Phase 1K.1 Provider Integration Hardening Synthetic Tests
 *
 * Strictly synthetic / mocked fetchImpl responses and isolated temporary dirs.
 * Zero live network calls, zero real secrets, zero production Firebase access,
 * zero supplier orders, zero real charges.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createFlutterwavePaymentPlan,
  getPaymentEnvironmentMode,
  initializePaymentTransaction,
  listFlutterwavePaymentPlans,
  refundPaymentTransaction,
  testGatewayConnection,
  verifyPaymentTransaction,
} from "../server/payments.ts";
import {
  clearCjTokenCacheForTesting,
  clearFedExTokenCacheForTesting,
  getCjDropshippingIntegrationStatus,
  getFedExIntegrationStatus,
  getShip24IntegrationStatus,
  lookupCjDropshippingProduct,
  quoteFedExSandboxRates,
  resetProviderHealthForTesting,
  resetShip24CacheForTesting,
  trackParcelWithFedExSandbox,
  trackParcelWithShip24,
} from "../server/shippingTracking.ts";
import { getCarrierIntegrationsStatus } from "../server/suppliers.ts";
import { checkEnvironmentReadiness } from "./check-env-readiness.ts";

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function withEnv<T>(overrides: Record<string, string | undefined>, fn: () => Promise<T> | T): Promise<T> {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(overrides)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
}

function abortAfterMock(delayMs = 500): (url: string, init?: RequestInit) => Promise<Response> {
  return (_url, init) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(makeJsonResponse(200, { status: "success" })), delayMs);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
      });
    });
}

const basePaymentInput = {
  userId: "usr-synth-1k1",
  customerName: "Synthetic Tester",
  customerEmail: "synth-1k1@example.test",
  countryCode: "NGN" as const,
  displayCurrency: "NGN" as const,
  transactionCurrency: "NGN" as const,
  providerId: "flutterwave" as const,
  subtotalUsd: 25,
  shippingUsd: 0,
  discountUsd: 0,
  taxUsd: 0,
  totalUsd: 25,
  itemTitles: ["Synthetic Digital Pack"],
  divisions: ["digital"],
  shippingMethod: "Instant Digital Delivery",
  shippingAddressSummary: "Lagos, NG",
  authoritativeAmount: 40000,
  authoritativeCurrency: "NGN" as const,
};

async function runTests() {
  let passed = 0;

  // [K1] Flutterwave initializePaymentTransaction: AbortController timeout fails closed (NO silent harness fallback)
  await withEnv(
    {
      NODE_ENV: "test",
      VERCEL: undefined,
      PAYMENT_MODE: "test",
      FLW_SECRET_KEY: "FLWSECK_TEST-synth-canary-timeout-001",
    },
    async () => {
      assert.equal(getPaymentEnvironmentMode(), "test");
      const out = await initializePaymentTransaction({
        ...basePaymentInput,
        idempotencyKey: `IDEM-K1-${Date.now()}`,
        timeoutMs: 35,
        fetchImpl: abortAfterMock(500),
      });
      assert.equal(out.ok, false);
      if (!out.ok) {
        assert.equal(out.status, 504);
        assert.equal(out.code, "FLW_INIT_TIMEOUT");
        assert.ok(out.error.toLowerCase().includes("timed out"));
        assert.equal(out.error.includes("FLWSECK_TEST-synth-canary-timeout-001"), false);
      }
      passed += 1;
      console.log("PASS [K1]: Flutterwave initialize timeout fails closed with 504 & no silent harness fallback");
    },
  );

  // [K2] Flutterwave initialize HTTP error sanitizes secret & refuses silent fallback; live key blocked
  await withEnv(
    {
      NODE_ENV: "test",
      VERCEL: undefined,
      FLW_SECRET_KEY: "FLWSECK_TEST-synth-canary-err-002",
    },
    async () => {
      const errOut = await initializePaymentTransaction({
        ...basePaymentInput,
        idempotencyKey: `IDEM-K2-ERR-${Date.now()}`,
        fetchImpl: async () =>
          makeJsonResponse(500, {
            status: "error",
            message: "Upstream failure with Bearer FLWSECK_TEST-synth-canary-err-002 leaked",
          }),
      });
      assert.equal(errOut.ok, false);
      if (!errOut.ok) {
        assert.equal(errOut.status, 502);
        assert.equal(errOut.code, "FLW_INIT_API_ERROR");
        assert.equal(errOut.error.includes("FLWSECK_TEST-synth-canary-err-002"), false);
        assert.ok(errOut.error.includes("REDACTED"));
      }
    },
  );
  await withEnv(
    {
      NODE_ENV: "test",
      VERCEL: undefined,
      FLW_SECRET_KEY: "FLWSECK-live-blocked-synth-003",
    },
    async () => {
      const liveBlocked = await initializePaymentTransaction({
        ...basePaymentInput,
        idempotencyKey: `IDEM-K2-LIVE-${Date.now()}`,
        fetchImpl: async () => {
          throw new Error("Must never call Flutterwave with live key in test mode");
        },
      });
      assert.equal(liveBlocked.ok, false);
      if (!liveBlocked.ok) {
        assert.equal(liveBlocked.status, 403);
        assert.equal(liveBlocked.code, "LIVE_KEY_BLOCKED");
      }
      passed += 1;
      console.log("PASS [K2]: Flutterwave HTTP errors sanitize secrets (no fallback) & live keys remain blocked");
    },
  );

  // [K3] Explicit offline synthetic harness works in non-prod & is ignored in production
  await withEnv(
    {
      NODE_ENV: "test",
      VERCEL: undefined,
      FLW_SECRET_KEY: "FLWSECK_TEST-synth-canary-harness-004",
    },
    async () => {
      const explicitOffline = await initializePaymentTransaction({
        ...basePaymentInput,
        idempotencyKey: `IDEM-K3-OFF-${Date.now()}`,
        useOfflineHarness: true,
        fetchImpl: async () => {
          throw new Error("Should not call fetch when explicit offline harness is enabled in non-prod");
        },
      });
      assert.equal(explicitOffline.ok, true);
      if (explicitOffline.ok) {
        assert.equal(explicitOffline.transaction.mode, "test_sandbox_harness");
      }
    },
  );
  await withEnv(
    {
      NODE_ENV: "production",
      VERCEL: undefined,
      FLW_SECRET_KEY: "FLWSECK_TEST-synth-canary-prod-005",
    },
    async () => {
      const prodIgnored = await initializePaymentTransaction({
        ...basePaymentInput,
        idempotencyKey: `IDEM-K3-PROD-${Date.now()}`,
        useOfflineHarness: true,
        fetchImpl: async () => makeJsonResponse(503, { status: "error", message: "Service unavailable" }),
      });
      assert.equal(prodIgnored.ok, false, "useOfflineHarness must be ignored in production");
      passed += 1;
      console.log("PASS [K3]: Explicit offline harness works in non-prod and is disabled in production");
    },
  );

  // [K4] Flutterwave idempotency & NGN/USD/GBP preserved with provider_sandbox success
  await withEnv(
    {
      NODE_ENV: "test",
      VERCEL: undefined,
      FLW_SECRET_KEY: "FLWSECK_TEST-synth-canary-ok-006",
    },
    async () => {
      for (const cur of ["NGN", "USD", "GBP"] as const) {
        const idemKey = `IDEM-K4-${cur}-${Date.now()}`;
        const first = await initializePaymentTransaction({
          ...basePaymentInput,
          countryCode: cur,
          displayCurrency: cur,
          transactionCurrency: cur,
          authoritativeCurrency: cur,
          authoritativeAmount: cur === "NGN" ? 40000 : 25,
          idempotencyKey: idemKey,
          fetchImpl: async () =>
            makeJsonResponse(200, {
              status: "success",
              data: { link: `https://checkout.flutterwave.com/v3/hosted/pay/synth-${cur}` },
            }),
        });
        assert.equal(first.ok, true);
        if (first.ok) {
          assert.equal(first.transaction.mode, "provider_sandbox");
          assert.ok(first.transaction.authorizationUrl?.includes(`synth-${cur}`));
        }
        const dup = await initializePaymentTransaction({
          ...basePaymentInput,
          countryCode: cur,
          displayCurrency: cur,
          transactionCurrency: cur,
          authoritativeCurrency: cur,
          authoritativeAmount: cur === "NGN" ? 40000 : 25,
          idempotencyKey: idemKey,
          fetchImpl: async () => {
            throw new Error("Duplicate idempotency key must not re-call Flutterwave");
          },
        });
        assert.equal(dup.ok, true);
        if (dup.ok) assert.equal(dup.duplicateIdempotent, true);
      }
      passed += 1;
      console.log("PASS [K4]: Flutterwave NGN/USD/GBP provider_sandbox init & idempotency preserved");
    },
  );

  // [K5] Timeouts verified on Flutterwave balance test, verify, refund, list plans, create plan
  await withEnv(
    {
      NODE_ENV: "test",
      VERCEL: undefined,
      FLW_SECRET_KEY: "FLWSECK_TEST-synth-canary-tmo-007",
    },
    async () => {
      const bal = await testGatewayConnection("flutterwave", "admin@example.test", {
        timeoutMs: 30,
        fetchImpl: abortAfterMock(500),
      });
      assert.equal(bal.ok, false);
      assert.equal(bal.status, "timeout");

      const plans = await listFlutterwavePaymentPlans({ timeoutMs: 30, fetchImpl: abortAfterMock(500) });
      assert.equal(plans.ok, false);
      assert.equal(plans.statusCode, 504);

      const createdPlan = await createFlutterwavePaymentPlan({
        name: "Synth Plan",
        amount: 10,
        currency: "USD",
        interval: "monthly",
        adminEmail: "admin@example.test",
        timeoutMs: 30,
        fetchImpl: abortAfterMock(500),
      });
      assert.equal(createdPlan.ok, false);
      assert.equal(createdPlan.statusCode, 504);

      const initTx = await initializePaymentTransaction({
        ...basePaymentInput,
        idempotencyKey: `IDEM-K5-${Date.now()}`,
        fetchImpl: async () =>
          makeJsonResponse(200, { status: "success", data: { link: "https://checkout.flutterwave.com/pay/k5" } }),
      });
      assert.equal(initTx.ok, true);
      if (initTx.ok) {
        const ver = await verifyPaymentTransaction({
          txRef: initTx.transaction.txRef,
          timeoutMs: 30,
          fetchImpl: abortAfterMock(500),
        });
        assert.equal(ver.verified, false);
        assert.ok((ver.error || "").toLowerCase().includes("timed out"));

        // Verify a succeeded transaction with numeric providerReference, then verify refund timeout fails closed
        const okVer = await verifyPaymentTransaction({
          txRef: initTx.transaction.txRef,
          fetchImpl: async () =>
            makeJsonResponse(200, {
              status: "success",
              data: {
                id: 987654,
                status: "successful",
                tx_ref: initTx.transaction.txRef,
                currency: "NGN",
                amount: 40000,
              },
            }),
        });
        assert.equal(okVer.verified, true);

        const refTmo = await refundPaymentTransaction({
          txRef: initTx.transaction.txRef,
          adminEmail: "admin@example.test",
          reason: "Synthetic timeout check",
          timeoutMs: 30,
          fetchImpl: abortAfterMock(500),
        });
        assert.equal(refTmo.ok, false);
        assert.equal(refTmo.statusCode, 504);
      }
      passed += 1;
      console.log("PASS [K5]: Flutterwave AbortController timeouts verified on balances, verify, refund & payment-plans");
    },
  );

  // [K6] Accurate integration statuses (never claims live_connected from env var presence alone)
  await withEnv(
    {
      CJ_DROPSHIPPING_API_KEY: "cj_synth_unverified_key",
      SHIP24_API_KEY: "s24_synth_unverified_key",
      FEDEX_API_KEY: "fdx_synth_unverified_id",
      FEDEX_SECRET_KEY: "fdx_synth_unverified_secret",
      FEDEX_ENV: "sandbox",
      NODE_ENV: "test",
      VERCEL: undefined,
    },
    () => {
      resetProviderHealthForTesting();
      resetShip24CacheForTesting();
      const cj = getCjDropshippingIntegrationStatus();
      const s24 = getShip24IntegrationStatus();
      const fdx = getFedExIntegrationStatus();
      assert.equal(cj.integrationStatus, "configured_unverified");
      assert.equal(s24.integrationStatus, "configured_unverified");
      assert.equal(s24.webhookSupported, false);
      assert.equal(fdx.integrationStatus, "configured_unverified");
      const allCarriers = getCarrierIntegrationsStatus();
      assert.equal(
        allCarriers.some((c) => (c.integrationStatus as string) === "live_connected"),
        false,
        "No carrier may claim live_connected from env presence alone",
      );
      passed += 1;
      console.log("PASS [K6]: Provider statuses report configured_unverified until verified handshake (zero false live_connected)");
    },
  );

  // [K7] CJdropshipping API v2.0 product & variant lookup adapter (read-only, CJ-Access-Token)
  await withEnv({ CJ_DROPSHIPPING_API_KEY: "cj_synth_prod_key_001" }, async () => {
    resetProviderHealthForTesting();
    clearCjTokenCacheForTesting();
    const seenHeaders: Record<string, string>[] = [];
    const seenUrls: string[] = [];

    const detail = await lookupCjDropshippingProduct({
      pid: "CJ-PID-12345",
      fetchImpl: async (url, init) => {
        seenUrls.push(url);
        const h = (init?.headers || {}) as Record<string, string>;
        seenHeaders.push(h);
        if (url.includes("getAccessToken")) {
          return makeJsonResponse(200, { result: true, data: { accessToken: "cj_tok_prod_1" } });
        }
        return makeJsonResponse(200, {
          result: true,
          code: 200,
          data: {
            pid: "CJ-PID-12345",
            productSku: "SKU-ANC-01",
            productNameEn: "Studio Headphones",
            productImage: "https://cf.cjdropshipping.com/img.png",
            categoryName: "Audio",
            sellPrice: "18.50",
            productWeight: "420",
            variants: [
              {
                vid: "VID-BLK-01",
                variantSku: "SKU-ANC-01-BLK",
                variantNameEn: "Matte Black",
                variantSellPrice: "18.50",
                variantWeight: "420",
              },
            ],
          },
        });
      },
    });
    assert.equal(detail.ok, true);
    if (detail.ok) {
      assert.equal(detail.products.length, 1);
      assert.equal(detail.products[0]?.variants[0]?.vid, "VID-BLK-01");
      assert.equal(detail.products[0]?.variants[0]?.variantWeightGrams, 420);
    }
    assert.ok(seenUrls.some((u) => u.includes("/api2.0/v1/product/query?pid=CJ-PID-12345")));
    assert.ok(seenHeaders.some((h) => h["CJ-Access-Token"] === "cj_tok_prod_1"));
    assert.ok(seenUrls.every((u) => !u.includes("createOrder")));
    assert.equal(getCjDropshippingIntegrationStatus().integrationStatus, "verified");

    const listRes = await lookupCjDropshippingProduct({
      keyword: "earbuds",
      pageSize: 5,
      fetchImpl: async (url) => {
        if (url.includes("getAccessToken")) {
          return makeJsonResponse(200, { result: true, data: { accessToken: "cj_tok_prod_1" } });
        }
        assert.ok(url.includes("/api2.0/v1/product/list?productNameEn=earbuds"));
        return makeJsonResponse(200, {
          result: true,
          code: 200,
          data: { list: [{ pid: "P-1", productNameEn: "Mini Earbuds", variants: [] }] },
        });
      },
    });
    assert.equal(listRes.ok, true);

    const rateRes = await lookupCjDropshippingProduct({
      keyword: "watch",
      fetchImpl: async (url) => {
        if (url.includes("getAccessToken")) {
          return makeJsonResponse(200, { result: true, data: { accessToken: "cj_tok_prod_1" } });
        }
        return makeJsonResponse(200, { result: false, code: 1600200, data: null });
      },
    });
    assert.equal(rateRes.ok, false);
    if (!rateRes.ok) assert.equal(rateRes.code, "CJ_RATE_LIMITED");
    assert.equal(getCjDropshippingIntegrationStatus().integrationStatus, "degraded");
    passed += 1;
    console.log("PASS [K7]: CJ API v2.0 product query/list returns real vids, uses CJ-Access-Token & updates health");
  });

  // [K8] FedEx sandbox OAuth, rate quotes, tracking, timeout & production block
  await withEnv(
    {
      FEDEX_API_KEY: "fdx_synth_id_001",
      FEDEX_SECRET_KEY: "fdx_synth_secret_001",
      FEDEX_ENV: "production",
    },
    async () => {
      const blockedRate = await quoteFedExSandboxRates({
        shipperCountryCode: "US",
        recipientCountryCode: "GB",
        weightKg: 1.5,
        fetchImpl: async () => {
          throw new Error("Must never call production FedEx endpoint");
        },
      });
      assert.equal(blockedRate.available, false);
      if (!blockedRate.available) assert.equal(blockedRate.code, "FEDEX_PRODUCTION_BLOCKED");

      const blockedTrack = await trackParcelWithFedExSandbox({
        trackingNumber: "794644790138",
        fetchImpl: async () => {
          throw new Error("Must never call production FedEx endpoint");
        },
      });
      assert.equal(blockedTrack.ok, false);
      assert.equal(blockedTrack.status, "production_blocked");
    },
  );
  await withEnv(
    {
      FEDEX_API_KEY: "fdx_synth_id_002",
      FEDEX_SECRET_KEY: "fdx_synth_secret_002",
      FEDEX_ACCOUNT_NUMBER: "740561073",
      FEDEX_ENV: "sandbox",
    },
    async () => {
      resetProviderHealthForTesting();
      clearFedExTokenCacheForTesting();
      const urls: string[] = [];
      const quote = await quoteFedExSandboxRates({
        shipperCountryCode: "US",
        shipperPostalCode: "38118",
        recipientCountryCode: "GB",
        recipientPostalCode: "SW1A1AA",
        weightKg: 2.0,
        fetchImpl: async (url) => {
          urls.push(url);
          if (url.includes("/oauth/token")) {
            return makeJsonResponse(200, { access_token: "fdx_tok_sbx", expires_in: 3600 });
          }
          return makeJsonResponse(200, {
            output: {
              rateReplyDetails: [
                {
                  serviceType: "INTERNATIONAL_PRIORITY",
                  serviceName: "FedEx International Priority",
                  ratedShipmentDetails: [{ totalNetCharge: 48.25, currency: "USD" }],
                },
                {
                  serviceType: "INVALID_ZERO",
                  serviceName: "Invalid",
                  ratedShipmentDetails: [{ totalNetCharge: 0, currency: "USD" }],
                },
              ],
            },
          });
        },
      });
      assert.equal(quote.available, true);
      if (quote.available) {
        assert.equal(quote.environment, "sandbox");
        assert.equal(quote.options.length, 1);
        assert.equal(quote.options[0]?.totalNetCharge, 48.25);
        assert.equal(quote.options[0]?.quoteSource, "fedex_sandbox_api");
      }
      assert.ok(urls.every((u) => u.startsWith("https://apis-sandbox.fedex.com/")));
      assert.ok(urls.every((u) => !u.includes("/ship/v1/")));
      assert.equal(getFedExIntegrationStatus().integrationStatus, "verified");

      const trk = await trackParcelWithFedExSandbox({
        trackingNumber: "794644790138",
        fetchImpl: async (url) => {
          if (url.includes("/oauth/token")) {
            return makeJsonResponse(200, { access_token: "fdx_tok_sbx", expires_in: 3600 });
          }
          return makeJsonResponse(200, {
            output: {
              completeTrackResults: [
                {
                  trackResults: [
                    {
                      latestStatusDetail: { description: "In transit" },
                      scanEvents: [
                        {
                          date: "2026-12-24T10:00:00Z",
                          eventDescription: "Departed FedEx hub",
                          derivedStatus: "IT",
                          scanLocation: { city: "Memphis", countryCode: "US" },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          });
        },
      });
      assert.equal(trk.ok, true);
      assert.equal(trk.events.length, 1);
      assert.equal(trk.events[0]?.location, "Memphis, US");

      const tmo = await trackParcelWithFedExSandbox({
        trackingNumber: "794644790139",
        timeoutMs: 30,
        fetchImpl: abortAfterMock(500),
      });
      assert.equal(tmo.ok, false);
      assert.equal(tmo.status, "timeout");
      assert.equal(getFedExIntegrationStatus().integrationStatus, "degraded");
      passed += 1;
      console.log("PASS [K8]: FedEx sandbox OAuth, rate quote, tracking, timeout & production block verified");
    },
  );

  // [K9] Ship24 quota persists across local restart reload & fails closed in production without durable Firestore
  await withEnv({ NODE_ENV: "test", VERCEL: undefined, SHIP24_API_KEY: "s24_synth_persist_001", SHIP24_MONTHLY_LIMIT: "1" }, async () => {
    resetShip24CacheForTesting();
    const first = await trackParcelWithShip24({
      trackingNumber: "PERSIST123456",
      destinationCountry: "US",
      fetchImpl: async () =>
        makeJsonResponse(200, {
          data: {
            trackings: [
              {
                tracker: { trackerId: "trk-p1" },
                events: [{ eventId: "e1", occurrenceDatetime: "2026-12-24T09:00:00Z", status: "In transit" }],
              },
            ],
          },
        }),
    });
    assert.equal(first.ok, true);
    // Simulate process restart by reloading from persisted local cache file
    resetShip24CacheForTesting({ reloadFromDisk: true });
    assert.equal(getShip24IntegrationStatus().monthlyQuotaUsed, 1);
    const blockedAfterRestart = await trackParcelWithShip24({
      trackingNumber: "PERSIST999999",
      destinationCountry: "US",
      fetchImpl: async () => {
        throw new Error("Quota must persist across restart and block second tracker");
      },
    });
    assert.equal(blockedAfterRestart.status, "quota_exhausted");
  });
  await withEnv({ NODE_ENV: "production", VERCEL: "1", SHIP24_API_KEY: "s24_synth_prod_001" }, async () => {
    const prodGuard = await trackParcelWithShip24({
      trackingNumber: "PRODBLOCKED123",
      destinationCountry: "GB",
      fetchImpl: async () => {
        throw new Error("Must fail closed without durable Firestore in production");
      },
    });
    assert.equal(prodGuard.ok, false);
    assert.equal(prodGuard.status, "quota_persistence_unavailable");
    assert.equal(getShip24IntegrationStatus().quotaPersistenceMode, "unpersisted_memory");
    assert.equal(getShip24IntegrationStatus().webhookSupported, false);
    passed += 1;
    console.log("PASS [K9]: Ship24 quota survives restart locally, fails closed in prod without Firestore & webhook explicitly deferred");
  });

  // [K10] Safe environment readiness checker distinguishes process vs dotenv, flags placeholders & leaks zero values
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ogs-env-check-"));
    try {
      const secretCanaryProc = "FLWSECK_TEST-SUPER-SECRET-CANARY-PROC";
      const secretCanaryFile = "cj_SUPER_SECRET_CANARY_FILE_9876";
      fs.writeFileSync(
        path.join(tmpDir, ".env.local"),
        `CJ_DROPSHIPPING_API_KEY="${secretCanaryFile}"\nSHIP24_API_KEY="MY_PLACEHOLDER_KEY"\n`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, ".gitignore"),
        ".env*\n!.env.example\n*service-account*.json\n*.ogsbackup.enc\n*rollback-manifest*.json\n.tmp/\n",
        "utf8",
      );
      const report = checkEnvironmentReadiness({
        projectRoot: tmpDir,
        processEnv: { FLW_SECRET_KEY: secretCanaryProc },
      });
      const json = JSON.stringify(report);
      assert.equal(json.includes(secretCanaryProc), false, "Must never leak process env secret value");
      assert.equal(json.includes(secretCanaryFile), false, "Must never leak dotenv secret value");
      assert.equal(report.variables.find((v) => v.name === "FLW_SECRET_KEY")?.processEnv, "SET");
      assert.equal(report.variables.find((v) => v.name === "CJ_DROPSHIPPING_API_KEY")?.dotenvFiles[".env.local"], "SET");
      assert.equal(report.variables.find((v) => v.name === "SHIP24_API_KEY")?.effectiveLocalState, "PLACEHOLDER");
      assert.equal(report.variables.find((v) => v.name === "FEDEX_API_KEY")?.effectiveLocalState, "UNSET");
      assert.equal(report.vercel.cloudSecretsVisibility, "NOT_VISIBLE_FROM_LOCAL_SCRIPT");
      assert.equal(report.gitignoreProtections.protectsDotEnv, true);
      assert.equal(report.excludedDeprecatedVars.includes("DHL_API_KEY"), true);
      assert.equal(report.excludedDeprecatedVars.includes("UPS_API_KEY"), true);
      passed += 1;
      console.log("PASS [K10]: Safe env readiness checker reports SET/PLACEHOLDER/UNSET across sources with zero secret leaks");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  console.log(`\nALL ${passed}/10 PHASE 1K.1 HARDENING TESTS PASSED.`);
}

void runTests().catch((err) => {
  console.error("PHASE 1K.1 TEST FAILED:", err);
  process.exitCode = 1;
});
