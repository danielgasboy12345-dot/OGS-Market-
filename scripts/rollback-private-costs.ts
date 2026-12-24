/**
 * OGS Market — Safe, Dry-Run-By-Default Private Cost Rollback Script
 *
 * Restores ONLY the specific removed confidential fields from a verified migration manifest
 * back onto their original documents if an emergency rollback is explicitly approved.
 *
 * Safety guarantees:
 *   - DRY-RUN BY DEFAULT.
 *   - Requires `--apply`, `--confirm-project=ogs-market---live`, `--manifest=<path>`,
 *     AND `--confirm-containment` (stops unless operator confirms public reads are contained,
 *     because restoring private fields onto public docs recreates a public data leak).
 *   - Verifies manifest SHA-256 checksum and projectId match.
 *   - Never resets Firestore, never deletes documents, never deletes /productCosts or
 *     /subscriptionProductCosts records, and never touches orders or customer accounts.
 *   - Skips conflicting fields (if a target field already exists with a different value).
 *   - Never prints confidential values (counts, doc IDs, and field names only).
 *
 * Usage:
 *   Dry-run:
 *     npx tsx scripts/rollback-private-costs.ts --manifest=.tmp/cost-rollback-manifest.json
 *   Apply (ONLY while approved containment rules/maintenance mode are active):
 *     npx tsx scripts/rollback-private-costs.ts --apply --confirm-project=ogs-market---live --confirm-containment --manifest=.tmp/cost-rollback-manifest.json
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { getDurableFirebaseResources } from "../server/firebaseDurable.ts";
import {
  EXPECTED_PROD_PROJECT_ID,
  computeManifestSha256,
  type RollbackManifest,
} from "./migrate-private-costs.ts";

export interface MinimalRollbackDb {
  getDoc: (collectionName: string, docId: string) => Promise<{
    id: string;
    exists: boolean;
    data: () => Record<string, unknown> | undefined;
  }>;
  updateFields: (collectionName: string, docId: string, patch: Record<string, unknown>) => Promise<void>;
}

export interface RollbackReport {
  mode: "dry-run" | "apply";
  manifestRunId: string;
  projectId: string;
  totalEntries: number;
  restored: number;
  skippedMissingDoc: number;
  skippedAlreadyMatches: number;
  conflicts: number;
  errors: number;
  conflictDetails: Array<{ collection: string; docId: string; fields: string[] }>;
  failedIds: string[];
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) <= 0.005;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

export function verifyRollbackManifest(
  manifest: RollbackManifest,
  hmacKey?: string,
): { ok: true } | { ok: false; error: string } {
  if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.entries)) {
    return { ok: false, error: "Invalid rollback manifest structure." };
  }
  if (manifest.projectId !== EXPECTED_PROD_PROJECT_ID) {
    return { ok: false, error: `Manifest projectId does not match "${EXPECTED_PROD_PROJECT_ID}".` };
  }
  if (manifest.integrityMode === "hmac-sha256" && !(hmacKey && hmacKey.trim())) {
    return { ok: false, error: "Manifest uses hmac-sha256; OGS_MANIFEST_HMAC_KEY is required to verify it." };
  }
  const keyToUse = manifest.integrityMode === "hmac-sha256" ? hmacKey : undefined;
  const expectedSha = computeManifestSha256(manifest.entries, manifest.runId, manifest.projectId, keyToUse);
  const a = Buffer.from(String(manifest.sha256 || ""), "hex");
  const b = Buffer.from(expectedSha, "hex");
  if (a.length !== b.length || a.length === 0 || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: "Manifest integrity verification failed." };
  }
  return { ok: true };
}

export async function runCostPrivacyRollback(
  db: MinimalRollbackDb,
  manifest: RollbackManifest,
  options: { apply?: boolean; containmentConfirmed?: boolean; hmacKey?: string } = {},
): Promise<RollbackReport> {
  const check = verifyRollbackManifest(manifest, options.hmacKey);
  if (!check.ok) {
    throw new Error(check.error);
  }

  const mode: "dry-run" | "apply" = options.apply ? "apply" : "dry-run";
  if (mode === "apply" && !options.containmentConfirmed) {
    throw new Error(
      "Refusing to apply rollback without --confirm-containment (restoring private fields onto public docs recreates a public data leak unless containment is active).",
    );
  }

  const report: RollbackReport = {
    mode,
    manifestRunId: manifest.runId,
    projectId: manifest.projectId,
    totalEntries: manifest.entries.length,
    restored: 0,
    skippedMissingDoc: 0,
    skippedAlreadyMatches: 0,
    conflicts: 0,
    errors: 0,
    conflictDetails: [],
    failedIds: [],
  };

  for (const entry of manifest.entries) {
    if (entry.collection !== "subscriptionProducts" && entry.collection !== "products") {
      report.errors++;
      report.failedIds.push(`${entry.collection}/${entry.docId}`);
      continue;
    }
    try {
      const snap = await db.getDoc(entry.collection, entry.docId);
      if (!snap.exists) {
        report.skippedMissingDoc++;
        continue;
      }
      const existing = snap.data() || {};
      const patch: Record<string, unknown> = {};
      const conflictFields: string[] = [];

      for (const [field, val] of Object.entries(entry.removedFields)) {
        if (field in existing) {
          if (!valuesEqual(existing[field], val)) {
            conflictFields.push(field);
          }
        } else {
          patch[field] = val;
        }
      }

      if (conflictFields.length > 0) {
        report.conflicts++;
        report.conflictDetails.push({
          collection: entry.collection,
          docId: entry.docId,
          fields: conflictFields,
        });
        continue;
      }

      if (Object.keys(patch).length === 0) {
        report.skippedAlreadyMatches++;
        continue;
      }

      if (mode === "apply") {
        await db.updateFields(entry.collection, entry.docId, patch);
      }
      report.restored++;
    } catch {
      report.errors++;
      report.failedIds.push(`${entry.collection}/${entry.docId}`);
    }
  }

  return report;
}

function wrapFirestoreRollback(firestore: Firestore): MinimalRollbackDb {
  return {
    async getDoc(collectionName, docId) {
      const snap = await firestore.collection(collectionName).doc(docId).get();
      return {
        id: snap.id,
        exists: snap.exists,
        data: () => (snap.exists ? (snap.data() as Record<string, unknown>) : undefined),
      };
    },
    async updateFields(collectionName, docId, patch) {
      await firestore.collection(collectionName).doc(docId).update({
        ...patch,
        updatedAt: FieldValue.serverTimestamp(),
      });
    },
  };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const containmentConfirmed = args.includes("--confirm-containment");
  const confirmArg = args.find((a) => a.startsWith("--confirm-project="));
  const confirmProject = confirmArg ? confirmArg.split("=").slice(1).join("=").trim() : "";
  const manifestArg = args.find((a) => a.startsWith("--manifest="));
  const manifestPath = manifestArg ? manifestArg.split("=").slice(1).join("=").trim() : "";

  if (!manifestPath) {
    console.error("[rollback-private-costs] Missing required --manifest=<path> argument.");
    process.exitCode = 1;
    return;
  }

  const hmacKey = process.env.OGS_MANIFEST_HMAC_KEY || undefined;
  const raw = fs.readFileSync(path.resolve(manifestPath), "utf8");
  const manifest = JSON.parse(raw) as RollbackManifest;
  const check = verifyRollbackManifest(manifest, hmacKey);
  if (!check.ok) {
    console.error(`[rollback-private-costs] Refusing to run: ${check.error}`);
    process.exitCode = 1;
    return;
  }

  if (apply && !containmentConfirmed) {
    console.error(
      "[rollback-private-costs] Safety guard: --apply requires --confirm-containment (confirming public read containment is active).",
    );
    process.exitCode = 1;
    return;
  }

  const durable = getDurableFirebaseResources();
  if (!durable.ready || !durable.db) {
    console.error(
      `[rollback-private-costs] Refusing to run: ${durable.error || "FIREBASE_SERVICE_ACCOUNT_JSON is not configured."}`,
    );
    process.exitCode = 1;
    return;
  }

  if (durable.projectId !== EXPECTED_PROD_PROJECT_ID) {
    console.error(
      `[rollback-private-costs] Refusing to run: active service account project_id does not match "${EXPECTED_PROD_PROJECT_ID}".`,
    );
    process.exitCode = 1;
    return;
  }

  if (apply && confirmProject !== EXPECTED_PROD_PROJECT_ID) {
    console.error(
      `[rollback-private-costs] Safety guard: --apply requires --confirm-project=${EXPECTED_PROD_PROJECT_ID}.`,
    );
    process.exitCode = 1;
    return;
  }

  const report = await runCostPrivacyRollback(wrapFirestoreRollback(durable.db), manifest, {
    apply,
    containmentConfirmed,
    hmacKey,
  });
  console.log(JSON.stringify(report, null, 2));
}

const isDirectEntry =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  main().catch((err) => {
    console.error("[rollback-private-costs] Fatal error:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
