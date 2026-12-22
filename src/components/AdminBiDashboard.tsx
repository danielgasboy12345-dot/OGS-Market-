import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CurrencyCode } from '../data/catalog';

type Granularity = 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'annual';
type DivisionFilter = 'all' | 'physical' | 'digital' | 'subscription';
type CountryFilter = 'ALL' | CurrencyCode;
type BiSubTab =
  | 'overview'
  | 'markets'
  | 'products'
  | 'customers'
  | 'operations'
  | 'expenses'
  | 'ai';
type BiReportType =
  | 'overview'
  | 'sales'
  | 'countries'
  | 'products'
  | 'payments'
  | 'suppliers'
  | 'customers'
  | 'expenses';

interface BiSnapshot {
  generatedAt: string;
  environmentMode: string;
  filters: {
    granularity: Granularity;
    fromDate: string | null;
    toDate: string | null;
    country: CountryFilter;
    division: DivisionFilter;
    piiIncluded: boolean;
  };
  fxRates: {
    baseCurrency: string;
    source: string;
    sourceLabel: string;
    verifiedLive: boolean;
    rateDate: string;
    fetchedAt: string;
    disclaimer: string;
    ratesFromUsd: Record<CurrencyCode, number>;
  };
  dataSources: {
    paymentLedgerTransactions: number;
    physicalFulfilmentOrders: number;
    digitalDeliveries: number;
    subscriptionRecords: number;
    operatingExpensesCount: number;
    supportTicketsCount: number;
    note: string;
  };
  kpis: {
    todayGrossSalesUsd: number;
    grossVerifiedSalesUsd: number;
    refundsUsd: number;
    settledNetFundsUsd: number;
    supplierCostsUsd: number;
    shippingCostsUsd: number;
    operatingExpensesUsd: number;
    estimatedProfitUsd: number;
    totalOrders: number;
    averageOrderValueUsd: number;
    totalCustomers: number;
    returningCustomers: number;
    activeCustomers: number;
    retentionRatePct: number;
    avgPurchaseFrequency: number;
    activeSubscriptions: number;
    digitalProductSales: number;
    physicalProductSales: number;
    subscriptionProductSales: number;
    revenueGrowthPct: number | null;
    growthComparisonLabel: string;
    previousWindowGrossUsd: number;
  };
  timeSeries: {
    period: string;
    grossSalesUsd: number;
    refundsUsd: number;
    netSettledUsd: number;
    ordersCount: number;
  }[];
  divisionComparison: {
    division: string;
    label: string;
    ordersCount: number;
    revenueUsd: number;
  }[];
  markets: {
    countryCode: CurrencyCode;
    country: string;
    rateFromUsd: number;
    ordersCount: number;
    failedCount: number;
    customersCount: number;
    originalCurrencyBreakdown: { currency: CurrencyCode; amount: number }[];
    consolidatedGrossUsd: number;
    consolidatedRefundsUsd: number;
    consolidatedNetUsd: number;
  }[];
  productPerformance: {
    all: ProductPerf[];
    bestSelling: ProductPerf[];
    lowestPerforming: ProductPerf[];
  };
  customers: {
    totalBuyers: number;
    returningBuyers: number;
    retentionRatePct: number;
    avgPurchaseFrequency: number;
    piiIncluded: boolean;
    rows: {
      customerLabel: string;
      email: string;
      countryCode: CurrencyCode;
      country: string;
      ordersCount: number;
      spentUsd: number;
      firstOrderAt: string;
      lastOrderAt: string;
    }[];
    recentAccountActivity: {
      id: string;
      action: string;
      outcome: string;
      timestamp: string;
      actor: string;
    }[];
    countryDistribution: {
      countryCode: CurrencyCode;
      country: string;
      customersCount: number;
    }[];
  };
  orderFulfilment: {
    pending: number;
    processing: number;
    shipped: number;
    delivered: number;
    cancelled: number;
    failedFulfilments: number;
    delayedOrders: number;
    returnRequests: number;
    pendingReturnRequests: number;
    refundedTransactions: number;
    avgFulfilmentTimeHours: number | null;
    avgFulfilmentSampleSize: number;
  };
  payments: {
    attemptsTotal: number;
    verifiedPaidCount: number;
    pendingCount: number;
    failedCount: number;
    paymentSuccessRatePct: number | null;
    refundRatePct: number | null;
    openDisputesCount: number;
    gateways: {
      providerId: string;
      providerName: string;
      total: number;
      succeeded: number;
      failed: number;
      refunded: number;
      volumeUsd: number;
      successRatePct: number | null;
    }[];
    failureReasons: { reason: string; count: number }[];
  };
  suppliers: {
    items: {
      supplierId: string;
      supplierName: string;
      domain: string;
      ordersTotal: number;
      succeeded: number;
      failed: number;
      delayed: number;
      apiErrors: number;
      successRatePct: number | null;
    }[];
    totalApiErrors: number;
    failedJobsCount: number;
    shippingCostsUsd: number;
    delayedOrdersCount: number;
  };
  expenses: {
    totalUsd: number;
    byCategory: { category: string; amountUsd: number }[];
    records: {
      id: string;
      title: string;
      category: string;
      amountUsd: number;
      originalAmount: number;
      originalCurrency: CurrencyCode;
      fxRateToUsdUsed: number;
      incurredDate: string;
      vendor?: string;
      notes?: string;
      recordedBy: string;
      createdAt: string;
    }[];
  };
  support: {
    totalTickets: number;
    openTickets: number;
  };
}

interface ProductPerf {
  id: string;
  title: string;
  division: string;
  unitsSold: number;
  revenueUsd: number;
  supplierCostUsd: number;
  estimatedProfitUsd: number;
  stockAvailable: number | null;
  availabilityStatus: string;
}

const REPORT_OPTIONS: { id: BiReportType; label: string }[] = [
  { id: 'overview', label: 'Executive Summary' },
  { id: 'sales', label: 'Sales & Revenue' },
  { id: 'countries', label: 'International Markets' },
  { id: 'products', label: 'Product Performance' },
  { id: 'payments', label: 'Payments & Gateways' },
  { id: 'suppliers', label: 'Supplier Fulfilment' },
  { id: 'customers', label: 'Customer Activity' },
  { id: 'expenses', label: 'Operating Expenses' },
];

const AI_QUICK_PROMPTS = [
  'What were my sales today?',
  'Which products generate the most profit?',
  'Which country performs best?',
  'Which supplier has the most fulfilment problems?',
  'Why are payment failures increasing?',
  'Which products need attention?',
];

function fmtUsd(val: number): string {
  return `$${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function AdminBiDashboard({
  adminFetch,
  onRequireStepUp,
  showToast,
}: {
  adminFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onRequireStepUp: (retryFn: () => Promise<void>) => void;
  showToast: (msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<BiSubTab>('overview');
  const [granularity, setGranularity] = useState<Granularity>('monthly');
  const [country, setCountry] = useState<CountryFilter>('ALL');
  const [division, setDivision] = useState<DivisionFilter>('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [showPii, setShowPii] = useState(false);

  const [snapshot, setSnapshot] = useState<BiSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [hoveredPeriod, setHoveredPeriod] = useState<string | null>(null);

  // Report export state
  const [reportType, setReportType] = useState<BiReportType>('overview');
  const [exportingFormat, setExportingFormat] = useState<'csv' | 'pdf' | null>(null);

  // Operating expense form
  const [expTitle, setExpTitle] = useState('');
  const [expCategory, setExpCategory] = useState('marketing');
  const [expAmount, setExpAmount] = useState('');
  const [expCurrency, setExpCurrency] = useState<CurrencyCode>('USD');
  const [expDate, setExpDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [expVendor, setExpVendor] = useState('');
  const [savingExp, setSavingExp] = useState(false);

  // AI BI chat
  const [aiQuestion, setAiQuestion] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiHistory, setAiHistory] = useState<
    { id: string; question: string; answer: string; model: string; generatedAt: string; fxNote: string }[]
  >([]);
  const [aiError, setAiError] = useState<string | null>(null);

  const buildQueryString = useCallback(
    (extras?: Record<string, string>) => {
      const p = new URLSearchParams();
      p.set('granularity', granularity);
      p.set('country', country);
      p.set('division', division);
      if (fromDate) p.set('fromDate', fromDate);
      if (toDate) p.set('toDate', toDate);
      if (showPii) p.set('includePii', 'true');
      if (extras) {
        for (const [k, v] of Object.entries(extras)) p.set(k, v);
      }
      return p.toString();
    },
    [granularity, country, division, fromDate, toDate, showPii],
  );

  const loadSnapshot = useCallback(
    async (refreshFx = false) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const qs = buildQueryString(refreshFx ? { refreshFx: 'true' } : undefined);
        const res = await adminFetch(`/api/admin/analytics/overview?${qs}`);
        const data = (await res.json().catch(() => ({}))) as BiSnapshot & { error?: string };
        if (!res.ok) {
          setErrorMsg(data.error || 'Could not load analytics snapshot.');
          return;
        }
        setSnapshot(data);
      } catch {
        setErrorMsg('Network error while loading business intelligence data.');
      } finally {
        setLoading(false);
      }
    },
    [adminFetch, buildQueryString],
  );

  useEffect(() => {
    loadSnapshot(false);
  }, [loadSnapshot]);

  async function handleExportReport(format: 'csv' | 'pdf', overrideReport?: BiReportType) {
    const targetReport = overrideReport || reportType;
    setExportingFormat(format);
    try {
      const qs = buildQueryString({ report: targetReport, format });
      const res = await adminFetch(`/api/admin/analytics/export?${qs}`);
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(err.error || `Could not export ${format.toUpperCase()} report.`);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ogs-market-${targetReport}-${new Date().toISOString().slice(0, 10)}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast(`Exported ${targetReport} ${format.toUpperCase()} report.`);
    } catch {
      showToast(`Network error while exporting ${format.toUpperCase()} report.`);
    } finally {
      setExportingFormat(null);
    }
  }

  async function handleRecordExpense(e: React.FormEvent) {
    e.preventDefault();
    const numericAmt = Number(expAmount);
    if (!expTitle.trim() || !Number.isFinite(numericAmt) || numericAmt <= 0) {
      showToast('Enter a valid expense title and positive amount.');
      return;
    }
    setSavingExp(true);
    try {
      const res = await adminFetch('/api/admin/analytics/expenses', {
        method: 'POST',
        body: JSON.stringify({
          title: expTitle.trim(),
          category: expCategory,
          amount: numericAmt,
          currency: expCurrency,
          incurredDate: expDate,
          vendor: expVendor.trim() || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok) {
        showToast(data.error || 'Could not record operating expense.');
        return;
      }
      setExpTitle('');
      setExpAmount('');
      setExpVendor('');
      showToast('Operating expense recorded and profit recalculated.');
      await loadSnapshot(false);
    } finally {
      setSavingExp(false);
    }
  }

  async function handleDeleteExpense(id: string) {
    const res = await adminFetch(`/api/admin/analytics/expenses/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    const data = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
    if (res.status === 403 && data.code === 'STEP_UP_REQUIRED') {
      onRequireStepUp(async () => {
        await handleDeleteExpense(id);
      });
      return;
    }
    if (!res.ok) {
      showToast(data.error || 'Could not delete expense.');
      return;
    }
    showToast('Expense removed.');
    await loadSnapshot(false);
  }

  async function handleAskAi(presetQuestion?: string) {
    const q = (presetQuestion ?? aiQuestion).trim();
    if (!q) {
      showToast('Enter a question for the AI Business Intelligence analyst.');
      return;
    }
    setAiLoading(true);
    setAiError(null);
    if (!presetQuestion) setAiQuestion('');
    try {
      const res = await adminFetch('/api/admin/analytics/ai-query', {
        method: 'POST',
        body: JSON.stringify({
          question: q,
          granularity,
          fromDate: fromDate || undefined,
          toDate: toDate || undefined,
          country,
          division,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        answer?: string;
        model?: string;
        generatedAt?: string;
        fxBasis?: { source: string; rateDate: string; verifiedLive: boolean };
        error?: string;
      };
      if (!res.ok || !data.answer) {
        setAiError(data.error || 'AI Business Intelligence query failed.');
        return;
      }
      setAiHistory((prev) => [
        {
          id: `ai-${Date.now()}`,
          question: q,
          answer: data.answer!,
          model: data.model || 'gemini-4-hydrogen',
          generatedAt: data.generatedAt || new Date().toISOString(),
          fxNote: data.fxBasis
            ? `${data.fxBasis.source} (${data.fxBasis.rateDate}, ${data.fxBasis.verifiedLive ? 'Live' : 'Fallback'})`
            : 'FX reference',
        },
        ...prev,
      ]);
    } catch {
      setAiError('Network error while contacting AI Business Intelligence.');
    } finally {
      setAiLoading(false);
    }
  }

  const maxSeriesVal = useMemo(() => {
    if (!snapshot || snapshot.timeSeries.length === 0) return 1;
    return Math.max(1, ...snapshot.timeSeries.map((d) => Math.max(d.grossSalesUsd, d.netSettledUsd)));
  }, [snapshot]);

  const maxDivisionRev = useMemo(() => {
    if (!snapshot) return 1;
    return Math.max(1, ...snapshot.divisionComparison.map((d) => d.revenueUsd));
  }, [snapshot]);

  const hoveredPoint = useMemo(() => {
    if (!snapshot || !hoveredPeriod) return null;
    return snapshot.timeSeries.find((p) => p.period === hoveredPeriod) || null;
  }, [snapshot, hoveredPeriod]);

  return (
    <section className="space-y-6">
      {/* Header & Global Filter Toolbar */}
      <div className="rounded-lg border border-light-outline-variant bg-light-surface p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-headline text-headline-sm text-light-on-surface">
              Business Intelligence &amp; Analytics
            </h2>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Verified server-side sales, multi-currency markets, product margins, customer retention, fulfilment reliability, and grounded AI analysis.
              {snapshot && (
                <span>
                  {' '}· {snapshot.environmentMode === 'test' ? 'Test mode ledger' : 'Live ledger'}
                  {' '}· FX date {snapshot.fxRates.rateDate} ({snapshot.fxRates.verifiedLive ? 'Live feed' : 'Reference fallback'})
                </span>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => loadSnapshot(true)}
              disabled={loading}
              className="px-4 py-2 rounded-md border border-light-outline-variant text-light-on-surface bg-light-surface hover:border-light-primary font-label text-label-sm whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              {loading ? 'Refreshing...' : 'Refresh & Sync FX'}
            </button>
            <button
              type="button"
              onClick={() => handleExportReport('csv', reportType)}
              disabled={exportingFormat !== null}
              className="px-4 py-2 rounded-md border border-light-primary text-light-primary bg-light-surface hover:bg-light-surface-container-low font-label text-label-sm whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              {exportingFormat === 'csv' ? 'Exporting...' : 'Download CSV'}
            </button>
            <button
              type="button"
              onClick={() => handleExportReport('pdf', reportType)}
              disabled={exportingFormat !== null}
              className="px-4 py-2 rounded-md bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-sm whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              {exportingFormat === 'pdf' ? 'Building PDF...' : 'Download PDF'}
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 pt-2 border-t border-light-outline-variant">
          <div className="flex flex-col gap-1">
            <label htmlFor="bi-granularity" className="font-label text-label-sm text-light-on-surface-variant">
              Period
            </label>
            <select
              id="bi-granularity"
              value={granularity}
              onChange={(e) => setGranularity(e.target.value as Granularity)}
              className="rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm text-light-on-surface"
            >
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
              <option value="quarterly">Quarterly</option>
              <option value="annual">Annual</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="bi-country" className="font-label text-label-sm text-light-on-surface-variant">
              Country / Market
            </label>
            <select
              id="bi-country"
              value={country}
              onChange={(e) => setCountry(e.target.value as CountryFilter)}
              className="rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm text-light-on-surface"
            >
              <option value="ALL">All 3 Markets</option>
              <option value="NGN">Nigeria (NGN)</option>
              <option value="GBP">United Kingdom (GBP)</option>
              <option value="USD">United States (USD)</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="bi-division" className="font-label text-label-sm text-light-on-surface-variant">
              Division
            </label>
            <select
              id="bi-division"
              value={division}
              onChange={(e) => setDivision(e.target.value as DivisionFilter)}
              className="rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm text-light-on-surface"
            >
              <option value="all">All Divisions</option>
              <option value="physical">Physical Products</option>
              <option value="digital">Digital Products</option>
              <option value="subscription">Subscriptions</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="bi-from" className="font-label text-label-sm text-light-on-surface-variant">
              From Date
            </label>
            <input
              id="bi-from"
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm text-light-on-surface"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="bi-to" className="font-label text-label-sm text-light-on-surface-variant">
              To Date
            </label>
            <input
              id="bi-to"
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm text-light-on-surface"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="bi-report" className="font-label text-label-sm text-light-on-surface-variant">
              Quick Export Type
            </label>
            <select
              id="bi-report"
              value={reportType}
              onChange={(e) => setReportType(e.target.value as BiReportType)}
              className="rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm text-light-on-surface"
            >
              {REPORT_OPTIONS.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Segmented Sub-Navigation */}
        <div className="flex flex-wrap items-center gap-1 p-1 rounded-md bg-light-surface-container-low border border-light-outline-variant overflow-x-auto">
          {(
            [
              { id: 'overview', label: 'Overview & Sales' },
              { id: 'markets', label: 'International Markets' },
              { id: 'products', label: 'Products' },
              { id: 'customers', label: 'Customers' },
              { id: 'operations', label: 'Orders, Payments & Suppliers' },
              { id: 'expenses', label: 'Expenses & Reports' },
              { id: 'ai', label: 'AI Analyst' },
            ] as { id: BiSubTab; label: string }[]
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`px-3 py-1.5 rounded font-label text-label-sm whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                subTab === tab.id
                  ? 'bg-light-primary text-light-on-primary'
                  : 'text-light-on-surface-variant hover:text-light-on-surface hover:bg-light-surface'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-md border border-light-error bg-light-error-container p-4 font-body text-body-sm text-light-on-error-container">
          {errorMsg}
        </div>
      )}

      {loading && !snapshot ? (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-24 rounded-lg border border-light-outline-variant bg-light-surface animate-pulse" />
          ))}
        </div>
      ) : snapshot ? (
        <>
          {/* SUB-TAB 1: OVERVIEW & SALES */}
          {subTab === 'overview' && (
            <div className="space-y-6">
              {/* Primary Financial Distinction Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                {[
                  { label: 'Gross Verified Sales', value: fmtUsd(snapshot.kpis.grossVerifiedSalesUsd), sub: `Today: ${fmtUsd(snapshot.kpis.todayGrossSalesUsd)}`, highlight: false },
                  { label: 'Refunds', value: fmtUsd(snapshot.kpis.refundsUsd), sub: snapshot.payments.refundRatePct !== null ? `${snapshot.payments.refundRatePct}% refund rate` : 'No verified sales yet', highlight: false },
                  { label: 'Settled Net Funds', value: fmtUsd(snapshot.kpis.settledNetFundsUsd), sub: snapshot.environmentMode === 'test' ? 'Test mode funds' : 'Live settled', highlight: true },
                  { label: 'Supplier & Shipping Costs', value: fmtUsd(snapshot.kpis.supplierCostsUsd + snapshot.kpis.shippingCostsUsd), sub: `Ship: ${fmtUsd(snapshot.kpis.shippingCostsUsd)}`, highlight: false },
                  { label: 'Operating Expenses', value: fmtUsd(snapshot.kpis.operatingExpensesUsd), sub: `${snapshot.expenses.records.length} recorded`, highlight: false },
                  { label: 'Estimated Profit', value: fmtUsd(snapshot.kpis.estimatedProfitUsd), sub: 'Net minus costs & expenses', highlight: true },
                ].map((kpi) => (
                  <div
                    key={kpi.label}
                    className={`rounded-lg border p-4 space-y-1 bg-light-surface ${
                      kpi.highlight ? 'border-light-primary' : 'border-light-outline-variant'
                    }`}
                  >
                    <p className="font-label text-label-sm text-light-on-surface-variant">{kpi.label}</p>
                    <p className={`font-headline text-title-lg tabular-nums ${kpi.highlight ? 'text-light-primary' : 'text-light-on-surface'}`}>
                      {kpi.value}
                    </p>
                    <p className="font-body text-body-sm text-light-on-surface-variant">{kpi.sub}</p>
                  </div>
                ))}
              </div>

              {/* Secondary KPI Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
                {[
                  { label: 'Total Orders', value: String(snapshot.kpis.totalOrders) },
                  { label: 'Average Order Value', value: fmtUsd(snapshot.kpis.averageOrderValueUsd) },
                  { label: 'Total Customers', value: String(snapshot.kpis.totalCustomers) },
                  { label: 'Returning Customers', value: `${snapshot.kpis.returningCustomers} (${snapshot.kpis.retentionRatePct}%)` },
                  { label: 'Active Subscriptions', value: String(snapshot.kpis.activeSubscriptions) },
                  { label: 'Digital Sales', value: String(snapshot.kpis.digitalProductSales) },
                  { label: 'Physical Sales', value: String(snapshot.kpis.physicalProductSales) },
                ].map((m) => (
                  <div key={m.label} className="rounded-md border border-light-outline-variant bg-light-surface p-3">
                    <p className="font-label text-label-sm text-light-on-surface-variant">{m.label}</p>
                    <p className="font-mono text-title-md text-light-on-surface tabular-nums mt-0.5">{m.value}</p>
                  </div>
                ))}
              </div>

              {/* Charts Row */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Revenue Trend SVG Chart */}
                <div className="lg:col-span-2 rounded-lg border border-light-outline-variant bg-light-surface p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="font-headline text-title-lg text-light-on-surface">
                        Revenue Trend ({granularity})
                      </h3>
                      <p className="font-body text-body-sm text-light-on-surface-variant">
                        Gross verified sales vs net settled funds (consolidated USD · FX date {snapshot.fxRates.rateDate})
                      </p>
                    </div>
                    <div className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
                      Growth ({snapshot.kpis.growthComparisonLabel}):{' '}
                      <strong className="text-light-primary">
                        {snapshot.kpis.revenueGrowthPct === null
                          ? 'Insufficient prior data'
                          : `${snapshot.kpis.revenueGrowthPct > 0 ? '+' : ''}${snapshot.kpis.revenueGrowthPct}%`}
                      </strong>
                    </div>
                  </div>

                  {snapshot.timeSeries.length === 0 ? (
                    <div className="py-12 text-center border border-dashed border-light-outline-variant rounded-md font-body text-body-sm text-light-on-surface-variant">
                      No verified paid transactions match the selected date, country, and division filters yet.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="h-56 w-full">
                        <svg viewBox="0 0 640 220" className="w-full h-full" role="img" aria-label="Revenue trend chart">
                          {[0, 0.25, 0.5, 0.75, 1].map((pct) => {
                            const y = 185 - pct * 155;
                            return (
                              <g key={pct}>
                                <line x1="56" y1={y} x2="625" y2={y} stroke="#E2E8F0" strokeWidth="1" />
                                <text x="48" y={y + 4} textAnchor="end" fontSize="10" fill="#64748B">
                                  ${Math.round(maxSeriesVal * pct)}
                                </text>
                              </g>
                            );
                          })}
                          {snapshot.timeSeries.map((pt, idx) => {
                            const slot = 560 / Math.max(1, snapshot.timeSeries.length);
                            const barW = Math.max(8, Math.min(28, slot * 0.34));
                            const centerX = 62 + idx * slot + slot / 2;
                            const grossH = Math.max(2, (pt.grossSalesUsd / maxSeriesVal) * 155);
                            const netH = Math.max(2, (pt.netSettledUsd / maxSeriesVal) * 155);
                            const isHover = hoveredPeriod === pt.period;
                            return (
                              <g
                                key={pt.period}
                                onMouseEnter={() => setHoveredPeriod(pt.period)}
                                onMouseLeave={() => setHoveredPeriod(null)}
                                className="cursor-pointer"
                              >
                                <rect
                                  x={centerX - barW - 1}
                                  y={185 - grossH}
                                  width={barW}
                                  height={grossH}
                                  rx="2"
                                  fill={isHover ? '#0047AB' : '#93C5FD'}
                                />
                                <rect
                                  x={centerX + 1}
                                  y={185 - netH}
                                  width={barW}
                                  height={netH}
                                  rx="2"
                                  fill={isHover ? '#003580' : '#0056D2'}
                                />
                                <text x={centerX} y="202" textAnchor="middle" fontSize="9.5" fill="#475569">
                                  {pt.period.slice(-7)}
                                </text>
                              </g>
                            );
                          })}
                        </svg>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 font-body text-body-sm text-light-on-surface-variant">
                        <div className="flex items-center gap-4">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-3 h-3 rounded-xs bg-[#93C5FD] inline-block" /> Gross Verified Sales
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-3 h-3 rounded-xs bg-[#0056D2] inline-block" /> Net Settled Funds
                          </span>
                        </div>
                        {hoveredPoint ? (
                          <span className="font-mono text-mono-sm text-light-primary tabular-nums">
                            {hoveredPoint.period}: Gross {fmtUsd(hoveredPoint.grossSalesUsd)} · Refunds {fmtUsd(hoveredPoint.refundsUsd)} · Net {fmtUsd(hoveredPoint.netSettledUsd)} ({hoveredPoint.ordersCount} orders)
                          </span>
                        ) : (
                          <span>Hover any bar for exact breakdown</span>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Division Comparison */}
                <div className="rounded-lg border border-light-outline-variant bg-light-surface p-5 space-y-4">
                  <h3 className="font-headline text-title-lg text-light-on-surface">
                    Division Comparison
                  </h3>
                  <div className="space-y-4">
                    {snapshot.divisionComparison.map((div) => {
                      const pct = Math.round((div.revenueUsd / maxDivisionRev) * 100);
                      return (
                        <div key={div.division} className="space-y-1.5">
                          <div className="flex items-center justify-between font-body text-body-sm">
                            <span className="font-semibold text-light-on-surface">{div.label}</span>
                            <span className="font-mono text-mono-sm text-light-primary tabular-nums">
                              {fmtUsd(div.revenueUsd)} · {div.ordersCount} orders
                            </span>
                          </div>
                          <div className="h-2.5 w-full rounded bg-light-surface-container-low overflow-hidden">
                            <div
                              className="h-full bg-light-primary rounded"
                              style={{ width: `${div.revenueUsd > 0 ? Math.max(4, pct) : 0}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="pt-3 border-t border-light-outline-variant font-body text-body-sm text-light-on-surface-variant space-y-1">
                    <p>
                      <strong>Data basis:</strong> {snapshot.dataSources.paymentLedgerTransactions} payment records ·{' '}
                      {snapshot.dataSources.physicalFulfilmentOrders} physical orders ·{' '}
                      {snapshot.dataSources.digitalDeliveries} digital deliveries ·{' '}
                      {snapshot.dataSources.subscriptionRecords} subscriptions.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* SUB-TAB 2: INTERNATIONAL MARKETS */}
          {subTab === 'markets' && (
            <div className="rounded-lg border border-light-outline-variant bg-light-surface p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="font-headline text-title-lg text-light-on-surface">
                    International Market Performance
                  </h3>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Original transaction currencies are preserved separately per market. Consolidated USD uses{' '}
                    <strong>{snapshot.fxRates.sourceLabel}</strong> dated <strong>{snapshot.fxRates.rateDate}</strong>.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleExportReport('csv', 'countries')}
                  className="px-3 py-1.5 rounded-md border border-light-primary text-light-primary font-label text-label-sm cursor-pointer"
                >
                  Export Markets CSV
                </button>
              </div>
              <p className="font-body text-body-sm text-light-on-surface-variant bg-light-surface-container-low border border-light-outline-variant rounded-md p-3">
                {snapshot.fxRates.disclaimer}
              </p>
              <div className="overflow-x-auto border border-light-outline-variant rounded-md">
                <table className="w-full text-left font-body text-body-sm">
                  <thead className="bg-light-surface-container-low border-b border-light-outline-variant font-label text-label-sm text-light-on-surface-variant">
                    <tr>
                      <th className="p-3">Market</th>
                      <th className="p-3">FX Rate (per 1 USD)</th>
                      <th className="p-3">Original Currency Totals</th>
                      <th className="p-3 text-right">Orders</th>
                      <th className="p-3 text-right">Failed</th>
                      <th className="p-3 text-right">Customers</th>
                      <th className="p-3 text-right">Consolidated Gross (USD)</th>
                      <th className="p-3 text-right">Refunds (USD)</th>
                      <th className="p-3 text-right">Net (USD)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-light-outline-variant">
                    {snapshot.markets.map((m) => (
                      <tr key={m.countryCode} className="hover:bg-light-surface-container-low">
                        <td className="p-3 font-semibold text-light-on-surface">
                          {m.country} ({m.countryCode})
                        </td>
                        <td className="p-3 font-mono text-mono-sm tabular-nums text-light-on-surface-variant">
                          {m.rateFromUsd.toLocaleString('en-US')} {m.countryCode}
                        </td>
                        <td className="p-3 font-mono text-mono-sm tabular-nums text-light-on-surface">
                          {m.originalCurrencyBreakdown.length === 0
                            ? '—'
                            : m.originalCurrencyBreakdown
                                .map((b) => `${b.currency} ${b.amount.toLocaleString('en-US')}`)
                                .join(' · ')}
                        </td>
                        <td className="p-3 text-right font-mono tabular-nums">{m.ordersCount}</td>
                        <td className="p-3 text-right font-mono tabular-nums text-light-error">{m.failedCount}</td>
                        <td className="p-3 text-right font-mono tabular-nums">{m.customersCount}</td>
                        <td className="p-3 text-right font-mono tabular-nums">{fmtUsd(m.consolidatedGrossUsd)}</td>
                        <td className="p-3 text-right font-mono tabular-nums text-light-on-surface-variant">
                          {fmtUsd(m.consolidatedRefundsUsd)}
                        </td>
                        <td className="p-3 text-right font-mono tabular-nums font-semibold text-light-primary">
                          {fmtUsd(m.consolidatedNetUsd)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SUB-TAB 3: PRODUCTS */}
          {subTab === 'products' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="rounded-lg border border-light-outline-variant bg-light-surface p-5 space-y-3">
                  <h3 className="font-headline text-title-lg text-light-on-surface">
                    Best-Selling Products
                  </h3>
                  {snapshot.productPerformance.bestSelling.length === 0 ? (
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      No verified product sales recorded for the selected filters yet.
                    </p>
                  ) : (
                    <div className="divide-y divide-light-outline-variant font-body text-body-sm">
                      {snapshot.productPerformance.bestSelling.map((p) => (
                        <div key={`${p.division}-${p.id}`} className="py-2.5 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="font-semibold text-light-on-surface truncate">{p.title}</p>
                            <p className="text-light-on-surface-variant capitalize">
                              {p.division} · {p.unitsSold} sold · Est. profit {fmtUsd(p.estimatedProfitUsd)}
                            </p>
                          </div>
                          <span className="font-mono text-mono-sm tabular-nums text-light-primary shrink-0">
                            {fmtUsd(p.revenueUsd)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="rounded-lg border border-light-outline-variant bg-light-surface p-5 space-y-3">
                  <h3 className="font-headline text-title-lg text-light-on-surface">
                    Lowest-Performing / Attention Needed
                  </h3>
                  {snapshot.productPerformance.lowestPerforming.length === 0 ? (
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      No catalogue products found for the selected division.
                    </p>
                  ) : (
                    <div className="divide-y divide-light-outline-variant font-body text-body-sm">
                      {snapshot.productPerformance.lowestPerforming.map((p) => (
                        <div key={`${p.division}-${p.id}`} className="py-2.5 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="font-semibold text-light-on-surface truncate">{p.title}</p>
                            <p className="text-light-on-surface-variant capitalize">
                              {p.division} · {p.availabilityStatus.replace(/_/g, ' ')}
                              {p.stockAvailable !== null ? ` · Stock: ${p.stockAvailable}` : ''}
                            </p>
                          </div>
                          <span className="font-mono text-mono-sm tabular-nums text-light-on-surface-variant shrink-0">
                            {p.unitsSold} sold
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-lg border border-light-outline-variant bg-light-surface p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-headline text-title-lg text-light-on-surface">
                    All Product Revenue, Supplier Cost &amp; Profit ({snapshot.productPerformance.all.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => handleExportReport('csv', 'products')}
                    className="px-3 py-1.5 rounded-md border border-light-primary text-light-primary font-label text-label-sm cursor-pointer"
                  >
                    Export Products CSV
                  </button>
                </div>
                <div className="overflow-x-auto border border-light-outline-variant rounded-md">
                  <table className="w-full text-left font-body text-body-sm">
                    <thead className="bg-light-surface-container-low border-b border-light-outline-variant font-label text-label-sm text-light-on-surface-variant">
                      <tr>
                        <th className="p-3">Product</th>
                        <th className="p-3">Division</th>
                        <th className="p-3 text-right">Units</th>
                        <th className="p-3 text-right">Revenue</th>
                        <th className="p-3 text-right">Supplier Cost</th>
                        <th className="p-3 text-right">Est. Profit</th>
                        <th className="p-3 text-right">Stock</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-light-outline-variant">
                      {snapshot.productPerformance.all.map((p) => (
                        <tr key={`${p.division}-${p.id}`} className="hover:bg-light-surface-container-low">
                          <td className="p-3 font-medium text-light-on-surface">{p.title}</td>
                          <td className="p-3 capitalize text-light-on-surface-variant">{p.division}</td>
                          <td className="p-3 text-right font-mono tabular-nums">{p.unitsSold}</td>
                          <td className="p-3 text-right font-mono tabular-nums">{fmtUsd(p.revenueUsd)}</td>
                          <td className="p-3 text-right font-mono tabular-nums text-light-on-surface-variant">
                            {fmtUsd(p.supplierCostUsd)}
                          </td>
                          <td className="p-3 text-right font-mono tabular-nums font-semibold text-light-primary">
                            {fmtUsd(p.estimatedProfitUsd)}
                          </td>
                          <td className="p-3 text-right font-mono tabular-nums text-light-on-surface-variant">
                            {p.stockAvailable === null ? '—' : p.stockAvailable}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* SUB-TAB 4: CUSTOMERS */}
          {subTab === 'customers' && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-lg border border-light-outline-variant bg-light-surface p-4">
                  <p className="font-label text-label-sm text-light-on-surface-variant">Active Buyers</p>
                  <p className="font-headline text-headline-sm tabular-nums text-light-on-surface">{snapshot.customers.totalBuyers}</p>
                </div>
                <div className="rounded-lg border border-light-outline-variant bg-light-surface p-4">
                  <p className="font-label text-label-sm text-light-on-surface-variant">Returning Customers</p>
                  <p className="font-headline text-headline-sm tabular-nums text-light-primary">{snapshot.customers.returningBuyers}</p>
                </div>
                <div className="rounded-lg border border-light-outline-variant bg-light-surface p-4">
                  <p className="font-label text-label-sm text-light-on-surface-variant">Retention Rate</p>
                  <p className="font-headline text-headline-sm tabular-nums text-light-on-surface">{snapshot.customers.retentionRatePct}%</p>
                </div>
                <div className="rounded-lg border border-light-outline-variant bg-light-surface p-4">
                  <p className="font-label text-label-sm text-light-on-surface-variant">Purchase Frequency</p>
                  <p className="font-headline text-headline-sm tabular-nums text-light-on-surface">{snapshot.customers.avgPurchaseFrequency}x</p>
                </div>
              </div>

              <div className="rounded-lg border border-light-outline-variant bg-light-surface p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-headline text-title-lg text-light-on-surface">
                      Customer Activity &amp; Privacy Controls
                    </h3>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      Customer emails and names are masked by default. Unmasking is audited server-side.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowPii((v) => !v)}
                      className="px-3 py-1.5 rounded-md border border-light-outline-variant font-label text-label-sm text-light-on-surface cursor-pointer"
                    >
                      {showPii ? 'Mask Customer PII' : 'Reveal Authorized PII'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExportReport('csv', 'customers')}
                      className="px-3 py-1.5 rounded-md border border-light-primary text-light-primary font-label text-label-sm cursor-pointer"
                    >
                      Export Customers CSV
                    </button>
                  </div>
                </div>
                {snapshot.customers.rows.length === 0 ? (
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    No verified customer orders match the selected filters yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto border border-light-outline-variant rounded-md">
                    <table className="w-full text-left font-body text-body-sm">
                      <thead className="bg-light-surface-container-low border-b border-light-outline-variant font-label text-label-sm text-light-on-surface-variant">
                        <tr>
                          <th className="p-3">Customer</th>
                          <th className="p-3">Email</th>
                          <th className="p-3">Country</th>
                          <th className="p-3 text-right">Orders</th>
                          <th className="p-3 text-right">Total Spent (USD)</th>
                          <th className="p-3">Last Order</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-light-outline-variant">
                        {snapshot.customers.rows.map((c, idx) => (
                          <tr key={`${c.email}-${idx}`}>
                            <td className="p-3 font-medium text-light-on-surface">{c.customerLabel}</td>
                            <td className="p-3 font-mono text-mono-sm text-light-on-surface-variant">{c.email}</td>
                            <td className="p-3">{c.country}</td>
                            <td className="p-3 text-right font-mono tabular-nums">{c.ordersCount}</td>
                            <td className="p-3 text-right font-mono tabular-nums font-semibold text-light-primary">
                              {fmtUsd(c.spentUsd)}
                            </td>
                            <td className="p-3 font-mono text-mono-sm text-light-on-surface-variant">
                              {c.lastOrderAt.slice(0, 10)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* SUB-TAB 5: ORDERS, PAYMENTS & SUPPLIERS */}
          {subTab === 'operations' && (
            <div className="space-y-6">
              {/* Order & Fulfilment Pipeline */}
              <div className="rounded-lg border border-light-outline-variant bg-light-surface p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-headline text-title-lg text-light-on-surface">
                    Order &amp; Fulfilment Pipeline
                  </h3>
                  <span className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
                    Avg Fulfilment Time:{' '}
                    <strong>
                      {snapshot.orderFulfilment.avgFulfilmentTimeHours === null
                        ? 'Insufficient delivered timestamps'
                        : `${snapshot.orderFulfilment.avgFulfilmentTimeHours} hrs (n=${snapshot.orderFulfilment.avgFulfilmentSampleSize})`}
                    </strong>
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
                  {[
                    { label: 'Pending', val: snapshot.orderFulfilment.pending },
                    { label: 'Processing', val: snapshot.orderFulfilment.processing },
                    { label: 'Shipped', val: snapshot.orderFulfilment.shipped },
                    { label: 'Delivered', val: snapshot.orderFulfilment.delivered },
                    { label: 'Delayed', val: snapshot.orderFulfilment.delayedOrders },
                    { label: 'Cancelled', val: snapshot.orderFulfilment.cancelled },
                    { label: 'Failed', val: snapshot.orderFulfilment.failedFulfilments },
                    { label: 'Returns', val: snapshot.orderFulfilment.returnRequests },
                  ].map((s) => (
                    <div key={s.label} className="rounded-md border border-light-outline-variant bg-light-surface-container-low p-3">
                      <p className="font-label text-label-sm text-light-on-surface-variant">{s.label}</p>
                      <p className="font-headline text-title-lg tabular-nums text-light-on-surface">{s.val}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Payment Gateway & Supplier Analytics */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="rounded-lg border border-light-outline-variant bg-light-surface p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-headline text-title-lg text-light-on-surface">
                      Payment Gateway Performance
                    </h3>
                    <span className="font-mono text-mono-sm text-light-primary tabular-nums">
                      Success: {snapshot.payments.paymentSuccessRatePct === null ? 'N/A' : `${snapshot.payments.paymentSuccessRatePct}%`}
                    </span>
                  </div>
                  <div className="overflow-x-auto border border-light-outline-variant rounded-md">
                    <table className="w-full text-left font-body text-body-sm">
                      <thead className="bg-light-surface-container-low border-b border-light-outline-variant font-label text-label-sm text-light-on-surface-variant">
                        <tr>
                          <th className="p-2.5">Gateway</th>
                          <th className="p-2.5 text-right">OK</th>
                          <th className="p-2.5 text-right">Fail</th>
                          <th className="p-2.5 text-right">Rate</th>
                          <th className="p-2.5 text-right">Vol (USD)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-light-outline-variant">
                        {snapshot.payments.gateways.map((g) => (
                          <tr key={g.providerId}>
                            <td className="p-2.5 font-medium">{g.providerName}</td>
                            <td className="p-2.5 text-right font-mono tabular-nums">{g.succeeded}</td>
                            <td className="p-2.5 text-right font-mono tabular-nums text-light-error">{g.failed}</td>
                            <td className="p-2.5 text-right font-mono tabular-nums">
                              {g.successRatePct === null ? '—' : `${g.successRatePct}%`}
                            </td>
                            <td className="p-2.5 text-right font-mono tabular-nums font-semibold">{fmtUsd(g.volumeUsd)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="rounded-lg border border-light-outline-variant bg-light-surface p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-headline text-title-lg text-light-on-surface">
                      Supplier Fulfilment &amp; API Health
                    </h3>
                    <span className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
                      API Errors: {snapshot.suppliers.totalApiErrors} · Delays: {snapshot.suppliers.delayedOrdersCount}
                    </span>
                  </div>
                  <div className="overflow-x-auto border border-light-outline-variant rounded-md">
                    <table className="w-full text-left font-body text-body-sm">
                      <thead className="bg-light-surface-container-low border-b border-light-outline-variant font-label text-label-sm text-light-on-surface-variant">
                        <tr>
                          <th className="p-2.5">Supplier</th>
                          <th className="p-2.5">Domain</th>
                          <th className="p-2.5 text-right">Orders</th>
                          <th className="p-2.5 text-right">Failed</th>
                          <th className="p-2.5 text-right">Errors</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-light-outline-variant">
                        {snapshot.suppliers.items.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="p-3 text-light-on-surface-variant">
                              No supplier fulfilment records yet.
                            </td>
                          </tr>
                        ) : (
                          snapshot.suppliers.items.map((s) => (
                            <tr key={`${s.domain}-${s.supplierId}`}>
                              <td className="p-2.5 font-medium">{s.supplierName}</td>
                              <td className="p-2.5 capitalize text-light-on-surface-variant">{s.domain}</td>
                              <td className="p-2.5 text-right font-mono tabular-nums">{s.ordersTotal}</td>
                              <td className="p-2.5 text-right font-mono tabular-nums text-light-error">{s.failed}</td>
                              <td className="p-2.5 text-right font-mono tabular-nums">{s.apiErrors}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* SUB-TAB 6: EXPENSES & REPORTS */}
          {subTab === 'expenses' && (
            <div className="space-y-6">
              {/* Record Operating Expense */}
              <div className="rounded-lg border border-light-outline-variant bg-light-surface p-5 space-y-4">
                <div>
                  <h3 className="font-headline text-title-lg text-light-on-surface">
                    Operating Expenses ({fmtUsd(snapshot.expenses.totalUsd)})
                  </h3>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Record real operating costs so Estimated Profit reflects verified net revenue minus supplier, shipping, and business overhead.
                  </p>
                </div>
                <form onSubmit={handleRecordExpense} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
                  <input
                    type="text"
                    required
                    value={expTitle}
                    onChange={(e) => setExpTitle(e.target.value)}
                    placeholder="Expense title *"
                    aria-label="Expense title"
                    className="rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                  />
                  <select
                    value={expCategory}
                    onChange={(e) => setExpCategory(e.target.value)}
                    aria-label="Expense category"
                    className="rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                  >
                    <option value="marketing">Marketing</option>
                    <option value="hosting">Hosting / Cloud</option>
                    <option value="logistics">Logistics</option>
                    <option value="payroll">Payroll</option>
                    <option value="payment_fees">Payment Fees</option>
                    <option value="software">Software</option>
                    <option value="other">Other</option>
                  </select>
                  <input
                    type="number"
                    required
                    step="0.01"
                    min="0.01"
                    value={expAmount}
                    onChange={(e) => setExpAmount(e.target.value)}
                    placeholder="Amount *"
                    aria-label="Expense amount"
                    className="rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                  />
                  <select
                    value={expCurrency}
                    onChange={(e) => setExpCurrency(e.target.value as CurrencyCode)}
                    aria-label="Expense currency"
                    className="rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                  >
                    <option value="USD">USD</option>
                    <option value="NGN">NGN</option>
                    <option value="GBP">GBP</option>
                  </select>
                  <input
                    type="date"
                    required
                    value={expDate}
                    onChange={(e) => setExpDate(e.target.value)}
                    aria-label="Expense date"
                    className="rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                  />
                  <button
                    type="submit"
                    disabled={savingExp}
                    className="px-4 py-2 rounded-md bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
                  >
                    {savingExp ? 'Saving...' : 'Record Expense'}
                  </button>
                </form>

                {snapshot.expenses.records.length === 0 ? (
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    No operating expenses recorded yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto border border-light-outline-variant rounded-md">
                    <table className="w-full text-left font-body text-body-sm">
                      <thead className="bg-light-surface-container-low border-b border-light-outline-variant font-label text-label-sm text-light-on-surface-variant">
                        <tr>
                          <th className="p-2.5">Date</th>
                          <th className="p-2.5">Title</th>
                          <th className="p-2.5">Category</th>
                          <th className="p-2.5 text-right">Original</th>
                          <th className="p-2.5 text-right">USD Eq.</th>
                          <th className="p-2.5 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-light-outline-variant">
                        {snapshot.expenses.records.map((exp) => (
                          <tr key={exp.id}>
                            <td className="p-2.5 font-mono text-mono-sm">{exp.incurredDate}</td>
                            <td className="p-2.5 font-medium">{exp.title}</td>
                            <td className="p-2.5 capitalize text-light-on-surface-variant">{exp.category.replace(/_/g, ' ')}</td>
                            <td className="p-2.5 text-right font-mono tabular-nums">
                              {exp.originalCurrency} {exp.originalAmount.toLocaleString('en-US')}
                            </td>
                            <td className="p-2.5 text-right font-mono tabular-nums font-semibold">{fmtUsd(exp.amountUsd)}</td>
                            <td className="p-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => handleDeleteExpense(exp.id)}
                                className="text-light-error hover:underline font-label text-label-sm cursor-pointer"
                              >
                                Delete
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Report Export Center */}
              <div className="rounded-lg border border-light-outline-variant bg-light-surface p-5 space-y-4">
                <div>
                  <h3 className="font-headline text-title-lg text-light-on-surface">
                    Report Center (CSV &amp; PDF)
                  </h3>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Every export applies Super Admin authorization checks, respects active date/country/division filters, and generates real CSV or binary PDF files.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {REPORT_OPTIONS.map((r) => (
                    <div
                      key={r.id}
                      className="rounded-md border border-light-outline-variant bg-light-surface-container-low p-3 flex flex-col justify-between gap-3"
                    >
                      <span className="font-label text-label-md text-light-on-surface">{r.label}</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleExportReport('csv', r.id)}
                          disabled={exportingFormat !== null}
                          className="flex-1 px-2.5 py-1.5 rounded border border-light-primary text-light-primary bg-light-surface font-label text-label-sm cursor-pointer disabled:opacity-50"
                        >
                          CSV
                        </button>
                        <button
                          type="button"
                          onClick={() => handleExportReport('pdf', r.id)}
                          disabled={exportingFormat !== null}
                          className="flex-1 px-2.5 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
                        >
                          PDF
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* SUB-TAB 7: GROUNDED AI BUSINESS INTELLIGENCE */}
          {subTab === 'ai' && (
            <div className="rounded-lg border border-light-outline-variant bg-light-surface p-5 space-y-4">
              <div>
                <h3 className="font-headline text-title-lg text-light-on-surface">
                  AI Business Intelligence Analyst
                </h3>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Connected securely to Gemini on the server using only retrieved database metrics (customer PII stripped). AI never fabricates numbers or executes financial or admin actions.
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                {AI_QUICK_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={aiLoading}
                    onClick={() => handleAskAi(prompt)}
                    className="px-3 py-1.5 rounded-md border border-light-outline-variant bg-light-surface-container-low hover:border-light-primary font-body text-body-sm text-light-on-surface cursor-pointer disabled:opacity-50"
                  >
                    {prompt}
                  </button>
                ))}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleAskAi();
                }}
                className="flex flex-col sm:flex-row gap-2"
              >
                <input
                  type="text"
                  value={aiQuestion}
                  onChange={(e) => setAiQuestion(e.target.value)}
                  placeholder="Ask about sales, product profit, markets, supplier failures, or payment trends..."
                  aria-label="Ask AI Business Intelligence"
                  className="flex-1 rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                />
                <button
                  type="submit"
                  disabled={aiLoading}
                  className="px-5 py-2 rounded-md bg-light-primary text-light-on-primary font-label text-label-sm whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  {aiLoading ? 'Analyzing...' : 'Ask Analyst'}
                </button>
              </form>

              {aiError && (
                <div className="rounded-md border border-light-error bg-light-error-container p-3 font-body text-body-sm text-light-on-error-container">
                  {aiError}
                </div>
              )}

              {aiHistory.length === 0 ? (
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Select a prompt above or enter a question to analyze live verified records.
                </p>
              ) : (
                <div className="space-y-4">
                  {aiHistory.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-md border border-light-outline-variant bg-light-surface-container-low p-4 space-y-2"
                    >
                      <p className="font-semibold text-light-on-surface font-body text-body-md">
                        {item.question}
                      </p>
                      <div className="font-body text-body-sm text-light-on-surface whitespace-pre-wrap leading-relaxed">
                        {item.answer}
                      </div>
                      <p className="font-mono text-mono-sm text-light-on-surface-variant pt-1 border-t border-light-outline-variant">
                        {item.model} · {item.fxNote} · Retrieved {new Date(item.generatedAt).toLocaleString()}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}
