import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDurableFirestoreReady, loadDurableStoreSnapshot, registerDurableHydrator, scheduleDurableStoreSave } from "./firebaseDurable.ts";
import { isEphemeralTmpAllowed } from "./durableCoordinator.ts";
import { getPublicSyncedCatalog } from "./suppliers.ts";
import { getPublicDigitalCatalog } from "./digital.ts";
import { getPublicSubscriptionCatalog } from "./subscriptions.ts";
import { getActiveFxInfoSync, evaluateRegionalProductAvailability, type MarketCode } from "./international.ts";
import { getAdminPaymentOverview } from "./payments.ts";
import { appendGovernanceAudit } from "./governance.ts";

// ============================================================================
// PHASE 26: AI-POWERED PRODUCT INTELLIGENCE, CATALOGUE MANAGEMENT & DISCOVERY
// ============================================================================
// Persisted to os.tmpdir() with 0600 permissions (matching Phases 11–25).
// Single-owner marketplace: only Super Admin may approve, publish, price,
// archive, or import products. AI suggestions NEVER auto-publish or alter
// live prices without explicit Super Admin approval.

const STORE_FILE = path.join(os.tmpdir(), "ogs-market-product-intel-v1.json");
const SUPPORTED_MARKETS: MarketCode[] = ["NG", "UK", "US"];
const KNOWN_TAXONOMY: Record<string, string[]> = {
  physical: [
    "Electronics",
    "Audio & Headphones",
    "Computers & Accessories",
    "Furniture",
    "Appliances",
    "Home & Kitchen",
    "Fashion",
    "Bags",
    "Shoes",
    "Office Supplies",
    "Health & Personal Care",
  ],
  digital: [
    "E-Books & Guides",
    "Business Templates",
    "Design Kits",
    "Productivity Tools",
    "Software & Assets",
    "Courses & Manuals",
  ],
  subscription: [
    "Creative Tools",
    "Streaming & Entertainment",
    "Productivity & AI",
    "Business Administration",
    "Cloud Storage",
  ],
};

const SYNONYM_GROUPS: string[][] = [
  ["headphones", "headset", "earphones", "earbuds", "audio", "anc", "wireless", "bluetooth", "sound"],
  ["chair", "chairs", "seating", "ergonomic", "office", "desk", "small spaces", "compact", "workspace", "furniture"],
  ["laptop", "computer", "pc", "notebook", "macbook", "tech", "gadget", "electronics"],
  ["digital", "ebook", "template", "pdf", "guide", "download", "kit", "toolkit", "spreadsheet"],
  ["business", "administration", "admin", "invoice", "accounting", "finance", "planner", "management", "operations"],
  ["subscription", "subscriptions", "plan", "membership", "monthly", "annual", "canva", "capcut", "netflix", "streaming", "software"],
  ["cheap", "affordable", "budget", "low cost", "value", "inexpensive", "economical"],
  ["available", "in stock", "ready", "active", "instant", "live"],
  ["bag", "bags", "backpack", "tote", "luggage", "fashion"],
  ["shoe", "shoes", "sneakers", "footwear", "boots"],
  ["kitchen", "blender", "appliance", "appliances", "home", "cooker"],
];

const ALLOWED_IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".avif"]);
const ALLOWED_IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);
const MAX_MEDIA_BYTES = 5 * 1024 * 1024; // 5 MB max for validated uploads

export type ManagedDivision = "physical" | "digital" | "subscription";
export type ManagedApprovalStatus = "draft" | "pending_review" | "approved_published" | "paused" | "archived";

export interface ProductMediaAsset {
  id: string;
  url: string;
  altText: string;
  order: number;
  widthPx?: number;
  heightPx?: number;
  mimeType?: string;
  sizeBytes?: number;
  optimizationHint: string;
  rightsConfirmed: boolean;
  rightsNote?: string;
  validatedAt: string;
}

export interface ProductSpecItem {
  label: string;
  value: string;
  verified?: boolean;
}

export interface ProductVariationItem {
  name: string;
  options: string[];
}

export interface ProductFaqItem {
  question: string;
  answer: string;
}

export interface ProductPriceHistoryEntry {
  id: string;
  changedAt: string;
  actorEmail: string;
  previousPriceUsd: number | null;
  newPriceUsd: number;
  previousCostUsd: number | null;
  newCostUsd: number | null;
  reason: string;
  mode: "manual_override" | "markup_rule" | "initial_create" | "import_staged";
}

export interface ProductAiDraftContent {
  generatedAt: string;
  generatorMode: "gemini_live" | "grounded_fallback";
  modelUsed?: string;
  title: string;
  shortDescription: string;
  detailedDescription: string;
  highlights: string[];
  specificationsSummary: string;
  seoTitle: string;
  seoDescription: string;
  searchKeywords: string[];
  faqs: ProductFaqItem[];
  requiresAdminReview: true;
  unverifiedClaimsWarning: string;
}

export interface ProductCategorySuggestion {
  suggestedAt: string;
  division: ManagedDivision;
  category: string;
  subcategory: string;
  confidence: number;
  matchedSignals: string[];
  rationale: string;
  status: "pending_approval" | "approved" | "rejected";
}

export interface ManagedCatalogProduct {
  id: string;
  sku?: string;
  title: string;
  shortDescription?: string;
  description: string;
  division: ManagedDivision;
  category: string;
  subcategory?: string;
  brand?: string;
  supplierId?: string;
  supplierName?: string;
  supplierProductId?: string;
  supplierCategoryRaw?: string;
  source: "manual" | "bulk_import" | "supplier_import" | "synced_overlay";
  approvalStatus: ManagedApprovalStatus;
  protectedRecord?: boolean;
  priceUsd: number;
  costUsd: number | null;
  markupType: "percent" | "fixed" | "manual";
  markupValue: number;
  manualPriceOverride: boolean;
  stockCount: number;
  availabilityVerified: boolean;
  availabilityNote?: string;
  shippingInfo?: string;
  warrantyVerified?: string;
  dimensions?: string;
  materials?: string;
  unavailableMarkets: MarketCode[];
  regionalPriceOverrides?: Partial<Record<MarketCode, number>>;
  specs: ProductSpecItem[];
  variations: ProductVariationItem[];
  highlights: string[];
  seoTitle?: string;
  seoDescription?: string;
  searchKeywords: string[];
  faqs: ProductFaqItem[];
  media: ProductMediaAsset[];
  infoExpiresAt?: string;
  duplicateOfProductId?: string;
  pendingAiDraft?: ProductAiDraftContent;
  pendingCategorySuggestion?: ProductCategorySuggestion;
  priceHistory: ProductPriceHistoryEntry[];
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
  isTestRecord?: boolean;
}

export interface ProductQualityBreakdownItem {
  criterion: string;
  pointsEarned: number;
  maxPoints: number;
  passed: boolean;
  note: string;
}

export interface ProductQualityReport {
  productId: string;
  title: string;
  division: ManagedDivision;
  score: number;
  maxScore: 100;
  grade: "complete" | "good" | "needs_attention" | "critical";
  issues: {
    code:
      | "missing_description"
      | "missing_images"
      | "duplicate_product"
      | "incomplete_specs"
      | "missing_supplier_info"
      | "invalid_price"
      | "missing_category"
      | "unverified_availability"
      | "unsupported_region"
      | "expired_info";
    severity: "warning" | "critical";
    message: string;
  }[];
  breakdown: ProductQualityBreakdownItem[];
}

export interface ProductPerformanceRecord {
  productId: string;
  views: number;
  searchImpressions: number;
  addToCartCount: number;
  purchases: number;
  refunds: number;
  lastStockChangeAt?: string;
  stockChangeCount: number;
  reviewCount: number;
  avgRating: number | null;
}

export interface ImportPreviewItem {
  tempId: string;
  rawTitle: string;
  normalizedTitle: string;
  division: ManagedDivision;
  category: string;
  subcategory?: string;
  brand?: string;
  supplierId?: string;
  supplierProductId?: string;
  sku?: string;
  priceUsd: number;
  costUsd: number | null;
  stockCount: number;
  imageUrl?: string;
  imageValid: boolean;
  imageIssue?: string;
  priceValid: boolean;
  priceIssue?: string;
  duplicateMatchId?: string;
  duplicateReason?: string;
  existingProtectedMatch: boolean;
  unavailableMarkets: MarketCode[];
  description: string;
  specs: ProductSpecItem[];
  legalNote: string;
}

export interface ImportBatchRecord {
  batchId: string;
  createdAt: string;
  createdBy: string;
  sourceType: "bulk_json" | "bulk_csv" | "supplier_feed";
  supplierId?: string;
  status: "preview_pending" | "committed" | "rejected";
  totalRows: number;
  validRows: number;
  duplicateRows: number;
  invalidRows: number;
  previewItems: ImportPreviewItem[];
  disclaimer: string;
}

interface PricingAlert {
  id: string;
  productId: string;
  title: string;
  severity: "warning" | "critical";
  code: "below_cost" | "thin_margin" | "invalid_price" | "missing_cost" | "stale_fx";
  message: string;
}

interface ProductIntelStore {
  version: 1;
  products: ManagedCatalogProduct[];
  performance: Record<string, ProductPerformanceRecord>;
  importBatches: ImportBatchRecord[];
  stockChangeLog: {
    id: string;
    productId: string;
    previousStock: number;
    newStock: number;
    changedBy: string;
    changedAt: string;
    reason: string;
  }[];
  searchQueryLogs: {
    query: string;
    parsedIntent: string;
    resultCount: number;
    at: string;
  }[];
}

function defaultStore(): ProductIntelStore {
  return {
    version: 1,
    products: [],
    performance: {},
    importBatches: [],
    stockChangeLog: [],
    searchQueryLogs: [],
  };
}

let store: ProductIntelStore = loadStore();

function loadStore(): ProductIntelStore {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(STORE_FILE, "utf8")) as Partial<ProductIntelStore>;
      if (raw && raw.version === 1 && Array.isArray(raw.products)) {
        return {
          version: 1,
          products: raw.products,
          performance: raw.performance && typeof raw.performance === "object" ? raw.performance : {},
          importBatches: Array.isArray(raw.importBatches) ? raw.importBatches : [],
          stockChangeLog: Array.isArray(raw.stockChangeLog) ? raw.stockChangeLog : [],
          searchQueryLogs: Array.isArray(raw.searchQueryLogs) ? raw.searchQueryLogs : [],
        };
      }
    }
  } catch (err) {
    console.error("ProductIntel store load fallback:", err instanceof Error ? err.message : err);
  }
  return defaultStore();
}

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<ProductIntelStore>>("product_intel_store");
  if (!snap || typeof snap !== "object") return;
  Object.assign(store, snap);
});

function saveStore(): void {
  try {
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("product_intel_store", store);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[productIntelligence] Refusing ephemeral /tmp write in production because durable Firestore is not ready.");
      return;
    }
    const tmp = `${STORE_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, STORE_FILE);
  } catch (err) {
    console.error("ProductIntel store save failed:", err instanceof Error ? err.message : err);
  }
}

// ============================================================================
// HELPERS: NORMALIZATION, LEVENSHTEIN, IMAGE & SAFE TEXT VALIDATION
// ============================================================================

function normalizeText(value: string): string {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function safeTrim(value: unknown, max = 500): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max);
}

function normalizeMarkets(input: unknown): MarketCode[] {
  if (!Array.isArray(input)) return [];
  const valid = new Set<MarketCode>();
  for (const m of input) {
    const up = String(m || "").trim().toUpperCase();
    if (SUPPORTED_MARKETS.includes(up as MarketCode)) valid.add(up as MarketCode);
  }
  return Array.from(valid);
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  if (Math.abs(m - n) > 3) return 4;
  const dp: number[] = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      dp[j] = Math.min(
        dp[j] + 1,
        dp[j - 1] + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      prev = temp;
    }
  }
  return dp[n];
}

export function validateMediaAssetInput(input: {
  url?: string;
  mimeType?: string;
  sizeBytes?: number;
  altText?: string;
  order?: number;
  widthPx?: number;
  heightPx?: number;
  rightsConfirmed?: boolean;
  rightsNote?: string;
}): { ok: true; asset: ProductMediaAsset } | { ok: false; error: string } {
  const rawUrl = safeTrim(input.url, 2048);
  if (!rawUrl) return { ok: false, error: "Image URL is required." };
  if (/^(javascript|vbscript|data:text\/html|data:image\/svg)/i.test(rawUrl)) {
    return { ok: false, error: "Unsafe or SVG script image URL rejected." };
  }
  let validProto = false;
  if (rawUrl.startsWith("https://") || rawUrl.startsWith("http://") || rawUrl.startsWith("/")) {
    validProto = true;
  } else if (/^data:image\/(jpeg|png|webp|avif);base64,/i.test(rawUrl)) {
    validProto = true;
  }
  if (!validProto) {
    return { ok: false, error: "Only https://, http://, relative asset paths, or JPEG/PNG/WebP/AVIF data URLs are allowed." };
  }

  const lowerPath = rawUrl.split("?")[0].split("#")[0].toLowerCase();
  if (lowerPath.endsWith(".svg") || lowerPath.endsWith(".exe") || lowerPath.endsWith(".html") || lowerPath.endsWith(".js")) {
    return { ok: false, error: "Unsupported or unsafe file extension rejected." };
  }

  const mime = safeTrim(input.mimeType, 80).toLowerCase();
  if (mime && !ALLOWED_IMAGE_MIME.has(mime)) {
    return { ok: false, error: `Unsupported MIME type '${mime}'. Allowed: JPEG, PNG, WebP, AVIF.` };
  }

  const sizeBytes = typeof input.sizeBytes === "number" && Number.isFinite(input.sizeBytes) ? input.sizeBytes : undefined;
  if (sizeBytes !== undefined && (sizeBytes <= 0 || sizeBytes > MAX_MEDIA_BYTES)) {
    return { ok: false, error: `Image size must be between 1 byte and ${MAX_MEDIA_BYTES / (1024 * 1024)} MB.` };
  }

  const ext = path.extname(lowerPath);
  const hintParts: string[] = [];
  if (ext && !ALLOWED_IMAGE_EXT.has(ext) && !rawUrl.startsWith("data:") && !rawUrl.includes("lh3.googleusercontent.com")) {
    hintParts.push("Consider converting to WebP/AVIF for faster storefront loading.");
  } else {
    hintParts.push("Prefer WebP/AVIF (<= 1600px wide) with lazy loading for optimal Core Web Vitals.");
  }
  if (sizeBytes && sizeBytes > 350 * 1024) {
    hintParts.push(`File is ${Math.round(sizeBytes / 1024)} KB — compress below 250 KB if possible.`);
  }
  if (!input.altText || !safeTrim(input.altText, 240)) {
    hintParts.push("Add descriptive alt text for accessibility and image SEO.");
  }

  return {
    ok: true,
    asset: {
      id: `img_${crypto.randomBytes(4).toString("hex")}`,
      url: rawUrl,
      altText: safeTrim(input.altText, 240),
      order: typeof input.order === "number" && Number.isFinite(input.order) ? Math.max(0, Math.floor(input.order)) : 0,
      widthPx: typeof input.widthPx === "number" && input.widthPx > 0 ? Math.round(input.widthPx) : undefined,
      heightPx: typeof input.heightPx === "number" && input.heightPx > 0 ? Math.round(input.heightPx) : undefined,
      mimeType: mime || undefined,
      sizeBytes,
      optimizationHint: hintParts.join(" "),
      rightsConfirmed: Boolean(input.rightsConfirmed),
      rightsNote: safeTrim(input.rightsNote, 240) || undefined,
      validatedAt: new Date().toISOString(),
    },
  };
}

// ============================================================================
// UNIFIED CATALOGUE SNAPSHOT (PUBLIC-SAFE VS ADMIN VIEW)
// ============================================================================

export interface UnifiedPublicCatalogItem {
  id: string;
  title: string;
  shortDescription?: string;
  description: string;
  division: ManagedDivision;
  category: string;
  subcategory?: string;
  brand?: string;
  priceUsd: number;
  stockCount: number;
  inStock: boolean;
  availabilityLabel: string;
  imageUrl?: string;
  galleryUrls?: string[];
  altText?: string;
  specs: ProductSpecItem[];
  variations: ProductVariationItem[];
  highlights: string[];
  dimensions?: string;
  materials?: string;
  warrantyVerified?: string;
  shippingInfo?: string;
  unavailableMarkets: MarketCode[];
  searchKeywords: string[];
  source: "managed" | "supplier_synced" | "digital_vault" | "subscription_verified";
  rating?: number | null;
  reviewsCount?: number;
}

function getAllUnifiedProductsInternal(): {
  publicItems: UnifiedPublicCatalogItem[];
  adminCostsById: Map<string, number | null>;
  allManagedIds: Set<string>;
} {
  const adminCostsById = new Map<string, number | null>();
  const publicItems: UnifiedPublicCatalogItem[] = [];
  const seenIds = new Set<string>();
  const allManagedIds = new Set<string>();

  // 1. Managed Phase 26 approved/published products (highest precedence for overlays)
  for (const p of store.products) {
    allManagedIds.add(p.id);
    adminCostsById.set(p.id, p.costUsd);
    if (p.approvalStatus !== "approved_published") continue;
    seenIds.add(p.id);
    const sortedMedia = [...p.media].sort((a, b) => a.order - b.order);
    const isDigitalOrSub = p.division !== "physical";
    const inStock = isDigitalOrSub ? p.availabilityVerified : p.stockCount > 0 && p.availabilityVerified;
    publicItems.push({
      id: p.id,
      title: p.title,
      shortDescription: p.shortDescription,
      description: p.description,
      division: p.division,
      category: p.category,
      subcategory: p.subcategory,
      brand: p.brand,
      priceUsd: p.priceUsd,
      stockCount: p.stockCount,
      inStock,
      availabilityLabel: !p.availabilityVerified
        ? "Availability Unverified"
        : isDigitalOrSub
          ? "Available (Instant Digital/Subscription)"
          : p.stockCount > 0
            ? `In Stock (${p.stockCount})`
            : "Out of Stock",
      imageUrl: sortedMedia[0]?.url,
      galleryUrls: sortedMedia.map((m) => m.url),
      altText: sortedMedia[0]?.altText || p.title,
      specs: p.specs,
      variations: p.variations,
      highlights: p.highlights,
      dimensions: p.dimensions,
      materials: p.materials,
      warrantyVerified: p.warrantyVerified,
      shippingInfo: p.shippingInfo,
      unavailableMarkets: p.unavailableMarkets,
      searchKeywords: p.searchKeywords,
      source: "managed",
      rating: store.performance[p.id]?.avgRating ?? null,
      reviewsCount: store.performance[p.id]?.reviewCount ?? 0,
    });
  }

  // 2. Existing synced physical supplier products (public-safe: STRIP costUsd!)
  try {
    const synced = getPublicSyncedCatalog();
    for (const s of synced.publishedProducts) {
      if (seenIds.has(s.productId)) continue;
      seenIds.add(s.productId);
      adminCostsById.set(s.productId, null);
      publicItems.push({
        id: s.productId,
        title: s.title,
        description: s.description || "",
        division: "physical",
        category: s.category,
        subcategory: s.subcategory,
        brand: s.brand,
        priceUsd: s.priceUsd,
        stockCount: s.stockCount ?? 0,
        inStock: (s.stockCount ?? 0) > 0,
        availabilityLabel: s.availabilityLabel,
        imageUrl: s.imageUrl,
        galleryUrls: s.galleryUrls || (s.imageUrl ? [s.imageUrl] : []),
        altText: s.title,
        specs: Array.isArray(s.specs) ? s.specs : [],
        variations: Array.isArray(s.variations) ? s.variations : [],
        highlights: [],
        shippingInfo: s.subtitle,
        unavailableMarkets: normalizeMarkets(s.unavailableMarkets),
        searchKeywords: [],
        source: "supplier_synced",
        rating: typeof s.rating === "number" ? s.rating : null,
        reviewsCount: typeof s.reviewsCount === "number" ? s.reviewsCount : 0,
      });
    }
  } catch {
    // Non-fatal if supplier ledger empty
  }

  // 3. Existing published digital products
  try {
    const digital = getPublicDigitalCatalog();
    for (const d of digital.publishedProducts) {
      if (seenIds.has(d.id)) continue;
      seenIds.add(d.id);
      adminCostsById.set(d.id, 0);
      publicItems.push({
        id: d.id,
        title: d.title,
        description: d.description || "",
        division: "digital",
        category: d.category,
        subcategory: d.subcategory,
        brand: d.brand,
        priceUsd: d.priceUsd,
        stockCount: d.stockCount ?? 999,
        inStock: true,
        availabilityLabel: d.availabilityLabel,
        imageUrl: d.imageUrl,
        galleryUrls: d.imageUrl ? [d.imageUrl] : [],
        altText: d.title,
        specs: Array.isArray(d.specs) ? d.specs : [],
        variations: [],
        highlights: [],
        unavailableMarkets: [],
        searchKeywords: [],
        source: "digital_vault",
        rating: typeof d.rating === "number" ? d.rating : null,
        reviewsCount: typeof d.reviewsCount === "number" ? d.reviewsCount : 0,
      });
    }
  } catch {
    // Non-fatal
  }

  // 4. Existing published authorised subscriptions
  try {
    const subs = getPublicSubscriptionCatalog();
    for (const sub of subs.publishedProducts) {
      if (seenIds.has(sub.id)) continue;
      seenIds.add(sub.id);
      adminCostsById.set(sub.id, null);
      publicItems.push({
        id: sub.id,
        title: sub.title,
        description: sub.description || "",
        division: "subscription",
        category: sub.category,
        subcategory: sub.subcategory,
        brand: sub.brand,
        priceUsd: sub.priceUsd,
        stockCount: sub.stockCount ?? 999,
        inStock: true,
        availabilityLabel: sub.availabilityLabel,
        imageUrl: undefined,
        galleryUrls: [],
        altText: sub.title,
        specs: Array.isArray(sub.specs) ? sub.specs : [],
        variations: [],
        highlights: [],
        shippingInfo: sub.durationLabel,
        unavailableMarkets: [],
        searchKeywords: [],
        source: "subscription_verified",
        rating: typeof sub.rating === "number" ? sub.rating : null,
        reviewsCount: typeof sub.reviewsCount === "number" ? sub.reviewsCount : 0,
      });
    }
  } catch {
    // Non-fatal
  }

  return { publicItems, adminCostsById, allManagedIds };
}

export function getPublicUnifiedDiscoveryCatalog(marketCode?: MarketCode) {
  const { publicItems } = getAllUnifiedProductsInternal();
  if (!marketCode) return publicItems;
  const visible: UnifiedPublicCatalogItem[] = [];
  for (const item of publicItems) {
    // Digital and subscription products are globally accessible and purchasable worldwide.
    if (item.division === "digital" || item.division === "subscription") {
      visible.push(item);
      continue;
    }
    // Physical products unavailable/unshippable in the selected market are hidden completely.
    if (item.unavailableMarkets.includes(marketCode)) {
      continue;
    }
    const regionalCheck = evaluateRegionalProductAvailability({
      marketCode,
      productId: item.id,
      division: item.division,
      basePriceUsd: item.priceUsd,
      title: item.title,
    });
    if (!regionalCheck.available) {
      continue;
    }
    visible.push({
      ...item,
      priceUsd: regionalCheck.effectivePriceUsd,
      inStock: item.inStock && regionalCheck.available,
    });
  }
  return visible;
}

// ============================================================================
// DUPLICATE DETECTION & CATEGORY SUGGESTION
// ============================================================================

export function findDuplicateProduct(candidate: {
  id?: string;
  title: string;
  sku?: string;
  supplierId?: string;
  supplierProductId?: string;
  division?: ManagedDivision;
}): { duplicateId?: string; reason?: string; isProtected: boolean } {
  const normTitle = normalizeText(candidate.title);
  const normSku = normalizeText(candidate.sku || "");
  const supKey = candidate.supplierId && candidate.supplierProductId
    ? `${candidate.supplierId}:${candidate.supplierProductId}`.toLowerCase()
    : "";

  for (const existing of store.products) {
    if (candidate.id && existing.id === candidate.id) continue;
    if (existing.approvalStatus === "archived") continue;
    if (supKey && existing.supplierId && existing.supplierProductId) {
      if (`${existing.supplierId}:${existing.supplierProductId}`.toLowerCase() === supKey) {
        return { duplicateId: existing.id, reason: `Matches supplier SKU ${supKey}`, isProtected: Boolean(existing.protectedRecord) };
      }
    }
    if (normSku && existing.sku && normalizeText(existing.sku) === normSku) {
      return { duplicateId: existing.id, reason: `Matches SKU '${existing.sku}'`, isProtected: Boolean(existing.protectedRecord) };
    }
    const existNormTitle = normalizeText(existing.title);
    if (normTitle && existNormTitle && normTitle === existNormTitle && (!candidate.division || existing.division === candidate.division)) {
      return { duplicateId: existing.id, reason: `Exact normalized title match ('${existing.title}')`, isProtected: Boolean(existing.protectedRecord) };
    }
  }

  // Also check existing synced/digital/subscription catalogs
  const { publicItems } = getAllUnifiedProductsInternal();
  for (const item of publicItems) {
    if (candidate.id && item.id === candidate.id) continue;
    if (normTitle && normalizeText(item.title) === normTitle && (!candidate.division || item.division === candidate.division)) {
      return { duplicateId: item.id, reason: `Matches live catalog item '${item.title}'`, isProtected: true };
    }
  }

  return { isProtected: false };
}

export function suggestProductCategory(input: {
  title: string;
  description?: string;
  supplierCategory?: string;
  divisionHint?: ManagedDivision;
  specs?: ProductSpecItem[];
}): ProductCategorySuggestion {
  const combined = normalizeText([
    input.title,
    input.supplierCategory || "",
    input.description || "",
    ...(input.specs || []).map((s) => `${s.label} ${s.value}`),
  ].join(" "));

  const rules: { division: ManagedDivision; category: string; subcategory: string; terms: string[] }[] = [
    { division: "subscription", category: "Creative Tools", subcategory: "Design & Video Subscriptions", terms: ["canva", "capcut", "adobe", "subscription", "creative plan", "design pro"] },
    { division: "subscription", category: "Streaming & Entertainment", subcategory: "Entertainment Plans", terms: ["netflix", "streaming", "movie", "music plan", "spotify"] },
    { division: "subscription", category: "Business Administration", subcategory: "Workspace Plans", terms: ["office 365", "microsoft", "workspace", "notion", "business plan", "productivity subscription"] },
    { division: "digital", category: "Business Templates", subcategory: "Administration & Finance", terms: ["template", "invoice", "spreadsheet", "business administration", "ebook", "workbook", "pdf", "guide", "digital download", "notion template", "checklist", "planner"] },
    { division: "digital", category: "Design Kits", subcategory: "UI & Graphic Assets", terms: ["design kit", "figma", "icon pack", "mockup", "social media kit", "font", "digital kit"] },
    { division: "digital", category: "Courses & Manuals", subcategory: "Training & Guides", terms: ["course", "manual", "handbook", "playbook", "tutorial", "blueprint"] },
    { division: "physical", category: "Electronics", subcategory: "Audio & Headphones", terms: ["headphone", "headphones", "earbuds", "earphone", "speaker", "anc", "bluetooth", "audio", "wireless"] },
    { division: "physical", category: "Computers & Accessories", subcategory: "Peripherals", terms: ["laptop", "keyboard", "mouse", "monitor", "usb", "webcam", "tablet", "computer"] },
    { division: "physical", category: "Furniture", subcategory: "Office Seating & Desks", terms: ["chair", "desk", "ergonomic", "sofa", "shelf", "table", "furniture", "small space", "office chair"] },
    { division: "physical", category: "Home & Kitchen", subcategory: "Appliances", terms: ["blender", "kettle", "cooker", "kitchen", "appliance", "microwave", "vacuum", "toaster"] },
    { division: "physical", category: "Fashion", subcategory: "Bags & Footwear", terms: ["bag", "backpack", "tote", "shoe", "sneaker", "boot", "wallet", "belt", "watch"] },
  ];

  let best = {
    division: (input.divisionHint || "physical") as ManagedDivision,
    category: KNOWN_TAXONOMY[input.divisionHint || "physical"][0],
    subcategory: "General",
    score: 0,
    matchedSignals: [] as string[],
  };

  for (const rule of rules) {
    const hits = rule.terms.filter((t) => combined.includes(t));
    let score = hits.length * 2;
    if (input.divisionHint && rule.division === input.divisionHint && hits.length > 0) score += 1.5;
    if (score > best.score) {
      best = {
        division: input.divisionHint || rule.division,
        category: rule.category,
        subcategory: rule.subcategory,
        score,
        matchedSignals: hits,
      };
    }
  }

  const confidence = best.score === 0 ? 0.25 : Math.min(0.95, Number((0.45 + best.score * 0.1).toFixed(2)));
  return {
    suggestedAt: new Date().toISOString(),
    division: best.division,
    category: best.category,
    subcategory: best.subcategory,
    confidence,
    matchedSignals: best.matchedSignals,
    rationale: best.matchedSignals.length > 0
      ? `Matched catalogue taxonomy signals: ${best.matchedSignals.join(", ")}. Requires Super Admin approval before publishing.`
      : "No strong taxonomy keywords matched; defaulted conservatively and flagged for manual Super Admin classification.",
    status: "pending_approval",
  };
}

// ============================================================================
// CRUD, PRICING INTELLIGENCE, MEDIA & APPROVAL CONTROLS
// ============================================================================

function computePriceFromRules(params: {
  priceUsd?: number;
  costUsd: number | null;
  markupType: "percent" | "fixed" | "manual";
  markupValue: number;
  manualPriceOverride: boolean;
}): { ok: true; priceUsd: number } | { ok: false; error: string } {
  if (params.costUsd !== null && (!Number.isFinite(params.costUsd) || params.costUsd < 0)) {
    return { ok: false, error: "Supplier cost must be a non-negative finite number." };
  }
  if (!Number.isFinite(params.markupValue) || params.markupValue < 0) {
    return { ok: false, error: "Markup value must be a non-negative finite number." };
  }

  if (params.manualPriceOverride || params.markupType === "manual" || params.costUsd === null) {
    if (typeof params.priceUsd !== "number" || !Number.isFinite(params.priceUsd) || params.priceUsd <= 0) {
      return { ok: false, error: "Selling price must be a positive finite USD amount." };
    }
    return { ok: true, priceUsd: Number(params.priceUsd.toFixed(2)) };
  }

  const computed = params.markupType === "percent"
    ? params.costUsd * (1 + params.markupValue / 100)
    : params.costUsd + params.markupValue;
  if (!Number.isFinite(computed) || computed <= 0) {
    return { ok: false, error: "Computed price from cost + markup must be > $0." };
  }
  return { ok: true, priceUsd: Number(computed.toFixed(2)) };
}

export function createManagedProduct(input: {
  title: string;
  shortDescription?: string;
  description?: string;
  division: ManagedDivision;
  category?: string;
  subcategory?: string;
  brand?: string;
  sku?: string;
  supplierId?: string;
  supplierName?: string;
  supplierProductId?: string;
  supplierCategoryRaw?: string;
  source?: ManagedCatalogProduct["source"];
  priceUsd?: number;
  costUsd?: number | null;
  markupType?: "percent" | "fixed" | "manual";
  markupValue?: number;
  manualPriceOverride?: boolean;
  stockCount?: number;
  availabilityVerified?: boolean;
  availabilityNote?: string;
  shippingInfo?: string;
  warrantyVerified?: string;
  dimensions?: string;
  materials?: string;
  unavailableMarkets?: MarketCode[];
  regionalPriceOverrides?: Partial<Record<MarketCode, number>>;
  specs?: ProductSpecItem[];
  variations?: ProductVariationItem[];
  highlights?: string[];
  media?: { url: string; altText?: string; mimeType?: string; sizeBytes?: number; rightsConfirmed?: boolean; rightsNote?: string }[];
  infoExpiresAt?: string;
  protectedRecord?: boolean;
  approvalStatus?: ManagedApprovalStatus;
  isTestRecord?: boolean;
}, actorEmail: string): { ok: true; product: ManagedCatalogProduct; duplicateWarning?: string } | { ok: false; statusCode: number; error: string } {
  const title = safeTrim(input.title, 140);
  if (title.length < 3) return { ok: false, statusCode: 400, error: "Product title must be at least 3 characters." };

  const division: ManagedDivision = ["physical", "digital", "subscription"].includes(input.division)
    ? input.division
    : "physical";

  const costUsd = typeof input.costUsd === "number" && Number.isFinite(input.costUsd) ? Number(input.costUsd.toFixed(2)) : null;
  const markupType = input.markupType || (input.manualPriceOverride ? "manual" : "percent");
  const markupValue = typeof input.markupValue === "number" ? input.markupValue : 0;
  const manualPriceOverride = Boolean(input.manualPriceOverride ?? markupType === "manual");

  const priceRes = computePriceFromRules({
    priceUsd: input.priceUsd,
    costUsd,
    markupType,
    markupValue,
    manualPriceOverride,
  });
  if (!priceRes.ok) return { ok: false, statusCode: 400, error: priceRes.error };

  const mediaAssets: ProductMediaAsset[] = [];
  if (Array.isArray(input.media)) {
    for (let i = 0; i < input.media.length; i++) {
      const m = validateMediaAssetInput({ ...input.media[i], order: i });
      if (!m.ok) return { ok: false, statusCode: 400, error: `Media item #${i + 1}: ${m.error}` };
      mediaAssets.push(m.asset);
    }
  }

  const dup = findDuplicateProduct({
    title,
    sku: input.sku,
    supplierId: input.supplierId,
    supplierProductId: input.supplierProductId,
    division,
  });

  // Never allow unverified supplier/bulk imports to auto-publish!
  const requestedStatus: ManagedApprovalStatus = input.approvalStatus || "draft";
  const safeStatus: ManagedApprovalStatus =
    (input.source === "supplier_import" || input.source === "bulk_import") && requestedStatus === "approved_published"
      ? "pending_review"
      : requestedStatus;

  const now = new Date().toISOString();
  const id = `prd_${crypto.randomBytes(5).toString("hex")}`;
  const suggestion = suggestProductCategory({
    title,
    description: input.description,
    supplierCategory: input.supplierCategoryRaw,
    divisionHint: division,
    specs: input.specs,
  });

  const product: ManagedCatalogProduct = {
    id,
    sku: safeTrim(input.sku, 64) || undefined,
    title,
    shortDescription: safeTrim(input.shortDescription, 280) || undefined,
    description: safeTrim(input.description, 4000),
    division,
    category: safeTrim(input.category, 80) || "",
    subcategory: safeTrim(input.subcategory, 80) || undefined,
    brand: safeTrim(input.brand, 80) || undefined,
    supplierId: safeTrim(input.supplierId, 80) || undefined,
    supplierName: safeTrim(input.supplierName, 120) || undefined,
    supplierProductId: safeTrim(input.supplierProductId, 100) || undefined,
    supplierCategoryRaw: safeTrim(input.supplierCategoryRaw, 120) || undefined,
    source: input.source || "manual",
    approvalStatus: safeStatus,
    protectedRecord: Boolean(input.protectedRecord),
    priceUsd: priceRes.priceUsd,
    costUsd,
    markupType,
    markupValue,
    manualPriceOverride,
    stockCount: Math.max(0, Math.floor(Number(input.stockCount ?? (division === "physical" ? 0 : 999)) || 0)),
    availabilityVerified: Boolean(input.availabilityVerified),
    availabilityNote: safeTrim(input.availabilityNote, 240) || undefined,
    shippingInfo: safeTrim(input.shippingInfo, 240) || undefined,
    warrantyVerified: safeTrim(input.warrantyVerified, 160) || undefined,
    dimensions: safeTrim(input.dimensions, 160) || undefined,
    materials: safeTrim(input.materials, 200) || undefined,
    unavailableMarkets: normalizeMarkets(input.unavailableMarkets),
    regionalPriceOverrides: input.regionalPriceOverrides,
    specs: Array.isArray(input.specs)
      ? input.specs
          .map((s) => ({
            label: safeTrim(s.label, 80),
            value: safeTrim(s.value, 240),
            verified: Boolean(s.verified),
          }))
          .filter((s) => s.label && s.value)
      : [],
    variations: Array.isArray(input.variations)
      ? input.variations
          .map((v) => ({
            name: safeTrim(v.name, 60),
            options: Array.isArray(v.options) ? v.options.map((o) => safeTrim(o, 60)).filter(Boolean) : [],
          }))
          .filter((v) => v.name && v.options.length > 0)
      : [],
    highlights: Array.isArray(input.highlights)
      ? input.highlights.map((h) => safeTrim(h, 180)).filter(Boolean)
      : [],
    searchKeywords: [],
    faqs: [],
    media: mediaAssets,
    infoExpiresAt: safeTrim(input.infoExpiresAt, 40) || undefined,
    duplicateOfProductId: dup.duplicateId,
    pendingCategorySuggestion: !input.category ? suggestion : undefined,
    priceHistory: [
      {
        id: `ph_${crypto.randomBytes(4).toString("hex")}`,
        changedAt: now,
        actorEmail,
        previousPriceUsd: null,
        newPriceUsd: priceRes.priceUsd,
        previousCostUsd: null,
        newCostUsd: costUsd,
        reason: input.source === "supplier_import" ? "Staged supplier import pricing" : "Initial product creation",
        mode: input.source === "supplier_import" ? "import_staged" : manualPriceOverride ? "manual_override" : "initial_create",
      },
    ],
    createdAt: now,
    updatedAt: now,
    updatedBy: actorEmail,
    isTestRecord: Boolean(input.isTestRecord),
  };

  store.products.unshift(product);
  saveStore();
  appendGovernanceAudit({
    actor: actorEmail,
    action: "product_intel_created",
    affectedRecord: id,
    result: "success",
    detail: `Created managed product '${title}' (${division}, status=${safeStatus}).`,
  });

  return {
    ok: true,
    product,
    duplicateWarning: dup.duplicateId ? `${dup.reason} (${dup.duplicateId})` : undefined,
  };
}

export function updateManagedProduct(
  productId: string,
  patch: Partial<{
    title: string;
    shortDescription: string;
    description: string;
    division: ManagedDivision;
    category: string;
    subcategory: string;
    brand: string;
    sku: string;
    supplierId: string;
    supplierName: string;
    stockCount: number;
    availabilityVerified: boolean;
    availabilityNote: string;
    shippingInfo: string;
    warrantyVerified: string;
    dimensions: string;
    materials: string;
    unavailableMarkets: MarketCode[];
    specs: ProductSpecItem[];
    variations: ProductVariationItem[];
    highlights: string[];
    seoTitle: string;
    seoDescription: string;
    searchKeywords: string[];
    faqs: ProductFaqItem[];
    infoExpiresAt: string;
    protectedRecord: boolean;
    approvalStatus: ManagedApprovalStatus;
  }>,
  actorEmail: string,
): { ok: true; product: ManagedCatalogProduct } | { ok: false; statusCode: number; error: string } {
  const product = store.products.find((p) => p.id === productId);
  if (!product) return { ok: false, statusCode: 404, error: "Managed product not found." };

  const prevStock = product.stockCount;
  if (patch.title !== undefined) {
    const t = safeTrim(patch.title, 140);
    if (t.length < 3) return { ok: false, statusCode: 400, error: "Product title must be at least 3 characters." };
    product.title = t;
  }
  if (patch.shortDescription !== undefined) product.shortDescription = safeTrim(patch.shortDescription, 280);
  if (patch.description !== undefined) product.description = safeTrim(patch.description, 4000);
  if (patch.division !== undefined && ["physical", "digital", "subscription"].includes(patch.division)) {
    product.division = patch.division;
  }
  if (patch.category !== undefined) product.category = safeTrim(patch.category, 80);
  if (patch.subcategory !== undefined) product.subcategory = safeTrim(patch.subcategory, 80);
  if (patch.brand !== undefined) product.brand = safeTrim(patch.brand, 80);
  if (patch.sku !== undefined) product.sku = safeTrim(patch.sku, 64);
  if (patch.supplierId !== undefined) product.supplierId = safeTrim(patch.supplierId, 80);
  if (patch.supplierName !== undefined) product.supplierName = safeTrim(patch.supplierName, 120);
  if (patch.availabilityVerified !== undefined) product.availabilityVerified = Boolean(patch.availabilityVerified);
  if (patch.availabilityNote !== undefined) product.availabilityNote = safeTrim(patch.availabilityNote, 240);
  if (patch.shippingInfo !== undefined) product.shippingInfo = safeTrim(patch.shippingInfo, 240);
  if (patch.warrantyVerified !== undefined) product.warrantyVerified = safeTrim(patch.warrantyVerified, 160);
  if (patch.dimensions !== undefined) product.dimensions = safeTrim(patch.dimensions, 160);
  if (patch.materials !== undefined) product.materials = safeTrim(patch.materials, 200);
  if (patch.unavailableMarkets !== undefined) product.unavailableMarkets = normalizeMarkets(patch.unavailableMarkets);
  if (patch.seoTitle !== undefined) product.seoTitle = safeTrim(patch.seoTitle, 120);
  if (patch.seoDescription !== undefined) product.seoDescription = safeTrim(patch.seoDescription, 240);
  if (patch.infoExpiresAt !== undefined) product.infoExpiresAt = safeTrim(patch.infoExpiresAt, 40) || undefined;
  if (patch.protectedRecord !== undefined) product.protectedRecord = Boolean(patch.protectedRecord);

  if (Array.isArray(patch.specs)) {
    product.specs = patch.specs
      .map((s) => ({ label: safeTrim(s.label, 80), value: safeTrim(s.value, 240), verified: Boolean(s.verified) }))
      .filter((s) => s.label && s.value);
  }
  if (Array.isArray(patch.variations)) {
    product.variations = patch.variations
      .map((v) => ({ name: safeTrim(v.name, 60), options: (v.options || []).map((o) => safeTrim(o, 60)).filter(Boolean) }))
      .filter((v) => v.name && v.options.length > 0);
  }
  if (Array.isArray(patch.highlights)) {
    product.highlights = patch.highlights.map((h) => safeTrim(h, 180)).filter(Boolean);
  }
  if (Array.isArray(patch.searchKeywords)) {
    product.searchKeywords = patch.searchKeywords.map((k) => safeTrim(k, 60).toLowerCase()).filter(Boolean);
  }
  if (Array.isArray(patch.faqs)) {
    product.faqs = patch.faqs
      .map((f) => ({ question: safeTrim(f.question, 220), answer: safeTrim(f.answer, 600) }))
      .filter((f) => f.question && f.answer);
  }

  if (typeof patch.stockCount === "number" && Number.isFinite(patch.stockCount)) {
    const newStock = Math.max(0, Math.floor(patch.stockCount));
    if (newStock !== prevStock) {
      product.stockCount = newStock;
      store.stockChangeLog.unshift({
        id: `stk_${crypto.randomBytes(4).toString("hex")}`,
        productId,
        previousStock: prevStock,
        newStock,
        changedBy: actorEmail,
        changedAt: new Date().toISOString(),
        reason: "Admin stock adjustment",
      });
      const perf = ensurePerf(productId);
      perf.lastStockChangeAt = new Date().toISOString();
      perf.stockChangeCount += 1;
    }
  }

  if (patch.approvalStatus !== undefined) {
    if (patch.approvalStatus === "approved_published") {
      // Gate publication on basic data integrity
      if (!product.category || !product.description || product.priceUsd <= 0) {
        return {
          ok: false,
          statusCode: 400,
          error: "Cannot publish product without a valid category, description, and positive USD price.",
        };
      }
      if (!product.availabilityVerified) {
        return {
          ok: false,
          statusCode: 400,
          error: "Please verify stock/availability before publishing this product live.",
        };
      }
    }
    product.approvalStatus = patch.approvalStatus;
  }

  product.updatedAt = new Date().toISOString();
  product.updatedBy = actorEmail;
  saveStore();
  appendGovernanceAudit({
    actor: actorEmail,
    action: patch.approvalStatus === "archived" ? "product_intel_archived" : "product_intel_updated",
    affectedRecord: productId,
    result: "success",
    detail: `Updated managed product '${product.title}' (status=${product.approvalStatus}).`,
  });
  return { ok: true, product };
}

export function updateManagedProductPricing(
  productId: string,
  params: {
    costUsd?: number | null;
    markupType?: "percent" | "fixed" | "manual";
    markupValue?: number;
    manualPriceOverride?: boolean;
    priceUsd?: number;
    regionalPriceOverrides?: Partial<Record<MarketCode, number>>;
    reason?: string;
  },
  actorEmail: string,
): { ok: true; product: ManagedCatalogProduct; marginUsd: number | null; marginPercent: number | null } | { ok: false; statusCode: number; error: string } {
  const product = store.products.find((p) => p.id === productId);
  if (!product) return { ok: false, statusCode: 404, error: "Managed product not found." };

  const newCost = params.costUsd === undefined ? product.costUsd : params.costUsd === null ? null : Number(Number(params.costUsd).toFixed(2));
  const markupType = params.markupType ?? product.markupType;
  const markupValue = params.markupValue ?? product.markupValue;
  const manualOverride = params.manualPriceOverride ?? product.manualPriceOverride;

  const computed = computePriceFromRules({
    priceUsd: params.priceUsd ?? product.priceUsd,
    costUsd: newCost,
    markupType,
    markupValue,
    manualPriceOverride: manualOverride,
  });
  if (!computed.ok) return { ok: false, statusCode: 400, error: computed.error };

  if (params.regionalPriceOverrides) {
    const cleanOverrides: Partial<Record<MarketCode, number>> = {};
    for (const m of SUPPORTED_MARKETS) {
      const val = params.regionalPriceOverrides[m];
      if (val !== undefined && val !== null) {
        if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) {
          return { ok: false, statusCode: 400, error: `Invalid regional price override for ${m}.` };
        }
        cleanOverrides[m] = Number(val.toFixed(2));
      }
    }
    product.regionalPriceOverrides = cleanOverrides;
  }

  const entry: ProductPriceHistoryEntry = {
    id: `ph_${crypto.randomBytes(4).toString("hex")}`,
    changedAt: new Date().toISOString(),
    actorEmail,
    previousPriceUsd: product.priceUsd,
    newPriceUsd: computed.priceUsd,
    previousCostUsd: product.costUsd,
    newCostUsd: newCost,
    reason: safeTrim(params.reason, 200) || "Super Admin pricing update",
    mode: manualOverride ? "manual_override" : "markup_rule",
  };
  product.costUsd = newCost;
  product.markupType = markupType;
  product.markupValue = markupValue;
  product.manualPriceOverride = manualOverride;
  product.priceUsd = computed.priceUsd;
  product.priceHistory.unshift(entry);
  product.priceHistory = product.priceHistory.slice(0, 50);
  product.updatedAt = entry.changedAt;
  product.updatedBy = actorEmail;
  saveStore();

  appendGovernanceAudit({
    actor: actorEmail,
    action: "product_intel_pricing_updated",
    affectedRecord: productId,
    result: "success",
    detail: `Updated price $${entry.previousPriceUsd} -> $${entry.newPriceUsd} (${entry.mode}).`,
  });

  const marginUsd = product.costUsd !== null ? Number((product.priceUsd - product.costUsd).toFixed(2)) : null;
  const marginPercent = product.costUsd !== null && product.priceUsd > 0
    ? Number((((product.priceUsd - product.costUsd) / product.priceUsd) * 100).toFixed(1))
    : null;

  return { ok: true, product, marginUsd, marginPercent };
}

export function updateManagedProductMedia(
  productId: string,
  mediaItems: { url: string; altText?: string; order?: number; mimeType?: string; sizeBytes?: number; widthPx?: number; heightPx?: number; rightsConfirmed?: boolean; rightsNote?: string }[],
  actorEmail: string,
): { ok: true; product: ManagedCatalogProduct } | { ok: false; statusCode: number; error: string } {
  const product = store.products.find((p) => p.id === productId);
  if (!product) return { ok: false, statusCode: 404, error: "Managed product not found." };
  if (!Array.isArray(mediaItems) || mediaItems.length > 12) {
    return { ok: false, statusCode: 400, error: "Provide an array of up to 12 media assets." };
  }
  const validated: ProductMediaAsset[] = [];
  for (let i = 0; i < mediaItems.length; i++) {
    const res = validateMediaAssetInput({ ...mediaItems[i], order: mediaItems[i].order ?? i });
    if (!res.ok) return { ok: false, statusCode: 400, error: `Media #${i + 1}: ${res.error}` };
    validated.push(res.asset);
  }
  validated.sort((a, b) => a.order - b.order);
  product.media = validated.map((item, idx) => ({ ...item, order: idx }));
  product.updatedAt = new Date().toISOString();
  product.updatedBy = actorEmail;
  saveStore();
  appendGovernanceAudit({
    actor: actorEmail,
    action: "product_intel_media_updated",
    affectedRecord: productId,
    result: "success",
    detail: `Updated gallery (${product.media.length} validated media assets).`,
  });
  return { ok: true, product };
}

// ============================================================================
// AI DESCRIPTION GENERATOR (STRICT GROUNDING, APPROVAL REQUIRED)
// ============================================================================

export function buildGroundedProductDraftFallback(product: {
  title: string;
  division: ManagedDivision;
  category: string;
  subcategory?: string;
  brand?: string;
  description?: string;
  specs?: ProductSpecItem[];
  dimensions?: string;
  materials?: string;
  warrantyVerified?: string;
  shippingInfo?: string;
}): ProductAiDraftContent {
  const verifiedSpecs = (product.specs || []).filter((s) => s.label && s.value);
  const specLines = verifiedSpecs.map((s) => `${s.label}: ${s.value}`);
  if (product.dimensions) specLines.push(`Dimensions: ${product.dimensions}`);
  if (product.materials) specLines.push(`Materials: ${product.materials}`);
  if (product.warrantyVerified) specLines.push(`Verified Warranty: ${product.warrantyVerified}`);

  const baseDesc = safeTrim(product.description, 800);
  const shortDesc = baseDesc
    ? baseDesc.slice(0, 155)
    : `${product.title} — ${product.division} item listed under ${product.category || "Pending Classification"}${product.brand ? ` by ${product.brand}` : ""}.`;

  const detailedDesc = [
    baseDesc || `${product.title} is listed in the OGS Market ${product.division} catalogue.`,
    specLines.length > 0 ? `Verified specifications provided: ${specLines.join("; ")}.` : "No technical specifications have been verified yet — review before publishing.",
    product.shippingInfo ? `Fulfilment note: ${product.shippingInfo}.` : "",
  ]
    .filter(Boolean)
    .join(" ");

  const keywords = Array.from(
    new Set(
      normalizeText(`${product.title} ${product.brand || ""} ${product.category} ${product.subcategory || ""} ${product.division}`)
        .split(" ")
        .filter((w) => w.length >= 3),
    ),
  ).slice(0, 10);

  return {
    generatedAt: new Date().toISOString(),
    generatorMode: "grounded_fallback",
    title: product.title.slice(0, 70),
    shortDescription: shortDesc,
    detailedDescription: detailedDesc,
    highlights: [
      `Division: ${product.division}`,
      product.category ? `Category: ${product.category}${product.subcategory ? ` / ${product.subcategory}` : ""}` : "Category pending verification",
      product.brand ? `Brand: ${product.brand}` : "Brand not specified",
      ...specLines.slice(0, 4),
    ],
    specificationsSummary: specLines.length > 0
      ? specLines.join(" | ")
      : "No verified technical specifications supplied.",
    seoTitle: `${product.title} | OGS Market`.slice(0, 60),
    seoDescription: shortDesc.slice(0, 155),
    searchKeywords: keywords,
    faqs: [
      {
        question: `What is included with ${product.title}?`,
        answer: specLines.length > 0
          ? `Based strictly on verified listing records: ${specLines.join("; ")}.`
          : "Details are limited to the verified product description. Contact support before purchasing if you need extra specs.",
      },
      {
        question: "Does this listing carry a verified warranty?",
        answer: product.warrantyVerified
          ? `Verified warranty information: ${product.warrantyVerified}.`
          : "No warranty has been verified on this listing yet.",
      },
    ],
    requiresAdminReview: true,
    unverifiedClaimsWarning: "Grounded strictly in provided fields. Do NOT add unverified certifications, warranties, origins, or performance claims without supplier documentation.",
  };
}

export function saveAiDraftToProduct(productId: string, draft: ProductAiDraftContent): ManagedCatalogProduct | null {
  const product = store.products.find((p) => p.id === productId);
  if (!product) return null;
  product.pendingAiDraft = draft;
  product.updatedAt = new Date().toISOString();
  saveStore();
  return product;
}

export function applyApprovedAiDraft(
  productId: string,
  actorEmail: string,
  approve: boolean,
): { ok: true; product: ManagedCatalogProduct } | { ok: false; statusCode: number; error: string } {
  const product = store.products.find((p) => p.id === productId);
  if (!product) return { ok: false, statusCode: 404, error: "Managed product not found." };
  if (!product.pendingAiDraft) return { ok: false, statusCode: 400, error: "No pending AI draft to review." };

  if (approve) {
    const d = product.pendingAiDraft;
    product.shortDescription = d.shortDescription;
    product.description = d.detailedDescription;
    product.highlights = d.highlights;
    product.seoTitle = d.seoTitle;
    product.seoDescription = d.seoDescription;
    product.searchKeywords = d.searchKeywords;
    product.faqs = d.faqs;
  }
  product.pendingAiDraft = undefined;
  product.updatedAt = new Date().toISOString();
  product.updatedBy = actorEmail;
  saveStore();
  appendGovernanceAudit({
    actor: actorEmail,
    action: "product_intel_ai_generated",
    affectedRecord: productId,
    result: "success",
    detail: approve ? "Super Admin approved and applied AI draft content." : "Super Admin rejected AI draft content.",
  });
  return { ok: true, product };
}

export function approveCategorySuggestion(
  productId: string,
  actorEmail: string,
  decision: "approve" | "reject",
  override?: { category?: string; subcategory?: string },
): { ok: true; product: ManagedCatalogProduct } | { ok: false; statusCode: number; error: string } {
  const product = store.products.find((p) => p.id === productId);
  if (!product) return { ok: false, statusCode: 404, error: "Managed product not found." };
  const suggestion = product.pendingCategorySuggestion || suggestProductCategory({
    title: product.title,
    description: product.description,
    supplierCategory: product.supplierCategoryRaw,
    divisionHint: product.division,
    specs: product.specs,
  });

  if (decision === "approve") {
    product.division = suggestion.division;
    product.category = safeTrim(override?.category || suggestion.category, 80);
    product.subcategory = safeTrim(override?.subcategory || suggestion.subcategory, 80);
    product.pendingCategorySuggestion = { ...suggestion, status: "approved" };
  } else {
    product.pendingCategorySuggestion = { ...suggestion, status: "rejected" };
  }
  product.updatedAt = new Date().toISOString();
  product.updatedBy = actorEmail;
  saveStore();
  appendGovernanceAudit({
    actor: actorEmail,
    action: "product_intel_category_approved",
    affectedRecord: productId,
    result: "success",
    detail: `Category suggestion ${decision}ed (${product.category || "unchanged"}).`,
  });
  return { ok: true, product };
}

// ============================================================================
// TRANSPARENT PRODUCT DATA QUALITY CHECKER
// ============================================================================

export function evaluateProductQuality(product: ManagedCatalogProduct): ProductQualityReport {
  const issues: ProductQualityReport["issues"] = [];
  const breakdown: ProductQualityBreakdownItem[] = [];
  const now = Date.now();

  const descOk = product.description.trim().length >= 40;
  breakdown.push({
    criterion: "Product Description (>= 40 chars)",
    pointsEarned: descOk ? 15 : product.description.trim().length > 0 ? 5 : 0,
    maxPoints: 15,
    passed: descOk,
    note: descOk ? "Description meets minimum length." : "Add a clear, verified product description.",
  });
  if (!descOk) issues.push({ code: "missing_description", severity: product.description.trim().length === 0 ? "critical" : "warning", message: "Missing or overly short product description." });

  const mediaOk = product.media.length > 0;
  breakdown.push({
    criterion: "Validated Product Images",
    pointsEarned: mediaOk ? 15 : 0,
    maxPoints: 15,
    passed: mediaOk,
    note: mediaOk ? `${product.media.length} validated image(s) attached.` : "No product images attached.",
  });
  if (!mediaOk) issues.push({ code: "missing_images", severity: "warning", message: "Missing validated product image." });

  const notDup = !product.duplicateOfProductId;
  breakdown.push({
    criterion: "No Duplicate Conflict",
    pointsEarned: notDup ? 10 : 0,
    maxPoints: 10,
    passed: notDup,
    note: notDup ? "No matching SKU/title conflict detected." : `Possible duplicate of ${product.duplicateOfProductId}.`,
  });
  if (!notDup) issues.push({ code: "duplicate_product", severity: "warning", message: `Potential duplicate of ${product.duplicateOfProductId}.` });

  const specsOk = product.specs.length >= 2;
  breakdown.push({
    criterion: "Verified Specifications (>= 2 entries)",
    pointsEarned: specsOk ? 10 : product.specs.length === 1 ? 5 : 0,
    maxPoints: 10,
    passed: specsOk,
    note: specsOk ? `${product.specs.length} specification(s) recorded.` : "Add at least 2 verified specs.",
  });
  if (!specsOk) issues.push({ code: "incomplete_specs", severity: "warning", message: "Incomplete product specifications." });

  const supplierOk = product.source === "manual" || Boolean(product.supplierId || product.supplierName);
  breakdown.push({
    criterion: "Supplier Attribution",
    pointsEarned: supplierOk ? 10 : 0,
    maxPoints: 10,
    passed: supplierOk,
    note: supplierOk ? "Source/supplier attribution present." : "Missing supplier identifier for imported item.",
  });
  if (!supplierOk) issues.push({ code: "missing_supplier_info", severity: "warning", message: "Missing supplier information." });

  const priceOk = Number.isFinite(product.priceUsd) && product.priceUsd > 0 && (product.costUsd === null || product.priceUsd >= product.costUsd);
  breakdown.push({
    criterion: "Valid Selling Price (>= Cost)",
    pointsEarned: priceOk ? 15 : 0,
    maxPoints: 15,
    passed: priceOk,
    note: priceOk ? `Price $${product.priceUsd.toFixed(2)} USD verified.` : "Invalid price or priced below tracked cost.",
  });
  if (!priceOk) issues.push({ code: "invalid_price", severity: "critical", message: "Invalid price or selling price is below supplier cost." });

  const catOk = Boolean(product.category && product.category.trim().length > 0);
  breakdown.push({
    criterion: "Approved Category",
    pointsEarned: catOk ? 10 : 0,
    maxPoints: 10,
    passed: catOk,
    note: catOk ? `Assigned to ${product.category}.` : "Category is missing.",
  });
  if (!catOk) issues.push({ code: "missing_category", severity: "critical", message: "Missing product category." });

  const availOk = product.availabilityVerified;
  breakdown.push({
    criterion: "Verified Availability",
    pointsEarned: availOk ? 5 : 0,
    maxPoints: 5,
    passed: availOk,
    note: availOk ? "Availability confirmed by admin/sync." : "Availability not yet verified.",
  });
  if (!availOk) issues.push({ code: "unverified_availability", severity: "warning", message: "Availability has not been verified." });

  const regionOk = product.unavailableMarkets.length < SUPPORTED_MARKETS.length;
  breakdown.push({
    criterion: "Supported Regional Coverage",
    pointsEarned: regionOk ? 5 : 0,
    maxPoints: 5,
    passed: regionOk,
    note: regionOk ? `Available in ${SUPPORTED_MARKETS.length - product.unavailableMarkets.length}/${SUPPORTED_MARKETS.length} markets.` : "Blocked in all supported markets.",
  });
  if (!regionOk) issues.push({ code: "unsupported_region", severity: "critical", message: "Product is unavailable across all supported markets." });

  const expired = Boolean(product.infoExpiresAt && Date.parse(product.infoExpiresAt) < now);
  breakdown.push({
    criterion: "Fresh Listing Information",
    pointsEarned: !expired ? 5 : 0,
    maxPoints: 5,
    passed: !expired,
    note: !expired ? "Information not expired." : `Info expired on ${product.infoExpiresAt}.`,
  });
  if (expired) issues.push({ code: "expired_info", severity: "warning", message: `Listing information expired (${product.infoExpiresAt}).` });

  const score = breakdown.reduce((sum, b) => sum + b.pointsEarned, 0);
  const grade: ProductQualityReport["grade"] =
    score >= 90 ? "complete" : score >= 70 ? "good" : score >= 45 ? "needs_attention" : "critical";

  return {
    productId: product.id,
    title: product.title,
    division: product.division,
    score,
    maxScore: 100,
    grade,
    issues,
    breakdown,
  };
}

// ============================================================================
// BULK / SUPPLIER IMPORT INTELLIGENCE (PREVIEW -> ADMIN APPROVAL)
// ============================================================================

export function stageProductImportBatch(params: {
  sourceType: ImportBatchRecord["sourceType"];
  supplierId?: string;
  items?: Record<string, unknown>[];
  csvText?: string;
}, actorEmail: string): { ok: true; batch: ImportBatchRecord } | { ok: false; statusCode: number; error: string } {
  let rows: Record<string, unknown>[] = [];
  if (Array.isArray(params.items) && params.items.length > 0) {
    rows = params.items.slice(0, 100);
  } else if (typeof params.csvText === "string" && params.csvText.trim()) {
    const lines = params.csvText.trim().split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) return { ok: false, statusCode: 400, error: "CSV must include a header row and at least one product row." };
    const headers = lines[0].split(",").map((h) => h.trim().toLowerCase());
    for (const line of lines.slice(1, 101)) {
      const cols = line.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
      const obj: Record<string, unknown> = {};
      headers.forEach((h, i) => {
        obj[h] = cols[i] ?? "";
      });
      rows.push(obj);
    }
  } else {
    return { ok: false, statusCode: 400, error: "Provide either an items JSON array or csvText." };
  }

  const previewItems: ImportPreviewItem[] = rows.map((raw, idx) => {
    const rawTitle = safeTrim(raw.title ?? raw.name ?? raw.product_name, 140);
    const normalizedTitle = rawTitle.replace(/\s+/g, " ").trim();
    const divRaw = String(raw.division ?? raw.type ?? "physical").toLowerCase();
    const division: ManagedDivision = divRaw === "digital" ? "digital" : divRaw === "subscription" ? "subscription" : "physical";
    const priceNum = Number(raw.priceUsd ?? raw.priceusd ?? raw.price_usd ?? raw.price ?? 0);
    const costRaw = raw.costUsd ?? raw.costusd ?? raw.cost_usd ?? raw.cost;
    const costNum = costRaw !== undefined && costRaw !== "" && Number.isFinite(Number(costRaw)) ? Number(Number(costRaw).toFixed(2)) : null;
    const stockNum = Math.max(0, Math.floor(Number(raw.stockCount ?? raw.stockcount ?? raw.stock_count ?? raw.stock ?? 0) || 0));
    const imageUrl = safeTrim(raw.imageUrl ?? raw.imageurl ?? raw.image_url ?? raw.image, 1024) || undefined;
    const sku = safeTrim(raw.sku, 64) || undefined;
    const supplierProductId = safeTrim(raw.supplierProductId ?? raw.supplierproductid ?? raw.supplier_product_id, 100) || undefined;
    const supId = safeTrim(params.supplierId || raw.supplierId || raw.supplierid || raw.supplier_id, 80) || undefined;

    let imageValid = true;
    let imageIssue: string | undefined;
    if (imageUrl) {
      const v = validateMediaAssetInput({ url: imageUrl, altText: normalizedTitle });
      if (!v.ok) {
        imageValid = false;
        imageIssue = v.error;
      }
    }

    let priceValid = true;
    let priceIssue: string | undefined;
    if (!Number.isFinite(priceNum) || priceNum <= 0) {
      priceValid = false;
      priceIssue = "Price must be > $0 USD.";
    } else if (costNum !== null && priceNum < costNum) {
      priceValid = false;
      priceIssue = `Selling price ($${priceNum}) is below supplier cost ($${costNum}).`;
    }

    const dup = normalizedTitle ? findDuplicateProduct({
      title: normalizedTitle,
      sku,
      supplierId: supId,
      supplierProductId,
      division,
    }) : { isProtected: false };

    const catRaw = safeTrim(raw.category ?? raw.supplierCategory, 80);
    const suggested = !catRaw && normalizedTitle
      ? suggestProductCategory({ title: normalizedTitle, description: safeTrim(raw.description, 1000), divisionHint: division })
      : null;

    return {
      tempId: `imp_${idx + 1}_${crypto.randomBytes(3).toString("hex")}`,
      rawTitle,
      normalizedTitle,
      division,
      category: catRaw || suggested?.category || "",
      subcategory: safeTrim(raw.subcategory, 80) || suggested?.subcategory,
      brand: safeTrim(raw.brand, 80) || undefined,
      supplierId: supId,
      supplierProductId,
      sku,
      priceUsd: Number.isFinite(priceNum) ? Number(priceNum.toFixed(2)) : 0,
      costUsd: costNum,
      stockCount: stockNum,
      imageUrl,
      imageValid,
      imageIssue,
      priceValid,
      priceIssue,
      duplicateMatchId: dup.duplicateId,
      duplicateReason: dup.reason,
      existingProtectedMatch: dup.isProtected,
      unavailableMarkets: normalizeMarkets(
        Array.isArray(raw.unavailableMarkets)
          ? raw.unavailableMarkets
          : typeof raw.unavailableMarkets === "string"
            ? raw.unavailableMarkets.split("|")
            : [],
      ),
      description: safeTrim(raw.description, 2000),
      specs: Array.isArray(raw.specs)
        ? (raw.specs as { label?: string; value?: string }[])
            .map((s) => ({ label: safeTrim(s.label, 80), value: safeTrim(s.value, 240), verified: false }))
            .filter((s) => s.label && s.value)
        : [],
      legalNote: "Supplier import does NOT verify legal authorisation, intellectual property rights, or destination market eligibility.",
    };
  });

  const duplicateRows = previewItems.filter((i) => Boolean(i.duplicateMatchId)).length;
  const invalidRows = previewItems.filter((i) => !i.normalizedTitle || !i.priceValid || !i.imageValid).length;

  const batch: ImportBatchRecord = {
    batchId: `batch_${crypto.randomBytes(4).toString("hex")}`,
    createdAt: new Date().toISOString(),
    createdBy: actorEmail,
    sourceType: params.sourceType,
    supplierId: params.supplierId,
    status: "preview_pending",
    totalRows: previewItems.length,
    validRows: previewItems.length - invalidRows,
    duplicateRows,
    invalidRows,
    previewItems,
    disclaimer: "All staged items land in 'pending_review' status and NEVER overwrite protected live records or auto-publish without Super Admin approval.",
  };

  store.importBatches.unshift(batch);
  store.importBatches = store.importBatches.slice(0, 40);
  saveStore();
  appendGovernanceAudit({
    actor: actorEmail,
    action: "product_intel_imported",
    affectedRecord: batch.batchId,
    result: "success",
    detail: `Staged ${batch.totalRows} import preview row(s) (${duplicateRows} duplicates, ${invalidRows} invalid).`,
  });
  return { ok: true, batch };
}

export function decideImportBatch(
  batchId: string,
  decision: "approve_stage" | "reject",
  actorEmail: string,
  skipDuplicates = true,
): { ok: true; batch: ImportBatchRecord; createdCount: number; skippedCount: number } | { ok: false; statusCode: number; error: string } {
  const batch = store.importBatches.find((b) => b.batchId === batchId);
  if (!batch) return { ok: false, statusCode: 404, error: "Import batch not found." };
  if (batch.status !== "preview_pending") {
    return { ok: false, statusCode: 409, error: `Import batch already processed (${batch.status}).` };
  }

  if (decision === "reject") {
    batch.status = "rejected";
    saveStore();
    return { ok: true, batch, createdCount: 0, skippedCount: batch.totalRows };
  }

  let createdCount = 0;
  let skippedCount = 0;
  for (const row of batch.previewItems) {
    if (!row.normalizedTitle || !row.priceValid || !row.imageValid) {
      skippedCount++;
      continue;
    }
    if (skipDuplicates && row.duplicateMatchId) {
      skippedCount++;
      continue;
    }
    if (row.existingProtectedMatch) {
      // Never overwrite protected records via import!
      skippedCount++;
      continue;
    }
    const created = createManagedProduct(
      {
        title: row.normalizedTitle,
        description: row.description,
        division: row.division,
        category: row.category,
        subcategory: row.subcategory,
        brand: row.brand,
        sku: row.sku,
        supplierId: row.supplierId,
        supplierProductId: row.supplierProductId,
        source: batch.sourceType === "supplier_feed" ? "supplier_import" : "bulk_import",
        priceUsd: row.priceUsd,
        costUsd: row.costUsd,
        manualPriceOverride: true,
        stockCount: row.stockCount,
        availabilityVerified: false, // Always require explicit verification
        unavailableMarkets: row.unavailableMarkets,
        specs: row.specs,
        media: row.imageUrl ? [{ url: row.imageUrl, altText: row.normalizedTitle, rightsConfirmed: false }] : [],
        approvalStatus: "pending_review", // Mandatory review before live activation
      },
      actorEmail,
    );
    if (created.ok) createdCount++;
    else skippedCount++;
  }

  batch.status = "committed";
  saveStore();
  appendGovernanceAudit({
    actor: actorEmail,
    action: "product_intel_approved",
    affectedRecord: batchId,
    result: "success",
    detail: `Committed import batch: ${createdCount} staged to pending_review, ${skippedCount} skipped.`,
  });
  return { ok: true, batch, createdCount, skippedCount };
}

// ============================================================================
// SMART NATURAL-LANGUAGE PRODUCT DISCOVERY & TYPO-TOLERANT SEARCH
// ============================================================================

export function smartDiscoverProducts(params: {
  query?: string;
  division?: string;
  category?: string;
  maxPriceUsd?: number;
  inStockOnly?: boolean;
  marketCode?: string;
  limit?: number;
}) {
  const rawQuery = safeTrim(params.query, 240);
  const marketCode = params.marketCode && SUPPORTED_MARKETS.includes(params.marketCode.toUpperCase() as MarketCode)
    ? (params.marketCode.toUpperCase() as MarketCode)
    : undefined;
  const catalog = getPublicUnifiedDiscoveryCatalog(marketCode);

  // Extract natural-language intents from query
  const qNorm = normalizeText(rawQuery);
  const stopWords = new Set(["find", "show", "me", "for", "with", "the", "a", "an", "to", "in", "that", "are", "please", "want", "looking", "suitable", "products", "product", "items", "item", "get", "give", "buy", "need", "some"]);
  const tokens = qNorm.split(" ").filter((t) => t.length >= 2 && !stopWords.has(t));

  const inferredIntents: string[] = [];
  let inferredDivision: ManagedDivision | undefined =
    params.division && ["physical", "digital", "subscription"].includes(params.division)
      ? (params.division as ManagedDivision)
      : undefined;
  let inferredMaxPrice: number | undefined = typeof params.maxPriceUsd === "number" && Number.isFinite(params.maxPriceUsd) && params.maxPriceUsd > 0
    ? params.maxPriceUsd
    : undefined;
  let inferredInStock = Boolean(params.inStockOnly);

  if (!inferredDivision) {
    if (/\b(digital|ebook|template|pdf|download)\b/.test(qNorm)) {
      inferredDivision = "digital";
      inferredIntents.push("division:digital");
    } else if (/\b(subscription|subscriptions|canva|capcut|netflix|monthly plan|membership)\b/.test(qNorm)) {
      inferredDivision = "subscription";
      inferredIntents.push("division:subscription");
    }
  }
  const underMatch = qNorm.match(/(?:under|below|less than|max)\s+\$?(\d+(?:\.\d+)?)/);
  if (underMatch && !inferredMaxPrice) {
    inferredMaxPrice = Number(underMatch[1]);
    inferredIntents.push(`maxPrice:$${inferredMaxPrice}`);
  } else if (/\b(affordable|budget|cheap|inexpensive|low cost)\b/.test(qNorm)) {
    inferredIntents.push("intent:affordable_sort");
  }
  if (/\b(available|in stock|ready)\b/.test(qNorm)) {
    inferredInStock = true;
    inferredIntents.push("availability:in_stock");
  }

  // Expand synonyms
  const expandedGroups = tokens.map((tok) => {
    const group = new Set<string>([tok]);
    for (const syn of SYNONYM_GROUPS) {
      if (syn.some((s) => s === tok || (s.length >= 4 && (tok.includes(s) || s.includes(tok))))) {
        syn.forEach((s) => group.add(s));
      }
    }
    return { token: tok, synonyms: Array.from(group) };
  });

  const affordableBias = /\b(affordable|budget|cheap|inexpensive|low cost)\b/.test(qNorm);
  const scored: { item: UnifiedPublicCatalogItem; score: number; matchedTerms: string[] }[] = [];

  for (const item of catalog) {
    if (inferredDivision && item.division !== inferredDivision) continue;
    if (params.category && normalizeText(item.category) !== normalizeText(params.category)) continue;
    if (inferredMaxPrice !== undefined && item.priceUsd > inferredMaxPrice) continue;
    if (inferredInStock && !item.inStock) continue;

    if (!rawQuery) {
      scored.push({ item, score: item.inStock ? 10 : 1, matchedTerms: [] });
      continue;
    }

    const hay = normalizeText([
      item.title,
      item.shortDescription || "",
      item.description,
      item.category,
      item.subcategory || "",
      item.brand || "",
      item.division,
      item.dimensions || "",
      item.materials || "",
      ...item.searchKeywords,
      ...item.specs.map((s) => `${s.label} ${s.value}`),
    ].join(" "));
    const hayWords = hay.split(" ");

    let score = 0;
    const matchedTerms: string[] = [];

    for (const grp of expandedGroups) {
      // Skip intent-only modifiers from mandatory scoring
      if (["affordable", "budget", "cheap", "available", "stock", "digital", "subscription", "subscriptions"].includes(grp.token)) {
        if (item.division === grp.token || (grp.token === "subscriptions" && item.division === "subscription")) {
          score += 5;
          matchedTerms.push(grp.token);
        }
        continue;
      }

      if (hay.includes(grp.token)) {
        score += normalizeText(item.title).includes(grp.token) ? 14 : 8;
        matchedTerms.push(grp.token);
        continue;
      }

      // Synonym hit
      const synHit = grp.synonyms.find((s) => s !== grp.token && hay.includes(s));
      if (synHit) {
        score += 5;
        matchedTerms.push(`${grp.token}≈${synHit}`);
        continue;
      }

      // Typo tolerance via Levenshtein distance <= 1 (or <= 2 for words >= 6 chars)
      const maxDist = grp.token.length >= 6 ? 2 : 1;
      const fuzzyHit = grp.token.length >= 4 && hayWords.some((hw) => Math.abs(hw.length - grp.token.length) <= maxDist && levenshtein(grp.token, hw) <= maxDist);
      if (fuzzyHit) {
        score += 4;
        matchedTerms.push(`${grp.token}~fuzzy`);
      }
    }

    // Include division-only queries (e.g., "Show available subscription products")
    if (score === 0 && (inferredDivision || inferredInStock) && tokens.every((t) => ["available", "subscription", "subscriptions", "digital", "business", "administration", "affordable", "stock"].includes(t))) {
      score = item.inStock ? 3 : 0;
    }

    if (score > 0) {
      if (item.inStock) score += 2;
      scored.push({ item, score, matchedTerms });
    }
  }

  scored.sort((a, b) => {
    if (affordableBias) return (b.score >= 4 ? 1 : 0) - (a.score >= 4 ? 1 : 0) || a.item.priceUsd - b.item.priceUsd;
    return b.score - a.score || (b.item.inStock ? 1 : 0) - (a.item.inStock ? 1 : 0) || a.item.priceUsd - b.item.priceUsd;
  });

  const limit = Math.min(40, Math.max(1, Number(params.limit || 20)));
  const results = scored.slice(0, limit).map((s) => ({
    ...s.item,
    matchScore: s.score,
    matchedTerms: s.matchedTerms,
  }));

  // Record real search impressions
  for (const r of results) {
    const perf = ensurePerf(r.id);
    perf.searchImpressions += 1;
  }
  if (rawQuery) {
    store.searchQueryLogs.unshift({
      query: rawQuery,
      parsedIntent: inferredIntents.join(", ") || "general_search",
      resultCount: results.length,
      at: new Date().toISOString(),
    });
    store.searchQueryLogs = store.searchQueryLogs.slice(0, 100);
    saveStore();
  }

  const suggestions = Array.from(
    new Set(
      catalog
        .filter((c) => c.inStock)
        .flatMap((c) => [c.category, c.brand].filter(Boolean) as string[]),
    ),
  ).slice(0, 8);

  const relatedCategories = Array.from(new Set(results.map((r) => r.category)));
  const related = relatedCategories.length > 0
    ? catalog
        .filter((c) => c.inStock && relatedCategories.includes(c.category) && !results.some((r) => r.id === c.id))
        .slice(0, 4)
    : [];

  return {
    query: rawQuery,
    parsedIntents: inferredIntents,
    inferredDivision: inferredDivision || null,
    inferredMaxPriceUsd: inferredMaxPrice ?? null,
    inStockFilterActive: inferredInStock,
    totalCatalogSearched: catalog.length,
    resultCount: results.length,
    results,
    suggestions,
    relatedProducts: related,
    honestyNote: "Results come exclusively from the active OGS Market catalogue; unavailable items are flagged and never marked purchasable.",
  };
}

// ============================================================================
// PRODUCT COMPARISON WITH COMPATIBILITY CHECK
// ============================================================================

export function compareProductsMatrix(productIds: string[], marketCode?: MarketCode) {
  const uniqueIds = Array.from(new Set(productIds.filter(Boolean))).slice(0, 4);
  if (uniqueIds.length < 2) {
    return { ok: false as const, statusCode: 400, error: "Select at least 2 products to compare." };
  }

  const catalog = getPublicUnifiedDiscoveryCatalog(marketCode);
  const items = uniqueIds
    .map((id) => catalog.find((c) => c.id === id))
    .filter((x): x is UnifiedPublicCatalogItem => Boolean(x));

  if (items.length < 2) {
    return { ok: false as const, statusCode: 404, error: "Fewer than 2 selected products were found in the active catalogue." };
  }

  const divisions = new Set(items.map((i) => i.division));
  const categories = new Set(items.map((i) => normalizeText(i.category)));
  const warnings: string[] = [];
  let compatible = true;

  if (divisions.size > 1) {
    compatible = false;
    warnings.push(`Cross-division comparison detected (${Array.from(divisions).join(" vs ")}). Physical, digital, and subscription attributes are not directly comparable.`);
  } else if (categories.size > 1) {
    warnings.push(`Mixed categories (${items.map((i) => i.category).join(" vs ")}). Compare specifications carefully to avoid misleading differences.`);
  }

  const specKeys = Array.from(new Set(items.flatMap((i) => i.specs.map((s) => s.label))));
  return {
    ok: true as const,
    compatible,
    warnings,
    products: items.map((i) => ({
      id: i.id,
      title: i.title,
      division: i.division,
      category: i.category,
      priceUsd: i.priceUsd,
      brand: i.brand || "Not specified",
      dimensions: i.dimensions || "Not verified",
      materials: i.materials || "Not verified",
      warrantyVerified: i.warrantyVerified || "Not verified",
      availabilityLabel: i.availabilityLabel,
      inStock: i.inStock,
      shippingInfo: i.shippingInfo || (i.division === "physical" ? "Check checkout for destination coverage" : "Instant electronic access"),
      highlights: i.highlights,
      specs: Object.fromEntries(specKeys.map((k) => [k, i.specs.find((s) => s.label === k)?.value || "—"])),
    })),
    specAttributes: specKeys,
  };
}

// ============================================================================
// CHECKOUT INTEGRITY VALIDATION (SERVER-SIDE)
// ============================================================================

export function validateCheckoutProductIntegrity(items: { productId: string; unitUsd?: number; qty?: number }[], marketCode?: MarketCode) {
  const allCatalog = getPublicUnifiedDiscoveryCatalog();
  const marketCatalog = marketCode ? getPublicUnifiedDiscoveryCatalog(marketCode) : allCatalog;
  const allById = new Map(allCatalog.map((c) => [c.id, c]));
  const marketById = new Map(marketCatalog.map((c) => [c.id, c]));
  const issues: { productId: string; reason: string }[] = [];

  for (const line of items) {
    const prod = allById.get(line.productId);
    if (!prod) continue; // Handled by existing catalog/supplier validators if not in Phase 26 overlay
    const marketProd = marketById.get(line.productId);
    if (prod.division === "physical" && marketCode) {
      if (prod.unavailableMarkets.includes(marketCode) || !marketProd) {
        issues.push({
          productId: line.productId,
          reason: `'${prod.title}' is unavailable and cannot be shipped to ${marketCode}.`,
        });
        continue;
      }
    }
    const effectiveProd = marketProd || prod;
    if (!effectiveProd.inStock) {
      issues.push({ productId: line.productId, reason: `'${effectiveProd.title}' is unavailable or out of stock${marketCode ? ` in ${marketCode}` : ""}.` });
    }
    if (typeof line.unitUsd === "number" && Math.abs(line.unitUsd - effectiveProd.priceUsd) > 0.01) {
      issues.push({ productId: line.productId, reason: `Price mismatch for '${effectiveProd.title}': expected $${effectiveProd.priceUsd.toFixed(2)}, got $${line.unitUsd.toFixed(2)}.` });
    }
    if (effectiveProd.division === "physical" && typeof line.qty === "number" && line.qty > effectiveProd.stockCount) {
      issues.push({ productId: line.productId, reason: `Requested quantity (${line.qty}) exceeds available stock (${effectiveProd.stockCount}) for '${effectiveProd.title}'.` });
    }
  }

  return { ok: issues.length === 0, issues };
}

// ============================================================================
// PERFORMANCE TRACKING, PRICING ALERTS & ADMIN OVERVIEW
// ============================================================================

function ensurePerf(productId: string): ProductPerformanceRecord {
  if (!store.performance[productId]) {
    store.performance[productId] = {
      productId,
      views: 0,
      searchImpressions: 0,
      addToCartCount: 0,
      purchases: 0,
      refunds: 0,
      stockChangeCount: 0,
      reviewCount: 0,
      avgRating: null,
    };
  }
  return store.performance[productId];
}

export function trackProductEvent(params: {
  productId: string;
  eventType: "view" | "search_impression" | "add_to_cart" | "purchase" | "refund";
}) {
  const id = safeTrim(params.productId, 120);
  if (!id) return;
  const p = ensurePerf(id);
  if (params.eventType === "view") p.views += 1;
  else if (params.eventType === "search_impression") p.searchImpressions += 1;
  else if (params.eventType === "add_to_cart") p.addToCartCount += 1;
  else if (params.eventType === "purchase") p.purchases += 1;
  else if (params.eventType === "refund") p.refunds += 1;
  saveStore();
}

export function getAdminProductIntelOverview() {
  const fx = getActiveFxInfoSync();
  const qualityReports = store.products.map(evaluateProductQuality);

  let verifiedPaymentCount = 0;
  let verifiedRefundCount = 0;
  try {
    const pay = getAdminPaymentOverview();
    verifiedPaymentCount = pay.stats.succeeded;
    verifiedRefundCount = pay.stats.refunded + pay.stats.partiallyRefunded;
  } catch {
    // Non-fatal
  }

  const pricingAlerts: PricingAlert[] = [];
  if (!fx.verifiedLive) {
    pricingAlerts.push({
      id: "fx_static_alert",
      productId: "global",
      title: "Exchange Rate Source",
      severity: "warning",
      code: "stale_fx",
      message: `Active FX rates are ${fx.sourceLabel} (not verified live). Regional prices reflect reference snapshots only.`,
    });
  }

  const pricingSummary = store.products.map((p) => {
    const marginUsd = p.costUsd !== null ? Number((p.priceUsd - p.costUsd).toFixed(2)) : null;
    const marginPercent = p.costUsd !== null && p.priceUsd > 0
      ? Number((((p.priceUsd - p.costUsd) / p.priceUsd) * 100).toFixed(1))
      : null;

    if (!Number.isFinite(p.priceUsd) || p.priceUsd <= 0) {
      pricingAlerts.push({ id: `pa_inv_${p.id}`, productId: p.id, title: p.title, severity: "critical", code: "invalid_price", message: "Selling price must be > $0 USD." });
    } else if (p.costUsd === null) {
      pricingAlerts.push({ id: `pa_cost_${p.id}`, productId: p.id, title: p.title, severity: "warning", code: "missing_cost", message: "Supplier cost not recorded — margin cannot be calculated." });
    } else if (p.priceUsd < p.costUsd) {
      pricingAlerts.push({ id: `pa_bel_${p.id}`, productId: p.id, title: p.title, severity: "critical", code: "below_cost", message: `Selling price ($${p.priceUsd.toFixed(2)}) is below cost ($${p.costUsd.toFixed(2)}).` });
    } else if (marginPercent !== null && marginPercent < 15) {
      pricingAlerts.push({ id: `pa_thin_${p.id}`, productId: p.id, title: p.title, severity: "warning", code: "thin_margin", message: `Margin is ${marginPercent}% (below 15% threshold).` });
    }

    const regionalPrices: Record<MarketCode, number> = {
      NG: p.regionalPriceOverrides?.NG ?? Number((p.priceUsd * fx.ratesFromUsd.NGN).toFixed(0)),
      UK: p.regionalPriceOverrides?.UK ?? Number((p.priceUsd * fx.ratesFromUsd.GBP).toFixed(2)),
      US: p.regionalPriceOverrides?.US ?? p.priceUsd,
    };

    return {
      productId: p.id,
      title: p.title,
      priceUsd: p.priceUsd,
      costUsd: p.costUsd,
      markupType: p.markupType,
      markupValue: p.markupValue,
      manualPriceOverride: p.manualPriceOverride,
      marginUsd,
      marginPercent,
      regionalPrices,
      historyCount: p.priceHistory.length,
    };
  });

  const performanceList = store.products.map((p) => {
    const perf = store.performance[p.id] || ensurePerf(p.id);
    const conversionRate = perf.views > 0 ? Number(((perf.purchases / perf.views) * 100).toFixed(1)) : null;
    const profitUsd = p.costUsd !== null ? Number(((p.priceUsd - p.costUsd) * perf.purchases).toFixed(2)) : null;
    return {
      ...perf,
      title: p.title,
      division: p.division,
      stockCount: p.stockCount,
      conversionRate,
      profitUsd,
    };
  });

  const attentionList: { productId: string; title: string; reason: string; severity: "warning" | "critical" }[] = [];
  for (const q of qualityReports) {
    if (q.score < 70) {
      attentionList.push({ productId: q.productId, title: q.title, reason: `Data quality score ${q.score}/100 (${q.issues.length} issue(s))`, severity: q.score < 45 ? "critical" : "warning" });
    }
  }
  for (const p of store.products) {
    if (p.approvalStatus === "pending_review") {
      attentionList.push({ productId: p.id, title: p.title, reason: "Awaiting Super Admin approval before live publishing", severity: "warning" });
    }
    if (p.division === "physical" && p.stockCount <= 3 && p.approvalStatus === "approved_published") {
      attentionList.push({ productId: p.id, title: p.title, reason: `Low stock (${p.stockCount} remaining)`, severity: p.stockCount === 0 ? "critical" : "warning" });
    }
    if (p.pendingAiDraft) {
      attentionList.push({ productId: p.id, title: p.title, reason: "Pending AI copy draft awaits review", severity: "warning" });
    }
    if (p.pendingCategorySuggestion?.status === "pending_approval") {
      attentionList.push({ productId: p.id, title: p.title, reason: `Suggested category '${p.pendingCategorySuggestion.category}' awaits approval`, severity: "warning" });
    }
  }

  return {
    summary: {
      managedTotal: store.products.length,
      publishedCount: store.products.filter((p) => p.approvalStatus === "approved_published").length,
      pendingReviewCount: store.products.filter((p) => p.approvalStatus === "pending_review").length,
      draftCount: store.products.filter((p) => p.approvalStatus === "draft").length,
      archivedCount: store.products.filter((p) => p.approvalStatus === "archived").length,
      avgQualityScore: qualityReports.length > 0 ? Math.round(qualityReports.reduce((s, r) => s + r.score, 0) / qualityReports.length) : null,
      liveCatalogCount: getPublicUnifiedDiscoveryCatalog().length,
      verifiedStorePayments: verifiedPaymentCount,
      verifiedStoreRefunds: verifiedRefundCount,
    },
    fxSnapshot: {
      source: fx.source,
      sourceLabel: fx.sourceLabel,
      verifiedLive: fx.verifiedLive,
      rateDate: fx.rateDate,
      disclaimer: fx.disclaimer,
    },
    taxonomy: KNOWN_TAXONOMY,
    products: store.products,
    qualityReports,
    pricingSummary,
    pricingAlerts,
    performance: performanceList,
    attentionList,
    importBatches: store.importBatches,
    recentStockChanges: store.stockChangeLog.slice(0, 20),
    recentSearchLogs: store.searchQueryLogs.slice(0, 20),
    honestyNotes: [
      "Quality scores are transparently calculated from 10 explicit criteria summing to 100 points.",
      "Conversion rate and profitability are reported as null when views or supplier costs are absent.",
      "AI-generated descriptions and category suggestions never publish or alter live prices without Super Admin approval.",
    ],
  };
}

export function deleteTestOrDraftProduct(productId: string, actorEmail: string) {
  const idx = store.products.findIndex((p) => p.id === productId);
  if (idx === -1) return { ok: false as const, statusCode: 404, error: "Product not found." };
  const target = store.products[idx];
  if (target.protectedRecord) {
    return { ok: false as const, statusCode: 403, error: "Protected live product cannot be deleted; archive it instead." };
  }
  store.products.splice(idx, 1);
  delete store.performance[productId];
  saveStore();
  appendGovernanceAudit({
    actor: actorEmail,
    action: "product_intel_archived",
    affectedRecord: productId,
    result: "success",
    detail: `Deleted unprotected draft/test product '${target.title}'.`,
  });
  return { ok: true as const, deletedId: productId };
}
