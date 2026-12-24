import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getDurableBackendStatus, isDurableFirestoreReady, loadDurableStoreSnapshot, registerDurableHydrator, scheduleDurableStoreSave } from "./firebaseDurable.ts";
import { isEphemeralTmpAllowed } from "./durableCoordinator.ts";
import { evaluateProviders, getPaymentEnvironmentMode, getPaymentMerchantReadinessReport } from "./payments.ts";
import { getEmailServiceStatus } from "./email.ts";
import { getSupportChannelStatus } from "./supportCrm.ts";
import { getPushProviderStatus } from "./pushNotifications.ts";
import { getSupplierHealthSummary } from "./suppliers.ts";
import { getSubscriptionHealthSummary } from "./subscriptions.ts";
import { getDigitalHealthSummary } from "./digital.ts";
import { getInfrastructureOverview } from "./infrastructure.ts";
import { appendGovernanceAudit, verifyGovernanceAuditChain } from "./governance.ts";

export type DeploymentEnvironment = "development" | "staging" | "production";
export type LaunchMode = "admin_only" | "restricted_beta" | "limited_public" | "full_public";

export interface LaunchFeatureFlags {
  checkoutEnabled: boolean;
  digitalPurchasesEnabled: boolean;
  subscriptionPurchasesEnabled: boolean;
  liveChatEnabled: boolean;
  newsletterEnabled: boolean;
  customerReviewsEnabled: boolean;
}

export interface LaunchControlState {
  mode: LaunchMode;
  betaAllowlistEmails: string[];
  publicBannerMessage: string;
  flags: LaunchFeatureFlags;
  updatedAt: string;
  updatedBy: string;
}

const STORE_FILE = path.join(os.tmpdir(), "ogs-market-launch-control-v1.json");

function defaultState(): LaunchControlState {
  return {
    mode: "restricted_beta",
    betaAllowlistEmails: [],
    publicBannerMessage: "OGS Market is currently running in controlled launch preview mode. Live payments remain disabled until owner approval.",
    flags: {
      checkoutEnabled: true,
      digitalPurchasesEnabled: true,
      subscriptionPurchasesEnabled: true,
      liveChatEnabled: true,
      newsletterEnabled: true,
      customerReviewsEnabled: true,
    },
    updatedAt: new Date().toISOString(),
    updatedBy: "system_init",
  };
}

function loadState(): LaunchControlState {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8")) as Partial<LaunchControlState>;
      const fb = defaultState();
      const validModes: LaunchMode[] = ["admin_only", "restricted_beta", "limited_public", "full_public"];
      const mode: LaunchMode = parsed.mode && validModes.includes(parsed.mode) ? parsed.mode : fb.mode;
      return {
        mode,
        betaAllowlistEmails: Array.isArray(parsed.betaAllowlistEmails)
          ? parsed.betaAllowlistEmails.map((e) => String(e).trim().toLowerCase()).filter((e) => e.includes("@"))
          : [],
        publicBannerMessage: typeof parsed.publicBannerMessage === "string"
          ? parsed.publicBannerMessage.slice(0, 320)
          : fb.publicBannerMessage,
        flags: {
          checkoutEnabled: typeof parsed.flags?.checkoutEnabled === "boolean" ? parsed.flags.checkoutEnabled : fb.flags.checkoutEnabled,
          digitalPurchasesEnabled: typeof parsed.flags?.digitalPurchasesEnabled === "boolean" ? parsed.flags.digitalPurchasesEnabled : fb.flags.digitalPurchasesEnabled,
          subscriptionPurchasesEnabled: typeof parsed.flags?.subscriptionPurchasesEnabled === "boolean" ? parsed.flags.subscriptionPurchasesEnabled : fb.flags.subscriptionPurchasesEnabled,
          liveChatEnabled: typeof parsed.flags?.liveChatEnabled === "boolean" ? parsed.flags.liveChatEnabled : fb.flags.liveChatEnabled,
          newsletterEnabled: typeof parsed.flags?.newsletterEnabled === "boolean" ? parsed.flags.newsletterEnabled : fb.flags.newsletterEnabled,
          customerReviewsEnabled: typeof parsed.flags?.customerReviewsEnabled === "boolean" ? parsed.flags.customerReviewsEnabled : fb.flags.customerReviewsEnabled,
        },
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : fb.updatedAt,
        updatedBy: typeof parsed.updatedBy === "string" ? parsed.updatedBy : fb.updatedBy,
      };
    }
  } catch {
    // Fallback to safe controlled default
  }
  return defaultState();
}

const launchState: LaunchControlState = loadState();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<LaunchControlState>>("launch_readiness_store");
  if (!snap || typeof snap !== "object") return;
  Object.assign(launchState, snap);
});

function saveState() {
  try {
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("launch_readiness_store", launchState);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[launchReadiness] Refusing ephemeral /tmp write in production because durable Firestore is not ready.");
      return;
    }
    fs.writeFileSync(STORE_FILE, JSON.stringify(launchState, null, 2), { mode: 0o600 });
  } catch {
    // Best-effort tmp persistence only when FIREBASE_SERVICE_ACCOUNT_JSON is missing
  }
}

export function resolveDeploymentEnvironment(): DeploymentEnvironment {
  const explicit = (process.env.APP_ENV || process.env.DEPLOY_ENV || "").trim().toLowerCase();
  if (explicit === "production" || explicit === "prod") return "production";
  if (explicit === "staging" || explicit === "preview") return "staging";
  if (process.env.NODE_ENV === "production") return "production";
  return "development";
}

function envState(name: string): "configured" | "placeholder" | "missing" {
  const raw = (process.env[name] || "").trim();
  if (!raw) return "missing";
  if (raw.startsWith("MY_")) return "placeholder";
  return "configured";
}

function detectEnvironmentMixingRisks(): string[] {
  const warnings: string[] = [];
  const paymentMode = getPaymentEnvironmentMode();
  const flwPub = (process.env.FLW_PUBLIC_KEY || "").trim();
  const flw = (process.env.FLW_SECRET_KEY || "").trim();

  if (paymentMode === "test") {
    if (flwPub && !flwPub.startsWith("MY_") && !flwPub.startsWith("FLWPUBK_TEST")) {
      warnings.push("FLW_PUBLIC_KEY does not match the expected test prefix (FLWPUBK_TEST) while payment mode is test.");
    }
    if (flw && !flw.startsWith("MY_") && !flw.startsWith("FLWSECK_TEST")) {
      warnings.push("FLW_SECRET_KEY does not match the expected test prefix (FLWSECK_TEST) while payment mode is test.");
    }
  }
  const emailFrom = (process.env.EMAIL_FROM || "").trim().toLowerCase();
  if (emailFrom.includes("onboarding@resend.dev") && resolveDeploymentEnvironment() === "production") {
    warnings.push("EMAIL_FROM still uses Resend's sandbox sender (onboarding@resend.dev); verify a custom sender domain before production email.");
  }
  const appUrl = (process.env.CANONICAL_URL || process.env.APP_URL || "").trim();
  if (appUrl && !appUrl.startsWith("https://") && resolveDeploymentEnvironment() === "production") {
    warnings.push("CANONICAL_URL/APP_URL is not HTTPS in production mode.");
  }
  return warnings;
}

export function getPublicLaunchStatus() {
  // Never expose betaAllowlistEmails, env vars, or internal security checks publicly
  return {
    environment: resolveDeploymentEnvironment(),
    mode: launchState.mode,
    paymentMode: getPaymentEnvironmentMode(),
    bannerMessage: launchState.mode === "full_public" ? "" : launchState.publicBannerMessage,
    flags: { ...launchState.flags },
    updatedAt: launchState.updatedAt,
  };
}

export function isLaunchModeCheckoutAllowed(params: {
  customerEmail: string;
  isVerifiedAdmin: boolean;
  divisions: string[];
}): { allowed: true } | { allowed: false; code: string; message: string } {
  const email = String(params.customerEmail || "").trim().toLowerCase();

  if (launchState.mode === "admin_only" && !params.isVerifiedAdmin) {
    return {
      allowed: false,
      code: "LAUNCH_MODE_ADMIN_ONLY",
      message: "OGS Market is temporarily in private administrator testing mode. Checkout is currently closed to customers.",
    };
  }

  if (launchState.mode === "restricted_beta" && !params.isVerifiedAdmin) {
    if (launchState.betaAllowlistEmails.length > 0 && !launchState.betaAllowlistEmails.includes(email)) {
      return {
        allowed: false,
        code: "LAUNCH_MODE_BETA_RESTRICTED",
        message: "Checkout is currently limited to invited beta testers during controlled launch validation.",
      };
    }
  }

  if (!launchState.flags.checkoutEnabled && !params.isVerifiedAdmin) {
    return {
      allowed: false,
      code: "FEATURE_CHECKOUT_DISABLED",
      message: "Checkout is temporarily unavailable while we complete scheduled launch checks. Please try again shortly.",
    };
  }

  if (params.divisions.includes("digital") && !launchState.flags.digitalPurchasesEnabled && !params.isVerifiedAdmin) {
    return {
      allowed: false,
      code: "FEATURE_DIGITAL_DISABLED",
      message: "Digital product purchases are temporarily paused by the store owner.",
    };
  }

  if (params.divisions.includes("subscription") && !launchState.flags.subscriptionPurchasesEnabled && !params.isVerifiedAdmin) {
    return {
      allowed: false,
      code: "FEATURE_SUBSCRIPTIONS_DISABLED",
      message: "Subscription orders are temporarily paused by the store owner.",
    };
  }

  return { allowed: true };
}

export function updateLaunchControl(
  input: {
    mode?: LaunchMode;
    betaAllowlistEmails?: string[];
    publicBannerMessage?: string;
    flags?: Partial<LaunchFeatureFlags>;
    explicitConfirmation?: boolean;
  },
  adminEmail: string,
) {
  const validModes: LaunchMode[] = ["admin_only", "restricted_beta", "limited_public", "full_public"];
  if (input.mode && !validModes.includes(input.mode)) {
    return { ok: false as const, statusCode: 400, error: "Invalid launch mode." };
  }
  if (input.mode === "full_public" && input.explicitConfirmation !== true) {
    return {
      ok: false as const,
      statusCode: 400,
      error: "Explicit owner confirmation is required before switching to full_public launch mode.",
    };
  }

  const beforeMode = launchState.mode;
  if (input.mode) launchState.mode = input.mode;
  if (Array.isArray(input.betaAllowlistEmails)) {
    launchState.betaAllowlistEmails = Array.from(
      new Set(
        input.betaAllowlistEmails
          .map((e) => String(e || "").trim().toLowerCase())
          .filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)),
      ),
    ).slice(0, 200);
  }
  if (typeof input.publicBannerMessage === "string") {
    launchState.publicBannerMessage = input.publicBannerMessage.trim().slice(0, 320);
  }
  if (input.flags && typeof input.flags === "object") {
    for (const key of Object.keys(launchState.flags) as (keyof LaunchFeatureFlags)[]) {
      if (typeof input.flags[key] === "boolean") {
        launchState.flags[key] = input.flags[key] as boolean;
      }
    }
  }
  launchState.updatedAt = new Date().toISOString();
  launchState.updatedBy = adminEmail;
  saveState();

  appendGovernanceAudit({
    actor: adminEmail,
    action: "launch_control_updated",
    affectedRecord: "launch-control",
    result: "success",
    detail: `mode:${beforeMode}->${launchState.mode} | checkout:${launchState.flags.checkoutEnabled} digital:${launchState.flags.digitalPurchasesEnabled} subs:${launchState.flags.subscriptionPurchasesEnabled}`,
  });

  return { ok: true as const, launchControl: { ...launchState, flags: { ...launchState.flags } } };
}

export function getProductionReadinessOverview() {
  const env = resolveDeploymentEnvironment();
  const paymentMode = getPaymentEnvironmentMode();
  const providers = evaluateProviders();
  const email = getEmailServiceStatus();
  const supportChannels = getSupportChannelStatus();
  const push = getPushProviderStatus();
  const suppliers = getSupplierHealthSummary();
  const subscriptions = getSubscriptionHealthSummary();
  const digital = getDigitalHealthSummary();
  const infra = getInfrastructureOverview();
  const auditChain = verifyGovernanceAuditChain();
  const mixingWarnings = detectEnvironmentMixingRisks();

  // Boolean/status-only environment variable presence check (ZERO secret values ever returned)
  const requiredSecrets = [
    { name: "APP_ENV", group: "environment", status: envState("APP_ENV"), requiredForLive: true },
    { name: "CANONICAL_URL", group: "domain", status: envState("CANONICAL_URL"), requiredForLive: true },
    { name: "ALLOWED_CORS_ORIGINS", group: "security", status: envState("ALLOWED_CORS_ORIGINS"), requiredForLive: true },
    { name: "SUPER_ADMIN_EMAIL", group: "auth", status: envState("SUPER_ADMIN_EMAIL"), requiredForLive: true },
    { name: "ADMIN_PIN_PEPPER", group: "security", status: envState("ADMIN_PIN_PEPPER"), requiredForLive: true },
    { name: "ADMIN_SECURITY_SECRET", group: "security", status: envState("ADMIN_SECURITY_SECRET"), requiredForLive: true },
    { name: "CUSTOMER_PIN_PEPPER", group: "security", status: envState("CUSTOMER_PIN_PEPPER"), requiredForLive: true },
    { name: "GEMINI_API_KEY", group: "ai", status: envState("GEMINI_API_KEY"), requiredForLive: false },
    { name: "PAYMENT_MODE", group: "payments", status: envState("PAYMENT_MODE"), requiredForLive: true },
    { name: "FLW_PUBLIC_KEY", group: "payments", status: envState("FLW_PUBLIC_KEY"), requiredForLive: true },
    { name: "FLW_SECRET_KEY", group: "payments", status: envState("FLW_SECRET_KEY"), requiredForLive: true },
    { name: "FLW_SECRET_HASH", group: "payments", status: envState("FLW_SECRET_HASH"), requiredForLive: true },
    { name: "FLW_ENCRYPTION_KEY", group: "payments", status: envState("FLW_ENCRYPTION_KEY"), requiredForLive: false },
    { name: "DIGITAL_DOWNLOAD_SIGNING_SECRET", group: "digital", status: envState("DIGITAL_DOWNLOAD_SIGNING_SECRET"), requiredForLive: true },
    { name: "RESEND_API_KEY", group: "email", status: envState("RESEND_API_KEY"), requiredForLive: true },
    { name: "EMAIL_FROM", group: "email", status: envState("EMAIL_FROM"), requiredForLive: true },
    { name: "SUBSCRIPTION_SUPPLIER_PARTNER_KEY", group: "suppliers", status: envState("SUBSCRIPTION_SUPPLIER_PARTNER_KEY"), requiredForLive: false },
    { name: "SUBSCRIPTION_WEBHOOK_SECRET", group: "suppliers", status: envState("SUBSCRIPTION_WEBHOOK_SECRET"), requiredForLive: false },
    { name: "WHATSAPP_API_TOKEN", group: "support", status: envState("WHATSAPP_API_TOKEN"), requiredForLive: false },
    { name: "WHATSAPP_APP_SECRET", group: "support", status: envState("WHATSAPP_APP_SECRET"), requiredForLive: false },
    { name: "SUPPORT_INBOUND_WEBHOOK_SECRET", group: "support", status: envState("SUPPORT_INBOUND_WEBHOOK_SECRET"), requiredForLive: false },
    { name: "VAPID_PUBLIC_KEY", group: "push", status: envState("VAPID_PUBLIC_KEY"), requiredForLive: false },
    { name: "VAPID_PRIVATE_KEY", group: "push", status: envState("VAPID_PRIVATE_KEY"), requiredForLive: false },
    { name: "PUSH_SUB_ENC_KEY", group: "push", status: envState("PUSH_SUB_ENC_KEY"), requiredForLive: false },
    { name: "VITE_FIREBASE_APP_CHECK_SITE_KEY", group: "firebase", status: envState("VITE_FIREBASE_APP_CHECK_SITE_KEY"), requiredForLive: false },
  ];

  const missingRequiredLive = requiredSecrets.filter((s) => s.requiredForLive && s.status !== "configured");
  const canonicalUrl = (process.env.CANONICAL_URL || process.env.APP_URL || "").trim();
  const isHttpsCanonical = canonicalUrl.startsWith("https://");

  const durableStatus = getDurableBackendStatus();
  const criticalBlockers: string[] = [];
  if (!durableStatus.configured) {
    criticalBlockers.push(
      `Durable ledger: BLOCKED — ${durableStatus.reason} Add FIREBASE_SERVICE_ACCOUNT_JSON to server secrets before live customer traffic.`,
    );
  }
  criticalBlockers.push(
    "Hardened firestore.rules (locking client order updates to cancellation requests only) is prepared locally and awaits manual owner deployment before live-money launch.",
  );
  if (missingRequiredLive.length > 0) {
    criticalBlockers.push(`${missingRequiredLive.length} required production environment variable(s) are unset or placeholders.`);
  }
  if (suppliers.liveConnectedCount === 0) {
    criticalBlockers.push("Zero live physical-product supplier APIs are connected (sandbox adapters only).");
  }
  if (subscriptions.liveSupplierCount === 0) {
    criticalBlockers.push("Zero live commercial subscription supplier APIs are connected.");
  }
  if (!email.configured) {
    criticalBlockers.push("Transactional email provider (RESEND_API_KEY) is not configured.");
  }

  const paymentReadiness = getPaymentMerchantReadinessReport();
  if (paymentReadiness.overallStatus !== "ready_for_live") {
    criticalBlockers.push("Payment merchant & currency live readiness is BLOCKED (test mode active; unverified merchant/currencies).");
  }

  return {
    ok: true,
    environment: env,
    paymentMode,
    livePaymentsEnabled: false,
    paymentReadiness,
    canonicalDomain: {
      configured: Boolean(canonicalUrl),
      https: isHttpsCanonical,
      customDomainConnected: false,
      note: "Verify custom DNS records, SSL certificate, Firebase Authorized Domains, and payment webhook URLs before public cutover.",
    },
    mixingWarnings,
    launchControl: { ...launchState, flags: { ...launchState.flags } },
    deploymentFiles: infra.deploymentReadiness,
    auditChainIntact: auditChain.intact,
    providers: providers.map((p) => ({
      id: p.id,
      name: p.name,
      priority: p.priority,
      nigeriaBusinessEligible: p.nigeriaBusinessEligible,
      credentialsConfigured: p.credentialsConfigured,
      liveModeAllowed: p.liveModeAllowed,
      supportedTransactionCurrencies: p.supportedTransactionCurrencies,
      settlementCurrencies: p.settlementCurrencies,
      status: p.status,
    })),
    services: {
      email: { configured: email.configured, provider: email.provider, fromAddress: email.fromAddress },
      whatsapp: { status: supportChannels.whatsapp.status },
      supportEmailInbound: { status: supportChannels.email.status },
      webPush: { configured: push.configured },
      physicalSuppliers: {
        liveConnectedCount: suppliers.liveConnectedCount,
        sandboxConnectedCount: suppliers.sandboxConnectedCount,
        failedOrderCount: suppliers.failedOrderCount,
      },
      subscriptionSuppliers: {
        liveSupplierCount: subscriptions.liveSupplierCount,
        sandboxSupplierCount: subscriptions.sandboxSupplierCount,
        singleApiKeyConfigured: subscriptions.singleApiKeyConfigured,
      },
      digitalVault: {
        publishedCount: digital.publishedCount,
        summary: digital.summaryLine,
      },
    },
    envChecklist: requiredSecrets,
    missingRequiredLiveCount: missingRequiredLive.length,
    criticalBlockers,
    incidentPlaybook: [
      { step: 1, action: "Detect", detail: "Monitor /api/health, Infrastructure alerts, 5xx spikes, and Fraud/Risk queue." },
      { step: 2, action: "Assess Impact", detail: "Determine affected subsystem and verify SHA-256 governance audit chain." },
      { step: 3, action: "Protect Data", detail: "Revoke compromised sessions, rotate secrets in host secret manager, keep storage default-deny." },
      { step: 4, action: "Contain Safely", detail: "Enable orders_paused or switch launch mode to admin_only; disable impacted feature flags." },
      { step: 5, action: "Restore", detail: "Verify fix in staging with npx tsx scripts/qa-regression.ts before staged re-opening." },
      { step: 6, action: "Record", detail: "Document timeline, affected orders, notifications, and preventive actions in audit logs." },
    ],
    readyForControlledPublicLaunch: false,
    controlledLaunchAssessment:
      "Ready for private admin / invited beta staging only. Do NOT switch to live payments or open to unrestricted public customers until critical blockers are resolved.",
  };
}
