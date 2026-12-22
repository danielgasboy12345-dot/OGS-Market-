import { useCallback, useEffect, useState } from 'react';

type SubTab =
  | 'analytics'
  | 'campaigns'
  | 'promos'
  | 'carts'
  | 'email'
  | 'social'
  | 'seo';

interface MarketingOverview {
  generatedAt: string;
  storageNotice: string;
  emailProvider: {
    configured: boolean;
    provider: string;
    detail?: string;
  };
  analytics: {
    dataNotice: string;
    metrics: {
      uniqueVisitors: number;
      pageViews: number;
      productPageViews: number;
      addToCartEvents: number;
      checkoutStarts: number;
      checkoutCompletions: number;
      conversionRatePct: number;
      uniqueVerifiedBuyers: number;
      repeatBuyers: number;
      repeatPurchaseRatePct: number;
      totalAdSpendUsd: number;
      customerAcquisitionCostUsd: number | null;
      verifiedRevenueUsd: number;
      organicTrafficEvents: number;
      paidTrafficEvents: number;
      directTrafficEvents: number;
    };
    trafficSources: { channel: string; events: number }[];
    marketVisitors: { code: string; countryName: string; events: number }[];
    campaignPerformance: Array<{
      id: string;
      name: string;
      channel: string;
      targetMarket: string;
      utmSource: string;
      utmMedium: string;
      utmCampaign: string;
      status: string;
      adSpendUsd: number;
      startDate: string;
      landingPath: string;
      recordedVisits: number;
      productViews: number;
      attributedRevenueUsd: number;
    }>;
    referralsSummary: {
      totalCodesIssued: number;
      totalReferralsRecorded: number;
      qualifiedReferrals: number;
      blockedAbuseAttempts: number;
    };
  };
  markets: Array<{
    code: string;
    slug: string;
    countryName: string;
    hreflang: string;
    displayCurrency: string;
    livePaymentVerified: boolean;
    physicalFulfilmentVerified: boolean;
    digitalDeliveryVerified: boolean;
    subscriptionFulfilmentVerified: boolean;
    availabilityHeadline: string;
    privacyFramework: string;
    marketingConsentRule: string;
  }>;
  promos: Array<{
    code: string;
    title: string;
    description: string;
    discountPercent: number;
    minSubtotalUsd: number;
    maxUses: number;
    maxUsesPerCustomer: number;
    firstPurchaseOnly: boolean;
    active: boolean;
    usesCount: number;
    uniqueRedeemedCount: number;
  }>;
  referrals: Array<{
    code: string;
    ownerMaskedEmail: string;
    referredCount: number;
    qualifiedCount: number;
    blockedAttempts: number;
    maxRewards: number;
  }>;
  abandonedCarts: Array<{
    id: string;
    customerEmail?: string;
    hasEmail: boolean;
    marketCode: string;
    itemCount: number;
    itemTitles: string[];
    subtotalUsd: number;
    status: string;
    updatedAt: string;
    lastRecoveryStatus?: string;
  }>;
  subscribersSummary: {
    total: number;
    subscribed: number;
    unsubscribed: number;
    records: Array<{
      id: string;
      maskedEmail: string;
      marketCode: string;
      status: string;
      consentSource: string;
      consentTimestamp: string;
      welcomeEmailStatus?: string;
    }>;
  };
  emailCampaigns: Array<{
    id: string;
    template: string;
    subject: string;
    targetMarket: string;
    sentCount: number;
    failedCount: number;
    notConfiguredCount: number;
    providerStatus: string;
    createdAt: string;
  }>;
  socialProfiles: {
    facebookUrl: string;
    instagramUrl: string;
    tiktokUrl: string;
    whatsappUrl: string;
    xUrl: string;
    updatedAt: string;
  };
}

export function AdminMarketingDashboard({
  adminFetch,
  onToast,
}: {
  adminFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onToast: (msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<SubTab>('analytics');
  const [data, setData] = useState<MarketingOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Campaign form
  const [campName, setCampName] = useState('');
  const [campChannel, setCampChannel] = useState('paid_social');
  const [campMarket, setCampMarket] = useState('ALL');
  const [campUtmSource, setCampUtmSource] = useState('instagram');
  const [campUtmMedium, setCampUtmMedium] = useState('paid_social');
  const [campUtmCampaign, setCampUtmCampaign] = useState('');
  const [campSpend, setCampSpend] = useState('0');
  const [campLanding, setCampLanding] = useState('/');

  // Promo form
  const [promoCode, setPromoCode] = useState('');
  const [promoTitle, setPromoTitle] = useState('');
  const [promoPct, setPromoPct] = useState('10');
  const [promoMin, setPromoMin] = useState('20');
  const [promoMaxUses, setPromoMaxUses] = useState('200');
  const [promoFirstOnly, setPromoFirstOnly] = useState(true);

  // Email campaign form
  const [emailTemplate, setEmailTemplate] = useState<'marketing_newsletter' | 'marketing_retention'>('marketing_newsletter');
  const [emailMarket, setEmailMarket] = useState('ALL');
  const [emailSubject, setEmailSubject] = useState('');
  const [emailHeading, setEmailHeading] = useState('');
  const [emailBody, setEmailBody] = useState('');
  const [emailBusy, setEmailBusy] = useState(false);

  // Social form
  const [social, setSocial] = useState({
    facebookUrl: '',
    instagramUrl: '',
    tiktokUrl: '',
    whatsappUrl: '',
    xUrl: '',
  });

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await adminFetch('/api/admin/marketing/overview');
      const json = (await res.json()) as MarketingOverview & { error?: string };
      if (!res.ok) {
        setError(json.error || 'Failed to load marketing overview.');
        return;
      }
      setData(json);
      setSocial({
        facebookUrl: json.socialProfiles.facebookUrl || '',
        instagramUrl: json.socialProfiles.instagramUrl || '',
        tiktokUrl: json.socialProfiles.tiktokUrl || '',
        whatsappUrl: json.socialProfiles.whatsappUrl || '',
        xUrl: json.socialProfiles.xUrl || '',
      });
    } catch {
      setError('Network error loading marketing data.');
    } finally {
      setLoading(false);
    }
  }, [adminFetch]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  async function handleSaveCampaign(e: React.FormEvent) {
    e.preventDefault();
    const res = await adminFetch('/api/admin/marketing/campaigns', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: campName,
        channel: campChannel,
        targetMarket: campMarket,
        utmSource: campUtmSource,
        utmMedium: campUtmMedium,
        utmCampaign: campUtmCampaign || campName.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        status: 'active',
        adSpendUsd: Number(campSpend || 0),
        startDate: new Date().toISOString().slice(0, 10),
        landingPath: campLanding || '/',
      }),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) {
      onToast(json.error || 'Could not save campaign');
      return;
    }
    onToast('Marketing campaign saved');
    setCampName('');
    setCampUtmCampaign('');
    setCampSpend('0');
    loadOverview();
  }

  async function handleDeleteCampaign(id: string) {
    const res = await adminFetch(`/api/admin/marketing/campaigns/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      onToast('Campaign removed');
      loadOverview();
    }
  }

  async function handleSavePromo(e: React.FormEvent) {
    e.preventDefault();
    const res = await adminFetch('/api/admin/marketing/promos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: promoCode,
        title: promoTitle || promoCode,
        description: promoFirstOnly ? 'First-purchase offer with per-customer limit.' : 'Promotional offer.',
        discountPercent: Number(promoPct || 10),
        minSubtotalUsd: Number(promoMin || 0),
        maxUses: Number(promoMaxUses || 100),
        maxUsesPerCustomer: 1,
        firstPurchaseOnly: promoFirstOnly,
        active: true,
      }),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) {
      onToast(json.error || 'Could not save promo code');
      return;
    }
    onToast(`Promo ${promoCode.toUpperCase()} saved`);
    setPromoCode('');
    setPromoTitle('');
    loadOverview();
  }

  async function handleTogglePromo(p: MarketingOverview['promos'][number]) {
    const res = await adminFetch('/api/admin/marketing/promos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...p,
        active: !p.active,
      }),
    });
    if (res.ok) {
      onToast(`Promo ${p.code} ${!p.active ? 'activated' : 'paused'}`);
      loadOverview();
    }
  }

  async function handleSendRecovery(cartId: string) {
    const res = await adminFetch(`/api/admin/marketing/abandoned-carts/${encodeURIComponent(cartId)}/send-recovery`, {
      method: 'POST',
    });
    const json = (await res.json()) as { ok?: boolean; status?: string; error?: string };
    if (!res.ok || !json.ok) {
      onToast(json.error || 'Recovery dispatch failed');
      return;
    }
    onToast(
      json.status === 'not_configured'
        ? 'Recovery logged — email provider is not configured yet'
        : `Recovery email status: ${json.status}`,
    );
    loadOverview();
  }

  async function handleSendEmailCampaign(e: React.FormEvent) {
    e.preventDefault();
    setEmailBusy(true);
    try {
      const res = await adminFetch('/api/admin/marketing/email-campaigns/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          template: emailTemplate,
          targetMarket: emailMarket,
          subject: emailSubject,
          heading: emailHeading,
          bodyText: emailBody,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; campaign?: { providerStatus: string } };
      if (!res.ok || !json.ok) {
        onToast(json.error || 'Could not dispatch campaign');
        return;
      }
      onToast(
        json.campaign?.providerStatus === 'not_configured'
          ? 'Saved — email provider not configured (no emails delivered)'
          : `Email campaign status: ${json.campaign?.providerStatus}`,
      );
      setEmailSubject('');
      setEmailHeading('');
      setEmailBody('');
      loadOverview();
    } finally {
      setEmailBusy(false);
    }
  }

  async function handleSaveSocial(e: React.FormEvent) {
    e.preventDefault();
    const res = await adminFetch('/api/admin/marketing/social', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(social),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) {
      onToast(json.error || 'Could not update social profiles');
      return;
    }
    onToast('Official social profile links updated');
    loadOverview();
  }

  async function handleExportSubscribers() {
    const res = await adminFetch('/api/admin/marketing/subscribers/export-csv');
    if (!res.ok) {
      onToast('Export failed');
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ogs-market-subscribers-masked.csv';
    a.click();
    URL.revokeObjectURL(url);
    onToast('Masked subscriber CSV exported');
  }

  const tabs: { id: SubTab; label: string }[] = [
    { id: 'analytics', label: 'Analytics & Funnel' },
    { id: 'campaigns', label: 'Campaigns & Spend' },
    { id: 'promos', label: 'Promos & Referrals' },
    { id: 'carts', label: 'Abandoned Carts' },
    { id: 'email', label: 'Email Marketing' },
    { id: 'social', label: 'Social Hub' },
    { id: 'seo', label: 'Intl SEO & Compliance' },
  ];

  return (
    <section className="space-y-gutter-lg">
      <div className="flex flex-wrap items-start justify-between gap-gutter-md">
        <div>
          <h2 className="font-headline text-headline-sm text-light-on-surface">
            Marketing, SEO &amp; Customer Acquisition
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Super Admin hub for campaigns, traffic attribution, anti-abuse referrals, consent-based email marketing, and international SEO readiness.
          </p>
        </div>
        <button
          type="button"
          onClick={loadOverview}
          className="px-3 py-1.5 rounded border border-light-outline text-light-on-surface font-label text-label-sm cursor-pointer"
        >
          Refresh
        </button>
      </div>

      {data && (
        <div className="p-3 rounded-lg border border-warning/40 bg-warning-container/40 font-body text-body-xs text-light-on-surface">
          <strong>Data Transparency:</strong> {data.analytics.dataNotice}{' '}
          {!data.emailProvider.configured && (
            <span className="font-semibold">
              Email provider ({data.emailProvider.provider}) is not configured yet — promotional emails are NOT being delivered.
            </span>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-b border-light-outline-variant pb-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id)}
            className={`px-3 py-1.5 rounded-md font-label text-label-sm cursor-pointer ${
              subTab === t.id
                ? 'bg-light-primary text-light-on-primary'
                : 'text-light-on-surface-variant hover:bg-light-surface-container-low'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading && <p className="font-body text-body-sm text-light-on-surface-variant">Loading marketing data…</p>}
      {error && <p className="font-body text-body-sm text-error">{error}</p>}

      {!loading && data && subTab === 'analytics' && (
        <div className="space-y-gutter-md">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-gutter-sm">
            {[
              { label: 'Consented Visitors', value: data.analytics.metrics.uniqueVisitors },
              { label: 'Product Views', value: data.analytics.metrics.productPageViews },
              { label: 'Add-to-Cart Events', value: data.analytics.metrics.addToCartEvents },
              { label: 'Verified Orders', value: data.analytics.metrics.checkoutCompletions },
              { label: 'Conversion Rate', value: `${data.analytics.metrics.conversionRatePct}%` },
              { label: 'Repeat Purchase Rate', value: `${data.analytics.metrics.repeatPurchaseRatePct}%` },
              { label: 'Recorded Ad Spend', value: `$${data.analytics.metrics.totalAdSpendUsd.toFixed(2)}` },
              {
                label: 'Actual CAC',
                value:
                  data.analytics.metrics.customerAcquisitionCostUsd !== null
                    ? `$${data.analytics.metrics.customerAcquisitionCostUsd.toFixed(2)}`
                    : 'No ad spend',
              },
            ].map((kpi) => (
              <div key={kpi.label} className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md">
                <p className="font-body text-body-xs text-light-on-surface-variant">{kpi.label}</p>
                <p className="font-headline text-headline-sm text-light-on-surface tabular-nums">{kpi.value}</p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
            <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
              <h3 className="font-title text-title-sm text-light-on-surface">Traffic Source Breakdown</h3>
              <p className="font-body text-body-xs text-light-on-surface-variant">
                Organic: {data.analytics.metrics.organicTrafficEvents} • Paid: {data.analytics.metrics.paidTrafficEvents} • Direct: {data.analytics.metrics.directTrafficEvents}
              </p>
              <div className="divide-y divide-light-outline-variant">
                {data.analytics.trafficSources.map((ts) => (
                  <div key={ts.channel} className="py-1.5 flex justify-between font-body text-body-sm">
                    <span className="capitalize">{ts.channel.replace('_', ' ')}</span>
                    <span className="font-mono">{ts.events}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
              <h3 className="font-title text-title-sm text-light-on-surface">Target Market Activity</h3>
              <div className="divide-y divide-light-outline-variant">
                {data.analytics.marketVisitors.map((mv) => (
                  <div key={mv.code} className="py-1.5 flex justify-between font-body text-body-sm">
                    <span>{mv.countryName} ({mv.code})</span>
                    <span className="font-mono">{mv.events} events</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {!loading && data && subTab === 'campaigns' && (
        <div className="space-y-gutter-md">
          <form onSubmit={handleSaveCampaign} className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input required value={campName} onChange={(e) => setCampName(e.target.value)} placeholder="Campaign Name" className="px-3 py-2 rounded border border-light-outline font-body text-body-sm" />
            <select value={campChannel} onChange={(e) => setCampChannel(e.target.value)} className="px-3 py-2 rounded border border-light-outline font-body text-body-sm">
              <option value="organic">Organic</option>
              <option value="paid_search">Paid Search</option>
              <option value="paid_social">Paid Social</option>
              <option value="social_organic">Organic Social</option>
              <option value="email">Email</option>
              <option value="referral">Referral</option>
              <option value="whatsapp">WhatsApp</option>
            </select>
            <select value={campMarket} onChange={(e) => setCampMarket(e.target.value)} className="px-3 py-2 rounded border border-light-outline font-body text-body-sm">
              <option value="ALL">All Markets</option>
              <option value="NG">Nigeria</option>
              <option value="UK">UK</option>
              <option value="US">US</option>
            </select>
            <input value={campUtmSource} onChange={(e) => setCampUtmSource(e.target.value)} placeholder="utm_source" className="px-3 py-2 rounded border border-light-outline font-mono text-body-xs" />
            <input value={campUtmMedium} onChange={(e) => setCampUtmMedium(e.target.value)} placeholder="utm_medium" className="px-3 py-2 rounded border border-light-outline font-mono text-body-xs" />
            <input value={campUtmCampaign} onChange={(e) => setCampUtmCampaign(e.target.value)} placeholder="utm_campaign" className="px-3 py-2 rounded border border-light-outline font-mono text-body-xs" />
            <input type="number" min="0" step="0.01" value={campSpend} onChange={(e) => setCampSpend(e.target.value)} placeholder="Ad Spend (USD)" className="px-3 py-2 rounded border border-light-outline font-body text-body-sm" />
            <input value={campLanding} onChange={(e) => setCampLanding(e.target.value)} placeholder="Landing Path (e.g. /markets/nigeria)" className="px-3 py-2 rounded border border-light-outline font-mono text-body-xs" />
            <button type="submit" className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer">
              Save Campaign
            </button>
          </form>

          <div className="space-y-2">
            {data.analytics.campaignPerformance.map((c) => {
              const trackingLink = `${window.location.origin}${c.landingPath}?utm_source=${encodeURIComponent(c.utmSource)}&utm_medium=${encodeURIComponent(c.utmMedium)}&utm_campaign=${encodeURIComponent(c.utmCampaign)}`;
              return (
                <div key={c.id} className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md flex flex-wrap justify-between gap-3">
                  <div className="space-y-1">
                    <p className="font-title text-title-sm text-light-on-surface">{c.name}</p>
                    <p className="font-body text-body-xs text-light-on-surface-variant">
                      {c.channel} • Market: {c.targetMarket} • Spend: ${c.adSpendUsd.toFixed(2)} • Visits: {c.recordedVisits} • Views: {c.productViews} • Attributed Rev: ${c.attributedRevenueUsd.toFixed(2)}
                    </p>
                    <p className="font-mono text-mono-xs text-light-primary break-all">{trackingLink}</p>
                  </div>
                  <div className="flex items-start gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(trackingLink).catch(() => {});
                        onToast('Tracking link copied');
                      }}
                      className="px-2.5 py-1 rounded border border-light-outline text-label-xs cursor-pointer"
                    >
                      Copy UTM
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteCampaign(c.id)}
                      className="px-2.5 py-1 rounded border border-error text-error text-label-xs cursor-pointer"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {!loading && data && subTab === 'promos' && (
        <div className="space-y-gutter-md">
          <form onSubmit={handleSavePromo} className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input required value={promoCode} onChange={(e) => setPromoCode(e.target.value.toUpperCase())} placeholder="Promo Code (e.g. LAUNCH10)" className="px-3 py-2 rounded border border-light-outline font-mono text-body-sm" />
            <input value={promoTitle} onChange={(e) => setPromoTitle(e.target.value)} placeholder="Title" className="px-3 py-2 rounded border border-light-outline font-body text-body-sm" />
            <input type="number" min="1" max="75" value={promoPct} onChange={(e) => setPromoPct(e.target.value)} placeholder="Discount %" className="px-3 py-2 rounded border border-light-outline font-body text-body-sm" />
            <input type="number" min="0" value={promoMin} onChange={(e) => setPromoMin(e.target.value)} placeholder="Min Subtotal USD" className="px-3 py-2 rounded border border-light-outline font-body text-body-sm" />
            <input type="number" min="1" value={promoMaxUses} onChange={(e) => setPromoMaxUses(e.target.value)} placeholder="Max Total Uses" className="px-3 py-2 rounded border border-light-outline font-body text-body-sm" />
            <label className="flex items-center gap-2 font-body text-body-sm">
              <input type="checkbox" checked={promoFirstOnly} onChange={(e) => setPromoFirstOnly(e.target.checked)} />
              First-purchase only
            </label>
            <button type="submit" className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer sm:col-span-3">
              Create / Update Promo Code
            </button>
          </form>

          <div className="space-y-2">
            {data.promos.map((p) => (
              <div key={p.code} className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md flex flex-wrap justify-between items-center gap-2">
                <div>
                  <p className="font-mono text-title-sm text-light-primary">{p.code} — {p.discountPercent}% Off</p>
                  <p className="font-body text-body-xs text-light-on-surface-variant">
                    {p.title} • Min ${p.minSubtotalUsd} • {p.usesCount}/{p.maxUses} uses • {p.firstPurchaseOnly ? 'First order only' : 'All orders'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleTogglePromo(p)}
                  className={`px-3 py-1 rounded-full font-label text-label-xs cursor-pointer ${
                    p.active ? 'bg-success-container text-on-success-container' : 'bg-light-surface-variant text-light-on-surface-variant'
                  }`}
                >
                  {p.active ? 'Active' : 'Paused'}
                </button>
              </div>
            ))}
          </div>

          <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
            <h3 className="font-title text-title-sm text-light-on-surface">
              Referral Program &amp; Anti-Abuse Summary
            </h3>
            <p className="font-body text-body-xs text-light-on-surface-variant">
              Codes Issued: {data.analytics.referralsSummary.totalCodesIssued} • Recorded: {data.analytics.referralsSummary.totalReferralsRecorded} • Qualified: {data.analytics.referralsSummary.qualifiedReferrals} • Blocked Abuse Attempts: {data.analytics.referralsSummary.blockedAbuseAttempts}
            </p>
            {data.referrals.length === 0 ? (
              <p className="font-body text-body-xs text-light-on-surface-variant">No customer referral codes generated yet.</p>
            ) : (
              <div className="divide-y divide-light-outline-variant">
                {data.referrals.map((r) => (
                  <div key={r.code} className="py-1.5 flex flex-wrap justify-between text-body-xs font-body">
                    <span className="font-mono">{r.code} ({r.ownerMaskedEmail})</span>
                    <span>Referred: {r.referredCount} • Qualified: {r.qualifiedCount} • Blocked: {r.blockedAttempts}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {!loading && data && subTab === 'carts' && (
        <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-3">
          <h3 className="font-title text-title-sm text-light-on-surface">Consented Abandoned Carts</h3>
          {data.abandonedCarts.length === 0 ? (
            <p className="font-body text-body-sm text-light-on-surface-variant">No consented abandoned carts recorded yet.</p>
          ) : (
            <div className="divide-y divide-light-outline-variant">
              {data.abandonedCarts.map((c) => (
                <div key={c.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-label text-label-sm">{c.itemCount} item(s) — ${c.subtotalUsd.toFixed(2)} USD ({c.marketCode})</p>
                    <p className="font-body text-body-xs text-light-on-surface-variant">
                      {c.customerEmail || 'Anonymous consented session'} • Status: {c.status}
                    </p>
                  </div>
                  {c.hasEmail && (
                    <button
                      type="button"
                      onClick={() => handleSendRecovery(c.id)}
                      className="px-3 py-1 rounded border border-light-primary text-light-primary font-label text-label-xs cursor-pointer"
                    >
                      Trigger Recovery
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {!loading && data && subTab === 'email' && (
        <div className="space-y-gutter-md">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md">
            <div>
              <p className="font-title text-title-sm text-light-on-surface">
                Subscribers: {data.subscribersSummary.subscribed} opted-in / {data.subscribersSummary.unsubscribed} unsubscribed
              </p>
              <p className="font-body text-body-xs text-light-on-surface-variant">
                Provider status: {data.emailProvider.configured ? `Configured (${data.emailProvider.provider})` : 'Not configured (emails are logged, NOT delivered)'}
              </p>
            </div>
            <button
              type="button"
              onClick={handleExportSubscribers}
              className="px-3 py-1.5 rounded border border-light-outline font-label text-label-xs cursor-pointer"
            >
              Export Masked CSV
            </button>
          </div>

          <form onSubmit={handleSendEmailCampaign} className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-3">
            <h3 className="font-title text-title-sm text-light-on-surface">Compose Promotional / Retention Campaign</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <select value={emailTemplate} onChange={(e) => setEmailTemplate(e.target.value as 'marketing_newsletter' | 'marketing_retention')} className="px-3 py-2 rounded border border-light-outline text-body-sm">
                <option value="marketing_newsletter">Newsletter Campaign</option>
                <option value="marketing_retention">Customer Retention Campaign</option>
              </select>
              <select value={emailMarket} onChange={(e) => setEmailMarket(e.target.value)} className="px-3 py-2 rounded border border-light-outline text-body-sm">
                <option value="ALL">All Opted-In Markets</option>
                <option value="NG">Nigeria</option>
                <option value="UK">UK</option>
                <option value="US">US</option>
              </select>
            </div>
            <input required value={emailSubject} onChange={(e) => setEmailSubject(e.target.value)} placeholder="Email subject line" className="w-full px-3 py-2 rounded border border-light-outline text-body-sm" />
            <input required value={emailHeading} onChange={(e) => setEmailHeading(e.target.value)} placeholder="Message heading" className="w-full px-3 py-2 rounded border border-light-outline text-body-sm" />
            <textarea required rows={4} value={emailBody} onChange={(e) => setEmailBody(e.target.value)} placeholder="Message body (Unsubscribe footer is added automatically)" className="w-full px-3 py-2 rounded border border-light-outline text-body-sm" />
            <button type="submit" disabled={emailBusy} className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-sm disabled:opacity-60 cursor-pointer">
              {emailBusy ? 'Processing…' : 'Send to Opted-In Subscribers'}
            </button>
          </form>
        </div>
      )}

      {!loading && data && subTab === 'social' && (
        <form onSubmit={handleSaveSocial} className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-3">
          <div>
            <h3 className="font-title text-title-sm text-light-on-surface">Official Social Media Accounts</h3>
            <p className="font-body text-body-xs text-light-on-surface-variant">
              Stores verified brand links only. OGS Market never auto-posts or accesses personal social accounts.
            </p>
          </div>
          {[
            { key: 'facebookUrl', label: 'Facebook Page URL' },
            { key: 'instagramUrl', label: 'Instagram Profile URL' },
            { key: 'tiktokUrl', label: 'TikTok Profile URL' },
            { key: 'whatsappUrl', label: 'WhatsApp Business Link' },
            { key: 'xUrl', label: 'X (Twitter) Profile URL' },
          ].map((f) => (
            <div key={f.key} className="space-y-1">
              <label className="font-label text-label-xs text-light-on-surface">{f.label}</label>
              <input
                type="url"
                value={social[f.key as keyof typeof social]}
                onChange={(e) => setSocial((prev) => ({ ...prev, [f.key]: e.target.value }))}
                placeholder="https://..."
                className="w-full px-3 py-2 rounded border border-light-outline font-body text-body-sm"
              />
            </div>
          ))}
          <button type="submit" className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer">
            Save Social Links
          </button>
        </form>
      )}

      {!loading && data && subTab === 'seo' && (
        <div className="space-y-gutter-md">
          <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-title text-title-sm text-light-on-surface">Search Indexing &amp; XML Sitemap</h3>
              <p className="font-body text-body-xs text-light-on-surface-variant">
                Private routes (/admin, /account, /checkout, /auth, /reset-password, /unsubscribe, /404) emit noindex,nofollow and are disallowed in robots.txt. Search engine indexing is NOT live until verified in Search Console.
              </p>
            </div>
            <div className="flex gap-2">
              <a href="/sitemap.xml" target="_blank" rel="noopener noreferrer" className="px-3 py-1.5 rounded border border-light-outline font-label text-label-xs">
                View sitemap.xml
              </a>
              <a href="/robots.txt" target="_blank" rel="noopener noreferrer" className="px-3 py-1.5 rounded border border-light-outline font-label text-label-xs">
                View robots.txt
              </a>
            </div>
          </div>

          <div className="space-y-2">
            {data.markets.map((m) => (
              <div key={m.code} className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-1">
                <div className="flex flex-wrap justify-between gap-2">
                  <p className="font-title text-title-sm text-light-on-surface">
                    {m.countryName} ({m.hreflang} • {m.displayCurrency})
                  </p>
                  <span className="font-mono text-mono-xs text-light-on-surface-variant">/markets/{m.slug}</span>
                </div>
                <p className="font-body text-body-xs text-light-on-surface-variant">{m.availabilityHeadline}</p>
                <p className="font-body text-body-xs text-light-on-surface-variant">
                  <strong>Privacy Review:</strong> {m.privacyFramework} — {m.marketingConsentRule}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
