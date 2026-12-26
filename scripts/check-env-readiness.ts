/**
 * OGS Market — Safe Environment Readiness Checker (Read-Only, Zero Secret Leaks)
 *
 * Security guarantees:
 * - Strictly read-only: NO network calls, NO file writes, NO Vercel CLI calls, NO Firebase access.
 * - NEVER prints, returns, hashes, prefixes, or logs any secret value or JSON snippet.
 * - Reports ONLY presence states: SET | UNSET | PLACEHOLDER.
 * - Checks process.env, supported local dotenv files (in-memory only), and local .vercel metadata presence.
 * - Direct DHL_API_KEY and UPS_API_KEY are intentionally excluded (not required).
 *
 * Usage:
 *   npm run env:check
 *   npx tsx scripts/check-env-readiness.ts
 *   npx tsx scripts/check-env-readiness.ts --json
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

export type PresenceState = "SET" | "UNSET" | "PLACEHOLDER";
export type EnvGroup = "flutterwave" | "cjdropshipping" | "ship24" | "fedex" | "firebase" | "runtime" | "security" | "email";

export interface EnvVarDefinition {
  name: string;
  group: EnvGroup;
  requiredFor: "live_payments" | "test_payments" | "optional" | "production_runtime";
  note: string;
}

export interface EnvVarPresenceResult extends EnvVarDefinition {
  processEnv: PresenceState;
  dotenvFiles: Record<string, PresenceState>;
  effectiveLocalState: PresenceState;
}

export interface EnvReadinessReport {
  checkedAt: string;
  projectRoot: string;
  nodeVersion: string;
  dotenvFilesFound: string[];
  dotenvFilesChecked: string[];
  vercel: {
    localLinkFileFound: boolean;
    cloudSecretsVisibility: "NOT_VISIBLE_FROM_LOCAL_SCRIPT";
    note: string;
  };
  gitignoreProtections: {
    fileExists: boolean;
    protectsDotEnv: boolean;
    allowsEnvExample: boolean;
    protectsServiceAccounts: boolean;
    protectsBackupsAndManifests: boolean;
    protectsTmp: boolean;
  };
  excludedDeprecatedVars: string[];
  summary: {
    totalChecked: number;
    setInProcess: number;
    setInDotenvOnly: number;
    placeholdersDetected: number;
    unsetEverywhereLocal: number;
  };
  variables: EnvVarPresenceResult[];
}

export const SUPPORTED_DOTENV_FILES = [
  ".env",
  ".env.local",
  ".env.development",
  ".env.development.local",
  ".env.production",
  ".env.production.local",
] as const;

export const ENV_VAR_DEFINITIONS: EnvVarDefinition[] = [
  // Flutterwave v3 (locked to test mode in server runtime)
  { name: "PAYMENT_MODE", group: "flutterwave", requiredFor: "test_payments", note: "Keep 'test' until owner approves live go-live." },
  { name: "FLW_PUBLIC_KEY", group: "flutterwave", requiredFor: "test_payments", note: "Use FLWPUBK_TEST-... for sandbox testing." },
  { name: "FLW_SECRET_KEY", group: "flutterwave", requiredFor: "test_payments", note: "Use FLWSECK_TEST-... for sandbox testing (server-side only)." },
  { name: "FLW_SECRET_HASH", group: "flutterwave", requiredFor: "test_payments", note: "Webhook secret hash matching Flutterwave Test Mode." },
  { name: "FLW_ENABLED_CURRENCIES", group: "flutterwave", requiredFor: "optional", note: "Active checkout currencies: NGN,USD,GBP." },
  { name: "FLW_ENCRYPTION_KEY", group: "flutterwave", requiredFor: "optional", note: "Only needed for direct card charges (optional for Hosted Checkout)." },
  { name: "FLW_MERCHANT_VERIFIED", group: "flutterwave", requiredFor: "live_payments", note: "Keep 'false' until merchant KYC is verified." },
  { name: "FLW_VERIFIED_LIVE_CURRENCIES", group: "flutterwave", requiredFor: "live_payments", note: "Leave empty until live currencies are confirmed." },
  { name: "FLW_LIVE_PAYMENT_TESTED", group: "flutterwave", requiredFor: "live_payments", note: "Keep 'false' until controlled live test succeeds." },
  { name: "FLW_SETTLEMENT_VERIFIED", group: "flutterwave", requiredFor: "live_payments", note: "Keep 'false' until settlement payout is confirmed." },
  { name: "PAYMENT_SANDBOX_SIGNING_SECRET", group: "flutterwave", requiredFor: "optional", note: "Optional HMAC key for offline sandbox harness." },

  // CJdropshipping API v2.0 (optional primary supplier products, freight quotes, tracking)
  { name: "CJ_DROPSHIPPING_API_KEY", group: "cjdropshipping", requiredFor: "optional", note: "Read-only product lookup, freight quotes & tracking (no live order creation)." },

  // Ship24 (optional universal tracking fallback; DHL/UPS require no direct keys)
  { name: "SHIP24_API_KEY", group: "ship24", requiredFor: "optional", note: "Free tier: 10 shipments/month hard stop (DHL/UPS/other tracking)." },
  { name: "SHIP24_MONTHLY_LIMIT", group: "ship24", requiredFor: "optional", note: "Optional quota override (defaults to 10)." },
  { name: "SHIP24_WEBHOOK_SECRET", group: "ship24", requiredFor: "optional", note: "Deferred inbound webhook Bearer token (not yet active)." },

  // FedEx REST API OAuth 2.0 (optional sandbox only; Meter Number deprecated)
  { name: "FEDEX_API_KEY", group: "fedex", requiredFor: "optional", note: "FedEx REST OAuth Client ID (sandbox)." },
  { name: "FEDEX_SECRET_KEY", group: "fedex", requiredFor: "optional", note: "FedEx REST OAuth Client Secret (sandbox)." },
  { name: "FEDEX_ACCOUNT_NUMBER", group: "fedex", requiredFor: "optional", note: "Optional account number for negotiated rates." },
  { name: "FEDEX_ENV", group: "fedex", requiredFor: "optional", note: "Keep 'sandbox' (production blocked during verification)." },

  // Durable Firebase Admin (never accessed by this script)
  { name: "FIREBASE_SERVICE_ACCOUNT_JSON", group: "firebase", requiredFor: "production_runtime", note: "Required for durable Firestore persistence & Ship24 prod quota." },
  { name: "FIREBASE_PROJECT_ID", group: "firebase", requiredFor: "optional", note: "Optional sanity check matching service account project_id." },
  { name: "FIRESTORE_DATABASE_ID", group: "firebase", requiredFor: "optional", note: "Optional override if not using (default) database." },

  // Runtime & security
  { name: "NODE_ENV", group: "runtime", requiredFor: "optional", note: "Runtime mode flag." },
  { name: "APP_ENV", group: "runtime", requiredFor: "optional", note: "Explicit deployment stage (development|staging|production)." },
  { name: "APP_URL", group: "runtime", requiredFor: "optional", note: "Base URL for callbacks." },
  { name: "CANONICAL_URL", group: "runtime", requiredFor: "production_runtime", note: "HTTPS canonical domain required for live webhooks." },
  { name: "ALLOWED_CORS_ORIGINS", group: "runtime", requiredFor: "optional", note: "Comma-separated allowed HTTPS origins." },
  { name: "SUPER_ADMIN_EMAIL", group: "security", requiredFor: "production_runtime", note: "Authorised Google Super Admin email." },
  { name: "ADMIN_SECURITY_SECRET", group: "security", requiredFor: "production_runtime", note: "AES-256-GCM encryption key for server secrets." },
  { name: "DIGITAL_DOWNLOAD_SIGNING_SECRET", group: "security", requiredFor: "production_runtime", note: "HMAC signing key for digital download tokens." },
  { name: "DIGITAL_FILE_ENCRYPTION_KEY", group: "security", requiredFor: "production_runtime", note: "Dedicated AES-256-GCM key for encrypted digital binaries." },
  { name: "CRON_SECRET", group: "security", requiredFor: "production_runtime", note: "Required only when configuring scheduled background jobs." },

  // Optional email
  { name: "RESEND_API_KEY", group: "email", requiredFor: "optional", note: "Optional transactional email delivery." },
];

export const EXCLUDED_DEPRECATED_VARS = ["DHL_API_KEY", "UPS_API_KEY", "FEDEX_METER_NUMBER"];

function classifyPresence(raw: string | undefined): PresenceState {
  if (typeof raw !== "string") return "UNSET";
  const val = raw.trim();
  if (!val) return "UNSET";
  const upper = val.toUpperCase();
  if (
    upper.startsWith("MY_") ||
    upper.startsWith("YOUR_") ||
    upper.startsWith("REPLACE_") ||
    upper.startsWith("CHANGE_ME") ||
    upper === "CHANGEME" ||
    upper.includes("PLACEHOLDER") ||
    upper === "INSERT_KEY_HERE" ||
    upper === "NULL" ||
    upper === "UNDEFINED"
  ) {
    return "PLACEHOLDER";
  }
  return "SET";
}

function readDotenvKeysSafely(filePath: string): Record<string, string> {
  try {
    const content = fs.readFileSync(filePath, "utf8");
    const stripped = content.replace(/^\uFEFF/, "");
    return dotenv.parse(stripped);
  } catch {
    return {};
  }
}

export function checkEnvironmentReadiness(options?: {
  projectRoot?: string;
  processEnv?: Record<string, string | undefined>;
}): EnvReadinessReport {
  const projectRoot = path.resolve(options?.projectRoot || process.cwd());
  const procEnv = options?.processEnv || process.env;

  const dotenvFilesFound: string[] = [];
  const parsedFiles: Record<string, Record<string, string>> = {};

  for (const rel of SUPPORTED_DOTENV_FILES) {
    const full = path.join(projectRoot, rel);
    if (fs.existsSync(full)) {
      dotenvFilesFound.push(rel);
      parsedFiles[rel] = readDotenvKeysSafely(full);
    }
  }

  const gitignorePath = path.join(projectRoot, ".gitignore");
  const gitignoreExists = fs.existsSync(gitignorePath);
  const gitignoreLines = gitignoreExists
    ? fs
        .readFileSync(gitignorePath, "utf8")
        .split(/\r?\n/)
        .map((l) => l.trim())
    : [];

  const vercelLinkFileFound = fs.existsSync(path.join(projectRoot, ".vercel", "project.json"));

  let setInProcess = 0;
  let setInDotenvOnly = 0;
  let placeholdersDetected = 0;
  let unsetEverywhereLocal = 0;

  const variables: EnvVarPresenceResult[] = ENV_VAR_DEFINITIONS.map((def) => {
    const procState = classifyPresence(procEnv[def.name]);
    const dotenvFiles: Record<string, PresenceState> = {};
    let bestDotenvState: PresenceState = "UNSET";

    for (const rel of dotenvFilesFound) {
      const state = classifyPresence(parsedFiles[rel]?.[def.name]);
      dotenvFiles[rel] = state;
      if (state === "SET") bestDotenvState = "SET";
      else if (state === "PLACEHOLDER" && bestDotenvState === "UNSET") bestDotenvState = "PLACEHOLDER";
    }

    const effectiveLocalState: PresenceState =
      procState === "SET"
        ? "SET"
        : bestDotenvState === "SET"
          ? "SET"
          : procState === "PLACEHOLDER" || bestDotenvState === "PLACEHOLDER"
            ? "PLACEHOLDER"
            : "UNSET";

    if (procState === "SET") setInProcess += 1;
    else if (bestDotenvState === "SET") setInDotenvOnly += 1;
    if (effectiveLocalState === "PLACEHOLDER") placeholdersDetected += 1;
    if (effectiveLocalState === "UNSET") unsetEverywhereLocal += 1;

    return {
      ...def,
      processEnv: procState,
      dotenvFiles,
      effectiveLocalState,
    };
  });

  return {
    checkedAt: new Date().toISOString(),
    projectRoot,
    nodeVersion: process.version,
    dotenvFilesFound,
    dotenvFilesChecked: [...SUPPORTED_DOTENV_FILES],
    vercel: {
      localLinkFileFound: vercelLinkFileFound,
      cloudSecretsVisibility: "NOT_VISIBLE_FROM_LOCAL_SCRIPT",
      note: vercelLinkFileFound
        ? "Local .vercel/project.json detected. Cloud environment variables stored in Vercel Dashboard are NOT visible to this offline script."
        : "No local .vercel/project.json detected. Cloud environment variables stored in Vercel or AI Studio Secrets are NOT visible to this offline script.",
    },
    gitignoreProtections: {
      fileExists: gitignoreExists,
      protectsDotEnv: gitignoreLines.some((l) => l === ".env*" || l === ".env" || l === ".env.local"),
      allowsEnvExample: gitignoreLines.includes("!.env.example"),
      protectsServiceAccounts: gitignoreLines.some((l) => l.includes("service-account")),
      protectsBackupsAndManifests:
        gitignoreLines.some((l) => l.includes("ogsbackup")) && gitignoreLines.some((l) => l.includes("rollback-manifest")),
      protectsTmp: gitignoreLines.includes(".tmp/"),
    },
    excludedDeprecatedVars: [...EXCLUDED_DEPRECATED_VARS],
    summary: {
      totalChecked: variables.length,
      setInProcess,
      setInDotenvOnly,
      placeholdersDetected,
      unsetEverywhereLocal,
    },
    variables,
  };
}

function formatHumanReport(report: EnvReadinessReport): string {
  const lines: string[] = [];
  lines.push("=== OGS Market Safe Environment Readiness Check (Read-Only, Zero Secret Values) ===");
  lines.push(`Node: ${report.nodeVersion}`);
  lines.push(
    `Local dotenv files found: ${report.dotenvFilesFound.length > 0 ? report.dotenvFilesFound.join(", ") : "none"}`,
  );
  lines.push(`Vercel local link: ${report.vercel.localLinkFileFound ? "FOUND" : "NOT FOUND"}`);
  lines.push(`Vercel cloud secrets: ${report.vercel.cloudSecretsVisibility} (${report.vercel.note})`);
  lines.push(
    `.gitignore protections: .env*=${report.gitignoreProtections.protectsDotEnv ? "OK" : "MISSING"}, !.env.example=${report.gitignoreProtections.allowsEnvExample ? "OK" : "MISSING"}, service-accounts=${report.gitignoreProtections.protectsServiceAccounts ? "OK" : "MISSING"}, backups/manifests=${report.gitignoreProtections.protectsBackupsAndManifests ? "OK" : "MISSING"}, .tmp/=${report.gitignoreProtections.protectsTmp ? "OK" : "MISSING"}`,
  );
  lines.push(`Deprecated/unneeded vars excluded: ${report.excludedDeprecatedVars.join(", ")}`);
  lines.push("");

  const groups: EnvGroup[] = ["flutterwave", "cjdropshipping", "ship24", "fedex", "firebase", "runtime", "security", "email"];
  for (const g of groups) {
    lines.push(`[${g.toUpperCase()}]`);
    for (const v of report.variables.filter((x) => x.group === g)) {
      const fileHits = Object.entries(v.dotenvFiles)
        .filter(([, st]) => st !== "UNSET")
        .map(([f, st]) => `${f}=${st}`);
      const fileText = fileHits.length > 0 ? fileHits.join(", ") : "none";
      lines.push(`  ${v.name}: process=${v.processEnv} | dotenv=[${fileText}] | local=${v.effectiveLocalState}`);
    }
    lines.push("");
  }

  lines.push(
    `Summary: ${report.summary.totalChecked} checked | process SET=${report.summary.setInProcess} | dotenv-only SET=${report.summary.setInDotenvOnly} | PLACEHOLDER=${report.summary.placeholdersDetected} | UNSET locally=${report.summary.unsetEverywhereLocal}`,
  );
  lines.push("Note: UNSET locally does NOT mean a variable is absent from Vercel, AI Studio Secrets, or another host's secret manager.");
  return lines.join("\n");
}

function isExecutedDirectly(): boolean {
  try {
    const thisFile = path.resolve(fileURLToPath(import.meta.url));
    const entry = process.argv[1] ? path.resolve(process.argv[1]) : "";
    return thisFile === entry;
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  const jsonFlag = process.argv.includes("--json");
  const report = checkEnvironmentReadiness();
  if (jsonFlag) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatHumanReport(report));
  }
}
