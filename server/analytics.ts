import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDurableFirestoreReady, loadDurableStoreSnapshot, registerDurableHydrator, scheduleDurableStoreSave } from "./firebaseDurable.ts";
import { isEphemeralTmpAllowed } from "./durableCoordinator.ts";
import type { CurrencyCode } from "../src/data/catalog.ts";
import { CURRENCY_RATES, getAdminPaymentOverview, getPaymentEnvironmentMode } from "./payments.ts";
import { getAdminShippingOverview, getAdminSuppliersOverview } from "./suppliers.ts";
import { getAdminDigitalOverview } from "./digital.ts";
import { getAdminSubscriptionsOverview } from "./subscriptions.ts";
import { getCustomerSecurityAuditEvents } from "./customerSecurity.ts";
import { listAllSupportTicketsForAdmin } from "./assistant.ts";

export type AnalyticsGranularity = "daily" | "weekly" | "monthly" | "quarterly" | "annual";
export type AnalyticsDivisionFilter = "all" | "physical" | "digital" | "subscription";
export type AnalyticsCountryFilter = "ALL" | CurrencyCode;
export type BiReportType =
  | "overview"
  | "sales"
  | "countries"
  | "products"
  | "payments"
  | "suppliers"
  | "customers"
  | "expenses";

export type ExpenseCategory =
  | "marketing"
  | "hosting"
  | "logistics"
  | "payroll"
  | "payment_fees"
  | "software"
  | "other";

export interface OperatingExpenseRecord {
  id: string;
  title: string;
  category: ExpenseCategory;
  amountUsd: number;
  originalAmount: number;
  originalCurrency: CurrencyCode;
  fxRateToUsdUsed: number;
  incurredDate: string; // YYYY-MM-DD
  vendor?: string;
  notes?: string;
  recordedBy: string;
  createdAt: string;
}

export interface FxRateSnapshot {
  baseCurrency: "USD";
  source: "open_er_api_live" | "static_reference_sandbox";
  sourceLabel: string;
  verifiedLive: boolean;
  rateDate: string; // ISO date string
  fetchedAt: string;
  disclaimer: string;
  ratesFromUsd: Record<CurrencyCode, number>;
}

export interface AnalyticsFilterInput {
  granularity?: string;
  fromDate?: string;
  toDate?: string;
  country?: string;
  division?: string;
  includeCustomerPii?: boolean;
}

export interface ValidatedAnalyticsFilters {
  granularity: AnalyticsGranularity;
  fromDate: string; // YYYY-MM-DD or ""
  toDate: string; // YYYY-MM-DD or ""
  fromMs: number | null;
  toMs: number | null; // inclusive end of day
  country: AnalyticsCountryFilter;
  division: AnalyticsDivisionFilter;
  includeCustomerPii: boolean;
}

interface ExpensesLedgerFile {
  expenses: OperatingExpenseRecord[];
}

const VALID_CURRENCIES: CurrencyCode[] = ["NGN", "GBP", "USD"];
const VALID_GRANULARITIES: AnalyticsGranularity[] = ["daily", "weekly", "monthly", "quarterly", "annual"];
const VALID_DIVISIONS: AnalyticsDivisionFilter[] = ["all", "physical", "digital", "subscription"];
const VALID_EXPENSE_CATEGORIES: ExpenseCategory[] = [
  "marketing",
  "hosting",
  "logistics",
  "payroll",
  "payment_fees",
  "software",
  "other",
];
export const VALID_BI_REPORTS: BiReportType[] = [
  "overview",
  "sales",
  "countries",
  "products",
  "payments",
  "suppliers",
  "customers",
  "expenses",
];

const MARKET_COUNTRIES: Record<CurrencyCode, string> = {
  NGN: "Nigeria",
  GBP: "United Kingdom",
  USD: "United States",
  // Historical read-only display labels for legacy records
  CAD: "Canada (Historical)",
  GHS: "Ghana (Historical)",
};

const EXPENSES_FILE = path.join(os.tmpdir(), "ogs-market-expenses-v1.json");
const FX_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

let cachedFxSnapshot: { expiresAt: number; data: FxRateSnapshot } | null = null;
let expenseStore: ExpensesLedgerFile = loadExpenseStore();

function loadExpenseStore(): ExpensesLedgerFile {
  try {
    if (fs.existsSync(EXPENSES_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(EXPENSES_FILE, "utf8")) as Partial<ExpensesLedgerFile>;
      return {
        expenses: Array.isArray(parsed.expenses) ? parsed.expenses : [],
      };
    }
  } catch {
    // Start with empty ledger on corrupt file
  }
  return { expenses: [] };
}

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<ExpensesLedgerFile>>("analytics_expenses");
  if (!snap || !Array.isArray(snap.expenses)) return;
  expenseStore = { expenses: snap.expenses };
});

function saveExpenseStore() {
  try {
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("analytics_expenses", expenseStore);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[analytics] Refusing ephemeral /tmp write in production because durable Firestore is not ready.");
      return;
    }
    fs.writeFileSync(EXPENSES_FILE, JSON.stringify(expenseStore, null, 2), { mode: 0o600 });
  } catch {
    // Non-fatal in read-only containers
  }
}

export function reloadExpenseStoreFromDisk() {
  expenseStore = loadExpenseStore();
}

export async function getVerifiedFxRates(forceRefresh = false): Promise<FxRateSnapshot> {
  if (!forceRefresh && cachedFxSnapshot && cachedFxSnapshot.expiresAt > Date.now()) {
    return cachedFxSnapshot.data;
  }

  const staticRates: Record<CurrencyCode, number> = {
    USD: 1,
    NGN: CURRENCY_RATES.NGN.rateFromUsd,
    GBP: CURRENCY_RATES.GBP.rateFromUsd,
    CAD: CURRENCY_RATES.CAD.rateFromUsd,
    GHS: CURRENCY_RATES.GHS.rateFromUsd,
  };

  // Attempt live FX reference lookup (Open Exchange Rates free endpoint, no API key needed)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const res = await fetch("https://open.er-api.com/v6/latest/USD", {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    clearTimeout(timer);
    if (res.ok) {
      const payload = (await res.json()) as {
        result?: string;
        time_last_update_utc?: string;
        rates?: Record<string, number>;
      };
      if (payload.result === "success" && payload.rates) {
        const ngn = Number(payload.rates.NGN);
        const gbp = Number(payload.rates.GBP);
        const cad = Number(payload.rates.CAD);
        const ghs = Number(payload.rates.GHS);
        if (
          Number.isFinite(ngn) && ngn > 0 &&
          Number.isFinite(gbp) && gbp > 0
        ) {
          const parsedDate = payload.time_last_update_utc
            ? new Date(payload.time_last_update_utc).toISOString().slice(0, 10)
            : new Date().toISOString().slice(0, 10);
          const snap: FxRateSnapshot = {
            baseCurrency: "USD",
            source: "open_er_api_live",
            sourceLabel: "ExchangeRate-API (open.er-api.com)",
            verifiedLive: true,
            rateDate: parsedDate,
            fetchedAt: new Date().toISOString(),
            disclaimer:
              "Consolidated USD totals use live USD-base reference FX rates fetched from open.er-api.com for active markets (NGN, GBP, USD). Original transaction currency totals are preserved without alteration.",
            ratesFromUsd: {
              USD: 1,
              NGN: Number(ngn.toFixed(4)),
              GBP: Number(gbp.toFixed(4)),
              // Historical read-only legacy rate fallbacks for reading older CAD/GHS records
              CAD: Number.isFinite(cad) && cad > 0 ? Number(cad.toFixed(4)) : CURRENCY_RATES.CAD.rateFromUsd,
              GHS: Number.isFinite(ghs) && ghs > 0 ? Number(ghs.toFixed(4)) : CURRENCY_RATES.GHS.rateFromUsd,
            },
          };
          cachedFxSnapshot = { expiresAt: Date.now() + FX_CACHE_TTL_MS, data: snap };
          return snap;
        }
      }
    }
  } catch {
    // Graceful transparent fallback below
  }

  const fallback: FxRateSnapshot = {
    baseCurrency: "USD",
    source: "static_reference_sandbox",
    sourceLabel: "Internal Reference Sandbox Table (Offline Fallback)",
    verifiedLive: false,
    rateDate: new Date().toISOString().slice(0, 10),
    fetchedAt: new Date().toISOString(),
    disclaimer:
      "Live FX feed was unreachable; consolidated USD figures use OGS Market's static reference rates for preview only. Verify final settlement FX with payment providers.",
    ratesFromUsd: staticRates,
  };
  cachedFxSnapshot = { expiresAt: Date.now() + 10 * 60 * 1000, data: fallback };
  return fallback;
}

export function getCachedFxRatesSync(): FxRateSnapshot {
  if (cachedFxSnapshot) return cachedFxSnapshot.data;
  return {
    baseCurrency: "USD",
    source: "static_reference_sandbox",
    sourceLabel: "Internal Reference Sandbox Table",
    verifiedLive: false,
    rateDate: new Date().toISOString().slice(0, 10),
    fetchedAt: new Date().toISOString(),
    disclaimer:
      "Consolidated USD figures use static reference sandbox rates until a live FX feed refresh succeeds. Original transaction currencies are always preserved.",
    ratesFromUsd: {
      USD: 1,
      NGN: CURRENCY_RATES.NGN.rateFromUsd,
      GBP: CURRENCY_RATES.GBP.rateFromUsd,
      CAD: CURRENCY_RATES.CAD.rateFromUsd,
      GHS: CURRENCY_RATES.GHS.rateFromUsd,
    },
  };
}

export function convertCurrencyAmount(
  amount: number,
  from: CurrencyCode,
  to: CurrencyCode,
  fx: FxRateSnapshot,
): number {
  if (!Number.isFinite(amount)) return 0;
  if (from === to) return Number(amount.toFixed(2));
  const fromRate = fx.ratesFromUsd[from] || 1;
  const toRate = fx.ratesFromUsd[to] || 1;
  const usd = amount / fromRate;
  return Number((usd * toRate).toFixed(2));
}

function isValidIsoDate(val: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(val) && !Number.isNaN(Date.parse(`${val}T00:00:00.000Z`));
}

export function validateAnalyticsFilters(
  input?: AnalyticsFilterInput,
): { ok: true; filters: ValidatedAnalyticsFilters } | { ok: false; error: string } {
  const rawGran = String(input?.granularity || "monthly").trim().toLowerCase();
  if (!VALID_GRANULARITIES.includes(rawGran as AnalyticsGranularity)) {
    return { ok: false, error: `Invalid granularity "${rawGran}". Allowed: ${VALID_GRANULARITIES.join(", ")}.` };
  }

  const rawCountry = String(input?.country || "ALL").trim().toUpperCase();
  if (rawCountry !== "ALL" && !VALID_CURRENCIES.includes(rawCountry as CurrencyCode)) {
    return { ok: false, error: `Invalid country currency filter "${rawCountry}". Allowed: ALL, ${VALID_CURRENCIES.join(", ")}.` };
  }

  const rawDiv = String(input?.division || "all").trim().toLowerCase();
  if (!VALID_DIVISIONS.includes(rawDiv as AnalyticsDivisionFilter)) {
    return { ok: false, error: `Invalid division filter "${rawDiv}". Allowed: ${VALID_DIVISIONS.join(", ")}.` };
  }

  const fromDate = String(input?.fromDate || "").trim();
  const toDate = String(input?.toDate || "").trim();
  if (fromDate && !isValidIsoDate(fromDate)) {
    return { ok: false, error: "Invalid fromDate. Use YYYY-MM-DD format." };
  }
  if (toDate && !isValidIsoDate(toDate)) {
    return { ok: false, error: "Invalid toDate. Use YYYY-MM-DD format." };
  }
  const fromMs = fromDate ? Date.parse(`${fromDate}T00:00:00.000Z`) : null;
  const toMs = toDate ? Date.parse(`${toDate}T23:59:59.999Z`) : null;
  if (fromMs !== null && toMs !== null && fromMs > toMs) {
    return { ok: false, error: "fromDate cannot be later than toDate." };
  }
  if (fromMs !== null && toMs !== null && toMs - fromMs > 5 * 366 * 86_400_000) {
    return { ok: false, error: "Date range cannot exceed 5 years." };
  }

  return {
    ok: true,
    filters: {
      granularity: rawGran as AnalyticsGranularity,
      fromDate,
      toDate,
      fromMs,
      toMs,
      country: rawCountry as AnalyticsCountryFilter,
      division: rawDiv as AnalyticsDivisionFilter,
      includeCustomerPii: Boolean(input?.includeCustomerPii),
    },
  };
}

export function listOperatingExpenses(filters?: { fromDate?: string; toDate?: string }): OperatingExpenseRecord[] {
  const fromMs = filters?.fromDate && isValidIsoDate(filters.fromDate)
    ? Date.parse(`${filters.fromDate}T00:00:00.000Z`)
    : null;
  const toMs = filters?.toDate && isValidIsoDate(filters.toDate)
    ? Date.parse(`${filters.toDate}T23:59:59.999Z`)
    : null;
  return expenseStore.expenses
    .filter((e) => {
      const ms = Date.parse(`${e.incurredDate}T12:00:00.000Z`);
      if (fromMs !== null && ms < fromMs) return false;
      if (toMs !== null && ms > toMs) return false;
      return true;
    })
    .sort((a, b) => b.incurredDate.localeCompare(a.incurredDate) || b.createdAt.localeCompare(a.createdAt));
}

export function recordOperatingExpense(params: {
  title: string;
  category: string;
  amount: number;
  currency?: string;
  incurredDate: string;
  vendor?: string;
  notes?: string;
  recordedBy: string;
  fx?: FxRateSnapshot;
}): { ok: true; expense: OperatingExpenseRecord } | { ok: false; statusCode: number; error: string } {
  const cleanTitle = String(params.title || "").trim().slice(0, 140);
  if (!cleanTitle) {
    return { ok: false, statusCode: 400, error: "Expense title is required." };
  }
  const cleanCat = String(params.category || "other").trim().toLowerCase() as ExpenseCategory;
  if (!VALID_EXPENSE_CATEGORIES.includes(cleanCat)) {
    return { ok: false, statusCode: 400, error: `Invalid category. Allowed: ${VALID_EXPENSE_CATEGORIES.join(", ")}.` };
  }
  const rawAmount = Number(params.amount);
  if (!Number.isFinite(rawAmount) || rawAmount <= 0 || rawAmount > 10_000_000) {
    return { ok: false, statusCode: 400, error: "Expense amount must be a positive number." };
  }
  const curr = String(params.currency || "USD").trim().toUpperCase() as CurrencyCode;
  if (!VALID_CURRENCIES.includes(curr)) {
    return { ok: false, statusCode: 400, error: `Invalid currency "${curr}".` };
  }
  const incurredDate = String(params.incurredDate || "").trim();
  if (!isValidIsoDate(incurredDate)) {
    return { ok: false, statusCode: 400, error: "incurredDate must be in YYYY-MM-DD format." };
  }

  const fx = params.fx || getCachedFxRatesSync();
  const rateFromUsd = fx.ratesFromUsd[curr] || 1;
  const amountUsd = curr === "USD" ? Number(rawAmount.toFixed(2)) : Number((rawAmount / rateFromUsd).toFixed(2));

  const record: OperatingExpenseRecord = {
    id: `EXP-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
    title: cleanTitle,
    category: cleanCat,
    amountUsd,
    originalAmount: Number(rawAmount.toFixed(2)),
    originalCurrency: curr,
    fxRateToUsdUsed: Number((1 / rateFromUsd).toFixed(6)),
    incurredDate,
    vendor: params.vendor ? String(params.vendor).trim().slice(0, 100) : undefined,
    notes: params.notes ? String(params.notes).trim().slice(0, 300) : undefined,
    recordedBy: params.recordedBy.slice(0, 120),
    createdAt: new Date().toISOString(),
  };

  expenseStore.expenses.unshift(record);
  if (expenseStore.expenses.length > 1000) {
    expenseStore.expenses = expenseStore.expenses.slice(0, 1000);
  }
  saveExpenseStore();
  return { ok: true, expense: record };
}

export function deleteOperatingExpense(expenseId: string): boolean {
  const before = expenseStore.expenses.length;
  expenseStore.expenses = expenseStore.expenses.filter((e) => e.id !== expenseId.trim());
  if (expenseStore.expenses.length !== before) {
    saveExpenseStore();
    return true;
  }
  return false;
}

function maskEmail(email: string): string {
  const clean = String(email || "").trim();
  const at = clean.indexOf("@");
  if (at <= 0) return "redacted";
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  return `${local.slice(0, 1)}***@${domain}`;
}

function maskName(name: string): string {
  const clean = String(name || "").trim();
  if (!clean) return "Customer";
  const parts = clean.split(/\s+/);
  return parts.map((p) => `${p.slice(0, 1)}${"*".repeat(Math.min(3, Math.max(1, p.length - 1)))}`).join(" ");
}

function bucketKeyForDate(isoStr: string, granularity: AnalyticsGranularity): string {
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return "unknown";
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  if (granularity === "daily") return `${y}-${m}-${day}`;
  if (granularity === "weekly") {
    const tmp = new Date(Date.UTC(y, d.getUTCMonth(), d.getUTCDate()));
    const dayNum = tmp.getUTCDay() || 7;
    tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
    return `${tmp.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
  }
  if (granularity === "monthly") return `${y}-${m}`;
  if (granularity === "quarterly") {
    const q = Math.floor(d.getUTCMonth() / 3) + 1;
    return `${y}-Q${q}`;
  }
  return `${y}`;
}

function computeGrowthPct(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return Number((((current - previous) / previous) * 100).toFixed(1));
}

function inDateWindow(isoStr: string, fromMs: number | null, toMs: number | null): boolean {
  const ms = Date.parse(isoStr);
  if (Number.isNaN(ms)) return false;
  if (fromMs !== null && ms < fromMs) return false;
  if (toMs !== null && ms > toMs) return false;
  return true;
}

export function buildAdvancedAnalyticsSnapshot(
  filters: ValidatedAnalyticsFilters,
  fx: FxRateSnapshot = getCachedFxRatesSync(),
) {
  const paymentOv = getAdminPaymentOverview();
  const shippingOv = getAdminShippingOverview();
  const suppliersOv = getAdminSuppliersOverview();
  const digitalOv = getAdminDigitalOverview();
  const subsOv = getAdminSubscriptionsOverview();
  const expensesAll = listOperatingExpenses({ fromDate: filters.fromDate || undefined, toDate: filters.toDate || undefined });
  const tickets = listAllSupportTicketsForAdmin();
  const securityEvents = getCustomerSecurityAuditEvents(100);

  const isTxVerifiedPaid = (t: (typeof paymentOv.transactions)[number]) =>
    t.verifiedByServer && (t.status === "succeeded" || t.status === "partially_refunded" || t.status === "refunded");

  // Filter payment transactions by country, division, date range
  const matchingTxs = paymentOv.transactions.filter((t) => {
    if (!inDateWindow(t.createdAt, filters.fromMs, filters.toMs)) return false;
    if (filters.country !== "ALL" && t.countryCode !== filters.country) return false;
    if (filters.division !== "all" && !t.divisions.includes(filters.division)) return false;
    return true;
  });

  const verifiedTxs = matchingTxs.filter(isTxVerifiedPaid);
  const netPaidTxs = matchingTxs.filter(
    (t) => t.verifiedByServer && (t.status === "succeeded" || t.status === "partially_refunded"),
  );
  const failedTxs = matchingTxs.filter(
    (t) => t.status === "failed" || t.status === "cancelled" || t.status === "currency_mismatch",
  );
  const pendingTxs = matchingTxs.filter((t) => t.status === "pending" || t.status === "processing");

  // Convert each verified transaction's original currency into consolidated USD using active FX table
  const txToConsolidatedUsd = (t: (typeof paymentOv.transactions)[number]) =>
    convertCurrencyAmount(t.quote.transactionAmount, t.quote.transactionCurrency, "USD", fx);

  const grossVerifiedSalesUsd = Number(
    verifiedTxs.reduce((s, t) => s + txToConsolidatedUsd(t), 0).toFixed(2),
  );
  const totalRefundsUsd = Number(
    verifiedTxs.reduce((s, t) => {
      if (t.status === "refunded") {
        const refTxAmt = t.refundedTransactionAmount && t.refundedTransactionAmount > 0
          ? t.refundedTransactionAmount
          : t.quote.transactionAmount;
        return s + convertCurrencyAmount(refTxAmt, t.quote.transactionCurrency, "USD", fx);
      }
      if (t.status === "partially_refunded") {
        return s + convertCurrencyAmount(Number(t.refundedTransactionAmount || 0), t.quote.transactionCurrency, "USD", fx);
      }
      return s;
    }, 0).toFixed(2),
  );
  const settledNetFundsUsd = Number(Math.max(0, grossVerifiedSalesUsd - totalRefundsUsd).toFixed(2));

  // Filter physical fulfilment orders
  const matchingPhysicalOrders = shippingOv.orders.filter((o) => {
    if (!inDateWindow(o.createdAt, filters.fromMs, filters.toMs)) return false;
    if (filters.country !== "ALL" && o.countryCode !== filters.country) return false;
    if (filters.division !== "all" && filters.division !== "physical") return false;
    return true;
  });

  // Filter digital deliveries
  const matchingDigitalDeliveries = digitalOv.deliveries.filter((d) => {
    if (!inDateWindow(d.createdAt, filters.fromMs, filters.toMs)) return false;
    if (filters.division !== "all" && filters.division !== "digital") return false;
    return true;
  });

  // Filter subscription records
  const matchingSubscriptions = subsOv.records.filter((r) => {
    if (!inDateWindow(r.createdAt, filters.fromMs, filters.toMs)) return false;
    if (filters.division !== "all" && filters.division !== "subscription") return false;
    return true;
  });

  // Lookup supplier unit cost & estimated selling price by product ID
  const supplierCatalogByKey = new Map<string, { costUsd: number; sellingPriceUsd: number }>();
  for (const imp of suppliersOv.imports) {
    const meta = {
      costUsd: Number(imp.supplierCostUsd || 0),
      sellingPriceUsd: Number(imp.priceOverrideUsd || imp.estimatedSellingPriceUsd || 0),
    };
    supplierCatalogByKey.set(imp.catalogProductId, meta);
    supplierCatalogByKey.set(imp.importId, meta);
    supplierCatalogByKey.set(imp.supplierProductId, meta);
  }

  // Recorded supplier costs & shipping costs
  const physicalSupplierCostUsd = matchingPhysicalOrders.reduce((s, o) => {
    const lineCost = Array.isArray(o.items)
      ? o.items.reduce((ls, item) => {
          const catalog = supplierCatalogByKey.get(item.productId) || (item.supplierProductId ? supplierCatalogByKey.get(item.supplierProductId) : undefined);
          return ls + (catalog?.costUsd || 0) * Math.max(1, Number(item.qty) || 1);
        }, 0)
      : 0;
    return s + lineCost;
  }, 0);
  const shippingCostsUsd = Number(
    matchingPhysicalOrders.reduce((s, o) => s + (Number(o.shippingCostUsd) || 0), 0).toFixed(2),
  );
  const subscriptionSupplierCostUsd = matchingSubscriptions
    .filter((r) => r.status !== "revoked")
    .reduce((s, r) => s + Number(r.supplierCostUsd || 0) * (1 + Number(r.renewalCount || 0)), 0);
  const totalSupplierCostsUsd = Number((physicalSupplierCostUsd + subscriptionSupplierCostUsd).toFixed(2));

  const operatingExpensesUsd = Number(
    expensesAll.reduce((s, e) => s + Number(e.amountUsd || 0), 0).toFixed(2),
  );
  const estimatedProfitUsd = Number(
    (settledNetFundsUsd - totalSupplierCostsUsd - shippingCostsUsd - operatingExpensesUsd).toFixed(2),
  );

  // Orders & customers
  const totalOrders = netPaidTxs.length + verifiedTxs.filter((t) => t.status === "refunded").length;
  const averageOrderValueUsd = totalOrders > 0 ? Number((grossVerifiedSalesUsd / totalOrders).toFixed(2)) : 0;

  const customerMap = new Map<
    string,
    {
      email: string;
      name: string;
      country: CurrencyCode;
      ordersCount: number;
      spentUsd: number;
      firstOrderAt: string;
      lastOrderAt: string;
    }
  >();
  for (const tx of verifiedTxs) {
    const key = tx.customerEmail.toLowerCase();
    const usd = txToConsolidatedUsd(tx);
    const existing = customerMap.get(key);
    if (!existing) {
      customerMap.set(key, {
        email: tx.customerEmail,
        name: tx.customerName,
        country: tx.countryCode,
        ordersCount: 1,
        spentUsd: usd,
        firstOrderAt: tx.createdAt,
        lastOrderAt: tx.createdAt,
      });
    } else {
      existing.ordersCount += 1;
      existing.spentUsd = Number((existing.spentUsd + usd).toFixed(2));
      if (tx.createdAt < existing.firstOrderAt) existing.firstOrderAt = tx.createdAt;
      if (tx.createdAt > existing.lastOrderAt) existing.lastOrderAt = tx.createdAt;
    }
  }
  const totalCustomers = customerMap.size;
  const returningCustomers = Array.from(customerMap.values()).filter((c) => c.ordersCount >= 2).length;
  const retentionRatePct = totalCustomers > 0 ? Number(((returningCustomers / totalCustomers) * 100).toFixed(1)) : 0;
  const avgPurchaseFrequency = totalCustomers > 0 ? Number((totalOrders / totalCustomers).toFixed(2)) : 0;

  // Division totals (from verified transactions proportionally by divisions present, plus dedicated module counts)
  let physicalSalesCount = 0;
  let physicalRevenueUsd = 0;
  let digitalSalesCount = 0;
  let digitalRevenueUsd = 0;
  let subscriptionSalesCount = 0;
  let subscriptionRevenueUsd = 0;

  for (const tx of verifiedTxs) {
    const usd = txToConsolidatedUsd(tx);
    const divs = tx.divisions.length > 0 ? Array.from(new Set(tx.divisions)) : ["physical"];
    const share = usd / divs.length;
    for (const d of divs) {
      if (d === "physical") {
        physicalSalesCount += 1;
        physicalRevenueUsd += share;
      } else if (d === "digital") {
        digitalSalesCount += 1;
        digitalRevenueUsd += share;
      } else if (d === "subscription") {
        subscriptionSalesCount += 1;
        subscriptionRevenueUsd += share;
      }
    }
  }
  const digitalActiveDeliveries = matchingDigitalDeliveries.filter((d) => d.status === "active").length;
  const activeSubscriptions = subsOv.records.filter((r) => r.status === "active" || r.status === "expiring_soon").length;

  // Time-series buckets
  const bucketMap = new Map<string, { period: string; grossSalesUsd: number; refundsUsd: number; netSettledUsd: number; ordersCount: number }>();
  for (const tx of verifiedTxs) {
    const key = bucketKeyForDate(tx.createdAt, filters.granularity);
    const cur = bucketMap.get(key) || { period: key, grossSalesUsd: 0, refundsUsd: 0, netSettledUsd: 0, ordersCount: 0 };
    const usd = txToConsolidatedUsd(tx);
    let refUsd = 0;
    if (tx.status === "refunded") {
      refUsd = convertCurrencyAmount(
        tx.refundedTransactionAmount && tx.refundedTransactionAmount > 0 ? tx.refundedTransactionAmount : tx.quote.transactionAmount,
        tx.quote.transactionCurrency,
        "USD",
        fx,
      );
    } else if (tx.status === "partially_refunded") {
      refUsd = convertCurrencyAmount(Number(tx.refundedTransactionAmount || 0), tx.quote.transactionCurrency, "USD", fx);
    }
    cur.grossSalesUsd = Number((cur.grossSalesUsd + usd).toFixed(2));
    cur.refundsUsd = Number((cur.refundsUsd + refUsd).toFixed(2));
    cur.netSettledUsd = Number(Math.max(0, cur.grossSalesUsd - cur.refundsUsd).toFixed(2));
    cur.ordersCount += 1;
    bucketMap.set(key, cur);
  }
  const timeSeries = Array.from(bucketMap.values()).sort((a, b) => a.period.localeCompare(b.period));

  // Period-over-period growth comparison (if custom range given, compare prior equal-length window; else last 2 buckets)
  let currentWindowGrossUsd = grossVerifiedSalesUsd;
  let previousWindowGrossUsd = 0;
  let growthLabel = "vs previous period";
  if (filters.fromMs !== null && filters.toMs !== null) {
    const len = filters.toMs - filters.fromMs + 1;
    const prevStart = filters.fromMs - len;
    const prevEnd = filters.fromMs - 1;
    previousWindowGrossUsd = Number(
      paymentOv.transactions
        .filter((t) => isTxVerifiedPaid(t) && inDateWindow(t.createdAt, prevStart, prevEnd))
        .filter((t) => filters.country === "ALL" || t.countryCode === filters.country)
        .filter((t) => filters.division === "all" || t.divisions.includes(filters.division))
        .reduce((s, t) => s + txToConsolidatedUsd(t), 0)
        .toFixed(2),
    );
  } else if (timeSeries.length >= 2) {
    currentWindowGrossUsd = timeSeries[timeSeries.length - 1].grossSalesUsd;
    previousWindowGrossUsd = timeSeries[timeSeries.length - 2].grossSalesUsd;
    growthLabel = `${timeSeries[timeSeries.length - 1].period} vs ${timeSeries[timeSeries.length - 2].period}`;
  }
  const revenueGrowthPct = computeGrowthPct(currentWindowGrossUsd, previousWindowGrossUsd);

  // Today's sales (UTC date)
  const todayUtc = new Date().toISOString().slice(0, 10);
  const todayTxs = verifiedTxs.filter((t) => t.createdAt.slice(0, 10) === todayUtc);
  const todayGrossSalesUsd = Number(todayTxs.reduce((s, t) => s + txToConsolidatedUsd(t), 0).toFixed(2));

  // International Market Analytics (preserving ORIGINAL currency totals!)
  const markets = VALID_CURRENCIES.map((code) => {
    const marketTxs = matchingTxs.filter((t) => t.countryCode === code);
    const marketVerified = marketTxs.filter(isTxVerifiedPaid);
    const marketFailed = marketTxs.filter((t) => t.status === "failed" || t.status === "cancelled" || t.status === "currency_mismatch");

    const originalCurrencyTotals = new Map<CurrencyCode, number>();
    let consolidatedGrossUsd = 0;
    let consolidatedRefundsUsd = 0;

    for (const tx of marketVerified) {
      const txCurr = tx.quote.transactionCurrency;
      originalCurrencyTotals.set(
        txCurr,
        Number(((originalCurrencyTotals.get(txCurr) || 0) + tx.quote.transactionAmount).toFixed(2)),
      );
      consolidatedGrossUsd += txToConsolidatedUsd(tx);
      if (tx.status === "refunded") {
        consolidatedRefundsUsd += convertCurrencyAmount(
          tx.refundedTransactionAmount && tx.refundedTransactionAmount > 0 ? tx.refundedTransactionAmount : tx.quote.transactionAmount,
          txCurr,
          "USD",
          fx,
        );
      } else if (tx.status === "partially_refunded") {
        consolidatedRefundsUsd += convertCurrencyAmount(Number(tx.refundedTransactionAmount || 0), txCurr, "USD", fx);
      }
    }

    const customersInMarket = new Set(marketVerified.map((t) => t.customerEmail.toLowerCase())).size;
    return {
      countryCode: code,
      country: MARKET_COUNTRIES[code],
      rateFromUsd: fx.ratesFromUsd[code],
      ordersCount: marketVerified.length,
      failedCount: marketFailed.length,
      customersCount: customersInMarket,
      originalCurrencyBreakdown: Array.from(originalCurrencyTotals.entries()).map(([currency, amount]) => ({
        currency,
        amount,
      })),
      consolidatedGrossUsd: Number(consolidatedGrossUsd.toFixed(2)),
      consolidatedRefundsUsd: Number(consolidatedRefundsUsd.toFixed(2)),
      consolidatedNetUsd: Number(Math.max(0, consolidatedGrossUsd - consolidatedRefundsUsd).toFixed(2)),
    };
  });

  // Product Performance across all 3 divisions
  interface ProductPerfEntry {
    id: string;
    title: string;
    division: "physical" | "digital" | "subscription";
    unitsSold: number;
    revenueUsd: number;
    supplierCostUsd: number;
    estimatedProfitUsd: number;
    stockAvailable: number | null;
    availabilityStatus: string;
  }
  const prodPerfMap = new Map<string, ProductPerfEntry>();

  // Seed physical supplier imports
  for (const p of suppliersOv.imports) {
    if (filters.division !== "all" && filters.division !== "physical") continue;
    const pid = p.catalogProductId || p.importId;
    prodPerfMap.set(`phys:${pid}`, {
      id: pid,
      title: p.title,
      division: "physical",
      unitsSold: 0,
      revenueUsd: 0,
      supplierCostUsd: Number(p.supplierCostUsd || 0),
      estimatedProfitUsd: 0,
      stockAvailable: typeof p.availableStock === "number" ? p.availableStock : null,
      availabilityStatus: p.availabilityStatus || "unknown",
    });
  }
  // Tally physical sold units from fulfilment orders
  for (const ord of matchingPhysicalOrders) {
    if (ord.trackingStage === "cancelled" || ord.trackingStage === "refunded") continue;
    for (const item of ord.items || []) {
      const pid = item.productId || item.title;
      const key = `phys:${pid}`;
      const catalog = supplierCatalogByKey.get(item.productId) || (item.supplierProductId ? supplierCatalogByKey.get(item.supplierProductId) : undefined);
      const existing = prodPerfMap.get(key) || {
        id: pid,
        title: item.title,
        division: "physical" as const,
        unitsSold: 0,
        revenueUsd: 0,
        supplierCostUsd: catalog?.costUsd || 0,
        estimatedProfitUsd: 0,
        stockAvailable: null,
        availabilityStatus: "tracked",
      };
      const qty = Math.max(1, Number(item.qty) || 1);
      const lineRev = (catalog?.sellingPriceUsd || 0) * qty;
      const lineCost = (catalog?.costUsd || 0) * qty;
      existing.unitsSold += qty;
      existing.revenueUsd = Number((existing.revenueUsd + lineRev).toFixed(2));
      existing.estimatedProfitUsd = Number((existing.estimatedProfitUsd + (lineRev - lineCost)).toFixed(2));
      prodPerfMap.set(key, existing);
    }
  }

  // Digital products
  for (const dp of digitalOv.products) {
    if (filters.division !== "all" && filters.division !== "digital") continue;
    const rev = Number(dp.revenueUsd || 0);
    prodPerfMap.set(`dig:${dp.id}`, {
      id: dp.id,
      title: dp.title,
      division: "digital",
      unitsSold: dp.activeSalesCount,
      revenueUsd: rev,
      supplierCostUsd: 0,
      estimatedProfitUsd: rev,
      stockAvailable: null,
      availabilityStatus: dp.status,
    });
  }

  // Subscription products
  for (const sp of subsOv.products) {
    if (filters.division !== "all" && filters.division !== "subscription") continue;
    const recs = matchingSubscriptions.filter((r) => r.productId === sp.id && r.status !== "revoked");
    const rev = Number(recs.reduce((s, r) => s + Number(r.confirmedRevenueUsd || 0), 0).toFixed(2));
    const cost = Number(recs.reduce((s, r) => s + Number(r.supplierCostUsd || 0) * (1 + Number(r.renewalCount || 0)), 0).toFixed(2));
    prodPerfMap.set(`sub:${sp.id}`, {
      id: sp.id,
      title: sp.title,
      division: "subscription",
      unitsSold: recs.length,
      revenueUsd: rev,
      supplierCostUsd: cost,
      estimatedProfitUsd: Number((rev - cost).toFixed(2)),
      stockAvailable: null,
      availabilityStatus: sp.published ? sp.availability : "unpublished",
    });
  }

  const productPerformance = Array.from(prodPerfMap.values()).sort(
    (a, b) => b.revenueUsd - a.revenueUsd || b.unitsSold - a.unitsSold,
  );
  const bestSellingProducts = productPerformance.filter((p) => p.unitsSold > 0).slice(0, 10);
  const lowestPerformingProducts = [...productPerformance]
    .sort((a, b) => a.unitsSold - b.unitsSold || a.revenueUsd - b.revenueUsd)
    .slice(0, 10);

  // Order & Fulfilment Analytics (reliable average fulfilment time only where both timestamps exist!)
  const deliveredWithTimestamps = matchingPhysicalOrders.filter(
    (o) => o.trackingStage === "delivered" && o.deliveryConfirmedAt && o.createdAt,
  );
  const fulfilmentDurationsHours = deliveredWithTimestamps
    .map((o) => (Date.parse(o.deliveryConfirmedAt!) - Date.parse(o.createdAt)) / 3_600_000)
    .filter((h) => Number.isFinite(h) && h >= 0);
  const avgFulfilmentTimeHours =
    fulfilmentDurationsHours.length > 0
      ? Number((fulfilmentDurationsHours.reduce((s, h) => s + h, 0) / fulfilmentDurationsHours.length).toFixed(1))
      : null;

  const orderFulfilment = {
    pending: shippingOv.counts.awaitingSubmission,
    processing: shippingOv.counts.processing,
    shipped: shippingOv.counts.dispatched,
    delivered: shippingOv.counts.delivered,
    cancelled: matchingPhysicalOrders.filter((o) => o.trackingStage === "cancelled").length,
    failedFulfilments: shippingOv.counts.failedDelivery,
    delayedOrders: shippingOv.counts.delayed,
    returnRequests: shippingOv.returnRequests.length,
    pendingReturnRequests: shippingOv.counts.returns,
    refundedTransactions: verifiedTxs.filter((t) => t.status === "refunded" || t.status === "partially_refunded").length,
    avgFulfilmentTimeHours,
    avgFulfilmentSampleSize: fulfilmentDurationsHours.length,
  };

  // Payment & Gateway Analytics
  const attemptsTotal = verifiedTxs.length + failedTxs.length;
  const paymentSuccessRatePct = attemptsTotal > 0 ? Number(((verifiedTxs.length / attemptsTotal) * 100).toFixed(1)) : null;
  const refundRatePct = verifiedTxs.length > 0
    ? Number(((verifiedTxs.filter((t) => t.status === "refunded" || t.status === "partially_refunded").length / verifiedTxs.length) * 100).toFixed(1))
    : null;

  const gatewayMap = new Map<string, { providerId: string; providerName: string; total: number; succeeded: number; failed: number; refunded: number; volumeUsd: number; successRatePct: number | null }>();
  for (const p of paymentOv.providers) {
    gatewayMap.set(p.id, {
      providerId: p.id,
      providerName: p.name,
      total: 0,
      succeeded: 0,
      failed: 0,
      refunded: 0,
      volumeUsd: 0,
      successRatePct: null,
    });
  }
  for (const tx of matchingTxs) {
    const g = gatewayMap.get(tx.providerId) || {
      providerId: tx.providerId,
      providerName: tx.providerName,
      total: 0,
      succeeded: 0,
      failed: 0,
      refunded: 0,
      volumeUsd: 0,
      successRatePct: null,
    };
    g.total += 1;
    if (isTxVerifiedPaid(tx)) {
      g.succeeded += 1;
      g.volumeUsd = Number((g.volumeUsd + txToConsolidatedUsd(tx)).toFixed(2));
      if (tx.status === "refunded" || tx.status === "partially_refunded") g.refunded += 1;
    } else if (tx.status === "failed" || tx.status === "cancelled" || tx.status === "currency_mismatch") {
      g.failed += 1;
    }
    const decided = g.succeeded + g.failed;
    g.successRatePct = decided > 0 ? Number(((g.succeeded / decided) * 100).toFixed(1)) : null;
    gatewayMap.set(tx.providerId, g);
  }

  // Supplier Analytics
  const supplierPerfMap = new Map<
    string,
    {
      supplierId: string;
      supplierName: string;
      domain: "physical" | "subscription";
      ordersTotal: number;
      succeeded: number;
      failed: number;
      delayed: number;
      apiErrors: number;
      successRatePct: number | null;
    }
  >();
  for (const s of suppliersOv.suppliers) {
    supplierPerfMap.set(`phys:${s.id}`, {
      supplierId: s.id,
      supplierName: s.name,
      domain: "physical",
      ordersTotal: 0,
      succeeded: 0,
      failed: 0,
      delayed: 0,
      apiErrors: suppliersOv.errorLogs.filter((e) => e.supplierId === s.id).length,
      successRatePct: null,
    });
  }
  for (const ord of matchingPhysicalOrders) {
    const sid = ord.supplierId || "unassigned";
    const key = `phys:${sid}`;
    const entry = supplierPerfMap.get(key) || {
      supplierId: sid,
      supplierName: ord.supplierName || sid,
      domain: "physical" as const,
      ordersTotal: 0,
      succeeded: 0,
      failed: 0,
      delayed: 0,
      apiErrors: 0,
      successRatePct: null,
    };
    entry.ordersTotal += 1;
    if (ord.trackingStage === "failed_fulfilment" || ord.trackingStage === "delivery_failed") entry.failed += 1;
    else if (ord.trackingStage === "processing_delayed") entry.delayed += 1;
    else if (ord.trackingStage !== "awaiting_supplier_submission" && ord.trackingStage !== "payment_confirmed") entry.succeeded += 1;
    entry.successRatePct = entry.ordersTotal > 0 ? Number((((entry.ordersTotal - entry.failed) / entry.ordersTotal) * 100).toFixed(1)) : null;
    supplierPerfMap.set(key, entry);
  }
  for (const s of subsOv.suppliers) {
    const recs = matchingSubscriptions.filter((r) => r.supplierId === s.id);
    const failed = recs.filter((r) => r.status === "failed_activation").length;
    supplierPerfMap.set(`sub:${s.id}`, {
      supplierId: s.id,
      supplierName: s.name,
      domain: "subscription",
      ordersTotal: recs.length,
      succeeded: recs.length - failed,
      failed,
      delayed: recs.filter((r) => r.status === "pending_activation").length,
      apiErrors: subsOv.webhookLogs.filter((w) => w.supplierId === s.id && w.outcome !== "processed").length,
      successRatePct: recs.length > 0 ? Number((((recs.length - failed) / recs.length) * 100).toFixed(1)) : null,
    });
  }

  // Customer Analytics (privacy-safe masking unless authorized PII flag set)
  const customerRows = Array.from(customerMap.values())
    .sort((a, b) => b.spentUsd - a.spentUsd)
    .slice(0, 100)
    .map((c) => ({
      customerLabel: filters.includeCustomerPii ? c.name : maskName(c.name),
      email: filters.includeCustomerPii ? c.email : maskEmail(c.email),
      countryCode: c.country,
      country: MARKET_COUNTRIES[c.country],
      ordersCount: c.ordersCount,
      spentUsd: c.spentUsd,
      firstOrderAt: c.firstOrderAt,
      lastOrderAt: c.lastOrderAt,
    }));

  const recentAccountActivity = securityEvents.slice(0, 20).map((ev) => ({
    id: ev.id,
    action: ev.eventType,
    outcome: ev.severity,
    timestamp: ev.timestamp,
    actor: filters.includeCustomerPii ? (ev.uid || "customer") : (ev.uid ? `${ev.uid.slice(0, 4)}***` : "customer"),
  }));

  // Failure reasons breakdown
  const failureReasonCounts = new Map<string, number>();
  for (const ft of failedTxs) {
    const r = (ft.failureReason || ft.status || "unknown").slice(0, 80);
    failureReasonCounts.set(r, (failureReasonCounts.get(r) || 0) + 1);
  }

  // Expenses by category
  const expensesByCategory = new Map<string, number>();
  for (const e of expensesAll) {
    expensesByCategory.set(e.category, Number(((expensesByCategory.get(e.category) || 0) + e.amountUsd).toFixed(2)));
  }

  return {
    generatedAt: new Date().toISOString(),
    environmentMode: getPaymentEnvironmentMode(),
    filters: {
      granularity: filters.granularity,
      fromDate: filters.fromDate || null,
      toDate: filters.toDate || null,
      country: filters.country,
      division: filters.division,
      piiIncluded: filters.includeCustomerPii,
    },
    fxRates: fx,
    dataSources: {
      paymentLedgerTransactions: paymentOv.transactions.length,
      physicalFulfilmentOrders: shippingOv.orders.length,
      digitalDeliveries: digitalOv.deliveries.length,
      subscriptionRecords: subsOv.records.length,
      operatingExpensesCount: expenseStore.expenses.length,
      supportTicketsCount: tickets.length,
      note:
        "All revenue, refund, order, product, and supplier figures are aggregated from verified server-side ledgers. Live gateway keys are currently unconfigured (test_mode).",
    },
    kpis: {
      todayGrossSalesUsd,
      grossVerifiedSalesUsd,
      refundsUsd: totalRefundsUsd,
      settledNetFundsUsd,
      supplierCostsUsd: totalSupplierCostsUsd,
      shippingCostsUsd,
      operatingExpensesUsd,
      estimatedProfitUsd,
      totalOrders,
      averageOrderValueUsd,
      totalCustomers,
      returningCustomers,
      activeCustomers: totalCustomers,
      retentionRatePct,
      avgPurchaseFrequency,
      activeSubscriptions,
      digitalProductSales: digitalActiveDeliveries || digitalSalesCount,
      physicalProductSales: physicalSalesCount,
      subscriptionProductSales: subscriptionSalesCount,
      revenueGrowthPct,
      growthComparisonLabel: growthLabel,
      previousWindowGrossUsd,
    },
    timeSeries,
    divisionComparison: [
      {
        division: "physical",
        label: "Physical Products",
        ordersCount: physicalSalesCount,
        revenueUsd: Number(physicalRevenueUsd.toFixed(2)),
      },
      {
        division: "digital",
        label: "Digital Products",
        ordersCount: digitalActiveDeliveries || digitalSalesCount,
        revenueUsd: Number(digitalRevenueUsd.toFixed(2)),
      },
      {
        division: "subscription",
        label: "Subscriptions",
        ordersCount: subscriptionSalesCount,
        revenueUsd: Number(subscriptionRevenueUsd.toFixed(2)),
      },
    ],
    markets,
    productPerformance: {
      all: productPerformance.slice(0, 60),
      bestSelling: bestSellingProducts,
      lowestPerforming: lowestPerformingProducts,
    },
    customers: {
      totalBuyers: totalCustomers,
      returningBuyers: returningCustomers,
      retentionRatePct,
      avgPurchaseFrequency,
      piiIncluded: filters.includeCustomerPii,
      rows: customerRows,
      recentAccountActivity,
      countryDistribution: markets.map((m) => ({
        countryCode: m.countryCode,
        country: m.country,
        customersCount: m.customersCount,
      })),
    },
    orderFulfilment,
    payments: {
      attemptsTotal,
      verifiedPaidCount: verifiedTxs.length,
      pendingCount: pendingTxs.length,
      failedCount: failedTxs.length,
      paymentSuccessRatePct,
      refundRatePct,
      openDisputesCount: paymentOv.stats.openDisputesCount ?? 0,
      gateways: Array.from(gatewayMap.values()),
      failureReasons: Array.from(failureReasonCounts.entries())
        .map(([reason, count]) => ({ reason, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 10),
    },
    suppliers: {
      items: Array.from(supplierPerfMap.values()),
      totalApiErrors: suppliersOv.errorLogs.length,
      failedJobsCount: shippingOv.failedJobs.length,
      shippingCostsUsd,
      delayedOrdersCount: shippingOv.counts.delayed,
    },
    expenses: {
      totalUsd: operatingExpensesUsd,
      byCategory: Array.from(expensesByCategory.entries()).map(([category, amountUsd]) => ({ category, amountUsd })),
      records: expensesAll.slice(0, 150),
    },
    support: {
      totalTickets: tickets.length,
      openTickets: tickets.filter((t) => t.status !== "resolved").length,
    },
  };
}

export function buildGroundedAiAnalyticsContext(
  snapshot: ReturnType<typeof buildAdvancedAnalyticsSnapshot>,
) {
  // Strip customer PII completely before sending analytics context to Gemini
  return {
    generatedAt: snapshot.generatedAt,
    environmentMode: snapshot.environmentMode,
    filters: snapshot.filters,
    fxBasis: {
      source: snapshot.fxRates.sourceLabel,
      verifiedLive: snapshot.fxRates.verifiedLive,
      rateDate: snapshot.fxRates.rateDate,
    },
    kpis: snapshot.kpis,
    divisionComparison: snapshot.divisionComparison,
    recentTimeSeries: snapshot.timeSeries.slice(-12),
    markets: snapshot.markets,
    topProducts: snapshot.productPerformance.bestSelling.slice(0, 8),
    lowestProducts: snapshot.productPerformance.lowestPerforming.slice(0, 6),
    orderFulfilment: snapshot.orderFulfilment,
    payments: snapshot.payments,
    suppliers: snapshot.suppliers,
    expensesSummary: {
      totalUsd: snapshot.expenses.totalUsd,
      byCategory: snapshot.expenses.byCategory,
    },
    support: snapshot.support,
    dataSources: snapshot.dataSources,
  };
}

function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? "");
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function toCsvString(headers: string[], rows: unknown[][]): string {
  return [headers, ...rows].map((row) => row.map(escapeCsvCell).join(",")).join("\r\n");
}

function buildReportTable(
  reportType: BiReportType,
  snapshot: ReturnType<typeof buildAdvancedAnalyticsSnapshot>,
): { title: string; headers: string[]; rows: string[][] } {
  switch (reportType) {
    case "sales":
      return {
        title: `OGS Market Sales & Revenue Report (${snapshot.filters.granularity})`,
        headers: ["Period", "Orders", "GrossSalesUSD", "RefundsUSD", "NetSettledUSD"],
        rows: snapshot.timeSeries.map((r) => [
          r.period,
          String(r.ordersCount),
          r.grossSalesUsd.toFixed(2),
          r.refundsUsd.toFixed(2),
          r.netSettledUsd.toFixed(2),
        ]),
      };
    case "countries":
      return {
        title: `OGS Market International Market Report (FX: ${snapshot.fxRates.rateDate})`,
        headers: ["Country", "Currency", "FX_Per_USD", "Orders", "Failed", "Customers", "OriginalCurrencyTotals", "ConsolidatedGrossUSD", "RefundsUSD", "NetUSD"],
        rows: snapshot.markets.map((m) => [
          m.country,
          m.countryCode,
          String(m.rateFromUsd),
          String(m.ordersCount),
          String(m.failedCount),
          String(m.customersCount),
          m.originalCurrencyBreakdown.map((b) => `${b.currency} ${b.amount}`).join(" | ") || "None",
          m.consolidatedGrossUsd.toFixed(2),
          m.consolidatedRefundsUsd.toFixed(2),
          m.consolidatedNetUsd.toFixed(2),
        ]),
      };
    case "products":
      return {
        title: "OGS Market Product Performance Report",
        headers: ["ProductID", "Title", "Division", "UnitsSold", "RevenueUSD", "SupplierCostUSD", "EstProfitUSD", "Stock", "Status"],
        rows: snapshot.productPerformance.all.map((p) => [
          p.id,
          p.title,
          p.division,
          String(p.unitsSold),
          p.revenueUsd.toFixed(2),
          p.supplierCostUsd.toFixed(2),
          p.estimatedProfitUsd.toFixed(2),
          p.stockAvailable === null ? "N/A" : String(p.stockAvailable),
          p.availabilityStatus,
        ]),
      };
    case "payments":
      return {
        title: "OGS Market Payment Gateway Analytics Report",
        headers: ["Gateway", "TotalAttempts", "Succeeded", "Failed", "Refunded", "SuccessRatePct", "VolumeUSD"],
        rows: snapshot.payments.gateways.map((g) => [
          g.providerName,
          String(g.total),
          String(g.succeeded),
          String(g.failed),
          String(g.refunded),
          g.successRatePct === null ? "N/A" : `${g.successRatePct}%`,
          g.volumeUsd.toFixed(2),
        ]),
      };
    case "suppliers":
      return {
        title: "OGS Market Supplier Fulfilment Analytics Report",
        headers: ["Supplier", "Domain", "Orders", "Succeeded", "Failed", "Delayed", "APIErrors", "SuccessRatePct"],
        rows: snapshot.suppliers.items.map((s) => [
          s.supplierName,
          s.domain,
          String(s.ordersTotal),
          String(s.succeeded),
          String(s.failed),
          String(s.delayed),
          String(s.apiErrors),
          s.successRatePct === null ? "N/A" : `${s.successRatePct}%`,
        ]),
      };
    case "customers":
      return {
        title: `OGS Market Customer Activity Report (${snapshot.customers.piiIncluded ? "Authorized PII" : "Masked"})`,
        headers: ["Customer", "Email", "Country", "Orders", "SpentUSD", "FirstOrder", "LastOrder"],
        rows: snapshot.customers.rows.map((c) => [
          c.customerLabel,
          c.email,
          c.country,
          String(c.ordersCount),
          c.spentUsd.toFixed(2),
          c.firstOrderAt.slice(0, 10),
          c.lastOrderAt.slice(0, 10),
        ]),
      };
    case "expenses":
      return {
        title: "OGS Market Operating Expenses Report",
        headers: ["ID", "Date", "Title", "Category", "Vendor", "OriginalCurrency", "OriginalAmount", "USD_Equivalent"],
        rows: snapshot.expenses.records.map((e) => [
          e.id,
          e.incurredDate,
          e.title,
          e.category,
          e.vendor || "",
          e.originalCurrency,
          e.originalAmount.toFixed(2),
          e.amountUsd.toFixed(2),
        ]),
      };
    case "overview":
    default:
      return {
        title: "OGS Market Executive Business Intelligence Summary",
        headers: ["Metric", "Value", "Notes"],
        rows: [
          ["Gross Verified Sales (USD)", snapshot.kpis.grossVerifiedSalesUsd.toFixed(2), "Verified paid transactions before refunds"],
          ["Refunds (USD)", snapshot.kpis.refundsUsd.toFixed(2), "Approved partial and full refunds"],
          ["Settled Net Funds (USD)", snapshot.kpis.settledNetFundsUsd.toFixed(2), `Mode: ${snapshot.environmentMode}`],
          ["Recorded Supplier Costs (USD)", snapshot.kpis.supplierCostsUsd.toFixed(2), "Physical & subscription recorded costs"],
          ["Shipping Costs (USD)", snapshot.kpis.shippingCostsUsd.toFixed(2), "Physical order shipping fees"],
          ["Operating Expenses (USD)", snapshot.kpis.operatingExpensesUsd.toFixed(2), `${snapshot.expenses.records.length} recorded entries`],
          ["Estimated Profit (USD)", snapshot.kpis.estimatedProfitUsd.toFixed(2), "Net funds minus supplier, shipping & expenses"],
          ["Total Orders", String(snapshot.kpis.totalOrders), `AOV: $${snapshot.kpis.averageOrderValueUsd.toFixed(2)}`],
          ["Total / Returning Customers", `${snapshot.kpis.totalCustomers} / ${snapshot.kpis.returningCustomers}`, `Retention: ${snapshot.kpis.retentionRatePct}%`],
          ["Active Subscriptions", String(snapshot.kpis.activeSubscriptions), "Active and expiring-soon records"],
          ["Digital / Physical Sales", `${snapshot.kpis.digitalProductSales} / ${snapshot.kpis.physicalProductSales}`, "Verified orders/deliveries"],
          ["FX Rate Source", snapshot.fxRates.sourceLabel, `Rate date: ${snapshot.fxRates.rateDate}`],
        ],
      };
  }
}

export function buildBiCsvReport(
  reportType: BiReportType,
  snapshot: ReturnType<typeof buildAdvancedAnalyticsSnapshot>,
): string {
  const table = buildReportTable(reportType, snapshot);
  return toCsvString(table.headers, table.rows);
}

// Escape PDF literal string safely (ASCII-clean Helvetica)
function pdfEscape(input: string): string {
  return String(input ?? "")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

// Generate a genuine, standards-compliant multi-page binary PDF (%PDF-1.4) with zero external dependencies
export function buildBiPdfReport(
  reportType: BiReportType,
  snapshot: ReturnType<typeof buildAdvancedAnalyticsSnapshot>,
): Buffer {
  const table = buildReportTable(reportType, snapshot);
  const pageWidth = 612;
  const pageHeight = 792;
  const marginX = 36;
  const maxLinesPerPage = 42;

  const lines: string[] = [];
  lines.push(`Report: ${table.title}`);
  lines.push(`Generated: ${snapshot.generatedAt} | Mode: ${snapshot.environmentMode.toUpperCase()}`);
  lines.push(`Filters: Country=${snapshot.filters.country} | Division=${snapshot.filters.division} | From=${snapshot.filters.fromDate || "All"} | To=${snapshot.filters.toDate || "All"}`);
  lines.push(`FX Basis: ${snapshot.fxRates.sourceLabel} (Date: ${snapshot.fxRates.rateDate}, Live: ${snapshot.fxRates.verifiedLive ? "Yes" : "No - Fallback"})`);
  lines.push("-".repeat(98));
  lines.push(table.headers.join(" | ").slice(0, 118));
  lines.push("-".repeat(98));

  if (table.rows.length === 0) {
    lines.push("No verified records matched the selected report filters.");
  } else {
    for (const row of table.rows) {
      lines.push(row.join(" | ").slice(0, 118));
    }
  }
  lines.push("-".repeat(98));
  lines.push("Note: Figures reflect real server-side verified records only. Never mix raw currencies without FX basis.");

  const pagesLines: string[][] = [];
  for (let i = 0; i < lines.length; i += maxLinesPerPage) {
    pagesLines.push(lines.slice(i, i + maxLinesPerPage));
  }
  if (pagesLines.length === 0) pagesLines.push(["OGS Market Empty Report"]);

  const objects: string[] = [];
  // 1: Catalog, 2: Pages, 3: Font (Helvetica), 4: Font (Helvetica-Bold)
  const pageObjIds: number[] = [];
  const nextObjStart = 5;
  for (let i = 0; i < pagesLines.length; i++) {
    pageObjIds.push(nextObjStart + i * 2);
  }

  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj");
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageObjIds.length} >>\nendobj`,
  );
  objects.push("3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj");
  objects.push("4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj");

  for (let i = 0; i < pagesLines.length; i++) {
    const pId = nextObjStart + i * 2;
    const cId = pId + 1;
    const contentCmds: string[] = [];
    // Pure-blue executive header bar
    contentCmds.push("0.04 0.34 0.85 rg");
    contentCmds.push(`0 ${pageHeight - 54} ${pageWidth} 54 re f`);
    contentCmds.push("1 1 1 rg");
    contentCmds.push("BT /F2 15 Tf 36 756 Td (OGS MARKET — BUSINESS INTELLIGENCE REPORT) Tj ET");
    contentCmds.push(`BT /F2 9 Tf 480 758 Td (Page ${i + 1} of ${pagesLines.length}) Tj ET`);
    // Body lines in crisp dark neutral monospace for clean column alignment
    contentCmds.push("0.08 0.11 0.15 rg");
    let y = pageHeight - 82;
    for (const line of pagesLines[i]) {
      contentCmds.push(`BT /F1 7.2 Tf ${marginX} ${y} Td (${pdfEscape(line)}) Tj ET`);
      y -= 15.5;
    }
    const stream = contentCmds.join("\n");
    objects.push(
      `${pId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${cId} 0 R >>\nendobj`,
    );
    objects.push(
      `${cId} 0 obj\n<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}\nendstream\nendobj`,
    );
  }

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += obj + "\n";
  }
  const xrefOffset = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, "utf8");
}
