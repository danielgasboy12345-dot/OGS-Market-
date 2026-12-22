import { useCallback, useEffect, useState } from 'react';

type MarketCode = 'NG' | 'UK' | 'US';

interface MarketConfig {
  code: MarketCode;
  countryName: string;
  currencyCode: string;
  currencySymbol: string;
  lifecycleStatus: 'draft' | 'configuration' | 'sandbox_ready' | 'paused' | 'fully_operational';
  activeForBrowsing: boolean;
  activeForSandboxCheckout: boolean;
  supportedCategories: string[];
  allowedCheckoutCurrencies: string[];
  settlementCurrency: string;
  enabledPaymentProviders: string[];
  supportedSupplierIds: string[];
  regionalRestrictions: string[];
  marketPromotions: string[];
  support: {
    supportEmail: string;
    supportHours: string;
    phoneCountryCode: string;
  };
  tax: {
    taxName: string;
    ratePercent: number;
    pricingMode: 'exclusive' | 'inclusive';
    registrationNumberLabel: string;
    registrationNumber?: string;
    rateVerifiedByProfessional: boolean;
    verifiedBy?: string;
    complianceNote: string;
    requiresLegalReview: boolean;
  };
}

interface MarketRow {
  config: MarketConfig;
  readiness: {
    canGoFullyOperational: boolean;
    sandboxReady: boolean;
    blockers: string[];
    verifiedChecks: string[];
    livePaymentProvidersCount: number;
    sandboxPaymentProvidersCount: number;
    verifiedShippingZonesCount: number;
  };
}

interface InternationalOverview {
  markets: MarketRow[];
  shippingZones: Array<{
    id: string;
    name: string;
    marketCodes: MarketCode[];
    supplierName: string;
    coverageStatus: string;
    trackingSupported: boolean;
    baseChargeUsd: number | null;
    rateSource: string;
    estimatedWindowLabel: string | null;
    restrictions: string[];
    returnShippingRule: string;
  }>;
  productRules: Array<{
    productId: string;
    productTitle: string;
    division: string;
    blockedMarkets: MarketCode[];
    regionalPriceOverridesUsd: Record<string, number>;
    restrictionReason?: string;
  }>;
  providers: Array<{
    id: string;
    name: string;
    status: string;
    eligibleCountries: string[];
    supportedTransactionCurrencies: string[];
    settlementCurrencies: string[];
    credentialsConfigured: boolean;
    liveModeAllowed: boolean;
  }>;
  fx: {
    source: string;
    sourceLabel: string;
    verifiedLive: boolean;
    rateDate: string;
    disclaimer: string;
    ratesFromUsd: Record<string, number>;
  };
  fxAuditHistory: Array<{
    id: string;
    sourceLabel: string;
    verifiedLive: boolean;
    rateDate: string;
    recordedAt: string;
    actor: string;
    ratesFromUsd: Record<string, number>;
  }>;
  analytics: {
    fxBasis: {
      sourceLabel: string;
      verifiedLive: boolean;
      rateDate: string;
      disclaimer: string;
    };
    totalVerifiedTransactions: number;
    byCountry: Array<{
      marketCode: MarketCode;
      countryName: string;
      ordersCount: number;
      refundedCount: number;
      originalCurrencyTotals: Record<string, number>;
      consolidatedUsdEstimate: number;
    }>;
    byCurrency: Array<{
      currency: string;
      transactionCount: number;
      originalTotal: number;
    }>;
    byProvider: Array<{
      provider: string;
      transactionCount: number;
      consolidatedUsdEstimate: number;
    }>;
  };
}

const ALL_MARKETS: MarketCode[] = ['NG', 'UK', 'US'];

export function AdminInternationalCentre({
  adminFetch,
  onToast,
}: {
  adminFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onToast: (msg: string) => void;
}) {
  const [data, setData] = useState<InternationalOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedCode, setSelectedCode] = useState<MarketCode>('NG');
  const [saving, setSaving] = useState(false);
  const [taxRateDraft, setTaxRateDraft] = useState('0');
  const [taxModeDraft, setTaxModeDraft] = useState<'exclusive' | 'inclusive'>('exclusive');
  const [taxRegDraft, setTaxRegDraft] = useState('');
  const [taxVerifiedDraft, setTaxVerifiedDraft] = useState(false);
  const [statusError, setStatusError] = useState('');

  const [ruleProductId, setRuleProductId] = useState('');
  const [ruleTitle, setRuleTitle] = useState('');
  const [ruleDivision, setRuleDivision] = useState<'physical' | 'digital' | 'subscription'>('physical');
  const [ruleBlocked, setRuleBlocked] = useState<MarketCode[]>([]);
  const [ruleReason, setRuleReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminFetch('/api/admin/international/overview');
      const json = (await res.json()) as { ok?: boolean } & InternationalOverview;
      if (res.ok && json.ok) {
        setData(json);
      } else {
        onToast('Unable to load international markets overview.');
      }
    } catch {
      onToast('Network error loading international markets.');
    } finally {
      setLoading(false);
    }
  }, [adminFetch, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  const activeRow = data?.markets.find((m) => m.config.code === selectedCode) || null;

  useEffect(() => {
    if (!activeRow) return;
    setTaxRateDraft(String(activeRow.config.tax.ratePercent));
    setTaxModeDraft(activeRow.config.tax.pricingMode);
    setTaxRegDraft(activeRow.config.tax.registrationNumber || '');
    setTaxVerifiedDraft(activeRow.config.tax.rateVerifiedByProfessional);
    setStatusError('');
  }, [activeRow]);

  async function handleStatusChange(nextStatus: MarketConfig['lifecycleStatus']) {
    if (!activeRow) return;
    setSaving(true);
    setStatusError('');
    try {
      const res = await adminFetch(`/api/admin/international/markets/${selectedCode}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lifecycleStatus: nextStatus }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; blockers?: string[] };
      if (!res.ok || !json.ok) {
        setStatusError(
          json.blockers?.length
            ? `${json.error} Blockers: ${json.blockers.join(' • ')}`
            : json.error || 'Could not update market status.',
        );
        return;
      }
      onToast(`${activeRow.config.countryName} status updated to ${nextStatus.replace('_', ' ')}`);
      load();
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleBrowsing() {
    if (!activeRow) return;
    setSaving(true);
    try {
      const res = await adminFetch(`/api/admin/international/markets/${selectedCode}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activeForBrowsing: !activeRow.config.activeForBrowsing }),
      });
      if (res.ok) {
        onToast(`${activeRow.config.countryName} browsing ${!activeRow.config.activeForBrowsing ? 'enabled' : 'paused'}`);
        load();
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveTax(e: React.FormEvent) {
    e.preventDefault();
    if (!activeRow) return;
    setSaving(true);
    try {
      const res = await adminFetch(`/api/admin/international/markets/${selectedCode}/tax`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ratePercent: Number(taxRateDraft),
          pricingMode: taxModeDraft,
          registrationNumber: taxRegDraft,
          rateVerifiedByProfessional: taxVerifiedDraft,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        onToast(json.error || 'Failed to update tax config.');
        return;
      }
      onToast(`${activeRow.config.countryName} tax settings saved`);
      load();
    } finally {
      setSaving(false);
    }
  }

  async function handleRefreshFx() {
    setSaving(true);
    try {
      const res = await adminFetch('/api/admin/international/fx/refresh', { method: 'POST' });
      const json = (await res.json()) as { ok?: boolean; fx?: { sourceLabel: string; verifiedLive: boolean } };
      if (res.ok && json.ok) {
        onToast(`FX refreshed (${json.fx?.verifiedLive ? 'Live' : 'Fallback'}): ${json.fx?.sourceLabel}`);
        load();
      } else {
        onToast('FX refresh failed.');
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveProductRule(e: React.FormEvent) {
    e.preventDefault();
    if (!ruleProductId.trim()) return;
    setSaving(true);
    try {
      const res = await adminFetch(`/api/admin/international/product-rules/${encodeURIComponent(ruleProductId.trim())}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productTitle: ruleTitle.trim() || ruleProductId.trim(),
          division: ruleDivision,
          blockedMarkets: ruleBlocked,
          restrictionReason: ruleReason.trim() || undefined,
          supplierCoverageMarkets: ALL_MARKETS.filter((c) => !ruleBlocked.includes(c)),
        }),
      });
      if (res.ok) {
        onToast('Regional product rule saved');
        setRuleProductId('');
        setRuleTitle('');
        setRuleBlocked([]);
        setRuleReason('');
        load();
      } else {
        onToast('Could not save product rule.');
      }
    } finally {
      setSaving(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="rounded-xl border border-light-outline-variant bg-light-surface p-6 font-body text-body-sm text-light-on-surface-variant">
        Loading international markets &amp; currency governance…
      </div>
    );
  }

  if (!data) {
    return (
      <div className="rounded-xl border border-light-outline-variant bg-light-surface p-6 font-body text-body-sm text-error">
        International markets overview could not be loaded.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-headline text-headline-sm text-light-on-surface">
            International Markets &amp; Multi-Country Operations
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Manage NG, UK, US, CA, and GH activation gates, payment routing, shipping zones, tax settings, and FX audit history.
            No market can become fully operational until live payment, shipping, FX, and tax checks are verified.
          </p>
        </div>
        <button
          type="button"
          onClick={handleRefreshFx}
          disabled={saving}
          className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
        >
          Refresh FX Rates
        </button>
      </div>

      {/* 3 Markets Readiness Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {data.markets.map(({ config, readiness }) => {
          const isSelected = config.code === selectedCode;
          return (
            <button
              key={config.code}
              type="button"
              onClick={() => setSelectedCode(config.code)}
              className={`text-left rounded-xl border p-4 transition-colors cursor-pointer ${
                isSelected
                  ? 'border-light-primary bg-light-primary-container/20'
                  : 'border-light-outline-variant bg-light-surface hover:border-light-primary'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-title text-title-sm text-light-on-surface">{config.countryName}</span>
                <span className="font-mono text-label-xs text-light-primary">{config.currencyCode}</span>
              </div>
              <p className="mt-1 font-body text-body-xs text-light-on-surface-variant">
                Status: <strong className="text-light-on-surface">{config.lifecycleStatus.replace('_', ' ')}</strong>
              </p>
              <p className="mt-1 font-body text-body-xs text-light-on-surface-variant">
                Live Gateways: {readiness.livePaymentProvidersCount} • Sandbox: {readiness.sandboxPaymentProvidersCount}
              </p>
              <p className={`mt-1 font-label text-label-xs ${readiness.canGoFullyOperational ? 'text-success' : 'text-warning'}`}>
                {readiness.canGoFullyOperational ? 'Live Ready' : `${readiness.blockers.length} Blocker(s)`}
              </p>
            </button>
          );
        })}
      </div>

      {/* Selected Market Inspector */}
      {activeRow && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-light-outline-variant pb-3">
              <div>
                <h3 className="font-title text-title-md text-light-on-surface">
                  {activeRow.config.countryName} ({activeRow.config.code}) — {activeRow.config.currencySymbol} {activeRow.config.currencyCode}
                </h3>
                <p className="font-body text-body-xs text-light-on-surface-variant">
                  Checkout: {activeRow.config.allowedCheckoutCurrencies.join(', ')} • Settlement: {activeRow.config.settlementCurrency} • Dial: {activeRow.config.support.phoneCountryCode}
                </p>
              </div>
              <button
                type="button"
                onClick={handleToggleBrowsing}
                disabled={saving}
                className="px-3 py-1.5 rounded border border-light-outline-variant font-label text-label-xs cursor-pointer"
              >
                {activeRow.config.activeForBrowsing ? 'Pause Market' : 'Resume Browsing'}
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              {(['configuration', 'sandbox_ready', 'paused', 'fully_operational'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  disabled={saving}
                  onClick={() => handleStatusChange(st)}
                  className={`px-3 py-1.5 rounded font-label text-label-xs border cursor-pointer ${
                    activeRow.config.lifecycleStatus === st
                      ? 'bg-light-primary text-light-on-primary border-light-primary'
                      : 'border-light-outline-variant text-light-on-surface-variant hover:border-light-primary'
                  }`}
                >
                  Set {st.replace('_', ' ')}
                </button>
              ))}
            </div>
            {statusError && (
              <p role="alert" className="rounded bg-light-error-container p-3 font-body text-body-xs text-light-on-error-container">
                {statusError}
              </p>
            )}

            <div className="space-y-1.5">
              <p className="font-label text-label-xs text-light-on-surface">Operational Verification Blockers</p>
              <ul className="list-disc pl-5 space-y-1 font-body text-body-xs text-light-on-surface-variant">
                {activeRow.readiness.blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-light-outline-variant font-body text-body-xs">
              <div>
                <p className="font-label text-label-xs text-light-on-surface">Configured Providers</p>
                <p className="text-light-on-surface-variant">{activeRow.config.enabledPaymentProviders.join(', ') || 'None'}</p>
              </div>
              <div>
                <p className="font-label text-label-xs text-light-on-surface">Market Promotions</p>
                <p className="text-light-on-surface-variant">{activeRow.config.marketPromotions.join(', ') || 'None'}</p>
              </div>
              <div>
                <p className="font-label text-label-xs text-light-on-surface">Support Desk</p>
                <p className="text-light-on-surface-variant">{activeRow.config.support.supportEmail} • {activeRow.config.support.supportHours}</p>
              </div>
              <div>
                <p className="font-label text-label-xs text-light-on-surface">Regional Restrictions</p>
                <p className="text-light-on-surface-variant">{activeRow.config.regionalRestrictions.join('; ') || 'None'}</p>
              </div>
            </div>
          </div>

          {/* Tax & Compliance Card */}
          <form onSubmit={handleSaveTax} className="lg:col-span-5 rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-3">
            <h3 className="font-title text-title-md text-light-on-surface">
              {activeRow.config.tax.taxName} Configuration
            </h3>
            <p className="rounded bg-warning-container/40 border border-warning/40 p-2.5 font-body text-body-xs text-light-on-surface">
              {activeRow.config.tax.complianceNote}
            </p>
            <div className="grid grid-cols-2 gap-3">
              <label className="font-label text-label-xs space-y-1">
                <span>Rate (%)</span>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  max={50}
                  value={taxRateDraft}
                  onChange={(e) => setTaxRateDraft(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-2.5 py-1.5 font-mono text-body-sm"
                />
              </label>
              <label className="font-label text-label-xs space-y-1">
                <span>Pricing Mode</span>
                <select
                  value={taxModeDraft}
                  onChange={(e) => setTaxModeDraft(e.target.value as 'exclusive' | 'inclusive')}
                  className="w-full rounded border border-light-outline-variant px-2.5 py-1.5 font-body text-body-sm bg-light-surface"
                >
                  <option value="exclusive">Tax-Exclusive</option>
                  <option value="inclusive">Tax-Inclusive</option>
                </select>
              </label>
            </div>
            <label className="block font-label text-label-xs space-y-1">
              <span>{activeRow.config.tax.registrationNumberLabel}</span>
              <input
                type="text"
                value={taxRegDraft}
                onChange={(e) => setTaxRegDraft(e.target.value)}
                placeholder="Pending registration"
                className="w-full rounded border border-light-outline-variant px-2.5 py-1.5 font-body text-body-sm"
              />
            </label>
            <label className="flex items-center gap-2 font-body text-body-xs cursor-pointer">
              <input
                type="checkbox"
                checked={taxVerifiedDraft}
                onChange={(e) => setTaxVerifiedDraft(e.target.checked)}
              />
              Confirmed by a qualified tax or legal professional
            </label>
            <button
              type="submit"
              disabled={saving}
              className="w-full py-2 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
            >
              Save Tax Settings
            </button>
          </form>
        </div>
      )}

      {/* FX Feed & Audit History */}
      <div className="rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-title text-title-md text-light-on-surface">
              Exchange-Rate Source &amp; Conversion Audit
            </h3>
            <p className="font-body text-body-xs text-light-on-surface-variant">
              Source: {data.fx.sourceLabel} • Date: {data.fx.rateDate} • Live Feed: {data.fx.verifiedLive ? 'Verified Live' : 'Offline/Fallback Reference'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2 font-mono text-body-xs">
            {Object.entries(data.fx.ratesFromUsd).map(([k, v]) => (
              <span key={k} className="px-2 py-1 rounded bg-light-surface-container-low border border-light-outline-variant">
                1 USD = {v} {k}
              </span>
            ))}
          </div>
        </div>
        {data.fxAuditHistory.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left font-body text-body-xs">
              <thead className="border-b border-light-outline-variant text-light-on-surface-variant">
                <tr>
                  <th className="py-1.5 pr-3">Recorded</th>
                  <th className="py-1.5 pr-3">Source</th>
                  <th className="py-1.5 pr-3">Live</th>
                  <th className="py-1.5 pr-3">NGN / GBP / USD</th>
                  <th className="py-1.5">Actor</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant">
                {data.fxAuditHistory.slice(0, 6).map((h) => (
                  <tr key={h.id}>
                    <td className="py-1.5 pr-3 font-mono">{h.recordedAt.slice(0, 19).replace('T', ' ')}</td>
                    <td className="py-1.5 pr-3">{h.sourceLabel}</td>
                    <td className="py-1.5 pr-3">{h.verifiedLive ? 'Yes' : 'Fallback'}</td>
                    <td className="py-1.5 pr-3 font-mono">
                      {h.ratesFromUsd.NGN} / {h.ratesFromUsd.GBP} / 1.00
                    </td>
                    <td className="py-1.5">{h.actor}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Shipping Zones & Regional Product Restrictions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-3">
          <h3 className="font-title text-title-md text-light-on-surface">Shipping Zones &amp; Supplier Coverage</h3>
          <div className="space-y-2.5">
            {data.shippingZones.map((z) => (
              <div key={z.id} className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-3 space-y-1 font-body text-body-xs">
                <div className="flex justify-between gap-2">
                  <strong className="text-light-on-surface">{z.name}</strong>
                  <span className="font-mono text-light-primary">{z.marketCodes.join(', ')}</span>
                </div>
                <p className="text-light-on-surface-variant">
                  Supplier: {z.supplierName} • Coverage: {z.coverageStatus} • Rate: {z.baseChargeUsd !== null ? `$${z.baseChargeUsd}` : 'Awaiting live carrier quote'}
                </p>
                <p className="text-light-on-surface-variant">Returns: {z.returnShippingRule}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-3">
          <h3 className="font-title text-title-md text-light-on-surface">Regional Product Availability Rules</h3>
          <div className="space-y-2">
            {data.productRules.map((r) => (
              <div key={r.productId} className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-2.5 font-body text-body-xs">
                <div className="flex justify-between gap-2">
                  <strong>{r.productTitle}</strong>
                  <span className="font-mono text-error">Blocked: {r.blockedMarkets.join(', ') || 'None'}</span>
                </div>
                {r.restrictionReason && <p className="text-light-on-surface-variant">{r.restrictionReason}</p>}
              </div>
            ))}
          </div>
          <form onSubmit={handleSaveProductRule} className="pt-3 border-t border-light-outline-variant space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                required
                placeholder="Product ID"
                value={ruleProductId}
                onChange={(e) => setRuleProductId(e.target.value)}
                className="rounded border border-light-outline-variant px-2.5 py-1.5 font-body text-body-xs"
              />
              <select
                value={ruleDivision}
                onChange={(e) => setRuleDivision(e.target.value as 'physical' | 'digital' | 'subscription')}
                className="rounded border border-light-outline-variant px-2.5 py-1.5 font-body text-body-xs bg-light-surface"
              >
                <option value="physical">Physical</option>
                <option value="digital">Digital</option>
                <option value="subscription">Subscription</option>
              </select>
            </div>
            <input
              type="text"
              placeholder="Product title"
              value={ruleTitle}
              onChange={(e) => setRuleTitle(e.target.value)}
              className="w-full rounded border border-light-outline-variant px-2.5 py-1.5 font-body text-body-xs"
            />
            <div className="flex flex-wrap gap-2 items-center font-body text-body-xs">
              <span>Block in:</span>
              {ALL_MARKETS.map((m) => (
                <label key={m} className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={ruleBlocked.includes(m)}
                    onChange={(e) =>
                      setRuleBlocked((prev) =>
                        e.target.checked ? [...prev, m] : prev.filter((x) => x !== m),
                      )
                    }
                  />
                  {m}
                </label>
              ))}
            </div>
            <input
              type="text"
              placeholder="Restriction reason shown to shoppers"
              value={ruleReason}
              onChange={(e) => setRuleReason(e.target.value)}
              className="w-full rounded border border-light-outline-variant px-2.5 py-1.5 font-body text-body-xs"
            />
            <button
              type="submit"
              disabled={saving}
              className="px-3.5 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer"
            >
              Save Rule
            </button>
          </form>
        </div>
      </div>

      {/* Multi-Currency International Analytics */}
      <div className="rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-3">
        <div>
          <h3 className="font-title text-title-md text-light-on-surface">
            International Analytics (Original Currencies Preserved)
          </h3>
          <p className="font-body text-body-xs text-light-on-surface-variant">
            {data.analytics.fxBasis.disclaimer} FX Basis: {data.analytics.fxBasis.sourceLabel} ({data.analytics.fxBasis.rateDate}).
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left font-body text-body-xs">
            <thead className="border-b border-light-outline-variant text-light-on-surface-variant">
              <tr>
                <th className="py-1.5 pr-3">Market</th>
                <th className="py-1.5 pr-3">Verified Orders</th>
                <th className="py-1.5 pr-3">Refunded</th>
                <th className="py-1.5 pr-3">Original Currency Totals</th>
                <th className="py-1.5">Consolidated USD Est.</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-light-outline-variant">
              {data.analytics.byCountry.map((row) => (
                <tr key={row.marketCode}>
                  <td className="py-1.5 pr-3 font-medium">{row.countryName} ({row.marketCode})</td>
                  <td className="py-1.5 pr-3 tabular-nums">{row.ordersCount}</td>
                  <td className="py-1.5 pr-3 tabular-nums">{row.refundedCount}</td>
                  <td className="py-1.5 pr-3 font-mono">
                    {Object.entries(row.originalCurrencyTotals).length > 0
                      ? Object.entries(row.originalCurrencyTotals)
                          .map(([c, amt]) => `${c} ${amt.toLocaleString()}`)
                          .join(' | ')
                      : '—'}
                  </td>
                  <td className="py-1.5 font-mono tabular-nums">${row.consolidatedUsdEstimate.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
