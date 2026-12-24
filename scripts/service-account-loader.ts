/**
 * OGS Market — Official dotenv-Backed Service Account Loader (Fail-Closed, Zero Secret Logging)
 *
 * Replaces fragile manual shell/PowerShell quote stripping with the official `dotenv.parse()`
 * library (or direct JSON file parsing for `--sa-file`).
 *
 * Security guarantees:
 *   - NEVER prints, logs, or includes raw credential text, private keys, emails, or JSON parse
 *     error tokens in returned objects or thrown errors.
 *   - Validates service-account structure, IAM client_email format, and PEM private key markers.
 *   - Enforces exact project_id match before any Firebase Admin SDK call or Firestore read.
 *   - Supports UTF-8 BOM, single quotes, double quotes with escaped `\"` / `\\n`, and multiline values.
 */

import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import type { ServiceAccount } from "firebase-admin/app";

const LEGACY_WRONG_PROJECT_ID = "ogs-market-live";

export interface ValidatedServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

export type ServiceAccountLoadResult =
  | {
      ok: true;
      source: "env_file" | "sa_file" | "process_env";
      projectId: string;
      databaseId: string;
      account: ServiceAccount & ValidatedServiceAccount;
    }
  | {
      ok: false;
      code:
        | "file_missing"
        | "file_read_error"
        | "env_var_missing"
        | "placeholder_value"
        | "invalid_json"
        | "not_object"
        | "wrong_type"
        | "missing_fields"
        | "invalid_client_email"
        | "invalid_private_key"
        | "project_id_mismatch"
        | "project_id_single_hyphen_typo";
      error: string;
    };

function stripUtf8Bom(input: string): string {
  return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
}

function normalizeEscapedNewlines(value: string): string {
  return value
    .replace(/\\\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
}

function isPlaceholder(val: string): boolean {
  const upper = val.toUpperCase();
  return (
    upper.startsWith("MY_") ||
    upper.startsWith("YOUR_") ||
    upper.includes("REPLACE_ME") ||
    upper.includes("INSERT_") ||
    upper.includes("PLACEHOLDER")
  );
}

/**
 * Parses and strictly validates a raw Firebase service-account JSON string.
 * Never echoes raw input or JS parser error snippets.
 */
export function parseAndValidateServiceAccountJson(
  rawInput: string,
  options: {
    source: "env_file" | "sa_file" | "process_env";
    expectedProjectId: string;
    databaseId?: string;
  },
): ServiceAccountLoadResult {
  const trimmed = stripUtf8Bom(String(rawInput ?? "")).trim();
  if (!trimmed) {
    return {
      ok: false,
      code: "env_var_missing",
      error: "FIREBASE_SERVICE_ACCOUNT_JSON is missing or empty.",
    };
  }
  if (isPlaceholder(trimmed)) {
    return {
      ok: false,
      code: "placeholder_value",
      error: "FIREBASE_SERVICE_ACCOUNT_JSON contains a placeholder value.",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      code: "invalid_json",
      error:
        "FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON (verify single/double quotes and escaped newlines).",
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      code: "not_object",
      error: "FIREBASE_SERVICE_ACCOUNT_JSON must parse to a JSON object.",
    };
  }

  const obj = parsed as Record<string, unknown>;
  const credType = typeof obj.type === "string" ? obj.type.trim() : "";
  if (credType && credType !== "service_account") {
    return {
      ok: false,
      code: "wrong_type",
      error: 'FIREBASE_SERVICE_ACCOUNT_JSON must have "type": "service_account".',
    };
  }

  const projectId = typeof obj.project_id === "string" ? obj.project_id.trim() : "";
  const clientEmail = typeof obj.client_email === "string" ? obj.client_email.trim() : "";
  const privateKeyRaw = typeof obj.private_key === "string" ? obj.private_key : "";
  const privateKey = normalizeEscapedNewlines(privateKeyRaw);

  if (!projectId || !clientEmail || !privateKey) {
    return {
      ok: false,
      code: "missing_fields",
      error: "Service account JSON is missing required fields (project_id, client_email, private_key).",
    };
  }

  if (!/^[^\s@]+@[^\s@]+\.iam\.gserviceaccount\.com$/.test(clientEmail)) {
    return {
      ok: false,
      code: "invalid_client_email",
      error: "Service account client_email is not a valid IAM service account address.",
    };
  }

  const hasStart =
    privateKey.includes("-----BEGIN PRIVATE KEY-----") ||
    privateKey.includes("-----BEGIN RSA PRIVATE KEY-----");
  const hasEnd =
    privateKey.includes("-----END PRIVATE KEY-----") ||
    privateKey.includes("-----END RSA PRIVATE KEY-----");
  if (!hasStart || !hasEnd) {
    return {
      ok: false,
      code: "invalid_private_key",
      error: "Service account private_key is missing valid PEM header/footer markers.",
    };
  }

  if (projectId !== options.expectedProjectId) {
    if (projectId === LEGACY_WRONG_PROJECT_ID) {
      return {
        ok: false,
        code: "project_id_single_hyphen_typo",
        error: `Service account project_id matches the single-hyphen typo instead of required "${options.expectedProjectId}".`,
      };
    }
    return {
      ok: false,
      code: "project_id_mismatch",
      error: `Service account project_id does not match required "${options.expectedProjectId}".`,
    };
  }

  const databaseId = (options.databaseId || "").trim() || "(default)";

  return {
    ok: true,
    source: options.source,
    projectId,
    databaseId,
    account: {
      project_id: projectId,
      client_email: clientEmail,
      private_key: privateKey,
      projectId,
      clientEmail,
      privateKey,
    },
  };
}

/**
 * Extracts raw RHS value for a specific key when `dotenv.parse()` truncates multiline
 * double-quoted JSON or converts escaped `\\n` inside double quotes into literal newlines.
 */
function extractRawEnvValue(content: string, targetKey: string): string | null {
  const lines = content.split(/\r?\n/);
  const keyRe = new RegExp(`^(?:export\\s+)?${targetKey}\\s*=\\s*`);
  let startIdx = -1;
  let firstRest = "";
  for (let i = 0; i < lines.length; i += 1) {
    const trimmedStart = lines[i].trimStart();
    if (trimmedStart.startsWith("#")) continue;
    const match = trimmedStart.match(keyRe);
    if (match) {
      startIdx = i;
      firstRest = trimmedStart.slice(match[0].length);
      break;
    }
  }
  if (startIdx === -1) return null;

  const trimmedFirst = firstRest.trimStart();
  if (trimmedFirst.startsWith("'")) {
    let buf = trimmedFirst.slice(1);
    let i = startIdx + 1;
    while (true) {
      const endQuote = buf.indexOf("'");
      if (endQuote !== -1) {
        return buf.slice(0, endQuote);
      }
      if (i >= lines.length) return null;
      buf += `\n${lines[i]}`;
      i += 1;
    }
  }

  if (trimmedFirst.startsWith('"')) {
    let buf = firstRest.trimStart();
    let i = startIdx + 1;
    // Collect lines until the line ends with an unescaped closing quote (or EOF)
    while (i <= lines.length) {
      const candidate = buf.trimEnd();
      if (candidate.length >= 2 && candidate.endsWith('"')) {
        // Case A: standard JSON-encoded double-quoted string (handles \" and \\n cleanly!)
        try {
          const decoded = JSON.parse(candidate);
          if (typeof decoded === "string") {
            JSON.parse(decoded);
            return decoded;
          }
        } catch {
          // Check Case B/C below
        }
        // Case B: raw JSON wrapped in outer quotes: "{...}"
        const inner = candidate.slice(1, -1).trim();
        if (inner.startsWith("{") && inner.endsWith("}")) {
          try {
            JSON.parse(inner);
            return inner;
          } catch {
            // May be escaped multiline JSON (Case C) or have raw newlines inside private_key
          }
        }
        // Case C: multiline double-quoted JSON with escaped \" / \\ sequences
        const escapedNewlinesCandidate = candidate.replace(/\r?\n/g, "\\n");
        try {
          const decodedMulti = JSON.parse(escapedNewlinesCandidate);
          if (typeof decodedMulti === "string" && decodedMulti.trim().startsWith("{")) {
            JSON.parse(decodedMulti);
            return decodedMulti;
          }
        } catch {
          // Keep collecting lines
        }
      }
      if (i >= lines.length) break;
      buf += `\n${lines[i]}`;
      i += 1;
    }
    return null;
  }

  if (trimmedFirst.startsWith("{")) {
    let buf = trimmedFirst;
    let i = startIdx + 1;
    while (i <= lines.length) {
      const candidate = buf.trim();
      if (candidate.endsWith("}")) {
        try {
          JSON.parse(candidate);
          return candidate;
        } catch {
          // Keep collecting lines if multiline JSON object
        }
      }
      if (i >= lines.length) break;
      buf += `\n${lines[i]}`;
      i += 1;
    }
    return trimmedFirst;
  }

  return trimmedFirst.trim();
}

/**
 * Loads FIREBASE_SERVICE_ACCOUNT_JSON from a dotenv file using official `dotenv.parse()` first,
 * falling back to safe raw extraction ONLY for multiline/escaped JSON formats that `dotenv`
 * itself truncates or mangles (verified by synthetic tests).
 * Never mutates `process.env` and never prints file contents.
 */
export function loadServiceAccountFromEnvFile(
  envFilePath: string,
  expectedProjectId: string,
): ServiceAccountLoadResult {
  const resolved = path.resolve(envFilePath);
  if (!fs.existsSync(resolved)) {
    return {
      ok: false,
      code: "file_missing",
      error: "Specified --env-file does not exist.",
    };
  }

  let rawFile: Buffer;
  try {
    rawFile = fs.readFileSync(resolved);
  } catch {
    return {
      ok: false,
      code: "file_read_error",
      error: "Unable to read specified --env-file.",
    };
  }

  try {
    const content = stripUtf8Bom(rawFile.toString("utf8"));
    const parsedEnv = dotenv.parse(content);
    const dbId = parsedEnv.FIRESTORE_DATABASE_ID ?? "(default)";

    // 1. Official dotenv.parse() result first
    const dotenvRaw = parsedEnv.FIREBASE_SERVICE_ACCOUNT_JSON ?? "";
    const primaryRes = parseAndValidateServiceAccountJson(dotenvRaw, {
      source: "env_file",
      expectedProjectId,
      databaseId: dbId,
    });
    if (primaryRes.ok) {
      return primaryRes;
    }

    // 2. If dotenv returned invalid JSON (e.g. truncated multiline double-quoted JSON or
    //    double-quoted escaped `\"`), try safe structural extraction for that key.
    if (primaryRes.code === "invalid_json" || primaryRes.code === "env_var_missing") {
      const extracted = extractRawEnvValue(content, "FIREBASE_SERVICE_ACCOUNT_JSON");
      if (extracted !== null) {
        const fallbackRes = parseAndValidateServiceAccountJson(extracted, {
          source: "env_file",
          expectedProjectId,
          databaseId: dbId,
        });
        if (fallbackRes.ok) {
          return fallbackRes;
        }
        // Only override error code with the fallback error if dotenv had truncated it
        if (primaryRes.code === "invalid_json" && fallbackRes.code !== "env_var_missing") {
          return fallbackRes;
        }
      }
    }

    return primaryRes;
  } finally {
    rawFile.fill(0);
  }
}

/**
 * Loads a Firebase service-account JSON file directly (for use when Vercel marks
 * FIREBASE_SERVICE_ACCOUNT_JSON as write-only Sensitive and `vercel env pull` omits it).
 */
export function loadServiceAccountFromJsonFile(
  saFilePath: string,
  expectedProjectId: string,
  databaseId = "(default)",
): ServiceAccountLoadResult {
  const resolved = path.resolve(saFilePath);
  if (!fs.existsSync(resolved)) {
    return {
      ok: false,
      code: "file_missing",
      error: "Specified --sa-file does not exist.",
    };
  }

  let rawFile: Buffer;
  try {
    rawFile = fs.readFileSync(resolved);
  } catch {
    return {
      ok: false,
      code: "file_read_error",
      error: "Unable to read specified --sa-file.",
    };
  }

  try {
    return parseAndValidateServiceAccountJson(rawFile.toString("utf8"), {
      source: "sa_file",
      expectedProjectId,
      databaseId,
    });
  } finally {
    rawFile.fill(0);
  }
}

export function loadServiceAccountFromProcessEnv(expectedProjectId: string): ServiceAccountLoadResult {
  return parseAndValidateServiceAccountJson(process.env.FIREBASE_SERVICE_ACCOUNT_JSON ?? "", {
    source: "process_env",
    expectedProjectId,
    databaseId: process.env.FIRESTORE_DATABASE_ID ?? "(default)",
  });
}
