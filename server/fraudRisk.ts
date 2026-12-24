import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDurableFirestoreReady, loadDurableStoreSnapshot, registerDurableHydrator, scheduleDurableStoreSave } from "./firebaseDurable.ts";
import { isEphemeralTmpAllowed } from "./durableCoordinator.ts";
import { getAdminPaymentOverview } from "./payments.ts";
import { appendGovernanceAudit } from "./governance.ts";

export type RiskLevel = "low" | "medium" | "high" | "critical";
export type CaseCategory =
  | "payment"
  | "account_login"
  | "coupon_referral"
  | "digital_download"
  | "subscription"
  | "chargeback_dispute";
export type CaseStatus =
  | "open"
  | "under_review"
  | "escalated"
  | "resolved_legitimate"
  | "resolved_action_taken"
  | "dismissed_false_positive";

export interface RiskSignalReason {
  code: string;
  weight: number;
  detail: string;
  possibleFalsePositive: string;
}

export interface RiskAssessmentResult {
  score: number;
  level: RiskLevel;
  reasons: RiskSignalReason[];
  recommendedAction: string;
  automatedActionTaken: "none" | "step_up_auth_recommended" | "manual_review_queued";
  requiresAdminApprovalForPunitiveAction: true;
  protectedCharacteristicsUsed: false;
  evaluatedAt: string;
}

export interface InvestigationNote {
  id: string;
  author: string;
  note: string;
  createdAt: string;
}

export interface RiskInvestigationCase {
  id: string;
  category: CaseCategory;
  riskLevel: RiskLevel;
  riskScore: number;
  subjectRef: string; // e.g., txRef, orderRef, masked email
  summary: string;
  evidence: string[];
  possibleFalsePositives: string[];
  status: CaseStatus;
  notes: InvestigationNote[];
  finalDecision?: string;
  decidedBy?: string;
  decidedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerAppealRecord {
  id: string;
  userId: string;
  userEmailMasked: string;
  referenceCode: string;
  explanation: string;
  status: "submitted" | "under_review" | "upheld" | "restriction_lifted";
  adminResponse?: string;
  createdAt: string;
  updatedAt: string;
  reviewedBy?: string;
}

export interface FraudAlertChannelConfig {
  alertOnCriticalTransaction: boolean;
  alertOnAccountTakeover: boolean;
  alertOnRepeatedFailures: boolean;
  alertOnCouponAbuse: boolean;
  alertOnDigitalAbuse: boolean;
  alertOnSubscriptionAnomaly: boolean;
  verifiedDeliveryRequiredNote: string;
}

interface FraudRiskStore {
  cases: RiskInvestigationCase[];
  appeals: CustomerAppealRecord[];
  alertSettings: FraudAlertChannelConfig;
  recentAssessments: Array<{
    id: string;
    subjectRef: string;
    score: number;
    level: RiskLevel;
    reasonsCount: number;
    evaluatedAt: string;
  }>;
}

const STORE_FILE = path.join(os.tmpdir(), "ogs-market-fraud-risk-v1.json");

function maskEmail(email: string): string {
  const clean = String(email || "").trim();
  const at = clean.indexOf("@");
  if (at <= 1) return "***";
  return `${clean.slice(0, 2)}***${clean.slice(at)}`;
}

function defaultStore(): FraudRiskStore {
  return {
    cases: [],
    appeals: [],
    alertSettings: {
      alertOnCriticalTransaction: true,
      alertOnAccountTakeover: true,
      alertOnRepeatedFailures: true,
      alertOnCouponAbuse: true,
      alertOnDigitalAbuse: true,
      alertOnSubscriptionAnomaly: true,
      verifiedDeliveryRequiredNote:
        "Alerts are surfaced in the Super Admin dashboard immediately. External email/SMS delivery is never claimed as delivered unless confirmed by a configured provider.",
    },
    recentAssessments: [],
  };
}

function loadStore(): FraudRiskStore {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8")) as Partial<FraudRiskStore>;
      const fb = defaultStore();
      return {
        cases: Array.isArray(parsed.cases) ? parsed.cases : [],
        appeals: Array.isArray(parsed.appeals) ? parsed.appeals : [],
        alertSettings: parsed.alertSettings ? { ...fb.alertSettings, ...parsed.alertSettings } : fb.alertSettings,
        recentAssessments: Array.isArray(parsed.recentAssessments) ? parsed.recentAssessments : [],
      };
    }
  } catch {
    // clean fallback
  }
  return defaultStore();
}

const store: FraudRiskStore = loadStore();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<FraudRiskStore>>("fraud_risk_store");
  if (!snap || typeof snap !== "object") return;
  Object.assign(store, snap);
});

function saveStore() {
  try {
    if (store.cases.length > 500) store.cases = store.cases.slice(0, 500);
    if (store.appeals.length > 500) store.appeals = store.appeals.slice(0, 500);
    if (store.recentAssessments.length > 300) store.recentAssessments = store.recentAssessments.slice(0, 300);
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("fraud_risk_store", store);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[fraudRisk] Refusing ephemeral /tmp write in production because durable Firestore is not ready.");
      return;
    }
    fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), { mode: 0o600 });
  } catch {
    // Best-effort tmp storage only when FIREBASE_SERVICE_ACCOUNT_JSON is missing
  }
}

function scoreToLevel(score: number): RiskLevel {
  if (score >= 75) return "critical";
  if (score >= 50) return "high";
  if (score >= 25) return "medium";
  return "low";
}

function buildAssessment(
  subjectRef: string,
  reasons: RiskSignalReason[],
): RiskAssessmentResult {
  const rawScore = reasons.reduce((s, r) => s + r.weight, 0);
  const score = Math.min(100, Math.max(0, rawScore));
  const level = scoreToLevel(score);
  const evaluatedAt = new Date().toISOString();

  const recommendedAction =
    level === "critical"
      ? "Hold fulfilment pending manual Super Admin review. Consider step-up authentication if account takeover is suspected. Do NOT permanently suspend without admin approval."
      : level === "high"
        ? "Queue transaction/event for manual review and verify supporting evidence before releasing high-value fulfilment or refunds."
        : level === "medium"
          ? "Allow normal monitoring; request additional verification only if repeated anomalies occur."
          : "No intervention required. Continue standard server-side verification.";

  const automatedActionTaken: RiskAssessmentResult["automatedActionTaken"] =
    level === "critical"
      ? "manual_review_queued"
      : level === "high"
        ? "step_up_auth_recommended"
        : "none";

  store.recentAssessments.unshift({
    id: `ra_${crypto.randomBytes(4).toString("hex")}`,
    subjectRef: String(subjectRef || "unknown").slice(0, 80),
    score,
    level,
    reasonsCount: reasons.length,
    evaluatedAt,
  });
  saveStore();

  return {
    score,
    level,
    reasons,
    recommendedAction,
    automatedActionTaken,
    requiresAdminApprovalForPunitiveAction: true,
    protectedCharacteristicsUsed: false,
    evaluatedAt,
  };
}

/**
 * Transparent transaction risk assessment using strictly objective technical/behavioural signals.
 * NEVER accepts or scores nationality, ethnicity, religion, gender, or other protected characteristics.
 */
export function assessTransactionRisk(input: {
  subjectRef: string;
  txFrequencyLastHour?: number;
  failedAttemptsLastHour?: number;
  duplicateOrderPattern?: boolean;
  billingChangedRecently?: boolean;
  serverPaymentVerified: boolean;
  amountUsd: number;
  historicalAvgOrderUsd?: number;
  providerFraudFlag?: boolean;
  currencyMismatchDetected?: boolean;
}): RiskAssessmentResult {
  const reasons: RiskSignalReason[] = [];

  if (!input.serverPaymentVerified) {
    reasons.push({
      code: "UNVERIFIED_PAYMENT",
      weight: 40,
      detail: "Payment has not passed independent server-side provider verification.",
      possibleFalsePositive: "Provider webhook delay or temporary API outage; re-verify before assuming fraud.",
    });
  }
  if (input.currencyMismatchDetected) {
    reasons.push({
      code: "CURRENCY_MISMATCH",
      weight: 30,
      detail: "Submitted charge currency does not match verified quote/provider currency.",
      possibleFalsePositive: "Stale browser tab opened before switching currency.",
    });
  }
  if (input.duplicateOrderPattern) {
    reasons.push({
      code: "DUPLICATE_ORDER_PATTERN",
      weight: 28,
      detail: "Matching items, amount, or idempotency reference submitted repeatedly in a short window.",
      possibleFalsePositive: "Customer double-clicked checkout or retried after a dropped connection.",
    });
  }
  if ((input.failedAttemptsLastHour || 0) >= 3) {
    reasons.push({
      code: "REPEATED_PAYMENT_FAILURES",
      weight: Math.min(30, (input.failedAttemptsLastHour || 0) * 6),
      detail: `${input.failedAttemptsLastHour} failed payment attempts recorded in the past hour.`,
      possibleFalsePositive: "Card spending limit, 3DS timeout, or bank downtime.",
    });
  }
  if ((input.txFrequencyLastHour || 0) >= 5) {
    reasons.push({
      code: "HIGH_TX_VELOCITY",
      weight: 20,
      detail: `${input.txFrequencyLastHour} transactions attempted within 60 minutes.`,
      possibleFalsePositive: "Legitimate bulk buyer purchasing separate gifts or digital tools.",
    });
  }
  if (input.billingChangedRecently) {
    reasons.push({
      code: "RECENT_BILLING_CHANGE",
      weight: 12,
      detail: "Billing details changed shortly prior to checkout.",
      possibleFalsePositive: "Customer moved addresses or updated an expired card.",
    });
  }
  const avg = input.historicalAvgOrderUsd || 0;
  if (input.amountUsd >= 1000 && (avg === 0 || input.amountUsd >= avg * 4)) {
    reasons.push({
      code: "ABNORMAL_ORDER_AMOUNT",
      weight: 18,
      detail: `Transaction amount ($${input.amountUsd.toFixed(2)} USD) is significantly above baseline.`,
      possibleFalsePositive: "Legitimate high-value electronics or multi-seat order.",
    });
  }
  if (input.providerFraudFlag) {
    reasons.push({
      code: "PROVIDER_FRAUD_INDICATOR",
      weight: 45,
      detail: "Payment provider reported an elevated fraud or chargeback risk signal.",
      possibleFalsePositive: "Bank/issuer heuristic false positive during travel or new card use.",
    });
  }

  return buildAssessment(input.subjectRef, reasons);
}

export function detectCouponOrReferralAbuse(input: {
  subjectRef: string;
  isSelfReferral?: boolean;
  duplicateRewardAttempt?: boolean;
  singleUseAlreadyRedeemed?: boolean;
  stackingAttempt?: boolean;
  manipulatedDiscountDetected?: boolean;
  rapidSignupsFromSource?: number;
}): RiskAssessmentResult {
  const reasons: RiskSignalReason[] = [];
  if (input.isSelfReferral) {
    reasons.push({
      code: "SELF_REFERRAL",
      weight: 45,
      detail: "Referrer and referred account match overlapping ownership markers.",
      possibleFalsePositive: "Shared household or workplace email/device used by family members.",
    });
  }
  if (input.duplicateRewardAttempt) {
    reasons.push({
      code: "DUPLICATE_REFERRAL_REWARD",
      weight: 40,
      detail: "Attempted to claim a referral reward already credited for the same order/account.",
      possibleFalsePositive: "Client UI refresh or retry on network interruption.",
    });
  }
  if (input.singleUseAlreadyRedeemed) {
    reasons.push({
      code: "SINGLE_USE_COUPON_REPLAY",
      weight: 30,
      detail: "Single-use promo or loyalty voucher submitted after prior redemption.",
      possibleFalsePositive: "Customer forgot the voucher was already applied on an earlier order.",
    });
  }
  if (input.stackingAttempt) {
    reasons.push({
      code: "PROMO_STACKING_ATTEMPT",
      weight: 20,
      detail: "Attempted to combine incompatible discount codes.",
      possibleFalsePositive: "Customer testing which promo code gives the better discount.",
    });
  }
  if (input.manipulatedDiscountDetected) {
    reasons.push({
      code: "DISCOUNT_TAMPER_DETECTED",
      weight: 50,
      detail: "Client-submitted discount value did not match authoritative server calculation.",
      possibleFalsePositive: "Outdated cart cached before promotion expired.",
    });
  }
  if ((input.rapidSignupsFromSource || 0) >= 4) {
    reasons.push({
      code: "ABNORMAL_REGISTRATION_BURST",
      weight: 30,
      detail: `${input.rapidSignupsFromSource} registrations observed in a tight window.`,
      possibleFalsePositive: "Office team or classroom onboarding together.",
    });
  }
  return buildAssessment(input.subjectRef, reasons);
}

export function detectDigitalDownloadAnomaly(input: {
  subjectRef: string;
  downloadsLastHour?: number;
  linkGenerationsLastHour?: number;
  expiredLinkAttempts?: number;
  failedDownloadsLastHour?: number;
}): RiskAssessmentResult {
  const reasons: RiskSignalReason[] = [];
  if ((input.downloadsLastHour || 0) >= 15) {
    reasons.push({
      code: "HIGH_DOWNLOAD_FREQUENCY",
      weight: 30,
      detail: `${input.downloadsLastHour} downloads attempted within one hour.`,
      possibleFalsePositive: "Slow connection causing repeated manual retries.",
    });
  }
  if ((input.linkGenerationsLastHour || 0) >= 10) {
    reasons.push({
      code: "EXCESSIVE_LINK_GENERATION",
      weight: 25,
      detail: `${input.linkGenerationsLastHour} signed download links generated in one hour.`,
      possibleFalsePositive: "Browser session refreshing or download manager probes.",
    });
  }
  if ((input.expiredLinkAttempts || 0) >= 5) {
    reasons.push({
      code: "EXPIRED_LINK_REUSE",
      weight: 25,
      detail: `${input.expiredLinkAttempts} attempts made with expired download tokens.`,
      possibleFalsePositive: "Customer bookmarked an old download email link.",
    });
  }
  if ((input.failedDownloadsLastHour || 0) >= 6) {
    reasons.push({
      code: "EXCESSIVE_FAILED_DOWNLOADS",
      weight: 20,
      detail: `${input.failedDownloadsLastHour} failed download requests in one hour.`,
      possibleFalsePositive: "Firewall, antivirus, or mobile storage interruption.",
    });
  }
  return buildAssessment(input.subjectRef, reasons);
}

export function detectSubscriptionAnomaly(input: {
  subjectRef: string;
  repeatedActivationAttempts?: number;
  duplicateSupplierRequest?: boolean;
  unverifiedPayment?: boolean;
  rapidCancelReactivateCount?: number;
}): RiskAssessmentResult {
  const reasons: RiskSignalReason[] = [];
  if (input.unverifiedPayment) {
    reasons.push({
      code: "SUB_UNVERIFIED_PAYMENT",
      weight: 50,
      detail: "Subscription activation requested without verified server-side payment.",
      possibleFalsePositive: "Webhook still in transit; queue safely instead of activating.",
    });
  }
  if (input.duplicateSupplierRequest) {
    reasons.push({
      code: "SUB_DUPLICATE_SUPPLIER_REQUEST",
      weight: 35,
      detail: "Duplicate supplier activation call detected for the same order reference.",
      possibleFalsePositive: "Retry triggered after a transient supplier API timeout.",
    });
  }
  if ((input.repeatedActivationAttempts || 0) >= 3) {
    reasons.push({
      code: "SUB_REPEATED_ACTIVATION",
      weight: 25,
      detail: `${input.repeatedActivationAttempts} activation attempts logged for one subscription.`,
      possibleFalsePositive: "Customer clicking refresh while waiting for partner confirmation.",
    });
  }
  if ((input.rapidCancelReactivateCount || 0) >= 3) {
    reasons.push({
      code: "SUB_CANCEL_REACTIVATE_LOOP",
      weight: 20,
      detail: "Repeated cancellation and reactivation cycles detected.",
      possibleFalsePositive: "Customer switching between plan tiers or updating billing details.",
    });
  }
  return buildAssessment(input.subjectRef, reasons);
}

export function detectAccountActivityAnomaly(input: {
  subjectRef: string;
  failedLoginsLastHour?: number;
  passwordResetBurst?: number;
  trustedDeviceChangesLastDay?: number;
  suspiciousSessionRevocations?: number;
}): RiskAssessmentResult {
  const reasons: RiskSignalReason[] = [];
  if ((input.failedLoginsLastHour || 0) >= 5) {
    reasons.push({
      code: "REPEATED_FAILED_LOGINS",
      weight: 30,
      detail: `${input.failedLoginsLastHour} failed login attempts in the past hour.`,
      possibleFalsePositive: "Forgotten password or autofill typo.",
    });
  }
  if ((input.passwordResetBurst || 0) >= 3) {
    reasons.push({
      code: "PASSWORD_RESET_BURST",
      weight: 25,
      detail: `${input.passwordResetBurst} password recovery emails requested in a short window.`,
      possibleFalsePositive: "Delayed email delivery causing customer to resend.",
    });
  }
  if ((input.trustedDeviceChangesLastDay || 0) >= 3) {
    reasons.push({
      code: "DEVICE_CHURN",
      weight: 25,
      detail: `${input.trustedDeviceChangesLastDay} trusted-device changes within 24 hours.`,
      possibleFalsePositive: "Customer signing in across phone, tablet, and work laptop (browser fingerprints alone are never proof of identity).",
    });
  }
  if ((input.suspiciousSessionRevocations || 0) >= 2) {
    reasons.push({
      code: "SESSION_REVOCATIONS",
      weight: 25,
      detail: "Multiple security-triggered session revocations recorded.",
      possibleFalsePositive: "Manual sign-out across devices by the customer.",
    });
  }
  return buildAssessment(input.subjectRef, reasons);
}

export function openRiskInvestigationCase(
  input: {
    category: CaseCategory;
    riskLevel: RiskLevel;
    riskScore: number;
    subjectRef: string;
    summary: string;
    evidence: string[];
    possibleFalsePositives?: string[];
  },
  actorEmail: string,
) {
  const now = new Date().toISOString();
  const c: RiskInvestigationCase = {
    id: `frd_${crypto.randomBytes(4).toString("hex")}`,
    category: input.category,
    riskLevel: input.riskLevel,
    riskScore: Math.max(0, Math.min(100, Number(input.riskScore) || 0)),
    subjectRef: String(input.subjectRef || "").trim().slice(0, 100),
    summary: String(input.summary || "").trim().slice(0, 300),
    evidence: Array.isArray(input.evidence) ? input.evidence.map((e) => String(e).slice(0, 240)).slice(0, 15) : [],
    possibleFalsePositives: Array.isArray(input.possibleFalsePositives)
      ? input.possibleFalsePositives.map((e) => String(e).slice(0, 240)).slice(0, 10)
      : ["Signal may reflect legitimate customer retry, shared household network, or bank outage."],
    status: "open",
    notes: [],
    createdAt: now,
    updatedAt: now,
  };
  store.cases.unshift(c);
  saveStore();
  appendGovernanceAudit({
    actor: actorEmail,
    action: "fraud_case_opened",
    affectedRecord: c.id,
    result: "success",
    detail: `Opened ${c.riskLevel} ${c.category} case for ${c.subjectRef}`,
  });
  return { ok: true as const, case: c };
}

export function updateRiskInvestigationCase(
  caseId: string,
  input: {
    status?: CaseStatus;
    note?: string;
    finalDecision?: string;
  },
  adminEmail: string,
) {
  const c = store.cases.find((x) => x.id === caseId);
  if (!c) return { ok: false as const, statusCode: 404, error: "Investigation case not found." };
  const now = new Date().toISOString();
  if (input.status) c.status = input.status;
  if (input.note && input.note.trim()) {
    c.notes.push({
      id: `note_${crypto.randomBytes(3).toString("hex")}`,
      author: adminEmail,
      note: input.note.trim().slice(0, 600),
      createdAt: now,
    });
  }
  if (input.finalDecision && input.finalDecision.trim()) {
    c.finalDecision = input.finalDecision.trim().slice(0, 400);
    c.decidedBy = adminEmail;
    c.decidedAt = now;
  }
  c.updatedAt = now;
  saveStore();
  appendGovernanceAudit({
    actor: adminEmail,
    action: "fraud_case_updated",
    affectedRecord: c.id,
    result: "success",
    detail: `Case ${c.id} -> status=${c.status}${c.finalDecision ? ` decision="${c.finalDecision.slice(0, 60)}"` : ""}`,
  });
  return { ok: true as const, case: c };
}

export function submitCustomerRiskAppeal(params: {
  userId: string;
  email: string;
  referenceCode: string;
  explanation: string;
}) {
  const explanation = String(params.explanation || "").trim();
  if (explanation.length < 15) {
    return { ok: false as const, statusCode: 400, error: "Please provide at least 15 characters explaining your appeal." };
  }
  const now = new Date().toISOString();
  const appeal: CustomerAppealRecord = {
    id: `apl_${crypto.randomBytes(4).toString("hex")}`,
    userId: params.userId,
    userEmailMasked: maskEmail(params.email),
    referenceCode: String(params.referenceCode || "GENERAL").trim().slice(0, 60),
    explanation: explanation.slice(0, 1000),
    status: "submitted",
    createdAt: now,
    updatedAt: now,
  };
  store.appeals.unshift(appeal);
  saveStore();
  appendGovernanceAudit({
    actor: maskEmail(params.email),
    action: "risk_appeal_submitted",
    affectedRecord: appeal.id,
    result: "success",
    detail: `Customer submitted review appeal for ref ${appeal.referenceCode}`,
  });
  return { ok: true as const, appeal };
}

export function resolveCustomerRiskAppeal(
  appealId: string,
  input: { status: CustomerAppealRecord["status"]; adminResponse?: string },
  adminEmail: string,
) {
  const appeal = store.appeals.find((a) => a.id === appealId);
  if (!appeal) return { ok: false as const, statusCode: 404, error: "Appeal not found." };
  appeal.status = input.status;
  appeal.adminResponse = String(input.adminResponse || "").trim().slice(0, 600);
  appeal.reviewedBy = adminEmail;
  appeal.updatedAt = new Date().toISOString();
  saveStore();
  appendGovernanceAudit({
    actor: adminEmail,
    action: "risk_appeal_resolved",
    affectedRecord: appeal.id,
    result: "success",
    detail: `Appeal ${appeal.id} -> ${appeal.status}`,
  });
  return { ok: true as const, appeal };
}

export function generateFraudAssistantBrief() {
  const pay = getAdminPaymentOverview();
  const openCases = store.cases.filter((c) => c.status === "open" || c.status === "under_review" || c.status === "escalated");
  const openAppeals = store.appeals.filter((a) => a.status === "submitted" || a.status === "under_review");
  const openDisputes = pay.disputes.filter((d) => d.status === "open" || d.status === "under_review");

  const facts: string[] = [
    `Open or active risk investigation cases: ${openCases.length}.`,
    `Open payment disputes / chargebacks recorded: ${openDisputes.length}.`,
    `Failed payment transactions recorded in ledger: ${pay.stats.failed || 0}.`,
    `Pending customer review appeals: ${openAppeals.length}.`,
  ];
  const falsePositiveReminders: string[] = [
    "Repeated payment failures often reflect bank downtime, card limits, or 3DS timeouts rather than malicious intent.",
    "Shared household/office networks and browser refreshes can trigger duplicate or referral-overlap indicators.",
    "Browser device hints are not definitive proof of identity.",
  ];
  const recommendations: string[] = openCases.length + openDisputes.length === 0
    ? ["No unresolved fraud cases or disputes require manual intervention right now."]
    : [
        "Review open disputes and investigation cases with supporting server payment logs before issuing refunds or suspensions.",
        "Always require explicit Super Admin approval for refunds, manual adjustments, or permanent account restrictions.",
      ];

  return {
    generatedAt: new Date().toISOString(),
    groundedNotice:
      "Read-only summary built strictly from recorded ledger data. Unverified risk signals are never presented as confirmed fraud or crimes.",
    facts,
    falsePositiveReminders,
    recommendations,
  };
}

export function getFraudRiskOverview() {
  const pay = getAdminPaymentOverview();
  return {
    metrics: {
      sourceNote: "All metrics come strictly from live recorded payment, dispute, case, and appeal stores. Zero synthetic fraud alerts are generated.",
      openCasesCount: store.cases.filter((c) => c.status === "open" || c.status === "under_review" || c.status === "escalated").length,
      totalCasesCount: store.cases.length,
      openDisputesCount: pay.disputes.filter((d) => d.status === "open" || d.status === "under_review").length,
      failedPaymentsCount: pay.stats.failed || 0,
      openAppealsCount: store.appeals.filter((a) => a.status === "submitted" || a.status === "under_review").length,
      assessmentsRunCount: store.recentAssessments.length,
    },
    cases: store.cases.slice(0, 60),
    appeals: store.appeals.slice(0, 40),
    disputes: pay.disputes.slice(0, 40),
    recentAssessments: store.recentAssessments.slice(0, 25),
    alertSettings: store.alertSettings,
    governanceControls: {
      requiresAdminApproval: [
        "Issuing refunds",
        "Permanent account suspension",
        "Manual transaction adjustments",
        "Releasing held funds",
        "Significant customer activity blocks",
      ],
      narrowAutomatedSafeguards: [
        "Rate limiting on auth/PIN/API endpoints",
        "Additional authentication step-up recommendation on high-confidence takeover signals",
        "Revoking a compromised session with immediate admin notification & audit entry",
      ],
      excludedCharacteristics: [
        "Nationality",
        "Ethnicity",
        "Religion",
        "Gender",
        "Other protected personal characteristics",
      ],
    },
    assistantBrief: generateFraudAssistantBrief(),
  };
}
