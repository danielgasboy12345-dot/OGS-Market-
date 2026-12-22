import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  isDurableFirestoreReady,
  loadDurableStoreSnapshot,
  registerDurableHydrator,
  scheduleDurableStoreSave,
  SERVER_COLLECTIONS,
  setDurableDoc,
} from "./firebaseDurable.ts";

export type ActiveCheckoutCurrency = "NGN" | "USD" | "GBP";
export const ACTIVE_CHECKOUT_CURRENCIES: readonly ActiveCheckoutCurrency[] = ["NGN", "USD", "GBP"] as const;

export interface ProductCurrencyPrices {
  NGN: number;
  USD: number;
  GBP: number;
}

export interface ManagedProductPriceRecord {
  productId: string;
  title: string;
  division: "physical" | "digital" | "subscription";
  prices: ProductCurrencyPrices;
  updatedAt: string;
  updatedBy: string;
}

interface PricingStore {
  version: 1;
  products: Record<string, ManagedProductPriceRecord>;
  updatedAt: string;
}

const PRICING_FILE = path.join(os.tmpdir(), "ogs-market-currency-pricing-v1.json");

function seedProductPrices(): Record<string, ManagedProductPriceRecord> {
  const now = new Date().toISOString();
  const make = (
    productId: string,
    title: string,
    division: ManagedProductPriceRecord["division"],
    NGN: number,
    USD: number,
    GBP: number,
  ): ManagedProductPriceRecord => ({
    productId,
    title,
    division,
    prices: { NGN, USD, GBP },
    updatedAt: now,
    updatedBy: "system_seed",
  });

  // Independent, Admin-editable retail prices per currency (NO automatic runtime FX conversion).
  const list: ManagedProductPriceRecord[] = [
    make("headphones", "Studio Wireless ANC Headphones", "physical", 295000, 189.0, 149.0),
    make("laptop", 'AeroBook Pro 14" Ultrabook', "physical", 1480000, 949.0, 749.0),
    make("smartphone-x", "Lumina 5G Flagship Smartphone", "physical", 1075000, 689.0, 549.0),
    make("watch", "Chrono Steel Minimalist Watch", "physical", 225000, 145.0, 115.0),
    make("sneakers", "Velocity Knit Running Sneakers", "physical", 185000, 118.0, 95.0),
    make("espresso", "Barista Compact Espresso Maker", "physical", 415000, 265.0, 209.0),
    make("tote-bag", "Structured Leather Work Tote", "physical", 210000, 135.0, 109.0),
    make("ergo-chair", "ErgoMesh Pro Task Chair", "physical", 515000, 329.0, 259.0),
    make("serum-kit", "Radiance Vitamin C + HA Serum", "physical", 69000, 44.0, 35.0),
    make("notion-kit", "Business & Finance Notion Kit", "digital", 45000, 29.0, 23.0),
    make("ebook-playbook", "International E-Commerce Playbook", "digital", 28000, 18.0, 15.0),
    make("figma-ui-kit", "Figma SaaS & Marketplace UI Kit", "digital", 65000, 42.0, 34.0),
    make("video-luts", "4K Creator Video LUTs & Audio Pack", "digital", 38000, 24.0, 19.0),
    make("canva-pro", "Canva Pro Annual Seat", "subscription", 85000, 54.0, 43.0),
    make("capcut-pro", "CapCut Pro (6-Month Plan)", "subscription", 59000, 38.0, 30.0),
    make("netflix-4k", "Netflix Premium 4K (1-Month)", "subscription", 31000, 19.5, 16.0),
    make("notion-plus-annual", "Notion Plus Team Workspace (Annual)", "subscription", 149000, 96.0, 76.0),
    make("coursera-plus-annual", "Global Tech Skills Academy (12-Month Pass)", "subscription", 199000, 129.0, 102.0),
  ];

  const out: Record<string, ManagedProductPriceRecord> = {};
  for (const item of list) out[item.productId] = item;
  return out;
}

function loadStore(): PricingStore {
  const seeds = seedProductPrices();
  try {
    if (fs.existsSync(PRICING_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PRICING_FILE, "utf8")) as Partial<PricingStore>;
      if (parsed && parsed.products && typeof parsed.products === "object") {
        // Merge seeds for any newly added catalog SKU without overwriting Admin-edited prices.
        const merged: Record<string, ManagedProductPriceRecord> = { ...seeds };
        for (const [id, rec] of Object.entries(parsed.products)) {
          if (
            rec &&
            typeof rec === "object" &&
            rec.prices &&
            Number.isFinite(Number(rec.prices.NGN)) &&
            Number.isFinite(Number(rec.prices.USD)) &&
            Number.isFinite(Number(rec.prices.GBP))
          ) {
            merged[id] = {
              productId: id,
              title: String(rec.title || seeds[id]?.title || id).slice(0, 160),
              division:
                rec.division === "digital" || rec.division === "subscription"
                  ? rec.division
                  : "physical",
              prices: {
                NGN: Math.max(0, Math.round(Number(rec.prices.NGN))),
                USD: Math.max(0, Number(Number(rec.prices.USD).toFixed(2))),
                GBP: Math.max(0, Number(Number(rec.prices.GBP).toFixed(2))),
              },
              updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : new Date().toISOString(),
              updatedBy: typeof rec.updatedBy === "string" ? rec.updatedBy : "admin",
            };
          }
        }
        return {
          version: 1,
          products: merged,
          updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
        };
      }
    }
  } catch {
    // Fallback to clean independent seed prices
  }
  return {
    version: 1,
    products: seeds,
    updatedAt: new Date().toISOString(),
  };
}

const pricingStore: PricingStore = loadStore();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<PricingStore>>("pricing");
  if (!snap?.products || typeof snap.products !== "object") return;
  pricingStore.products = { ...pricingStore.products, ...snap.products };
  if (typeof snap.updatedAt === "string") pricingStore.updatedAt = snap.updatedAt;
});

function saveStore() {
  try {
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("pricing", pricingStore);
      return;
    }
    fs.writeFileSync(PRICING_FILE, JSON.stringify(pricingStore, null, 2), { mode: 0o600 });
  } catch {
    // Best-effort tmp persistence only when FIREBASE_SERVICE_ACCOUNT_JSON is not yet configured
  }
}

export function isActiveCheckoutCurrency(code: string): code is ActiveCheckoutCurrency {
  return ACTIVE_CHECKOUT_CURRENCIES.includes(code as ActiveCheckoutCurrency);
}

export function listPublicProductPrices(): {
  supportedCurrencies: readonly ActiveCheckoutCurrency[];
  autoConversionEnabled: false;
  products: ManagedProductPriceRecord[];
  updatedAt: string;
} {
  return {
    supportedCurrencies: ACTIVE_CHECKOUT_CURRENCIES,
    autoConversionEnabled: false,
    products: Object.values(pricingStore.products).sort((a, b) =>
      a.division === b.division ? a.title.localeCompare(b.title) : a.division.localeCompare(b.division),
    ),
    updatedAt: pricingStore.updatedAt,
  };
}

export function getManagedProductPrice(productId: string): ManagedProductPriceRecord | null {
  const cleanId = String(productId || "").trim();
  return pricingStore.products[cleanId] || null;
}

export function updateProductCurrencyPrices(
  productId: string,
  patch: Partial<ProductCurrencyPrices> & { title?: string; division?: ManagedProductPriceRecord["division"] },
  adminEmail: string,
): { ok: true; record: ManagedProductPriceRecord } | { ok: false; statusCode: number; error: string } {
  const cleanId = String(productId || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  if (!cleanId) {
    return { ok: false, statusCode: 400, error: "Valid productId is required." };
  }

  const existing = pricingStore.products[cleanId];
  const nextPrices: ProductCurrencyPrices = existing
    ? { ...existing.prices }
    : { NGN: 0, USD: 0, GBP: 0 };

  for (const curr of ACTIVE_CHECKOUT_CURRENCIES) {
    if (patch[curr] !== undefined) {
      if (patch[curr] === null || (patch[curr] as unknown) === "") {
        nextPrices[curr] = 0;
        continue;
      }
      const val = Number(patch[curr]);
      if (!Number.isFinite(val) || val < 0 || val > 1_000_000_000) {
        return {
          ok: false,
          statusCode: 400,
          error: `Price for ${curr} must be 0 (not offered in ${curr}) or a positive number.`,
        };
      }
      nextPrices[curr] = val === 0 ? 0 : curr === "NGN" ? Math.round(val) : Number(val.toFixed(2));
    }
  }

  if (!existing && nextPrices.NGN <= 0 && nextPrices.USD <= 0 && nextPrices.GBP <= 0) {
    return {
      ok: false,
      statusCode: 400,
      error: "New products must specify at least one positive price in NGN, USD, or GBP.",
    };
  }

  const now = new Date().toISOString();
  const record: ManagedProductPriceRecord = {
    productId: cleanId,
    title: String(patch.title || existing?.title || cleanId).trim().slice(0, 160),
    division:
      patch.division === "digital" || patch.division === "subscription" || patch.division === "physical"
        ? patch.division
        : existing?.division || "physical",
    prices: nextPrices,
    updatedAt: now,
    updatedBy: String(adminEmail || "super_admin").slice(0, 120),
  };

  pricingStore.products[cleanId] = record;
  pricingStore.updatedAt = now;
  if (isDurableFirestoreReady()) {
    void setDurableDoc(SERVER_COLLECTIONS.pricing, cleanId, record as unknown as Record<string, unknown>);
  }
  saveStore();
  return { ok: true, record };
}

export interface PricedCartLineInput {
  productId: string;
  qty: number;
  title?: string;
  division?: string;
}

export interface AuthoritativeCartPricingResult {
  ok: true;
  currency: ActiveCheckoutCurrency;
  lines: {
    productId: string;
    title: string;
    division: "physical" | "digital" | "subscription";
    qty: number;
    unitPrice: number;
    lineTotal: number;
  }[];
  subtotal: number;
  shippingFee: number;
  total: number;
  hasPhysical: boolean;
  hasDigital: boolean;
  hasSubscription: boolean;
  autoConverted: false;
}

export const INDEPENDENT_SHIPPING_FEES: Record<
  ActiveCheckoutCurrency,
  { standard: number; express: number }
> = {
  NGN: { standard: 5500, express: 12000 },
  USD: { standard: 12.0, express: 24.0 },
  GBP: { standard: 9.5, express: 19.0 },
};

export function roundForActiveCurrency(amount: number, currency: ActiveCheckoutCurrency): number {
  return currency === "NGN" ? Math.round(amount) : Number(amount.toFixed(2));
}

/**
 * Computes authoritative order pricing strictly from backend-configured independent
 * NGN / USD / GBP prices. Never trusts frontend prices and never auto-converts.
 */
export function computeAuthoritativeOrderPrice(params: {
  currency: string;
  cartItems: PricedCartLineInput[];
  shippingMethod?: string;
  discountRatio?: number;
}): AuthoritativeCartPricingResult | { ok: false; statusCode: number; code: string; error: string } {
  const currency = String(params.currency || "").trim().toUpperCase();
  if (!isActiveCheckoutCurrency(currency)) {
    return {
      ok: false,
      statusCode: 400,
      code: "CURRENCY_UNSUPPORTED",
      error: `Currency "${currency}" is not supported. Please manually select NGN, USD, or GBP.`,
    };
  }
  if (!Array.isArray(params.cartItems) || params.cartItems.length === 0) {
    return {
      ok: false,
      statusCode: 400,
      code: "EMPTY_CART",
      error: "Cart items are required for server-side price validation.",
    };
  }
  if (params.cartItems.length > 50) {
    return {
      ok: false,
      statusCode: 400,
      code: "CART_TOO_LARGE",
      error: "Cart exceeds maximum allowed line items (50).",
    };
  }

  let subtotal = 0;
  let hasPhysical = false;
  let hasDigital = false;
  let hasSubscription = false;
  const lines: AuthoritativeCartPricingResult["lines"] = [];

  for (const item of params.cartItems) {
    const productId = String(item?.productId || "").trim();
    const qty = Number(item?.qty);
    if (!productId || !Number.isInteger(qty) || qty < 1 || qty > 100) {
      return {
        ok: false,
        statusCode: 400,
        code: "INVALID_CART_ITEM",
        error: `Invalid cart item or quantity for "${productId || "unknown"}".`,
      };
    }
    const configured = pricingStore.products[productId];
    if (!configured) {
      return {
        ok: false,
        statusCode: 400,
        code: "PRODUCT_PRICE_NOT_CONFIGURED",
        error: `No server-configured ${currency} price found for product "${productId}".`,
      };
    }
    const unitPrice = configured.prices[currency];
    if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
      return {
        ok: false,
        statusCode: 400,
        code: "CURRENCY_PRICE_UNSET",
        error: `Product "${configured.title}" does not have an approved ${currency} price configured.`,
      };
    }
    const lineTotal = roundForActiveCurrency(unitPrice * qty, currency);
    subtotal = roundForActiveCurrency(subtotal + lineTotal, currency);
    if (configured.division === "physical") hasPhysical = true;
    if (configured.division === "digital") hasDigital = true;
    if (configured.division === "subscription") hasSubscription = true;

    lines.push({
      productId: configured.productId,
      title: configured.title,
      division: configured.division,
      qty,
      unitPrice,
      lineTotal,
    });
  }

  const methodLower = String(params.shippingMethod || "standard").toLowerCase();
  const shippingFee = hasPhysical
    ? methodLower.includes("express")
      ? INDEPENDENT_SHIPPING_FEES[currency].express
      : INDEPENDENT_SHIPPING_FEES[currency].standard
    : 0;

  const total = roundForActiveCurrency(subtotal + shippingFee, currency);
  return {
    ok: true,
    currency,
    lines,
    subtotal,
    shippingFee,
    total,
    hasPhysical,
    hasDigital,
    hasSubscription,
    autoConverted: false,
  };
}
