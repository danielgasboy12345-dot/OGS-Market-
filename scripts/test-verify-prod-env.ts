/**
 * Unit & zero-leakage tests for scripts/verify-prod-env.ts
 * Uses ephemeral synthetic secrets only (never touches real credentials or network).
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  EXPECTED_FIREBASE_PROJECT_ID,
  EXPECTED_SUPER_ADMIN_EMAIL,
  parseEnvFileSafely,
  verifyEnvironment,
} from "./verify-prod-env.ts";

function makeSyntheticServiceAccount(projectId: string, privateKeyPem: string) {
  return JSON.stringify({
    type: "service_account",
    project_id: projectId,
    private_key_id: "synth-key-id-987654321",
    private_key: privateKeyPem,
    client_email: `firebase-adminsdk-synth@${projectId}.iam.gserviceaccount.com`,
    client_id: "12345678901234567890",
  });
}

function getCheck(report: Awaited<ReturnType<typeof verifyEnvironment>>, id: string) {
  const found = report.checks.find((c) => c.id === id);
  assert.ok(found, `Expected check "${id}" in report`);
  return found;
}

async function runTests() {
  let passed = 0;
  const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });

  // Synthetic canary secrets that must NEVER appear in any report output
  const canaryAdminSecret = "SYNTH_ADMIN_SECRET_CANARY_8f2a9c4e1b7d3065";
  const canaryDigitalSecret = "SYNTH_DIGITAL_SECRET_CANARY_1a2b3c4d5e6f7081";
  const canaryFlwPubLive = "FLWPUBK-SYNTH_LIVE_PUB_CANARY_001122334455-X";
  const canaryFlwSecLive = "FLWSECK-SYNTH_LIVE_SEC_CANARY_998877665544-X";
  const canaryFlwHash = "SYNTH_FLW_HASH_CANARY_zzxxccvvbbnn";
  const canaryWrongHash = "SYNTH_WRONG_HASH_CANARY_qqwweerrtt";
  const canaryBadJson = '{"project_id":"CANARY_BROKEN_JSON_TOKEN_777"';

  // Test 1: Missing required vars fail cleanly
  {
    const report = await verifyEnvironment({}, { target: "production" });
    assert.equal(report.overallStatus, "FAIL");
    assert.equal(getCheck(report, "FIREBASE_SERVICE_ACCOUNT_JSON").status, "FAIL");
    assert.equal(getCheck(report, "FIREBASE_PROJECT_ID_MATCH").status, "NOT VERIFIED");
    assert.equal(getCheck(report, "FIREBASE_ADMIN_INIT").status, "NOT VERIFIED");
    assert.equal(getCheck(report, "SUPER_ADMIN_EMAIL").status, "FAIL");
    assert.equal(getCheck(report, "ADMIN_SECURITY_SECRET").status, "FAIL");
    assert.equal(getCheck(report, "FLW_SECRET_HASH").status, "FAIL");
    passed += 1;
    console.log("PASS 1: Missing required production variables fail cleanly");
  }

  // Test 2: Valid production env passes (including real ephemeral RSA Firebase Admin dry-run init)
  {
    const saJson = makeSyntheticServiceAccount(EXPECTED_FIREBASE_PROJECT_ID, privateKey);
    const report = await verifyEnvironment(
      {
        FIREBASE_SERVICE_ACCOUNT_JSON: saJson,
        FIREBASE_PROJECT_ID: EXPECTED_FIREBASE_PROJECT_ID,
        FIRESTORE_DATABASE_ID: "(default)",
        SUPER_ADMIN_EMAIL: EXPECTED_SUPER_ADMIN_EMAIL.toUpperCase(),
        ADMIN_SECURITY_SECRET: canaryAdminSecret,
        DIGITAL_DOWNLOAD_SIGNING_SECRET: canaryDigitalSecret,
        DIGITAL_FILE_ENCRYPTION_KEY: "SYNTH_FILE_ENC_KEY_CANARY_9876543210abcdef",
        CRON_SECRET: "SYNTH_CRON_SECRET_CANARY_abcdef0123456789",
        PAYMENT_MODE: "live",
        FLW_PUBLIC_KEY: canaryFlwPubLive,
        FLW_SECRET_KEY: canaryFlwSecLive,
        FLW_SECRET_HASH: canaryFlwHash,
        FLW_MERCHANT_VERIFIED: "true",
        FLW_VERIFIED_LIVE_CURRENCIES: "NGN, USD, GBP",
        APP_URL: "https://ogs-market.vercel.app",
        ALLOWED_CORS_ORIGINS: "https://ogs-market.vercel.app",
        NODE_ENV: "production",
      },
      { target: "production" },
    );

    assert.equal(report.overallStatus, "PASS");
    assert.equal(getCheck(report, "FIREBASE_SERVICE_ACCOUNT_JSON").status, "PASS");
    assert.equal(getCheck(report, "FIREBASE_PROJECT_ID_MATCH").status, "PASS");
    assert.equal(getCheck(report, "FIREBASE_ADMIN_INIT").status, "PASS");
    assert.equal(getCheck(report, "SUPER_ADMIN_EMAIL").status, "PASS");
    assert.equal(getCheck(report, "FLW_PUBLIC_KEY").status, "PASS");
    assert.equal(getCheck(report, "FLW_SECRET_KEY").status, "PASS");
    assert.equal(getCheck(report, "FLW_SECRET_HASH").status, "PASS");
    assert.equal(getCheck(report, "FLW_MERCHANT_VERIFIED").status, "PASS");
    assert.equal(getCheck(report, "FLW_VERIFIED_LIVE_CURRENCIES").status, "PASS");

    const serialized = JSON.stringify(report);
    for (const secret of [
      canaryAdminSecret,
      canaryDigitalSecret,
      canaryFlwPubLive,
      canaryFlwSecLive,
      canaryFlwHash,
      "synth-key-id-987654321",
      "firebase-adminsdk-synth@",
      "BEGIN PRIVATE KEY",
    ]) {
      assert.equal(serialized.includes(secret), false, `Secret leaked into report: ${secret}`);
    }
    passed += 1;
    console.log("PASS 2: Valid production env + dry-run Firebase Admin init pass with zero leaks");
  }

  // Test 3: Single-hyphen project_id typo fails cleanly
  {
    const saWrong = makeSyntheticServiceAccount("ogs-market-live", privateKey);
    const report = await verifyEnvironment(
      {
        FIREBASE_SERVICE_ACCOUNT_JSON: saWrong,
        FIREBASE_PROJECT_ID: "ogs-market-live",
      },
      { target: "production", skipAdminInitTest: true },
    );
    assert.equal(getCheck(report, "FIREBASE_SERVICE_ACCOUNT_JSON").status, "PASS");
    assert.equal(getCheck(report, "FIREBASE_PROJECT_ID_MATCH").status, "FAIL");
    assert.ok(getCheck(report, "FIREBASE_PROJECT_ID_MATCH").reason.includes("single-hyphen"));
    assert.equal(getCheck(report, "FIREBASE_PROJECT_ID").status, "FAIL");
    passed += 1;
    console.log("PASS 3: Single-hyphen project_id typo (ogs-market-live) caught and flagged FAIL");
  }

  // Test 4: Malformed SA JSON fails without leaking input tokens
  {
    const report = await verifyEnvironment(
      { FIREBASE_SERVICE_ACCOUNT_JSON: canaryBadJson },
      { target: "production" },
    );
    assert.equal(getCheck(report, "FIREBASE_SERVICE_ACCOUNT_JSON").status, "FAIL");
    const serialized = JSON.stringify(report);
    assert.equal(serialized.includes("CANARY_BROKEN_JSON_TOKEN_777"), false);
    passed += 1;
    console.log("PASS 4: Malformed service account JSON fails safely with zero leakage");
  }

  // Test 5: Misnamed FLW_WEBHOOK_SECRET_HASH triggers clear warning & missing FLW_SECRET_HASH fails
  {
    const report = await verifyEnvironment(
      {
        FLW_WEBHOOK_SECRET_HASH: canaryWrongHash,
      },
      { target: "production" },
    );
    const hashCheck = getCheck(report, "FLW_SECRET_HASH");
    const misnamedCheck = getCheck(report, "FLW_WEBHOOK_SECRET_HASH_MISNAMED");
    assert.equal(hashCheck.status, "FAIL");
    assert.ok(hashCheck.reason.includes("FLW_WEBHOOK_SECRET_HASH"));
    assert.equal(misnamedCheck.status, "WARN");
    assert.equal(JSON.stringify(report).includes(canaryWrongHash), false);
    passed += 1;
    console.log("PASS 5: Misnamed FLW_WEBHOOK_SECRET_HASH flagged without leaking value");
  }

  // Test 6: Cross-mode Flutterwave key mismatch fails in both live and test modes
  {
    const liveWithTestKeys = await verifyEnvironment(
      {
        PAYMENT_MODE: "live",
        FLW_PUBLIC_KEY: "FLWPUBK_TEST-synth-canary-X",
        FLW_SECRET_KEY: "FLWSECK_TEST-synth-canary-X",
      },
      { target: "production" },
    );
    assert.equal(getCheck(liveWithTestKeys, "FLW_PUBLIC_KEY").status, "FAIL");
    assert.equal(getCheck(liveWithTestKeys, "FLW_SECRET_KEY").status, "FAIL");

    const testWithLiveKeys = await verifyEnvironment(
      {
        PAYMENT_MODE: "test",
        FLW_PUBLIC_KEY: canaryFlwPubLive,
        FLW_SECRET_KEY: canaryFlwSecLive,
      },
      { target: "preview" },
    );
    assert.equal(getCheck(testWithLiveKeys, "FLW_PUBLIC_KEY").status, "FAIL");
    assert.equal(getCheck(testWithLiveKeys, "FLW_SECRET_KEY").status, "FAIL");

    const previewWithLiveMode = await verifyEnvironment(
      { PAYMENT_MODE: "live" },
      { target: "preview" },
    );
    assert.equal(getCheck(previewWithLiveMode, "PAYMENT_MODE").status, "FAIL");
    passed += 1;
    console.log("PASS 6: Cross-mode Flutterwave key mismatches & preview live mode blocked");
  }

  // Test 7: Unauthorized SUPER_ADMIN_EMAIL fails without leaking the wrong email
  {
    const wrongEmail = "unauthorized-canary@example.invalid";
    const report = await verifyEnvironment(
      { SUPER_ADMIN_EMAIL: wrongEmail },
      { target: "production" },
    );
    assert.equal(getCheck(report, "SUPER_ADMIN_EMAIL").status, "FAIL");
    assert.equal(JSON.stringify(report).includes(wrongEmail), false);
    passed += 1;
    console.log("PASS 7: Unauthorized SUPER_ADMIN_EMAIL rejected without echoing value");
  }

  // Test 8: Safe .env file parser handles quoted JSON with escaped newlines, export, comments
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ogs-env-test-"));
    const tmpFile = path.join(tmpDir, ".env.synthetic");
    try {
      const escapedSaJson = makeSyntheticServiceAccount(EXPECTED_FIREBASE_PROJECT_ID, privateKey).replace(
        /\n/g,
        "\\n",
      );
      fs.writeFileSync(
        tmpFile,
        [
          "# Synthetic env file",
          `FIREBASE_SERVICE_ACCOUNT_JSON='${escapedSaJson}'`,
          `export SUPER_ADMIN_EMAIL="${EXPECTED_SUPER_ADMIN_EMAIL}"`,
          `FLW_SECRET_HASH="${canaryFlwHash}"`,
          `APP_URL=https://ogs-market.vercel.app`,
        ].join("\n"),
        { mode: 0o600 },
      );

      const parsed = parseEnvFileSafely(tmpFile);
      const report = await verifyEnvironment(parsed, { target: "preview", source: "env_file" });
      assert.equal(getCheck(report, "FIREBASE_SERVICE_ACCOUNT_JSON").status, "PASS");
      assert.equal(getCheck(report, "FIREBASE_PROJECT_ID_MATCH").status, "PASS");
      assert.equal(getCheck(report, "FIREBASE_ADMIN_INIT").status, "PASS");
      assert.equal(getCheck(report, "SUPER_ADMIN_EMAIL").status, "PASS");
      assert.equal(getCheck(report, "FLW_SECRET_HASH").status, "PASS");
      assert.equal(JSON.stringify(report).includes(canaryFlwHash), false);
      passed += 1;
      console.log("PASS 8: .env file parser handles quoted JSON, escaped newlines & export safely");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // Test 9: Storage & scheduler notices present as NOT VERIFIED (no fabricated env vars)
  {
    const report = await verifyEnvironment({}, { target: "local" });
    assert.equal(getCheck(report, "STORAGE_ARCHITECTURE_NOTICE").status, "NOT VERIFIED");
    assert.equal(getCheck(report, "SCHEDULER_ARCHITECTURE_NOTICE").status, "NOT VERIFIED");
    passed += 1;
    console.log("PASS 9: Storage and scheduler architecture gaps accurately reported as NOT VERIFIED");
  }

  // Test 10: Secret reuse detection blocks identical encryption/signing/cron keys without leaking values
  {
    const reusedVal = "SYNTH_REUSED_SECRET_CANARY_0011223344556677";
    const report = await verifyEnvironment(
      {
        ADMIN_SECURITY_SECRET: reusedVal,
        DIGITAL_FILE_ENCRYPTION_KEY: reusedVal,
        CRON_SECRET: reusedVal,
      },
      { target: "production" },
    );
    const reuseCheck = getCheck(report, "SECRET_REUSE_CHECK");
    assert.equal(reuseCheck.status, "FAIL");
    assert.ok(reuseCheck.reason.includes("ADMIN_SECURITY_SECRET"));
    assert.ok(reuseCheck.reason.includes("DIGITAL_FILE_ENCRYPTION_KEY"));
    assert.equal(JSON.stringify(report).includes(reusedVal), false);
    passed += 1;
    console.log("PASS 10: Reused encryption/signing/cron secrets caught with zero leakage");
  }

  // Test 11: DIGITAL_FILE_ENCRYPTION_KEY missing/weak/placeholder fails in production
  {
    const missing = await verifyEnvironment({}, { target: "production" });
    assert.equal(getCheck(missing, "DIGITAL_FILE_ENCRYPTION_KEY").status, "FAIL");

    const shortKey = await verifyEnvironment({ DIGITAL_FILE_ENCRYPTION_KEY: "short-key" }, { target: "production" });
    assert.equal(getCheck(shortKey, "DIGITAL_FILE_ENCRYPTION_KEY").status, "FAIL");

    const placeholder = await verifyEnvironment(
      { DIGITAL_FILE_ENCRYPTION_KEY: "MY_PLACEHOLDER_KEY_0123456789abcdef012345" },
      { target: "production" },
    );
    assert.equal(getCheck(placeholder, "DIGITAL_FILE_ENCRYPTION_KEY").status, "FAIL");
    passed += 1;
    console.log("PASS 11: Invalid DIGITAL_FILE_ENCRYPTION_KEY states fail closed in production");
  }

  // Test 12: CRON_SECRET validation (unset=WARN in prod, short=FAIL, 32+=PASS)
  {
    const unset = await verifyEnvironment({}, { target: "production" });
    assert.equal(getCheck(unset, "CRON_SECRET").status, "WARN");

    const shortCron = await verifyEnvironment({ CRON_SECRET: "tiny" }, { target: "production" });
    assert.equal(getCheck(shortCron, "CRON_SECRET").status, "FAIL");

    const strongCron = await verifyEnvironment(
      { CRON_SECRET: "SYNTH_STRONG_CRON_SECRET_0123456789abcdef" },
      { target: "production" },
    );
    assert.equal(getCheck(strongCron, "CRON_SECRET").status, "PASS");
    passed += 1;
    console.log("PASS 12: CRON_SECRET validation checks unset, short, and 32+ char states");
  }

  // Test 13: Accidental VITE_* server secret exposure caught by name and by digest match
  {
    const byName = await verifyEnvironment(
      { VITE_FLW_SECRET_KEY: "FLWSECK_TEST-canary-should-not-leak" },
      { target: "production" },
    );
    assert.equal(getCheck(byName, "VITE_SECRET_EXPOSURE_CHECK").status, "FAIL");
    assert.equal(JSON.stringify(byName).includes("FLWSECK_TEST-canary-should-not-leak"), false);

    const byValue = await verifyEnvironment(
      {
        CRON_SECRET: "SYNTH_MATCH_SECRET_CANARY_1122334455667788",
        VITE_PUBLIC_TOKEN: "SYNTH_MATCH_SECRET_CANARY_1122334455667788",
      },
      { target: "production" },
    );
    assert.equal(getCheck(byValue, "VITE_SECRET_EXPOSURE_CHECK").status, "FAIL");
    assert.equal(JSON.stringify(byValue).includes("SYNTH_MATCH_SECRET_CANARY_1122334455667788"), false);
    passed += 1;
    console.log("PASS 13: VITE_* frontend secret exposure caught by name and digest match");
  }

  // Test 14: Unsafe CANONICAL_URL and ALLOWED_CORS_ORIGINS rejected in production
  {
    const badUrls = await verifyEnvironment(
      {
        CANONICAL_URL: "http://localhost:3000",
        ALLOWED_CORS_ORIGINS: "https://localhost:5173",
      },
      { target: "production" },
    );
    assert.equal(getCheck(badUrls, "CANONICAL_URL").status, "FAIL");
    assert.equal(getCheck(badUrls, "ALLOWED_CORS_ORIGINS").status, "FAIL");

    const wildcardCors = await verifyEnvironment(
      { ALLOWED_CORS_ORIGINS: "*" },
      { target: "production" },
    );
    assert.equal(getCheck(wildcardCors, "ALLOWED_CORS_ORIGINS").status, "FAIL");

    const pathCors = await verifyEnvironment(
      { ALLOWED_CORS_ORIGINS: "https://ogs-market.vercel.app/" },
      { target: "production" },
    );
    assert.equal(getCheck(pathCors, "ALLOWED_CORS_ORIGINS").status, "WARN");
    passed += 1;
    console.log("PASS 14: Unsafe CANONICAL_URL and ALLOWED_CORS_ORIGINS flagged properly");
  }

  // Test 15: FedEx OAuth pair, invalid FEDEX_ENV, Ship24/CJ secret reuse & VITE exposure checks
  {
    const pairWarn = await verifyEnvironment(
      {
        FEDEX_API_KEY: "SYNTH_FEDEX_KEY_ONLY_123456",
        FEDEX_ENV: "staging",
      },
      { target: "production" },
    );
    assert.equal(getCheck(pairWarn, "FEDEX_OAUTH_PAIR").status, "WARN");
    assert.equal(getCheck(pairWarn, "FEDEX_ENV").status, "FAIL");

    const viteLeak = await verifyEnvironment(
      {
        VITE_SHIP24_API_KEY: "s24_synth_vite_canary_998877",
      },
      { target: "production" },
    );
    assert.equal(getCheck(viteLeak, "VITE_SECRET_EXPOSURE_CHECK").status, "FAIL");
    assert.equal(JSON.stringify(viteLeak).includes("s24_synth_vite_canary_998877"), false);

    const shippingReuse = await verifyEnvironment(
      {
        SHIP24_API_KEY: "SYNTH_REUSED_SHIPPING_CANARY_445566",
        CJ_DROPSHIPPING_API_KEY: "SYNTH_REUSED_SHIPPING_CANARY_445566",
      },
      { target: "production" },
    );
    assert.equal(getCheck(shippingReuse, "SECRET_REUSE_CHECK").status, "FAIL");
    assert.equal(JSON.stringify(shippingReuse).includes("SYNTH_REUSED_SHIPPING_CANARY_445566"), false);

    passed += 1;
    console.log("PASS 15: FedEx OAuth pair, FEDEX_ENV, Ship24/CJ reuse & VITE_* leak checks verified");
  }

  console.log(`\nALL ${passed}/15 ENV VERIFICATION TESTS PASSED.`);
}

void runTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exitCode = 1;
});
