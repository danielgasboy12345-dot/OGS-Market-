import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getEmailLogs,
  getEmailServiceStatus,
  sendDigitalAccessRevokedEmail,
  sendDigitalProductUpdateEmail,
  sendDigitalPurchaseAndAccessEmail,
} from "./email.ts";
import type { EmailDispatchLog, EmailDispatchStatus } from "./email.ts";
import {
  isDurableFirestoreReady,
  loadDurableStoreSnapshot,
  registerDurableHydrator,
  scheduleDurableStoreSave,
  SERVER_COLLECTIONS,
  setDurableDoc,
} from "./firebaseDurable.ts";
import {
  atomicGrantDigitalDelivery,
  atomicRedeemDigitalDownloadQuota,
  getActiveCoordinatorDb,
  isEphemeralTmpAllowed,
} from "./durableCoordinator.ts";
import { readPrivateDigitalBlob, savePrivateDigitalBlob } from "./digitalObjectStore.ts";

export type DigitalPublicationStatus = "draft" | "published" | "unpublished" | "archived";

export type DigitalFormatFamily =
  | "pdf"
  | "ebook"
  | "document"
  | "spreadsheet"
  | "presentation"
  | "video"
  | "audio"
  | "software"
  | "template";

export interface DigitalVersionEntry {
  version: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  checksumSha256: string;
  vaultRelativePath: string;
  firebaseStoragePath?: string;
  firebaseStorageBucket?: string;
  firebaseStorageSynced: boolean;
  blobId?: string;
  blobBackend?: "firestore_chunked_encrypted" | "local_dev_vault" | "external_object_store";
  uploadedAt: string;
  uploadedBy: string;
  releaseNotes?: string;
}

export interface DigitalProductRecord {
  id: string;
  title: string;
  category: string;
  subcategory: string;
  formatFamily: DigitalFormatFamily;
  description: string;
  thumbnailUrl?: string;
  priceUsd: number;
  costUsd: number;
  status: DigitalPublicationStatus;
  version: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  checksumSha256: string;
  vaultRelativePath: string;
  firebaseStoragePath?: string;
  firebaseStorageBucket?: string;
  firebaseStorageSynced: boolean;
  blobId?: string;
  blobBackend?: "firestore_chunked_encrypted" | "local_dev_vault" | "external_object_store";
  maxDownloads: number;
  linkTtlMinutes: number;
  versionHistory: DigitalVersionEntry[];
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

export interface DigitalDeliveryRecord {
  deliveryId: string;
  orderRef: string;
  txRef: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  productId: string;
  productTitle: string;
  category: string;
  status: "active" | "revoked" | "failed";
  revokedReason?: string;
  revokedAt?: string;
  revokedBy?: string;
  versionGranted: string;
  downloadsUsed: number;
  maxDownloads: number;
  linkTtlMinutes: number;
  emailStatus: EmailDispatchStatus;
  emailDetail: string;
  lastDownloadAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DigitalDownloadEventRecord {
  id: string;
  timestamp: string;
  deliveryId: string;
  orderRef: string;
  userId: string;
  customerEmail: string;
  productId: string;
  productTitle: string;
  version: string;
  fileName: string;
  outcome: "completed" | "blocked_limit" | "blocked_expired" | "blocked_revoked" | "blocked_unauthorized";
  detail: string;
}

interface PersistedDigitalStore {
  products: DigitalProductRecord[];
  deliveries: DigitalDeliveryRecord[];
  downloadEvents: DigitalDownloadEventRecord[];
  auditLogs: {
    id: string;
    timestamp: string;
    actor: string;
    action: string;
    targetId: string;
    detail: string;
  }[];
}

export const MAX_DIGITAL_FILE_BYTES = 50 * 1024 * 1024; // 50 MB server limit

const BLOCKED_EXECUTABLE_EXTENSIONS = new Set([
  ".html",
  ".htm",
  ".js",
  ".mjs",
  ".cjs",
  ".php",
  ".sh",
  ".bash",
  ".bat",
  ".cmd",
  ".vbs",
  ".ps1",
  ".asp",
  ".aspx",
  ".jsp",
]);

interface AllowedFormatSpec {
  family: DigitalFormatFamily;
  mimes: string[];
  label: string;
}

const ALLOWED_DIGITAL_EXTENSIONS: Record<string, AllowedFormatSpec> = {
  ".pdf": { family: "pdf", mimes: ["application/pdf", "application/octet-stream"], label: "PDF Document" },
  ".epub": { family: "ebook", mimes: ["application/epub+zip", "application/zip", "application/octet-stream"], label: "E-Book (EPUB)" },
  ".mobi": { family: "ebook", mimes: ["application/x-mobipocket-ebook", "application/octet-stream"], label: "E-Book (MOBI)" },
  ".azw3": { family: "ebook", mimes: ["application/vnd.amazon.ebook", "application/octet-stream"], label: "E-Book (AZW3)" },
  ".doc": { family: "document", mimes: ["application/msword", "application/octet-stream"], label: "Word Document (.doc)" },
  ".docx": {
    family: "document",
    mimes: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/zip", "application/octet-stream"],
    label: "Word Document (.docx)",
  },
  ".rtf": { family: "document", mimes: ["application/rtf", "text/rtf", "text/plain"], label: "Rich Text Document" },
  ".txt": { family: "document", mimes: ["text/plain", "application/octet-stream"], label: "Text / Guide (.txt)" },
  ".xls": { family: "spreadsheet", mimes: ["application/vnd.ms-excel", "application/octet-stream"], label: "Excel Spreadsheet (.xls)" },
  ".xlsx": {
    family: "spreadsheet",
    mimes: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/zip", "application/octet-stream"],
    label: "Excel Workbook (.xlsx)",
  },
  ".csv": { family: "spreadsheet", mimes: ["text/csv", "application/csv", "text/plain", "application/vnd.ms-excel"], label: "CSV Dataset" },
  ".ppt": { family: "presentation", mimes: ["application/vnd.ms-powerpoint", "application/octet-stream"], label: "PowerPoint (.ppt)" },
  ".pptx": {
    family: "presentation",
    mimes: ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "application/zip", "application/octet-stream"],
    label: "PowerPoint (.pptx)",
  },
  ".mp4": { family: "video", mimes: ["video/mp4", "application/octet-stream"], label: "MP4 Video" },
  ".webm": { family: "video", mimes: ["video/webm", "application/octet-stream"], label: "WebM Video" },
  ".mov": { family: "video", mimes: ["video/quicktime", "application/octet-stream"], label: "QuickTime Video" },
  ".mp3": { family: "audio", mimes: ["audio/mpeg", "audio/mp3", "application/octet-stream"], label: "MP3 Audio" },
  ".wav": { family: "audio", mimes: ["audio/wav", "audio/x-wav", "audio/wave", "application/octet-stream"], label: "WAV Audio" },
  ".m4a": { family: "audio", mimes: ["audio/mp4", "audio/x-m4a", "application/octet-stream"], label: "M4A Audio" },
  ".aac": { family: "audio", mimes: ["audio/aac", "application/octet-stream"], label: "AAC Audio" },
  ".ogg": { family: "audio", mimes: ["audio/ogg", "application/octet-stream"], label: "OGG Audio" },
  ".zip": {
    family: "software",
    mimes: ["application/zip", "application/x-zip-compressed", "multipart/x-zip", "application/octet-stream"],
    label: "ZIP Bundle / Software Archive",
  },
  ".gz": { family: "software", mimes: ["application/gzip", "application/x-gzip", "application/octet-stream"], label: "Compressed Archive (.gz)" },
  ".tgz": { family: "software", mimes: ["application/gzip", "application/x-compressed", "application/octet-stream"], label: "Tarball Archive (.tgz)" },
  ".dmg": { family: "software", mimes: ["application/x-apple-diskimage", "application/octet-stream"], label: "macOS Installer (.dmg)" },
  ".pkg": { family: "software", mimes: ["application/octet-stream", "application/x-newton-compatible-pkg"], label: "Installer Package (.pkg)" },
  ".exe": { family: "software", mimes: ["application/vnd.microsoft.portable-executable", "application/x-msdownload", "application/octet-stream"], label: "Windows Installer (.exe)" },
  ".fig": { family: "template", mimes: ["application/octet-stream", "application/zip"], label: "Figma Design Source (.fig)" },
  ".psd": { family: "template", mimes: ["image/vnd.adobe.photoshop", "application/octet-stream"], label: "Photoshop Template (.psd)" },
  ".ai": { family: "template", mimes: ["application/postscript", "application/pdf", "application/octet-stream"], label: "Illustrator Vector (.ai)" },
  ".cube": { family: "template", mimes: ["text/plain", "application/octet-stream"], label: "Cinema 3D LUT (.cube)" },
  ".svg": { family: "template", mimes: ["image/svg+xml"], label: "Scalable Vector (.svg)" },
  ".png": { family: "template", mimes: ["image/png"], label: "PNG Resource" },
  ".jpg": { family: "template", mimes: ["image/jpeg"], label: "JPEG Resource" },
  ".jpeg": { family: "template", mimes: ["image/jpeg"], label: "JPEG Resource" },
  ".webp": { family: "template", mimes: ["image/webp"], label: "WebP Resource" },
};

const STORE_FILE = path.join(os.tmpdir(), "ogs-market-digital-store-v1.json");
const PRIVATE_VAULT_DIR = path.resolve(os.tmpdir(), "ogs-market-digital-vault");
const EPHEMERAL_SIGNING_SECRET = crypto.randomBytes(32).toString("hex");

function getSigningSecret(): string {
  const configured = (process.env.DIGITAL_DOWNLOAD_SIGNING_SECRET || process.env.ADMIN_SECURITY_SECRET || "").trim();
  if (configured && configured.length >= 16 && !configured.startsWith("MY_")) {
    return configured;
  }
  const saJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
  if (saJson.length >= 32 && !saJson.startsWith("MY_")) {
    return crypto.createHash("sha256").update(`ogs-digital-sign:${saJson}`).digest("hex");
  }
  if (process.env.NODE_ENV === "production" || process.env.VERCEL) {
    throw new Error("DIGITAL_DOWNLOAD_SIGNING_SECRET is required in production.");
  }
  return EPHEMERAL_SIGNING_SECRET;
}

function ensureVaultDir() {
  if (!fs.existsSync(PRIVATE_VAULT_DIR)) {
    fs.mkdirSync(PRIVATE_VAULT_DIR, { recursive: true });
  }
}

export function resolveVaultPathSafely(relativePath: string): string {
  ensureVaultDir();
  const cleanRel = relativePath.replace(/^[/\\]+/, "");
  const resolved = path.resolve(PRIVATE_VAULT_DIR, cleanRel);
  if (!resolved.startsWith(PRIVATE_VAULT_DIR + path.sep)) {
    throw new Error("Blocked invalid storage path outside private digital vault.");
  }
  return resolved;
}

function sanitizeSafeSegment(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, "-").replace(/\.+/g, ".").replace(/^-+|-+$/g, "");
  return cleaned.slice(0, 96) || fallback;
}

function writeVaultFile(productId: string, version: string, safeFileName: string, buffer: Buffer): {
  relativePath: string;
  checksumSha256: string;
} {
  ensureVaultDir();
  const rel = path.join(
    sanitizeSafeSegment(productId, "digital-item"),
    `v-${sanitizeSafeSegment(version, "1.0.0")}`,
    `${Date.now()}-${sanitizeSafeSegment(safeFileName, "asset.bin")}`,
  );
  const abs = resolveVaultPathSafely(rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, buffer);
  const checksumSha256 = crypto.createHash("sha256").update(buffer).digest("hex");
  return { relativePath: rel, checksumSha256 };
}

function seedBuiltinDigitalPackages(): DigitalProductRecord[] {
  const now = "2026-12-01T10:00:00.000Z";
  const presets: {
    id: string;
    title: string;
    category: string;
    subcategory: string;
    formatFamily: DigitalFormatFamily;
    description: string;
    thumbnailUrl?: string;
    priceUsd: number;
    version: string;
    fileName: string;
    mimeType: string;
    content: string;
  }[] = [
    {
      id: "notion-kit",
      title: "Business & Finance Notion Kit",
      category: "Templates & PDF",
      subcategory: "Productivity Kits",
      formatFamily: "pdf",
      description:
        "Complete multi-currency cashflow tracker, invoice generator, and operating handbook built for international founders.",
      thumbnailUrl:
        "https://lh3.googleusercontent.com/aida/ALJJyrCGvqvssP2fTNBuaBk-dSkm9qtZ3swozZzAtB87gZiGNetVcXeFkwZMVj8PpvEWdWSuqf2Xajxq9vuGUTyapO0gPoMrDc9XXKC0gam_sZ7dlrDCmE9IoKM4Sq1U_BEexixnDvxwFC8cbNJ-UPuyVRYnhWCSMBxs0R9QenTIN_L4jYaLObAZm_ijq11tgF9Wd4QFASl6NVPNz0MkzBarRD76X6NzakyxBupM8rO4fxLTWS-Is9yBnr5muPM",
      priceUsd: 29,
      version: "2.4.0",
      fileName: "OGS-Business-Finance-Notion-Kit-v2.4.0.pdf",
      mimeType: "application/pdf",
      content: "%PDF-1.4\n% OGS Market Verified Digital Asset: Business & Finance Notion Kit v2.4.0\n",
    },
    {
      id: "ebook-playbook",
      title: "International E-Commerce Playbook",
      category: "E-Books & Kits",
      subcategory: "E-Books",
      formatFamily: "ebook",
      description:
        "Actionable frameworks for sourcing, customs duties, multi-currency pricing, and customer retention across West Africa, UK, and North America.",
      thumbnailUrl: "/src/assets/images/product_ebook_playbook_1797501178588.jpg",
      priceUsd: 18,
      version: "1.2.0",
      fileName: "OGS-International-Ecommerce-Playbook-v1.2.0.pdf",
      mimeType: "application/pdf",
      content: "%PDF-1.4\n% OGS Market Verified Digital Asset: International E-Commerce Playbook v1.2.0 (184 Pages)\n",
    },
    {
      id: "figma-ui-kit",
      title: "Figma SaaS & Marketplace UI Kit",
      category: "Templates & PDF",
      subcategory: "Design Systems",
      formatFamily: "template",
      description:
        "Production-ready Figma design system featuring responsive storefront grids, checkout flows, and executive analytics dashboards.",
      priceUsd: 42,
      version: "3.0.1",
      fileName: "OGS-Figma-SaaS-Marketplace-UI-Kit-v3.0.1.fig",
      mimeType: "application/octet-stream",
      content: "FIGMA-ARCHIVE-OGS-MARKET-V3.0.1-DESIGN-TOKENS-INCLUDED",
    },
    {
      id: "video-luts",
      title: "4K Creator Video LUTs & Audio Pack",
      category: "Video & Assets",
      subcategory: "Creator Assets",
      formatFamily: "template",
      description:
        "Color grading LUTs compatible with Premiere, DaVinci Resolve, and CapCut Desktop paired with royalty-free sound effects.",
      priceUsd: 24,
      version: "1.5.0",
      fileName: "OGS-4K-Creator-Cinema-Grade-v1.5.0.cube",
      mimeType: "text/plain",
      content: "TITLE \"OGS Market 4K Cinema LUT\"\nLUT_3D_SIZE 17\n0.0 0.0 0.0\n1.0 1.0 1.0\n",
    },
  ];

  return presets.map((p) => {
    const buf = Buffer.from(p.content, "utf8");
    const saved = writeVaultFile(p.id, p.version, p.fileName, buf);
    const verEntry: DigitalVersionEntry = {
      version: p.version,
      fileName: p.fileName,
      mimeType: p.mimeType,
      fileSizeBytes: buf.length,
      checksumSha256: saved.checksumSha256,
      vaultRelativePath: saved.relativePath,
      firebaseStoragePath: `digital-products/${p.id}/v-${p.version}/${p.fileName}`,
      firebaseStorageSynced: false,
      uploadedAt: now,
      uploadedBy: "system-seed",
      releaseNotes: "Initial verified marketplace digital package.",
    };
    return {
      id: p.id,
      title: p.title,
      category: p.category,
      subcategory: p.subcategory,
      formatFamily: p.formatFamily,
      description: p.description,
      thumbnailUrl: p.thumbnailUrl,
      priceUsd: p.priceUsd,
      costUsd: 0,
      status: "published",
      version: p.version,
      fileName: p.fileName,
      mimeType: p.mimeType,
      fileSizeBytes: buf.length,
      checksumSha256: saved.checksumSha256,
      vaultRelativePath: saved.relativePath,
      firebaseStoragePath: verEntry.firebaseStoragePath,
      firebaseStorageSynced: false,
      maxDownloads: 5,
      linkTtlMinutes: 15,
      versionHistory: [verEntry],
      createdAt: now,
      updatedAt: now,
      createdBy: "olamidegraphicstudio@gmail.com",
    };
  });
}

function loadStore(): PersistedDigitalStore {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8")) as Partial<PersistedDigitalStore>;
      if (Array.isArray(parsed.products) && parsed.products.length > 0) {
        return {
          products: parsed.products,
          deliveries: Array.isArray(parsed.deliveries) ? parsed.deliveries : [],
          downloadEvents: Array.isArray(parsed.downloadEvents) ? parsed.downloadEvents : [],
          auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
        };
      }
    }
  } catch {
    // Re-seed if corrupted
  }
  const seeded: PersistedDigitalStore = {
    products: seedBuiltinDigitalPackages(),
    deliveries: [],
    downloadEvents: [],
    auditLogs: [],
  };
  try {
    fs.writeFileSync(STORE_FILE, JSON.stringify(seeded, null, 2), "utf8");
  } catch {
    // Best-effort tmp write
  }
  return seeded;
}

const digitalStore: PersistedDigitalStore = loadStore();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<PersistedDigitalStore>>("digital_store");
  if (!snap) return;
  if (Array.isArray(snap.products) && snap.products.length > 0) digitalStore.products = snap.products;
  if (Array.isArray(snap.deliveries)) digitalStore.deliveries = snap.deliveries;
  if (Array.isArray(snap.downloadEvents)) digitalStore.downloadEvents = snap.downloadEvents;
  if (Array.isArray(snap.auditLogs)) digitalStore.auditLogs = snap.auditLogs;
});

function persistDigitalProductDoc(product: DigitalProductRecord) {
  if (!isDurableFirestoreReady()) return;
  void setDurableDoc(SERVER_COLLECTIONS.digitalProducts, product.id, product as unknown as Record<string, unknown>);
}

function persistDigitalDeliveryDoc(delivery: DigitalDeliveryRecord) {
  if (!isDurableFirestoreReady()) return;
  void setDurableDoc(SERVER_COLLECTIONS.digitalDeliveries, delivery.deliveryId, delivery as unknown as Record<string, unknown>);
}

function saveStore() {
  try {
    if (digitalStore.deliveries.length > 1000) digitalStore.deliveries.length = 1000;
    if (digitalStore.downloadEvents.length > 2000) digitalStore.downloadEvents.length = 2000;
    if (digitalStore.auditLogs.length > 500) digitalStore.auditLogs.length = 500;
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("digital_store", digitalStore);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[digital] Refusing ephemeral /tmp write in production because durable Firestore is unavailable.");
      return;
    }
    fs.writeFileSync(STORE_FILE, JSON.stringify(digitalStore, null, 2), "utf8");
  } catch {
    // Best-effort tmp persistence only in local non-production sandbox
  }
}

function appendDigitalAudit(actor: string, action: string, targetId: string, detail: string) {
  digitalStore.auditLogs.unshift({
    id: `DIG-AUD-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
    timestamp: new Date().toISOString(),
    actor: actor.slice(0, 140),
    action,
    targetId,
    detail: detail.slice(0, 320),
  });
  saveStore();
}

export function validateDigitalFileUpload(params: {
  fileName: string;
  mimeType: string;
  buffer: Buffer;
}):
  | { ok: true; ext: string; safeFileName: string; spec: AllowedFormatSpec }
  | { ok: false; error: string } {
  const cleanOriginal = path.basename(params.fileName || "").trim();
  if (!cleanOriginal) {
    return { ok: false, error: "File name is required." };
  }
  const lower = cleanOriginal.toLowerCase();
  const ext = path.extname(lower);
  if (!ext) {
    return { ok: false, error: "File extension is missing and required for validation." };
  }
  if (BLOCKED_EXECUTABLE_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      error: `Security policy rejected unsupported or script file extension (${ext}). Permitted formats: PDF, EPUB, DOCX, XLSX, PPTX, MP4, MP3, ZIP/Software, Templates.`,
    };
  }
  const spec = ALLOWED_DIGITAL_EXTENSIONS[ext];
  if (!spec) {
    return {
      ok: false,
      error: `Unsupported digital file format (${ext}). Supported formats include PDF, EPUB, MOBI, DOCX, XLSX, PPTX, MP4, WEBM, MP3, WAV, ZIP, DMG, EXE, FIG, PSD, AI, SVG, PNG.`,
    };
  }
  if (!params.buffer || params.buffer.length === 0) {
    return { ok: false, error: "Uploaded file is empty (0 bytes)." };
  }
  if (params.buffer.length > MAX_DIGITAL_FILE_BYTES) {
    return {
      ok: false,
      error: `File exceeds maximum server limit of ${Math.round(MAX_DIGITAL_FILE_BYTES / (1024 * 1024))} MB.`,
    };
  }

  const normalizedMime = (params.mimeType || "application/octet-stream").toLowerCase().split(";")[0].trim();
  if (normalizedMime && !spec.mimes.includes(normalizedMime) && normalizedMime !== "application/octet-stream") {
    return {
      ok: false,
      error: `File MIME type (${normalizedMime}) does not match extension (${ext}).`,
    };
  }

  // Basic magic byte verification for high-volume formats to stop disguised HTML/JS payloads
  const headText = params.buffer.subarray(0, 64).toString("utf8").trimStart().toLowerCase();
  if (ext !== ".svg" && (headText.startsWith("<script") || headText.startsWith("<!doctype html") || headText.startsWith("<html"))) {
    return { ok: false, error: "Disguised HTML or active script content rejected for digital file safety." };
  }
  if (ext === ".pdf" && !params.buffer.subarray(0, 5).toString("ascii").startsWith("%PDF-")) {
    return { ok: false, error: "Invalid PDF signature: file header does not start with %PDF-." };
  }

  const base = sanitizeSafeSegment(cleanOriginal.slice(0, cleanOriginal.length - ext.length), "digital-product");
  return { ok: true, ext, safeFileName: `${base}${ext}`, spec };
}

export function getPublicDigitalCatalog() {
  // NEVER return vault paths, storage paths, checksums, or download links in public catalog!
  const publishedProducts = digitalStore.products
    .filter((p) => p.status === "published")
    .map((p) => ({
      id: p.id,
      title: p.title,
      division: "digital" as const,
      category: p.category,
      subcategory: p.subcategory || p.category,
      brand: "OGS Originals",
      inventorySource: "owned" as const,
      priceUsd: p.priceUsd,
      markupLabel: "Owned Digital",
      rating: 4.9,
      reviewsCount: 12,
      badge: `v${p.version} • ${p.formatFamily.toUpperCase()}`,
      badgeTone: "primary" as const,
      availabilityLabel: `Digital Download • ${Math.max(1, Math.round(p.fileSizeBytes / 1024))} KB`,
      availabilityTone: "primary" as const,
      imageUrl: p.thumbnailUrl,
      iconName:
        p.formatFamily === "video"
          ? "movie"
          : p.formatFamily === "audio"
            ? "headphones"
            : p.formatFamily === "ebook"
              ? "menu_book"
              : p.formatFamily === "template"
                ? "design_services"
                : "description",
      subtitle: `${p.formatFamily.toUpperCase()} • v${p.version} • ${p.maxDownloads} Downloads`,
      description: p.description,
      specs: [
        { label: "Format", value: p.mimeType || p.formatFamily.toUpperCase() },
        { label: "Current Version", value: `v${p.version}` },
        { label: "Download Quota", value: `${p.maxDownloads} downloads (${p.linkTtlMinutes} min link expiry)` },
      ],
      status: "published" as const,
      stockCount: 999,
    }));

  const hiddenIds = digitalStore.products
    .filter((p) => p.status !== "published")
    .map((p) => p.id);

  return { publishedProducts, hiddenIds };
}

export function createOrUpdateDigitalProduct(params: {
  id?: string;
  title: string;
  category: string;
  subcategory?: string;
  formatFamily?: DigitalFormatFamily;
  description: string;
  thumbnailUrl?: string;
  priceUsd: number;
  costUsd?: number;
  status?: DigitalPublicationStatus;
  version?: string;
  maxDownloads?: number;
  linkTtlMinutes?: number;
  adminEmail: string;
}): { ok: true; product: DigitalProductRecord } | { ok: false; error: string } {
  const title = params.title.trim().slice(0, 140);
  const category = params.category.trim().slice(0, 64) || "Templates & PDF";
  if (!title) {
    return { ok: false, error: "Digital product title is required." };
  }
  const priceUsd = Number(params.priceUsd);
  const costUsd = Number(params.costUsd || 0);
  if (!Number.isFinite(priceUsd) || priceUsd < 0) {
    return { ok: false, error: "Valid non-negative retail price is required." };
  }

  const maxDownloads = Math.max(1, Math.min(1000, Math.round(Number(params.maxDownloads || 5))));
  const linkTtlMinutes = Math.max(1, Math.min(1440, Math.round(Number(params.linkTtlMinutes || 15))));
  const now = new Date().toISOString();

  const existing = params.id ? digitalStore.products.find((p) => p.id === params.id) : undefined;
  if (existing) {
    existing.title = title;
    existing.category = category;
    existing.subcategory = (params.subcategory || existing.subcategory || category).slice(0, 64);
    if (params.formatFamily) existing.formatFamily = params.formatFamily;
    existing.description = (params.description || existing.description).trim().slice(0, 1000);
    if (params.thumbnailUrl !== undefined) existing.thumbnailUrl = params.thumbnailUrl.trim().slice(0, 1000) || undefined;
    existing.priceUsd = Number(priceUsd.toFixed(2));
    existing.costUsd = Number(Math.max(0, costUsd).toFixed(2));
    if (params.status) existing.status = params.status;
    if (params.version && params.version.trim()) existing.version = params.version.trim().slice(0, 32);
    existing.maxDownloads = maxDownloads;
    existing.linkTtlMinutes = linkTtlMinutes;
    existing.updatedAt = now;

    // Also update active deliveries if download limit increased or metadata updated
    for (const del of digitalStore.deliveries) {
      if (del.productId === existing.id) {
        del.productTitle = existing.title;
        del.category = existing.category;
        del.maxDownloads = existing.maxDownloads;
        del.linkTtlMinutes = existing.linkTtlMinutes;
        del.updatedAt = now;
      }
    }
    appendDigitalAudit(
      params.adminEmail,
      "DIGITAL_PRODUCT_UPDATED",
      existing.id,
      `Updated "${existing.title}" (status=${existing.status}, price=$${existing.priceUsd}, maxDownloads=${maxDownloads}, ttl=${linkTtlMinutes}m).`,
    );
    saveStore();
    return { ok: true, product: existing };
  }

  const slug = sanitizeSafeSegment(title.toLowerCase().replace(/\s+/g, "-"), "digital").slice(0, 40);
  const newId = `${slug}-${crypto.randomBytes(2).toString("hex")}`;
  const initialVersion = (params.version || "1.0.0").trim().slice(0, 32);
  const record: DigitalProductRecord = {
    id: newId,
    title,
    category,
    subcategory: (params.subcategory || category).slice(0, 64),
    formatFamily: params.formatFamily || "pdf",
    description: (params.description || "Curated digital product with verified download delivery.").trim().slice(0, 1000),
    thumbnailUrl: params.thumbnailUrl?.trim().slice(0, 1000) || undefined,
    priceUsd: Number(priceUsd.toFixed(2)),
    costUsd: Number(Math.max(0, costUsd).toFixed(2)),
    status: params.status || "draft",
    version: initialVersion,
    fileName: "",
    mimeType: "",
    fileSizeBytes: 0,
    checksumSha256: "",
    vaultRelativePath: "",
    firebaseStorageSynced: false,
    maxDownloads,
    linkTtlMinutes,
    versionHistory: [],
    createdAt: now,
    updatedAt: now,
    createdBy: params.adminEmail,
  };
  digitalStore.products.unshift(record);
  appendDigitalAudit(
    params.adminEmail,
    "DIGITAL_PRODUCT_CREATED",
    record.id,
    `Created digital product "${record.title}" ($${record.priceUsd}, status=${record.status}).`,
  );
  saveStore();
  return { ok: true, product: record };
}

export async function uploadDigitalProductFile(params: {
  productId: string;
  fileName: string;
  mimeType: string;
  buffer: Buffer;
  version?: string;
  releaseNotes?: string;
  firebaseStoragePath?: string;
  firebaseStorageBucket?: string;
  firebaseStorageSynced?: boolean;
  notifyEntitledBuyers?: boolean;
  adminEmail: string;
}): Promise<
  | {
      ok: true;
      product: DigitalProductRecord;
      notifiedCustomers: number;
      emailStatuses: EmailDispatchLog[];
    }
  | { ok: false; statusCode: number; error: string }
> {
  const product = digitalStore.products.find((p) => p.id === params.productId);
  if (!product) {
    return { ok: false, statusCode: 404, error: `Digital product "${params.productId}" not found.` };
  }

  const validation = validateDigitalFileUpload({
    fileName: params.fileName,
    mimeType: params.mimeType,
    buffer: params.buffer,
  });
  if (!validation.ok) {
    appendDigitalAudit(
      params.adminEmail,
      "DIGITAL_UPLOAD_REJECTED",
      product.id,
      `Rejected upload "${params.fileName}": ${validation.error}`,
    );
    return { ok: false, statusCode: 400, error: validation.error };
  }

  // Determine next version string cleanly
  let nextVersion = (params.version || "").trim().slice(0, 32);
  if (!nextVersion) {
    if (!product.fileName) {
      nextVersion = product.version || "1.0.0";
    } else {
      const parts = product.version.split(".");
      const patchNum = Number(parts[parts.length - 1]);
      if (!Number.isNaN(patchNum)) {
        parts[parts.length - 1] = String(patchNum + 1);
        nextVersion = parts.join(".");
      } else {
        nextVersion = `${product.version}.1`;
      }
    }
  }

  let vaultRelativePath = "";
  let checksumSha256 = crypto.createHash("sha256").update(params.buffer).digest("hex");
  let blobId: string | undefined;
  let blobBackend: DigitalVersionEntry["blobBackend"];

  if (getActiveCoordinatorDb()) {
    const blobSaved = await savePrivateDigitalBlob({
      productId: product.id,
      version: nextVersion,
      fileName: validation.safeFileName,
      mimeType: params.mimeType || validation.spec.mimes[0] || "application/octet-stream",
      buffer: params.buffer,
    });
    if (!blobSaved.ok) {
      return {
        ok: false,
        statusCode: blobSaved.code === "FILE_TOO_LARGE_FOR_SPARK" ? 413 : 503,
        error: blobSaved.error,
      };
    }
    blobId = blobSaved.blobId;
    checksumSha256 = blobSaved.checksumSha256;
    blobBackend = blobSaved.backend;
  } else if (!isEphemeralTmpAllowed()) {
    return {
      ok: false,
      statusCode: 503,
      error: "Durable private storage is unavailable in production; refusing ephemeral /tmp upload.",
    };
  } else {
    const saved = writeVaultFile(product.id, nextVersion, validation.safeFileName, params.buffer);
    vaultRelativePath = saved.relativePath;
    checksumSha256 = saved.checksumSha256;
    blobBackend = "local_dev_vault";
  }

  const storagePath =
    params.firebaseStoragePath || `digital-products/${product.id}/v-${nextVersion}/${validation.safeFileName}`;
  const storageBucket = params.firebaseStorageBucket;
  const storageSynced = false; // Firebase Storage disabled on Spark plan; encrypted chunks live in Firestore or dev vault.

  const now = new Date().toISOString();
  const verEntry: DigitalVersionEntry = {
    version: nextVersion,
    fileName: validation.safeFileName,
    mimeType: params.mimeType || validation.spec.mimes[0] || "application/octet-stream",
    fileSizeBytes: params.buffer.length,
    checksumSha256,
    vaultRelativePath,
    firebaseStoragePath: storagePath,
    firebaseStorageBucket: storageBucket,
    firebaseStorageSynced: storageSynced,
    blobId,
    blobBackend,
    uploadedAt: now,
    uploadedBy: params.adminEmail,
    releaseNotes: params.releaseNotes?.trim().slice(0, 300),
  };

  product.version = nextVersion;
  product.fileName = verEntry.fileName;
  product.mimeType = verEntry.mimeType;
  product.fileSizeBytes = verEntry.fileSizeBytes;
  product.checksumSha256 = verEntry.checksumSha256;
  product.vaultRelativePath = verEntry.vaultRelativePath;
  product.firebaseStoragePath = verEntry.firebaseStoragePath;
  product.firebaseStorageBucket = verEntry.firebaseStorageBucket;
  product.firebaseStorageSynced = verEntry.firebaseStorageSynced;
  product.blobId = verEntry.blobId;
  product.blobBackend = verEntry.blobBackend;
  product.formatFamily = validation.spec.family;
  product.updatedAt = now;
  product.versionHistory.unshift(verEntry);
  persistDigitalProductDoc(product);

  appendDigitalAudit(
    params.adminEmail,
    "DIGITAL_FILE_UPLOADED",
    product.id,
    `Uploaded ${verEntry.fileName} (${verEntry.fileSizeBytes} bytes, v${nextVersion}, SHA-256 ${verEntry.checksumSha256.slice(0, 12)}..., FirebaseStorage=${verEntry.firebaseStorageSynced ? "synced" : "vault_only"}).`,
  );

  const emailStatuses: EmailDispatchLog[] = [];
  if (params.notifyEntitledBuyers) {
    const activeBuyers = digitalStore.deliveries.filter(
      (d) => d.productId === product.id && d.status === "active",
    );
    for (const del of activeBuyers) {
      del.versionGranted = nextVersion;
      del.updatedAt = now;
      const log = await sendDigitalProductUpdateEmail({
        customerEmail: del.customerEmail,
        customerName: del.customerName,
        orderRef: del.orderRef,
        productId: product.id,
        productTitle: product.title,
        newVersion: nextVersion,
        releaseNotes: verEntry.releaseNotes,
        deliveryId: del.deliveryId,
      });
      emailStatuses.push(log);
    }
  }

  saveStore();
  return {
    ok: true,
    product,
    notifiedCustomers: emailStatuses.length,
    emailStatuses,
  };
}

export async function grantDigitalDeliveryForVerifiedOrder(params: {
  orderRef: string;
  txRef: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  verifiedByServer: boolean;
  paymentStatus: string;
  itemTitles: string[];
  digitalItems?: { productId?: string; title?: string; qty?: number }[];
}): Promise<{
  granted: DigitalDeliveryRecord[];
  duplicateSkipped: number;
  deniedReason?: string;
  emailLog?: EmailDispatchLog;
}> {
  if (!params.verifiedByServer || params.paymentStatus !== "succeeded") {
    appendDigitalAudit(
      "payment-gate",
      "DIGITAL_DELIVERY_DENIED_UNVERIFIED",
      params.orderRef,
      `Blocked digital delivery for ${params.orderRef}: paymentStatus=${params.paymentStatus}, verifiedByServer=${params.verifiedByServer}.`,
    );
    return {
      granted: [],
      duplicateSkipped: 0,
      deniedReason: `Payment is not server-verified (status=${params.paymentStatus}). Digital delivery strictly remains locked.`,
    };
  }

  // Resolve purchased digital products from explicit digitalItems or matching titles
  const matchedProducts: DigitalProductRecord[] = [];
  if (Array.isArray(params.digitalItems) && params.digitalItems.length > 0) {
    for (const item of params.digitalItems) {
      const found =
        digitalStore.products.find((p) => p.id === item.productId) ||
        digitalStore.products.find((p) => item.title && p.title.toLowerCase() === item.title.toLowerCase());
      if (found && !matchedProducts.some((m) => m.id === found.id)) {
        matchedProducts.push(found);
      }
    }
  }
  if (matchedProducts.length === 0) {
    for (const title of params.itemTitles) {
      const found = digitalStore.products.find((p) => p.title.toLowerCase() === title.toLowerCase());
      if (found && !matchedProducts.some((m) => m.id === found.id)) {
        matchedProducts.push(found);
      }
    }
  }

  if (matchedProducts.length === 0) {
    return { granted: [], duplicateSkipped: 0 };
  }

  const now = new Date().toISOString();
  const newlyGranted: DigitalDeliveryRecord[] = [];
  let duplicateSkipped = 0;

  for (const prod of matchedProducts) {
    const existing = digitalStore.deliveries.find(
      (d) => d.orderRef === params.orderRef && d.productId === prod.id,
    );
    if (existing) {
      duplicateSkipped++;
      continue;
    }

    const hasFile = Boolean(
      prod.blobId ||
        (prod.vaultRelativePath && fs.existsSync(resolveVaultPathSafely(prod.vaultRelativePath))),
    );
    const deliveryCandidate: DigitalDeliveryRecord = {
      deliveryId: `DEL-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
      orderRef: params.orderRef,
      txRef: params.txRef,
      userId: params.userId,
      customerName: params.customerName.slice(0, 120),
      customerEmail: params.customerEmail.slice(0, 160),
      productId: prod.id,
      productTitle: prod.title,
      category: prod.category,
      status: hasFile ? "active" : "failed",
      versionGranted: prod.version,
      downloadsUsed: 0,
      maxDownloads: prod.maxDownloads,
      linkTtlMinutes: prod.linkTtlMinutes,
      emailStatus: "not_configured",
      emailDetail: "Pending notification dispatch",
      createdAt: now,
      updatedAt: now,
    };

    const atomicGrant = await atomicGrantDigitalDelivery({
      orderRef: params.orderRef,
      productId: prod.id,
      deliveryRecord: deliveryCandidate as unknown as Record<string, unknown> & { deliveryId: string },
    });
    if (atomicGrant.mode === "error") {
      appendDigitalAudit(
        "digital-delivery",
        "DIGITAL_DELIVERY_TX_ERROR",
        params.orderRef,
        `Atomic entitlement transaction failed for ${prod.id}: ${atomicGrant.error}`,
      );
      continue;
    }
    if (atomicGrant.mode === "committed" && !atomicGrant.created) {
      duplicateSkipped++;
      continue;
    }
    const delivery = atomicGrant.record as unknown as DigitalDeliveryRecord;

    if (!hasFile) {
      delivery.emailStatus = "failed";
      delivery.emailDetail = "Product file binary missing from durable storage; delivery flagged for admin attention.";
      appendDigitalAudit(
        "digital-delivery",
        "DIGITAL_DELIVERY_FAILED_NO_FILE",
        delivery.deliveryId,
        `Delivery ${delivery.deliveryId} for ${prod.title} marked failed because file binary is missing.`,
      );
    }

    digitalStore.deliveries.unshift(delivery);
    persistDigitalDeliveryDoc(delivery);
    newlyGranted.push(delivery);
  }

  let emailLog: EmailDispatchLog | undefined;
  const activeNew = newlyGranted.filter((d) => d.status === "active");
  if (activeNew.length > 0) {
    const maxDl = Math.max(...activeNew.map((d) => d.maxDownloads));
    const maxTtl = Math.max(...activeNew.map((d) => d.linkTtlMinutes));
    emailLog = await sendDigitalPurchaseAndAccessEmail({
      customerEmail: params.customerEmail,
      customerName: params.customerName,
      orderRef: params.orderRef,
      txRef: params.txRef,
      productTitles: activeNew.map((d) => d.productTitle),
      maxDownloads: maxDl,
      linkTtlMinutes: maxTtl,
      deliveryId: activeNew[0].deliveryId,
    });
    for (const del of activeNew) {
      del.emailStatus = emailLog.status;
      del.emailDetail = emailLog.detail;
      del.updatedAt = new Date().toISOString();
    }
    appendDigitalAudit(
      "payment-verified-delivery",
      "DIGITAL_DELIVERY_GRANTED",
      params.orderRef,
      `Granted ${activeNew.length} digital license(s) for ${params.customerEmail} (Email: ${emailLog.status}).`,
    );
  }

  saveStore();
  return { granted: newlyGranted, duplicateSkipped, emailLog };
}

export async function revokeDigitalDeliveriesForOrder(params: {
  orderRef: string;
  reason: string;
  adminEmail: string;
  notifyCustomer?: boolean;
}): Promise<{ revokedCount: number; deliveries: DigitalDeliveryRecord[] }> {
  const matches = digitalStore.deliveries.filter(
    (d) => d.orderRef === params.orderRef && d.status !== "revoked",
  );
  const now = new Date().toISOString();
  for (const del of matches) {
    del.status = "revoked";
    del.revokedReason = params.reason.slice(0, 240);
    del.revokedAt = now;
    del.revokedBy = params.adminEmail;
    del.updatedAt = now;
    appendDigitalAudit(
      params.adminEmail,
      "DIGITAL_ACCESS_REVOKED",
      del.deliveryId,
      `Revoked download access for ${del.productTitle} (Order ${del.orderRef}): ${del.revokedReason}`,
    );
    if (params.notifyCustomer !== false) {
      const log = await sendDigitalAccessRevokedEmail({
        customerEmail: del.customerEmail,
        customerName: del.customerName,
        orderRef: del.orderRef,
        productId: del.productId,
        productTitle: del.productTitle,
        reason: del.revokedReason,
        deliveryId: del.deliveryId,
      });
      del.emailStatus = log.status;
      del.emailDetail = log.detail;
    }
  }
  saveStore();
  return { revokedCount: matches.length, deliveries: matches };
}

export async function toggleDigitalDeliveryAccess(params: {
  deliveryId: string;
  action: "revoke" | "restore";
  reason?: string;
  adminEmail: string;
}): Promise<{ ok: true; delivery: DigitalDeliveryRecord } | { ok: false; statusCode: number; error: string }> {
  const del = digitalStore.deliveries.find((d) => d.deliveryId === params.deliveryId);
  if (!del) {
    return { ok: false, statusCode: 404, error: `Delivery ${params.deliveryId} not found.` };
  }
  const now = new Date().toISOString();
  if (params.action === "revoke") {
    del.status = "revoked";
    del.revokedReason = (params.reason || "Revoked by Super Administrator").slice(0, 240);
    del.revokedAt = now;
    del.revokedBy = params.adminEmail;
    del.updatedAt = now;
    const log = await sendDigitalAccessRevokedEmail({
      customerEmail: del.customerEmail,
      customerName: del.customerName,
      orderRef: del.orderRef,
      productId: del.productId,
      productTitle: del.productTitle,
      reason: del.revokedReason,
      deliveryId: del.deliveryId,
    });
    del.emailStatus = log.status;
    del.emailDetail = log.detail;
    appendDigitalAudit(params.adminEmail, "DIGITAL_DELIVERY_REVOKED", del.deliveryId, del.revokedReason);
  } else {
    del.status = "active";
    del.revokedReason = undefined;
    del.revokedAt = undefined;
    del.updatedAt = now;
    appendDigitalAudit(
      params.adminEmail,
      "DIGITAL_DELIVERY_RESTORED",
      del.deliveryId,
      `Restored digital license for Order ${del.orderRef}.`,
    );
  }
  saveStore();
  return { ok: true, delivery: del };
}

interface DownloadTokenPayload {
  d: string; // deliveryId
  u: string; // userId
  e: string; // lowercase email
  p: string; // productId
  v: string; // version
  exp: number; // epoch ms
  n: string; // nonce
}

export function issueSignedDownloadToken(params: {
  delivery: DigitalDeliveryRecord;
  versionOverride?: string;
  ttlMsOverride?: number;
}): { token: string; expiresAt: string; version: string } {
  const prod = digitalStore.products.find((p) => p.id === params.delivery.productId);
  const version = params.versionOverride || prod?.version || params.delivery.versionGranted;
  const ttlMs =
    typeof params.ttlMsOverride === "number"
      ? params.ttlMsOverride
      : Math.max(60_000, params.delivery.linkTtlMinutes * 60_000);
  const exp = Date.now() + ttlMs;

  const payloadObj: DownloadTokenPayload = {
    d: params.delivery.deliveryId,
    u: params.delivery.userId,
    e: params.delivery.customerEmail.toLowerCase(),
    p: params.delivery.productId,
    v: version,
    exp,
    n: crypto.randomBytes(6).toString("hex"),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(payloadB64)
    .digest("base64url");

  return {
    token: `${payloadB64}.${sig}`,
    expiresAt: new Date(exp).toISOString(),
    version,
  };
}

export function verifySignedDownloadToken(token: string):
  | { ok: true; payload: DownloadTokenPayload }
  | { ok: false; code: "INVALID_TOKEN" | "TOKEN_EXPIRED"; error: string } {
  const parts = token.trim().split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, code: "INVALID_TOKEN", error: "Malformed signed download token." };
  }
  const [payloadB64, providedSig] = parts;
  const expectedSig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(payloadB64)
    .digest("base64url");

  const bufA = Buffer.from(providedSig, "utf8");
  const bufB = Buffer.from(expectedSig, "utf8");
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return { ok: false, code: "INVALID_TOKEN", error: "Invalid cryptographic download signature." };
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as DownloadTokenPayload;
    if (!payload || !payload.d || !payload.p || typeof payload.exp !== "number") {
      return { ok: false, code: "INVALID_TOKEN", error: "Incomplete signed download payload." };
    }
    if (Date.now() > payload.exp) {
      return {
        ok: false,
        code: "TOKEN_EXPIRED",
        error: "This temporary download link has expired. Please generate a fresh link from your Digital Library.",
      };
    }
    return { ok: true, payload };
  } catch {
    return { ok: false, code: "INVALID_TOKEN", error: "Corrupted signed download payload." };
  }
}

function recordDownloadEvent(evt: Omit<DigitalDownloadEventRecord, "id" | "timestamp">) {
  digitalStore.downloadEvents.unshift({
    id: `DL-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
    timestamp: new Date().toISOString(),
    ...evt,
  });
  saveStore();
}

export function createCustomerSignedDownloadLink(params: {
  deliveryId: string;
  requesterUid: string;
  requesterEmail: string;
  isSuperAdmin: boolean;
  requestedVersion?: string;
}):
  | {
      ok: true;
      downloadUrl: string;
      expiresAt: string;
      expiresInMinutes: number;
      version: string;
      remainingDownloads: number;
    }
  | { ok: false; statusCode: number; error: string } {
  const delivery = digitalStore.deliveries.find((d) => d.deliveryId === params.deliveryId);
  if (!delivery) {
    return { ok: false, statusCode: 404, error: "Digital delivery license not found." };
  }

  const ownsByUid = delivery.userId !== "guest" && delivery.userId === params.requesterUid;
  const ownsByEmail =
    Boolean(params.requesterEmail) &&
    delivery.customerEmail.toLowerCase() === params.requesterEmail.toLowerCase();

  if (!params.isSuperAdmin && !ownsByUid && !ownsByEmail) {
    recordDownloadEvent({
      deliveryId: delivery.deliveryId,
      orderRef: delivery.orderRef,
      userId: params.requesterUid,
      customerEmail: params.requesterEmail,
      productId: delivery.productId,
      productTitle: delivery.productTitle,
      version: delivery.versionGranted,
      fileName: "",
      outcome: "blocked_unauthorized",
      detail: `Blocked unauthorized link request by ${params.requesterEmail || params.requesterUid}.`,
    });
    return { ok: false, statusCode: 403, error: "Forbidden: You do not own this digital product license." };
  }

  if (delivery.status !== "active") {
    recordDownloadEvent({
      deliveryId: delivery.deliveryId,
      orderRef: delivery.orderRef,
      userId: delivery.userId,
      customerEmail: delivery.customerEmail,
      productId: delivery.productId,
      productTitle: delivery.productTitle,
      version: delivery.versionGranted,
      fileName: "",
      outcome: "blocked_revoked",
      detail: delivery.revokedReason || `Delivery status is ${delivery.status}.`,
    });
    return {
      ok: false,
      statusCode: 403,
      error: delivery.revokedReason
        ? `Access revoked: ${delivery.revokedReason}`
        : `Digital access is not active (status: ${delivery.status}).`,
    };
  }

  if (delivery.downloadsUsed >= delivery.maxDownloads) {
    recordDownloadEvent({
      deliveryId: delivery.deliveryId,
      orderRef: delivery.orderRef,
      userId: delivery.userId,
      customerEmail: delivery.customerEmail,
      productId: delivery.productId,
      productTitle: delivery.productTitle,
      version: delivery.versionGranted,
      fileName: "",
      outcome: "blocked_limit",
      detail: `Download limit reached (${delivery.downloadsUsed}/${delivery.maxDownloads}).`,
    });
    return {
      ok: false,
      statusCode: 403,
      error: `Download limit reached (${delivery.downloadsUsed}/${delivery.maxDownloads} used). Contact support if you need a reset.`,
    };
  }

  const product = digitalStore.products.find((p) => p.id === delivery.productId);
  if (!product) {
    return { ok: false, statusCode: 404, error: "Associated digital product record no longer exists." };
  }
  if (product.status === "archived") {
    return {
      ok: false,
      statusCode: 403,
      error: "This digital product has been archived by the administrator.",
    };
  }

  const targetVersion = params.requestedVersion || product.version;
  const issued = issueSignedDownloadToken({
    delivery,
    versionOverride: targetVersion,
  });

  return {
    ok: true,
    downloadUrl: `/api/digital/download?token=${encodeURIComponent(issued.token)}`,
    expiresAt: issued.expiresAt,
    expiresInMinutes: delivery.linkTtlMinutes,
    version: issued.version,
    remainingDownloads: Math.max(0, delivery.maxDownloads - delivery.downloadsUsed),
  };
}

export function redeemSignedDownloadToken(token: string):
  | {
      ok: true;
      filePath: string;
      storagePath?: string;
      fileName: string;
      mimeType: string;
      fileSizeBytes: number;
      delivery: DigitalDeliveryRecord;
      version: string;
    }
  | { ok: false; statusCode: number; code: string; error: string } {
  const verified = verifySignedDownloadToken(token);
  if (!verified.ok) {
    if (verified.code === "TOKEN_EXPIRED") {
      // Best-effort log expiration if payload can still be decoded
      try {
        const rawPayload = JSON.parse(
          Buffer.from(token.split(".")[0], "base64url").toString("utf8"),
        ) as DownloadTokenPayload;
        const del = digitalStore.deliveries.find((d) => d.deliveryId === rawPayload.d);
        if (del) {
          recordDownloadEvent({
            deliveryId: del.deliveryId,
            orderRef: del.orderRef,
            userId: del.userId,
            customerEmail: del.customerEmail,
            productId: del.productId,
            productTitle: del.productTitle,
            version: rawPayload.v,
            fileName: "",
            outcome: "blocked_expired",
            detail: "Attempted download using expired signed link.",
          });
        }
      } catch {
        // Ignore parse failure
      }
      return { ok: false, statusCode: 410, code: "TOKEN_EXPIRED", error: verified.error };
    }
    return { ok: false, statusCode: 403, code: "INVALID_TOKEN", error: verified.error };
  }

  const payload = verified.payload;
  const delivery = digitalStore.deliveries.find((d) => d.deliveryId === payload.d);
  if (!delivery) {
    return { ok: false, statusCode: 404, code: "NOT_FOUND", error: "Digital license record not found." };
  }
  if (delivery.status !== "active") {
    recordDownloadEvent({
      deliveryId: delivery.deliveryId,
      orderRef: delivery.orderRef,
      userId: delivery.userId,
      customerEmail: delivery.customerEmail,
      productId: delivery.productId,
      productTitle: delivery.productTitle,
      version: payload.v,
      fileName: "",
      outcome: "blocked_revoked",
      detail: delivery.revokedReason || "Download blocked because access is revoked.",
    });
    return {
      ok: false,
      statusCode: 403,
      code: "ACCESS_REVOKED",
      error: delivery.revokedReason
        ? `Access revoked: ${delivery.revokedReason}`
        : "Download access has been revoked for this order.",
    };
  }
  if (delivery.downloadsUsed >= delivery.maxDownloads) {
    recordDownloadEvent({
      deliveryId: delivery.deliveryId,
      orderRef: delivery.orderRef,
      userId: delivery.userId,
      customerEmail: delivery.customerEmail,
      productId: delivery.productId,
      productTitle: delivery.productTitle,
      version: payload.v,
      fileName: "",
      outcome: "blocked_limit",
      detail: `Blocked download: limit ${delivery.downloadsUsed}/${delivery.maxDownloads} reached.`,
    });
    return {
      ok: false,
      statusCode: 403,
      code: "DOWNLOAD_LIMIT_REACHED",
      error: `Download limit reached (${delivery.downloadsUsed}/${delivery.maxDownloads} used).`,
    };
  }

  const product = digitalStore.products.find((p) => p.id === delivery.productId);
  if (!product) {
    return { ok: false, statusCode: 404, code: "PRODUCT_NOT_FOUND", error: "Digital product record missing." };
  }
  if (product.status === "archived") {
    return { ok: false, statusCode: 403, code: "PRODUCT_ARCHIVED", error: "Product has been archived." };
  }

  const versionSpec =
    product.versionHistory.find((v) => v.version === payload.v) ||
    product.versionHistory[0];

  const relPath = versionSpec?.vaultRelativePath || product.vaultRelativePath;
  const fileName = versionSpec?.fileName || product.fileName || `${product.id}.bin`;
  const mimeType = versionSpec?.mimeType || product.mimeType || "application/octet-stream";

  const syncedStoragePath = versionSpec?.firebaseStorageSynced
    ? versionSpec.firebaseStoragePath
    : product.firebaseStorageSynced
      ? product.firebaseStoragePath
      : undefined;

  if (!relPath && !syncedStoragePath) {
    return { ok: false, statusCode: 404, code: "FILE_MISSING", error: "Digital product file has not been uploaded yet." };
  }

  const absPath = relPath ? resolveVaultPathSafely(relPath) : "";
  const localExists = Boolean(absPath && fs.existsSync(absPath));
  if (!localExists && !syncedStoragePath) {
    return { ok: false, statusCode: 404, code: "FILE_MISSING", error: "Stored digital binary missing from private vault." };
  }

  const fileSizeBytes = localExists
    ? fs.statSync(absPath).size
    : Number(versionSpec?.fileSizeBytes || product.fileSizeBytes || 0);
  const now = new Date().toISOString();
  delivery.downloadsUsed += 1;
  delivery.lastDownloadAt = now;
  delivery.updatedAt = now;
  persistDigitalDeliveryDoc(delivery);

  recordDownloadEvent({
    deliveryId: delivery.deliveryId,
    orderRef: delivery.orderRef,
    userId: delivery.userId,
    customerEmail: delivery.customerEmail,
    productId: delivery.productId,
    productTitle: delivery.productTitle,
    version: payload.v,
    fileName,
    outcome: "completed",
    detail: `Served ${fileName} (v${payload.v}) • download ${delivery.downloadsUsed} of ${delivery.maxDownloads}.`,
  });

  return {
    ok: true,
    filePath: localExists ? absPath : "",
    storagePath: syncedStoragePath,
    fileName,
    mimeType,
    fileSizeBytes,
    delivery,
    version: payload.v,
  };
}

export async function redeemSignedDownloadTokenAtomic(token: string): Promise<
  | {
      ok: true;
      filePath: string;
      storagePath?: string;
      blobId?: string;
      fileName: string;
      mimeType: string;
      fileSizeBytes: number;
      delivery: DigitalDeliveryRecord;
      version: string;
    }
  | { ok: false; statusCode: number; code: string; error: string }
> {
  const verified = verifySignedDownloadToken(token);
  if (!verified.ok) {
    return redeemSignedDownloadToken(token);
  }

  const payload = verified.payload;
  const localDelivery = digitalStore.deliveries.find((d) => d.deliveryId === payload.d);
  const product = digitalStore.products.find((p) => p.id === (localDelivery?.productId || payload.p));
  if (!product) {
    return { ok: false, statusCode: 404, code: "PRODUCT_NOT_FOUND", error: "Digital product record missing." };
  }
  if (product.status === "archived") {
    return { ok: false, statusCode: 403, code: "PRODUCT_ARCHIVED", error: "Product has been archived." };
  }

  const versionSpec =
    product.versionHistory.find((v) => v.version === payload.v) || product.versionHistory[0];
  const relPath = versionSpec?.vaultRelativePath || product.vaultRelativePath;
  const blobId = versionSpec?.blobId || product.blobId;
  const fileName = versionSpec?.fileName || product.fileName || `${product.id}.bin`;
  const mimeType = versionSpec?.mimeType || product.mimeType || "application/octet-stream";
  const syncedStoragePath = versionSpec?.firebaseStorageSynced
    ? versionSpec.firebaseStoragePath
    : product.firebaseStorageSynced
      ? product.firebaseStoragePath
      : undefined;

  if (!relPath && !blobId && !syncedStoragePath) {
    return { ok: false, statusCode: 404, code: "FILE_MISSING", error: "Digital product file has not been uploaded yet." };
  }

  const absPath = relPath && isEphemeralTmpAllowed() ? resolveVaultPathSafely(relPath) : "";
  const localExists = Boolean(absPath && fs.existsSync(absPath));
  if (!localExists && !blobId && !syncedStoragePath) {
    return { ok: false, statusCode: 404, code: "FILE_MISSING", error: "Stored digital binary missing from durable storage." };
  }

  const quotaResult = await atomicRedeemDigitalDownloadQuota({
    deliveryId: payload.d,
    fallbackRecord: localDelivery as unknown as Record<string, unknown> | undefined,
  });

  if (quotaResult.mode === "local_only") {
    return redeemSignedDownloadToken(token);
  }
  if (!quotaResult.ok) {
    const code = quotaResult.mode === "error" ? "STORAGE_UNAVAILABLE" : quotaResult.code;
    const statusCode = code === "NOT_FOUND" ? 404 : code === "STORAGE_UNAVAILABLE" ? 503 : 403;
    return { ok: false, statusCode, code, error: quotaResult.error };
  }

  const delivery = (localDelivery || (quotaResult.record as unknown as DigitalDeliveryRecord));
  if (localDelivery) {
    localDelivery.downloadsUsed = quotaResult.downloadsUsed;
    localDelivery.lastDownloadAt = String(quotaResult.record.lastDownloadAt || new Date().toISOString());
    localDelivery.updatedAt = localDelivery.lastDownloadAt;
  }

  const fileSizeBytes = localExists
    ? fs.statSync(absPath).size
    : Number(versionSpec?.fileSizeBytes || product.fileSizeBytes || 0);

  recordDownloadEvent({
    deliveryId: delivery.deliveryId,
    orderRef: delivery.orderRef,
    userId: delivery.userId,
    customerEmail: delivery.customerEmail,
    productId: delivery.productId,
    productTitle: delivery.productTitle,
    version: payload.v,
    fileName,
    outcome: "completed",
    detail: `Served ${fileName} (v${payload.v}) • download ${quotaResult.downloadsUsed} of ${quotaResult.maxDownloads}.`,
  });

  return {
    ok: true,
    filePath: localExists ? absPath : "",
    storagePath: syncedStoragePath,
    blobId,
    fileName,
    mimeType,
    fileSizeBytes,
    delivery,
    version: payload.v,
  };
}

export async function fetchPrivateDigitalStorageBuffer(storagePathOrBlobId?: string): Promise<Buffer | null> {
  if (!storagePathOrBlobId) return null;
  if (storagePathOrBlobId.startsWith("blob_")) {
    return readPrivateDigitalBlob({ blobId: storagePathOrBlobId });
  }
  // External Firebase Storage bucket remains intentionally disabled on Spark plan.
  return null;
}

export function getCustomerDigitalLibrary(params: { userId: string; email: string }) {
  const normEmail = (params.email || "").trim().toLowerCase();
  const owned = digitalStore.deliveries.filter(
    (d) =>
      (d.userId !== "guest" && d.userId === params.userId) ||
      (normEmail && d.customerEmail.toLowerCase() === normEmail),
  );

  return owned.map((del) => {
    const prod = digitalStore.products.find((p) => p.id === del.productId);
    const history = digitalStore.downloadEvents
      .filter((ev) => ev.deliveryId === del.deliveryId)
      .slice(0, 20);
    const hasNewerVersion = Boolean(prod && prod.version !== del.versionGranted && del.status === "active");
    return {
      deliveryId: del.deliveryId,
      orderRef: del.orderRef,
      txRef: del.txRef,
      productId: del.productId,
      productTitle: prod?.title || del.productTitle,
      category: prod?.category || del.category,
      formatFamily: prod?.formatFamily || "pdf",
      description: prod?.description || "Verified digital product purchase.",
      thumbnailUrl: prod?.thumbnailUrl,
      fileName: prod?.fileName || "",
      mimeType: prod?.mimeType || "",
      fileSizeBytes: prod?.fileSizeBytes || 0,
      versionGranted: del.versionGranted,
      latestVersion: prod?.version || del.versionGranted,
      hasNewerVersion,
      releaseNotes: prod?.versionHistory[0]?.releaseNotes,
      status: del.status,
      revokedReason: del.revokedReason,
      downloadsUsed: del.downloadsUsed,
      maxDownloads: del.maxDownloads,
      remainingDownloads: Math.max(0, del.maxDownloads - del.downloadsUsed),
      linkTtlMinutes: del.linkTtlMinutes,
      emailStatus: del.emailStatus,
      purchasedAt: del.createdAt,
      lastDownloadAt: del.lastDownloadAt,
      downloadHistory: history,
    };
  });
}

export function getAdminDigitalOverview(filters?: {
  search?: string;
  category?: string;
  status?: string;
  sort?: string;
  fromDate?: string;
  toDate?: string;
}) {
  const q = (filters?.search || "").trim().toLowerCase();
  const cat = (filters?.category || "all").toLowerCase();
  const statusFilter = (filters?.status || "all").toLowerCase();
  const sort = filters?.sort || "newest";
  const fromMs = filters?.fromDate ? Date.parse(filters.fromDate) : NaN;
  const toMs = filters?.toDate ? Date.parse(filters.toDate) + 86_400_000 : NaN;

  // Compute per-product sales & download counts cleanly
  const enrichedProducts = digitalStore.products.map((p) => {
    const prodDeliveries = digitalStore.deliveries.filter((d) => d.productId === p.id);
    const activeSalesCount = prodDeliveries.filter((d) => d.status === "active").length;
    const revokedSalesCount = prodDeliveries.filter((d) => d.status === "revoked").length;
    const totalDownloads = prodDeliveries.reduce((sum, d) => sum + d.downloadsUsed, 0);
    const revenueUsd = Number((activeSalesCount * p.priceUsd).toFixed(2));
    const { vaultRelativePath: _omitPath, ...safeProduct } = p;
    const safeHistory = p.versionHistory.map(({ vaultRelativePath: _vp, ...rest }) => rest);
    return {
      ...safeProduct,
      versionHistory: safeHistory,
      activeSalesCount,
      revokedSalesCount,
      totalDownloads,
      revenueUsd,
    };
  });

  let filteredProducts = enrichedProducts.filter((p) => {
    if (cat !== "all" && p.category.toLowerCase() !== cat) return false;
    if (statusFilter !== "all" && p.status !== statusFilter) return false;
    if (q) {
      const hay = `${p.id} ${p.title} ${p.category} ${p.formatFamily} ${p.fileName}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  filteredProducts = [...filteredProducts].sort((a, b) => {
    if (sort === "sales_desc") return b.activeSalesCount - a.activeSalesCount;
    if (sort === "downloads_desc") return b.totalDownloads - a.totalDownloads;
    if (sort === "price_asc") return a.priceUsd - b.priceUsd;
    if (sort === "price_desc") return b.priceUsd - a.priceUsd;
    if (sort === "title_asc") return a.title.localeCompare(b.title);
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  });

  const filteredDeliveries = digitalStore.deliveries.filter((d) => {
    const ms = Date.parse(d.createdAt);
    if (!Number.isNaN(fromMs) && ms < fromMs) return false;
    if (!Number.isNaN(toMs) && ms > toMs) return false;
    if (q) {
      const hay = `${d.deliveryId} ${d.orderRef} ${d.txRef} ${d.customerEmail} ${d.productTitle}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const categories = Array.from(new Set(digitalStore.products.map((p) => p.category)));
  const totalSalesRevenueUsd = Number(
    enrichedProducts.reduce((sum, p) => sum + p.revenueUsd, 0).toFixed(2),
  );

  return {
    metrics: {
      totalProducts: digitalStore.products.length,
      publishedProducts: digitalStore.products.filter((p) => p.status === "published").length,
      unpublishedProducts: digitalStore.products.filter((p) => p.status === "unpublished" || p.status === "draft").length,
      archivedProducts: digitalStore.products.filter((p) => p.status === "archived").length,
      totalDigitalSales: digitalStore.deliveries.filter((d) => d.status === "active").length,
      totalDigitalRevenueUsd: totalSalesRevenueUsd,
      totalDownloadsCompleted: digitalStore.downloadEvents.filter((e) => e.outcome === "completed").length,
      failedDeliveries: digitalStore.deliveries.filter((d) => d.status === "failed").length,
      refundOrRevokedCount: digitalStore.deliveries.filter((d) => d.status === "revoked").length,
      blockedDownloadAttempts: digitalStore.downloadEvents.filter((e) => e.outcome !== "completed").length,
    },
    categories,
    products: filteredProducts,
    deliveries: filteredDeliveries.slice(0, 100),
    recentDownloads: digitalStore.downloadEvents.slice(0, 80),
    emailStatus: getEmailServiceStatus(),
    emailLogs: getEmailLogs(40),
    auditLogs: digitalStore.auditLogs.slice(0, 50),
  };
}

export function getDigitalHealthSummary() {
  const email = getEmailServiceStatus();
  const published = digitalStore.products.filter((p) => p.status === "published").length;
  const activeDeliveries = digitalStore.deliveries.filter((d) => d.status === "active").length;
  const failedDeliveries = digitalStore.deliveries.filter((d) => d.status === "failed").length;
  const revoked = digitalStore.deliveries.filter((d) => d.status === "revoked").length;
  const fbSyncedCount = digitalStore.products.filter((p) => p.firebaseStorageSynced).length;
  return {
    publishedCount: published,
    totalCount: digitalStore.products.length,
    activeDeliveries,
    failedDeliveries,
    revokedDeliveries: revoked,
    firebaseSyncedCount: fbSyncedCount,
    emailConfigured: email.configured,
    summaryLine: `${published}/${digitalStore.products.length} published digital products (${fbSyncedCount} synced to Firebase Storage, all served via private signed vault); ${activeDeliveries} active licenses, ${failedDeliveries} failed, ${revoked} revoked; Email service: ${email.configured ? email.provider : "not configured (RESEND_API_KEY unset)"}.`,
  };
}
