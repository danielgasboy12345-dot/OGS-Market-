/**
 * OGS Market — Read-Only, Spark-Friendly Encrypted Firestore Backup Script
 *
 * Security & Safety Guarantees:
 *   - STRICTLY READ-ONLY: zero writes, zero updates, zero deletes to Firestore.
 *   - Targets ONLY /products and /subscriptionProducts by default.
 *   - Preserves document IDs, Firestore data types (Timestamp, GeoPoint, DocumentReference,
 *     Bytes, special floats, nested maps/arrays, literal `__ogsType` keys).
 *   - Encrypts at rest using AES-256-GCM + scrypt (N=32768, r=8, p=1) with header AAD.
 *   - Writes locally to ignored directory (default `.tmp/backups/`) with exclusive flag `'wx'`
 *     and mode `0o600` (directory `0o700`). Never overwrites existing backup files.
 *   - Performs immediate read-back decryption & SHA-256 verification before exiting 0.
 *   - Project guard: requires `--confirm-project=ogs-market---live` (or `--emulator` with
 *     FIRESTORE_EMULATOR_HOST on 127.0.0.1/localhost + `demo-*` project ID).
 *   - NEVER accepts passphrase on CLI args and NEVER prints confidential fields, doc data,
 *     passphrases, or service-account JSON.
 *
 * Usage (read-only count estimate, ~1 read per 1,000 docs):
 *   npx tsx scripts/backup-firestore-encrypted.ts --confirm-project=ogs-market---live --estimate-reads
 *
 * Usage (full encrypted read-only backup):
 *   npx tsx scripts/backup-firestore-encrypted.ts --confirm-project=ogs-market---live --out-dir=.tmp/backups
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cert, deleteApp, initializeApp } from "firebase-admin/app";
import { FieldPath, getFirestore, type Firestore, type QueryDocumentSnapshot } from "firebase-admin/firestore";
import {
  DEFAULT_BACKUP_COLLECTIONS,
  EXPECTED_PROD_PROJECT_ID,
  buildBackupPayload,
  buildSidecarMeta,
  decryptBackupEnvelope,
  encodeFirestoreDocData,
  encryptBackupPayload,
  isLocalEmulatorHost,
  promptExplicitBackupConfirmation,
  resolvePassphraseInteractive,
  sha256Hex,
  timingSafeHexEqual,
  verifyBackupPayloadIntegrity,
  type BackupSidecarMeta,
  type EncryptedBackupEnvelope,
  type SerializedDocRecord,
} from "./backup-crypto.ts";
import {
  loadServiceAccountFromEnvFile,
  loadServiceAccountFromJsonFile,
  loadServiceAccountFromProcessEnv,
} from "./service-account-loader.ts";

export interface BackupRunSummary {
  mode: "verify_credentials" | "estimate" | "backup";
  credentialSource?: "env_file" | "sa_file" | "process_env";
  projectId: string;
  databaseId: string;
  collections: Record<string, number>;
  totalDocCount: number;
  estimatedDocumentReads: number;
  encryptedFilePath?: string;
  sidecarFilePath?: string;
  encryptedFileBytes?: number;
  ciphertextSha256?: string;
  payloadSha256?: string;
  readBackVerified?: boolean;
  elapsedMs: number;
}

const DEFAULT_OUT_DIR = ".tmp/backups";
const DEFAULT_PAGE_SIZE = 250;

export async function readCollectionPaginated(
  db: Firestore,
  collectionName: string,
  pageSize = DEFAULT_PAGE_SIZE,
): Promise<{ docs: SerializedDocRecord[]; billedReadEstimate: number }> {
  const docs: SerializedDocRecord[] = [];
  let lastDoc: QueryDocumentSnapshot | null = null;
  let queriesIssued = 0;

  while (true) {
    let q = db.collection(collectionName).orderBy(FieldPath.documentId()).limit(pageSize);
    if (lastDoc) {
      q = q.startAfter(lastDoc);
    }
    const snap = await q.get();
    queriesIssued += 1;

    if (snap.empty) {
      break;
    }

    for (const d of snap.docs) {
      docs.push({
        id: d.id,
        data: encodeFirestoreDocData(d.data() as Record<string, unknown>),
      });
    }

    if (snap.docs.length < pageSize) {
      break;
    }
    lastDoc = snap.docs[snap.docs.length - 1];
  }

  // Firestore bills 1 read per returned doc (minimum 1 read if the collection is empty).
  const billedReadEstimate = Math.max(docs.length, queriesIssued > 0 && docs.length === 0 ? 1 : docs.length);
  return { docs, billedReadEstimate };
}

export async function estimateCollectionReads(
  db: Firestore,
  collections: readonly string[],
): Promise<{ counts: Record<string, number>; totalDocs: number; estimatedAggregationReads: number }> {
  const counts: Record<string, number> = {};
  let totalDocs = 0;
  let estimatedAggregationReads = 0;

  for (const colName of collections) {
    const agg = await db.collection(colName).count().get();
    const n = agg.data().count;
    counts[colName] = n;
    totalDocs += n;
    // Aggregation count() bills 1 read per 1,000 index entries matched (min 1 read).
    estimatedAggregationReads += Math.max(1, Math.ceil(n / 1000));
  }

  return { counts, totalDocs, estimatedAggregationReads };
}

export async function runEncryptedFirestoreBackup(
  db: Firestore,
  options: {
    projectId: string;
    databaseId: string;
    outDir: string;
    passphrase: string;
    collections?: readonly string[];
    pageSize?: number;
    filePrefix?: string;
  },
): Promise<BackupRunSummary> {
  const started = Date.now();
  const collections = options.collections ?? DEFAULT_BACKUP_COLLECTIONS;
  const pageSize = Math.max(10, Math.min(500, options.pageSize ?? DEFAULT_PAGE_SIZE));

  const collected: Record<string, SerializedDocRecord[]> = {};
  const counts: Record<string, number> = {};
  let totalReadEstimate = 0;

  for (const colName of collections) {
    const res = await readCollectionPaginated(db, colName, pageSize);
    collected[colName] = res.docs;
    counts[colName] = res.docs.length;
    totalReadEstimate += res.billedReadEstimate;
  }

  const payload = buildBackupPayload({
    projectId: options.projectId,
    databaseId: options.databaseId,
    collections: collected,
    includeSubcollections: false,
  });

  const integrityPre = verifyBackupPayloadIntegrity(payload);
  if (!integrityPre.ok) {
    throw new Error(`Pre-encryption integrity check failed: ${integrityPre.error}`);
  }

  const { envelope, ciphertextSha256 } = encryptBackupPayload(payload, options.passphrase);

  const outDirResolved = path.resolve(options.outDir);
  fs.mkdirSync(outDirResolved, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(outDirResolved, 0o700);
  } catch {
    // Windows NTFS ignores POSIX chmod; PowerShell icacls guidance covers Windows ACL hardening.
  }

  const stamp = payload.createdAt.replace(/[:.]/g, "-");
  const safePrefix = (options.filePrefix || options.projectId).replace(/[^a-zA-Z0-9_-]/g, "_");
  const encFileName = `${safePrefix}-${stamp}.ogsbackup.enc`;
  const metaFileName = `${safePrefix}-${stamp}.ogsbackup.meta.json`;
  const encFilePath = path.join(outDirResolved, encFileName);
  const metaFilePath = path.join(outDirResolved, metaFileName);

  const encSerialized = JSON.stringify(envelope, null, 2);
  fs.writeFileSync(encFilePath, encSerialized, { encoding: "utf8", mode: 0o600, flag: "wx" });
  const encryptedFileBytes = Buffer.byteLength(encSerialized, "utf8");

  const sidecar: BackupSidecarMeta = buildSidecarMeta(
    payload,
    encFileName,
    ciphertextSha256,
    encryptedFileBytes,
  );
  fs.writeFileSync(metaFilePath, JSON.stringify(sidecar, null, 2), {
    encoding: "utf8",
    mode: 0o600,
    flag: "wx",
  });

  // Immediate read-back decryption & integrity verification (in memory only)
  const readBackEnv = JSON.parse(fs.readFileSync(encFilePath, "utf8")) as EncryptedBackupEnvelope;
  const readBackCiphertext = Buffer.from(readBackEnv.ciphertextBase64, "base64");
  if (!timingSafeHexEqual(sha256Hex(readBackCiphertext), ciphertextSha256)) {
    throw new Error("Read-back ciphertext SHA-256 verification failed.");
  }
  const decrypted = decryptBackupEnvelope(readBackEnv, options.passphrase);
  const readBackIntegrity = verifyBackupPayloadIntegrity(decrypted);
  if (!readBackIntegrity.ok) {
    throw new Error(`Read-back decrypted integrity check failed: ${readBackIntegrity.error}`);
  }
  if (!timingSafeHexEqual(decrypted.payloadSha256, payload.payloadSha256)) {
    throw new Error("Read-back payload SHA-256 mismatch.");
  }

  return {
    mode: "backup",
    projectId: options.projectId,
    databaseId: options.databaseId,
    collections: counts,
    totalDocCount: payload.totalDocCount,
    estimatedDocumentReads: totalReadEstimate,
    encryptedFilePath: encFilePath,
    sidecarFilePath: metaFilePath,
    encryptedFileBytes,
    ciphertextSha256,
    payloadSha256: payload.payloadSha256,
    readBackVerified: true,
    elapsedMs: Date.now() - started,
  };
}

function ensureWritableOutDir(outDir: string): string {
  const resolved = path.resolve(outDir);
  fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(resolved, 0o700);
  } catch {
    // Windows NTFS ignores POSIX chmod; PowerShell icacls must restrict NTFS ACLs BEFORE running.
  }
  fs.accessSync(resolved, fs.constants.W_OK);
  return resolved;
}

function parseCliArgs(argv: string[]) {
  const estimateReads = argv.includes("--estimate-reads");
  const verifyCredentialsOnly = argv.includes("--verify-credentials-only");
  const confirmCreateBackup = argv.includes("--confirm-create-backup");
  const emulator = argv.includes("--emulator");
  const confirmArg = argv.find((a) => a.startsWith("--confirm-project="));
  const confirmProject = confirmArg ? confirmArg.slice("--confirm-project=".length).trim() : "";
  const envFileArg = argv.find((a) => a.startsWith("--env-file="));
  const envFile = envFileArg ? envFileArg.slice("--env-file=".length).trim() : "";
  const saFileArg = argv.find((a) => a.startsWith("--sa-file="));
  const saFile = saFileArg ? saFileArg.slice("--sa-file=".length).trim() : "";
  const outDirArg = argv.find((a) => a.startsWith("--out-dir="));
  const outDir = outDirArg ? outDirArg.slice("--out-dir=".length).trim() : DEFAULT_OUT_DIR;
  const pageSizeArg = argv.find((a) => a.startsWith("--page-size="));
  const pageSize = pageSizeArg ? Number(pageSizeArg.slice("--page-size=".length).trim()) : DEFAULT_PAGE_SIZE;
  const emulatorProjectArg = argv.find((a) => a.startsWith("--emulator-project="));
  const emulatorProject = emulatorProjectArg
    ? emulatorProjectArg.slice("--emulator-project=".length).trim()
    : "demo-ogs-market-backup";

  if (envFile && saFile) {
    throw new Error("Pass either --env-file or --sa-file, not both.");
  }
  if (!Number.isFinite(pageSize) || pageSize < 10 || pageSize > 500) {
    throw new Error("--page-size must be a number between 10 and 500.");
  }
  return {
    estimateReads,
    verifyCredentialsOnly,
    confirmCreateBackup,
    emulator,
    confirmProject,
    envFile,
    saFile,
    outDir,
    pageSize,
    emulatorProject,
  };
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.emulator) {
    if (!isLocalEmulatorHost(process.env.FIRESTORE_EMULATOR_HOST)) {
      console.error("[backup] Refusing --emulator run: FIRESTORE_EMULATOR_HOST must point to 127.0.0.1:<port> or localhost:<port>.");
      process.exitCode = 1;
      return;
    }
    if (!args.emulatorProject.startsWith("demo-")) {
      console.error("[backup] Refusing --emulator run: --emulator-project must start with 'demo-'.");
      process.exitCode = 1;
      return;
    }
    const app = initializeApp({ projectId: args.emulatorProject }, `ogs-backup-emu-${Date.now()}`);
    try {
      const db = getFirestore(app);
      if (args.estimateReads) {
        const started = Date.now();
        const est = await estimateCollectionReads(db, DEFAULT_BACKUP_COLLECTIONS);
        console.log(
          JSON.stringify(
            {
              mode: "estimate",
              projectId: args.emulatorProject,
              databaseId: "(default)",
              collections: est.counts,
              totalDocCount: est.totalDocs,
              estimatedDocumentReads: est.estimatedAggregationReads,
              elapsedMs: Date.now() - started,
            } satisfies BackupRunSummary,
            null,
            2,
          ),
        );
        return;
      }
      ensureWritableOutDir(args.outDir);
      const passphrase = await resolvePassphraseInteractive("OGS_BACKUP_PASSPHRASE");
      const summary = await runEncryptedFirestoreBackup(db, {
        projectId: args.emulatorProject,
        databaseId: "(default)",
        outDir: args.outDir,
        passphrase,
        pageSize: args.pageSize,
      });
      console.log(JSON.stringify(summary, null, 2));
    } finally {
      await deleteApp(app);
    }
    return;
  }

  // Production read-only path — strictly fail-closed before ANY network or Firestore call.
  const started = Date.now();
  if (args.confirmProject !== EXPECTED_PROD_PROJECT_ID) {
    console.error(
      `[backup] Safety stop: pass --confirm-project=${EXPECTED_PROD_PROJECT_ID} to authorize a read-only production operation.`,
    );
    process.exitCode = 1;
    return;
  }

  const credRes = args.envFile
    ? loadServiceAccountFromEnvFile(args.envFile, EXPECTED_PROD_PROJECT_ID)
    : args.saFile
      ? loadServiceAccountFromJsonFile(args.saFile, EXPECTED_PROD_PROJECT_ID)
      : loadServiceAccountFromProcessEnv(EXPECTED_PROD_PROJECT_ID);

  if (!credRes.ok) {
    console.error(`[backup] Safety stop (${credRes.code}): ${credRes.error} Zero Firestore reads performed.`);
    process.exitCode = 1;
    return;
  }

  if (args.verifyCredentialsOnly) {
    // Dry-run SDK cert validation locally (zero network requests, zero Firestore reads)
    const testApp = initializeApp(
      { credential: cert(credRes.account), projectId: credRes.projectId },
      `ogs-backup-cred-check-${Date.now()}`,
    );
    try {
      const db =
        credRes.databaseId !== "(default)"
          ? getFirestore(testApp, credRes.databaseId)
          : getFirestore(testApp);
      db.settings({ ignoreUndefinedProperties: true });
      ensureWritableOutDir(args.outDir);
      console.log(
        JSON.stringify(
          {
            mode: "verify_credentials",
            credentialSource: credRes.source,
            projectId: credRes.projectId,
            databaseId: credRes.databaseId,
            collections: {},
            totalDocCount: 0,
            estimatedDocumentReads: 0,
            elapsedMs: Date.now() - started,
          } satisfies BackupRunSummary,
          null,
          2,
        ),
      );
      return;
    } finally {
      await deleteApp(testApp);
    }
  }

  if (!args.estimateReads) {
    // Verify writable output directory BEFORE spending Spark read quota
    ensureWritableOutDir(args.outDir);
    if (!args.confirmCreateBackup) {
      const approved = await promptExplicitBackupConfirmation(credRes.projectId, DEFAULT_BACKUP_COLLECTIONS);
      if (!approved) {
        console.error(
          "[backup] Backup cancelled: confirmation required before creating a production backup (pass --confirm-create-backup for non-interactive runs). Zero Firestore reads performed.",
        );
        process.exitCode = 1;
        return;
      }
    }
  }

  const passphrase = args.estimateReads
    ? ""
    : await resolvePassphraseInteractive("OGS_BACKUP_PASSPHRASE", { confirm: true });

  const app = initializeApp(
    { credential: cert(credRes.account), projectId: credRes.projectId },
    `ogs-backup-prod-ro-${Date.now()}`,
  );
  try {
    const db =
      credRes.databaseId !== "(default)"
        ? getFirestore(app, credRes.databaseId)
        : getFirestore(app);
    db.settings({ ignoreUndefinedProperties: true });

    if (args.estimateReads) {
      const est = await estimateCollectionReads(db, DEFAULT_BACKUP_COLLECTIONS);
      console.log(
        JSON.stringify(
          {
            mode: "estimate",
            credentialSource: credRes.source,
            projectId: credRes.projectId,
            databaseId: credRes.databaseId,
            collections: est.counts,
            totalDocCount: est.totalDocs,
            estimatedDocumentReads: est.estimatedAggregationReads,
            elapsedMs: Date.now() - started,
          } satisfies BackupRunSummary,
          null,
          2,
        ),
      );
      return;
    }

    const summary = await runEncryptedFirestoreBackup(db, {
      projectId: credRes.projectId,
      databaseId: credRes.databaseId,
      outDir: args.outDir,
      passphrase,
      pageSize: args.pageSize,
    });
    console.log(JSON.stringify({ ...summary, credentialSource: credRes.source }, null, 2));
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
    console.error("[backup] Failed:", err instanceof Error ? err.message : "unexpected_error");
    process.exitCode = 1;
  });
}
