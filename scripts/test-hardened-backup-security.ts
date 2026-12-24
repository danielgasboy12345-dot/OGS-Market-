/**
 * OGS Market — Synthetic Credential Parsing, Manifest Encryption & Fail-Closed Security Tests
 *
 * Strictly local and offline — uses ephemeral RSA keys & synthetic data only.
 * Zero production access, zero network calls, zero real secrets.
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { EXPECTED_PROD_PROJECT_ID } from "./backup-crypto.ts";
import {
  loadServiceAccountFromEnvFile,
  loadServiceAccountFromJsonFile,
  parseAndValidateServiceAccountJson,
} from "./service-account-loader.ts";
import {
  encryptRollbackManifestFile,
  verifyEncryptedManifestFile,
} from "./encrypt-rollback-manifest.ts";

function makeSaObject(projectId: string, privateKeyPem: string) {
  return {
    type: "service_account",
    project_id: projectId,
    private_key_id: "synth-key-id-canary-0001",
    private_key: privateKeyPem,
    client_email: `firebase-adminsdk-synth@${projectId}.iam.gserviceaccount.com`,
    client_id: "12345678901234567890",
  };
}

function runTests() {
  let passed = 0;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ogs-hardened-sec-test-"));
  const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const synthPassphrase = "SynthManifestPassphrase!#1234567890";

  try {
    const validSa = makeSaObject(EXPECTED_PROD_PROJECT_ID, privateKey);
    const validSaSingleLine = JSON.stringify(validSa);
    const validSaPretty = JSON.stringify(validSa, null, 2);

    // 1. Official dotenv.parse: single-line single-quoted JSON with \n
    {
      const envFile = path.join(tmpDir, "env-single-quoted.env");
      fs.writeFileSync(
        envFile,
        `# Comment\nFIREBASE_SERVICE_ACCOUNT_JSON='${validSaSingleLine}'\nFIRESTORE_DATABASE_ID="(default)"\n`,
        "utf8",
      );
      const res = loadServiceAccountFromEnvFile(envFile, EXPECTED_PROD_PROJECT_ID);
      assert.equal(res.ok, true);
      if (res.ok) {
        assert.equal(res.projectId, EXPECTED_PROD_PROJECT_ID);
        assert.equal(res.databaseId, "(default)");
        assert.ok(res.account.private_key.includes("\n"));
      }
      passed += 1;
      console.log("PASS 1: dotenv.parse handles single-line single-quoted JSON with escaped newlines");
    }

    // 2. Official dotenv.parse: double-quoted JSON with escaped \" and \\n (Vercel style)
    {
      const doubleQuotedEscaped = validSaSingleLine.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const envFile = path.join(tmpDir, "env-double-quoted-escaped.env");
      fs.writeFileSync(
        envFile,
        `FIREBASE_SERVICE_ACCOUNT_JSON="${doubleQuotedEscaped}"\n`,
        "utf8",
      );
      const res = loadServiceAccountFromEnvFile(envFile, EXPECTED_PROD_PROJECT_ID);
      assert.equal(res.ok, true);
      if (res.ok) assert.equal(res.projectId, EXPECTED_PROD_PROJECT_ID);
      passed += 1;
      console.log("PASS 2: dotenv.parse handles double-quoted escaped JSON (\\\" and \\\\n)");
    }

    // 3. Official dotenv.parse: multiline single-quoted JSON + UTF-8 BOM + export prefix
    {
      const envFile = path.join(tmpDir, "env-multiline-bom.env");
      fs.writeFileSync(
        envFile,
        `\uFEFFexport FIREBASE_SERVICE_ACCOUNT_JSON='${validSaPretty}'\n`,
        "utf8",
      );
      const res = loadServiceAccountFromEnvFile(envFile, EXPECTED_PROD_PROJECT_ID);
      assert.equal(res.ok, true);
      if (res.ok) assert.equal(res.projectId, EXPECTED_PROD_PROJECT_ID);
      passed += 1;
      console.log("PASS 3: dotenv.parse handles multiline JSON, UTF-8 BOM, and export prefix");
    }

    // 4. Official dotenv.parse + structural fallback: multiline double-quoted escaped AND raw JSON
    {
      const envFile = path.join(tmpDir, "env-multiline-double.env");
      const escapedPretty = validSaPretty.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      fs.writeFileSync(
        envFile,
        `FIREBASE_SERVICE_ACCOUNT_JSON="${escapedPretty}"\n`,
        "utf8",
      );
      const res = loadServiceAccountFromEnvFile(envFile, EXPECTED_PROD_PROJECT_ID);
      assert.equal(res.ok, true);
      if (res.ok) assert.equal(res.projectId, EXPECTED_PROD_PROJECT_ID);

      const envRawSingle = path.join(tmpDir, "env-double-raw.env");
      fs.writeFileSync(envRawSingle, `FIREBASE_SERVICE_ACCOUNT_JSON="${validSaSingleLine}"\n`, "utf8");
      const resRawSingle = loadServiceAccountFromEnvFile(envRawSingle, EXPECTED_PROD_PROJECT_ID);
      assert.equal(resRawSingle.ok, true);

      const envRawMulti = path.join(tmpDir, "env-double-raw-multi.env");
      fs.writeFileSync(envRawMulti, `FIREBASE_SERVICE_ACCOUNT_JSON="${validSaPretty}"\n`, "utf8");
      const resRawMulti = loadServiceAccountFromEnvFile(envRawMulti, EXPECTED_PROD_PROJECT_ID);
      assert.equal(resRawMulti.ok, true);

      passed += 1;
      console.log("PASS 4: Handles multiline double-quoted escaped, single-line raw double-quoted & multiline raw double-quoted JSON");
    }

    // 5. Direct --sa-file loading
    {
      const saFile = path.join(tmpDir, "synth-sa.json");
      fs.writeFileSync(saFile, `\uFEFF${validSaPretty}`, "utf8");
      const res = loadServiceAccountFromJsonFile(saFile, EXPECTED_PROD_PROJECT_ID);
      assert.equal(res.ok, true);
      if (res.ok) {
        assert.equal(res.source, "sa_file");
        assert.equal(res.projectId, EXPECTED_PROD_PROJECT_ID);
      }
      passed += 1;
      console.log("PASS 5: Direct --sa-file JSON loading handles UTF-8 BOM and validates cleanly");
    }

    // 6. Failure guards: single-hyphen typo, wrong project, missing var, invalid JSON (zero leak!), bad PEM, wrong type
    {
      const typoRes = parseAndValidateServiceAccountJson(
        JSON.stringify(makeSaObject("ogs-market-live", privateKey)),
        { source: "env_file", expectedProjectId: EXPECTED_PROD_PROJECT_ID },
      );
      assert.equal(typoRes.ok, false);
      if (!typoRes.ok) assert.equal(typoRes.code, "project_id_single_hyphen_typo");

      const wrongRes = parseAndValidateServiceAccountJson(
        JSON.stringify(makeSaObject("other-project-999", privateKey)),
        { source: "env_file", expectedProjectId: EXPECTED_PROD_PROJECT_ID },
      );
      assert.equal(wrongRes.ok, false);
      if (!wrongRes.ok) {
        assert.equal(wrongRes.code, "project_id_mismatch");
        assert.equal(wrongRes.error.includes("other-project-999"), false);
      }

      const missingRes = parseAndValidateServiceAccountJson("", {
        source: "env_file",
        expectedProjectId: EXPECTED_PROD_PROJECT_ID,
      });
      assert.equal(missingRes.ok, false);
      if (!missingRes.ok) assert.equal(missingRes.code, "env_var_missing");

      const canaryBroken = '{"private_key":"CANARY_LEAK_TOKEN_XYZ_999"';
      const badJsonRes = parseAndValidateServiceAccountJson(canaryBroken, {
        source: "env_file",
        expectedProjectId: EXPECTED_PROD_PROJECT_ID,
      });
      assert.equal(badJsonRes.ok, false);
      if (!badJsonRes.ok) {
        assert.equal(badJsonRes.code, "invalid_json");
        assert.equal(badJsonRes.error.includes("CANARY_LEAK_TOKEN_XYZ_999"), false);
      }

      const badPemRes = parseAndValidateServiceAccountJson(
        JSON.stringify(makeSaObject(EXPECTED_PROD_PROJECT_ID, "NOT_A_PEM_KEY")),
        { source: "env_file", expectedProjectId: EXPECTED_PROD_PROJECT_ID },
      );
      assert.equal(badPemRes.ok, false);
      if (!badPemRes.ok) assert.equal(badPemRes.code, "invalid_private_key");

      const wrongTypeRes = parseAndValidateServiceAccountJson(
        JSON.stringify({ ...validSa, type: "authorized_user" }),
        { source: "env_file", expectedProjectId: EXPECTED_PROD_PROJECT_ID },
      );
      assert.equal(wrongTypeRes.ok, false);
      if (!wrongTypeRes.ok) assert.equal(wrongTypeRes.code, "wrong_type");

      passed += 1;
      console.log("PASS 6: All credential failure guards reject safely with zero secret leakage");
    }

    // 7. Fail-closed CLI check: --verify-credentials-only passes with synthetic valid env file, fails on typo/missing/bad
    {
      const goodEnv = path.join(tmpDir, "cli-good.env");
      const outDir = path.join(tmpDir, "cli-out");
      fs.writeFileSync(goodEnv, `FIREBASE_SERVICE_ACCOUNT_JSON='${validSaSingleLine}'\n`, "utf8");

      const tsxCli = path.resolve("node_modules", "tsx", "dist", "cli.mjs");
      const okRun = spawnSync(
        process.execPath,
        [
          tsxCli,
          "scripts/backup-firestore-encrypted.ts",
          `--confirm-project=${EXPECTED_PROD_PROJECT_ID}`,
          `--env-file=${goodEnv}`,
          `--out-dir=${outDir}`,
          "--verify-credentials-only",
        ],
        { encoding: "utf8" },
      );
      assert.equal(okRun.status, 0, `Expected exit 0, got ${okRun.status}: ${okRun.stderr}`);
      const okJson = JSON.parse(okRun.stdout);
      assert.equal(okJson.mode, "verify_credentials");
      assert.equal(okJson.projectId, EXPECTED_PROD_PROJECT_ID);
      assert.equal(okJson.estimatedDocumentReads, 0);
      assert.equal(okRun.stdout.includes("synth-key-id-canary-0001"), false);
      assert.equal(okRun.stdout.includes("BEGIN PRIVATE KEY"), false);

      // Missing env var (simulates Vercel omitting write-only Sensitive var)
      const omittedEnv = path.join(tmpDir, "cli-omitted.env");
      fs.writeFileSync(omittedEnv, "APP_URL=https://ogs-market.vercel.app\n", "utf8");
      const failOmitted = spawnSync(
        process.execPath,
        [
          tsxCli,
          "scripts/backup-firestore-encrypted.ts",
          `--confirm-project=${EXPECTED_PROD_PROJECT_ID}`,
          `--env-file=${omittedEnv}`,
          "--verify-credentials-only",
        ],
        { encoding: "utf8" },
      );
      assert.notEqual(failOmitted.status, 0);
      assert.ok(failOmitted.stderr.includes("env_var_missing"));

      // Single-hyphen project typo
      const typoEnv = path.join(tmpDir, "cli-typo.env");
      fs.writeFileSync(
        typoEnv,
        `FIREBASE_SERVICE_ACCOUNT_JSON='${JSON.stringify(makeSaObject("ogs-market-live", privateKey))}'\n`,
        "utf8",
      );
      const failTypo = spawnSync(
        process.execPath,
        [
          tsxCli,
          "scripts/backup-firestore-encrypted.ts",
          `--confirm-project=${EXPECTED_PROD_PROJECT_ID}`,
          `--env-file=${typoEnv}`,
          "--verify-credentials-only",
        ],
        { encoding: "utf8" },
      );
      assert.notEqual(failTypo.status, 0);
      assert.ok(failTypo.stderr.includes("project_id_single_hyphen_typo"));

      // Passing both --env-file and --sa-file fails closed
      const failBoth = spawnSync(
        process.execPath,
        [
          tsxCli,
          "scripts/backup-firestore-encrypted.ts",
          `--confirm-project=${EXPECTED_PROD_PROJECT_ID}`,
          `--env-file=${goodEnv}`,
          `--sa-file=${goodEnv}`,
          "--verify-credentials-only",
        ],
        { encoding: "utf8" },
      );
      assert.notEqual(failBoth.status, 0);

      passed += 1;
      console.log("PASS 7: CLI --verify-credentials-only fails closed on missing/typo/ambiguous inputs and passes valid env");
    }

    // 8. Rollback manifest encryption, tamper rejection, zero plaintext leak & verified plaintext removal
    {
      const plainManifestPath = path.join(tmpDir, "cost-rollback-manifest-synth.json");
      const secretCost = 73.49;
      const secretSupplier = "SUP_MANIFEST_CANARY_7741";
      fs.writeFileSync(
        plainManifestPath,
        JSON.stringify(
          {
            version: 1,
            runId: "mig-synth-001",
            projectId: EXPECTED_PROD_PROJECT_ID,
            createdAt: new Date().toISOString(),
            integrityMode: "sha256-checksum",
            entries: [
              {
                collection: "subscriptionProducts",
                docId: "sub-001",
                removedFields: {
                  supplierCostUsd: secretCost,
                  supplierId: secretSupplier,
                },
                migratedAt: new Date().toISOString(),
              },
            ],
            sha256: "a".repeat(64),
          },
          null,
          2,
        ),
        { mode: 0o600 },
      );

      const encRes = encryptRollbackManifestFile(plainManifestPath, synthPassphrase, {
        removePlaintextAfterVerify: true,
      });
      assert.equal(encRes.ok, true);
      assert.equal(encRes.readBackVerified, true);
      assert.equal(encRes.plaintextRemoved, true);
      assert.equal(fs.existsSync(plainManifestPath), false, "Plaintext manifest should be removed after verified encryption");
      assert.equal(fs.existsSync(encRes.encryptedFilePath), true);

      const encRaw = fs.readFileSync(encRes.encryptedFilePath, "utf8");
      assert.equal(encRaw.includes(String(secretCost)), false);
      assert.equal(encRaw.includes(secretSupplier), false);
      assert.equal(encRaw.includes(synthPassphrase), false);

      // Verify succeeds with right passphrase
      const verOk = verifyEncryptedManifestFile(encRes.encryptedFilePath, synthPassphrase);
      assert.equal(verOk.ok, true);
      assert.equal(verOk.entryCount, 1);

      // Verify fails with wrong passphrase
      assert.throws(() => verifyEncryptedManifestFile(encRes.encryptedFilePath, "WrongPassphrase!!123456"));

      // Verify fails on tampered ciphertext
      const parsedEnv = JSON.parse(encRaw);
      const buf = Buffer.from(parsedEnv.ciphertextBase64, "base64");
      buf[0] ^= 0xaa;
      parsedEnv.ciphertextBase64 = buf.toString("base64");
      const tamperedPath = path.join(tmpDir, "tampered.manifest.enc");
      fs.writeFileSync(tamperedPath, JSON.stringify(parsedEnv));
      assert.throws(() => verifyEncryptedManifestFile(tamperedPath, synthPassphrase));

      passed += 1;
      console.log("PASS 8: Rollback manifest AES-256-GCM encryption, tamper rejection & verified removal passed");
    }

    console.log(`\nALL ${passed}/8 HARDENED BACKUP SECURITY TESTS PASSED.`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests();
