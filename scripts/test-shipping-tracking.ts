/**
 * OGS Market — Shipping, Delivery & Parcel Tracking Verification Suite (Revised)
 *
 * Uses strictly mocked fetchImpl responses and ephemeral synthetic env vars only.
 * Zero live network calls, zero live carrier purchases, zero real secrets,
 * zero production Firebase access.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import {
  TARGET_SHIPPING_COUNTRIES,
  clearCjTokenCacheForTesting,
  getCjDropshippingIntegrationStatus,
  getFedExIntegrationStatus,
  getShip24IntegrationStatus,
  normalizeShippingCountryCode,
  quoteCjDropshippingFreight,
  resetShip24CacheForTesting,
  sanitizeExternalTrackingUrl,
  sanitizeTrackingNumber,
  trackParcelWithCjDropshipping,
  trackParcelWithShip24,
} from "../server/shippingTracking.ts";
import { getCarrierIntegrationsStatus, quotePhysicalShipping } from "../server/suppliers.ts";
import { verifyEnvironment } from "./verify-prod-env.ts";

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

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr && typeof addr === "object") {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error("Could not allocate free port")));
      }
    });
  });
}

async function waitForServer(baseUrl: string, timeoutMs = 15_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.status < 500) return;
    } catch {
      // Wait and retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for local test server at ${baseUrl}`);
}

async function runTests() {
  let passed = 0;

  // [S1] DHL_API_KEY and UPS_API_KEY completely removed from validator & provider requirements
  await withEnv(
    {
      FEDEX_API_KEY: undefined,
      FEDEX_SECRET_KEY: undefined,
      FEDEX_ACCOUNT_NUMBER: undefined,
      SHIP24_API_KEY: undefined,
      CJ_DROPSHIPPING_API_KEY: undefined,
    },
    async () => {
      const envReport = await verifyEnvironment({}, { target: "production" });
      assert.equal(
        envReport.checks.some((c) => c.envVar.includes("DHL_API_KEY") || c.envVar.includes("UPS_API_KEY")),
        false,
        "DHL_API_KEY and UPS_API_KEY must be removed from configuration validator",
      );

      const carriers = getCarrierIntegrationsStatus();
      const dhl = carriers.find((c) => c.id === "dhl_express");
      const ups = carriers.find((c) => c.id === "ups");
      const fedex = carriers.find((c) => c.id === "fedex");
      const ship24 = carriers.find((c) => c.id === "ship24");
      const cj = carriers.find((c) => c.id === "cjdropshipping");
      const sandbox = carriers.find((c) => c.id === "skynet_sandbox");

      assert.ok(cj && cj.integrationStatus === "not_configured");
      assert.ok(ship24 && ship24.integrationStatus === "not_configured");
      assert.ok(dhl && dhl.missingRequirement.toLowerCase().includes("no direct dhl"));
      assert.ok(ups && ups.missingRequirement.toLowerCase().includes("no direct ups"));
      assert.ok(fedex && fedex.integrationStatus === "not_configured");
      assert.equal(sandbox, undefined, "Fake sandbox carrier should not appear in provider status");
      assert.equal(getCjDropshippingIntegrationStatus().readOnlyMode, true);
      assert.equal(getCjDropshippingIntegrationStatus().trackingEndpoint, "/api2.0/v1/logistic/trackInfo");
      passed += 1;
      console.log("PASS [S1]: DHL_API_KEY & UPS_API_KEY completely removed from validator & provider status");
    },
  );

  // [S2] FedEx REST OAuth 2.0 credential pair validation (Meter Number deprecated)
  await withEnv(
    {
      FEDEX_API_KEY: "SYNTH_FEDEX_KEY_CANARY",
      FEDEX_SECRET_KEY: undefined,
      FEDEX_ACCOUNT_NUMBER: undefined,
      FEDEX_ENV: "sandbox",
    },
    () => {
      const half = getFedExIntegrationStatus();
      assert.equal(half.detailStatus, "missing_secret");
      assert.equal(half.meterNumberRequired, false);
      assert.equal(JSON.stringify(half).includes("SYNTH_FEDEX_KEY_CANARY"), false);
    },
  );
  await withEnv(
    {
      FEDEX_API_KEY: "SYNTH_FEDEX_KEY_CANARY",
      FEDEX_SECRET_KEY: "SYNTH_FEDEX_SECRET_CANARY",
      FEDEX_ACCOUNT_NUMBER: "123456789",
      FEDEX_ENV: "production",
    },
    () => {
      const full = getFedExIntegrationStatus();
      assert.equal(full.detailStatus, "configured_production_blocked");
      assert.equal(full.integrationStatus, "unavailable");
      assert.equal(full.accountNumberConfigured, true);
      assert.equal(full.meterNumberRequired, false);
      const raw = JSON.stringify(full);
      assert.equal(raw.includes("SYNTH_FEDEX_KEY_CANARY"), false);
      assert.equal(raw.includes("SYNTH_FEDEX_SECRET_CANARY"), false);
      assert.equal(raw.includes("123456789"), false);
      passed += 1;
      console.log("PASS [S2]: FedEx OAuth pair status verified (meter number deprecated, zero leaks)");
    },
  );

  // [S3] Ship24 disabled gracefully when unset & quota exhaustion handled without billing
  await withEnv({ SHIP24_API_KEY: undefined }, async () => {
    resetShip24CacheForTesting();
    const res = await trackParcelWithShip24({
      trackingNumber: "1Z999AA10123456784",
      destinationCountry: "US",
      fetchImpl: async () => {
        throw new Error("Should not call fetch when SHIP24_API_KEY is unset");
      },
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, "not_configured");
    assert.ok(res.message.includes("Tracking unavailable"));
    assert.deepEqual(res.events, []);
  });

  await withEnv({ SHIP24_API_KEY: "s24_synth_canary_key_001", SHIP24_MONTHLY_LIMIT: "1" }, async () => {
    resetShip24CacheForTesting();
    let calls = 0;
    const okMock = async () => {
      calls += 1;
      return makeJsonResponse(200, {
        data: {
          trackings: [
            {
              tracker: { trackerId: "trk-1", trackingNumber: "1Z999AA10123456784" },
              shipment: { statusMilestone: "in_transit" },
              events: [
                {
                  eventId: "ev-1",
                  occurrenceDatetime: "2026-12-24T12:00:00Z",
                  status: "Departed facility",
                  statusMilestone: "in_transit",
                  location: "London, GB",
                  courierCode: "ups",
                },
              ],
            },
          ],
        },
      });
    };

    const first = await trackParcelWithShip24({
      trackingNumber: "1Z999AA10123456784",
      destinationCountry: "GB",
      fetchImpl: okMock,
    });
    assert.equal(first.ok, true);
    assert.equal(calls, 1);

    // Second distinct tracking number hits local monthly quota cap (1/1) without calling fetch
    const blocked = await trackParcelWithShip24({
      trackingNumber: "DHL-9988776655",
      destinationCountry: "NG",
      fetchImpl: okMock,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, "quota_exhausted");
    assert.equal(calls, 1);
    assert.equal(getShip24IntegrationStatus().integrationStatus, "degraded");
    assert.equal(getShip24IntegrationStatus().monthlyQuotaUsed, 1);

    // Mocked HTTP 402 from provider also maps to quota_exhausted cleanly
    resetShip24CacheForTesting();
    const http402 = await trackParcelWithShip24({
      trackingNumber: "FEDEX-123456789012",
      destinationCountry: "US",
      fetchImpl: async () => new Response("Quota exceeded", { status: 402 }),
    });
    assert.equal(http402.ok, false);
    assert.equal(http402.status, "quota_exhausted");
    assert.deepEqual(http402.events, []);
    assert.equal(JSON.stringify(http402).includes("s24_synth_canary_key_001"), false);
    passed += 1;
    console.log("PASS [S3]: Ship24 unset disable & monthly/HTTP-402 quota guards verified");
  });

  // [S4] Tracking number & external URL sanitization
  {
    assert.equal(sanitizeTrackingNumber("1z999aa10123456784").ok, true);
    assert.equal(sanitizeTrackingNumber("dhl-1234567890").ok, true);
    assert.equal(sanitizeTrackingNumber("AB").ok, false);
    assert.equal(sanitizeTrackingNumber("TEST").ok, false);
    assert.equal(sanitizeTrackingNumber("12345\r\nX-Injected:1").ok, false);
    assert.equal(sanitizeTrackingNumber("<script>alert(1)</script>").ok, false);

    assert.equal(
      sanitizeExternalTrackingUrl("https://www.dhl.com/global-en/home/tracking.html?tracking-id=1234567890"),
      "https://www.dhl.com/global-en/home/tracking.html?tracking-id=1234567890",
    );
    assert.equal(sanitizeExternalTrackingUrl("http://www.dhl.com/track/123"), undefined);
    assert.equal(sanitizeExternalTrackingUrl("javascript:alert(1)"), undefined);
    assert.equal(sanitizeExternalTrackingUrl("https://localhost:3000/track"), undefined);
    assert.equal(sanitizeExternalTrackingUrl("https://127.0.0.1/track"), undefined);
    assert.equal(sanitizeExternalTrackingUrl("https://192.168.1.10/track"), undefined);
    assert.equal(sanitizeExternalTrackingUrl("https://169.254.169.254/latest/meta-data/"), undefined);
    assert.equal(sanitizeExternalTrackingUrl("https://user:pass@dhl.com/track"), undefined);
    assert.equal(sanitizeExternalTrackingUrl("https://dhl.com/track\r\nHeader:evil"), undefined);
    passed += 1;
    console.log("PASS [S4]: Tracking number and external URL sanitization block injection/SSRF");
  }

  // [S5] Ship24 sorted event normalization, 30-min caching, and 404/429/timeout handling
  await withEnv({ SHIP24_API_KEY: "s24_synth_canary_key_002", SHIP24_MONTHLY_LIMIT: "10" }, async () => {
    resetShip24CacheForTesting();
    let fetchCount = 0;
    const validRes = await trackParcelWithShip24({
      trackingNumber: "JJD000222333444",
      destinationCountry: "UK",
      fetchImpl: async () => {
        fetchCount += 1;
        return makeJsonResponse(200, {
          data: {
            trackings: [
              {
                tracker: { trackerId: "trk-uk-1", trackingNumber: "JJD000222333444" },
                shipment: { statusMilestone: "out_for_delivery" },
                events: [
                  {
                    eventId: "older",
                    occurrenceDatetime: "2026-12-22T08:00:00Z",
                    status: "Picked up",
                    statusMilestone: "info_received",
                    location: "Lagos, NG",
                    courierCode: "dhl",
                  },
                  {
                    eventId: "newer",
                    occurrenceDatetime: "2026-12-24T14:30:00Z",
                    status: "Out for delivery",
                    statusMilestone: "out_for_delivery",
                    location: "Manchester, GB",
                    courierCode: "dhl",
                  },
                ],
              },
            ],
          },
        });
      },
    });
    assert.equal(validRes.ok, true);
    assert.equal(validRes.cached, false);
    assert.equal(validRes.events[0]?.eventId, "newer");
    assert.equal(validRes.events[1]?.eventId, "older");
    assert.equal(validRes.courierCode, "dhl");

    // Cache hit must NOT call fetchImpl again or increment quota
    const cachedRes = await trackParcelWithShip24({
      trackingNumber: "JJD000222333444",
      destinationCountry: "GB",
      fetchImpl: async () => {
        fetchCount += 1;
        throw new Error("Should have served from cache");
      },
    });
    assert.equal(cachedRes.ok, true);
    assert.equal(cachedRes.cached, true);
    assert.equal(fetchCount, 1);
    assert.equal(getShip24IntegrationStatus().monthlyQuotaUsed, 1);

    const notFoundRes = await trackParcelWithShip24({
      trackingNumber: "MISSING-999888",
      destinationCountry: "NG",
      fetchImpl: async () => new Response("Not found", { status: 404 }),
    });
    assert.equal(notFoundRes.ok, false);
    assert.equal(notFoundRes.status, "not_found");
    assert.deepEqual(notFoundRes.events, []);

    const rateLimitedRes = await trackParcelWithShip24({
      trackingNumber: "LIMIT-999888",
      destinationCountry: "CA",
      fetchImpl: async () => new Response("Too many requests", { status: 429 }),
    });
    assert.equal(rateLimitedRes.ok, false);
    assert.equal(rateLimitedRes.status, "rate_limited");
    assert.deepEqual(rateLimitedRes.events, []);

    const timeoutRes = await trackParcelWithShip24({
      trackingNumber: "TIMEOUT-999888",
      destinationCountry: "GH",
      fetchImpl: async () => {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      },
    });
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.status, "timeout");
    assert.deepEqual(timeoutRes.events, []);
    passed += 1;
    console.log("PASS [S5]: Ship24 normalization, cache hit, 404, 429, and timeout handling verified");
  });

  // [S6] CJdropshipping read-only freight quote adapter (zero live orders)
  await withEnv({ CJ_DROPSHIPPING_API_KEY: undefined }, async () => {
    clearCjTokenCacheForTesting();
    const unconf = await quoteCjDropshippingFreight({
      startCountryCode: "CN",
      endCountryCode: "NG",
      products: [{ vid: "vid-1", quantity: 1 }],
    });
    assert.equal(unconf.available, false);
    if (!unconf.available) {
      assert.equal(unconf.code, "CJ_NOT_CONFIGURED");
      assert.ok(unconf.reason.includes("Shipping quotation unavailable"));
    }
  });

  await withEnv({ CJ_DROPSHIPPING_API_KEY: "cj_synth_canary_key_001" }, async () => {
    const calledUrls: string[] = [];
    const okQuote = await quoteCjDropshippingFreight({
      startCountryCode: "CN",
      endCountryCode: "NG",
      products: [{ vid: "vid-100", quantity: 2 }],
      fetchImpl: async (url) => {
        calledUrls.push(url);
        if (url.includes("getAccessToken")) {
          return makeJsonResponse(200, {
            result: true,
            data: { accessToken: "cj_tok_synth", accessTokenExpiryDate: "2027-01-01T00:00:00Z" },
          });
        }
        return makeJsonResponse(200, {
          result: true,
          code: 200,
          data: [
            { logisticName: "CJPacket Ordinary", logisticPrice: "14.50", logisticPriceCn: "105.12", logisticAging: "8-15 days" },
            { logisticName: "Invalid Zero Rate", logisticPrice: 0, logisticAging: "5 days" },
            { logisticName: "Invalid Negative Rate", logisticPrice: -3, logisticAging: "5 days" },
          ],
        });
      },
    });
    assert.equal(okQuote.available, true);
    if (okQuote.available) {
      assert.equal(okQuote.destinationCountry, "NG");
      assert.equal(okQuote.options.length, 1);
      assert.equal(okQuote.options[0]?.priceUsd, 14.5);
      assert.equal(okQuote.options[0]?.priceCny, 105.12);
      assert.equal(okQuote.options[0]?.quoteSource, "live_supplier_api");
    }
    assert.ok(calledUrls.every((u) => !u.includes("createOrder")));

    const emptyRoute = await quoteCjDropshippingFreight({
      startCountryCode: "CN",
      endCountryCode: "GH",
      products: [{ vid: "vid-100", quantity: 1 }],
      fetchImpl: async (url) => {
        if (url.includes("getAccessToken")) {
          return makeJsonResponse(200, { result: true, data: { accessToken: "cj_tok_synth" } });
        }
        return makeJsonResponse(200, { result: true, code: 200, data: [] });
      },
    });
    assert.equal(emptyRoute.available, false);
    if (!emptyRoute.available) {
      assert.equal(emptyRoute.code, "CJ_NO_OPTIONS");
      assert.ok(emptyRoute.reason.includes("Shipping quotation unavailable"));
    }

    const rateLimited = await quoteCjDropshippingFreight({
      startCountryCode: "CN",
      endCountryCode: "US",
      products: [{ vid: "vid-100", quantity: 1 }],
      fetchImpl: async (url) => {
        if (url.includes("getAccessToken")) {
          return makeJsonResponse(200, { result: true, data: { accessToken: "cj_tok_synth" } });
        }
        return makeJsonResponse(200, { result: false, code: 1600200, data: [] });
      },
    });
    assert.equal(rateLimited.available, false);
    if (!rateLimited.available) assert.equal(rateLimited.code, "CJ_RATE_LIMITED");
    passed += 1;
    console.log("PASS [S6]: CJdropshipping read-only freight quotes filter invalid prices & rate limits");
  });

  // [S7] CJdropshipping primary tracking via official GET /api2.0/v1/logistic/trackInfo
  await withEnv({ CJ_DROPSHIPPING_API_KEY: undefined }, async () => {
    const unconf = await trackParcelWithCjDropshipping({ trackingNumber: "CJPKL7160102171YQ" });
    assert.equal(unconf.ok, false);
    assert.equal(unconf.status, "not_configured");
    assert.ok(unconf.message.includes("Tracking unavailable"));
  });

  await withEnv({ CJ_DROPSHIPPING_API_KEY: "cj_synth_canary_key_002" }, async () => {
    const seenUrls: string[] = [];
    const tracked = await trackParcelWithCjDropshipping({
      trackingNumber: "CJPKL7160102171YQ",
      fetchImpl: async (url) => {
        seenUrls.push(url);
        if (url.includes("getAccessToken")) {
          return makeJsonResponse(200, { result: true, data: { accessToken: "cj_tok_synth_2" } });
        }
        return makeJsonResponse(200, {
          code: 200,
          result: true,
          data: [
            {
              trackNumber: "CJPKL7160102171YQ",
              logisticName: "CJ Packet Sensitive",
              status: "In Transit",
              transitCountry: "US",
              signStatus: 0,
              trackDetailList: [
                { date: "2026-12-20 10:15:00", content: "Received at warehouse", location: "Shenzhen, China" },
                { date: "2026-12-22 14:32:00", content: "Departed shipping facility", location: "Shenzhen, China" },
              ],
            },
          ],
        });
      },
    });
    assert.equal(tracked.ok, true);
    assert.equal(tracked.provider, "cjdropshipping");
    assert.equal(tracked.carrierName, "CJ Packet Sensitive");
    assert.equal(tracked.transitCountry, "US");
    assert.equal(tracked.events.length, 2);
    assert.equal(tracked.events[0]?.status, "Departed shipping facility");
    assert.ok(seenUrls.some((u) => u.includes("/api2.0/v1/logistic/trackInfo?trackNumber=")));
    assert.ok(seenUrls.every((u) => !u.includes("getTrackInfo") && !u.includes("createOrder")));

    const emptyData = await trackParcelWithCjDropshipping({
      trackingNumber: "CJEMPTY000111",
      fetchImpl: async (url) => {
        if (url.includes("getAccessToken")) {
          return makeJsonResponse(200, { result: true, data: { accessToken: "cj_tok_synth_2" } });
        }
        return makeJsonResponse(200, { code: 200, result: true, data: [] });
      },
    });
    assert.equal(emptyData.ok, false);
    assert.equal(emptyData.status, "not_found");
    assert.equal(emptyData.message, "Awaiting supplier tracking information.");
    assert.deepEqual(emptyData.events, []);

    const limited = await trackParcelWithCjDropshipping({
      trackingNumber: "CJLIMIT000111",
      fetchImpl: async (url) => {
        if (url.includes("getAccessToken")) {
          return makeJsonResponse(200, { result: true, data: { accessToken: "cj_tok_synth_2" } });
        }
        return makeJsonResponse(200, { code: 1600200, result: false, data: null });
      },
    });
    assert.equal(limited.ok, false);
    assert.equal(limited.status, "rate_limited");
    assert.deepEqual(limited.events, []);
    passed += 1;
    console.log("PASS [S7]: CJdropshipping official /logistic/trackInfo tracking & honest empty/rate-limit states verified");
  });

  // [S8] International 5-country normalization (NG, CA, US, GB/UK, GH) & rejection of unknown codes
  {
    assert.equal(normalizeShippingCountryCode("NG"), "NG");
    assert.equal(normalizeShippingCountryCode("CA"), "CA");
    assert.equal(normalizeShippingCountryCode("US"), "US");
    assert.equal(normalizeShippingCountryCode("GB"), "GB");
    assert.equal(normalizeShippingCountryCode("UK"), "GB");
    assert.equal(normalizeShippingCountryCode("GH"), "GH");
    assert.equal(normalizeShippingCountryCode("NGN"), "NG");
    assert.equal(normalizeShippingCountryCode("GBP"), "GB");
    assert.equal(normalizeShippingCountryCode("CAD"), "CA");
    assert.equal(normalizeShippingCountryCode("GHS"), "GH");
    assert.equal(normalizeShippingCountryCode("XX"), null);
    assert.equal(normalizeShippingCountryCode("ZZ"), null);
    assert.equal(Object.keys(TARGET_SHIPPING_COUNTRIES).length, 5);
    passed += 1;
    console.log("PASS [S8]: Target 5-country normalization (NG, CA, US, GB/UK, GH) verified");
  }

  // [S9] Fake/sandbox shipping estimates blocked in ALL environments (test, dev, AND live production)
  for (const mode of [
    { NODE_ENV: "test", PAYMENT_MODE: "test" },
    { NODE_ENV: "development", PAYMENT_MODE: "test" },
    { NODE_ENV: "production", PAYMENT_MODE: "live" },
  ]) {
    await withEnv(mode, async () => {
      const q = await quotePhysicalShipping({
        countryCode: "USD",
        items: [{ productId: "prod-physical-synth", title: "Synthetic Physical Item", qty: 1, division: "physical" }],
      });
      assert.equal(q.available, false);
      assert.equal(q.containsSandboxEstimate, false);
      assert.deepEqual(q.methods, []);
      assert.ok((q.reason || "").includes("Shipping quotation unavailable"));
    });
  }
  passed += 1;
  console.log("PASS [S9]: Fake/estimated sandbox shipping rates blocked across test, dev, and production");

  // [S10] Live local HTTP checks: startup with zero optional shipping vars, no fake quotes, authz on tracking & admin
  {
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const tsxCli = path.resolve(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs");
    const child = spawn(process.execPath, [tsxCli, "server.ts"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(port),
        NODE_ENV: "test",
        PAYMENT_MODE: "test",
        FEDEX_API_KEY: "",
        FEDEX_SECRET_KEY: "",
        SHIP24_API_KEY: "",
        CJ_DROPSHIPPING_API_KEY: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    try {
      await waitForServer(baseUrl);

      for (const dest of ["US", "NG", "GB", "CA", "GH"]) {
        const res = await fetch(`${baseUrl}/api/shipping/quote`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            countryCode: dest === "NG" ? "NGN" : dest === "GB" ? "GBP" : "USD",
            destinationCountry: dest,
            items: [{ productId: "p1", qty: 1, division: "physical" }],
          }),
        });
        assert.equal(res.status, 200);
        const json = (await res.json()) as {
          available: boolean;
          methods?: unknown[];
          containsSandboxEstimate?: boolean;
          reason?: string;
        };
        assert.equal(json.available, false, `Expected unavailable quote without live provider for ${dest}`);
        assert.equal(json.containsSandboxEstimate, false);
        assert.deepEqual(json.methods, []);
        assert.ok((json.reason || "").includes("Shipping quotation unavailable"));
      }

      const badCountryRes = await fetch(`${baseUrl}/api/shipping/quote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ countryCode: "USD", destinationCountry: "XX", items: [] }),
      });
      assert.equal(badCountryRes.status, 400);

      const trackingUnauth = await fetch(`${baseUrl}/api/orders/ORD-TEST/tracking`);
      assert.equal(trackingUnauth.status, 401);

      const cjUnauth = await fetch(`${baseUrl}/api/orders/ORD-TEST/track-cj`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.ok([401, 403, 404].includes(cjUnauth.status), `Expected 401/403/404, got ${cjUnauth.status}`);

      const ship24Unauth = await fetch(`${baseUrl}/api/orders/ORD-TEST/track-ship24`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.ok([401, 403, 404].includes(ship24Unauth.status), `Expected 401/403/404, got ${ship24Unauth.status}`);

      const adminStatusUnauth = await fetch(`${baseUrl}/api/admin/shipping/providers-status`);
      assert.equal(adminStatusUnauth.status, 401);

      passed += 1;
      console.log("PASS [S10]: Startup without optional keys, honest quote failures (US/NG/GB/CA/GH/XX), and tracking/admin authz verified");
    } finally {
      child.kill("SIGTERM");
    }
  }

  console.log(`\nALL ${passed}/10 SHIPPING & TRACKING TESTS PASSED.`);
}

void runTests().catch((err) => {
  console.error("SHIPPING TEST FAILED:", err);
  process.exitCode = 1;
});
