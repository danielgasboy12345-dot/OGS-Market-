/**
 * OGS Market — Isolated Emulator / Test-Project Restore Script
 *
 * SAFETY GUARD (HARD BLOCK):
 *   This script is STRICTLY forbidden from restoring into production (`ogs-market---live`).
 *   It runs ONLY against:
 *     1. A local Firestore emulator (`FIRESTORE_EMULATOR_HOST` on 127.0.0.1/localhost AND
 *        a `demo-*` target project ID via CLI `--emulator-project=demo-<name>`), OR
 *     2. An isolated non-production test Firestore instance via the exported programmatic API
 *        (still strictly blocks `ogs-market---live`).
 *
 *   - DRY-RUN BY DEFAULT (decrypts, validates integrity & decodes all Firestore types without writing).
 *   - Preserves exact doc IDs, Timestamp, GeoPoint, DocumentReference (re-bound to target DB),
 *     Bytes, special floats, nested maps/arrays, and literal `__ogsType` keys.
 *   - Performs read-back verification after `--apply`.
 *   - Never prints confidential document contents, prices, or passphrases.
 *
 * Usage (dry-run on emulator):
 *   npx tsx scripts/restore-firestore-backup.ts --file=.tmp/backups/<file>.ogsbackup.enc --emulator-project=demo-ogs-market-restore
 *
 * Usage (apply on emulator):
 *   npx tsx scripts/restore-firestore-backup.ts --file=.tmp/backups/<file>.ogsbackup.enc --emulator-project=demo-ogs-market-restore --apply
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import {
  EXPECTED_PROD_PROJECT_ID,
  decodeFirestoreDocData,
  decryptBackupEnvelope,
  encodeFirestoreDocData,
  isLocalEmulatorHost,
  resolvePassphraseInteractive,
  sha256Hex,
  canonicalJson,
  timingSafeHexEqual,
  verifyBackupPayloadIntegrity,
  type EncryptedBackupEnvelope,
} from "./backup-crypto.ts";

const BATCH_LIMIT = 400;

export interface RestoreRunSummary {
  mode: "dry-run" | "apply";
  sourceProjectId: string;
  targetProjectId: string;
  collectionsRestored: Record<string, number>;
  totalDocs: number;
  readBackVerified: boolean;
  readBackMismatches: number;
}

export function assertNonProductionTarget(targetProjectId: string, isEmulator: boolean): void {
  const clean = String(targetProjectId || "").trim();
  if (!clean) {
    throw new Error("Target project ID is required.");
  }
  if (clean.toLowerCase() === EXPECTED_PROD_PROJECT_ID.toLowerCase()) {
    throw new Error(
      `HARD SAFETY BLOCK: restore-firestore-backup refuses to target production project "${EXPECTED_PROD_PROJECT_ID}". Use an isolated emulator or test project only.`,
    );
  }
  if (isEmulator) {
    if (!isLocalEmulatorHost(process.env.FIRESTORE_EMULATOR_HOST)) {
      throw new Error(
        "HARD SAFETY BLOCK: FIRESTORE_EMULATOR_HOST must point to 127.0.0.1:<port> or localhost:<port> for emulator restore.",
      );
    }
    if (!clean.startsWith("demo-")) {
      throw new Error("HARD SAFETY BLOCK: emulator restore target project ID must start with 'demo-'.");
    }
  }
}

export async function runIsolatedRestore(
  targetDb: Firestore,
  options: {
    filePath: string;
    passphrase: string;
    targetProjectId: string;
    isEmulator: boolean;
    apply?: boolean;
  },
): Promise<RestoreRunSummary> {
  assertNonProductionTarget(options.targetProjectId, options.isEmulator);

  const resolvedFile = path.resolve(options.filePath);
  const envelope = JSON.parse(fs.readFileSync(resolvedFile, "utf8")) as EncryptedBackupEnvelope;
  const payload = decryptBackupEnvelope(envelope, options.passphrase);
  const integrity = verifyBackupPayloadIntegrity(payload);
  if (!integrity.ok) {
    throw new Error(`Refusing restore — backup integrity failed: ${integrity.error}`);
  }

  const apply = Boolean(options.apply);
  const collectionsRestored: Record<string, number> = {};
  let totalDocs = 0;

  for (const colName of Object.keys(payload.collections).sort()) {
    const col = payload.collections[colName];
    collectionsRestored[colName] = col.docCount;
    totalDocs += col.docCount;

    // Decode all docs first (validates lossless type reconstruction before any write)
    const decodedDocs = col.documents.map((d) => ({
      id: d.id,
      data: decodeFirestoreDocData(d.data, targetDb),
    }));

    if (apply) {
      for (let i = 0; i < decodedDocs.length; i += BATCH_LIMIT) {
        const chunk = decodedDocs.slice(i, i + BATCH_LIMIT);
        const batch = targetDb.batch();
        for (const item of chunk) {
          batch.set(targetDb.collection(colName).doc(item.id), item.data, { merge: false });
        }
        await batch.commit();
      }
    }
  }

  let readBackVerified = false;
  let readBackMismatches = 0;

  if (apply) {
    for (const colName of Object.keys(payload.collections).sort()) {
      const col = payload.collections[colName];
      for (const expectedDoc of col.documents) {
        const snap = await targetDb.collection(colName).doc(expectedDoc.id).get();
        if (!snap.exists) {
          readBackMismatches += 1;
          continue;
        }
        const reEncoded = encodeFirestoreDocData(snap.data() as Record<string, unknown>);
        const expectedSha = sha256Hex(canonicalJson(expectedDoc.data));
        const actualSha = sha256Hex(canonicalJson(reEncoded));
        if (!timingSafeHexEqual(expectedSha, actualSha)) {
          readBackMismatches += 1;
        }
      }
    }
    readBackVerified = readBackMismatches === 0;
    if (!readBackVerified) {
      throw new Error(`Restore read-back verification detected ${readBackMismatches} mismatch(es).`);
    }
  }

  return {
    mode: apply ? "apply" : "dry-run",
    sourceProjectId: payload.projectId,
    targetProjectId: options.targetProjectId,
    collectionsRestored,
    totalDocs,
    readBackVerified,
    readBackMismatches,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const fileArg = argv.find((a) => a.startsWith("--file="));
  const filePath = fileArg ? fileArg.slice("--file=".length).trim() : "";
  const emulatorProjectArg = argv.find((a) => a.startsWith("--emulator-project="));
  const emulatorProject = emulatorProjectArg ? emulatorProjectArg.slice("--emulator-project=".length).trim() : "";
  const apply = argv.includes("--apply");

  if (!filePath) {
    console.error("[restore-backup] Missing required --file=<path>.ogsbackup.enc");
    process.exitCode = 1;
    return;
  }

  if (!emulatorProject) {
    console.error("[restore-backup] Missing --emulator-project=demo-<name> (isolated emulator restore only via CLI).");
    process.exitCode = 1;
    return;
  }

  // Hard production block BEFORE reading file or passphrase
  assertNonProductionTarget(emulatorProject, true);

  const passphrase = await resolvePassphraseInteractive("OGS_BACKUP_PASSPHRASE");
  const app = initializeApp({ projectId: emulatorProject }, `ogs-restore-emu-${Date.now()}`);
  try {
    const db = getFirestore(app);
    const summary = await runIsolatedRestore(db, {
      filePath,
      passphrase,
      targetProjectId: emulatorProject,
      isEmulator: true,
      apply,
    });
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await deleteApp(app);
  }
}

const normalizeEntryPath = (p: string) =>
  process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p);

const isDirectEntry =
  typeof process.argv[1] === "string" &&
  normalizeEntryPath(process.argv[1]) === normalizeEntryPath(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  main().catch((err) => {
    console.error("[restore-backup] FAILED:", err instanceof Error ? err.message : "restore_error");
    process.exitCode = 1;
  });
}
