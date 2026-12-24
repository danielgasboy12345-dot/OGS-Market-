import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDurableFirestoreReady, loadDurableStoreSnapshot, registerDurableHydrator, scheduleDurableStoreSave } from "./firebaseDurable.ts";
import { isEphemeralTmpAllowed } from "./durableCoordinator.ts";
import { getAdminSuppliersOverview } from "./suppliers.ts";

export type PolicySlug =
  | "privacy"
  | "terms"
  | "refunds"
  | "shipping"
  | "digital"
  | "subscriptions"
  | "cookies"
  | "acceptable-use"
  | "contact";

export type PolicyStatus = "draft" | "published";
export type ComplianceStatus = "pending_review" | "verified" | "restricted" | "rejected";
export type PrivacyRequestType = "data_export" | "data_deletion" | "data_access" | "marketing_objection";
export type PrivacyRequestStatus = "open" | "in_review" | "completed" | "rejected";
export type BusinessDocCategory =
  | "supplier_agreement"
  | "provider_agreement"
  | "policy_document"
  | "business_registration"
  | "product_authorisation"
  | "tax_record"
  | "operational_record";

export interface BrandIdentityConfig {
  brandName: string;
  tagline: string;
  primaryColorHex: string;
  backgroundColorHex: string;
  logoUrl: string;
  logoAltText: string;
  faviconUrl: string;
  description: string;
  officialEmail: string;
  supportEmail: string;
  legalEntityNote: string;
  businessAddressNote: string;
  socialLinks: Record<string, string>;
  emailFooterText: string;
  receiptBrandingNote: string;
  copyrightNotice: string;
  updatedAt: string;
  updatedBy: string;
}

export interface PolicyVersionRecord {
  version: number;
  title: string;
  content: string;
  status: PolicyStatus;
  effectiveDate: string;
  requiresLegalReview: boolean;
  publishedBy?: string;
  publishedAt?: string;
  changeNote: string;
}

export interface LegalPolicyRecord {
  slug: PolicySlug;
  title: string;
  currentVersion: number;
  status: PolicyStatus;
  content: string;
  effectiveDate: string;
  reviewDueDate: string;
  requiresLegalReview: boolean;
  verifiedByLegalCounsel: boolean;
  counselReviewNote: string;
  versions: PolicyVersionRecord[];
  updatedAt: string;
  updatedBy: string;
}

export interface PolicyAcceptanceRecord {
  id: string;
  userId: string;
  userEmailMasked: string;
  policySlug: PolicySlug;
  policyVersion: number;
  acceptedAt: string;
}

export interface ComplianceRecord {
  id: string;
  entityType: "supplier" | "product" | "subscription";
  entityId: string;
  entityName: string;
  supplierName: string;
  authorisationEvidence: string;
  productSource: string;
  authenticityInfo: string;
  applicableLicences: string;
  regionalAvailability: string[];
  restrictions: string;
  status: ComplianceStatus;
  verifiedAt?: string;
  verifiedBy?: string;
  updatedAt: string;
}

export interface PrivacyRequestRecord {
  id: string;
  userId: string;
  userEmailMasked: string;
  requestType: PrivacyRequestType;
  details: string;
  status: PrivacyRequestStatus;
  resolutionNote?: string;
  createdAt: string;
  updatedAt: string;
  resolvedBy?: string;
}

export interface BusinessDocumentRecord {
  id: string;
  category: BusinessDocCategory;
  title: string;
  referenceCode: string;
  status: "missing" | "draft" | "on_file_unverified" | "verified";
  ownerNote: string;
  expiryDate?: string;
  recordedBy: string;
  recordedAt: string;
}

export interface GovernanceAuditEntry {
  id: string;
  seq: number;
  timestamp: string;
  actor: string;
  action: string;
  affectedRecord: string;
  approvalRef?: string;
  result: "success" | "blocked" | "failed";
  detail: string;
  prevHash: string;
  hash: string;
}

interface GovernanceStore {
  brand: BrandIdentityConfig;
  policies: Record<PolicySlug, LegalPolicyRecord>;
  policyAcceptances: PolicyAcceptanceRecord[];
  complianceRecords: ComplianceRecord[];
  privacyRequests: PrivacyRequestRecord[];
  businessDocuments: BusinessDocumentRecord[];
  auditChain: GovernanceAuditEntry[];
}

const STORE_FILE = path.join(os.tmpdir(), "ogs-market-governance-v1.json");
const GENESIS_HASH = "0".repeat(64);

function maskEmail(email: string): string {
  const clean = String(email || "").trim();
  const at = clean.indexOf("@");
  if (at <= 1) return "***";
  return `${clean.slice(0, 2)}***${clean.slice(at)}`;
}

function computeAuditHash(entry: Omit<GovernanceAuditEntry, "hash">): string {
  const payload = JSON.stringify({
    seq: entry.seq,
    timestamp: entry.timestamp,
    actor: entry.actor,
    action: entry.action,
    affectedRecord: entry.affectedRecord,
    approvalRef: entry.approvalRef || "",
    result: entry.result,
    detail: entry.detail,
    prevHash: entry.prevHash,
  });
  return crypto.createHash("sha256").update(payload).digest("hex");
}

function makeDefaultPolicies(): Record<PolicySlug, LegalPolicyRecord> {
  const now = new Date().toISOString();
  const effective = now.slice(0, 10);
  const reviewDue = new Date(Date.now() + 90 * 86400_000).toISOString().slice(0, 10);

  const def = (
    slug: PolicySlug,
    title: string,
    content: string,
    counselReviewNote: string,
  ): LegalPolicyRecord => ({
    slug,
    title,
    currentVersion: 1,
    status: "draft",
    content,
    effectiveDate: effective,
    reviewDueDate: reviewDue,
    requiresLegalReview: true,
    verifiedByLegalCounsel: false,
    counselReviewNote,
    versions: [
      {
        version: 1,
        title,
        content,
        status: "draft",
        effectiveDate: effective,
        requiresLegalReview: true,
        changeNote: "Initial draft baseline created for legal review.",
      },
    ],
    updatedAt: now,
    updatedBy: "system-seed",
  });

  return {
    privacy: def(
      "privacy",
      "Privacy Policy",
      "OGS Market collects only the account, order, shipping, and security data necessary to fulfil orders, protect accounts, and provide customer support. Payment card data is processed by authorised payment gateways and never stored on OGS Market servers. Customers may request data access, export, correction, or account deletion through their account Privacy Controls.",
      "Requires review against Nigeria NDPA 2023, UK GDPR/PECR, and applicable US state privacy laws.",
    ),
    terms: def(
      "terms",
      "Terms & Conditions",
      "Orders placed on OGS Market are accepted only after independent server-side payment verification. Display currencies (NGN, GBP, USD) are clearly distinguished from charged transaction currencies and settlement currencies before payment confirmation. OGS Market may hold or cancel orders involving pricing anomalies, fraud signals, or regional restrictions.",
      "Requires commercial contract counsel review prior to live transactions.",
    ),
    refunds: def(
      "refunds",
      "Refund & Returns Policy",
      "Refund and return requests are reviewed manually by OGS Market administration. Physical product returns require RMA authorisation and depend on item condition and supplier return terms. Approved full refunds on digital downloads or subscriptions revoke future download/access entitlements.",
      "Requires consumer-protection review across NG, UK (Consumer Rights Act), and US.",
    ),
    shipping: def(
      "shipping",
      "Shipping & Delivery Policy",
      "Physical orders move to supplier fulfilment only after verified payment confirmation. Shipping fees, carrier coverage, duties, and delivery estimates depend on destination country and verified supplier quotes. Products without carrier coverage for a destination are blocked at checkout.",
      "Verify customs/DDP/DDU disclosure language once live carrier contracts are signed.",
    ),
    digital: def(
      "digital",
      "Digital Product Terms",
      "Digital items are delivered to the authenticated Customer Digital Library after verified payment using short-lived signed access links with download tracking. Redistribution or commercial resale of licensed digital files without written authorisation is prohibited. Note: while technical protections deter unauthorised access, no digital file can be made impossible to copy.",
      "Requires IP licensing and digital-content statutory waiver review.",
    ),
    subscriptions: def(
      "subscriptions",
      "Subscription Terms",
      "Subscriptions are fulfilled only where the supplier and distribution method are authorised. Plan duration, billing currency, and renewal status are shown clearly before payment. Delayed automated activations are queued for manual review rather than silently marked active.",
      "Confirm auto-renewal cancellation disclosures for UK and US consumer law.",
    ),
    cookies: def(
      "cookies",
      "Cookie Policy",
      "OGS Market uses strictly necessary storage for authentication, cart state, currency selection, and security. Optional non-PII analytics/marketing events are blocked until you grant affirmative consent in the Consent Banner.",
      "Requires UK PECR and international cookie-consent verification.",
    ),
    "acceptable-use": def(
      "acceptable-use",
      "Acceptable Use Policy",
      "Users may not attempt unauthorised access, abuse payment/referral incentives, scrape customer or private data, upload executable/malicious content, or redistribute proprietary OGS Market brand assets or licensed digital files.",
      "Requires legal review for enforceable suspension and indemnity clauses.",
    ),
    contact: def(
      "contact",
      "Customer Support Policy",
      "Customer inquiries, delivery issues, digital vault help, subscription activation requests, and privacy requests are handled via the authenticated Support Centre and official contact email (support@ogsmarket.com). Response targets are subject to business hours and queue volume.",
      "Add verified corporate postal address and statutory complaints escalation contact before live launch.",
    ),
  };
}

function defaultStore(): GovernanceStore {
  const now = new Date().toISOString();
  const baseAudit: Omit<GovernanceAuditEntry, "hash"> = {
    id: `gov_${crypto.randomBytes(5).toString("hex")}`,
    seq: 1,
    timestamp: now,
    actor: "system-seed",
    action: "governance_initialized",
    affectedRecord: "governance_store",
    result: "success",
    detail: "Initialised Phase 21 brand protection, draft policy registry, compliance tracker, and tamper-evident audit chain.",
    prevHash: GENESIS_HASH,
  };
  return {
    brand: {
      brandName: "OGS Market",
      tagline: "Global Physical, Digital & Subscription Marketplace",
      primaryColorHex: "#0B57D0",
      backgroundColorHex: "#FFFFFF",
      logoUrl: "/brand-logo.png",
      logoAltText: "OGS Market official logo",
      faviconUrl: "/favicon.ico",
      description:
        "OGS Market serves customers across Nigeria, United Kingdom, and United States with verified payment flows across physical goods, digital products, and subscriptions.",
      officialEmail: "info@ogsmarket.com",
      supportEmail: "support@ogsmarket.com",
      legalEntityNote: "Legal entity registration & verification pending formal documentation upload.",
      businessAddressNote: "Registered business postal address to be added prior to live launch.",
      socialLinks: {},
      emailFooterText: "OGS Market • You are receiving this email regarding your account, order, or opted-in updates.",
      receiptBrandingNote: "OGS Market — Draft Sandbox Receipt (Confirm tax registration details before live issuance).",
      copyrightNotice: `© ${new Date().getFullYear()} OGS Market. All rights reserved. Brand assets and licensed digital items may not be redistributed without permission.`,
      updatedAt: now,
      updatedBy: "system-seed",
    },
    policies: makeDefaultPolicies(),
    policyAcceptances: [],
    complianceRecords: [
      {
        id: "cmp-sup-global",
        entityType: "supplier",
        entityId: "sup-global-dropship-sandbox",
        entityName: "OGS Global Dropship (Sandbox)",
        supplierName: "OGS Global Dropship (Sandbox)",
        authorisationEvidence: "Sandbox test adapter only — signed commercial dropship agreement not yet uploaded.",
        productSource: "Multi-category sandbox catalog",
        authenticityInfo: "Unverified in sandbox mode",
        applicableLicences: "Pending live supplier verification",
        regionalAvailability: ["NG", "UK", "US"],
        restrictions: "Not approved for live customer fulfilment until commercial contract verified.",
        status: "pending_review",
        updatedAt: now,
      },
      {
        id: "cmp-sup-eu",
        entityType: "supplier",
        entityId: "sup-eu-regional-sandbox",
        entityName: "EU Regional Lighting (Sandbox)",
        supplierName: "EU Regional Lighting (Sandbox)",
        authorisationEvidence: "Sandbox test adapter only — restricted shipping coverage.",
        productSource: "EU regional warehouse (sandbox)",
        authenticityInfo: "Unverified in sandbox mode",
        applicableLicences: "CE/UKCA safety declarations pending before live sale",
        regionalAvailability: ["UK", "US"],
        restrictions: "Restricted from Nigeria (NG).",
        status: "restricted",
        updatedAt: now,
      },
      {
        id: "cmp-sub-master",
        entityType: "subscription",
        entityId: "sub-supplier-primary",
        entityName: "Authorised Subscription Supplier Integration",
        supplierName: "Single-Key Subscription Partner",
        authorisationEvidence: "SUBSCRIPTION_SUPPLIER_PARTNER_KEY not verified in live mode; written reseller authorisation required before live sales.",
        productSource: "Partner subscription API",
        authenticityInfo: "Authorisation pending verification",
        applicableLicences: "Official reseller / distribution licence required",
        regionalAvailability: ["NG", "UK", "US"],
        restrictions: "Live sales blocked until reseller authorisation and partner key are verified.",
        status: "pending_review",
        updatedAt: now,
      },
    ],
    privacyRequests: [],
    businessDocuments: [
      {
        id: "doc-biz-reg",
        category: "business_registration",
        title: "Certificate of Incorporation / Business Registration",
        referenceCode: "DOC-REG-001",
        status: "missing",
        ownerNote: "Upload verified CAC / corporate registration document prior to live merchant onboarding.",
        recordedBy: "system-seed",
        recordedAt: now,
      },
      {
        id: "doc-pay-agr",
        category: "provider_agreement",
        title: "Payment Gateway Merchant Agreement (Flutterwave)",
        referenceCode: "DOC-PAY-001",
        status: "missing",
        ownerNote: "Confirm executed merchant agreements and settlement bank verification.",
        recordedBy: "system-seed",
        recordedAt: now,
      },
      {
        id: "doc-sup-agr",
        category: "supplier_agreement",
        title: "Physical Dropship Supplier Authorisation Agreement",
        referenceCode: "DOC-SUP-001",
        status: "missing",
        ownerNote: "Signed agreement covering authenticity warranties, shipping SLAs, and returns.",
        recordedBy: "system-seed",
        recordedAt: now,
      },
      {
        id: "doc-sub-auth",
        category: "product_authorisation",
        title: "Subscription Reseller / Distribution Authorisation",
        referenceCode: "DOC-SUB-001",
        status: "missing",
        ownerNote: "Written confirmation that OGS Market is authorised to distribute subscription plans.",
        recordedBy: "system-seed",
        recordedAt: now,
      },
      {
        id: "doc-tax-reg",
        category: "tax_record",
        title: "Tax Identification & VAT Registration Records",
        referenceCode: "DOC-TAX-001",
        status: "missing",
        ownerNote: "Record TIN/VAT/EIN filings after qualified tax adviser confirmation.",
        recordedBy: "system-seed",
        recordedAt: now,
      },
    ],
    auditChain: [{ ...baseAudit, hash: computeAuditHash(baseAudit) }],
  };
}

function loadStore(): GovernanceStore {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8")) as Partial<GovernanceStore>;
      const fallback = defaultStore();
      return {
        brand: parsed.brand ? { ...fallback.brand, ...parsed.brand } : fallback.brand,
        policies: parsed.policies ? { ...fallback.policies, ...parsed.policies } : fallback.policies,
        policyAcceptances: Array.isArray(parsed.policyAcceptances) ? parsed.policyAcceptances : [],
        complianceRecords: Array.isArray(parsed.complianceRecords) && parsed.complianceRecords.length > 0
          ? parsed.complianceRecords
          : fallback.complianceRecords,
        privacyRequests: Array.isArray(parsed.privacyRequests) ? parsed.privacyRequests : [],
        businessDocuments: Array.isArray(parsed.businessDocuments) && parsed.businessDocuments.length > 0
          ? parsed.businessDocuments
          : fallback.businessDocuments,
        auditChain: Array.isArray(parsed.auditChain) && parsed.auditChain.length > 0
          ? parsed.auditChain
          : fallback.auditChain,
      };
    }
  } catch {
    // Reinitialize cleanly
  }
  return defaultStore();
}

const store: GovernanceStore = loadStore();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<GovernanceStore>>("governance_store");
  if (!snap || typeof snap !== "object") return;
  Object.assign(store, snap);
});

function saveStore() {
  try {
    if (store.policyAcceptances.length > 5000) store.policyAcceptances = store.policyAcceptances.slice(0, 5000);
    if (store.privacyRequests.length > 2000) store.privacyRequests = store.privacyRequests.slice(0, 2000);
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("governance_store", store);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[governance] Refusing ephemeral /tmp write in production because durable Firestore is not ready.");
      return;
    }
    fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), { mode: 0o600 });
  } catch {
    // Best-effort tmp persistence only when FIREBASE_SERVICE_ACCOUNT_JSON is missing
  }
}

export function appendGovernanceAudit(params: {
  actor: string;
  action: string;
  affectedRecord: string;
  approvalRef?: string;
  result: "success" | "blocked" | "failed";
  detail: string;
}): GovernanceAuditEntry {
  const prev = store.auditChain[store.auditChain.length - 1];
  const base: Omit<GovernanceAuditEntry, "hash"> = {
    id: `gov_${crypto.randomBytes(5).toString("hex")}`,
    seq: prev ? prev.seq + 1 : 1,
    timestamp: new Date().toISOString(),
    actor: String(params.actor || "system").slice(0, 120),
    action: String(params.action).slice(0, 80),
    affectedRecord: String(params.affectedRecord).slice(0, 120),
    approvalRef: params.approvalRef ? String(params.approvalRef).slice(0, 80) : undefined,
    result: params.result,
    detail: String(params.detail).slice(0, 500),
    prevHash: prev ? prev.hash : GENESIS_HASH,
  };
  const entry: GovernanceAuditEntry = { ...base, hash: computeAuditHash(base) };
  store.auditChain.push(entry);
  saveStore();
  return entry;
}

export function verifyGovernanceAuditChain(): {
  intact: boolean;
  totalEntries: number;
  brokenAtSeq: number | null;
} {
  let expectedPrev = GENESIS_HASH;
  for (const entry of store.auditChain) {
    if (entry.prevHash !== expectedPrev) {
      return { intact: false, totalEntries: store.auditChain.length, brokenAtSeq: entry.seq };
    }
    const { hash, ...rest } = entry;
    const recomputed = computeAuditHash(rest);
    if (recomputed !== hash) {
      return { intact: false, totalEntries: store.auditChain.length, brokenAtSeq: entry.seq };
    }
    expectedPrev = hash;
  }
  return { intact: true, totalEntries: store.auditChain.length, brokenAtSeq: null };
}

// === BRAND IDENTITY ===
export function getPublicBrandIdentity(): BrandIdentityConfig {
  return store.brand;
}

export function updateBrandIdentity(
  patch: Partial<BrandIdentityConfig>,
  adminEmail: string,
) {
  const safeHex = (v: unknown, fallback: string) =>
    typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v.trim()) ? v.trim().toUpperCase() : fallback;
  const safeStr = (v: unknown, fallback: string, max = 300) =>
    typeof v === "string" && v.trim() ? v.trim().slice(0, max) : fallback;

  store.brand = {
    ...store.brand,
    brandName: safeStr(patch.brandName, store.brand.brandName, 80),
    tagline: safeStr(patch.tagline, store.brand.tagline, 160),
    primaryColorHex: safeHex(patch.primaryColorHex, store.brand.primaryColorHex),
    backgroundColorHex: safeHex(patch.backgroundColorHex, store.brand.backgroundColorHex),
    logoUrl: safeStr(patch.logoUrl, store.brand.logoUrl, 300),
    logoAltText: safeStr(patch.logoAltText, store.brand.logoAltText, 120),
    faviconUrl: safeStr(patch.faviconUrl, store.brand.faviconUrl, 200),
    description: safeStr(patch.description, store.brand.description, 600),
    officialEmail: safeStr(patch.officialEmail, store.brand.officialEmail, 120),
    supportEmail: safeStr(patch.supportEmail, store.brand.supportEmail, 120),
    legalEntityNote: safeStr(patch.legalEntityNote, store.brand.legalEntityNote, 300),
    businessAddressNote: safeStr(patch.businessAddressNote, store.brand.businessAddressNote, 300),
    emailFooterText: safeStr(patch.emailFooterText, store.brand.emailFooterText, 300),
    receiptBrandingNote: safeStr(patch.receiptBrandingNote, store.brand.receiptBrandingNote, 300),
    copyrightNotice: safeStr(patch.copyrightNotice, store.brand.copyrightNotice, 300),
    socialLinks: patch.socialLinks && typeof patch.socialLinks === "object" ? patch.socialLinks : store.brand.socialLinks,
    updatedAt: new Date().toISOString(),
    updatedBy: adminEmail,
  };
  saveStore();
  appendGovernanceAudit({
    actor: adminEmail,
    action: "brand_identity_updated",
    affectedRecord: "brand_identity",
    result: "success",
    detail: `Updated brand settings (${store.brand.brandName}, primary=${store.brand.primaryColorHex})`,
  });
  return { ok: true as const, brand: store.brand };
}

// === LEGAL POLICIES & ACCEPTANCE ===
export function listPublicPolicies() {
  return Object.values(store.policies).map((p) => ({
    slug: p.slug,
    title: p.title,
    currentVersion: p.currentVersion,
    status: p.status,
    content: p.content,
    effectiveDate: p.effectiveDate,
    requiresLegalReview: p.requiresLegalReview,
    verifiedByLegalCounsel: p.verifiedByLegalCounsel,
    counselReviewNote: p.counselReviewNote,
    updatedAt: p.updatedAt,
  }));
}

export function updatePolicyDraftOrPublish(
  rawSlug: string,
  input: {
    title?: string;
    content?: string;
    status?: PolicyStatus;
    effectiveDate?: string;
    reviewDueDate?: string;
    changeNote?: string;
    verifiedByLegalCounsel?: boolean;
    counselReviewNote?: string;
  },
  adminEmail: string,
) {
  const slug = String(rawSlug || "").trim().toLowerCase() as PolicySlug;
  const policy = store.policies[slug];
  if (!policy) return { ok: false as const, statusCode: 404, error: "Policy not found." };

  const content = typeof input.content === "string" && input.content.trim().length >= 20
    ? input.content.trim().slice(0, 12000)
    : policy.content;
  const nextStatus: PolicyStatus = input.status === "published" ? "published" : "draft";
  const nextVersion = policy.currentVersion + 1;
  const now = new Date().toISOString();
  const effectiveDate = input.effectiveDate && /^\d{4}-\d{2}-\d{2}$/.test(input.effectiveDate)
    ? input.effectiveDate
    : policy.effectiveDate;
  const counselVerified = Boolean(input.verifiedByLegalCounsel);

  policy.title = input.title ? String(input.title).trim().slice(0, 100) : policy.title;
  policy.content = content;
  policy.status = nextStatus;
  policy.currentVersion = nextVersion;
  policy.effectiveDate = effectiveDate;
  if (input.reviewDueDate && /^\d{4}-\d{2}-\d{2}$/.test(input.reviewDueDate)) {
    policy.reviewDueDate = input.reviewDueDate;
  }
  policy.verifiedByLegalCounsel = counselVerified;
  policy.requiresLegalReview = !counselVerified;
  if (input.counselReviewNote) {
    policy.counselReviewNote = String(input.counselReviewNote).trim().slice(0, 400);
  }
  policy.updatedAt = now;
  policy.updatedBy = adminEmail;

  policy.versions.unshift({
    version: nextVersion,
    title: policy.title,
    content,
    status: nextStatus,
    effectiveDate,
    requiresLegalReview: !counselVerified,
    publishedBy: nextStatus === "published" ? adminEmail : undefined,
    publishedAt: nextStatus === "published" ? now : undefined,
    changeNote: String(input.changeNote || (nextStatus === "published" ? "Published policy version" : "Updated draft")).slice(0, 240),
  });
  if (policy.versions.length > 30) policy.versions = policy.versions.slice(0, 30);

  saveStore();
  appendGovernanceAudit({
    actor: adminEmail,
    action: nextStatus === "published" ? "policy_published" : "policy_draft_updated",
    affectedRecord: `policy:${slug}:v${nextVersion}`,
    result: "success",
    detail: `Policy "${policy.title}" v${nextVersion} (${nextStatus}, counselVerified=${counselVerified})`,
  });
  return { ok: true as const, policy };
}

export function recordCustomerPolicyAcceptance(params: {
  userId: string;
  email: string;
  policySlug: string;
}) {
  const slug = String(params.policySlug || "").trim().toLowerCase() as PolicySlug;
  const policy = store.policies[slug];
  if (!policy) return { ok: false as const, statusCode: 404, error: "Policy not found." };

  const existing = store.policyAcceptances.find(
    (a) => a.userId === params.userId && a.policySlug === slug && a.policyVersion === policy.currentVersion,
  );
  if (existing) return { ok: true as const, acceptance: existing, duplicate: true };

  const acceptance: PolicyAcceptanceRecord = {
    id: `acc_${crypto.randomBytes(5).toString("hex")}`,
    userId: params.userId,
    userEmailMasked: maskEmail(params.email),
    policySlug: slug,
    policyVersion: policy.currentVersion,
    acceptedAt: new Date().toISOString(),
  };
  store.policyAcceptances.unshift(acceptance);
  saveStore();
  appendGovernanceAudit({
    actor: maskEmail(params.email),
    action: "policy_accepted_by_customer",
    affectedRecord: `policy:${slug}:v${policy.currentVersion}`,
    result: "success",
    detail: `Customer acknowledged ${policy.title} v${policy.currentVersion}`,
  });
  return { ok: true as const, acceptance, duplicate: false };
}

export function getCustomerPolicyAcceptances(userId: string) {
  return store.policyAcceptances.filter((a) => a.userId === userId);
}

// === SUPPLIER & PRODUCT COMPLIANCE ===
export function upsertComplianceRecord(
  input: {
    id?: string;
    entityType: "supplier" | "product" | "subscription";
    entityId: string;
    entityName: string;
    supplierName: string;
    authorisationEvidence: string;
    productSource: string;
    authenticityInfo: string;
    applicableLicences: string;
    regionalAvailability: string[];
    restrictions: string;
    status: ComplianceStatus;
  },
  adminEmail: string,
) {
  const cleanEntityId = String(input.entityId || "").trim().slice(0, 80);
  if (!cleanEntityId) return { ok: false as const, statusCode: 400, error: "Entity ID is required." };

  // Never allow verifying a subscription or product without written authorisation evidence
  if (input.status === "verified" && String(input.authorisationEvidence || "").trim().length < 10) {
    appendGovernanceAudit({
      actor: adminEmail,
      action: "compliance_verification_blocked",
      affectedRecord: `${input.entityType}:${cleanEntityId}`,
      result: "blocked",
      detail: "Blocked marking compliance record verified without authorisation evidence.",
    });
    return {
      ok: false as const,
      statusCode: 400,
      error: "Authorisation evidence (minimum 10 characters) is required before marking a record verified.",
    };
  }

  const now = new Date().toISOString();
  const id = input.id || `cmp_${crypto.randomBytes(4).toString("hex")}`;
  const existingIdx = store.complianceRecords.findIndex(
    (r) => r.id === input.id || (r.entityType === input.entityType && r.entityId === cleanEntityId),
  );
  const record: ComplianceRecord = {
    id: existingIdx >= 0 ? store.complianceRecords[existingIdx].id : id,
    entityType: input.entityType,
    entityId: cleanEntityId,
    entityName: String(input.entityName || cleanEntityId).trim().slice(0, 120),
    supplierName: String(input.supplierName || "").trim().slice(0, 120),
    authorisationEvidence: String(input.authorisationEvidence || "").trim().slice(0, 400),
    productSource: String(input.productSource || "").trim().slice(0, 200),
    authenticityInfo: String(input.authenticityInfo || "").trim().slice(0, 240),
    applicableLicences: String(input.applicableLicences || "").trim().slice(0, 240),
    regionalAvailability: Array.isArray(input.regionalAvailability) ? input.regionalAvailability.map(String) : [],
    restrictions: String(input.restrictions || "").trim().slice(0, 300),
    status: input.status,
    verifiedAt: input.status === "verified" ? now : undefined,
    verifiedBy: input.status === "verified" ? adminEmail : undefined,
    updatedAt: now,
  };
  if (existingIdx >= 0) store.complianceRecords[existingIdx] = record;
  else store.complianceRecords.unshift(record);
  saveStore();
  appendGovernanceAudit({
    actor: adminEmail,
    action: "compliance_record_updated",
    affectedRecord: `${record.entityType}:${record.entityId}`,
    result: "success",
    detail: `Set compliance status "${record.status}" for ${record.entityName}`,
  });
  return { ok: true as const, record };
}

export function canActivateEntityForSale(entityType: "product" | "subscription", entityId: string): {
  allowed: boolean;
  reason?: string;
} {
  const rec = store.complianceRecords.find(
    (r) => r.entityType === entityType && r.entityId === entityId,
  );
  if (!rec) {
    return {
      allowed: false,
      reason: `No compliance verification record exists for ${entityType} "${entityId}".`,
    };
  }
  if (rec.status !== "verified") {
    return {
      allowed: false,
      reason: `${rec.entityName} cannot be activated for live sale (status: ${rec.status}).`,
    };
  }
  return { allowed: true };
}

// === PRIVACY & DATA GOVERNANCE ===
export function submitPrivacyRequest(params: {
  userId: string;
  email: string;
  requestType: PrivacyRequestType;
  details: string;
}) {
  const allowed: PrivacyRequestType[] = ["data_export", "data_deletion", "data_access", "marketing_objection"];
  if (!allowed.includes(params.requestType)) {
    return { ok: false as const, statusCode: 400, error: "Unsupported privacy request type." };
  }
  const now = new Date().toISOString();
  const rec: PrivacyRequestRecord = {
    id: `prv_${crypto.randomBytes(5).toString("hex")}`,
    userId: params.userId,
    userEmailMasked: maskEmail(params.email),
    requestType: params.requestType,
    details: String(params.details || "").trim().slice(0, 500),
    status: "open",
    createdAt: now,
    updatedAt: now,
  };
  store.privacyRequests.unshift(rec);
  saveStore();
  appendGovernanceAudit({
    actor: maskEmail(params.email),
    action: `privacy_request_${params.requestType}`,
    affectedRecord: rec.id,
    result: "success",
    detail: `Customer submitted ${params.requestType} request`,
  });
  return { ok: true as const, request: rec };
}

export function listCustomerPrivacyRequests(userId: string) {
  return store.privacyRequests.filter((r) => r.userId === userId);
}

export function resolvePrivacyRequest(
  requestId: string,
  input: { status: PrivacyRequestStatus; resolutionNote?: string },
  adminEmail: string,
) {
  const rec = store.privacyRequests.find((r) => r.id === requestId);
  if (!rec) return { ok: false as const, statusCode: 404, error: "Privacy request not found." };
  rec.status = input.status;
  rec.resolutionNote = String(input.resolutionNote || "").trim().slice(0, 400);
  rec.updatedAt = new Date().toISOString();
  rec.resolvedBy = adminEmail;
  saveStore();
  appendGovernanceAudit({
    actor: adminEmail,
    action: "privacy_request_resolved",
    affectedRecord: rec.id,
    result: "success",
    detail: `Updated privacy request ${rec.id} (${rec.requestType}) -> ${rec.status}`,
  });
  return { ok: true as const, request: rec };
}

// === PRIVATE BUSINESS DOCUMENT REGISTRY ===
export function upsertBusinessDocument(
  input: {
    id?: string;
    category: BusinessDocCategory;
    title: string;
    referenceCode: string;
    status: BusinessDocumentRecord["status"];
    ownerNote: string;
    expiryDate?: string;
  },
  adminEmail: string,
) {
  const now = new Date().toISOString();
  const title = String(input.title || "").trim().slice(0, 140);
  if (!title) return { ok: false as const, statusCode: 400, error: "Document title is required." };
  const existingIdx = input.id ? store.businessDocuments.findIndex((d) => d.id === input.id) : -1;
  const rec: BusinessDocumentRecord = {
    id: existingIdx >= 0 ? store.businessDocuments[existingIdx].id : `doc_${crypto.randomBytes(4).toString("hex")}`,
    category: input.category,
    title,
    referenceCode: String(input.referenceCode || "DOC-REF").trim().slice(0, 40),
    status: input.status,
    ownerNote: String(input.ownerNote || "").trim().slice(0, 300),
    expiryDate: input.expiryDate && /^\d{4}-\d{2}-\d{2}$/.test(input.expiryDate) ? input.expiryDate : undefined,
    recordedBy: adminEmail,
    recordedAt: now,
  };
  if (existingIdx >= 0) store.businessDocuments[existingIdx] = rec;
  else store.businessDocuments.unshift(rec);
  saveStore();
  appendGovernanceAudit({
    actor: adminEmail,
    action: "business_document_updated",
    affectedRecord: `${rec.id}:${rec.referenceCode}`,
    result: "success",
    detail: `Updated business document "${rec.title}" (${rec.status})`,
  });
  return { ok: true as const, document: rec };
}

// === RISK, IP & ADMIN OVERVIEW (REAL RECORDS ONLY) ===
export function getGovernanceOverview() {
  const policies = Object.values(store.policies);
  const suppliers = getAdminSuppliersOverview().suppliers;
  const unverifiedSuppliers = suppliers.filter((s) => s.isSandboxMock || s.connectionStatus !== "connected_live");
  const pendingCompliance = store.complianceRecords.filter((r) => r.status !== "verified");
  const policiesNeedingLegalReview = policies.filter((p) => !p.verifiedByLegalCounsel || p.status !== "published");
  const unresolvedPrivacyRequests = store.privacyRequests.filter(
    (r) => r.status === "open" || r.status === "in_review",
  );
  const missingDocuments = store.businessDocuments.filter((d) => d.status !== "verified");
  const chainStatus = verifyGovernanceAuditChain();

  return {
    brand: store.brand,
    policies,
    policyAcceptancesCount: store.policyAcceptances.length,
    complianceRecords: store.complianceRecords,
    privacyRequests: store.privacyRequests,
    businessDocuments: store.businessDocuments,
    auditChain: [...store.auditChain].reverse().slice(0, 60),
    auditIntegrity: chainStatus,
    ipProtectionSummary: {
      signedExpiringLinks: true,
      scriptUploadBlocking: true,
      revocationOnFullRefund: true,
      watermarkingImplemented: false,
      honestDisclosure:
        "Digital assets are protected via authenticated, short-lived signed links and upload extension checks. Dynamic PDF/media watermarking is not yet enabled, and no digital file can be made impossible to copy.",
    },
    riskSummary: {
      sourceNote: "All counts below are computed from live application records. No fabricated risk scores or synthetic incidents are generated.",
      unverifiedSuppliersCount: unverifiedSuppliers.length,
      productsOrSuppliersAwaitingCompliance: pendingCompliance.length,
      policiesAwaitingLegalReviewCount: policiesNeedingLegalReview.length,
      unresolvedPrivacyRequestsCount: unresolvedPrivacyRequests.length,
      missingOrUnverifiedDocumentsCount: missingDocuments.length,
      auditChainIntact: chainStatus.intact,
    },
  };
}
