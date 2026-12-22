import { useEffect, useState } from 'react';
import { MarketplaceHeader } from './MarketplaceHeader';
import { useStore } from '../context/StoreContext';
import { applySeoMetadata } from '../lib/seo';
import { trackMarketingEvent } from '../lib/marketing';
import type { CurrencyCode } from '../data/catalog';

interface MarketReadiness {
  code: 'NG' | 'UK' | 'US';
  slug: string;
  countryName: string;
  hreflang: string;
  displayCurrency: CurrencyCode;
  currencySymbol: string;
  language: string;
  paymentEnvironmentMode: 'test';
  eligibleProvidersInTest: string[];
  livePaymentVerified: boolean;
  physicalFulfilmentVerified: boolean;
  digitalDeliveryVerified: boolean;
  subscriptionFulfilmentVerified: boolean;
  availabilityHeadline: string;
  availabilityNotice: string;
  privacyFramework: string;
  marketingConsentRule: string;
}

const MARKET_FALLBACK_COPY: Record<
  string,
  { code: 'NG' | 'UK' | 'US'; countryName: string; currency: CurrencyCode; intro: string }
> = {
  nigeria: {
    code: 'NG',
    countryName: 'Nigeria',
    currency: 'NGN',
    intro: 'Browse physical goods, digital downloads, and authorised subscriptions with estimated Naira (NGN) pricing for Nigeria.',
  },
  'united-kingdom': {
    code: 'UK',
    countryName: 'United Kingdom',
    currency: 'GBP',
    intro: 'Browse physical goods, digital downloads, and authorised subscriptions with estimated British Pound (GBP) pricing for the United Kingdom.',
  },
  'united-states': {
    code: 'US',
    countryName: 'United States',
    currency: 'USD',
    intro: 'Browse physical goods, digital downloads, and authorised subscriptions with USD pricing for the United States.',
  },
};

export function CountryLandingView({ slug }: { slug: string }) {
  const { navigate, openCatalog, setCurrency } = useStore();
  const [markets, setMarkets] = useState<MarketReadiness[]>([]);
  const [loaded, setLoaded] = useState(false);

  const normalized = (slug || '').toLowerCase();
  const fallback = MARKET_FALLBACK_COPY[normalized] || MARKET_FALLBACK_COPY.nigeria;
  const info = markets.find((m) => m.slug === normalized);

  useEffect(() => {
    let active = true;
    fetch('/api/marketing/public-config')
      .then((r) => r.json())
      .then((d: { markets?: MarketReadiness[] }) => {
        if (active && Array.isArray(d.markets)) setMarkets(d.markets);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    setCurrency(fallback.currency);
    applySeoMetadata({
      title: `OGS Market ${fallback.countryName} — Shop Physical, Digital & Subscriptions`,
      description: fallback.intro,
      canonicalPath: `/markets/${normalized}`,
      robots: 'index,follow',
      includeHreflang: true,
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${window.location.origin}/` },
          {
            '@type': 'ListItem',
            position: 2,
            name: fallback.countryName,
            item: `${window.location.origin}/markets/${normalized}`,
          },
        ],
      },
    });
    trackMarketingEvent({
      eventType: 'country_landing_view',
      path: `/markets/${normalized}`,
      marketCode: fallback.code,
    });
  }, [normalized, fallback.countryName, fallback.currency, fallback.intro, fallback.code, setCurrency]);

  return (
    <div className="min-h-screen bg-light-background text-light-on-background flex flex-col">
      <MarketplaceHeader />
      <main className="flex-1 max-w-[1200px] w-full mx-auto px-gutter-md lg:px-gutter-xl py-10 space-y-gutter-lg">
        <nav aria-label="Breadcrumb" className="font-body text-body-xs text-light-on-surface-variant flex items-center gap-2">
          <button type="button" onClick={() => navigate('home')} className="hover:text-light-primary cursor-pointer">
            Home
          </button>
          <span>/</span>
          <span className="text-light-on-surface">{fallback.countryName}</span>
        </nav>

        <section className="rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg lg:p-10 space-y-gutter-md">
          <p className="font-mono text-label-sm text-light-primary uppercase tracking-wider">
            Regional Storefront • English ({info?.hreflang || fallback.code})
          </p>
          <h1 className="font-headline text-headline-lg text-light-on-surface">
            OGS Market — {fallback.countryName}
          </h1>
          <p className="font-body text-body-md text-light-on-surface-variant max-w-2xl">
            {fallback.intro}
          </p>

          <div className="flex flex-wrap gap-3 pt-2">
            <button
              type="button"
              onClick={() => openCatalog({ division: 'all' })}
              className="px-5 py-2.5 rounded-md bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
            >
              Browse Full Catalog
            </button>
            <button
              type="button"
              onClick={() => openCatalog({ division: 'digital' })}
              className="px-5 py-2.5 rounded-md border border-light-outline text-light-on-surface font-label text-label-md cursor-pointer"
            >
              Digital Downloads
            </button>
            <button
              type="button"
              onClick={() => openCatalog({ division: 'subscription' })}
              className="px-5 py-2.5 rounded-md border border-light-outline text-light-on-surface font-label text-label-md cursor-pointer"
            >
              Authorised Subscriptions
            </button>
          </div>
        </section>

        <section className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
          <div className="rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
            <h2 className="font-title text-title-md text-light-on-surface">
              Verified Availability Status
            </h2>
            {!loaded ? (
              <p className="font-body text-body-sm text-light-on-surface-variant">Checking live configuration…</p>
            ) : (
              <>
                <p className="font-label text-label-md text-light-on-surface">
                  {info?.availabilityHeadline || `${fallback.countryName} storefront preview`}
                </p>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  {info?.availabilityNotice ||
                    'Live payment settlement and carrier shipping availability are confirmed only after gateway and supplier verification.'}
                </p>
                <dl className="grid grid-cols-2 gap-2 pt-2 font-body text-body-xs">
                  <div className="p-2 rounded bg-light-surface-container-low">
                    <dt className="text-light-on-surface-variant">Live Payments</dt>
                    <dd className="font-label text-light-on-surface">
                      {info?.livePaymentVerified ? 'Verified Live' : 'Test Mode / Pending Approval'}
                    </dd>
                  </div>
                  <div className="p-2 rounded bg-light-surface-container-low">
                    <dt className="text-light-on-surface-variant">Physical Shipping</dt>
                    <dd className="font-label text-light-on-surface">
                      {info?.physicalFulfilmentVerified ? 'Supplier Connected' : 'Pending Supplier Sync'}
                    </dd>
                  </div>
                  <div className="p-2 rounded bg-light-surface-container-low">
                    <dt className="text-light-on-surface-variant">Digital Vault</dt>
                    <dd className="font-label text-light-on-surface">
                      {info?.digitalDeliveryVerified ? 'Available (Sandbox Vault)' : 'Preparing Catalog'}
                    </dd>
                  </div>
                  <div className="p-2 rounded bg-light-surface-container-low">
                    <dt className="text-light-on-surface-variant">Subscriptions</dt>
                    <dd className="font-label text-light-on-surface">
                      {info?.subscriptionFulfilmentVerified ? 'Partner Key Active' : 'Pending Partner Key'}
                    </dd>
                  </div>
                </dl>
              </>
            )}
          </div>

          <div className="rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
            <h2 className="font-title text-title-md text-light-on-surface">
              Local Currency &amp; Privacy Notice
            </h2>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Prices shown in <strong>{fallback.currency}</strong> are estimates for comparison. Actual settlement currency and payment method eligibility are verified server-side at checkout.
            </p>
            {info && (
              <div className="p-3 rounded-md bg-light-surface-container-low space-y-1 font-body text-body-xs">
                <p className="font-label text-light-on-surface">Applicable Framework: {info.privacyFramework}</p>
                <p className="text-light-on-surface-variant">{info.marketingConsentRule}</p>
              </div>
            )}
            <div className="pt-2 flex flex-wrap gap-2">
              {Object.entries(MARKET_FALLBACK_COPY).map(([key, m]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => navigate('market', { marketSlug: key })}
                  className={`px-3 py-1 rounded-full font-label text-label-xs cursor-pointer border ${
                    key === normalized
                      ? 'bg-light-primary text-light-on-primary border-light-primary'
                      : 'border-light-outline-variant text-light-on-surface-variant hover:text-light-primary'
                  }`}
                >
                  {m.countryName}
                </button>
              ))}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
