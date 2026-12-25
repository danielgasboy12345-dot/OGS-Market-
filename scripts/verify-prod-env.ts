/**
 * OGS Market — Read-Only Production Environment Verification Script
 *
 * Security guarantees:
 * - Read-only: performs NO network calls, NO Firestore reads/writes, NO file writes.
 * - Zero secret leakage: NEVER prints, returns, or embeds any env var value,
 *   private key, token, password, email, JSON snippet, or raw parser error message.
 * - Safe for local workspace, Vercel Preview (.env pull), and Vercel Production (.env pull).
 *
 * Usage:
 *   npx tsx scripts/verify-prod-env.ts --target=local
 *   npx tsx scripts/verify-prod-env.ts --target=preview --env-file=.tmp/.env.preview.check
 *   npx tsx scripts/verify-prod-env.ts --target=production --env-file=.tmp/.env.prod.check
 *   npx tsx scripts/verify-prod-env.ts --target=production --env-file=.tmp/.env.prod.check --json
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cert, deleteApp, initializeApp, type ServiceAccount } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

export const EXPECTED_FIREBASE_PROJECT_ID = "ogs-market---live";
export const EXPECTED_SUPER_ADMIN_EMAIL = "olamidegraphicstudio@gmail.com";
const LEGACY_WRONG_PROJECT_ID = "ogs-market-live";

export type VerifyTarget = "local" | "preview" | "production";
export type CheckStatus = "PASS" | "FAIL" | "WARN" | "NOT VERIFIED" | "OPTIONAL_UNSET";
export type CheckCategory =
  | "firebase"
  | "auth"
  | "payments"
  | "runtime"
  | "suppliers"
  | "shipping"
  | "email"
  | "ai"
  | "support"
  | "push"
  | "storage"
  | "scheduler";

export interface CheckResult {
  id: string;
  envVar: string;
  category: CheckCategory;
  requiredForProduction: boolean;
  status: CheckStatus;
  reason: string;
}

export interface VerificationReport {
  target: VerifyTarget;
  source: "process_env" | "env_file";
  expectedProjectId: string;
  summary: {
    pass: number;
    fail: number;
    warn: number;
    notVerified: number;
    optionalUnset: number;
  };
  overallStatus: "PASS" | "FAIL";
  firebaseAdminInitStatus: CheckStatus;
  storageNotice: string;
  schedulerNotice: string;
  checks: CheckResult[];
}

export interface VerifyOptions {
  target: VerifyTarget;
  source?: "process_env" | "env_file";
  skipAdminInitTest?: boolean;
}

const VALID_CURRENCIES = new Set(["NGN", "USD", "GBP", "CAD", "GHS"]);
const ACTIVE_CHECKOUT_CURRENCIES = new Set(["NGN", "USD", "GBP"]);

function isPlaceholder(val: string): boolean {
  const upper = val.toUpperCase();
  return (
    upper.startsWith("MY_") ||
    upper.startsWith("YOUR_") ||
    upper.includes("REPLACE_ME") ||
    upper.includes("INSERT_") ||
    upper.includes("PLACEHOLDER") ||
    val === "changeme"
  );
}

function getTrimmed(env: Record<string, string | undefined>, name: string): string {
  return String(env[name] ?? "").trim();
}

function isEmailFormat(val: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val);
}

function isHttpsUrl(val: string): boolean {
  try {
    const parsed = new URL(val);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function isHttpOrHttpsUrl(val: string): boolean {
  try {
    const parsed = new URL(val);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function isLocalhostHost(val: string): boolean {
  try {
    const host = new URL(val).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local");
  } catch {
    return false;
  }
}

function isOriginOnly(val: string): boolean {
  try {
    const parsed = new URL(val);
    return (parsed.pathname === "/" || parsed.pathname === "") && !parsed.search && !parsed.hash && !val.endsWith("/");
  } catch {
    return false;
  }
}

function sha256Hex(val: string): string {
  return crypto.createHash("sha256").update(val, "utf8").digest("hex");
}

function normalizeEscapedNewlines(value: string): string {
  return value
    .replace(/\\\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
}

interface ParsedSaCheck {
  ok: boolean;
  code:
    | "ok"
    | "missing"
    | "placeholder"
    | "invalid_json"
    | "not_object"
    | "wrong_type"
    | "missing_fields"
    | "invalid_client_email"
    | "invalid_private_key";
  projectId?: string;
  account?: ServiceAccount & { project_id: string; client_email: string; private_key: string };
}

function parseServiceAccountSafely(rawInput: string): ParsedSaCheck {
  let raw = rawInput.trim();
  if (!raw) return { ok: false, code: "missing" };
  if (isPlaceholder(raw)) return { ok: false, code: "placeholder" };

  if (
    (raw.startsWith("'") && raw.endsWith("'")) ||
    (raw.startsWith('"') && raw.endsWith('"'))
  ) {
    const unwrapped = raw.slice(1, -1).trim();
    if (unwrapped.startsWith("{") && unwrapped.endsWith("}")) {
      raw = unwrapped;
    } else if (raw.startsWith('"') && raw.endsWith('"')) {
      try {
        const once = JSON.parse(raw);
        if (typeof once === "string") raw = once.trim();
      } catch {
        // Fall through to standard JSON parse below
      }
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: "invalid_json" };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, code: "not_object" };
  }

  const obj = parsed as Record<string, unknown>;
  const credType = typeof obj.type === "string" ? obj.type.trim() : "";
  if (credType && credType !== "service_account") {
    return { ok: false, code: "wrong_type" };
  }

  const projectId = typeof obj.project_id === "string" ? obj.project_id.trim() : "";
  const clientEmail = typeof obj.client_email === "string" ? obj.client_email.trim() : "";
  const privateKeyRaw = typeof obj.private_key === "string" ? obj.private_key : "";
  const privateKey = normalizeEscapedNewlines(privateKeyRaw);

  if (!projectId || !clientEmail || !privateKey) {
    return { ok: false, code: "missing_fields" };
  }
  if (!isEmailFormat(clientEmail) || !clientEmail.includes(".iam.gserviceaccount.com")) {
    return { ok: false, code: "invalid_client_email" };
  }
  const hasPemStart =
    privateKey.includes("-----BEGIN PRIVATE KEY-----") ||
    privateKey.includes("-----BEGIN RSA PRIVATE KEY-----");
  const hasPemEnd =
    privateKey.includes("-----END PRIVATE KEY-----") ||
    privateKey.includes("-----END RSA PRIVATE KEY-----");
  if (!hasPemStart || !hasPemEnd) {
    return { ok: false, code: "invalid_private_key" };
  }

  return {
    ok: true,
    code: "ok",
    projectId,
    account: {
      projectId,
      clientEmail,
      privateKey,
      project_id: projectId,
      client_email: clientEmail,
      private_key: privateKey,
    },
  };
}

function parseCurrencyCsv(raw: string): { valid: boolean; codes: string[]; invalidCount: number; hasLegacyOnly: boolean } {
  const parts = raw
    .split(",")
    .map((p) => p.trim().toUpperCase())
    .filter(Boolean);
  if (parts.length === 0) return { valid: false, codes: [], invalidCount: 0, hasLegacyOnly: false };
  const validCodes: string[] = [];
  let invalidCount = 0;
  for (const part of parts) {
    if (VALID_CURRENCIES.has(part)) {
      validCodes.push(part);
    } else {
      invalidCount += 1;
    }
  }
  const uniqueCodes = Array.from(new Set(validCodes));
  const hasLegacyOnly = uniqueCodes.length > 0 && uniqueCodes.every((c) => !ACTIVE_CHECKOUT_CURRENCIES.has(c));
  return {
    valid: invalidCount === 0 && uniqueCodes.length > 0,
    codes: uniqueCodes,
    invalidCount,
    hasLegacyOnly,
  };
}

function classifyFirebaseInitError(err: unknown): string {
  const msg = err instanceof Error ? err.message.toLowerCase() : "";
  if (msg.includes("pem") || msg.includes("private key") || msg.includes("decoder") || msg.includes("asn1")) {
    return "invalid_private_key_encoding";
  }
  if (msg.includes("client_email") || msg.includes("email")) {
    return "invalid_client_email";
  }
  if (msg.includes("project")) {
    return "invalid_project_configuration";
  }
  if (msg.includes("credential") || msg.includes("certificate")) {
    return "invalid_service_account_certificate";
  }
  return "initialization_error";
}

async function testFirebaseAdminInitReadOnly(
  account: ServiceAccount & { project_id: string; client_email: string; private_key: string },
  databaseId: string,
): Promise<{ ok: boolean; errorClass?: string }> {
  const appName = `ogs-env-verify-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let app: ReturnType<typeof initializeApp> | null = null;
  try {
    app = initializeApp(
      {
        credential: cert(account),
        projectId: account.project_id,
      },
      appName,
    );
    const db =
      databaseId && databaseId !== "(default)"
        ? getFirestore(app, databaseId)
        : getFirestore(app);
    db.settings({ ignoreUndefinedProperties: true });
    return { ok: true };
  } catch (err: unknown) {
    return { ok: false, errorClass: classifyFirebaseInitError(err) };
  } finally {
    if (app) {
      try {
        await deleteApp(app);
      } catch {
        // Ignore cleanup failure for ephemeral verification app
      }
    }
  }
}

function checkOptionalSecret(
  checks: CheckResult[],
  env: Record<string, string | undefined>,
  name: string,
  category: CheckCategory,
  minLength = 12,
  label?: string,
) {
  const val = getTrimmed(env, name);
  if (!val) {
    checks.push({
      id: name,
      envVar: name,
      category,
      requiredForProduction: false,
      status: "OPTIONAL_UNSET",
      reason: `${label ?? name} is not set (optional / feature-gated).`,
    });
    return;
  }
  if (isPlaceholder(val)) {
    checks.push({
      id: name,
      envVar: name,
      category,
      requiredForProduction: false,
      status: "FAIL",
      reason: `${label ?? name} contains a placeholder value.`,
    });
    return;
  }
  if (val.length < minLength) {
    checks.push({
      id: name,
      envVar: name,
      category,
      requiredForProduction: false,
      status: "WARN",
      reason: `${label ?? name} is set but shorter than recommended minimum (${minLength} chars).`,
    });
    return;
  }
  checks.push({
    id: name,
    envVar: name,
    category,
    requiredForProduction: false,
    status: "PASS",
    reason: `${label ?? name} is set and passes basic format check.`,
  });
}

export async function verifyEnvironment(
  env: Record<string, string | undefined>,
  options: VerifyOptions,
): Promise<VerificationReport> {
  const { target, source = "process_env", skipAdminInitTest = false } = options;
  const isProdTarget = target === "production";
  const checks: CheckResult[] = [];

  // ---------------------------------------------------------------------------
  // 1. Firebase Admin & Firestore
  // ---------------------------------------------------------------------------
  const saRaw = getTrimmed(env, "FIREBASE_SERVICE_ACCOUNT_JSON");
  const saParsed = parseServiceAccountSafely(saRaw);

  if (!saParsed.ok) {
    const statusMap: Record<ParsedSaCheck["code"], { status: CheckStatus; reason: string }> = {
      ok: { status: "PASS", reason: "OK" },
      missing: {
        status: isProdTarget ? "FAIL" : "FAIL",
        reason: "FIREBASE_SERVICE_ACCOUNT_JSON is missing.",
      },
      placeholder: {
        status: "FAIL",
        reason: "FIREBASE_SERVICE_ACCOUNT_JSON contains a placeholder value.",
      },
      invalid_json: {
        status: "FAIL",
        reason: "FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON (check wrapping quotes or unescaped newlines).",
      },
      not_object: {
        status: "FAIL",
        reason: "FIREBASE_SERVICE_ACCOUNT_JSON must parse to a JSON object.",
      },
      wrong_type: {
        status: "FAIL",
        reason: 'FIREBASE_SERVICE_ACCOUNT_JSON must have "type": "service_account".',
      },
      missing_fields: {
        status: "FAIL",
        reason: "FIREBASE_SERVICE_ACCOUNT_JSON is missing one or more required fields (project_id, client_email, private_key).",
      },
      invalid_client_email: {
        status: "FAIL",
        reason: "FIREBASE_SERVICE_ACCOUNT_JSON client_email does not look like a valid IAM service account email.",
      },
      invalid_private_key: {
        status: "FAIL",
        reason: "FIREBASE_SERVICE_ACCOUNT_JSON private_key is missing valid PEM header/footer markers.",
      },
    };
    const meta = statusMap[saParsed.code];
    checks.push({
      id: "FIREBASE_SERVICE_ACCOUNT_JSON",
      envVar: "FIREBASE_SERVICE_ACCOUNT_JSON",
      category: "firebase",
      requiredForProduction: true,
      status: meta.status,
      reason: meta.reason,
    });
    checks.push({
      id: "FIREBASE_PROJECT_ID_MATCH",
      envVar: "FIREBASE_SERVICE_ACCOUNT_JSON.project_id",
      category: "firebase",
      requiredForProduction: true,
      status: "NOT VERIFIED",
      reason: "Cannot verify project_id match because FIREBASE_SERVICE_ACCOUNT_JSON is missing or invalid.",
    });
  } else {
    checks.push({
      id: "FIREBASE_SERVICE_ACCOUNT_JSON",
      envVar: "FIREBASE_SERVICE_ACCOUNT_JSON",
      category: "firebase",
      requiredForProduction: true,
      status: "PASS",
      reason: "Valid service-account JSON structure with required fields and PEM key markers.",
    });
    if (saParsed.projectId === EXPECTED_FIREBASE_PROJECT_ID) {
      checks.push({
        id: "FIREBASE_PROJECT_ID_MATCH",
        envVar: "FIREBASE_SERVICE_ACCOUNT_JSON.project_id",
        category: "firebase",
        requiredForProduction: true,
        status: "PASS",
        reason: `project_id exactly matches expected production ID (${EXPECTED_FIREBASE_PROJECT_ID}).`,
      });
    } else if (saParsed.projectId === LEGACY_WRONG_PROJECT_ID) {
      checks.push({
        id: "FIREBASE_PROJECT_ID_MATCH",
        envVar: "FIREBASE_SERVICE_ACCOUNT_JSON.project_id",
        category: "firebase",
        requiredForProduction: true,
        status: "FAIL",
        reason: `project_id matches single-hyphen typo instead of expected three-hyphen ID (${EXPECTED_FIREBASE_PROJECT_ID}).`,
      });
    } else {
      checks.push({
        id: "FIREBASE_PROJECT_ID_MATCH",
        envVar: "FIREBASE_SERVICE_ACCOUNT_JSON.project_id",
        category: "firebase",
        requiredForProduction: true,
        status: "FAIL",
        reason: `project_id does not match expected production ID (${EXPECTED_FIREBASE_PROJECT_ID}).`,
      });
    }
  }

  const explicitProjectId = getTrimmed(env, "FIREBASE_PROJECT_ID");
  if (!explicitProjectId) {
    checks.push({
      id: "FIREBASE_PROJECT_ID",
      envVar: "FIREBASE_PROJECT_ID",
      category: "firebase",
      requiredForProduction: false,
      status: "OPTIONAL_UNSET",
      reason: "Not set; backend derives project ID from FIREBASE_SERVICE_ACCOUNT_JSON.",
    });
  } else if (explicitProjectId === EXPECTED_FIREBASE_PROJECT_ID) {
    checks.push({
      id: "FIREBASE_PROJECT_ID",
      envVar: "FIREBASE_PROJECT_ID",
      category: "firebase",
      requiredForProduction: false,
      status: "PASS",
      reason: `Matches expected production project ID (${EXPECTED_FIREBASE_PROJECT_ID}).`,
    });
  } else {
    checks.push({
      id: "FIREBASE_PROJECT_ID",
      envVar: "FIREBASE_PROJECT_ID",
      category: "firebase",
      requiredForProduction: false,
      status: "FAIL",
      reason:
        explicitProjectId === LEGACY_WRONG_PROJECT_ID
          ? `Uses single-hyphen typo instead of expected three-hyphen ID (${EXPECTED_FIREBASE_PROJECT_ID}).`
          : `Does not match expected production project ID (${EXPECTED_FIREBASE_PROJECT_ID}).`,
    });
  }

  const dbIdRaw = getTrimmed(env, "FIRESTORE_DATABASE_ID");
  if (!dbIdRaw) {
    checks.push({
      id: "FIRESTORE_DATABASE_ID",
      envVar: "FIRESTORE_DATABASE_ID",
      category: "firebase",
      requiredForProduction: false,
      status: "PASS",
      reason: 'Not set; defaults to "(default)" when targeting ogs-market---live.',
    });
  } else if (dbIdRaw === "(default)") {
    checks.push({
      id: "FIRESTORE_DATABASE_ID",
      envVar: "FIRESTORE_DATABASE_ID",
      category: "firebase",
      requiredForProduction: false,
      status: "PASS",
      reason: 'Explicitly targets the "(default)" Firestore database.',
    });
  } else {
    checks.push({
      id: "FIRESTORE_DATABASE_ID",
      envVar: "FIRESTORE_DATABASE_ID",
      category: "firebase",
      requiredForProduction: false,
      status: "WARN",
      reason: 'Custom database ID is set (not "(default)"); confirm it exists in ogs-market---live.',
    });
  }

  let firebaseAdminInitStatus: CheckStatus = "NOT VERIFIED";
  if (!saParsed.ok || !saParsed.account) {
    checks.push({
      id: "FIREBASE_ADMIN_INIT",
      envVar: "firebase-admin (dry-run init)",
      category: "firebase",
      requiredForProduction: true,
      status: "NOT VERIFIED",
      reason: "Skipped because FIREBASE_SERVICE_ACCOUNT_JSON is missing or invalid.",
    });
  } else if (skipAdminInitTest) {
    checks.push({
      id: "FIREBASE_ADMIN_INIT",
      envVar: "firebase-admin (dry-run init)",
      category: "firebase",
      requiredForProduction: true,
      status: "NOT VERIFIED",
      reason: "Dry-run SDK initialization test was skipped by option.",
    });
  } else {
    const initRes = await testFirebaseAdminInitReadOnly(saParsed.account, dbIdRaw || "(default)");
    firebaseAdminInitStatus = initRes.ok ? "PASS" : "FAIL";
    checks.push({
      id: "FIREBASE_ADMIN_INIT",
      envVar: "firebase-admin (dry-run init)",
      category: "firebase",
      requiredForProduction: true,
      status: firebaseAdminInitStatus,
      reason: initRes.ok
        ? "Firebase Admin SDK credential parsing and Firestore client initialization succeeded locally (no network calls made)."
        : `Firebase Admin SDK initialization failed (${initRes.errorClass ?? "initialization_error"}).`,
    });
  }

  // ---------------------------------------------------------------------------
  // 2. Authentication, Sessions & Server Encryption Secrets
  // ---------------------------------------------------------------------------
  const superAdminEmail = getTrimmed(env, "SUPER_ADMIN_EMAIL");
  if (!superAdminEmail) {
    checks.push({
      id: "SUPER_ADMIN_EMAIL",
      envVar: "SUPER_ADMIN_EMAIL",
      category: "auth",
      requiredForProduction: true,
      status: "FAIL",
      reason: "SUPER_ADMIN_EMAIL is missing (required for Google-only Super Admin authorization).",
    });
  } else if (!isEmailFormat(superAdminEmail)) {
    checks.push({
      id: "SUPER_ADMIN_EMAIL",
      envVar: "SUPER_ADMIN_EMAIL",
      category: "auth",
      requiredForProduction: true,
      status: "FAIL",
      reason: "SUPER_ADMIN_EMAIL is not a valid email address format.",
    });
  } else if (superAdminEmail.toLowerCase() === EXPECTED_SUPER_ADMIN_EMAIL.toLowerCase()) {
    checks.push({
      id: "SUPER_ADMIN_EMAIL",
      envVar: "SUPER_ADMIN_EMAIL",
      category: "auth",
      requiredForProduction: true,
      status: "PASS",
      reason: "Matches authorised Super Admin Google account (case-insensitive check).",
    });
  } else {
    checks.push({
      id: "SUPER_ADMIN_EMAIL",
      envVar: "SUPER_ADMIN_EMAIL",
      category: "auth",
      requiredForProduction: true,
      status: "FAIL",
      reason: "Does not match the authorised Super Admin Google account.",
    });
  }

  const adminSecret = getTrimmed(env, "ADMIN_SECURITY_SECRET");
  if (!adminSecret) {
    checks.push({
      id: "ADMIN_SECURITY_SECRET",
      envVar: "ADMIN_SECURITY_SECRET",
      category: "auth",
      requiredForProduction: true,
      status: isProdTarget ? "FAIL" : "WARN",
      reason: "ADMIN_SECURITY_SECRET is missing (required to encrypt serverSecrets & protect session/signing flows independently of SA JSON).",
    });
  } else if (isPlaceholder(adminSecret)) {
    checks.push({
      id: "ADMIN_SECURITY_SECRET",
      envVar: "ADMIN_SECURITY_SECRET",
      category: "auth",
      requiredForProduction: true,
      status: "FAIL",
      reason: "ADMIN_SECURITY_SECRET contains a placeholder value.",
    });
  } else if (adminSecret.length < 16) {
    checks.push({
      id: "ADMIN_SECURITY_SECRET",
      envVar: "ADMIN_SECURITY_SECRET",
      category: "auth",
      requiredForProduction: true,
      status: "FAIL",
      reason: "ADMIN_SECURITY_SECRET is shorter than the 16-character minimum.",
    });
  } else if (adminSecret.length < 32) {
    checks.push({
      id: "ADMIN_SECURITY_SECRET",
      envVar: "ADMIN_SECURITY_SECRET",
      category: "auth",
      requiredForProduction: true,
      status: "WARN",
      reason: "ADMIN_SECURITY_SECRET meets minimum length (16+) but 32+ random characters are recommended.",
    });
  } else {
    checks.push({
      id: "ADMIN_SECURITY_SECRET",
      envVar: "ADMIN_SECURITY_SECRET",
      category: "auth",
      requiredForProduction: true,
      status: "PASS",
      reason: "Set and meets recommended 32+ character length.",
    });
  }

  const digitalSecret = getTrimmed(env, "DIGITAL_DOWNLOAD_SIGNING_SECRET");
  if (!digitalSecret) {
    checks.push({
      id: "DIGITAL_DOWNLOAD_SIGNING_SECRET",
      envVar: "DIGITAL_DOWNLOAD_SIGNING_SECRET",
      category: "auth",
      requiredForProduction: true,
      status: adminSecret && adminSecret.length >= 16 ? "WARN" : isProdTarget ? "FAIL" : "WARN",
      reason:
        adminSecret && adminSecret.length >= 16
          ? "Not set; falls back to ADMIN_SECURITY_SECRET. A dedicated signing secret is recommended for production."
          : "Not set and no valid ADMIN_SECURITY_SECRET fallback is configured (digital downloads fail in production).",
    });
  } else if (isPlaceholder(digitalSecret) || digitalSecret.length < 16) {
    checks.push({
      id: "DIGITAL_DOWNLOAD_SIGNING_SECRET",
      envVar: "DIGITAL_DOWNLOAD_SIGNING_SECRET",
      category: "auth",
      requiredForProduction: true,
      status: "FAIL",
      reason: "Placeholder or shorter than 16 characters.",
    });
  } else {
    checks.push({
      id: "DIGITAL_DOWNLOAD_SIGNING_SECRET",
      envVar: "DIGITAL_DOWNLOAD_SIGNING_SECRET",
      category: "auth",
      requiredForProduction: true,
      status: "PASS",
      reason: "Set and meets minimum length requirement.",
    });
  }

  const digitalFileEncKey = getTrimmed(env, "DIGITAL_FILE_ENCRYPTION_KEY");
  if (!digitalFileEncKey) {
    checks.push({
      id: "DIGITAL_FILE_ENCRYPTION_KEY",
      envVar: "DIGITAL_FILE_ENCRYPTION_KEY",
      category: "storage",
      requiredForProduction: true,
      status: isProdTarget ? "FAIL" : "WARN",
      reason: "Not set. Required in production to encrypt digital files (32+ random chars; separate from signing & admin secrets).",
    });
  } else if (isPlaceholder(digitalFileEncKey)) {
    checks.push({
      id: "DIGITAL_FILE_ENCRYPTION_KEY",
      envVar: "DIGITAL_FILE_ENCRYPTION_KEY",
      category: "storage",
      requiredForProduction: true,
      status: "FAIL",
      reason: "DIGITAL_FILE_ENCRYPTION_KEY contains a placeholder value.",
    });
  } else if (digitalFileEncKey.length < 32) {
    checks.push({
      id: "DIGITAL_FILE_ENCRYPTION_KEY",
      envVar: "DIGITAL_FILE_ENCRYPTION_KEY",
      category: "storage",
      requiredForProduction: true,
      status: "FAIL",
      reason: "DIGITAL_FILE_ENCRYPTION_KEY is shorter than the required 32-character minimum.",
    });
  } else {
    checks.push({
      id: "DIGITAL_FILE_ENCRYPTION_KEY",
      envVar: "DIGITAL_FILE_ENCRYPTION_KEY",
      category: "storage",
      requiredForProduction: true,
      status: "PASS",
      reason: "Set and meets dedicated 32+ character requirement.",
    });
  }

  const cronSecret = getTrimmed(env, "CRON_SECRET");
  if (!cronSecret) {
    checks.push({
      id: "CRON_SECRET",
      envVar: "CRON_SECRET",
      category: "scheduler",
      requiredForProduction: false,
      status: isProdTarget ? "WARN" : "OPTIONAL_UNSET",
      reason: "Not set. /api/cron/run safely fails closed (503) until CRON_SECRET is configured.",
    });
  } else if (isPlaceholder(cronSecret) || cronSecret.length < 16) {
    checks.push({
      id: "CRON_SECRET",
      envVar: "CRON_SECRET",
      category: "scheduler",
      requiredForProduction: false,
      status: "FAIL",
      reason: "CRON_SECRET contains a placeholder or is shorter than the 16-character minimum.",
    });
  } else if (cronSecret.length < 32) {
    checks.push({
      id: "CRON_SECRET",
      envVar: "CRON_SECRET",
      category: "scheduler",
      requiredForProduction: false,
      status: "WARN",
      reason: "CRON_SECRET meets minimum length (16+) but 32+ random characters are recommended.",
    });
  } else {
    checks.push({
      id: "CRON_SECRET",
      envVar: "CRON_SECRET",
      category: "scheduler",
      requiredForProduction: false,
      status: "PASS",
      reason: "Set and meets recommended 32+ character length.",
    });
  }

  checkOptionalSecret(checks, env, "PUSH_SUB_ENC_KEY", "auth", 16, "Push subscription encryption key");
  checkOptionalSecret(checks, env, "CUSTOMER_PIN_PEPPER", "auth", 16, "Customer PIN pepper");

  const legacyAdminPinPepper = getTrimmed(env, "ADMIN_PIN_PEPPER");
  checks.push({
    id: "ADMIN_PIN_PEPPER",
    envVar: "ADMIN_PIN_PEPPER",
    category: "auth",
    requiredForProduction: false,
    status: legacyAdminPinPepper ? "WARN" : "OPTIONAL_UNSET",
    reason: legacyAdminPinPepper
      ? "Legacy fallback variable is still set; remove once ADMIN_SECURITY_SECRET is confirmed (Super Admin is Google-only)."
      : "Not set (expected for Google-only Super Admin auth).",
  });

  checkOptionalSecret(checks, env, "VITE_FIREBASE_APP_CHECK_SITE_KEY", "auth", 10, "Client Firebase App Check site key");

  // ---------------------------------------------------------------------------
  // 3. Flutterwave Payments (Sole Active Gateway)
  // ---------------------------------------------------------------------------
  const paymentModeRaw = getTrimmed(env, "PAYMENT_MODE").toLowerCase();
  const effectivePaymentMode: "test" | "live" = paymentModeRaw === "live" ? "live" : "test";
  if (!paymentModeRaw) {
    checks.push({
      id: "PAYMENT_MODE",
      envVar: "PAYMENT_MODE",
      category: "payments",
      requiredForProduction: true,
      status: isProdTarget ? "WARN" : "PASS",
      reason: 'Not set; backend defaults safely to "test" mode.',
    });
  } else if (paymentModeRaw !== "test" && paymentModeRaw !== "live") {
    checks.push({
      id: "PAYMENT_MODE",
      envVar: "PAYMENT_MODE",
      category: "payments",
      requiredForProduction: true,
      status: "FAIL",
      reason: 'Invalid value; expected "test" or "live".',
    });
  } else if (target === "preview" && paymentModeRaw === "live") {
    checks.push({
      id: "PAYMENT_MODE",
      envVar: "PAYMENT_MODE",
      category: "payments",
      requiredForProduction: true,
      status: "FAIL",
      reason: 'Preview environment is set to "live" payment mode (should stay "test" in Preview).',
    });
  } else {
    checks.push({
      id: "PAYMENT_MODE",
      envVar: "PAYMENT_MODE",
      category: "payments",
      requiredForProduction: true,
      status: "PASS",
      reason: `Valid mode configured ("${effectivePaymentMode}").`,
    });
  }

  const flwPub = getTrimmed(env, "FLW_PUBLIC_KEY");
  if (!flwPub) {
    checks.push({
      id: "FLW_PUBLIC_KEY",
      envVar: "FLW_PUBLIC_KEY",
      category: "payments",
      requiredForProduction: true,
      status: isProdTarget ? "FAIL" : "WARN",
      reason: "FLW_PUBLIC_KEY is missing.",
    });
  } else if (isPlaceholder(flwPub)) {
    checks.push({
      id: "FLW_PUBLIC_KEY",
      envVar: "FLW_PUBLIC_KEY",
      category: "payments",
      requiredForProduction: true,
      status: "FAIL",
      reason: "FLW_PUBLIC_KEY contains a placeholder value.",
    });
  } else if (effectivePaymentMode === "test") {
    checks.push({
      id: "FLW_PUBLIC_KEY",
      envVar: "FLW_PUBLIC_KEY",
      category: "payments",
      requiredForProduction: true,
      status: flwPub.startsWith("FLWPUBK_TEST-") ? "PASS" : "FAIL",
      reason: flwPub.startsWith("FLWPUBK_TEST-")
        ? "Matches expected Flutterwave test key prefix for test mode."
        : "Does not match expected test key prefix (cross-mode mismatch or invalid format).",
    });
  } else {
    const isLiveFormat = flwPub.startsWith("FLWPUBK-") && !flwPub.startsWith("FLWPUBK_TEST-");
    checks.push({
      id: "FLW_PUBLIC_KEY",
      envVar: "FLW_PUBLIC_KEY",
      category: "payments",
      requiredForProduction: true,
      status: isLiveFormat ? "PASS" : "FAIL",
      reason: isLiveFormat
        ? "Matches expected Flutterwave live key prefix for live mode."
        : "Does not match expected live key prefix (test key or invalid format detected in live mode).",
    });
  }

  const flwSec = getTrimmed(env, "FLW_SECRET_KEY");
  if (!flwSec) {
    checks.push({
      id: "FLW_SECRET_KEY",
      envVar: "FLW_SECRET_KEY",
      category: "payments",
      requiredForProduction: true,
      status: isProdTarget ? "FAIL" : "WARN",
      reason: "FLW_SECRET_KEY is missing.",
    });
  } else if (isPlaceholder(flwSec)) {
    checks.push({
      id: "FLW_SECRET_KEY",
      envVar: "FLW_SECRET_KEY",
      category: "payments",
      requiredForProduction: true,
      status: "FAIL",
      reason: "FLW_SECRET_KEY contains a placeholder value.",
    });
  } else if (effectivePaymentMode === "test") {
    checks.push({
      id: "FLW_SECRET_KEY",
      envVar: "FLW_SECRET_KEY",
      category: "payments",
      requiredForProduction: true,
      status: flwSec.startsWith("FLWSECK_TEST-") ? "PASS" : "FAIL",
      reason: flwSec.startsWith("FLWSECK_TEST-")
        ? "Matches expected Flutterwave test key prefix for test mode."
        : "Does not match expected test key prefix (cross-mode mismatch or invalid format).",
    });
  } else {
    const isLiveFormat = flwSec.startsWith("FLWSECK-") && !flwSec.startsWith("FLWSECK_TEST-");
    checks.push({
      id: "FLW_SECRET_KEY",
      envVar: "FLW_SECRET_KEY",
      category: "payments",
      requiredForProduction: true,
      status: isLiveFormat ? "PASS" : "FAIL",
      reason: isLiveFormat
        ? "Matches expected Flutterwave live key prefix for live mode."
        : "Does not match expected live key prefix (test key or invalid format detected in live mode).",
    });
  }

  const flwHash = getTrimmed(env, "FLW_SECRET_HASH");
  const wrongFlwHash = getTrimmed(env, "FLW_WEBHOOK_SECRET_HASH");
  if (!flwHash) {
    checks.push({
      id: "FLW_SECRET_HASH",
      envVar: "FLW_SECRET_HASH",
      category: "payments",
      requiredForProduction: true,
      status: isProdTarget ? "FAIL" : "WARN",
      reason: wrongFlwHash
        ? "FLW_SECRET_HASH is missing while unused FLW_WEBHOOK_SECRET_HASH is set. Rename/set FLW_SECRET_HASH — backend ignores FLW_WEBHOOK_SECRET_HASH."
        : "FLW_SECRET_HASH is missing (required to verify Flutterwave webhook signatures).",
    });
  } else if (isPlaceholder(flwHash) || flwHash.length < 12) {
    checks.push({
      id: "FLW_SECRET_HASH",
      envVar: "FLW_SECRET_HASH",
      category: "payments",
      requiredForProduction: true,
      status: "FAIL",
      reason: "FLW_SECRET_HASH is a placeholder or shorter than 12 characters.",
    });
  } else {
    checks.push({
      id: "FLW_SECRET_HASH",
      envVar: "FLW_SECRET_HASH",
      category: "payments",
      requiredForProduction: true,
      status: "PASS",
      reason: "Set and passes minimum length check (matches expected backend env var name).",
    });
  }

  if (wrongFlwHash) {
    checks.push({
      id: "FLW_WEBHOOK_SECRET_HASH_MISNAMED",
      envVar: "FLW_WEBHOOK_SECRET_HASH",
      category: "payments",
      requiredForProduction: false,
      status: "WARN",
      reason: "Misnamed variable detected: backend code reads FLW_SECRET_HASH, not FLW_WEBHOOK_SECRET_HASH.",
    });
  }

  checkOptionalSecret(checks, env, "FLW_ENCRYPTION_KEY", "payments", 12, "Flutterwave encryption key");

  const flwEnabledRaw = getTrimmed(env, "FLW_ENABLED_CURRENCIES");
  if (!flwEnabledRaw) {
    checks.push({
      id: "FLW_ENABLED_CURRENCIES",
      envVar: "FLW_ENABLED_CURRENCIES",
      category: "payments",
      requiredForProduction: false,
      status: "OPTIONAL_UNSET",
      reason: "Not set; test mode enforces NGN, USD, GBP automatically.",
    });
  } else {
    const parsedCur = parseCurrencyCsv(flwEnabledRaw);
    if (!parsedCur.valid) {
      checks.push({
        id: "FLW_ENABLED_CURRENCIES",
        envVar: "FLW_ENABLED_CURRENCIES",
        category: "payments",
        requiredForProduction: false,
        status: "FAIL",
        reason: `Contains ${parsedCur.invalidCount} unrecognized currency code(s) or empty list.`,
      });
    } else if (!parsedCur.codes.includes("NGN")) {
      checks.push({
        id: "FLW_ENABLED_CURRENCIES",
        envVar: "FLW_ENABLED_CURRENCIES",
        category: "payments",
        requiredForProduction: false,
        status: "WARN",
        reason: "Valid list, but NGN is omitted (test mode overrides to NGN, USD, GBP).",
      });
    } else {
      checks.push({
        id: "FLW_ENABLED_CURRENCIES",
        envVar: "FLW_ENABLED_CURRENCIES",
        category: "payments",
        requiredForProduction: false,
        status: "PASS",
        reason: "Valid comma-separated ISO currency codes including NGN.",
      });
    }
  }

  const merchantVerifiedRaw = getTrimmed(env, "FLW_MERCHANT_VERIFIED").toLowerCase();
  if (!merchantVerifiedRaw) {
    checks.push({
      id: "FLW_MERCHANT_VERIFIED",
      envVar: "FLW_MERCHANT_VERIFIED",
      category: "payments",
      requiredForProduction: effectivePaymentMode === "live",
      status: effectivePaymentMode === "live" ? "FAIL" : "OPTIONAL_UNSET",
      reason:
        effectivePaymentMode === "live"
          ? 'Required to be "true" when PAYMENT_MODE is "live".'
          : "Not set (live payments remain safely blocked until merchant KYC is confirmed).",
    });
  } else if (merchantVerifiedRaw !== "true" && merchantVerifiedRaw !== "false") {
    checks.push({
      id: "FLW_MERCHANT_VERIFIED",
      envVar: "FLW_MERCHANT_VERIFIED",
      category: "payments",
      requiredForProduction: effectivePaymentMode === "live",
      status: "FAIL",
      reason: 'Invalid value; expected "true" or "false".',
    });
  } else if (effectivePaymentMode === "live" && merchantVerifiedRaw !== "true") {
    checks.push({
      id: "FLW_MERCHANT_VERIFIED",
      envVar: "FLW_MERCHANT_VERIFIED",
      category: "payments",
      requiredForProduction: true,
      status: "FAIL",
      reason: 'Set to "false" while PAYMENT_MODE is "live".',
    });
  } else {
    checks.push({
      id: "FLW_MERCHANT_VERIFIED",
      envVar: "FLW_MERCHANT_VERIFIED",
      category: "payments",
      requiredForProduction: effectivePaymentMode === "live",
      status: "PASS",
      reason: `Valid boolean flag ("${merchantVerifiedRaw}").`,
    });
  }

  const verifiedLiveRaw = getTrimmed(env, "FLW_VERIFIED_LIVE_CURRENCIES");
  if (!verifiedLiveRaw) {
    checks.push({
      id: "FLW_VERIFIED_LIVE_CURRENCIES",
      envVar: "FLW_VERIFIED_LIVE_CURRENCIES",
      category: "payments",
      requiredForProduction: effectivePaymentMode === "live",
      status: effectivePaymentMode === "live" ? "FAIL" : "OPTIONAL_UNSET",
      reason:
        effectivePaymentMode === "live"
          ? 'Required when PAYMENT_MODE is "live" to declare merchant-approved currencies.'
          : "Not set (required before enabling live charges).",
    });
  } else {
    const parsedLive = parseCurrencyCsv(verifiedLiveRaw);
    if (!parsedLive.valid) {
      checks.push({
        id: "FLW_VERIFIED_LIVE_CURRENCIES",
        envVar: "FLW_VERIFIED_LIVE_CURRENCIES",
        category: "payments",
        requiredForProduction: effectivePaymentMode === "live",
        status: "FAIL",
        reason: `Contains ${parsedLive.invalidCount} unrecognized currency code(s) or empty list.`,
      });
    } else if (parsedLive.hasLegacyOnly) {
      checks.push({
        id: "FLW_VERIFIED_LIVE_CURRENCIES",
        envVar: "FLW_VERIFIED_LIVE_CURRENCIES",
        category: "payments",
        requiredForProduction: effectivePaymentMode === "live",
        status: "FAIL",
        reason: "Contains only legacy currencies (CAD/GHS) instead of active checkout currencies (NGN/USD/GBP).",
      });
    } else {
      checks.push({
        id: "FLW_VERIFIED_LIVE_CURRENCIES",
        envVar: "FLW_VERIFIED_LIVE_CURRENCIES",
        category: "payments",
        requiredForProduction: effectivePaymentMode === "live",
        status: "PASS",
        reason: "Valid comma-separated list of merchant-verified live currencies.",
      });
    }
  }

  checkOptionalSecret(checks, env, "PAYMENT_SANDBOX_SIGNING_SECRET", "payments", 16, "Payment sandbox signing secret");

  // ---------------------------------------------------------------------------
  // 4. Runtime, URLs & CORS
  // ---------------------------------------------------------------------------
  for (const urlVar of ["APP_URL", "CANONICAL_URL"] as const) {
    const val = getTrimmed(env, urlVar);
    if (!val) {
      checks.push({
        id: urlVar,
        envVar: urlVar,
        category: "runtime",
        requiredForProduction: urlVar === "APP_URL",
        status: isProdTarget && urlVar === "APP_URL" ? "WARN" : "OPTIONAL_UNSET",
        reason:
          urlVar === "APP_URL"
            ? "Not set (recommended for reliable webhook/redirect/download URL generation)."
            : "Not set (falls back to APP_URL).",
      });
    } else if (isProdTarget && !isHttpsUrl(val)) {
      checks.push({
        id: urlVar,
        envVar: urlVar,
        category: "runtime",
        requiredForProduction: urlVar === "APP_URL",
        status: "FAIL",
        reason: `${urlVar} must be a valid HTTPS URL in production.`,
      });
    } else if (isProdTarget && isLocalhostHost(val)) {
      checks.push({
        id: urlVar,
        envVar: urlVar,
        category: "runtime",
        requiredForProduction: urlVar === "APP_URL",
        status: "FAIL",
        reason: `${urlVar} must not point to localhost or a loopback address in production.`,
      });
    } else if (!isHttpOrHttpsUrl(val)) {
      checks.push({
        id: urlVar,
        envVar: urlVar,
        category: "runtime",
        requiredForProduction: urlVar === "APP_URL",
        status: "FAIL",
        reason: `${urlVar} is not a valid URL.`,
      });
    } else {
      checks.push({
        id: urlVar,
        envVar: urlVar,
        category: "runtime",
        requiredForProduction: urlVar === "APP_URL",
        status: "PASS",
        reason: `Valid ${isHttpsUrl(val) ? "HTTPS" : "HTTP"} URL format.`,
      });
    }
  }

  const corsRaw = getTrimmed(env, "ALLOWED_CORS_ORIGINS");
  if (!corsRaw) {
    checks.push({
      id: "ALLOWED_CORS_ORIGINS",
      envVar: "ALLOWED_CORS_ORIGINS",
      category: "runtime",
      requiredForProduction: true,
      status: isProdTarget ? "WARN" : "OPTIONAL_UNSET",
      reason: "Not set (launch readiness recommends explicit allowed origins for production).",
    });
  } else {
    const origins = corsRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const hasWildcard = origins.includes("*");
    const hasLocalInProd = isProdTarget && origins.some((o) => isLocalhostHost(o));
    const hasPathSuffix = origins.some((o) => !isOriginOnly(o));
    const allValid = origins.length > 0 && origins.every((o) => (isProdTarget ? isHttpsUrl(o) : isHttpOrHttpsUrl(o)));
    if (hasWildcard) {
      checks.push({
        id: "ALLOWED_CORS_ORIGINS",
        envVar: "ALLOWED_CORS_ORIGINS",
        category: "runtime",
        requiredForProduction: true,
        status: "FAIL",
        reason: 'Wildcard "*" is not permitted in ALLOWED_CORS_ORIGINS.',
      });
    } else if (hasLocalInProd) {
      checks.push({
        id: "ALLOWED_CORS_ORIGINS",
        envVar: "ALLOWED_CORS_ORIGINS",
        category: "runtime",
        requiredForProduction: true,
        status: "FAIL",
        reason: "localhost / loopback origins are not permitted in production ALLOWED_CORS_ORIGINS.",
      });
    } else if (!allValid) {
      checks.push({
        id: "ALLOWED_CORS_ORIGINS",
        envVar: "ALLOWED_CORS_ORIGINS",
        category: "runtime",
        requiredForProduction: true,
        status: "FAIL",
        reason: isProdTarget
          ? "One or more CORS origins are invalid or not HTTPS."
          : "One or more CORS origins are not valid URLs.",
      });
    } else if (hasPathSuffix) {
      checks.push({
        id: "ALLOWED_CORS_ORIGINS",
        envVar: "ALLOWED_CORS_ORIGINS",
        category: "runtime",
        requiredForProduction: true,
        status: "WARN",
        reason: "CORS origins should contain scheme + host only (remove trailing slashes, paths, or query strings).",
      });
    } else {
      checks.push({
        id: "ALLOWED_CORS_ORIGINS",
        envVar: "ALLOWED_CORS_ORIGINS",
        category: "runtime",
        requiredForProduction: true,
        status: "PASS",
        reason: "Explicit, valid CORS origin list configured.",
      });
    }
  }

  const nodeEnv = getTrimmed(env, "NODE_ENV");
  if (!nodeEnv) {
    checks.push({
      id: "NODE_ENV",
      envVar: "NODE_ENV",
      category: "runtime",
      requiredForProduction: false,
      status: "OPTIONAL_UNSET",
      reason: "Not explicitly set (Vercel sets production automatically at runtime).",
    });
  } else if (["development", "production", "test"].includes(nodeEnv.toLowerCase())) {
    checks.push({
      id: "NODE_ENV",
      envVar: "NODE_ENV",
      category: "runtime",
      requiredForProduction: false,
      status: isProdTarget && nodeEnv.toLowerCase() !== "production" ? "WARN" : "PASS",
      reason: `Standard NODE_ENV value detected.`,
    });
  } else {
    checks.push({
      id: "NODE_ENV",
      envVar: "NODE_ENV",
      category: "runtime",
      requiredForProduction: false,
      status: "WARN",
      reason: "Non-standard NODE_ENV value detected.",
    });
  }

  const appEnv = getTrimmed(env, "APP_ENV") || getTrimmed(env, "DEPLOY_ENV");
  checks.push({
    id: "APP_ENV",
    envVar: "APP_ENV / DEPLOY_ENV",
    category: "runtime",
    requiredForProduction: false,
    status: !appEnv
      ? "OPTIONAL_UNSET"
      : ["development", "staging", "preview", "production", "prod"].includes(appEnv.toLowerCase())
        ? "PASS"
        : "WARN",
    reason: !appEnv
      ? "Not set (runtime falls back to NODE_ENV)."
      : ["development", "staging", "preview", "production", "prod"].includes(appEnv.toLowerCase())
        ? "Recognized deployment environment label."
        : "Unrecognized deployment environment label.",
  });

  // ---------------------------------------------------------------------------
  // 5. Optional / Feature-Gated Integrations
  // ---------------------------------------------------------------------------
  checkOptionalSecret(checks, env, "SUPPLIER_DEFAULT_API_KEY", "suppliers", 10, "Default supplier API key");
  checkOptionalSecret(checks, env, "SUPPLIER_SANDBOX_API_KEY", "suppliers", 10, "Supplier sandbox API key");
  checkOptionalSecret(checks, env, "SUBSCRIPTION_SUPPLIER_PARTNER_KEY", "suppliers", 10, "Subscription supplier partner key");
  checkOptionalSecret(checks, env, "SUBSCRIPTION_WEBHOOK_SECRET", "suppliers", 12, "Subscription webhook secret");

  checkOptionalSecret(checks, env, "CJ_DROPSHIPPING_API_KEY", "shipping", 12, "CJdropshipping API key (optional; primary supplier quotes & tracking)");
  checkOptionalSecret(checks, env, "SHIP24_API_KEY", "shipping", 12, "Ship24 Tracking API key (optional; DHL/UPS/other tracking, free tier 10/mo)");
  checkOptionalSecret(checks, env, "FEDEX_API_KEY", "shipping", 10, "FedEx Client ID / API key (optional)");
  checkOptionalSecret(checks, env, "FEDEX_SECRET_KEY", "shipping", 10, "FedEx Client Secret / Secret key (optional)");
  checkOptionalSecret(checks, env, "FEDEX_ACCOUNT_NUMBER", "shipping", 6, "FedEx account number (optional, needed for negotiated rates)");

  const fedexKeyVal = getTrimmed(env, "FEDEX_API_KEY");
  const fedexSecVal = getTrimmed(env, "FEDEX_SECRET_KEY");
  if ((fedexKeyVal && !fedexSecVal) || (!fedexKeyVal && fedexSecVal)) {
    checks.push({
      id: "FEDEX_OAUTH_PAIR",
      envVar: "FEDEX_API_KEY + FEDEX_SECRET_KEY",
      category: "shipping",
      requiredForProduction: false,
      status: "WARN",
      reason: "FedEx REST API requires BOTH FEDEX_API_KEY and FEDEX_SECRET_KEY for OAuth 2.0 token exchange (Meter Number is deprecated).",
    });
  }

  const fedexEnvRaw = getTrimmed(env, "FEDEX_ENV").toLowerCase();
  if (fedexEnvRaw && fedexEnvRaw !== "sandbox" && fedexEnvRaw !== "production") {
    checks.push({
      id: "FEDEX_ENV",
      envVar: "FEDEX_ENV",
      category: "shipping",
      requiredForProduction: false,
      status: "FAIL",
      reason: 'Invalid FEDEX_ENV value; expected "sandbox" or "production".',
    });
  }

  checkOptionalSecret(checks, env, "RESEND_API_KEY", "email", 10, "Resend API key");
  const emailFrom = getTrimmed(env, "EMAIL_FROM");
  if (!emailFrom) {
    checks.push({
      id: "EMAIL_FROM",
      envVar: "EMAIL_FROM",
      category: "email",
      requiredForProduction: false,
      status: "OPTIONAL_UNSET",
      reason: "Not set (optional; configure a verified sender domain before enabling transactional emails).",
    });
  } else if (isProdTarget && emailFrom.toLowerCase().includes("onboarding@resend.dev")) {
    checks.push({
      id: "EMAIL_FROM",
      envVar: "EMAIL_FROM",
      category: "email",
      requiredForProduction: false,
      status: "WARN",
      reason: "Still configured with Resend sandbox sender; verify a custom sender domain for production.",
    });
  } else if (!emailFrom.includes("@")) {
    checks.push({
      id: "EMAIL_FROM",
      envVar: "EMAIL_FROM",
      category: "email",
      requiredForProduction: false,
      status: "FAIL",
      reason: "Does not look like a valid sender email format.",
    });
  } else {
    checks.push({
      id: "EMAIL_FROM",
      envVar: "EMAIL_FROM",
      category: "email",
      requiredForProduction: false,
      status: "PASS",
      reason: "Valid sender email format configured.",
    });
  }

  const emailRelay = getTrimmed(env, "EMAIL_RELAY_WEBHOOK_URL");
  checks.push({
    id: "EMAIL_RELAY_WEBHOOK_URL",
    envVar: "EMAIL_RELAY_WEBHOOK_URL",
    category: "email",
    requiredForProduction: false,
    status: !emailRelay ? "OPTIONAL_UNSET" : isHttpsUrl(emailRelay) ? "PASS" : "FAIL",
    reason: !emailRelay
      ? "Not set (optional fallback email relay)."
      : isHttpsUrl(emailRelay)
        ? "Valid HTTPS relay URL."
        : "Must be a valid HTTPS URL.",
  });

  checkOptionalSecret(checks, env, "GEMINI_API_KEY", "ai", 16, "Gemini API key");

  checkOptionalSecret(checks, env, "WHATSAPP_API_TOKEN", "support", 16, "WhatsApp API token");
  checkOptionalSecret(checks, env, "WHATSAPP_APP_SECRET", "support", 16, "WhatsApp app secret");
  checkOptionalSecret(checks, env, "WHATSAPP_PHONE_NUMBER_ID", "support", 6, "WhatsApp phone number ID");
  checkOptionalSecret(checks, env, "WHATSAPP_WEBHOOK_VERIFY_TOKEN", "support", 12, "WhatsApp webhook verify token");
  checkOptionalSecret(checks, env, "SUPPORT_INBOUND_WEBHOOK_SECRET", "support", 12, "Support inbound webhook secret");

  checkOptionalSecret(checks, env, "VAPID_PUBLIC_KEY", "push", 20, "Web Push VAPID public key");
  checkOptionalSecret(checks, env, "VAPID_PRIVATE_KEY", "push", 20, "Web Push VAPID private key");
  const vapidSubject = getTrimmed(env, "VAPID_SUBJECT");
  checks.push({
    id: "VAPID_SUBJECT",
    envVar: "VAPID_SUBJECT",
    category: "push",
    requiredForProduction: false,
    status: !vapidSubject
      ? "OPTIONAL_UNSET"
      : vapidSubject.startsWith("mailto:") || isHttpsUrl(vapidSubject)
        ? "PASS"
        : "FAIL",
    reason: !vapidSubject
      ? "Not set (optional Web Push contact subject)."
      : vapidSubject.startsWith("mailto:") || isHttpsUrl(vapidSubject)
        ? "Valid mailto: or HTTPS VAPID subject format."
        : "Must start with mailto: or https://.",
  });

  // ---------------------------------------------------------------------------
  // 5b. Secret Reuse & Accidental Frontend (VITE_*) Exposure Checks
  // ---------------------------------------------------------------------------
  const secretVarNames = [
    "ADMIN_SECURITY_SECRET",
    "DIGITAL_DOWNLOAD_SIGNING_SECRET",
    "DIGITAL_FILE_ENCRYPTION_KEY",
    "CRON_SECRET",
    "FLW_SECRET_HASH",
    "FLW_SECRET_KEY",
    "PAYMENT_SANDBOX_SIGNING_SECRET",
    "SUBSCRIPTION_WEBHOOK_SECRET",
    "PUSH_SUB_ENC_KEY",
    "CUSTOMER_PIN_PEPPER",
    "SHIP24_API_KEY",
    "FEDEX_SECRET_KEY",
    "CJ_DROPSHIPPING_API_KEY",
  ];
  const digestOwners = new Map<string, string[]>();
  for (const name of secretVarNames) {
    const val = getTrimmed(env, name);
    if (!val || isPlaceholder(val)) continue;
    const digest = sha256Hex(val);
    const owners = digestOwners.get(digest) || [];
    owners.push(name);
    digestOwners.set(digest, owners);
  }
  const reusedPairs: string[] = [];
  for (const owners of digestOwners.values()) {
    if (owners.length > 1) {
      reusedPairs.push(owners.join(" == "));
    }
  }
  checks.push({
    id: "SECRET_REUSE_CHECK",
    envVar: "(cross-secret digest comparison)",
    category: "auth",
    requiredForProduction: true,
    status: reusedPairs.length > 0 ? "FAIL" : "PASS",
    reason:
      reusedPairs.length > 0
        ? `Duplicate secret material detected across: ${reusedPairs.join("; ")}. Use distinct random values for each secret.`
        : "No reused server secret values detected across encryption, signing, cron, and webhook keys.",
  });

  const sensitiveVitePattern =
    /(SECRET|PRIVATE|SERVICE_ACCOUNT|ADMIN_SECURITY|FLW_SECRET|FLW_ENCRYPTION|CRON_SECRET|DIGITAL_FILE_ENCRYPTION|DIGITAL_DOWNLOAD_SIGNING|RESEND_API|VAPID_PRIVATE|WHATSAPP_API|WHATSAPP_APP_SECRET|SUPPLIER_DEFAULT_API|SUBSCRIPTION_SUPPLIER_PARTNER|WEBHOOK_SECRET|PIN_PEPPER|SHIP24_API|FEDEX_SECRET|CJ_DROPSHIPPING)/i;
  const exposedViteNames: string[] = [];
  for (const [k, rawV] of Object.entries(env)) {
    if (!k.startsWith("VITE_")) continue;
    const v = String(rawV ?? "").trim();
    if (!v) continue;
    if (sensitiveVitePattern.test(k)) {
      exposedViteNames.push(k);
      continue;
    }
    const vDigest = sha256Hex(v);
    if (digestOwners.has(vDigest)) {
      exposedViteNames.push(`${k} (matches server secret)`);
    }
  }
  checks.push({
    id: "VITE_SECRET_EXPOSURE_CHECK",
    envVar: "VITE_*",
    category: "auth",
    requiredForProduction: true,
    status: exposedViteNames.length > 0 ? "FAIL" : "PASS",
    reason:
      exposedViteNames.length > 0
        ? `Potential server secret exposed to frontend bundle via: ${exposedViteNames.join(", ")}. Remove VITE_ prefix and rotate affected secrets.`
        : "No server secrets detected under VITE_* frontend-exposed variables.",
  });

  // ---------------------------------------------------------------------------
  // 6. Storage & Scheduled Jobs (Architecture Notices)
  // ---------------------------------------------------------------------------
  const storageNotice =
    "Digital blobs <= 5 MiB (application safety cap, not a Spark guarantee) use encrypted chunked Firestore (serverDigitalBlobs / serverDigitalBlobChunks) requiring DIGITAL_FILE_ENCRYPTION_KEY; files > 5 MiB remain disabled until approved object storage is configured.";
  checks.push({
    id: "STORAGE_ARCHITECTURE_NOTICE",
    envVar: "(architecture — encrypted Firestore blobs <= 5 MiB)",
    category: "storage",
    requiredForProduction: false,
    status: "NOT VERIFIED",
    reason: storageNotice,
  });

  const schedulerNotice =
    "In-process setInterval is disabled in production/serverless. /api/cron/run requires CRON_SECRET and fails closed (503) until an external scheduler is owner-approved and configured.";
  checks.push({
    id: "SCHEDULER_ARCHITECTURE_NOTICE",
    envVar: "(architecture — external cron trigger not activated)",
    category: "scheduler",
    requiredForProduction: false,
    status: "NOT VERIFIED",
    reason: schedulerNotice,
  });

  // Summary counts
  const summary = {
    pass: 0,
    fail: 0,
    warn: 0,
    notVerified: 0,
    optionalUnset: 0,
  };
  for (const c of checks) {
    if (c.status === "PASS") summary.pass += 1;
    else if (c.status === "FAIL") summary.fail += 1;
    else if (c.status === "WARN") summary.warn += 1;
    else if (c.status === "NOT VERIFIED") summary.notVerified += 1;
    else if (c.status === "OPTIONAL_UNSET") summary.optionalUnset += 1;
  }

  return {
    target,
    source,
    expectedProjectId: EXPECTED_FIREBASE_PROJECT_ID,
    summary,
    overallStatus: summary.fail > 0 ? "FAIL" : "PASS",
    firebaseAdminInitStatus,
    storageNotice,
    schedulerNotice,
    checks,
  };
}

/**
 * Safe .env file parser supporting comments, export prefixes, single/double quotes,
 * and multi-line quoted values. Never logs or throws file contents.
 */
export function parseEnvFileSafely(filePath: string): Record<string, string> {
  const rawContent = fs.readFileSync(filePath, "utf8");
  const lines = rawContent.split(/\r?\n/);
  const result: Record<string, string> = {};

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    i += 1;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const normalized = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
    const eqIndex = normalized.indexOf("=");
    if (eqIndex <= 0) continue;

    const key = normalized.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let valuePart = normalized.slice(eqIndex + 1);
    const leadingQuote = valuePart.trimStart()[0];

    if (leadingQuote === '"' || leadingQuote === "'") {
      const startIdx = valuePart.indexOf(leadingQuote);
      let buf = valuePart.slice(startIdx + 1);
      while (true) {
        let endIdx = -1;
        for (let j = 0; j < buf.length; j += 1) {
          if (buf[j] === leadingQuote && (leadingQuote === "'" || buf[j - 1] !== "\\")) {
            endIdx = j;
            break;
          }
        }
        if (endIdx !== -1) {
          buf = buf.slice(0, endIdx);
          break;
        }
        if (i >= lines.length) break;
        buf += `\n${lines[i]}`;
        i += 1;
      }
      if (leadingQuote === '"') {
        buf = buf.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
      }
      result[key] = buf;
    } else {
      result[key] = valuePart.trim();
    }
  }

  return result;
}

function formatTextReport(report: VerificationReport): string {
  const lines: string[] = [];
  lines.push("======================================================================");
  lines.push("OGS MARKET — READ-ONLY ENVIRONMENT VERIFICATION REPORT");
  lines.push(`Target: ${report.target.toUpperCase()} | Source: ${report.source}`);
  lines.push(`Expected Firebase Project ID: ${report.expectedProjectId}`);
  lines.push(`Overall Status: ${report.overallStatus}`);
  lines.push(
    `Summary: PASS=${report.summary.pass} FAIL=${report.summary.fail} WARN=${report.summary.warn} NOT VERIFIED=${report.summary.notVerified} OPTIONAL_UNSET=${report.summary.optionalUnset}`,
  );
  lines.push("======================================================================");
  lines.push("Security note: Zero secret values, tokens, keys, or JSON are printed.");
  lines.push("");

  const order: CheckCategory[] = [
    "firebase",
    "auth",
    "payments",
    "runtime",
    "suppliers",
    "shipping",
    "email",
    "ai",
    "support",
    "push",
    "storage",
    "scheduler",
  ];

  for (const cat of order) {
    const items = report.checks.filter((c) => c.category === cat);
    if (items.length === 0) continue;
    lines.push(`[${cat.toUpperCase()}]`);
    for (const item of items) {
      const reqTag = item.requiredForProduction ? "REQ" : "OPT";
      lines.push(`  ${item.status.padEnd(14)} [${reqTag}] ${item.envVar}`);
      lines.push(`                 ${item.reason}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

function parseArgs(argv: string[]): { target: VerifyTarget; envFile: string | null; json: boolean } {
  let target: VerifyTarget = "local";
  let envFile: string | null = null;
  let json = false;

  for (const arg of argv) {
    if (arg.startsWith("--target=")) {
      const v = arg.slice("--target=".length).trim().toLowerCase();
      if (v === "local" || v === "preview" || v === "production") target = v;
      else {
        throw new Error("Invalid --target value. Use local, preview, or production.");
      }
    } else if (arg.startsWith("--env-file=")) {
      envFile = arg.slice("--env-file=".length).trim();
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: npx tsx scripts/verify-prod-env.ts [--target=local|preview|production] [--env-file=<path>] [--json]",
      );
      process.exit(0);
    }
  }
  return { target, envFile, json };
}

async function main() {
  const { target, envFile, json } = parseArgs(process.argv.slice(2));
  let envMap: Record<string, string | undefined>;
  let source: "process_env" | "env_file" = "process_env";

  if (envFile) {
    const resolved = path.resolve(process.cwd(), envFile);
    if (!fs.existsSync(resolved)) {
      console.error("ERROR: Specified --env-file does not exist.");
      process.exitCode = 1;
      return;
    }
    try {
      envMap = parseEnvFileSafely(resolved);
      source = "env_file";
    } catch {
      console.error("ERROR: Unable to read specified --env-file.");
      process.exitCode = 1;
      return;
    }
  } else {
    envMap = process.env;
  }

  const report = await verifyEnvironment(envMap, { target, source });
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatTextReport(report));
  }
  process.exitCode = report.overallStatus === "PASS" ? 0 : 1;
}

const isCliEntry = (() => {
  try {
    const entry = process.argv[1] ? path.resolve(process.argv[1]) : "";
    const self = fileURLToPath(import.meta.url);
    return entry === path.resolve(self);
  } catch {
    return false;
  }
})();

if (isCliEntry) {
  void main();
}
