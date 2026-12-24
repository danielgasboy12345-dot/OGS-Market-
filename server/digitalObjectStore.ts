import crypto from "node:crypto";
import { getActiveCoordinatorDb, type DurableDbClient } from "./durableCoordinator.ts";
import { SERVER_COLLECTIONS, toSafeFirestoreDocId } from "./firebaseDurable.ts";

/**
 * Private Chunked Firestore Digital Object Store (Spark-compatible best-effort)
 *
 * Strategy & Limits:
 * - Stores encrypted 450 KiB raw chunks (~600 KiB base64 JSON), well below Firestore's
 *   1 MiB per-document limit. Chunks are written sequentially outside a single transaction
 *   so requests stay well below Firestore's 10 MiB write-request limit.
 * - `MAX_SPARK_FIRESTORE_BLOB_BYTES` (5 MiB) is a conservative APPLICATION safety cap —
 *   NOT a Firebase Spark plan guarantee. Total storage (1 GiB free tier) and daily read/write
 *   units are shared across all collections and users in the project.
 * - Uses a dedicated `DIGITAL_FILE_ENCRYPTION_KEY` (separate from download signing tokens,
 *   admin secrets, and Firebase service account JSON).
 * - Files larger than 5 MiB remain disabled until an approved external object store is configured.
 */

export const MAX_SPARK_FIRESTORE_BLOB_BYTES = 5 * 1024 * 1024; // 5 MiB application safety cap
export const DIGITAL_BLOB_CHUNK_RAW_BYTES = 450 * 1024; // 450 KiB raw -> ~600 KiB base64

const EPHEMERAL_DEV_BLOB_KEY = crypto.randomBytes(32);

function resolveBlobEncryptionKey(): Buffer {
  const dedicated = (process.env.DIGITAL_FILE_ENCRYPTION_KEY || "").trim();
  if (dedicated && dedicated.length >= 32 && !dedicated.startsWith("MY_")) {
    return crypto.createHash("sha256").update(`ogs-digital-file-enc-v2:${dedicated}`).digest();
  }
  if (dedicated && dedicated.length > 0 && !dedicated.startsWith("MY_")) {
    throw new Error("DIGITAL_FILE_ENCRYPTION_KEY must be at least 32 characters long.");
  }
  if (process.env.NODE_ENV === "production" || process.env.VERCEL) {
    throw new Error(
      "DIGITAL_FILE_ENCRYPTION_KEY is required in production (must be separate from signing, admin, and service-account secrets).",
    );
  }
  return EPHEMERAL_DEV_BLOB_KEY;
}

export function isDigitalBlobEncryptionKeyConfigured(): boolean {
  const dedicated = (process.env.DIGITAL_FILE_ENCRYPTION_KEY || "").trim();
  return dedicated.length >= 32 && !dedicated.startsWith("MY_");
}

export function makeDigitalBlobId(productId: string, version: string, checksumSha256: string): string {
  const raw = `${productId}::${version}::${checksumSha256.slice(0, 16)}`;
  return toSafeFirestoreDocId(`blob_${crypto.createHash("sha256").update(raw).digest("hex").slice(0, 40)}`);
}

export async function savePrivateDigitalBlob(params: {
  productId: string;
  version: string;
  fileName: string;
  mimeType: string;
  buffer: Buffer;
  dbOverride?: DurableDbClient | null;
}): Promise<
  | {
      ok: true;
      backend: "firestore_chunked_encrypted";
      blobId: string;
      checksumSha256: string;
      chunkCount: number;
      sizeBytes: number;
    }
  | {
      ok: false;
      code: "STORAGE_NOT_CONFIGURED" | "FILE_TOO_LARGE_FOR_SPARK" | "STORAGE_WRITE_FAILED";
      error: string;
    }
> {
  const db = params.dbOverride !== undefined ? params.dbOverride : getActiveCoordinatorDb();
  if (!db) {
    return {
      ok: false,
      code: "STORAGE_NOT_CONFIGURED",
      error: "Durable Firestore database is not configured; cannot persist encrypted digital asset.",
    };
  }
  if (params.buffer.length > MAX_SPARK_FIRESTORE_BLOB_BYTES) {
    return {
      ok: false,
      code: "FILE_TOO_LARGE_FOR_SPARK",
      error: `File (${params.buffer.length} bytes) exceeds the 5 MiB application safety cap for chunked Firestore storage (not a Firebase Spark plan guarantee). Larger digital files are disabled until an approved object storage backend is configured.`,
    };
  }

  try {
    const key = resolveBlobEncryptionKey();
    const checksumSha256 = crypto.createHash("sha256").update(params.buffer).digest("hex");
    const blobId = makeDigitalBlobId(params.productId, params.version, checksumSha256);

    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([cipher.update(params.buffer), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const chunkCount = Math.max(1, Math.ceil(encrypted.length / DIGITAL_BLOB_CHUNK_RAW_BYTES));
    const nowIso = new Date().toISOString();

    for (let i = 0; i < chunkCount; i++) {
      const start = i * DIGITAL_BLOB_CHUNK_RAW_BYTES;
      const slice = encrypted.subarray(start, Math.min(encrypted.length, start + DIGITAL_BLOB_CHUNK_RAW_BYTES));
      const chunkDocId = `${blobId}_c${String(i).padStart(4, "0")}`;
      await db.collection(SERVER_COLLECTIONS.digitalBlobChunks).doc(chunkDocId).set({
        blobId,
        index: i,
        dataBase64: slice.toString("base64"),
        byteLength: slice.length,
        updatedAt: nowIso,
      });
    }

    await db.collection(SERVER_COLLECTIONS.digitalBlobs).doc(blobId).set({
      blobId,
      productId: params.productId.slice(0, 120),
      version: params.version.slice(0, 40),
      fileName: params.fileName.slice(0, 160),
      mimeType: params.mimeType.slice(0, 120),
      sizeBytes: params.buffer.length,
      encryptedByteLength: encrypted.length,
      chunkCount,
      checksumSha256,
      alg: "aes-256-gcm",
      ivHex: iv.toString("hex"),
      tagHex: authTag.toString("hex"),
      backend: "firestore_chunked_encrypted",
      createdAt: nowIso,
    });

    return {
      ok: true,
      backend: "firestore_chunked_encrypted",
      blobId,
      checksumSha256,
      chunkCount,
      sizeBytes: params.buffer.length,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      code: "STORAGE_WRITE_FAILED",
      error: err instanceof Error ? err.message : "Failed persisting encrypted digital blob.",
    };
  }
}

export async function readPrivateDigitalBlob(params: {
  blobId: string;
  dbOverride?: DurableDbClient | null;
}): Promise<Buffer | null> {
  const cleanId = params.blobId.trim();
  if (!cleanId) return null;
  const db = params.dbOverride !== undefined ? params.dbOverride : getActiveCoordinatorDb();
  if (!db) return null;

  try {
    const metaSnap = await db.collection(SERVER_COLLECTIONS.digitalBlobs).doc(toSafeFirestoreDocId(cleanId)).get();
    if (!metaSnap.exists) return null;
    const meta = metaSnap.data() as {
      chunkCount?: number;
      checksumSha256?: string;
      alg?: string;
      ivHex?: string;
      tagHex?: string;
    };
    if (
      meta.alg !== "aes-256-gcm" ||
      !meta.ivHex ||
      !meta.tagHex ||
      !meta.checksumSha256 ||
      typeof meta.chunkCount !== "number" ||
      meta.chunkCount < 1
    ) {
      return null;
    }

    const encryptedParts: Buffer[] = [];
    for (let i = 0; i < meta.chunkCount; i++) {
      const chunkDocId = `${toSafeFirestoreDocId(cleanId)}_c${String(i).padStart(4, "0")}`;
      const chunkSnap = await db.collection(SERVER_COLLECTIONS.digitalBlobChunks).doc(chunkDocId).get();
      if (!chunkSnap.exists) return null;
      const chunkData = chunkSnap.data() as { dataBase64?: string };
      if (typeof chunkData.dataBase64 !== "string") return null;
      encryptedParts.push(Buffer.from(chunkData.dataBase64, "base64"));
    }

    const encrypted = Buffer.concat(encryptedParts);
    const key = resolveBlobEncryptionKey();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(meta.ivHex, "hex"));
    decipher.setAuthTag(Buffer.from(meta.tagHex, "hex"));
    const plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()]);

    const actualSha = crypto.createHash("sha256").update(plaintext).digest("hex");
    if (actualSha !== meta.checksumSha256) {
      console.error(`[digital-object-store] SHA-256 integrity mismatch for blob ${cleanId}`);
      return null;
    }
    return plaintext;
  } catch (err: unknown) {
    console.error(
      `[digital-object-store] Failed reading encrypted blob ${cleanId}: ${err instanceof Error ? err.message : "unknown"}`,
    );
    return null;
  }
}

export function describeDigitalStorageStatus() {
  const hasDurable = Boolean(getActiveCoordinatorDb());
  return {
    sparkCompatibleBlobStore: hasDurable ? "firestore_chunked_encrypted" : "unavailable",
    maxSparkFileBytes: MAX_SPARK_FIRESTORE_BLOB_BYTES,
    externalObjectBucketConfigured: false,
    externalObjectBucketNote:
      "Files larger than 5 MB require an external private object store (e.g., Cloudflare R2 or Firebase Storage on Blaze plan). No paid service has been enabled automatically.",
  };
}
