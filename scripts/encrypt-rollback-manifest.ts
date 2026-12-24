/**
 * OGS Market — Rollback Manifest Encryption & Verification Utility
 *
 * Plaintext migration rollback manifests (`cost-rollback-manifest-*.json`) produced by
 * `scripts/migrate-private-costs.ts` contain confidential removed supplier cost/profit values.
 *
 * This script encrypts a plaintext manifest at rest using AES-256-GCM + scrypt
 * (random 32-byte salt, random 12-byte IV, header bound as AAD), writes the encrypted file
 * exclusively (`flag: "wx"`, mode `0o600`), verifies read-back decryption + SHA-256 hash,
 * and optionally overwrites & deletes the plaintext source ONLY after verification succeeds.
 *
 * Honest SSD note: Overwriting a file on SSD/NTFS does not guarantee physical flash erasure
 * due to wear-leveling. Store sensitive work directories on a BitLocker/FileVault-encrypted drive.
 *
 * Usage:
 *   Encrypt:
 *     npx tsx scripts/encrypt-rollback-manifest.ts --in=.tmp/cost-rollback-manifest.json
 *   Encrypt & remove plaintext after verified read-back:
 *     npx tsx scripts/encrypt-rollback-manifest.ts --in=.tmp/cost-rollback-manifest.json --remove-plaintext-after-verify
 *   Verify offline (zero writes):
 *     npx tsx scripts/encrypt-rollback-manifest.ts --verify-only --in=.tmp/cost-rollback-manifest.json.manifest.enc
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MIN_PASSPHRASE_LENGTH,
  SCRYPT_PARAMS,
  canonicalJson,
  resolvePassphraseInteractive,
  sha256Hex,
  timingSafeHexEqual,
} from "./backup-crypto.ts";

const MANIFEST_ENC_FORMAT = "ogs-market-rollback-manifest-enc";
const MANIFEST_ENC_VERSION = 1;

export interface EncryptedManifestEnvelope {
  header: {
    format: typeof MANIFEST_ENC_FORMAT;
    version: typeof MANIFEST_ENC_VERSION;
    projectId: string;
    runId: string;
    entryCount: number;
    createdAt: string;
    kdf: "scrypt";
    scrypt: { N: number; r: number; p: number; keyLen: number };
    cipher: "aes-256-gcm";
    saltHex: string;
    ivHex: string;
  };
  authTagHex: string;
  ciphertextBase64: string;
  plaintextSha256: string;
}

export interface EncryptManifestResult {
  ok: true;
  mode: "encrypt" | "verify";
  projectId: string;
  runId: string;
  entryCount: number;
  encryptedFilePath: string;
  plaintextSha256: string;
  readBackVerified: boolean;
  plaintextRemoved: boolean;
}

function buildManifestAad(header: EncryptedManifestEnvelope["header"]): Buffer {
  return Buffer.from(canonicalJson(header), "utf8");
}

function overwriteAndUnlinkBestEffort(filePath: string): void {
  const stat = fs.statSync(filePath);
  const size = Math.max(0, stat.size);
  if (size > 0) {
    const fd = fs.openSync(filePath, "r+");
    try {
      const randomBuf = crypto.randomBytes(Math.min(size, 65536));
      let written = 0;
      while (written < size) {
        const chunkLen = Math.min(randomBuf.length, size - written);
        fs.writeSync(fd, randomBuf, 0, chunkLen, written);
        written += chunkLen;
      }
      fs.fsyncSync(fd);
      const zeroBuf = Buffer.alloc(Math.min(size, 65536), 0);
      written = 0;
      while (written < size) {
        const chunkLen = Math.min(zeroBuf.length, size - written);
        fs.writeSync(fd, zeroBuf, 0, chunkLen, written);
        written += chunkLen;
      }
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }
  fs.unlinkSync(filePath);
}

export function encryptRollbackManifestFile(
  inPath: string,
  passphrase: string,
  options: { outPath?: string; removePlaintextAfterVerify?: boolean } = {},
): EncryptManifestResult {
  if (!passphrase || passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  }

  const resolvedIn = path.resolve(inPath);
  if (!fs.existsSync(resolvedIn)) {
    throw new Error("Plaintext manifest file does not exist.");
  }

  const rawBuf = fs.readFileSync(resolvedIn);
  const plaintextSha256 = sha256Hex(rawBuf);

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawBuf.toString("utf8")) as Record<string, unknown>;
  } catch {
    rawBuf.fill(0);
    throw new Error("Input manifest is not valid JSON.");
  }

  if (parsed.version !== 1 || !Array.isArray(parsed.entries) || typeof parsed.projectId !== "string") {
    rawBuf.fill(0);
    throw new Error("Input file does not match OGS Market RollbackManifest v1 structure.");
  }

  const outPath = path.resolve(options.outPath ?? `${resolvedIn}.manifest.enc`);
  if (fs.existsSync(outPath)) {
    rawBuf.fill(0);
    throw new Error("Refusing to overwrite an existing encrypted manifest file.");
  }

  const salt = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(passphrase, salt, SCRYPT_PARAMS.keyLen, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
    maxmem: SCRYPT_PARAMS.maxmem,
  });

  const header: EncryptedManifestEnvelope["header"] = {
    format: MANIFEST_ENC_FORMAT,
    version: MANIFEST_ENC_VERSION,
    projectId: parsed.projectId,
    runId: String(parsed.runId || "unknown"),
    entryCount: parsed.entries.length,
    createdAt: new Date().toISOString(),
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
    cipher.setAAD(buildManifestAad(header));
    const encrypted = Buffer.concat([cipher.update(rawBuf), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const envelope: EncryptedManifestEnvelope = {
      header,
      authTagHex: authTag.toString("hex"),
      ciphertextBase64: encrypted.toString("base64"),
      plaintextSha256,
    };

    fs.mkdirSync(path.dirname(outPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(outPath, JSON.stringify(envelope, null, 2), {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });

    // Mandatory read-back verification before optionally deleting plaintext
    const verifyRes = verifyEncryptedManifestFile(outPath, passphrase);
    if (!timingSafeHexEqual(verifyRes.plaintextSha256, plaintextSha256)) {
      throw new Error("Encrypted manifest read-back SHA-256 verification failed.");
    }

    let plaintextRemoved = false;
    if (options.removePlaintextAfterVerify) {
      overwriteAndUnlinkBestEffort(resolvedIn);
      plaintextRemoved = true;
    }

    return {
      ok: true,
      mode: "encrypt",
      projectId: header.projectId,
      runId: header.runId,
      entryCount: header.entryCount,
      encryptedFilePath: outPath,
      plaintextSha256,
      readBackVerified: true,
      plaintextRemoved,
    };
  } finally {
    key.fill(0);
    rawBuf.fill(0);
  }
}

export function verifyEncryptedManifestFile(
  encPath: string,
  passphrase: string,
): EncryptManifestResult {
  if (!passphrase || passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  }
  const resolved = path.resolve(encPath);
  if (!fs.existsSync(resolved)) {
    throw new Error("Encrypted manifest file does not exist.");
  }

  const envelope = JSON.parse(fs.readFileSync(resolved, "utf8")) as EncryptedManifestEnvelope;
  if (
    !envelope ||
    !envelope.header ||
    envelope.header.format !== MANIFEST_ENC_FORMAT ||
    envelope.header.version !== MANIFEST_ENC_VERSION ||
    envelope.header.cipher !== "aes-256-gcm"
  ) {
    throw new Error("Invalid encrypted manifest envelope header.");
  }

  const { header } = envelope;
  const salt = Buffer.from(header.saltHex, "hex");
  const iv = Buffer.from(header.ivHex, "hex");
  const authTag = Buffer.from(envelope.authTagHex, "hex");
  const ciphertext = Buffer.from(envelope.ciphertextBase64, "base64");

  if (salt.length !== 32 || iv.length !== 12 || authTag.length !== 16) {
    throw new Error("Malformed encryption parameters in encrypted manifest envelope.");
  }
  if (
    !header.scrypt ||
    header.scrypt.N !== SCRYPT_PARAMS.N ||
    header.scrypt.r !== SCRYPT_PARAMS.r ||
    header.scrypt.p !== SCRYPT_PARAMS.p ||
    header.scrypt.keyLen !== SCRYPT_PARAMS.keyLen
  ) {
    throw new Error("Unsupported or tampered scrypt KDF parameters in encrypted manifest envelope.");
  }

  const key = crypto.scryptSync(passphrase, salt, header.scrypt.keyLen, {
    N: header.scrypt.N,
    r: header.scrypt.r,
    p: header.scrypt.p,
    maxmem: SCRYPT_PARAMS.maxmem,
  });

  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(buildManifestAad(header));
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const actualSha = sha256Hex(decrypted);
    if (!timingSafeHexEqual(actualSha, envelope.plaintextSha256)) {
      throw new Error("Decrypted manifest SHA-256 mismatch.");
    }
    const parsed = JSON.parse(decrypted.toString("utf8")) as Record<string, unknown>;
    decrypted.fill(0);
    if (parsed.projectId !== header.projectId || !Array.isArray(parsed.entries) || parsed.entries.length !== header.entryCount) {
      throw new Error("Decrypted manifest metadata mismatch.");
    }
    return {
      ok: true,
      mode: "verify",
      projectId: header.projectId,
      runId: header.runId,
      entryCount: header.entryCount,
      encryptedFilePath: resolved,
      plaintextSha256: actualSha,
      readBackVerified: true,
      plaintextRemoved: false,
    };
  } catch {
    throw new Error("Encrypted manifest decryption failed: wrong passphrase or tampered file.");
  } finally {
    key.fill(0);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const inArg = argv.find((a) => a.startsWith("--in="));
  const outArg = argv.find((a) => a.startsWith("--out="));
  const verifyOnly = argv.includes("--verify-only");
  const removePlaintextAfterVerify = argv.includes("--remove-plaintext-after-verify");
  const inPath = inArg ? inArg.slice("--in=".length).trim() : "";
  const outPath = outArg ? outArg.slice("--out=".length).trim() : undefined;

  if (!inPath) {
    console.error("[encrypt-manifest] Missing required --in=<path>");
    process.exitCode = 1;
    return;
  }

  const passphrase = await resolvePassphraseInteractive("OGS_BACKUP_PASSPHRASE", {
    confirm: !verifyOnly,
  });
  const result = verifyOnly
    ? verifyEncryptedManifestFile(inPath, passphrase)
    : encryptRollbackManifestFile(inPath, passphrase, { outPath, removePlaintextAfterVerify });
  console.log(JSON.stringify(result, null, 2));
}

const normalizeEntryPath = (p: string) =>
  process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p);

const isDirectEntry =
  typeof process.argv[1] === "string" &&
  normalizeEntryPath(process.argv[1]) === normalizeEntryPath(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  main().catch((err) => {
    console.error("[encrypt-manifest] FAILED:", err instanceof Error ? err.message : "manifest_crypto_error");
    process.exitCode = 1;
  });
}
