/**
 * OGS Market — Offline Encrypted Backup Integrity Verification Script
 *
 * Strictly offline/local: zero Firestore calls, zero network calls, zero plaintext writes.
 * Checks:
 *   1. Outer ciphertext SHA-256 against companion .meta.json sidecar (if present).
 *   2. AES-256-GCM decryption & header AAD authentication.
 *   3. Expected projectId, databaseId, and required collections presence.
 *   4. Per-collection document count, duplicate ID check, and SHA-256 checksums.
 *   5. Full payload SHA-256 checksum and lossless Firestore type decode check.
 *
 * Usage:
 *   npx tsx scripts/verify-firestore-backup.ts --file=.tmp/backups/<file>.ogsbackup.enc [--expect-project=ogs-market---live]
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_BACKUP_COLLECTIONS,
  decryptBackupEnvelope,
  resolvePassphraseInteractive,
  sha256Hex,
  timingSafeHexEqual,
  verifyBackupPayloadIntegrity,
  type BackupSidecarMeta,
  type EncryptedBackupEnvelope,
} from "./backup-crypto.ts";

export interface BackupVerificationResult {
  ok: boolean;
  projectId: string;
  databaseId: string;
  createdAt: string;
  collections: Record<string, { docCount: number; sha256: string }>;
  totalDocCount: number;
  sidecarChecked: boolean;
  sidecarMatched: boolean | null;
  payloadSha256: string;
  ciphertextSha256: string;
  requiredCollectionsPresent: boolean;
}

export function verifyEncryptedBackupFile(
  filePath: string,
  passphrase: string,
  options: {
    metaPath?: string;
    expectedProjectId?: string;
    requiredCollections?: readonly string[];
  } = {},
): BackupVerificationResult {
  const resolvedFile = path.resolve(filePath);
  if (!fs.existsSync(resolvedFile)) {
    throw new Error("Encrypted backup file does not exist.");
  }

  const envelope = JSON.parse(fs.readFileSync(resolvedFile, "utf8")) as EncryptedBackupEnvelope;
  const ciphertextBuf = Buffer.from(String(envelope.ciphertextBase64 || ""), "base64");
  const actualCiphertextSha = sha256Hex(ciphertextBuf);

  const defaultMeta = resolvedFile.replace(/\.ogsbackup\.enc$/, ".ogsbackup.meta.json");
  const resolvedMeta = options.metaPath
    ? path.resolve(options.metaPath)
    : defaultMeta !== resolvedFile && fs.existsSync(defaultMeta)
      ? defaultMeta
      : null;

  let sidecarChecked = false;
  let sidecarMatched: boolean | null = null;
  if (resolvedMeta && fs.existsSync(resolvedMeta)) {
    sidecarChecked = true;
    const meta = JSON.parse(fs.readFileSync(resolvedMeta, "utf8")) as BackupSidecarMeta;
    const hashOk = timingSafeHexEqual(actualCiphertextSha, meta.ciphertextSha256);
    const projectOk = meta.projectId === envelope.header.projectId;
    const dbOk = meta.databaseId === envelope.header.databaseId;
    sidecarMatched = hashOk && projectOk && dbOk;
    if (!sidecarMatched) {
      throw new Error("Sidecar metadata or ciphertext SHA-256 checksum mismatch (possible tampering or corruption).");
    }
  }

  const payload = decryptBackupEnvelope(envelope, passphrase);
  const integrity = verifyBackupPayloadIntegrity(payload);
  if (!integrity.ok) {
    throw new Error(integrity.error);
  }

  if (options.expectedProjectId && payload.projectId !== options.expectedProjectId) {
    throw new Error(
      `Backup projectId ("${payload.projectId}") does not match expected projectId ("${options.expectedProjectId}").`,
    );
  }

  const requiredCols = options.requiredCollections ?? DEFAULT_BACKUP_COLLECTIONS;
  const requiredCollectionsPresent = requiredCols.every((c) => Object.prototype.hasOwnProperty.call(payload.collections, c));

  const collectionsSummary: Record<string, { docCount: number; sha256: string }> = {};
  for (const colName of Object.keys(payload.collections).sort()) {
    const col = payload.collections[colName];
    collectionsSummary[colName] = { docCount: col.docCount, sha256: col.sha256 };
  }

  if (sidecarChecked) {
    const meta = JSON.parse(fs.readFileSync(resolvedMeta!, "utf8")) as BackupSidecarMeta;
    if (meta.totalDocCount !== payload.totalDocCount) {
      throw new Error("Sidecar totalDocCount does not match decrypted payload.");
    }
  }

  return {
    ok: true,
    projectId: payload.projectId,
    databaseId: payload.databaseId,
    createdAt: payload.createdAt,
    collections: collectionsSummary,
    totalDocCount: payload.totalDocCount,
    sidecarChecked,
    sidecarMatched,
    payloadSha256: payload.payloadSha256,
    ciphertextSha256: actualCiphertextSha,
    requiredCollectionsPresent,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const fileArg = argv.find((a) => a.startsWith("--file="));
  const filePath = fileArg ? fileArg.slice("--file=".length).trim() : "";
  const metaArg = argv.find((a) => a.startsWith("--meta="));
  const metaPath = metaArg ? metaArg.slice("--meta=".length).trim() : undefined;
  const expectProjectArg = argv.find((a) => a.startsWith("--expect-project="));
  const expectedProjectId = expectProjectArg ? expectProjectArg.slice("--expect-project=".length).trim() : undefined;

  if (!filePath) {
    console.error("[verify-backup] Missing required --file=<path>.ogsbackup.enc");
    process.exitCode = 1;
    return;
  }

  const passphrase = await resolvePassphraseInteractive("OGS_BACKUP_PASSPHRASE");
  const result = verifyEncryptedBackupFile(filePath, passphrase, { metaPath, expectedProjectId });
  console.log(JSON.stringify(result, null, 2));
}

const normalizeEntryPath = (p: string) =>
  process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p);

const isDirectEntry =
  typeof process.argv[1] === "string" &&
  normalizeEntryPath(process.argv[1]) === normalizeEntryPath(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  main().catch((err) => {
    console.error("[verify-backup] FAILED:", err instanceof Error ? err.message : "verification_error");
    process.exitCode = 1;
  });
}
