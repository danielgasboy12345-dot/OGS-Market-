/**
 * OGS Market — Non-Destructive, Idempotent Private Cost Migration Script (Phase 1C Hardened)
 *
 * Moves confidential cost/profit/markup fields out of publicly readable Firestore collections:
 *   - /subscriptionProducts/{id} -> /subscriptionProductCosts/{id}
 *   - /products/{id}             -> /productCosts/{id}
 *
 * Three-Phase Atomic Safety Architecture:
 *   Phase A (Atomic Copy + Read-Back Verify):
 *     For each affected doc, inside a Firestore transaction (ALL reads strictly before writes):
 *       1. Re-read public doc AND existing private doc atomically.
 *       2. Check nested confidential fields & existing private value conflicts.
 *       3. Never overwrite differing valid private values; never coerce invalid costs to 0.
 *       4. Write private doc (if new/matching).
 *     Then read-back verify the persisted private doc matches expected values.
 *   Phase B (Mandatory Rollback Manifest Gate):
 *     In `--apply` mode, `--manifest-out=<path>` is MANDATORY. Refuses to overwrite an
 *     existing file (uses exclusive `wx` write, mode `0o600`). Writes the manifest, reads
 *     it back from disk, and verifies JSON, projectId, entry count, and integrity hash
 *     (`hmac-sha256` when `OGS_MANIFEST_HMAC_KEY` is set, otherwise `sha256-checksum`).
 *     If manifest creation or verification fails, STOPS IMMEDIATELY before Phase C —
 *     ZERO public fields are deleted.
 *   Phase C (Guarded Atomic Delete):
 *     For each doc recorded in the verified manifest, inside a Firestore transaction:
 *       1. Re-read the public doc and confirm the backed-up field values did NOT change
 *          concurrently between Phase A and Phase C.
 *       2. ONLY THEN delete those exact confidential top-level fields via FieldValue.delete().
 *
 * Additional Guarantees:
 *   - DRY-RUN BY DEFAULT (zero writes, no manifest required).
 *   - Fails closed unless active Firebase project_id === "ogs-market---live".
 *   - Atomic expiring concurrency lock with transactional ownership-verified release + heartbeat.
 *   - Immutable per-run history in `serverStores/cost_privacy_migration_run_<runId>`.
 *   - NEVER prints confidential values, manifest contents, or secrets to stdout/stderr.
 *
 * Usage:
 *   Dry-run:
 *     npx tsx scripts/migrate-private-costs.ts
 *   Apply (explicit owner approval required):
 *     npx tsx scripts/migrate-private-costs.ts --apply --confirm-project=ogs-market---live --manifest-out=.tmp/cost-rollback-manifest-<date>.json
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { getDurableFirebaseResources } from "../server/firebaseDurable.ts";

export const EXPECTED_PROD_PROJECT_ID = "ogs-market---live";
const LOCK_DOC_ID = "cost_privacy_migration_lock";
const LOCK_TTL_MS = 30 * 60 * 1000;
const CHUNK_PAUSE_EVERY = 50;
const LOCK_HEARTBEAT_EVERY = 25;

export interface MinimalMigrationDocSnap {
  id: string;
  exists: boolean;
  data: () => Record<string, unknown> | undefined;
}

export interface MigrationTxContext {
  getDoc: (collectionName: string, docId: string) => Promise<MinimalMigrationDocSnap>;
  setDocMerge: (collectionName: string, docId: string, payload: Record<string, unknown>) => void;
  deleteFields: (collectionName: string, docId: string, fields: string[]) => void;
}

export interface MinimalMigrationDb {
  listCollectionDocs: (collectionName: string) => Promise<MinimalMigrationDocSnap[]>;
  getDoc: (collectionName: string, docId: string) => Promise<MinimalMigrationDocSnap>;
  setDocMerge: (collectionName: string, docId: string, payload: Record<string, unknown>) => Promise<void>;
  deleteFields: (collectionName: string, docId: string, fields: string[]) => Promise<void>;
  runInTransaction?: <T>(fn: (tx: MigrationTxContext) => Promise<T>) => Promise<T>;
}

export interface MigrationConflictDetail {
  collection: "subscriptionProducts" | "products";
  docId: string;
  reason:
    | "existing_private_value_mismatch"
    | "invalid_or_missing_cost_value"
    | "nested_confidential_field"
    | "private_doc_verification_failed"
    | "concurrent_public_doc_modified"
    | "public_doc_disappeared";
  fields: string[];
}

export interface CollectionMigrationStats {
  scanned: number;
  affected: number;
  copiedAndVerified: number;
  migrated: number;
  skippedAlreadyClean: number;
  skippedExistingMatches: number;
  conflicts: number;
  verifiedCopies: number;
  errors: number;
  affectedIds: string[];
  conflictDetails: MigrationConflictDetail[];
  failedIds: string[];
  fieldsDetected: string[];
  nestedFieldsDetected: string[];
}

export interface MigrationReport {
  runId: string;
  projectId: string;
  mode: "dry-run" | "apply";
  manifestVerified: boolean;
  manifestIntegrityMode: "hmac-sha256" | "sha256-checksum";
  startedAt: string;
  finishedAt: string;
  subscriptionProducts: CollectionMigrationStats;
  products: CollectionMigrationStats;
}

export interface RollbackManifestEntry {
  collection: "subscriptionProducts" | "products";
  docId: string;
  removedFields: Record<string, unknown>;
  migratedAt: string;
}

export interface RollbackManifest {
  version: 1;
  runId: string;
  projectId: string;
  createdAt: string;
  integrityMode: "hmac-sha256" | "sha256-checksum";
  entries: RollbackManifestEntry[];
  /** Hex-encoded SHA-256 checksum (or HMAC-SHA256 when OGS_MANIFEST_HMAC_KEY is supplied). Not an asymmetric digital signature. */
  sha256: string;
}

export interface MigrationExecutionResult {
  report: MigrationReport;
  manifest: RollbackManifest;
}

export const SUBSCRIPTION_PRIVATE_FIELDS = [
  "supplierCostUsd",
  "estimatedProfitUsd",
  "supplierProductSku",
  "wholesaleCostUsd",
  "wholesalePriceUsd",
  "costUsd",
  "markupPct",
  "profitMarginPct",
  "marginLabel",
  "netProfitUsd",
  "supplierId",
] as const;

export const PRODUCT_PRIVATE_FIELDS = [
  "costUsd",
  "supplierCostUsd",
  "wholesaleCostUsd",
  "wholesalePriceUsd",
  "markupPct",
  "profitMarginPct",
  "estimatedProfitUsd",
  "netProfitUsd",
  "marginLabel",
] as const;

const NESTED_CONFIDENTIAL_KEY_RE =
  /(cost|profit|margin|markup|wholesale|supplier.?sku|supplier.?cost|unit.?cost|landed.?cost|secret|api.?key|private.?key|webhook.?secret)/i;

function isPercentMarkupLabel(val: unknown): boolean {
  return typeof val === "string" && /^[+-]?\d+(\.\d+)?%/.test(val.trim());
}

function isFiniteNonNegative(val: unknown): val is number {
  return typeof val === "number" && Number.isFinite(val) && val >= 0;
}

function roundMoney(val: number): number {
  return Number(val.toFixed(2));
}

function numbersDiffer(a: number, b: number): boolean {
  return Math.abs(a - b) > 0.005;
}

function valuesMatch(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return !numbersDiffer(a, b);
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

export function detectNestedConfidentialFields(
  data: Record<string, unknown>,
  maxDepth = 5,
): string[] {
  const found: string[] = [];

  function walk(node: unknown, prefix: string, depth: number) {
    if (depth > maxDepth || !node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walk(node[i], `${prefix}[${i}]`, depth + 1);
      }
      return;
    }
    const obj = node as Record<string, unknown>;
    for (const [k, v] of Object.entries(obj)) {
      const nextPath = prefix ? `${prefix}.${k}` : k;
      if (NESTED_CONFIDENTIAL_KEY_RE.test(k)) {
        found.push(nextPath);
      } else if (k === "markupLabel" && isPercentMarkupLabel(v)) {
        found.push(nextPath);
      }
      if (v && typeof v === "object") {
        walk(v, nextPath, depth + 1);
      }
    }
  }

  for (const [topKey, topVal] of Object.entries(data)) {
    if (topVal && typeof topVal === "object") {
      walk(topVal, topKey, 1);
    }
  }

  return Array.from(new Set(found));
}

export function computeManifestSha256(
  entries: RollbackManifestEntry[],
  runId: string,
  projectId: string,
  hmacKey?: string,
): string {
  const payload = JSON.stringify({ version: 1, runId, projectId, entries });
  if (hmacKey && hmacKey.trim()) {
    return crypto.createHmac("sha256", hmacKey.trim()).update(payload).digest("hex");
  }
  return crypto.createHash("sha256").update(payload).digest("hex");
}

function createEmptyStats(): CollectionMigrationStats {
  return {
    scanned: 0,
    affected: 0,
    copiedAndVerified: 0,
    migrated: 0,
    skippedAlreadyClean: 0,
    skippedExistingMatches: 0,
    conflicts: 0,
    verifiedCopies: 0,
    errors: 0,
    affectedIds: [],
    conflictDetails: [],
    failedIds: [],
    fieldsDetected: [],
    nestedFieldsDetected: [],
  };
}

async function runTx<T>(db: MinimalMigrationDb, fn: (tx: MigrationTxContext) => Promise<T>): Promise<T> {
  if (db.runInTransaction) {
    return db.runInTransaction(fn);
  }
  return fn({
    getDoc: db.getDoc,
    setDocMerge: (c, id, p) => {
      void db.setDocMerge(c, id, p);
    },
    deleteFields: (c, id, f) => {
      void db.deleteFields(c, id, f);
    },
  });
}

async function acquireLock(db: MinimalMigrationDb, runId: string): Promise<void> {
  const nowMs = Date.now();
  await runTx(db, async (tx) => {
    const existing = await tx.getDoc("serverStores", LOCK_DOC_ID);
    const data = existing.data() || {};
    const expiresAtMs = typeof data.expiresAtMs === "number" ? data.expiresAtMs : 0;
    if (existing.exists && data.active === true && expiresAtMs > nowMs && data.runId !== runId) {
      throw new Error(`Migration lock is currently held by another run (${String(data.runId || "unknown")}).`);
    }
    tx.setDocMerge("serverStores", LOCK_DOC_ID, {
      active: true,
      runId,
      acquiredAt: new Date(nowMs).toISOString(),
      expiresAtMs: nowMs + LOCK_TTL_MS,
    });
  });
}

async function renewLockIfOwned(db: MinimalMigrationDb, runId: string): Promise<void> {
  const nowMs = Date.now();
  await runTx(db, async (tx) => {
    const existing = await tx.getDoc("serverStores", LOCK_DOC_ID);
    const data = existing.data() || {};
    if (!existing.exists || data.active !== true || data.runId !== runId) {
      throw new Error(`Migration lock ownership lost during execution for run ${runId}. Aborting safely.`);
    }
    tx.setDocMerge("serverStores", LOCK_DOC_ID, {
      expiresAtMs: nowMs + LOCK_TTL_MS,
      heartbeatAt: new Date(nowMs).toISOString(),
    });
  });
}

async function releaseLock(db: MinimalMigrationDb, runId: string): Promise<void> {
  try {
    await runTx(db, async (tx) => {
      const existing = await tx.getDoc("serverStores", LOCK_DOC_ID);
      const data = existing.data() || {};
      // STRICT ownership check inside transaction — never releases another migration's lock.
      if (existing.exists && data.runId === runId) {
        tx.setDocMerge("serverStores", LOCK_DOC_ID, {
          active: false,
          runId,
          releasedAt: new Date().toISOString(),
          expiresAtMs: 0,
        });
      }
    });
  } catch {
    // Non-fatal; lock expires via TTL if unreachable during teardown.
  }
}

function extractPrivateFieldsForCollection(
  collection: "subscriptionProducts" | "products",
  data: Record<string, unknown>,
): { fields: string[]; nestedHits: string[] } {
  const list = collection === "subscriptionProducts" ? SUBSCRIPTION_PRIVATE_FIELDS : PRODUCT_PRIVATE_FIELDS;
  const fields: string[] = [];
  for (const f of list) {
    if (f in data) fields.push(f);
  }
  if (isPercentMarkupLabel(data.markupLabel)) {
    fields.push("markupLabel");
  }
  const nestedHits = detectNestedConfidentialFields(data);
  return { fields, nestedHits };
}

function buildSubscriptionCandidate(
  docId: string,
  data: Record<string, unknown>,
  prevPriv: Record<string, unknown>,
): { ok: true; payload: Record<string, unknown>; matchedExisting: boolean } | { ok: false; reason: MigrationConflictDetail["reason"]; fields: string[] } {
  const conflicts: string[] = [];
  const nextPayload: Record<string, unknown> = {
    productId: docId,
    updatedAt: new Date().toISOString(),
  };

  let matchedExisting = false;

  const publicCost = isFiniteNonNegative(data.supplierCostUsd)
    ? roundMoney(data.supplierCostUsd)
    : isFiniteNonNegative(data.wholesaleCostUsd)
      ? roundMoney(data.wholesaleCostUsd)
      : isFiniteNonNegative(data.wholesalePriceUsd)
        ? roundMoney(data.wholesalePriceUsd)
        : isFiniteNonNegative(data.costUsd)
          ? roundMoney(data.costUsd)
          : null;

  const prevCost = isFiniteNonNegative(prevPriv.supplierCostUsd) ? roundMoney(prevPriv.supplierCostUsd) : null;

  if (publicCost !== null && prevCost !== null) {
    if (numbersDiffer(publicCost, prevCost)) {
      conflicts.push("supplierCostUsd");
    } else {
      nextPayload.supplierCostUsd = prevCost;
      matchedExisting = true;
    }
  } else if (publicCost !== null) {
    nextPayload.supplierCostUsd = publicCost;
  } else if (prevCost !== null) {
    nextPayload.supplierCostUsd = prevCost;
    matchedExisting = true;
  } else {
    return { ok: false, reason: "invalid_or_missing_cost_value", fields: ["supplierCostUsd"] };
  }

  const pubProfit =
    typeof data.estimatedProfitUsd === "number" && Number.isFinite(data.estimatedProfitUsd)
      ? roundMoney(data.estimatedProfitUsd)
      : typeof data.netProfitUsd === "number" && Number.isFinite(data.netProfitUsd)
        ? roundMoney(data.netProfitUsd)
        : null;
  const prevProfit =
    typeof prevPriv.estimatedProfitUsd === "number" && Number.isFinite(prevPriv.estimatedProfitUsd)
      ? roundMoney(prevPriv.estimatedProfitUsd)
      : null;

  if (pubProfit !== null && prevProfit !== null && numbersDiffer(pubProfit, prevProfit)) {
    conflicts.push("estimatedProfitUsd");
  } else if (pubProfit !== null) {
    nextPayload.estimatedProfitUsd = pubProfit;
  }

  for (const strField of ["supplierId", "supplierProductSku"] as const) {
    const pubVal = typeof data[strField] === "string" && data[strField].trim() ? data[strField].trim() : null;
    const prevVal =
      typeof prevPriv[strField] === "string" && (prevPriv[strField] as string).trim()
        ? (prevPriv[strField] as string).trim()
        : null;
    if (pubVal && prevVal && pubVal !== prevVal) {
      conflicts.push(strField);
    } else if (pubVal) {
      nextPayload[strField] = pubVal.slice(0, strField === "supplierId" ? 80 : 64);
    }
  }

  const pubMarkup = isPercentMarkupLabel(data.markupLabel)
    ? String(data.markupLabel).trim()
    : typeof data.marginLabel === "string" && data.marginLabel.trim()
      ? data.marginLabel.trim()
      : null;
  const prevMarkup = typeof prevPriv.markupLabel === "string" && prevPriv.markupLabel.trim() ? prevPriv.markupLabel.trim() : null;
  if (pubMarkup && prevMarkup && pubMarkup !== prevMarkup) {
    conflicts.push("markupLabel");
  } else if (pubMarkup) {
    nextPayload.markupLabel = pubMarkup.slice(0, 48);
  }

  if (conflicts.length > 0) {
    return { ok: false, reason: "existing_private_value_mismatch", fields: conflicts };
  }

  return { ok: true, payload: nextPayload, matchedExisting };
}

function buildProductCandidate(
  docId: string,
  data: Record<string, unknown>,
  prevPriv: Record<string, unknown>,
): { ok: true; payload: Record<string, unknown>; matchedExisting: boolean } | { ok: false; reason: MigrationConflictDetail["reason"]; fields: string[] } {
  const conflicts: string[] = [];
  const nextPayload: Record<string, unknown> = {
    productId: docId,
    updatedAt: new Date().toISOString(),
  };

  let matchedExisting = false;

  const publicCost = isFiniteNonNegative(data.costUsd)
    ? roundMoney(data.costUsd)
    : isFiniteNonNegative(data.supplierCostUsd)
      ? roundMoney(data.supplierCostUsd)
      : isFiniteNonNegative(data.wholesaleCostUsd)
        ? roundMoney(data.wholesaleCostUsd)
        : isFiniteNonNegative(data.wholesalePriceUsd)
          ? roundMoney(data.wholesalePriceUsd)
          : null;

  const prevCost = isFiniteNonNegative(prevPriv.costUsd) ? roundMoney(prevPriv.costUsd) : null;

  if (publicCost !== null && prevCost !== null) {
    if (numbersDiffer(publicCost, prevCost)) {
      conflicts.push("costUsd");
    } else {
      nextPayload.costUsd = prevCost;
      matchedExisting = true;
    }
  } else if (publicCost !== null) {
    nextPayload.costUsd = publicCost;
  } else if (prevCost !== null) {
    nextPayload.costUsd = prevCost;
    matchedExisting = true;
  } else {
    return { ok: false, reason: "invalid_or_missing_cost_value", fields: ["costUsd"] };
  }

  const pubMargin = isPercentMarkupLabel(data.markupLabel)
    ? String(data.markupLabel).trim()
    : typeof data.marginLabel === "string" && data.marginLabel.trim()
      ? data.marginLabel.trim()
      : null;
  const prevMargin =
    typeof prevPriv.marginLabel === "string" && prevPriv.marginLabel.trim() ? prevPriv.marginLabel.trim() : null;
  if (pubMargin && prevMargin && pubMargin !== prevMargin) {
    conflicts.push("marginLabel");
  } else if (pubMargin) {
    nextPayload.marginLabel = pubMargin.slice(0, 48);
  }

  if (conflicts.length > 0) {
    return { ok: false, reason: "existing_private_value_mismatch", fields: conflicts };
  }

  return { ok: true, payload: nextPayload, matchedExisting };
}

export function writeAndVerifyManifestExclusive(manifestPath: string, manifest: RollbackManifest, hmacKey?: string): void {
  const resolved = path.resolve(manifestPath);
  if (fs.existsSync(resolved)) {
    throw new Error(`Refusing to overwrite existing rollback manifest file: ${resolved}`);
  }
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const serialized = JSON.stringify(manifest, null, 2);
  // Exclusive create ('wx') prevents overwriting an existing manifest file.
  fs.writeFileSync(resolved, serialized, { encoding: "utf8", mode: 0o600, flag: "wx" });

  // Read-back verification BEFORE any destructive field deletions proceed.
  const readBack = JSON.parse(fs.readFileSync(resolved, "utf8")) as RollbackManifest;
  if (
    readBack.version !== 1 ||
    readBack.runId !== manifest.runId ||
    readBack.projectId !== manifest.projectId ||
    !Array.isArray(readBack.entries) ||
    readBack.entries.length !== manifest.entries.length
  ) {
    throw new Error("Rollback manifest read-back structure verification failed.");
  }
  const recomputed = computeManifestSha256(readBack.entries, readBack.runId, readBack.projectId, hmacKey);
  const a = Buffer.from(readBack.sha256, "hex");
  const b = Buffer.from(recomputed, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error("Rollback manifest read-back integrity check failed.");
  }
}

export async function runCostPrivacyMigration(
  db: MinimalMigrationDb,
  options: {
    apply?: boolean;
    projectId?: string;
    hmacKey?: string;
    onManifestReadyBeforeDelete?: (manifest: RollbackManifest) => Promise<void> | void;
  } = {},
): Promise<MigrationReport> {
  const result = await runCostPrivacyMigrationWithManifest(db, options);
  return result.report;
}

export async function runCostPrivacyMigrationWithManifest(
  db: MinimalMigrationDb,
  options: {
    apply?: boolean;
    projectId?: string;
    hmacKey?: string;
    /** Hook called AFTER Phase A (atomic copy + verify) and BEFORE Phase C (field deletions). If it throws, ZERO public fields are deleted. */
    onManifestReadyBeforeDelete?: (manifest: RollbackManifest) => Promise<void> | void;
  } = {},
): Promise<MigrationExecutionResult> {
  const mode: "dry-run" | "apply" = options.apply ? "apply" : "dry-run";
  const startedAt = new Date().toISOString();
  const runId = `mig-${startedAt.replace(/[:.]/g, "-")}-${crypto.randomBytes(3).toString("hex")}`;
  const projectId = options.projectId || EXPECTED_PROD_PROJECT_ID;
  const integrityMode: "hmac-sha256" | "sha256-checksum" =
    options.hmacKey && options.hmacKey.trim() ? "hmac-sha256" : "sha256-checksum";

  const report: MigrationReport = {
    runId,
    projectId,
    mode,
    manifestVerified: false,
    manifestIntegrityMode: integrityMode,
    startedAt,
    finishedAt: startedAt,
    subscriptionProducts: createEmptyStats(),
    products: createEmptyStats(),
  };

  const manifestEntries: RollbackManifestEntry[] = [];
  const plannedDeletions: Array<{
    collection: "subscriptionProducts" | "products";
    docId: string;
    fields: string[];
    expectedValues: Record<string, unknown>;
  }> = [];

  if (mode === "apply") {
    await acquireLock(db, runId);
  }

  try {
    // ------------------------------------------------------------------
    // PHASE A: Atomic Read (public + private) -> Conflict Check -> Copy -> Read-Back Verify
    // ------------------------------------------------------------------
    const configs: Array<{
      collection: "subscriptionProducts" | "products";
      destCollection: "subscriptionProductCosts" | "productCosts";
      costKey: "supplierCostUsd" | "costUsd";
      stats: CollectionMigrationStats;
      build: typeof buildSubscriptionCandidate;
    }> = [
      {
        collection: "subscriptionProducts",
        destCollection: "subscriptionProductCosts",
        costKey: "supplierCostUsd",
        stats: report.subscriptionProducts,
        build: buildSubscriptionCandidate,
      },
      {
        collection: "products",
        destCollection: "productCosts",
        costKey: "costUsd",
        stats: report.products,
        build: buildProductCandidate,
      },
    ];

    for (const cfg of configs) {
      const fieldsSet = new Set<string>();
      const nestedSet = new Set<string>();
      const docs = await db.listCollectionDocs(cfg.collection);
      cfg.stats.scanned = docs.length;

      for (let idx = 0; idx < docs.length; idx++) {
        if (idx > 0 && idx % CHUNK_PAUSE_EVERY === 0) {
          await new Promise((r) => setImmediate(r));
        }
        if (mode === "apply" && idx > 0 && idx % LOCK_HEARTBEAT_EVERY === 0) {
          await renewLockIfOwned(db, runId);
        }

        const snap = docs[idx];
        const initialData = snap.data() || {};
        const { fields: initialFields, nestedHits: initialNested } = extractPrivateFieldsForCollection(
          cfg.collection,
          initialData,
        );
        for (const f of initialFields) fieldsSet.add(f);
        for (const n of initialNested) nestedSet.add(n);

        if (initialFields.length === 0 && initialNested.length === 0) {
          cfg.stats.skippedAlreadyClean++;
          continue;
        }

        cfg.stats.affected++;
        cfg.stats.affectedIds.push(snap.id);

        if (initialNested.length > 0) {
          cfg.stats.conflicts++;
          cfg.stats.conflictDetails.push({
            collection: cfg.collection,
            docId: snap.id,
            reason: "nested_confidential_field",
            fields: initialNested,
          });
          continue;
        }

        if (mode !== "apply") {
          const existingPriv = await db.getDoc(cfg.destCollection, snap.id);
          const candidate = cfg.build(snap.id, initialData, existingPriv.data() || {});
          if (!candidate.ok) {
            cfg.stats.conflicts++;
            cfg.stats.conflictDetails.push({
              collection: cfg.collection,
              docId: snap.id,
              reason: candidate.reason,
              fields: candidate.fields,
            });
          } else if (candidate.matchedExisting) {
            cfg.stats.skippedExistingMatches++;
          }
          continue;
        }

        try {
          // Atomic transaction: ALL reads strictly before write!
          const txResult = await runTx(db, async (tx) => {
            const freshPub = await tx.getDoc(cfg.collection, snap.id);
            const existingPriv = await tx.getDoc(cfg.destCollection, snap.id);
            if (!freshPub.exists) {
              return { status: "disappeared" as const };
            }
            const pubData = freshPub.data() || {};
            const { fields, nestedHits } = extractPrivateFieldsForCollection(cfg.collection, pubData);
            if (nestedHits.length > 0) {
              return { status: "conflict" as const, reason: "nested_confidential_field" as const, fields: nestedHits };
            }
            if (fields.length === 0) {
              return { status: "already_clean" as const };
            }
            const candidate = cfg.build(snap.id, pubData, existingPriv.data() || {});
            if (!candidate.ok) {
              return { status: "conflict" as const, reason: candidate.reason, fields: candidate.fields };
            }
            tx.setDocMerge(cfg.destCollection, snap.id, candidate.payload);
            const capturedValues: Record<string, unknown> = {};
            for (const f of fields) capturedValues[f] = pubData[f];
            return {
              status: "copied" as const,
              fields,
              capturedValues,
              expectedCost: candidate.payload[cfg.costKey] as number,
              matchedExisting: candidate.matchedExisting,
            };
          });

          if (txResult.status === "disappeared") {
            cfg.stats.conflicts++;
            cfg.stats.conflictDetails.push({
              collection: cfg.collection,
              docId: snap.id,
              reason: "public_doc_disappeared",
              fields: initialFields,
            });
            continue;
          }
          if (txResult.status === "already_clean") {
            cfg.stats.skippedAlreadyClean++;
            continue;
          }
          if (txResult.status === "conflict") {
            cfg.stats.conflicts++;
            cfg.stats.conflictDetails.push({
              collection: cfg.collection,
              docId: snap.id,
              reason: txResult.reason,
              fields: txResult.fields,
            });
            continue;
          }

          if (txResult.matchedExisting) {
            cfg.stats.skippedExistingMatches++;
          }

          // Read-back verification BEFORE adding to manifest / deleting public fields
          const verified = await db.getDoc(cfg.destCollection, snap.id);
          const verifiedData = verified.data() || {};
          const actualCost = verifiedData[cfg.costKey];
          if (
            !verified.exists ||
            !isFiniteNonNegative(actualCost) ||
            numbersDiffer(roundMoney(actualCost), txResult.expectedCost)
          ) {
            cfg.stats.conflicts++;
            cfg.stats.conflictDetails.push({
              collection: cfg.collection,
              docId: snap.id,
              reason: "private_doc_verification_failed",
              fields: [cfg.costKey],
            });
            continue;
          }

          cfg.stats.verifiedCopies++;
          cfg.stats.copiedAndVerified++;

          manifestEntries.push({
            collection: cfg.collection,
            docId: snap.id,
            removedFields: txResult.capturedValues,
            migratedAt: new Date().toISOString(),
          });
          plannedDeletions.push({
            collection: cfg.collection,
            docId: snap.id,
            fields: txResult.fields,
            expectedValues: txResult.capturedValues,
          });
        } catch {
          cfg.stats.errors++;
          cfg.stats.failedIds.push(snap.id);
        }
      }

      cfg.stats.fieldsDetected = Array.from(fieldsSet);
      cfg.stats.nestedFieldsDetected = Array.from(nestedSet);
    }

    const manifestCreatedAt = new Date().toISOString();
    const manifest: RollbackManifest = {
      version: 1,
      runId,
      projectId,
      createdAt: manifestCreatedAt,
      integrityMode,
      entries: manifestEntries,
      sha256: computeManifestSha256(manifestEntries, runId, projectId, options.hmacKey),
    };

    // ------------------------------------------------------------------
    // PHASE B: Mandatory Rollback Manifest Gate (BEFORE ANY Field Deletion)
    // ------------------------------------------------------------------
    if (mode === "apply") {
      if (options.onManifestReadyBeforeDelete) {
        await options.onManifestReadyBeforeDelete(manifest);
        report.manifestVerified = true;
      }

      // ------------------------------------------------------------------
      // PHASE C: Guarded Atomic Field Deletion
      // ------------------------------------------------------------------
      for (let i = 0; i < plannedDeletions.length; i++) {
        if (i > 0 && i % LOCK_HEARTBEAT_EVERY === 0) {
          await renewLockIfOwned(db, runId);
        }
        const plan = plannedDeletions[i];
        const stats = plan.collection === "subscriptionProducts" ? report.subscriptionProducts : report.products;
        try {
          const delOutcome = await runTx(db, async (tx) => {
            const cur = await tx.getDoc(plan.collection, plan.docId);
            if (!cur.exists) return { status: "disappeared" as const };
            const curData = cur.data() || {};
            const changed: string[] = [];
            for (const f of plan.fields) {
              if (!(f in curData)) continue;
              if (!valuesMatch(curData[f], plan.expectedValues[f])) {
                changed.push(f);
              }
            }
            if (changed.length > 0) {
              return { status: "concurrent_edit" as const, fields: changed };
            }
            tx.deleteFields(plan.collection, plan.docId, plan.fields);
            return { status: "deleted" as const };
          });

          if (delOutcome.status === "disappeared") {
            stats.conflicts++;
            stats.conflictDetails.push({
              collection: plan.collection,
              docId: plan.docId,
              reason: "public_doc_disappeared",
              fields: plan.fields,
            });
          } else if (delOutcome.status === "concurrent_edit") {
            stats.conflicts++;
            stats.conflictDetails.push({
              collection: plan.collection,
              docId: plan.docId,
              reason: "concurrent_public_doc_modified",
              fields: delOutcome.fields,
            });
          } else {
            stats.migrated++;
          }
        } catch {
          stats.errors++;
          stats.failedIds.push(plan.docId);
        }
      }

      report.finishedAt = new Date().toISOString();

      // Immutable per-run history record — NEVER overwrites previous migration records & holds ZERO cost values.
      await db.setDocMerge("serverStores", `cost_privacy_migration_run_${runId}`, {
        runId,
        projectId,
        manifestVerified: report.manifestVerified,
        manifestIntegrityMode: report.manifestIntegrityMode,
        startedAt: report.startedAt,
        finishedAt: report.finishedAt,
        subscriptionScanned: report.subscriptionProducts.scanned,
        subscriptionAffected: report.subscriptionProducts.affected,
        subscriptionCopiedAndVerified: report.subscriptionProducts.copiedAndVerified,
        subscriptionMigrated: report.subscriptionProducts.migrated,
        subscriptionConflicts: report.subscriptionProducts.conflicts,
        subscriptionErrors: report.subscriptionProducts.errors,
        productsScanned: report.products.scanned,
        productsAffected: report.products.affected,
        productsCopiedAndVerified: report.products.copiedAndVerified,
        productsMigrated: report.products.migrated,
        productsConflicts: report.products.conflicts,
        productsErrors: report.products.errors,
      });
    } else {
      report.finishedAt = manifestCreatedAt;
    }

    return { report, manifest };
  } finally {
    if (mode === "apply") {
      await releaseLock(db, runId);
    }
  }
}

function wrapFirestore(firestore: Firestore): MinimalMigrationDb {
  return {
    async listCollectionDocs(collectionName) {
      const snap = await firestore.collection(collectionName).get();
      return snap.docs.map((d) => ({
        id: d.id,
        exists: d.exists,
        data: () => d.data() as Record<string, unknown>,
      }));
    },
    async getDoc(collectionName, docId) {
      const snap = await firestore.collection(collectionName).doc(docId).get();
      return {
        id: snap.id,
        exists: snap.exists,
        data: () => (snap.exists ? (snap.data() as Record<string, unknown>) : undefined),
      };
    },
    async setDocMerge(collectionName, docId, payload) {
      const sanitized = { ...payload };
      if (sanitized.updatedAt && typeof sanitized.updatedAt === "string") {
        sanitized.updatedAt = FieldValue.serverTimestamp();
      }
      await firestore.collection(collectionName).doc(docId).set(sanitized, { merge: true });
    },
    async deleteFields(collectionName, docId, fields) {
      const patch: Record<string, unknown> = { updatedAt: FieldValue.serverTimestamp() };
      for (const f of fields) {
        patch[f] = FieldValue.delete();
      }
      await firestore.collection(collectionName).doc(docId).update(patch);
    },
    async runInTransaction(fn) {
      return firestore.runTransaction(async (tx) => {
        return fn({
          async getDoc(collectionName, docId) {
            const snap = await tx.get(firestore.collection(collectionName).doc(docId));
            return {
              id: snap.id,
              exists: snap.exists,
              data: () => (snap.exists ? (snap.data() as Record<string, unknown>) : undefined),
            };
          },
          setDocMerge(collectionName, docId, payload) {
            const sanitized = { ...payload };
            if (sanitized.updatedAt && typeof sanitized.updatedAt === "string") {
              sanitized.updatedAt = FieldValue.serverTimestamp();
            }
            tx.set(firestore.collection(collectionName).doc(docId), sanitized, { merge: true });
          },
          deleteFields(collectionName, docId, fields) {
            const patch: Record<string, unknown> = { updatedAt: FieldValue.serverTimestamp() };
            for (const f of fields) {
              patch[f] = FieldValue.delete();
            }
            tx.update(firestore.collection(collectionName).doc(docId), patch);
          },
        });
      });
    },
  };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const confirmArg = args.find((a) => a.startsWith("--confirm-project="));
  const confirmProject = confirmArg ? confirmArg.split("=").slice(1).join("=").trim() : "";
  const manifestOutArg = args.find((a) => a.startsWith("--manifest-out="));
  const manifestOut = manifestOutArg ? manifestOutArg.split("=").slice(1).join("=").trim() : "";
  const hmacKey = process.env.OGS_MANIFEST_HMAC_KEY || undefined;

  if (apply && !manifestOut) {
    console.error(
      "[migrate-private-costs] Safety guard: --apply REQUIRES --manifest-out=<path> (mandatory rollback manifest before any field deletion).",
    );
    process.exitCode = 1;
    return;
  }

  if (apply && fs.existsSync(path.resolve(manifestOut))) {
    console.error(
      `[migrate-private-costs] Safety guard: refusing to overwrite existing manifest file: ${path.resolve(manifestOut)}`,
    );
    process.exitCode = 1;
    return;
  }

  const durable = getDurableFirebaseResources();
  if (!durable.ready || !durable.db) {
    console.error(
      `[migrate-private-costs] Refusing to run: ${durable.error || "FIREBASE_SERVICE_ACCOUNT_JSON is not configured."}`,
    );
    process.exitCode = 1;
    return;
  }

  if (durable.projectId !== EXPECTED_PROD_PROJECT_ID) {
    console.error(
      `[migrate-private-costs] Refusing to run: active service account project_id does not match required production project "${EXPECTED_PROD_PROJECT_ID}".`,
    );
    process.exitCode = 1;
    return;
  }

  if (apply && confirmProject !== EXPECTED_PROD_PROJECT_ID) {
    console.error(
      `[migrate-private-costs] Safety guard: --apply requires --confirm-project=${EXPECTED_PROD_PROJECT_ID}.`,
    );
    process.exitCode = 1;
    return;
  }

  const { report, manifest } = await runCostPrivacyMigrationWithManifest(wrapFirestore(durable.db), {
    apply,
    projectId: durable.projectId,
    hmacKey,
    onManifestReadyBeforeDelete: apply
      ? (m) => {
          writeAndVerifyManifestExclusive(manifestOut, m, hmacKey);
          console.error(
            `[migrate-private-costs] Rollback manifest written and verified (${m.entries.length} entries, mode=${m.integrityMode}).`,
          );
        }
      : undefined,
  });

  if (apply && !report.manifestVerified) {
    console.error("[migrate-private-costs] Manifest verification flag missing — inspect report before proceeding.");
    process.exitCode = 1;
  }

  // Prints counts, doc IDs, and field names ONLY — zero confidential values or manifest contents.
  console.log(JSON.stringify({ ...report, manifestEntryCount: manifest.entries.length }, null, 2));
}

const isDirectEntry =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  main().catch((err) => {
    console.error("[migrate-private-costs] Fatal error:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
