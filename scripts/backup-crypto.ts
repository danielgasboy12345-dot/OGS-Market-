/**
 * OGS Market — Shared Encrypted Backup Codec & Cryptography Helpers
 *
 * Pure local utility (zero network calls, zero Firestore writes):
 * - Lossless typed serialization for Firestore Timestamp, GeoPoint, DocumentReference,
 *   Bytes/Buffer, special IEEE-754 numbers, nested arrays/maps, and literal `__ogsType` keys.
 * - Authenticated encryption via AES-256-GCM + scrypt (N=32768, r=8, p=1) with random
 *   32-byte salt, random 12-byte IV, and header bound as Additional Authenticated Data (AAD).
 * - Deterministic SHA-256 integrity hashes per collection and across the full payload.
 * - Hidden TTY passphrase prompt (never pass passphrases on CLI argv).
 */

import crypto from "node:crypto";
import readline from "node:readline";
import { DocumentReference, GeoPoint, Timestamp, type Firestore } from "firebase-admin/firestore";

export const BACKUP_FORMAT_ID = "ogs-market-firestore-backup";
export const BACKUP_FORMAT_VERSION = 1;
export const DEFAULT_BACKUP_COLLECTIONS = ["products", "subscriptionProducts"] as const;
export const EXPECTED_PROD_PROJECT_ID = "ogs-market---live";
export const MIN_PASSPHRASE_LENGTH = 16;
export const RECOMMENDED_PASSPHRASE_LENGTH = 24;

export const SCRYPT_PARAMS = {
  N: 32768,
  r: 8,
  p: 1,
  keyLen: 32,
  maxmem: 64 * 1024 * 1024,
} as const;

export interface SerializedDocRecord {
  id: string;
  data: Record<string, unknown>;
}

export interface BackupCollectionPayload {
  name: string;
  docCount: number;
  sha256: string;
  documents: SerializedDocRecord[];
}

export interface BackupPlaintextPayload {
  format: typeof BACKUP_FORMAT_ID;
  version: typeof BACKUP_FORMAT_VERSION;
  projectId: string;
  databaseId: string;
  createdAt: string;
  includeSubcollections: boolean;
  totalDocCount: number;
  payloadSha256: string;
  collections: Record<string, BackupCollectionPayload>;
}

export interface BackupEnvelopeHeader {
  format: typeof BACKUP_FORMAT_ID;
  version: typeof BACKUP_FORMAT_VERSION;
  projectId: string;
  databaseId: string;
  collections: string[];
  createdAt: string;
  kdf: "scrypt";
  scrypt: { N: number; r: number; p: number; keyLen: number };
  cipher: "aes-256-gcm";
  saltHex: string;
  ivHex: string;
}

export interface EncryptedBackupEnvelope {
  header: BackupEnvelopeHeader;
  authTagHex: string;
  ciphertextBase64: string;
}

export interface BackupSidecarMeta {
  format: typeof BACKUP_FORMAT_ID;
  version: typeof BACKUP_FORMAT_VERSION;
  projectId: string;
  databaseId: string;
  collections: string[];
  createdAt: string;
  collectionCounts: Record<string, number>;
  totalDocCount: number;
  encryptedFileName: string;
  ciphertextSha256: string;
  encryptedFileBytes: number;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== "object") return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively encodes a Firestore value into a lossless JSON-safe representation.
 * Preserves Timestamp, GeoPoint, DocumentReference, Bytes, NaN/Infinity/-0, and
 * escapes any user object containing a literal `__ogsType` property.
 */
export function encodeFirestoreValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;

  if (typeof value === "number") {
    if (Number.isNaN(value)) return { __ogsType: "specialNumber", value: "NaN" };
    if (value === Infinity) return { __ogsType: "specialNumber", value: "Infinity" };
    if (value === -Infinity) return { __ogsType: "specialNumber", value: "-Infinity" };
    if (Object.is(value, -0)) return { __ogsType: "specialNumber", value: "-0" };
    return value;
  }

  if (typeof value === "string" || typeof value === "boolean") return value;

  if (value instanceof Timestamp) {
    return {
      __ogsType: "timestamp",
      seconds: value.seconds,
      nanoseconds: value.nanoseconds,
    };
  }

  if (value instanceof GeoPoint) {
    return {
      __ogsType: "geopoint",
      latitude: value.latitude,
      longitude: value.longitude,
    };
  }

  if (value instanceof DocumentReference) {
    return {
      __ogsType: "ref",
      path: value.path,
    };
  }

  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return {
      __ogsType: "bytes",
      base64: Buffer.from(value).toString("base64"),
    };
  }

  if (value instanceof Date) {
    const ts = Timestamp.fromDate(value);
    return {
      __ogsType: "timestamp",
      seconds: ts.seconds,
      nanoseconds: ts.nanoseconds,
    };
  }

  if (Array.isArray(value)) {
    return value.map((item) => encodeFirestoreValue(item));
  }

  if (isPlainObject(value)) {
    const sortedKeys = Object.keys(value).sort();
    const encoded: Record<string, unknown> = {};
    for (const k of sortedKeys) {
      encoded[k] = encodeFirestoreValue(value[k]);
    }
    if ("__ogsType" in value) {
      return { __ogsType: "map", entries: encoded };
    }
    return encoded;
  }

  // Fallback for duck-typed Firestore objects (e.g. cross-package instances)
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (
      typeof rec.seconds === "number" &&
      typeof rec.nanoseconds === "number" &&
      typeof rec.toDate === "function"
    ) {
      return { __ogsType: "timestamp", seconds: rec.seconds, nanoseconds: rec.nanoseconds };
    }
    if (
      typeof rec.latitude === "number" &&
      typeof rec.longitude === "number" &&
      typeof rec.isEqual === "function"
    ) {
      return { __ogsType: "geopoint", latitude: rec.latitude, longitude: rec.longitude };
    }
    if (typeof rec.path === "string" && typeof rec.firestore === "object" && rec.firestore !== null) {
      return { __ogsType: "ref", path: rec.path };
    }
    if (typeof rec.toUint8Array === "function") {
      const u8 = (rec.toUint8Array as () => Uint8Array)();
      return { __ogsType: "bytes", base64: Buffer.from(u8).toString("base64") };
    }
  }

  throw new Error(`Unsupported Firestore value type encountered during encoding: ${typeof value}`);
}

export function encodeFirestoreDocData(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(data).sort()) {
    out[k] = encodeFirestoreValue(data[k]);
  }
  return out;
}

/**
 * Recursively decodes a lossless backup value back into native Firestore types.
 * When `targetDb` is provided, DocumentReference values are bound to `targetDb`.
 */
export function decodeFirestoreValue(value: unknown, targetDb?: Firestore): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => decodeFirestoreValue(item, targetDb));
  }

  if (isPlainObject(value)) {
    if (typeof value.__ogsType === "string") {
      const marker = value.__ogsType;
      if (marker === "specialNumber") {
        if (value.value === "NaN") return Number.NaN;
        if (value.value === "Infinity") return Infinity;
        if (value.value === "-Infinity") return -Infinity;
        if (value.value === "-0") return -0;
        throw new Error("Invalid specialNumber marker in backup.");
      }
      if (marker === "timestamp") {
        if (typeof value.seconds !== "number" || typeof value.nanoseconds !== "number") {
          throw new Error("Invalid timestamp marker in backup.");
        }
        return new Timestamp(value.seconds, value.nanoseconds);
      }
      if (marker === "geopoint") {
        if (typeof value.latitude !== "number" || typeof value.longitude !== "number") {
          throw new Error("Invalid geopoint marker in backup.");
        }
        return new GeoPoint(value.latitude, value.longitude);
      }
      if (marker === "bytes") {
        if (typeof value.base64 !== "string") {
          throw new Error("Invalid bytes marker in backup.");
        }
        return Buffer.from(value.base64, "base64");
      }
      if (marker === "ref") {
        if (typeof value.path !== "string" || !value.path.includes("/")) {
          throw new Error("Invalid DocumentReference marker in backup.");
        }
        if (targetDb) {
          return targetDb.doc(value.path);
        }
        return { __ogsType: "ref", path: value.path };
      }
      if (marker === "map") {
        if (!isPlainObject(value.entries)) {
          throw new Error("Invalid escaped map marker in backup.");
        }
        const restored: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value.entries)) {
          restored[k] = decodeFirestoreValue(v, targetDb);
        }
        return restored;
      }
      throw new Error(`Unknown Firestore type marker in backup: ${marker}`);
    }

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = decodeFirestoreValue(v, targetDb);
    }
    return out;
  }

  throw new Error(`Unsupported value type during backup decode: ${typeof value}`);
}

export function decodeFirestoreDocData(
  data: Record<string, unknown>,
  targetDb?: Firestore,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    out[k] = decodeFirestoreValue(v, targetDb);
  }
  return out;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`).join(",")}}`;
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

export function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  const a = Buffer.from(String(aHex || ""), "hex");
  const b = Buffer.from(String(bHex || ""), "hex");
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function buildBackupPayload(params: {
  projectId: string;
  databaseId: string;
  collections: Record<string, SerializedDocRecord[]>;
  createdAt?: string;
  includeSubcollections?: boolean;
}): BackupPlaintextPayload {
  const createdAt = params.createdAt ?? new Date().toISOString();
  const builtCollections: Record<string, BackupCollectionPayload> = {};
  let totalDocCount = 0;

  for (const colName of Object.keys(params.collections).sort()) {
    const sortedDocs = [...params.collections[colName]].sort((a, b) => a.id.localeCompare(b.id));
    const colSha = sha256Hex(canonicalJson(sortedDocs));
    builtCollections[colName] = {
      name: colName,
      docCount: sortedDocs.length,
      sha256: colSha,
      documents: sortedDocs,
    };
    totalDocCount += sortedDocs.length;
  }

  const payloadSha256 = sha256Hex(
    canonicalJson({
      format: BACKUP_FORMAT_ID,
      version: BACKUP_FORMAT_VERSION,
      projectId: params.projectId,
      databaseId: params.databaseId,
      collections: builtCollections,
    }),
  );

  return {
    format: BACKUP_FORMAT_ID,
    version: BACKUP_FORMAT_VERSION,
    projectId: params.projectId,
    databaseId: params.databaseId,
    createdAt,
    includeSubcollections: Boolean(params.includeSubcollections),
    totalDocCount,
    payloadSha256,
    collections: builtCollections,
  };
}

export function verifyBackupPayloadIntegrity(
  payload: BackupPlaintextPayload,
): { ok: true } | { ok: false; error: string } {
  if (!payload || payload.format !== BACKUP_FORMAT_ID || payload.version !== BACKUP_FORMAT_VERSION) {
    return { ok: false, error: "Invalid backup payload format or version." };
  }
  if (!payload.projectId || !payload.databaseId || !payload.collections || typeof payload.collections !== "object") {
    return { ok: false, error: "Missing required backup payload metadata." };
  }

  let totalDocs = 0;
  for (const colName of Object.keys(payload.collections).sort()) {
    const col = payload.collections[colName];
    if (!col || col.name !== colName || !Array.isArray(col.documents)) {
      return { ok: false, error: `Invalid collection structure for "${colName}".` };
    }
    if (col.docCount !== col.documents.length) {
      return { ok: false, error: `Document count mismatch in collection "${colName}".` };
    }
    const seenIds = new Set<string>();
    for (const doc of col.documents) {
      if (!doc || typeof doc.id !== "string" || !doc.id || !doc.data || typeof doc.data !== "object") {
        return { ok: false, error: `Invalid document entry in collection "${colName}".` };
      }
      if (seenIds.has(doc.id)) {
        return { ok: false, error: `Duplicate document ID detected in collection "${colName}".` };
      }
      seenIds.add(doc.id);
      // Ensure every typed field decodes cleanly without invalid markers
      decodeFirestoreDocData(doc.data);
    }
    const recomputedColSha = sha256Hex(canonicalJson([...col.documents].sort((a, b) => a.id.localeCompare(b.id))));
    if (!timingSafeHexEqual(recomputedColSha, col.sha256)) {
      return { ok: false, error: `Collection checksum mismatch for "${colName}".` };
    }
    totalDocs += col.documents.length;
  }

  if (totalDocs !== payload.totalDocCount) {
    return { ok: false, error: "Total document count mismatch across backup." };
  }

  const recomputedPayloadSha = sha256Hex(
    canonicalJson({
      format: payload.format,
      version: payload.version,
      projectId: payload.projectId,
      databaseId: payload.databaseId,
      collections: payload.collections,
    }),
  );

  if (!timingSafeHexEqual(recomputedPayloadSha, payload.payloadSha256)) {
    return { ok: false, error: "Full payload SHA-256 checksum mismatch." };
  }

  return { ok: true };
}

function buildAad(header: BackupEnvelopeHeader): Buffer {
  return Buffer.from(canonicalJson(header), "utf8");
}

export function encryptBackupPayload(
  payload: BackupPlaintextPayload,
  passphrase: string,
): { envelope: EncryptedBackupEnvelope; ciphertextSha256: string } {
  if (!passphrase || passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Backup passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  }

  const salt = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(passphrase, salt, SCRYPT_PARAMS.keyLen, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
    maxmem: SCRYPT_PARAMS.maxmem,
  });

  const header: BackupEnvelopeHeader = {
    format: BACKUP_FORMAT_ID,
    version: BACKUP_FORMAT_VERSION,
    projectId: payload.projectId,
    databaseId: payload.databaseId,
    collections: Object.keys(payload.collections).sort(),
    createdAt: payload.createdAt,
    kdf: "scrypt",
    scrypt: {
      N: SCRYPT_PARAMS.N,
      r: SCRYPT_PARAMS.r,
      p: SCRYPT_PARAMS.p,
      keyLen: SCRYPT_PARAMS.keyLen,
    },
    cipher: "aes-256-gcm",
    saltHex: salt.toString("hex"),
    ivHex: iv.toString("hex"),
  };

  try {
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(buildAad(header));
    const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const ciphertextBase64 = encrypted.toString("base64");
    const envelope: EncryptedBackupEnvelope = {
      header,
      authTagHex: authTag.toString("hex"),
      ciphertextBase64,
    };
    const ciphertextSha256 = sha256Hex(encrypted);
    return { envelope, ciphertextSha256 };
  } finally {
    key.fill(0);
  }
}

export function decryptBackupEnvelope(
  envelope: EncryptedBackupEnvelope,
  passphrase: string,
): BackupPlaintextPayload {
  if (!passphrase || passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Backup passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  }
  if (
    !envelope ||
    !envelope.header ||
    envelope.header.format !== BACKUP_FORMAT_ID ||
    envelope.header.version !== BACKUP_FORMAT_VERSION ||
    envelope.header.cipher !== "aes-256-gcm" ||
    envelope.header.kdf !== "scrypt"
  ) {
    throw new Error("Invalid encrypted backup envelope header.");
  }

  const { header } = envelope;
  const salt = Buffer.from(header.saltHex, "hex");
  const iv = Buffer.from(header.ivHex, "hex");
  const authTag = Buffer.from(envelope.authTagHex, "hex");
  const ciphertext = Buffer.from(envelope.ciphertextBase64, "base64");

  if (salt.length !== 32 || iv.length !== 12 || authTag.length !== 16) {
    throw new Error("Malformed encryption parameters in backup envelope.");
  }
  if (
    !header.scrypt ||
    header.scrypt.N !== SCRYPT_PARAMS.N ||
    header.scrypt.r !== SCRYPT_PARAMS.r ||
    header.scrypt.p !== SCRYPT_PARAMS.p ||
    header.scrypt.keyLen !== SCRYPT_PARAMS.keyLen
  ) {
    throw new Error("Unsupported or tampered scrypt KDF parameters in backup envelope.");
  }

  const key = crypto.scryptSync(passphrase, salt, header.scrypt.keyLen, {
    N: header.scrypt.N,
    r: header.scrypt.r,
    p: header.scrypt.p,
    maxmem: SCRYPT_PARAMS.maxmem,
  });

  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(buildAad(header));
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const parsed = JSON.parse(decrypted.toString("utf8")) as BackupPlaintextPayload;
    if (
      parsed.projectId !== header.projectId ||
      parsed.databaseId !== header.databaseId ||
      parsed.createdAt !== header.createdAt
    ) {
      throw new Error("Backup header metadata does not match decrypted payload.");
    }
    return parsed;
  } catch {
    throw new Error("Decryption failed: wrong passphrase or tampered backup file/header.");
  } finally {
    key.fill(0);
  }
}

export function buildSidecarMeta(
  payload: BackupPlaintextPayload,
  encryptedFileName: string,
  ciphertextSha256: string,
  encryptedFileBytes: number,
): BackupSidecarMeta {
  const collectionCounts: Record<string, number> = {};
  for (const colName of Object.keys(payload.collections).sort()) {
    collectionCounts[colName] = payload.collections[colName].docCount;
  }
  return {
    format: payload.format,
    version: payload.version,
    projectId: payload.projectId,
    databaseId: payload.databaseId,
    collections: Object.keys(payload.collections).sort(),
    createdAt: payload.createdAt,
    collectionCounts,
    totalDocCount: payload.totalDocCount,
    encryptedFileName,
    ciphertextSha256,
    encryptedFileBytes,
  };
}

function promptHiddenLine(promptText: string): Promise<string> {
  return new Promise<string>((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
    const mutableRl = rl as unknown as {
      _writeToOutput: (s: string) => void;
      stdoutMuted?: boolean;
    };
    process.stdout.write(promptText);
    mutableRl.stdoutMuted = true;
    const origWrite = mutableRl._writeToOutput.bind(rl);
    mutableRl._writeToOutput = (s: string) => {
      if (!mutableRl.stdoutMuted) origWrite(s);
    };
    rl.question("", (answer) => {
      mutableRl.stdoutMuted = false;
      process.stdout.write("\n");
      rl.close();
      resolve(answer);
    });
  });
}

function warnIfBelowRecommendedLength(passphrase: string): void {
  if (passphrase.length >= MIN_PASSPHRASE_LENGTH && passphrase.length < RECOMMENDED_PASSPHRASE_LENGTH) {
    console.error(
      `[security-notice] Passphrase meets minimum (${MIN_PASSPHRASE_LENGTH}+ chars), but ${RECOMMENDED_PASSPHRASE_LENGTH}+ characters are strongly recommended.`,
    );
  }
}

export async function resolvePassphraseInteractive(
  envVarName = "OGS_BACKUP_PASSPHRASE",
  options: { confirm?: boolean } = {},
): Promise<string> {
  const fromEnv = process.env[envVarName];
  if (typeof fromEnv === "string" && fromEnv.length > 0) {
    if (fromEnv.length < MIN_PASSPHRASE_LENGTH) {
      throw new Error(`${envVarName} must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
    }
    warnIfBelowRecommendedLength(fromEnv);
    return fromEnv;
  }

  if (!process.stdin.isTTY) {
    throw new Error(
      `Passphrase required: set ${envVarName} (min ${MIN_PASSPHRASE_LENGTH} chars, ${RECOMMENDED_PASSPHRASE_LENGTH}+ recommended) in your session or run interactively in a TTY.`,
    );
  }

  const first = await promptHiddenLine(
    `Enter backup passphrase (min ${MIN_PASSPHRASE_LENGTH}, recommended ${RECOMMENDED_PASSPHRASE_LENGTH}+ chars, hidden): `,
  );
  if (!first || first.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  }
  if (options.confirm) {
    const second = await promptHiddenLine("Re-enter backup passphrase to confirm (hidden): ");
    if (first !== second) {
      throw new Error("Passphrase confirmation did not match. Backup aborted.");
    }
  }
  warnIfBelowRecommendedLength(first);
  return first;
}

export async function promptExplicitBackupConfirmation(
  projectId: string,
  collections: readonly string[],
): Promise<boolean> {
  if (!process.stdin.isTTY) {
    return false;
  }
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  });
  return new Promise<boolean>((resolve) => {
    rl.question(
      `About to run a READ-ONLY encrypted backup of [${collections.join(", ")}] from "${projectId}". Type CREATE BACKUP to proceed: `,
      (answer) => {
        rl.close();
        resolve(answer.trim() === "CREATE BACKUP");
      },
    );
  });
}

export function isLocalEmulatorHost(host: string | undefined): boolean {
  const trimmed = String(host || "").trim();
  return /^(127\.0\.0\.1|localhost):\d+$/.test(trimmed);
}
