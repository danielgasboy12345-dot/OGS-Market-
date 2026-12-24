import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDurableFirestoreReady, loadDurableStoreSnapshot, registerDurableHydrator, scheduleDurableStoreSave } from "./firebaseDurable.ts";
import { isEphemeralTmpAllowed } from "./durableCoordinator.ts";
import {
  CURRENCY_RATES,
  evaluateProviders,
  listVerifiedPaidTransactions,
  type CurrencyCode,
  type PaymentProviderId,
} from "./payments.ts";
import {
  getCachedFxRatesSync,
  getVerifiedFxRates,
  type FxRateSnapshot,
} from "./analytics.ts";
import { getAdminSuppliersOverview } from "./suppliers.ts";
import { getVerifiedMarketReadiness, TARGET_MARKETS_META } from "./marketing.ts";

export type MarketCode = "NG" | "UK" | "US";
export type MarketLifecycleStatus =
  | "draft"
  | "configuration"
  | "sandbox_ready"
  | "paused"
  | "fully_operational";

export type FxSourceMode = "open_er_api_live" | "manual_verified_override" | "static_reference_sandbox";

export interface MarketTaxConfig {
  taxName: string;
  ratePercent: number; // Must be explicitly entered & verified before live collection
  pricingMode: "exclusive" | "inclusive";
  registrationNumberLabel: string;
  registrationNumber?: string;
  rateVerifiedByProfessional: boolean;
  verifiedBy?: string;
  verifiedAt?: string;
  complianceNote: string;
  requiresLegalReview: boolean;
}

export interface MarketSupportConfig {
  supportEmail: string;
  supportHours: string;
  phoneCountryCode: string;
  whatsappOrPhone?: string;
  returnAddressSummary?: string;
}

export interface InternationalMarketConfig {
  code: MarketCode;
  currencyCode: CurrencyCode;
  countryName: string;
  currencySymbol: string;
  hreflang: string;
  lifecycleStatus: MarketLifecycleStatus;
  activeForBrowsing: boolean;
  activeForSandboxCheckout: boolean;
  supportedCategories: string[];
  preferredDisplayCurrency: CurrencyCode;
  allowedCheckoutCurrencies: CurrencyCode[];
  settlementCurrency: CurrencyCode;
  enabledPaymentProviders: PaymentProviderId[];
  supportedSupplierIds: string[];
  shippingZoneIds: string[];
  regionalRestrictions: string[];
  marketPromotions: string[];
  regionsOrStates: string[];
  postalCodeRequired: boolean;
  postalCodeExample: string;
  support: MarketSupportConfig;
  tax: MarketTaxConfig;
  privacyFramework: string;
  updatedAt: string;
  updatedBy: string;
}

export interface ShippingZoneRecord {
  id: string;
  name: string;
  marketCodes: MarketCode[];
  supplierId: string;
  supplierName: string;
  coverageStatus: "sandbox_verified" | "restricted" | "awaiting_live_carrier_api";
  trackingSupported: boolean;
  baseChargeUsd: number | null; // null = no verified flat fee; requires live carrier quote
  rateSource: "awaiting_provider_quote" | "sandbox_reference" | "verified_contract";
  estimatedWindowLabel: string | null; // null = never invent promises
  restrictions: string[];
  returnShippingRule: string;
  updatedAt: string;
}

export interface RegionalProductRule {
  productId: string;
  productTitle: string;
  division: "physical" | "digital" | "subscription";
  blockedMarkets: MarketCode[];
  regionalPriceOverridesUsd: Partial<Record<MarketCode, number>>;
  restrictionReason?: string;
  supplierCoverageMarkets: MarketCode[];
  updatedAt: string;
  updatedBy: string;
}

export interface FxAuditEntry {
  id: string;
  source: FxSourceMode;
  sourceLabel: string;
  verifiedLive: boolean;
  baseCurrency: "USD";
  ratesFromUsd: Record<CurrencyCode, number>;
  rateDate: string;
  recordedAt: string;
  actor: string;
  note: string;
}

interface InternationalStore {
  markets: Record<MarketCode, InternationalMarketConfig>;
  shippingZones: ShippingZoneRecord[];
  productRules: Record<string, RegionalProductRule>;
  fxAuditHistory: FxAuditEntry[];
  fxSourceMode: FxSourceMode;
  manualFxRatesFromUsd?: Partial<Record<CurrencyCode, number>>;
  manualFxNote?: string;
}

const STORE_FILE = path.join(os.tmpdir(), "ogs-market-international-v1.json");
const VALID_MARKET_CODES: MarketCode[] = ["NG", "UK", "US"];
const VALID_CURRENCIES: CurrencyCode[] = ["NGN", "GBP", "USD"];

export const MARKET_TO_CURRENCY: Record<MarketCode, CurrencyCode> = {
  NG: "NGN",
  UK: "GBP",
  US: "USD",
};

export const CURRENCY_TO_MARKET: Partial<Record<CurrencyCode, MarketCode>> = {
  NGN: "NG",
  GBP: "UK",
  USD: "US",
};

const DEFAULT_REGIONS: Record<MarketCode, string[]> = {
  NG: [
    "Lagos", "FCT Abuja", "Rivers", "Oyo", "Kano", "Ogun", "Enugu",
    "Delta", "Kaduna", "Anambra", "Edo", "Akwa Ibom", "Cross River", "Other State",
  ],
  UK: [
    "Greater London", "South East", "North West", "West Midlands",
    "Yorkshire & Humber", "Scotland", "Wales", "Northern Ireland", "Other Region",
  ],
  US: [
    "California", "New York", "Texas", "Florida", "Illinois",
    "Georgia", "Washington", "Massachusetts", "New Jersey", "Other State",
  ],
};

function buildDefaultShippingZones(): ShippingZoneRecord[] {
  const now = new Date().toISOString();
  return [
    {
      id: "zone-ng-domestic-sandbox",
      name: "Nigeria Domestic & Metro (Sandbox)",
      marketCodes: ["NG"],
      supplierId: "sup-global-dropship-sandbox",
      supplierName: "OGS Global Dropship (Sandbox)",
      coverageStatus: "sandbox_verified",
      trackingSupported: true,
      baseChargeUsd: null,
      rateSource: "awaiting_provider_quote",
      estimatedWindowLabel: null,
      restrictions: ["Hazardous goods & lithium-only batteries require carrier approval"],
      returnShippingRule: "Returns require RMA approval within policy window; return freight assessed per carrier quote.",
      updatedAt: now,
    },
    {
      id: "zone-uk-us-intl-sandbox",
      name: "UK / US International (Sandbox)",
      marketCodes: ["UK", "US"],
      supplierId: "sup-global-dropship-sandbox",
      supplierName: "OGS Global Dropship (Sandbox)",
      coverageStatus: "awaiting_live_carrier_api",
      trackingSupported: true,
      baseChargeUsd: null,
      rateSource: "awaiting_provider_quote",
      estimatedWindowLabel: null,
      restrictions: ["Live carrier contract rates & import VAT/sales-tax handling not yet connected"],
      returnShippingRule: "Customer-initiated returns require RMA approval; international return postage applies unless item is faulty.",
      updatedAt: now,
    },
    {
      id: "zone-eu-restricted-ng",
      name: "EU Regional Warehouse (Restricted for NG)",
      marketCodes: ["UK", "US"],
      supplierId: "sup-eu-regional-sandbox",
      supplierName: "EU Regional Lighting (Sandbox)",
      coverageStatus: "restricted",
      trackingSupported: true,
      baseChargeUsd: null,
      rateSource: "awaiting_provider_quote",
      estimatedWindowLabel: null,
      restrictions: ["No shipping coverage to Nigeria (NG)"],
      returnShippingRule: "EU return hub RMA required.",
      updatedAt: now,
    },
  ];
}

function buildDefaultMarkets(): Record<MarketCode, InternationalMarketConfig> {
  const now = new Date().toISOString();
  const baseCategories = ["Electronics", "Bags", "Shoes", "Appliances", "Accessories", "Digital Kits", "Subscriptions"];
  const metaMap = new Map(TARGET_MARKETS_META.map((m) => [m.code, m]));

  const mk = (
    code: MarketCode,
    currencyCode: CurrencyCode,
    phoneCountryCode: string,
    allowedCheckoutCurrencies: CurrencyCode[],
    settlementCurrency: CurrencyCode,
    enabledPaymentProviders: PaymentProviderId[],
    shippingZoneIds: string[],
    postalCodeRequired: boolean,
    postalCodeExample: string,
    taxName: string,
    regLabel: string,
    complianceNote: string,
    marketPromotions: string[],
  ): InternationalMarketConfig => {
    const meta = metaMap.get(code)!;
    return {
      code,
      currencyCode,
      countryName: meta.countryName,
      currencySymbol: meta.currencySymbol,
      hreflang: meta.hreflang,
      lifecycleStatus: code === "NG" ? "sandbox_ready" : "configuration",
      activeForBrowsing: true,
      activeForSandboxCheckout: true,
      supportedCategories: baseCategories,
      preferredDisplayCurrency: currencyCode,
      allowedCheckoutCurrencies,
      settlementCurrency,
      enabledPaymentProviders,
      supportedSupplierIds:
        code === "NG"
          ? ["sup-global-dropship-sandbox"]
          : ["sup-global-dropship-sandbox", "sup-eu-regional-sandbox"],
      shippingZoneIds,
      regionalRestrictions:
        code === "NG"
          ? ["EU Regional Warehouse items excluded due to carrier coverage restrictions"]
          : ["International checkout processed exclusively via Flutterwave; confirm live merchant currencies before production launch"],
      marketPromotions,
      regionsOrStates: DEFAULT_REGIONS[code],
      postalCodeRequired,
      postalCodeExample,
      support: {
        supportEmail: "support@ogsmarket.com",
        supportHours: "Mon–Sat, 09:00–18:00 WAT (English)",
        phoneCountryCode,
      },
      tax: {
        taxName,
        ratePercent: 0,
        pricingMode: "exclusive",
        registrationNumberLabel: regLabel,
        rateVerifiedByProfessional: false,
        complianceNote,
        requiresLegalReview: true,
      },
      privacyFramework: meta.privacyFramework,
      updatedAt: now,
      updatedBy: "system-seed",
    };
  };

  return {
    NG: mk(
      "NG", "NGN", "+234", ["NGN", "USD", "GBP"], "NGN", ["flutterwave"],
      ["zone-ng-domestic-sandbox"], false, "100001",
      "Nigeria VAT", "FIRS TIN / VAT Number",
      "Tax rate is unconfigured (0%). Confirm applicable FIRS VAT rate, digital services VAT, and invoicing requirements with a licensed Nigerian tax adviser before live launch.",
      ["WELCOME10"],
    ),
    UK: mk(
      "UK", "GBP", "+44", ["NGN", "USD", "GBP"], "NGN", ["flutterwave"],
      ["zone-uk-us-intl-sandbox", "zone-eu-restricted-ng"], true, "SW1A 1AA",
      "UK VAT", "HMRC VAT Registration Number",
      "Tax rate is unconfigured (0%). Confirm HMRC overseas-seller VAT thresholds, DDP/DDU customs obligations, and UK GDPR obligations before live launch.",
      ["WELCOME10"],
    ),
    US: mk(
      "US", "USD", "+1", ["NGN", "USD", "GBP"], "USD", ["flutterwave"],
      ["zone-uk-us-intl-sandbox", "zone-eu-restricted-ng"], true, "10001",
      "US Sales Tax", "State Sales Tax / EIN",
      "Tax rate is unconfigured (0%). State-by-state economic nexus thresholds apply — consult a US tax professional before charging sales tax.",
      ["WELCOME10"],
    ),
  };
}

function defaultStore(): InternationalStore {
  return {
    markets: buildDefaultMarkets(),
    shippingZones: buildDefaultShippingZones(),
    productRules: {
      "eu-desk-lamp-sandbox": {
        productId: "eu-desk-lamp-sandbox",
        productTitle: "EU Warehouse Desk Lighting Bar (Sandbox)",
        division: "physical",
        blockedMarkets: ["NG"],
        regionalPriceOverridesUsd: {},
        restrictionReason: "Supplier does not provide shipping coverage to Nigeria (NG).",
        supplierCoverageMarkets: ["UK", "US"],
        updatedAt: new Date().toISOString(),
        updatedBy: "system-seed",
      },
    },
    fxAuditHistory: [],
    fxSourceMode: "open_er_api_live",
  };
}

function loadStore(): InternationalStore {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8")) as Partial<InternationalStore>;
      const fallback = defaultStore();
      const mergedMarkets = { ...fallback.markets };
      if (parsed.markets && typeof parsed.markets === "object") {
        for (const code of VALID_MARKET_CODES) {
          if (parsed.markets[code]) {
            mergedMarkets[code] = {
              ...fallback.markets[code],
              ...parsed.markets[code],
              // Multi-currency checkout is unrestricted across all countries.
              allowedCheckoutCurrencies: ["NGN", "USD", "GBP"],
            };
          }
        }
      }
      return {
        markets: mergedMarkets,
        shippingZones: Array.isArray(parsed.shippingZones) && parsed.shippingZones.length > 0
          ? parsed.shippingZones
          : fallback.shippingZones,
        productRules: parsed.productRules && typeof parsed.productRules === "object"
          ? parsed.productRules
          : fallback.productRules,
        fxAuditHistory: Array.isArray(parsed.fxAuditHistory) ? parsed.fxAuditHistory : [],
        fxSourceMode: parsed.fxSourceMode || "open_er_api_live",
        manualFxRatesFromUsd: parsed.manualFxRatesFromUsd,
        manualFxNote: parsed.manualFxNote,
      };
    }
  } catch {
    // Reinitialize cleanly
  }
  return defaultStore();
}

const store: InternationalStore = loadStore();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<InternationalStore>>("international_store");
  if (!snap || typeof snap !== "object") return;
  Object.assign(store, snap);
  // Ensure legacy persisted market records never re-impose country-to-currency locks.
  for (const code of VALID_MARKET_CODES) {
    if (store.markets[code]) {
      store.markets[code].allowedCheckoutCurrencies = ["NGN", "USD", "GBP"];
    }
  }
});

function saveStore() {
  try {
    if (store.fxAuditHistory.length > 200) {
      store.fxAuditHistory = store.fxAuditHistory.slice(0, 200);
    }
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("international_store", store);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[international] Refusing ephemeral /tmp write in production because durable Firestore is not ready.");
      return;
    }
    fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), { mode: 0o600 });
  } catch {
    // Best-effort tmp persistence only when FIREBASE_SERVICE_ACCOUNT_JSON is missing
  }
}

export function normalizeMarketCode(raw?: string): MarketCode | null {
  const up = String(raw || "").trim().toUpperCase();
  if (up === "GB") return "UK";
  if ((VALID_MARKET_CODES as string[]).includes(up)) return up as MarketCode;
  if ((VALID_CURRENCIES as string[]).includes(up)) return CURRENCY_TO_MARKET[up as CurrencyCode] || null;
  return null;
}

export function recordFxAudit(snap: FxRateSnapshot, actor: string, note: string): FxAuditEntry {
  const entry: FxAuditEntry = {
    id: `fx_${crypto.randomBytes(5).toString("hex")}`,
    source: snap.verifiedLive ? "open_er_api_live" : "static_reference_sandbox",
    sourceLabel: snap.sourceLabel,
    verifiedLive: snap.verifiedLive,
    baseCurrency: "USD",
    ratesFromUsd: { ...snap.ratesFromUsd },
    rateDate: snap.rateDate,
    recordedAt: new Date().toISOString(),
    actor,
    note,
  };
  store.fxAuditHistory.unshift(entry);
  saveStore();
  return entry;
}

export async function getActiveFxInfo(forceRefresh = false, actor = "system") {
  if (store.fxSourceMode === "manual_verified_override" && store.manualFxRatesFromUsd) {
    const merged: Record<CurrencyCode, number> = {
      USD: 1,
      NGN: Number(store.manualFxRatesFromUsd.NGN) || CURRENCY_RATES.NGN.rateFromUsd,
      GBP: Number(store.manualFxRatesFromUsd.GBP) || CURRENCY_RATES.GBP.rateFromUsd,
      CAD: Number(store.manualFxRatesFromUsd.CAD) || CURRENCY_RATES.CAD.rateFromUsd,
      GHS: Number(store.manualFxRatesFromUsd.GHS) || CURRENCY_RATES.GHS.rateFromUsd,
    };
    const info = {
      source: "manual_verified_override" as FxSourceMode,
      sourceLabel: "Super Admin Verified Manual FX Override",
      verifiedLive: false,
      baseCurrency: "USD" as const,
      rateDate: new Date().toISOString().slice(0, 10),
      fetchedAt: new Date().toISOString(),
      disclaimer:
        store.manualFxNote ||
        "Manual FX override configured by Super Admin. Confirm against payment processor settlement rates before live transactions.",
      ratesFromUsd: merged,
    };
    if (forceRefresh) {
      store.fxAuditHistory.unshift({
        id: `fx_${crypto.randomBytes(5).toString("hex")}`,
        source: "manual_verified_override",
        sourceLabel: info.sourceLabel,
        verifiedLive: false,
        baseCurrency: "USD",
        ratesFromUsd: { ...merged },
        rateDate: info.rateDate,
        recordedAt: info.fetchedAt,
        actor,
        note: "Manual FX override snapshot logged",
      });
      saveStore();
    }
    return info;
  }

  const snap = await getVerifiedFxRates(forceRefresh);
  if (forceRefresh || store.fxAuditHistory.length === 0) {
    recordFxAudit(snap, actor, forceRefresh ? "Manual FX refresh requested" : "Initial FX snapshot");
  }
  return {
    source: (snap.verifiedLive ? "open_er_api_live" : "static_reference_sandbox") as FxSourceMode,
    sourceLabel: snap.sourceLabel,
    verifiedLive: snap.verifiedLive,
    baseCurrency: "USD" as const,
    rateDate: snap.rateDate,
    fetchedAt: snap.fetchedAt,
    disclaimer: snap.disclaimer,
    ratesFromUsd: snap.ratesFromUsd,
  };
}

export function getActiveFxInfoSync() {
  if (store.fxSourceMode === "manual_verified_override" && store.manualFxRatesFromUsd) {
    return {
      source: "manual_verified_override" as FxSourceMode,
      sourceLabel: "Super Admin Verified Manual FX Override",
      verifiedLive: false,
      baseCurrency: "USD" as const,
      rateDate: new Date().toISOString().slice(0, 10),
      fetchedAt: new Date().toISOString(),
      disclaimer: store.manualFxNote || "Manual FX override active.",
      ratesFromUsd: {
        USD: 1,
        NGN: Number(store.manualFxRatesFromUsd.NGN) || CURRENCY_RATES.NGN.rateFromUsd,
        GBP: Number(store.manualFxRatesFromUsd.GBP) || CURRENCY_RATES.GBP.rateFromUsd,
        CAD: Number(store.manualFxRatesFromUsd.CAD) || CURRENCY_RATES.CAD.rateFromUsd,
        GHS: Number(store.manualFxRatesFromUsd.GHS) || CURRENCY_RATES.GHS.rateFromUsd,
      },
    };
  }
  const snap = getCachedFxRatesSync();
  return {
    source: (snap.verifiedLive ? "open_er_api_live" : "static_reference_sandbox") as FxSourceMode,
    sourceLabel: snap.sourceLabel,
    verifiedLive: snap.verifiedLive,
    baseCurrency: "USD" as const,
    rateDate: snap.rateDate,
    fetchedAt: snap.fetchedAt,
    disclaimer: snap.disclaimer,
    ratesFromUsd: snap.ratesFromUsd,
  };
}

export function evaluateMarketOperationalBlockers(code: MarketCode): {
  canGoFullyOperational: boolean;
  sandboxReady: boolean;
  blockers: string[];
  verifiedChecks: string[];
  livePaymentProvidersCount: number;
  sandboxPaymentProvidersCount: number;
  verifiedShippingZonesCount: number;
} {
  const m = store.markets[code];
  const providers = evaluateProviders();
  const marketProviders = providers.filter((p) => m.enabledPaymentProviders.includes(p.id));
  const liveProviders = marketProviders.filter((p) => p.liveModeAllowed && p.credentialsConfigured);
  const sandboxProviders = marketProviders.filter((p) => p.status === "test_mode_ready");

  const zones = store.shippingZones.filter((z) => m.shippingZoneIds.includes(z.id) && z.marketCodes.includes(code));
  const verifiedContractZones = zones.filter((z) => z.rateSource === "verified_contract" && z.baseChargeUsd !== null);
  const sandboxZones = zones.filter((z) => z.coverageStatus !== "restricted");

  const blockers: string[] = [];
  const verifiedChecks: string[] = [];

  if (liveProviders.length === 0) {
    blockers.push(`No live-mode payment provider approved with server credentials for ${m.countryName}.`);
  } else {
    verifiedChecks.push(`${liveProviders.length} live payment provider(s) approved`);
  }

  if (sandboxProviders.length > 0) {
    verifiedChecks.push(`${sandboxProviders.length} payment provider(s) available in Test Mode`);
  } else {
    blockers.push(`No Test Mode payment provider currently active for ${m.countryName}.`);
  }

  if (verifiedContractZones.length === 0) {
    blockers.push(`No verified live shipping rate contract or live carrier API connected for ${m.countryName}.`);
  } else {
    verifiedChecks.push(`${verifiedContractZones.length} verified shipping zone(s)`);
  }

  if (!m.tax.rateVerifiedByProfessional) {
    blockers.push(`${m.tax.taxName} configuration requires confirmation by a qualified tax adviser.`);
  } else {
    verifiedChecks.push(`${m.tax.taxName} verified by ${m.tax.verifiedBy || "tax adviser"}`);
  }

  const fx = getActiveFxInfoSync();
  if (!fx.verifiedLive) {
    blockers.push("Live FX exchange-rate feed not currently verified (using fallback/manual reference).");
  } else {
    verifiedChecks.push(`Live FX feed active (${fx.rateDate})`);
  }

  return {
    canGoFullyOperational: blockers.length === 0,
    sandboxReady: sandboxProviders.length > 0 && sandboxZones.length > 0,
    blockers,
    verifiedChecks,
    livePaymentProvidersCount: liveProviders.length,
    sandboxPaymentProvidersCount: sandboxProviders.length,
    verifiedShippingZonesCount: verifiedContractZones.length,
  };
}

export function routeInternationalPayment(params: {
  marketCode: string;
  transactionCurrency: string;
  productType?: "physical" | "digital" | "subscription";
  amountUsd?: number;
}) {
  const code = normalizeMarketCode(params.marketCode);
  if (!code) {
    return { ok: false as const, statusCode: 400, error: "Unsupported destination country." };
  }
  const m = store.markets[code];
  const txCurr = String(params.transactionCurrency || "").trim().toUpperCase() as CurrencyCode;
  if (!VALID_CURRENCIES.includes(txCurr)) {
    return { ok: false as const, statusCode: 400, error: `Unsupported transaction currency "${txCurr}".` };
  }
  if (!m.activeForBrowsing || m.lifecycleStatus === "paused") {
    return {
      ok: false as const,
      statusCode: 403,
      error: `${m.countryName} is currently paused for new orders.`,
    };
  }
  // Unrestricted multi-currency: allow any enabled Flutterwave currency regardless of buyer country.

  const providers = evaluateProviders();
  const eligible = providers
    .filter((p) => {
      if (!m.enabledPaymentProviders.includes(p.id)) return false;
      if (p.status !== "test_mode_ready") return false;
      if (!p.supportedTransactionCurrencies.includes(txCurr)) return false;
      return true;
    })
    .map((p) => ({
      id: p.id,
      name: p.name,
      mode: p.liveModeAllowed ? "live" : "test_mode",
      transactionCurrency: txCurr,
      settlementCurrency:
        txCurr === "USD" ? "USD" : "NGN",
      paymentMethods: p.paymentMethods,
      supportsRecurring: p.supportsRecurring,
      hostedCheckout: true,
    }));

  const blocked = providers
    .filter((p) => !eligible.some((e) => e.id === p.id))
    .map((p) => ({
      id: p.id,
      name: p.name,
      reason:
        p.status === "awaiting_merchant_approval"
          ? "Awaiting eligible foreign merchant legal entity approval."
          : !m.enabledPaymentProviders.includes(p.id)
            ? `Not enabled for ${m.countryName} market configuration.`
            : !p.supportedTransactionCurrencies.includes(txCurr)
              ? `Does not support charging in ${txCurr}.`
              : "Disabled by Super Admin.",
    }));

  if (eligible.length === 0) {
    return {
      ok: false as const,
      statusCode: 422,
      error: `No verified payment provider is currently available for ${m.countryName} in ${txCurr}.`,
      blocked,
    };
  }

  return {
    ok: true as const,
    marketCode: code,
    countryName: m.countryName,
    transactionCurrency: txCurr,
    recommendedProviderId: eligible[0].id,
    eligibleProviders: eligible,
    blockedProviders: blocked,
    productType: params.productType || "physical",
    currencySwitchOccurred: false,
  };
}

export function evaluateRegionalProductAvailability(params: {
  marketCode: MarketCode;
  productId: string;
  division: "physical" | "digital" | "subscription";
  basePriceUsd: number;
  title?: string;
}) {
  const m = store.markets[params.marketCode];
  const rule = store.productRules[params.productId];
  const effectivePriceUsd =
    rule?.regionalPriceOverridesUsd?.[params.marketCode] !== undefined
      ? Number(rule.regionalPriceOverridesUsd[params.marketCode])
      : params.basePriceUsd;

  if (!m.activeForBrowsing || m.lifecycleStatus === "paused") {
    return {
      available: false,
      reason: `${m.countryName} is currently paused for new orders.`,
      effectivePriceUsd,
    };
  }
  if (rule?.blockedMarkets.includes(params.marketCode)) {
    return {
      available: false,
      reason:
        rule.restrictionReason ||
        `"${params.title || params.productId}" is restricted or unavailable for fulfilment in ${m.countryName}.`,
      effectivePriceUsd,
    };
  }
  if (
    params.division === "physical" &&
    rule?.supplierCoverageMarkets?.length &&
    !rule.supplierCoverageMarkets.includes(params.marketCode)
  ) {
    return {
      available: false,
      reason: `No supplier ships "${params.title || params.productId}" to ${m.countryName}.`,
      effectivePriceUsd,
    };
  }
  return {
    available: true,
    effectivePriceUsd,
    priceSource:
      rule?.regionalPriceOverridesUsd?.[params.marketCode] !== undefined
        ? "regional_market_override"
        : "global_catalog_usd",
  };
}

export function calculateMarketTax(params: {
  marketCode: MarketCode;
  taxableSubtotalUsd: number;
}) {
  const m = store.markets[params.marketCode];
  const rate = Math.max(0, Number(m.tax.ratePercent) || 0);
  if (rate === 0) {
    return {
      taxName: m.tax.taxName,
      ratePercent: 0,
      pricingMode: m.tax.pricingMode,
      taxAmountUsd: 0,
      rateVerifiedByProfessional: m.tax.rateVerifiedByProfessional,
      requiresLegalReview: true,
      disclosure: m.tax.complianceNote,
    };
  }
  const taxAmountUsd =
    m.tax.pricingMode === "inclusive"
      ? Number((params.taxableSubtotalUsd - params.taxableSubtotalUsd / (1 + rate / 100)).toFixed(2))
      : Number((params.taxableSubtotalUsd * (rate / 100)).toFixed(2));
  return {
    taxName: m.tax.taxName,
    ratePercent: rate,
    pricingMode: m.tax.pricingMode,
    taxAmountUsd,
    rateVerifiedByProfessional: m.tax.rateVerifiedByProfessional,
    requiresLegalReview: !m.tax.rateVerifiedByProfessional,
    disclosure: m.tax.rateVerifiedByProfessional
      ? `${m.tax.taxName} (${rate}% ${m.tax.pricingMode}) applied.`
      : `${m.tax.taxName} (${rate}% ${m.tax.pricingMode}) is unverified — confirm with a qualified tax adviser before live collection.`,
  };
}

export function validateInternationalCheckout(input: {
  marketCode: string;
  displayCurrency: string;
  transactionCurrency: string;
  providerId?: string;
  items: Array<{
    productId: string;
    title: string;
    division: "physical" | "digital" | "subscription";
    qty: number;
    unitPriceUsd: number;
  }>;
  stateOrRegion?: string;
  postalCode?: string;
}) {
  const code = normalizeMarketCode(input.marketCode);
  if (!code) {
    return { ok: false as const, statusCode: 400, error: "Unsupported country selected." };
  }
  const m = store.markets[code];
  if (!m.activeForBrowsing || m.lifecycleStatus === "paused") {
    return { ok: false as const, statusCode: 403, error: `${m.countryName} is currently paused for orders.` };
  }
  const displayCurr = String(input.displayCurrency || m.preferredDisplayCurrency).toUpperCase() as CurrencyCode;
  const txCurr = String(input.transactionCurrency || m.preferredDisplayCurrency).toUpperCase() as CurrencyCode;
  if (!VALID_CURRENCIES.includes(displayCurr) || !VALID_CURRENCIES.includes(txCurr)) {
    return { ok: false as const, statusCode: 400, error: "Invalid display or transaction currency." };
  }
  if (!Array.isArray(input.items) || input.items.length === 0) {
    return { ok: false as const, statusCode: 400, error: "Cart is empty." };
  }

  const unavailableItems: Array<{ productId: string; title: string; reason: string }> = [];
  let authoritativeSubtotalUsd = 0;

  for (const item of input.items) {
    const qty = Number(item.qty);
    const unitUsd = Number(item.unitPriceUsd);
    if (!Number.isInteger(qty) || qty < 1 || qty > 99) {
      return { ok: false as const, statusCode: 400, error: `Invalid quantity for "${item.title}".` };
    }
    if (!Number.isFinite(unitUsd) || unitUsd <= 0 || unitUsd > 100_000) {
      return { ok: false as const, statusCode: 400, error: `Invalid price for "${item.title}".` };
    }
    const avail = evaluateRegionalProductAvailability({
      marketCode: code,
      productId: item.productId,
      division: item.division,
      basePriceUsd: unitUsd,
      title: item.title,
    });
    if (!avail.available) {
      unavailableItems.push({ productId: item.productId, title: item.title, reason: avail.reason || "Unavailable" });
    } else {
      authoritativeSubtotalUsd += avail.effectivePriceUsd * qty;
    }
  }
  if (unavailableItems.length > 0) {
    return {
      ok: false as const,
      statusCode: 422,
      error: unavailableItems[0].reason,
      unavailableItems,
    };
  }

  const hasPhysical = input.items.some((i) => i.division === "physical");
  if (hasPhysical && m.postalCodeRequired && !String(input.postalCode || "").trim()) {
    return {
      ok: false as const,
      statusCode: 400,
      error: `Postal code is required for physical delivery in ${m.countryName} (e.g., ${m.postalCodeExample}).`,
    };
  }

  const routing = routeInternationalPayment({
    marketCode: code,
    transactionCurrency: txCurr,
    productType: hasPhysical ? "physical" : input.items[0].division,
    amountUsd: authoritativeSubtotalUsd,
  });
  if (!routing.ok) return routing;

  if (input.providerId && !routing.eligibleProviders.some((p) => p.id === input.providerId)) {
    return {
      ok: false as const,
      statusCode: 422,
      error: `Payment provider "${input.providerId}" is not available for ${m.countryName} in ${txCurr}.`,
    };
  }

  const tax = calculateMarketTax({
    marketCode: code,
    taxableSubtotalUsd: authoritativeSubtotalUsd,
  });
  const zones = store.shippingZones.filter(
    (z) => m.shippingZoneIds.includes(z.id) && z.marketCodes.includes(code) && z.coverageStatus !== "restricted",
  );
  const fx = getActiveFxInfoSync();
  const blockers = evaluateMarketOperationalBlockers(code);

  return {
    ok: true as const,
    marketCode: code,
    countryName: m.countryName,
    lifecycleStatus: m.lifecycleStatus,
    displayCurrency: displayCurr,
    transactionCurrency: txCurr,
    settlementCurrency: m.settlementCurrency,
    currencyPreserved: true,
    subtotalUsd: Number(authoritativeSubtotalUsd.toFixed(2)),
    tax,
    shippingZones: zones.map((z) => ({
      id: z.id,
      name: z.name,
      coverageStatus: z.coverageStatus,
      trackingSupported: z.trackingSupported,
      estimatedWindowLabel: z.estimatedWindowLabel,
      rateSource: z.rateSource,
      returnShippingRule: z.returnShippingRule,
    })),
    paymentRouting: routing,
    fxBasis: {
      source: fx.source,
      sourceLabel: fx.sourceLabel,
      verifiedLive: fx.verifiedLive,
      rateDate: fx.rateDate,
    },
    operationalMode: blockers.canGoFullyOperational ? "live_ready" : "sandbox_only",
    operationalBlockers: blockers.blockers,
  };
}

export function listPublicMarkets() {
  const fx = getActiveFxInfoSync();
  return {
    markets: VALID_MARKET_CODES.map((code) => {
      const m = store.markets[code];
      const checks = evaluateMarketOperationalBlockers(code);
      const routingPreview = evaluateProviders().filter(
        (p) => m.enabledPaymentProviders.includes(p.id) && p.status === "test_mode_ready",
      );
      return {
        code: m.code,
        countryName: m.countryName,
        currencyCode: m.currencyCode,
        currencySymbol: m.currencySymbol,
        hreflang: m.hreflang,
        lifecycleStatus: m.lifecycleStatus,
        activeForBrowsing: m.activeForBrowsing,
        activeForSandboxCheckout: m.activeForSandboxCheckout,
        preferredDisplayCurrency: m.preferredDisplayCurrency,
        allowedCheckoutCurrencies: ["NGN", "USD", "GBP"] as CurrencyCode[],
        settlementCurrency: m.settlementCurrency,
        regionsOrStates: m.regionsOrStates,
        postalCodeRequired: m.postalCodeRequired,
        postalCodeExample: m.postalCodeExample,
        phoneCountryCode: m.support.phoneCountryCode,
        supportEmail: m.support.supportEmail,
        supportHours: m.support.supportHours,
        availableTestProviders: routingPreview.map((p) => ({
          id: p.id,
          name: p.name,
          currencies: p.supportedTransactionCurrencies,
        })),
        regionalRestrictions: m.regionalRestrictions,
        taxDisclosure: {
          taxName: m.tax.taxName,
          ratePercent: m.tax.ratePercent,
          pricingMode: m.tax.pricingMode,
          rateVerifiedByProfessional: m.tax.rateVerifiedByProfessional,
        },
        sandboxReady: checks.sandboxReady,
        fullyOperational: m.lifecycleStatus === "fully_operational" && checks.canGoFullyOperational,
      };
    }),
    fx: {
      source: fx.source,
      sourceLabel: fx.sourceLabel,
      verifiedLive: fx.verifiedLive,
      rateDate: fx.rateDate,
      disclaimer: fx.disclaimer,
      ratesFromUsd: fx.ratesFromUsd,
    },
  };
}

export function getPublicMarketDetail(rawCode: string) {
  const code = normalizeMarketCode(rawCode);
  if (!code) return null;
  return listPublicMarkets().markets.find((m) => m.code === code) || null;
}

export function updateInternationalMarketConfig(
  rawCode: string,
  patch: Partial<{
    lifecycleStatus: MarketLifecycleStatus;
    activeForBrowsing: boolean;
    activeForSandboxCheckout: boolean;
    supportedCategories: string[];
    allowedCheckoutCurrencies: CurrencyCode[];
    settlementCurrency: CurrencyCode;
    enabledPaymentProviders: PaymentProviderId[];
    supportedSupplierIds: string[];
    regionalRestrictions: string[];
    marketPromotions: string[];
    support: Partial<MarketSupportConfig>;
  }>,
  adminEmail: string,
) {
  const code = normalizeMarketCode(rawCode);
  if (!code) return { ok: false as const, statusCode: 400, error: "Invalid market code." };
  const m = store.markets[code];
  const blockers = evaluateMarketOperationalBlockers(code);

  // Enforce verification gate before allowing "fully_operational"
  if (patch.lifecycleStatus === "fully_operational" && !blockers.canGoFullyOperational) {
    return {
      ok: false as const,
      statusCode: 422,
      error: `${m.countryName} cannot be marked fully operational until all required services are verified.`,
      blockers: blockers.blockers,
    };
  }

  if (patch.lifecycleStatus) m.lifecycleStatus = patch.lifecycleStatus;
  if (typeof patch.activeForBrowsing === "boolean") m.activeForBrowsing = patch.activeForBrowsing;
  if (typeof patch.activeForSandboxCheckout === "boolean") {
    m.activeForSandboxCheckout = patch.activeForSandboxCheckout;
  }
  if (Array.isArray(patch.supportedCategories)) {
    m.supportedCategories = patch.supportedCategories.map((c) => String(c).trim()).filter(Boolean).slice(0, 20);
  }
  if (Array.isArray(patch.allowedCheckoutCurrencies)) {
    const valid = patch.allowedCheckoutCurrencies.filter((c) => VALID_CURRENCIES.includes(c));
    if (valid.length === 0) {
      return { ok: false as const, statusCode: 400, error: "At least one valid checkout currency is required." };
    }
    m.allowedCheckoutCurrencies = Array.from(new Set(valid));
  }
  if (patch.settlementCurrency && VALID_CURRENCIES.includes(patch.settlementCurrency)) {
    m.settlementCurrency = patch.settlementCurrency;
  }
  if (Array.isArray(patch.enabledPaymentProviders)) {
    const allowedIds: PaymentProviderId[] = ["flutterwave"];
    m.enabledPaymentProviders = Array.from(
      new Set(patch.enabledPaymentProviders.filter((id) => allowedIds.includes(id))),
    );
  }
  if (Array.isArray(patch.supportedSupplierIds)) {
    m.supportedSupplierIds = Array.from(new Set(patch.supportedSupplierIds.map(String).filter(Boolean)));
  }
  if (Array.isArray(patch.regionalRestrictions)) {
    m.regionalRestrictions = patch.regionalRestrictions.map((r) => String(r).trim()).filter(Boolean).slice(0, 15);
  }
  if (Array.isArray(patch.marketPromotions)) {
    m.marketPromotions = patch.marketPromotions.map((p) => String(p).trim().toUpperCase()).filter(Boolean).slice(0, 10);
  }
  if (patch.support && typeof patch.support === "object") {
    m.support = {
      ...m.support,
      supportEmail: patch.support.supportEmail ? String(patch.support.supportEmail).trim() : m.support.supportEmail,
      supportHours: patch.support.supportHours ? String(patch.support.supportHours).trim() : m.support.supportHours,
      phoneCountryCode: patch.support.phoneCountryCode ? String(patch.support.phoneCountryCode).trim() : m.support.phoneCountryCode,
      whatsappOrPhone: patch.support.whatsappOrPhone !== undefined ? String(patch.support.whatsappOrPhone).trim() : m.support.whatsappOrPhone,
      returnAddressSummary: patch.support.returnAddressSummary !== undefined ? String(patch.support.returnAddressSummary).trim() : m.support.returnAddressSummary,
    };
  }
  m.updatedAt = new Date().toISOString();
  m.updatedBy = adminEmail;
  saveStore();
  return { ok: true as const, market: m, checks: evaluateMarketOperationalBlockers(code) };
}

export function updateMarketTaxConfig(
  rawCode: string,
  patch: Partial<MarketTaxConfig>,
  adminEmail: string,
) {
  const code = normalizeMarketCode(rawCode);
  if (!code) return { ok: false as const, statusCode: 400, error: "Invalid market code." };
  const m = store.markets[code];
  const rate = patch.ratePercent !== undefined ? Number(patch.ratePercent) : m.tax.ratePercent;
  if (!Number.isFinite(rate) || rate < 0 || rate > 50) {
    return { ok: false as const, statusCode: 400, error: "Tax rate must be between 0% and 50%." };
  }
  const verified = Boolean(patch.rateVerifiedByProfessional);
  m.tax = {
    taxName: patch.taxName ? String(patch.taxName).trim().slice(0, 60) : m.tax.taxName,
    ratePercent: Number(rate.toFixed(2)),
    pricingMode: patch.pricingMode === "inclusive" ? "inclusive" : "exclusive",
    registrationNumberLabel: patch.registrationNumberLabel ? String(patch.registrationNumberLabel).trim() : m.tax.registrationNumberLabel,
    registrationNumber: patch.registrationNumber !== undefined ? String(patch.registrationNumber).trim().slice(0, 60) : m.tax.registrationNumber,
    rateVerifiedByProfessional: verified,
    verifiedBy: verified ? String(patch.verifiedBy || adminEmail).trim() : undefined,
    verifiedAt: verified ? new Date().toISOString() : undefined,
    complianceNote: patch.complianceNote ? String(patch.complianceNote).trim().slice(0, 400) : m.tax.complianceNote,
    requiresLegalReview: !verified,
  };
  m.updatedAt = new Date().toISOString();
  m.updatedBy = adminEmail;
  saveStore();
  return { ok: true as const, tax: m.tax };
}

export function updateShippingZone(
  zoneId: string,
  patch: Partial<{
    coverageStatus: ShippingZoneRecord["coverageStatus"];
    trackingSupported: boolean;
    baseChargeUsd: number | null;
    rateSource: ShippingZoneRecord["rateSource"];
    estimatedWindowLabel: string | null;
    restrictions: string[];
    returnShippingRule: string;
    marketCodes: MarketCode[];
  }>,
) {
  const zone = store.shippingZones.find((z) => z.id === zoneId);
  if (!zone) return { ok: false as const, statusCode: 404, error: "Shipping zone not found." };
  if (patch.coverageStatus) zone.coverageStatus = patch.coverageStatus;
  if (typeof patch.trackingSupported === "boolean") zone.trackingSupported = patch.trackingSupported;
  if (patch.baseChargeUsd !== undefined) {
    if (patch.baseChargeUsd !== null && (!Number.isFinite(patch.baseChargeUsd) || patch.baseChargeUsd < 0)) {
      return { ok: false as const, statusCode: 400, error: "Shipping fee must be non-negative or null." };
    }
    zone.baseChargeUsd = patch.baseChargeUsd;
  }
  if (patch.rateSource) zone.rateSource = patch.rateSource;
  if (patch.estimatedWindowLabel !== undefined) zone.estimatedWindowLabel = patch.estimatedWindowLabel;
  if (Array.isArray(patch.restrictions)) zone.restrictions = patch.restrictions.map(String).filter(Boolean);
  if (patch.returnShippingRule !== undefined) zone.returnShippingRule = String(patch.returnShippingRule).trim();
  if (Array.isArray(patch.marketCodes)) {
    zone.marketCodes = patch.marketCodes.filter((c) => VALID_MARKET_CODES.includes(c));
  }
  zone.updatedAt = new Date().toISOString();
  saveStore();
  return { ok: true as const, zone };
}

export function upsertRegionalProductRule(
  productId: string,
  input: {
    productTitle: string;
    division: "physical" | "digital" | "subscription";
    blockedMarkets: MarketCode[];
    regionalPriceOverridesUsd?: Partial<Record<MarketCode, number>>;
    restrictionReason?: string;
    supplierCoverageMarkets?: MarketCode[];
  },
  adminEmail: string,
) {
  const cleanId = productId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  if (!cleanId) return { ok: false as const, statusCode: 400, error: "Invalid product ID." };
  const cleanOverrides: Partial<Record<MarketCode, number>> = {};
  if (input.regionalPriceOverridesUsd) {
    for (const code of VALID_MARKET_CODES) {
      const val = input.regionalPriceOverridesUsd[code];
      if (val !== undefined && val !== null) {
        const num = Number(val);
        if (!Number.isFinite(num) || num <= 0 || num > 100_000) {
          return { ok: false as const, statusCode: 400, error: `Invalid regional price override for ${code}.` };
        }
        cleanOverrides[code] = Number(num.toFixed(2));
      }
    }
  }
  const rule: RegionalProductRule = {
    productId: cleanId,
    productTitle: String(input.productTitle || cleanId).trim().slice(0, 120),
    division: input.division,
    blockedMarkets: Array.from(new Set((input.blockedMarkets || []).filter((c) => VALID_MARKET_CODES.includes(c)))),
    regionalPriceOverridesUsd: cleanOverrides,
    restrictionReason: input.restrictionReason ? String(input.restrictionReason).trim().slice(0, 240) : undefined,
    supplierCoverageMarkets: Array.from(
      new Set((input.supplierCoverageMarkets || VALID_MARKET_CODES).filter((c) => VALID_MARKET_CODES.includes(c))),
    ),
    updatedAt: new Date().toISOString(),
    updatedBy: adminEmail,
  };
  store.productRules[cleanId] = rule;
  saveStore();
  return { ok: true as const, rule };
}

export function buildInternationalAnalyticsReport() {
  const paid = listVerifiedPaidTransactions();
  const fx = getActiveFxInfoSync();

  const byCountry: Record<
    MarketCode,
    {
      marketCode: MarketCode;
      countryName: string;
      ordersCount: number;
      refundedCount: number;
      originalCurrencyTotals: Record<string, number>;
      consolidatedUsdEstimate: number;
      refundedUsdEstimate: number;
      providersUsed: Record<string, number>;
      divisionsUsed: Record<string, number>;
    }
  > = {
    NG: { marketCode: "NG", countryName: "Nigeria", ordersCount: 0, refundedCount: 0, originalCurrencyTotals: {}, consolidatedUsdEstimate: 0, refundedUsdEstimate: 0, providersUsed: {}, divisionsUsed: {} },
    UK: { marketCode: "UK", countryName: "United Kingdom", ordersCount: 0, refundedCount: 0, originalCurrencyTotals: {}, consolidatedUsdEstimate: 0, refundedUsdEstimate: 0, providersUsed: {}, divisionsUsed: {} },
    US: { marketCode: "US", countryName: "United States", ordersCount: 0, refundedCount: 0, originalCurrencyTotals: {}, consolidatedUsdEstimate: 0, refundedUsdEstimate: 0, providersUsed: {}, divisionsUsed: {} },
  };

  const byCurrency: Record<string, { currency: string; transactionCount: number; originalTotal: number }> = {};
  const byProvider: Record<string, { provider: string; transactionCount: number; consolidatedUsdEstimate: number }> = {};

  for (const tx of paid) {
    const code = normalizeMarketCode(tx.countryCode) || "US";
    const row = byCountry[code];
    row.ordersCount += 1;
    const origCurr = tx.quote?.transactionCurrency || "USD";
    const origAmt = Number(tx.quote?.transactionAmount || 0);
    row.originalCurrencyTotals[origCurr] = Number(((row.originalCurrencyTotals[origCurr] || 0) + origAmt).toFixed(2));
    row.consolidatedUsdEstimate = Number((row.consolidatedUsdEstimate + Number(tx.totalUsd || 0)).toFixed(2));
    if (tx.status === "partially_refunded" || Number(tx.refundedAmountUsd || 0) > 0) {
      row.refundedCount += 1;
      row.refundedUsdEstimate = Number((row.refundedUsdEstimate + Number(tx.refundedAmountUsd || 0)).toFixed(2));
    }
    row.providersUsed[tx.providerId] = (row.providersUsed[tx.providerId] || 0) + 1;
    if (tx.fulfilment?.hasPhysical) row.divisionsUsed.physical = (row.divisionsUsed.physical || 0) + 1;
    if (tx.fulfilment?.hasDigital) row.divisionsUsed.digital = (row.divisionsUsed.digital || 0) + 1;
    if (tx.fulfilment?.hasSubscription) row.divisionsUsed.subscription = (row.divisionsUsed.subscription || 0) + 1;

    if (!byCurrency[origCurr]) byCurrency[origCurr] = { currency: origCurr, transactionCount: 0, originalTotal: 0 };
    byCurrency[origCurr].transactionCount += 1;
    byCurrency[origCurr].originalTotal = Number((byCurrency[origCurr].originalTotal + origAmt).toFixed(2));

    if (!byProvider[tx.providerId]) byProvider[tx.providerId] = { provider: tx.providerId, transactionCount: 0, consolidatedUsdEstimate: 0 };
    byProvider[tx.providerId].transactionCount += 1;
    byProvider[tx.providerId].consolidatedUsdEstimate = Number(
      (byProvider[tx.providerId].consolidatedUsdEstimate + Number(tx.totalUsd || 0)).toFixed(2),
    );
  }

  return {
    fxBasis: {
      source: fx.source,
      sourceLabel: fx.sourceLabel,
      verifiedLive: fx.verifiedLive,
      rateDate: fx.rateDate,
      disclaimer:
        "Original currency totals are preserved without alteration. Consolidated USD estimates are labelled separately using the documented FX source and rate date above.",
    },
    totalVerifiedTransactions: paid.length,
    byCountry: Object.values(byCountry),
    byCurrency: Object.values(byCurrency),
    byProvider: Object.values(byProvider),
    supplierCoverageSummary: getAdminSuppliersOverview().suppliers.map((s) => ({
      id: s.id,
      name: s.name,
      mode: s.isSandboxMock ? "sandbox" : "live",
      active: s.active,
      ordersSubmitted: s.stats.ordersSubmitted,
      ordersFailed: s.stats.ordersFailed,
    })),
  };
}

export async function getAdminInternationalOverview() {
  const fx = await getActiveFxInfo(false, "admin-overview");
  const marketingReadiness = getVerifiedMarketReadiness();
  const providers = evaluateProviders();
  const suppliers = getAdminSuppliersOverview().suppliers.map((s) => ({
    id: s.id,
    name: s.name,
    mode: s.isSandboxMock ? "sandbox" : "live",
    active: s.active,
    healthStatus: s.connectionStatus,
  }));

  return {
    markets: VALID_MARKET_CODES.map((code) => ({
      config: store.markets[code],
      readiness: evaluateMarketOperationalBlockers(code),
      marketingReadiness: marketingReadiness.find((r) => r.code === code) || null,
    })),
    shippingZones: store.shippingZones,
    productRules: Object.values(store.productRules),
    providers: providers.map((p) => ({
      id: p.id,
      name: p.name,
      status: p.status,
      eligibleCountries: p.eligibleCountries,
      supportedTransactionCurrencies: p.supportedTransactionCurrencies,
      settlementCurrencies: p.settlementCurrencies,
      credentialsConfigured: p.credentialsConfigured,
      liveModeAllowed: p.liveModeAllowed,
      enabledInTestMode: p.enabledInTestMode,
    })),
    suppliers,
    fx,
    fxAuditHistory: store.fxAuditHistory.slice(0, 25),
    analytics: buildInternationalAnalyticsReport(),
  };
}
