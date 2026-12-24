import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDurableFirestoreReady, loadDurableStoreSnapshot, registerDurableHydrator, scheduleDurableStoreSave } from "./firebaseDurable.ts";
import { isEphemeralTmpAllowed } from "./durableCoordinator.ts";
import { getAdminPaymentOverview, getPaymentEnvironmentMode } from "./payments.ts";
import { getSupplierHealthSummary } from "./suppliers.ts";
import { getDigitalHealthSummary } from "./digital.ts";
import { getSubscriptionHealthSummary } from "./subscriptions.ts";
import { getAdminSupportOverview } from "./supportCrm.ts";
import { getEmailServiceStatus } from "./email.ts";
import { getInfrastructureOverview } from "./infrastructure.ts";
import { getFraudRiskOverview } from "./fraudRisk.ts";
import { appendGovernanceAudit } from "./governance.ts";
import {
  getPublicLaunchStatus,
  updateLaunchControl,
  type LaunchFeatureFlags,
} from "./launchReadiness.ts";

export type BetaAccessRule = "invite_only" | "approval_required" | "open_capped";
export type BetaMemberStatus = "pending" | "approved" | "rejected" | "suspended";
export type FeedbackCategory =
  | "bug"
  | "improvement"
  | "experience_rating"
  | "checkout_problem"
  | "delivery_problem"
  | "digital_delivery"
  | "general";
export type FeedbackPriority = "low" | "medium" | "high" | "critical";
export type FeedbackStatus = "new" | "reviewing" | "planned" | "resolved" | "closed";
export type IncidentSeverity = "sev1" | "sev2" | "sev3" | "sev4";
export type IncidentStatus = "investigating" | "identified" | "monitoring" | "resolved";

export interface BetaConfig {
  betaEnabled: boolean;
  accessRule: BetaAccessRule;
  registrationOpen: boolean;
  maxBetaUsers: number;
  welcomeMessage: string;
  updatedAt: string;
  updatedBy: string;
}

export interface BetaMemberRecord {
  userId: string;
  email: string;
  displayName: string;
  country: string;
  shoppingPreferences: string[];
  notificationOrders: boolean;
  notificationSubscriptions: boolean;
  marketingConsent: boolean;
  status: BetaMemberStatus;
  onboardingStatus: "not_started" | "completed" | "skipped";
  onboardingCompletedAt?: string;
  joinedAt: string;
  lastActiveAt: string;
  decidedBy?: string;
  decisionNote?: string;
}

export interface BetaFeedbackRecord {
  id: string;
  userId: string;
  customerEmail: string;
  customerName: string;
  category: FeedbackCategory;
  rating?: number;
  title: string;
  message: string;
  orderRef?: string;
  pageContext?: string;
  priority: FeedbackPriority;
  status: FeedbackStatus;
  adminReply?: string;
  repliedBy?: string;
  repliedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BetaIncidentHistoryEntry {
  timestamp: string;
  actor: string;
  note: string;
  status: IncidentStatus;
}

export interface BetaIncidentRecord {
  id: string;
  title: string;
  severity: IncidentSeverity;
  affectedFeature: keyof LaunchFeatureFlags | "auth" | "payments" | "suppliers" | "other";
  customerImpact: string;
  assignedTo: string;
  status: IncidentStatus;
  customerNotice: string;
  featureDisabledDuringIncident: boolean;
  history: BetaIncidentHistoryEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface BetaCommunicationLog {
  id: string;
  timestamp: string;
  type: "welcome" | "service_announcement" | "maintenance_notice" | "policy_update" | "beta_decision" | "feedback_reply";
  recipientCount: number;
  subject: string;
  consentEnforced: boolean;
  deliveryStatus: "queued_provider_not_configured" | "logged_only";
  actor: string;
  note: string;
}

interface BetaStore {
  config: BetaConfig;
  members: BetaMemberRecord[];
  feedback: BetaFeedbackRecord[];
  incidents: BetaIncidentRecord[];
  communications: BetaCommunicationLog[];
}

const STORE_FILE = path.join(os.tmpdir(), "ogs-market-beta-store-v1.json");

function defaultStore(): BetaStore {
  return {
    config: {
      betaEnabled: true,
      accessRule: "approval_required",
      registrationOpen: true,
      maxBetaUsers: 50,
      welcomeMessage:
        "Welcome to the OGS Market controlled beta. Live payments remain locked in test mode until explicit owner approval.",
      updatedAt: new Date().toISOString(),
      updatedBy: "system_init",
    },
    members: [],
    feedback: [],
    incidents: [],
    communications: [],
  };
}

function loadStore(): BetaStore {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8")) as Partial<BetaStore>;
      const fb = defaultStore();
      return {
        config: parsed.config ? { ...fb.config, ...parsed.config } : fb.config,
        members: Array.isArray(parsed.members) ? parsed.members : [],
        feedback: Array.isArray(parsed.feedback) ? parsed.feedback : [],
        incidents: Array.isArray(parsed.incidents) ? parsed.incidents : [],
        communications: Array.isArray(parsed.communications) ? parsed.communications : [],
      };
    }
  } catch {
    // Fallback to clean defaults
  }
  return defaultStore();
}

const store: BetaStore = loadStore();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<BetaStore>>("beta_launch_store");
  if (!snap || typeof snap !== "object") return;
  Object.assign(store, snap);
});

function saveStore() {
  try {
    if (store.members.length > 500) store.members = store.members.slice(0, 500);
    if (store.feedback.length > 500) store.feedback = store.feedback.slice(0, 500);
    if (store.incidents.length > 200) store.incidents = store.incidents.slice(0, 200);
    if (store.communications.length > 200) store.communications = store.communications.slice(0, 200);
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("beta_launch_store", store);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[betaLaunch] Refusing ephemeral /tmp write in production because durable Firestore is not ready.");
      return;
    }
    fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), { mode: 0o600 });
  } catch {
    // Best-effort tmp persistence only when FIREBASE_SERVICE_ACCOUNT_JSON is missing
  }
}

function csvCell(value: unknown): string {
  const raw = String(value ?? "");
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function cleanStr(v: unknown, maxLen: number): string {
  return String(v ?? "").trim().slice(0, maxLen);
}

// ============================================================================
// 1. PUBLIC BETA STATUS & SERVER-ENFORCED ACCESS CHECK
// ============================================================================

export function getPublicBetaStatus() {
  const approvedCount = store.members.filter((m) => m.status === "approved").length;
  const activeIncidents = store.incidents
    .filter((i) => i.status !== "resolved" && i.customerNotice)
    .map((i) => ({
      id: i.id,
      severity: i.severity,
      affectedFeature: i.affectedFeature,
      notice: i.customerNotice,
      updatedAt: i.updatedAt,
    }));
  // Never expose member list, emails, or internal operational counts beyond cap availability
  return {
    betaEnabled: store.config.betaEnabled,
    accessRule: store.config.accessRule,
    registrationOpen: store.config.registrationOpen,
    spotsRemaining: Math.max(0, store.config.maxBetaUsers - approvedCount),
    maxBetaUsers: store.config.maxBetaUsers,
    welcomeMessage: store.config.betaEnabled ? store.config.welcomeMessage : "",
    paymentMode: getPaymentEnvironmentMode(),
    activeCustomerNotices: activeIncidents,
    updatedAt: store.config.updatedAt,
  };
}

export function evaluateBetaAccess(params: {
  userId?: string;
  email?: string;
  isVerifiedAdmin: boolean;
}): { allowed: true } | { allowed: false; code: string; message: string } {
  if (!store.config.betaEnabled || params.isVerifiedAdmin) {
    return { allowed: true };
  }
  const email = cleanStr(params.email, 160).toLowerCase();
  const member = store.members.find(
    (m) => (params.userId && m.userId === params.userId) || (email && m.email === email),
  );
  if (member?.status === "suspended") {
    return {
      allowed: false,
      code: "BETA_ACCESS_SUSPENDED",
      message: "Your beta access has been temporarily suspended by the store owner. Contact support for assistance.",
    };
  }
  if (member?.status === "rejected") {
    return {
      allowed: false,
      code: "BETA_ACCESS_REJECTED",
      message: "Your beta access request was not approved at this time.",
    };
  }
  if (store.config.accessRule === "invite_only") {
    if (!member || member.status !== "approved") {
      return {
        allowed: false,
        code: "BETA_INVITE_ONLY",
        message: "OGS Market is currently invite-only during controlled beta testing.",
      };
    }
  }
  if (store.config.accessRule === "approval_required") {
    if (!member || member.status !== "approved") {
      return {
        allowed: false,
        code: "BETA_APPROVAL_PENDING",
        message: "Your account needs beta approval before placing orders. Request beta access from your account or onboarding guide.",
      };
    }
  }
  return { allowed: true };
}

// ============================================================================
// 2. CUSTOMER ONBOARDING & BETA ACCESS REQUESTS (SELF-ONLY)
// ============================================================================

export function getCustomerOnboardingState(userId: string, email: string, displayName: string) {
  const existing = store.members.find((m) => m.userId === userId || (email && m.email === email.toLowerCase()));
  if (!existing) {
    return {
      registered: false,
      betaEnabled: store.config.betaEnabled,
      accessRule: store.config.accessRule,
      registrationOpen: store.config.registrationOpen,
      member: {
        userId,
        email,
        displayName,
        country: "NG",
        shoppingPreferences: [],
        notificationOrders: true,
        notificationSubscriptions: true,
        marketingConsent: false,
        status: store.config.betaEnabled
          ? (store.config.accessRule === "open_capped" ? "approved" : "pending")
          : "approved",
        onboardingStatus: "not_started" as const,
      },
    };
  }
  return {
    registered: true,
    betaEnabled: store.config.betaEnabled,
    accessRule: store.config.accessRule,
    registrationOpen: store.config.registrationOpen,
    member: {
      userId: existing.userId,
      email: existing.email,
      displayName: existing.displayName,
      country: existing.country,
      shoppingPreferences: existing.shoppingPreferences,
      notificationOrders: existing.notificationOrders,
      notificationSubscriptions: existing.notificationSubscriptions,
      marketingConsent: existing.marketingConsent,
      status: existing.status,
      onboardingStatus: existing.onboardingStatus,
      onboardingCompletedAt: existing.onboardingCompletedAt,
      joinedAt: existing.joinedAt,
    },
  };
}

export function saveCustomerOnboarding(params: {
  userId: string;
  email: string;
  displayName: string;
  country?: string;
  shoppingPreferences?: string[];
  notificationOrders?: boolean;
  notificationSubscriptions?: boolean;
  marketingConsent?: boolean;
  onboardingStatus: "completed" | "skipped";
}) {
  const email = cleanStr(params.email, 160).toLowerCase();
  if (!params.userId || !email) {
    return { ok: false as const, statusCode: 400, error: "Authenticated account email is required." };
  }
  const now = new Date().toISOString();
  const validPrefs = ["physical", "digital", "subscriptions"];
  const prefs = Array.isArray(params.shoppingPreferences)
    ? Array.from(new Set(params.shoppingPreferences.map((p) => cleanStr(p, 24).toLowerCase()).filter((p) => validPrefs.includes(p))))
    : [];
  const country = ["NG", "UK", "US"].includes(cleanStr(params.country, 4).toUpperCase())
    ? cleanStr(params.country, 4).toUpperCase()
    : "NG";

  let member = store.members.find((m) => m.userId === params.userId || m.email === email);
  if (!member) {
    if (store.config.betaEnabled && !store.config.registrationOpen) {
      return { ok: false as const, statusCode: 403, error: "Beta registration is currently closed." };
    }
    const approvedCount = store.members.filter((m) => m.status === "approved").length;
    const autoApprove = !store.config.betaEnabled || (store.config.accessRule === "open_capped" && approvedCount < store.config.maxBetaUsers);
    member = {
      userId: params.userId,
      email,
      displayName: cleanStr(params.displayName, 120) || email.split("@")[0],
      country,
      shoppingPreferences: prefs,
      notificationOrders: params.notificationOrders !== false,
      notificationSubscriptions: params.notificationSubscriptions !== false,
      marketingConsent: params.marketingConsent === true,
      status: autoApprove ? "approved" : "pending",
      onboardingStatus: params.onboardingStatus,
      onboardingCompletedAt: now,
      joinedAt: now,
      lastActiveAt: now,
    };
    store.members.unshift(member);
    store.communications.unshift({
      id: `comm_${crypto.randomBytes(4).toString("hex")}`,
      timestamp: now,
      type: "welcome",
      recipientCount: 1,
      subject: "Welcome to OGS Market Beta",
      consentEnforced: true,
      deliveryStatus: getEmailServiceStatus().configured ? "logged_only" : "queued_provider_not_configured",
      actor: "system",
      note: getEmailServiceStatus().configured
        ? "Onboarding welcome event recorded."
        : "Email provider (RESEND_API_KEY) not configured — welcome message logged only.",
    });
  } else {
    member.country = country;
    member.shoppingPreferences = prefs;
    member.notificationOrders = params.notificationOrders !== false;
    member.notificationSubscriptions = params.notificationSubscriptions !== false;
    member.marketingConsent = params.marketingConsent === true;
    member.onboardingStatus = params.onboardingStatus;
    member.onboardingCompletedAt = now;
    member.lastActiveAt = now;
    if (params.displayName) member.displayName = cleanStr(params.displayName, 120);
  }
  saveStore();
  return { ok: true as const, member };
}

export function requestBetaAccess(params: { userId: string; email: string; displayName: string; country?: string }) {
  const email = cleanStr(params.email, 160).toLowerCase();
  if (!params.userId || !email) {
    return { ok: false as const, statusCode: 400, error: "Verified account email required." };
  }
  const existing = store.members.find((m) => m.userId === params.userId || m.email === email);
  if (existing) {
    existing.lastActiveAt = new Date().toISOString();
    saveStore();
    return { ok: true as const, alreadyRegistered: true, member: existing };
  }
  if (!store.config.registrationOpen) {
    return { ok: false as const, statusCode: 403, error: "Beta registration is currently closed by the store owner." };
  }
  const activeOrApproved = store.members.filter((m) => m.status === "approved").length;
  if (store.config.accessRule === "open_capped" && activeOrApproved >= store.config.maxBetaUsers) {
    return {
      ok: false as const,
      statusCode: 403,
      error: "The maximum beta-user limit has been reached. Check back when more spots open.",
    };
  }
  const now = new Date().toISOString();
  const member: BetaMemberRecord = {
    userId: params.userId,
    email,
    displayName: cleanStr(params.displayName, 120) || email.split("@")[0],
    country: ["NG", "UK", "US"].includes(cleanStr(params.country, 4).toUpperCase())
      ? cleanStr(params.country, 4).toUpperCase()
      : "NG",
    shoppingPreferences: [],
    notificationOrders: true,
    notificationSubscriptions: true,
    marketingConsent: false,
    status: store.config.accessRule === "open_capped" ? "approved" : "pending",
    onboardingStatus: "not_started",
    joinedAt: now,
    lastActiveAt: now,
  };
  store.members.unshift(member);
  saveStore();
  return { ok: true as const, alreadyRegistered: false, member };
}

// ============================================================================
// 3. BETA CUSTOMER FEEDBACK SYSTEM
// ============================================================================

export function submitBetaFeedback(params: {
  userId: string;
  customerEmail: string;
  customerName: string;
  category: FeedbackCategory;
  rating?: number;
  title: string;
  message: string;
  orderRef?: string;
  pageContext?: string;
}) {
  const validCategories: FeedbackCategory[] = [
    "bug",
    "improvement",
    "experience_rating",
    "checkout_problem",
    "delivery_problem",
    "digital_delivery",
    "general",
  ];
  const category = validCategories.includes(params.category) ? params.category : "general";
  const title = cleanStr(params.title, 120);
  const message = cleanStr(params.message, 1500);
  if (title.length < 3 || message.length < 5) {
    return { ok: false as const, statusCode: 400, error: "Please provide a short title and at least 5 characters describing your feedback." };
  }
  const rating =
    typeof params.rating === "number" && Number.isFinite(params.rating) && params.rating >= 1 && params.rating <= 5
      ? Math.round(params.rating)
      : undefined;
  const now = new Date().toISOString();
  const priority: FeedbackPriority =
    category === "checkout_problem" || category === "digital_delivery" ? "high" : category === "bug" ? "medium" : "low";
  const item: BetaFeedbackRecord = {
    id: `fb_${crypto.randomBytes(5).toString("hex")}`,
    userId: params.userId,
    customerEmail: cleanStr(params.customerEmail, 160).toLowerCase(),
    customerName: cleanStr(params.customerName, 120) || "Beta Customer",
    category,
    rating,
    title,
    message,
    orderRef: params.orderRef ? cleanStr(params.orderRef, 60) : undefined,
    pageContext: params.pageContext ? cleanStr(params.pageContext, 80) : undefined,
    priority,
    status: "new",
    createdAt: now,
    updatedAt: now,
  };
  store.feedback.unshift(item);
  saveStore();
  return { ok: true as const, feedback: item };
}

export function listCustomerOwnFeedback(userId: string) {
  return store.feedback
    .filter((f) => f.userId === userId)
    .map((f) => ({
      id: f.id,
      category: f.category,
      rating: f.rating,
      title: f.title,
      message: f.message,
      orderRef: f.orderRef,
      status: f.status,
      adminReply: f.adminReply,
      repliedAt: f.repliedAt,
      createdAt: f.createdAt,
    }));
}

export function updateBetaFeedbackByAdmin(
  id: string,
  patch: {
    category?: FeedbackCategory;
    priority?: FeedbackPriority;
    status?: FeedbackStatus;
    adminReply?: string;
  },
  adminEmail: string,
) {
  const item = store.feedback.find((f) => f.id === id);
  if (!item) return { ok: false as const, statusCode: 404, error: "Feedback submission not found." };
  const now = new Date().toISOString();
  if (patch.category) item.category = patch.category;
  if (patch.priority && ["low", "medium", "high", "critical"].includes(patch.priority)) {
    item.priority = patch.priority;
  }
  if (patch.status && ["new", "reviewing", "planned", "resolved", "closed"].includes(patch.status)) {
    item.status = patch.status;
  }
  if (typeof patch.adminReply === "string" && patch.adminReply.trim()) {
    item.adminReply = cleanStr(patch.adminReply, 1000);
    item.repliedBy = adminEmail;
    item.repliedAt = now;
    store.communications.unshift({
      id: `comm_${crypto.randomBytes(4).toString("hex")}`,
      timestamp: now,
      type: "feedback_reply",
      recipientCount: 1,
      subject: `Response to beta feedback: ${item.title}`,
      consentEnforced: true,
      deliveryStatus: "logged_only",
      actor: adminEmail,
      note: `Reply visible in customer feedback log (${item.id}).`,
    });
  }
  item.updatedAt = now;
  saveStore();
  appendGovernanceAudit({
    actor: adminEmail,
    action: "beta_feedback_updated",
    affectedRecord: id,
    result: "success",
    detail: `status=${item.status} priority=${item.priority}`,
  });
  return { ok: true as const, feedback: item };
}

// ============================================================================
// 4. SUPER ADMIN BETA MANAGEMENT & TRANSITION TO PUBLIC
// ============================================================================

export function updateBetaConfig(
  input: {
    betaEnabled?: boolean;
    accessRule?: BetaAccessRule;
    registrationOpen?: boolean;
    maxBetaUsers?: number;
    welcomeMessage?: string;
    transitionToPublic?: boolean;
    explicitConfirmation?: boolean;
  },
  adminEmail: string,
) {
  if (input.transitionToPublic === true) {
    if (input.explicitConfirmation !== true) {
      return {
        ok: false as const,
        statusCode: 400,
        error: "Explicit owner confirmation is required to transition from beta to public launch.",
      };
    }
    store.config.betaEnabled = false;
    store.config.updatedAt = new Date().toISOString();
    store.config.updatedBy = adminEmail;
    saveStore();
    updateLaunchControl({ mode: "limited_public", explicitConfirmation: true }, adminEmail);
    appendGovernanceAudit({
      actor: adminEmail,
      action: "beta_transitioned_to_limited_public",
      affectedRecord: "beta-config",
      result: "success",
      detail: "Disabled beta gate and switched launch mode to limited_public (payments still locked to test).",
    });
    return { ok: true as const, config: { ...store.config } };
  }

  if (typeof input.betaEnabled === "boolean") store.config.betaEnabled = input.betaEnabled;
  if (input.accessRule && ["invite_only", "approval_required", "open_capped"].includes(input.accessRule)) {
    store.config.accessRule = input.accessRule;
  }
  if (typeof input.registrationOpen === "boolean") store.config.registrationOpen = input.registrationOpen;
  if (typeof input.maxBetaUsers === "number" && Number.isFinite(input.maxBetaUsers)) {
    store.config.maxBetaUsers = Math.max(1, Math.min(5000, Math.floor(input.maxBetaUsers)));
  }
  if (typeof input.welcomeMessage === "string") {
    store.config.welcomeMessage = cleanStr(input.welcomeMessage, 320);
  }
  store.config.updatedAt = new Date().toISOString();
  store.config.updatedBy = adminEmail;
  saveStore();

  appendGovernanceAudit({
    actor: adminEmail,
    action: "beta_config_updated",
    affectedRecord: "beta-config",
    result: "success",
    detail: `enabled=${store.config.betaEnabled} rule=${store.config.accessRule} regOpen=${store.config.registrationOpen} max=${store.config.maxBetaUsers}`,
  });
  return { ok: true as const, config: { ...store.config } };
}

export function decideBetaMember(
  userId: string,
  decision: "approve" | "reject" | "suspend",
  note: string,
  adminEmail: string,
) {
  const member = store.members.find((m) => m.userId === userId);
  if (!member) return { ok: false as const, statusCode: 404, error: "Beta customer not found." };
  if (decision === "approve") {
    const approvedCount = store.members.filter((m) => m.status === "approved").length;
    if (member.status !== "approved" && approvedCount >= store.config.maxBetaUsers) {
      return {
        ok: false as const,
        statusCode: 400,
        error: `Cannot approve: maxBetaUsers limit (${store.config.maxBetaUsers}) reached.`,
      };
    }
    member.status = "approved";
  } else if (decision === "reject") {
    member.status = "rejected";
  } else if (decision === "suspend") {
    member.status = "suspended";
  } else {
    return { ok: false as const, statusCode: 400, error: "Invalid decision." };
  }
  const now = new Date().toISOString();
  member.decidedBy = adminEmail;
  member.decisionNote = cleanStr(note, 260);
  member.lastActiveAt = now;

  // Keep launchReadiness betaAllowlistEmails synchronized with approved beta members
  const approvedEmails = store.members.filter((m) => m.status === "approved").map((m) => m.email);
  updateLaunchControl({ betaAllowlistEmails: approvedEmails }, adminEmail);

  store.communications.unshift({
    id: `comm_${crypto.randomBytes(4).toString("hex")}`,
    timestamp: now,
    type: "beta_decision",
    recipientCount: 1,
    subject: `Beta access ${member.status}`,
    consentEnforced: true,
    deliveryStatus: "logged_only",
    actor: adminEmail,
    note: `Beta member ${member.email} -> ${member.status}`,
  });
  saveStore();
  appendGovernanceAudit({
    actor: adminEmail,
    action: "beta_member_decided",
    affectedRecord: userId,
    result: "success",
    detail: `${member.email} -> ${member.status}`,
  });
  return { ok: true as const, member };
}

// ============================================================================
// 5. BETA INCIDENT MANAGEMENT (WITH OPTIONAL SAFE FEATURE-FLAG DISABLE)
// ============================================================================

export function createBetaIncident(
  input: {
    title: string;
    severity: IncidentSeverity;
    affectedFeature: BetaIncidentRecord["affectedFeature"];
    customerImpact: string;
    assignedTo?: string;
    customerNotice?: string;
    disableAffectedFeature?: boolean;
  },
  adminEmail: string,
) {
  const title = cleanStr(input.title, 140);
  if (title.length < 4) return { ok: false as const, statusCode: 400, error: "Incident title is required." };
  const validSev: IncidentSeverity[] = ["sev1", "sev2", "sev3", "sev4"];
  const severity = validSev.includes(input.severity) ? input.severity : "sev3";
  const now = new Date().toISOString();

  let featureDisabled = false;
  const toggleableFlags: (keyof LaunchFeatureFlags)[] = [
    "checkoutEnabled",
    "digitalPurchasesEnabled",
    "subscriptionPurchasesEnabled",
    "liveChatEnabled",
    "newsletterEnabled",
    "customerReviewsEnabled",
  ];
  if (input.disableAffectedFeature && toggleableFlags.includes(input.affectedFeature as keyof LaunchFeatureFlags)) {
    updateLaunchControl({ flags: { [input.affectedFeature]: false } }, adminEmail);
    featureDisabled = true;
  }

  const incident: BetaIncidentRecord = {
    id: `inc_${crypto.randomBytes(4).toString("hex")}`,
    title,
    severity,
    affectedFeature: input.affectedFeature || "other",
    customerImpact: cleanStr(input.customerImpact, 500) || "Under assessment",
    assignedTo: cleanStr(input.assignedTo, 120) || adminEmail,
    status: "investigating",
    customerNotice: cleanStr(input.customerNotice, 300),
    featureDisabledDuringIncident: featureDisabled,
    history: [{ timestamp: now, actor: adminEmail, note: "Incident created.", status: "investigating" }],
    createdAt: now,
    updatedAt: now,
  };
  store.incidents.unshift(incident);
  saveStore();
  appendGovernanceAudit({
    actor: adminEmail,
    action: "beta_incident_created",
    affectedRecord: incident.id,
    result: "success",
    detail: `${severity} | feature=${incident.affectedFeature} | disabled=${featureDisabled}`,
  });
  return { ok: true as const, incident };
}

export function updateBetaIncident(
  id: string,
  patch: {
    status?: IncidentStatus;
    note?: string;
    customerNotice?: string;
    reEnableFeature?: boolean;
  },
  adminEmail: string,
) {
  const inc = store.incidents.find((i) => i.id === id);
  if (!inc) return { ok: false as const, statusCode: 404, error: "Incident not found." };
  const now = new Date().toISOString();
  if (patch.status && ["investigating", "identified", "monitoring", "resolved"].includes(patch.status)) {
    inc.status = patch.status;
  }
  if (typeof patch.customerNotice === "string") {
    inc.customerNotice = cleanStr(patch.customerNotice, 300);
  }
  if (patch.reEnableFeature && inc.featureDisabledDuringIncident) {
    const toggleableFlags: (keyof LaunchFeatureFlags)[] = [
      "checkoutEnabled",
      "digitalPurchasesEnabled",
      "subscriptionPurchasesEnabled",
      "liveChatEnabled",
      "newsletterEnabled",
      "customerReviewsEnabled",
    ];
    if (toggleableFlags.includes(inc.affectedFeature as keyof LaunchFeatureFlags)) {
      updateLaunchControl({ flags: { [inc.affectedFeature]: true } }, adminEmail);
      inc.featureDisabledDuringIncident = false;
    }
  }
  inc.history.unshift({
    timestamp: now,
    actor: adminEmail,
    note: cleanStr(patch.note, 300) || `Status changed to ${inc.status}`,
    status: inc.status,
  });
  inc.updatedAt = now;
  saveStore();
  return { ok: true as const, incident: inc };
}

export function recordBetaAnnouncement(
  params: {
    type: "service_announcement" | "maintenance_notice" | "policy_update";
    subject: string;
    requireMarketingConsent?: boolean;
  },
  adminEmail: string,
) {
  const subject = cleanStr(params.subject, 160);
  if (subject.length < 4) return { ok: false as const, statusCode: 400, error: "Announcement subject is required." };
  const eligible = store.members.filter((m) =>
    m.status === "approved" && (params.requireMarketingConsent ? m.marketingConsent : true),
  );
  const emailStatus = getEmailServiceStatus();
  const entry: BetaCommunicationLog = {
    id: `comm_${crypto.randomBytes(4).toString("hex")}`,
    timestamp: new Date().toISOString(),
    type: params.type,
    recipientCount: eligible.length,
    subject,
    consentEnforced: true,
    deliveryStatus: emailStatus.configured ? "logged_only" : "queued_provider_not_configured",
    actor: adminEmail,
    note: emailStatus.configured
      ? `Targeted ${eligible.length} eligible beta customer(s). Wire bulk sender template before live dispatch.`
      : `RESEND_API_KEY unset — logged announcement for ${eligible.length} eligible customer(s) without sending.`,
  };
  store.communications.unshift(entry);
  saveStore();
  return { ok: true as const, communication: entry };
}

// ============================================================================
// 6. REAL OPERATIONAL METRICS & BETA LAUNCH REPORT (ZERO FABRICATED NUMBERS)
// ============================================================================

export function getAdminBetaOverview() {
  const pay = getAdminPaymentOverview();
  const suppliers = getSupplierHealthSummary();
  const digital = getDigitalHealthSummary();
  const subs = getSubscriptionHealthSummary();
  const support = getAdminSupportOverview();
  const infra = getInfrastructureOverview();
  const fraud = getFraudRiskOverview();
  const email = getEmailServiceStatus();
  const launch = getPublicLaunchStatus();

  const totalMembers = store.members.length;
  const approvedMembers = store.members.filter((m) => m.status === "approved").length;
  const pendingMembers = store.members.filter((m) => m.status === "pending").length;
  const suspendedMembers = store.members.filter((m) => m.status === "suspended").length;
  const onboardingCompleted = store.members.filter((m) => m.onboardingStatus === "completed").length;

  const ratedFeedback = store.feedback.filter((f) => typeof f.rating === "number");
  const avgSatisfaction =
    ratedFeedback.length > 0
      ? Number((ratedFeedback.reduce((s, f) => s + Number(f.rating || 0), 0) / ratedFeedback.length).toFixed(2))
      : null;

  const categoryCounts: Record<string, number> = {};
  for (const f of store.feedback) {
    categoryCounts[f.category] = (categoryCounts[f.category] || 0) + 1;
  }
  const recurringIssues = Object.entries(categoryCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([category, count]) => ({ category, count }));

  const paymentAttempts = pay.stats.total;
  const paymentSuccessRatePct =
    paymentAttempts > 0 ? Number(((pay.stats.succeeded / paymentAttempts) * 100).toFixed(1)) : null;

  const openIncidents = store.incidents.filter((i) => i.status !== "resolved").length;
  const unresolvedFeedback = store.feedback.filter((f) => f.status !== "resolved" && f.status !== "closed").length;

  const earliest = store.members.length > 0
    ? store.members[store.members.length - 1].joinedAt
    : infra.measuredSince;

  return {
    ok: true,
    reportingPeriod: {
      since: earliest,
      generatedAt: new Date().toISOString(),
      dataSource: "Real in-process server stores (zero fabricated metrics)",
    },
    config: { ...store.config },
    launchState: launch,
    members: store.members,
    feedback: store.feedback,
    incidents: store.incidents,
    communications: store.communications.slice(0, 50),
    metrics: {
      totalBetaRegistrations: totalMembers,
      approvedBetaUsers: approvedMembers,
      pendingApprovals: pendingMembers,
      suspendedBetaUsers: suspendedMembers,
      onboardingCompleted,
      spotsRemaining: Math.max(0, store.config.maxBetaUsers - approvedMembers),
      checkoutAttempts: paymentAttempts,
      paymentsSucceeded: pay.stats.succeeded,
      paymentsFailed: pay.stats.failed,
      paymentSuccessRatePct,
      failedFulfilmentOrders: suppliers.failedOrderCount,
      physicalLiveSuppliers: suppliers.liveConnectedCount,
      digitalActiveDeliveries: digital.activeDeliveries,
      digitalFailedDeliveries: digital.failedDeliveries,
      subscriptionActive: subs.analytics.active,
      subscriptionFailed: subs.analytics.failed,
      supportThreadsTotal: support.inbox.length,
      supportOpenThreads: support.inbox.filter((t) => t.status !== "resolved").length,
      apiErrors5xx: infra.requests.errors5xx,
      apiRequestsTotal: infra.requests.total,
      fraudOpenCases: fraud.metrics.openCasesCount,
      avgSatisfaction,
      ratedFeedbackCount: ratedFeedback.length,
      totalFeedbackCount: store.feedback.length,
      unresolvedFeedback,
      openIncidents,
      emailConfigured: email.configured,
    },
    recurringIssues,
  };
}

export function buildBetaReportCsv(): string {
  const ov = getAdminBetaOverview();
  const rows: [string, string][] = [
    ["Reporting Period Since", ov.reportingPeriod.since],
    ["Generated At", ov.reportingPeriod.generatedAt],
    ["Beta Enabled", String(ov.config.betaEnabled)],
    ["Access Rule", ov.config.accessRule],
    ["Payment Mode", ov.launchState.paymentMode],
    ["Total Beta Registrations", String(ov.metrics.totalBetaRegistrations)],
    ["Approved Beta Users", String(ov.metrics.approvedBetaUsers)],
    ["Pending Approvals", String(ov.metrics.pendingApprovals)],
    ["Onboarding Completed", String(ov.metrics.onboardingCompleted)],
    ["Checkout Attempts", String(ov.metrics.checkoutAttempts)],
    ["Payments Succeeded", String(ov.metrics.paymentsSucceeded)],
    ["Payments Failed", String(ov.metrics.paymentsFailed)],
    ["Payment Success Rate %", ov.metrics.paymentSuccessRatePct === null ? "N/A (0 attempts)" : String(ov.metrics.paymentSuccessRatePct)],
    ["Physical Failed Orders", String(ov.metrics.failedFulfilmentOrders)],
    ["Digital Failed Deliveries", String(ov.metrics.digitalFailedDeliveries)],
    ["Subscription Failed Activations", String(ov.metrics.subscriptionFailed)],
    ["Support Threads Total", String(ov.metrics.supportThreadsTotal)],
    ["API 5xx Errors", String(ov.metrics.apiErrors5xx)],
    ["Average Satisfaction (1-5)", ov.metrics.avgSatisfaction === null ? "N/A (0 ratings)" : String(ov.metrics.avgSatisfaction)],
    ["Unresolved Feedback", String(ov.metrics.unresolvedFeedback)],
    ["Open Incidents", String(ov.metrics.openIncidents)],
  ];
  return ["Metric,Value", ...rows.map(([k, v]) => `${csvCell(k)},${csvCell(v)}`)].join("\n");
}
