import { useMemo, useState } from 'react';
import {
  BRAND_LOGO_URL,
  CURRENCIES,
  DIGITAL_SHOWCASE,
  formatCurrency,
  HERO_SHOWCASE_URL,
  POPULAR_CATEGORIES,
  SUBSCRIPTION_PLANS,
  isProductVisibleInMarket,
  suggestCatalogCorrection,
} from '../data/catalog';
import type { DivisionType, ProductItem } from '../data/catalog';
import { useStore } from '../context/StoreContext';
import { ResilientImage } from './ResilientImage';
import { MarketplaceHeader } from './MarketplaceHeader';
import { LegalPoliciesModal, type LegalPolicyTab } from './LegalPoliciesModal';
import { HomepagePersonalisedSection } from './HomepagePersonalisedSection';

interface ChatMessage {
  role: 'user' | 'assistant' | 'error';
  text: string;
}

export function HomepageView() {
  const {
    navigate,
    openCatalog,
    openProduct,
    currency,
    promoBannerEnabled,
    promoBannerCode,
    products,
    wishlistIds,
    compareIds,
    recentlyViewedIds,
    addToCart,
    toggleWishlist,
    toggleCompare,
    trackViewed,
    showToast,
  } = useStore();

  const [divisionFilter, setDivisionFilter] = useState<'all' | DivisionType>('all');
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedProduct, setSelectedProduct] = useState<ProductItem | null>(null);
  const [legalOpen, setLegalOpen] = useState(false);
  const [legalTab, setLegalTab] = useState<LegalPolicyTab>('privacy');

  const [newsletterEmail, setNewsletterEmail] = useState('');
  const [newsletterConsent, setNewsletterConsent] = useState(false);
  const [newsletterSubmitting, setNewsletterSubmitting] = useState(false);
  const [newsletterFeedback, setNewsletterFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // AI Assistant state
  const [aiOpen, setAiOpen] = useState(false);
  const [aiInput, setAiInput] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiMessages, setAiMessages] = useState<ChatMessage[]>([
    {
      role: 'assistant',
      text: 'Hi! Tell me what you\'re looking for—like "noise-cancelling headphones under $200" or "Canva Pro annual plan in Naira".',
    },
  ]);

  const visibleProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      if (!isProductVisibleInMarket(p, currency)) return false;
      if (divisionFilter !== 'all' && p.division !== divisionFilter) return false;
      if (categoryFilter) {
        const catMatch =
          p.category.toLowerCase().includes(categoryFilter.toLowerCase()) ||
          (categoryFilter === 'E-Books & Kits' && p.division === 'digital') ||
          (categoryFilter === 'Subscriptions' && p.division === 'subscription') ||
          (categoryFilter === 'Home & Kitchen' && p.category === 'Appliances') ||
          (categoryFilter === 'Fashion' && (p.category === 'Bags' || p.category === 'Shoes'));
        if (!catMatch) return false;
      }
      if (q) {
        const hay = `${p.title} ${p.category} ${p.division} ${p.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [products, currency, divisionFilter, categoryFilter, searchQuery]);

  const spellingSuggestion = useMemo(() => {
    if (!searchQuery.trim() || visibleProducts.length > 0) return null;
    return suggestCatalogCorrection(searchQuery, products.filter((p) => isProductVisibleInMarket(p, currency)));
  }, [searchQuery, visibleProducts.length, products, currency]);

  const recentProducts = useMemo(() => {
    const list = recentlyViewedIds
      .map((id) => products.find((p) => p.id === id))
      .filter((p): p is ProductItem => Boolean(p) && isProductVisibleInMarket(p!, currency));
    return list.slice(0, 3);
  }, [recentlyViewedIds, products, currency]);

  const activeDivisionText = useMemo(() => {
    if (categoryFilter) return categoryFilter;
    if (divisionFilter === 'physical') return 'Physical Products';
    if (divisionFilter === 'digital') return 'Digital Products';
    if (divisionFilter === 'subscription') return 'Subscriptions';
    return 'All Marketplace';
  }, [divisionFilter, categoryFilter]);

  function handleAddProduct(p: ProductItem) {
    trackViewed(p.id);
    addToCart({
      productId: p.id,
      title: p.title,
      division: p.division,
      category: p.category,
      unitUsd: p.priceUsd,
      qty: 1,
      imageUrl: p.imageUrl,
      iconName: p.iconName,
      subtitle: p.subtitle || p.availabilityLabel,
    });
  }

  function handleCopyCoupon() {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(promoBannerCode).catch(() => {});
    }
    showToast(`Coupon ${promoBannerCode} ready for checkout`);
  }

  async function handleAiSubmit(e: React.FormEvent) {
    e.preventDefault();
    const prompt = aiInput.trim();
    if (!prompt || aiLoading) return;

    setAiMessages((prev) => [...prev, { role: 'user', text: prompt }]);
    setAiInput('');
    setAiLoading(true);

    try {
      const cfg = CURRENCIES[currency];
      const res = await fetch('/api/ai/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: prompt,
          currency,
          currencyRate: cfg.rate,
          currencySymbol: cfg.symbol,
          catalog: products.map((p) => ({
            id: p.id,
            title: p.title,
            division: p.division,
            category: p.category,
            priceUsd: p.priceUsd,
            availabilityLabel: p.availabilityLabel,
          })),
        }),
      });
      const data = (await res.json()) as { reply?: string; error?: string };
      if (!res.ok || !data.reply) {
        setAiMessages((prev) => [
          ...prev,
          { role: 'error', text: data.error || 'Unable to generate a response right now.' },
        ]);
      } else {
        setAiMessages((prev) => [...prev, { role: 'assistant', text: data.reply! }]);
      }
    } catch {
      setAiMessages((prev) => [
        ...prev,
        { role: 'error', text: 'Network error contacting the OGS Market Assistant.' },
      ]);
    } finally {
      setAiLoading(false);
    }
  }

  function scrollToSection(id: string) {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  }

  return (
    <div className="min-h-screen flex flex-col bg-light-surface">
      <MarketplaceHeader
        showSearch={true}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onSearchSubmit={(query, scope) => {
          setSearchQuery(query);
          if (scope.startsWith('division:')) {
            setDivisionFilter(scope.replace('division:', '') as DivisionType);
            setCategoryFilter(null);
          } else if (scope.startsWith('category:')) {
            setDivisionFilter('all');
            setCategoryFilter(scope.replace('category:', ''));
          }
          scrollToSection('trending-products');
        }}
        onScrollToOffers={() => scrollToSection('special-offers')}
      />

      <main id="top" className="flex-1">

        {/* Hero Promotional Section */}
        <section className="max-w-[1360px] mx-auto px-gutter-md lg:px-gutter-xl pt-gutter-lg pb-gutter-xl">
          <div className="rounded-xl bg-light-surface-container-low border border-light-outline-variant overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
            <div className="lg:col-span-6 p-gutter-lg lg:p-12 flex flex-col justify-center gap-gutter-md">
              <div className="inline-flex items-center gap-gutter-xs self-start px-3 py-1 rounded-full bg-light-surface-container text-light-primary">
                <span className="material-symbols-outlined text-body-md" aria-hidden="true">
                  verified
                </span>
                <span className="font-label text-label-md">One Marketplace • Three Divisions</span>
              </div>
              <h1 className="font-headline text-display-lg-mobile lg:text-display-lg text-light-on-surface text-balance">
                Shop physical goods, digital downloads, and subscriptions globally.
              </h1>
              <p className="font-body text-body-lg text-light-on-surface-variant max-w-prose text-pretty">
                Curated electronics, fashion, and home essentials shipped across Nigeria, the UK, and US—alongside instant digital files and authorised software plans.
              </p>
              <div className="flex flex-wrap items-center gap-gutter-md pt-gutter-xs">
                <button
                  type="button"
                  onClick={() => scrollToSection('trending-products')}
                  className="inline-flex items-center justify-center gap-gutter-xs px-gutter-lg py-3 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container transition-colors duration-150 cursor-pointer whitespace-nowrap"
                >
                  <span className="font-label text-label-lg">Shop Trending</span>
                  <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                    arrow_forward
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => scrollToSection('subscriptions-section')}
                  className="inline-flex items-center justify-center px-gutter-lg py-3 rounded bg-light-surface text-light-primary border border-light-outline-variant hover:bg-light-surface-container transition-colors duration-150 cursor-pointer whitespace-nowrap"
                >
                  <span className="font-label text-label-lg">Explore Subscriptions</span>
                </button>
              </div>
            </div>

            <div className="lg:col-span-6 h-full min-h-[280px] lg:min-h-[420px] bg-light-surface-container">
              <ResilientImage
                src={HERO_SHOWCASE_URL}
                alt="Curated international electronics, wireless headphones, wristwatch, and laptop on OGS Market"
                className="w-full h-full object-cover"
                fallbackIcon="devices"
              />
            </div>
          </div>
        </section>

        {/* Three Major Shopping Divisions */}
        <section className="max-w-[1360px] mx-auto px-gutter-md lg:px-gutter-xl pb-section">
          <div className="flex flex-wrap items-end justify-between gap-gutter-md mb-gutter-lg">
            <div>
              <h2 className="font-headline text-headline-md text-light-on-surface">Shop by Division</h2>
              <p className="font-body text-body-md text-light-on-surface-variant">
                Three unified shopping experiences under OGS Market
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-lg items-stretch">
            <button
              type="button"
              onClick={() => {
                setDivisionFilter('physical');
                setCategoryFilter(null);
                scrollToSection('trending-products');
              }}
              className="text-left h-full flex flex-col justify-between rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg hover:border-light-primary hover:shadow-md transition-all duration-150 cursor-pointer"
            >
              <div>
                <div className="w-12 h-12 rounded-md bg-light-surface-container text-light-primary flex items-center justify-center mb-gutter-md">
                  <span className="material-symbols-outlined text-headline-md" aria-hidden="true">
                    inventory_2
                  </span>
                </div>
                <h3 className="font-title text-title-lg text-light-on-surface mb-gutter-xs">
                  Physical Products
                </h3>
                <p className="font-body text-body-md text-light-on-surface-variant mb-gutter-md">
                  Electronics, phones, computers, fashion, shoes, watches, beauty, home &amp; kitchen, furniture, and everyday essentials.
                </p>
              </div>
              <span className="font-label text-label-lg text-light-primary inline-flex items-center gap-gutter-xs">
                Browse 15 categories{' '}
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                  arrow_forward
                </span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => scrollToSection('digital-products-section')}
              className="text-left h-full flex flex-col justify-between rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg hover:border-light-primary hover:shadow-md transition-all duration-150 cursor-pointer"
            >
              <div>
                <div className="w-12 h-12 rounded-md bg-light-surface-container text-light-primary flex items-center justify-center mb-gutter-md">
                  <span className="material-symbols-outlined text-headline-md" aria-hidden="true">
                    download
                  </span>
                </div>
                <h3 className="font-title text-title-lg text-light-on-surface mb-gutter-xs">
                  Digital Products
                </h3>
                <p className="font-body text-body-md text-light-on-surface-variant mb-gutter-md">
                  PDF documents, e-books, Notion &amp; design templates, educational courses, and video packs with a secure download library.
                </p>
              </div>
              <span className="font-label text-label-lg text-light-primary inline-flex items-center gap-gutter-xs">
                Instant secure delivery{' '}
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                  arrow_forward
                </span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => scrollToSection('subscriptions-section')}
              className="text-left h-full flex flex-col justify-between rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg hover:border-light-primary hover:shadow-md transition-all duration-150 cursor-pointer"
            >
              <div>
                <div className="w-12 h-12 rounded-md bg-light-surface-container text-light-primary flex items-center justify-center mb-gutter-md">
                  <span className="material-symbols-outlined text-headline-md" aria-hidden="true">
                    subscriptions
                  </span>
                </div>
                <h3 className="font-title text-title-lg text-light-on-surface mb-gutter-xs">
                  Subscription Products
                </h3>
                <p className="font-body text-body-md text-light-on-surface-variant mb-gutter-md">
                  Authorised plans for Canva Pro, CapCut Pro, Netflix, and productivity suites with clear activation and expiry tracking.
                </p>
              </div>
              <span className="font-label text-label-lg text-light-primary inline-flex items-center gap-gutter-xs">
                View authorised plans{' '}
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                  arrow_forward
                </span>
              </span>
            </button>
          </div>
        </section>

        {/* Popular Categories */}
        <section className="max-w-[1360px] mx-auto px-gutter-md lg:px-gutter-xl pb-section">
          <div className="flex items-center justify-between gap-gutter-md mb-gutter-lg">
            <h2 className="font-headline text-headline-md text-light-on-surface">Popular Categories</h2>
            <button
              type="button"
              onClick={() => openCatalog({ division: 'all' })}
              className="font-label text-label-lg text-light-primary hover:underline cursor-pointer"
            >
              View all categories &amp; filters →
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-gutter-md">
            {POPULAR_CATEGORIES.map((cat) => {
              const selected = categoryFilter === cat.label;
              return (
                <button
                  key={cat.label}
                  type="button"
                  onClick={() => {
                    setDivisionFilter('all');
                    setCategoryFilter(selected ? null : cat.label);
                    scrollToSection('trending-products');
                  }}
                  className={`flex flex-col items-center gap-gutter-sm p-gutter-md rounded-md border transition-colors duration-150 cursor-pointer ${
                    selected
                      ? 'border-light-primary bg-light-surface-container'
                      : 'border-light-outline-variant bg-light-surface-container-low hover:border-light-primary hover:bg-light-surface-container'
                  }`}
                >
                  <span className="material-symbols-outlined text-headline-md text-light-primary" aria-hidden="true">
                    {cat.icon}
                  </span>
                  <span className="font-label text-label-md text-light-on-surface text-center">
                    {cat.label}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Personalised Picks & Interests */}
        <HomepagePersonalisedSection onAdd={handleAddProduct} />

        {/* Trending & Best Sellers Product Grid */}
        <section id="trending-products" className="max-w-[1360px] mx-auto px-gutter-md lg:px-gutter-xl pb-section">
          <div className="flex flex-wrap items-center justify-between gap-gutter-md mb-gutter-md">
            <div>
              <h2 className="font-headline text-headline-md text-light-on-surface">Trending &amp; Best Sellers</h2>
              <p className="font-body text-body-md text-light-on-surface-variant">
                Top-rated physical, digital, and subscription picks across all 3 active markets
              </p>
            </div>
            <div className="flex items-center gap-gutter-sm">
              <span className="font-label text-label-md text-light-on-surface-variant">Showing:</span>
              <span className="font-label text-label-md text-light-primary">
                {activeDivisionText}
              </span>
              {(categoryFilter || searchQuery || divisionFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setCategoryFilter(null);
                    setSearchQuery('');
                    setDivisionFilter('all');
                  }}
                  className="font-label text-label-md text-light-on-surface-variant hover:text-light-primary underline cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
          </div>

          {/* Unified Division Switcher (Physical, Digital, Subscriptions inside unified grid) */}
          <div className="flex flex-wrap items-center gap-2 mb-gutter-lg p-1.5 rounded-lg bg-light-surface-container-low border border-light-outline-variant w-fit">
            {(
              [
                { id: 'all', label: 'All Products' },
                { id: 'physical', label: 'Physical Products' },
                { id: 'digital', label: 'Digital Products' },
                { id: 'subscription', label: 'Subscriptions' },
              ] as const
            ).map((tab) => {
              const active = divisionFilter === tab.id && !categoryFilter;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setDivisionFilter(tab.id);
                    setCategoryFilter(null);
                  }}
                  className={`px-3.5 py-1.5 rounded-md font-label text-label-md transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-light-surface text-light-primary shadow-xs'
                      : 'text-light-on-surface-variant hover:text-light-on-surface'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {visibleProducts.length === 0 ? (
            <div className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-xl text-center space-y-gutter-sm">
              <p className="font-title text-title-lg text-light-on-surface">No matching products found</p>
              {spellingSuggestion ? (
                <p className="font-body text-body-md text-light-on-surface">
                  Did you mean{' '}
                  <button
                    type="button"
                    onClick={() => setSearchQuery(spellingSuggestion)}
                    className="font-semibold text-light-primary underline cursor-pointer"
                  >
                    {spellingSuggestion}
                  </button>
                  ?
                </p>
              ) : (
                <p className="font-body text-body-md text-light-on-surface-variant">
                  Try clearing your filter or opening the full marketplace catalog.
                </p>
              )}
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setCategoryFilter(null);
                    setSearchQuery('');
                    setDivisionFilter('all');
                  }}
                  className="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
                >
                  Show All Products
                </button>
                <button
                  type="button"
                  onClick={() => openCatalog({ division: 'all', query: searchQuery })}
                  className="px-gutter-md py-2 rounded border border-light-primary text-light-primary font-label text-label-md cursor-pointer"
                >
                  Advanced Search
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-lg items-stretch">
              {visibleProducts.map((product) => {
                const isWishlisted = wishlistIds.includes(product.id);
                const badgeCls =
                  product.badgeTone === 'primary'
                    ? 'bg-light-surface-container text-light-primary'
                    : product.badgeTone === 'warning'
                      ? 'bg-warning-container text-on-warning-container'
                      : product.badgeTone === 'success'
                        ? 'bg-success-container text-on-success-container'
                        : 'bg-light-surface text-light-on-surface border border-light-outline-variant';

                return (
                  <article
                    key={product.id}
                    className="h-full flex flex-col justify-between rounded-md border border-light-outline-variant bg-light-surface p-gutter-md hover:shadow-md transition-shadow duration-150"
                  >
                    <div>
                      <div className="relative w-full aspect-square rounded bg-light-surface-container-low mb-gutter-md overflow-hidden">
                        {product.imageUrl ? (
                          <button
                            type="button"
                            onClick={() => {
                              trackViewed(product.id);
                              setSelectedProduct(product);
                            }}
                            className="w-full h-full block cursor-pointer"
                            aria-label={`Inspect ${product.title}`}
                          >
                            <ResilientImage
                              src={product.imageUrl}
                              alt={product.title}
                              className="w-full h-full object-cover"
                            />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              trackViewed(product.id);
                              setSelectedProduct(product);
                            }}
                            className="w-full h-full bg-light-surface-container flex flex-col items-center justify-center p-gutter-lg text-center cursor-pointer"
                          >
                            <span
                              className="material-symbols-outlined text-display-lg text-light-primary mb-gutter-sm"
                              aria-hidden="true"
                            >
                              {product.iconName || 'design_services'}
                            </span>
                            <span className="font-headline text-title-lg text-light-on-surface">
                              {product.title.replace(' Annual Seat', '')}
                            </span>
                            <span className="font-body text-body-sm text-light-on-surface-variant">
                              12-Month Authorised Plan
                            </span>
                          </button>
                        )}

                        {product.badge && (
                          <span
                            className={`absolute top-2.5 left-2.5 px-2.5 py-0.5 rounded-full font-label text-label-sm ${badgeCls}`}
                          >
                            {product.badge}
                          </span>
                        )}

                        {product.division !== 'subscription' && (
                          <button
                            type="button"
                            onClick={() => toggleWishlist(product.id)}
                            aria-label={`Save ${product.title} to wishlist`}
                            className={`absolute top-2.5 right-2.5 w-8 h-8 rounded-full bg-light-surface border border-light-outline-variant flex items-center justify-center cursor-pointer ${
                              isWishlisted ? 'text-light-primary' : 'text-light-on-surface-variant hover:text-light-primary'
                            }`}
                          >
                            <span
                              className={`material-symbols-outlined text-title-md ${isWishlisted ? 'material-symbols-filled' : ''}`}
                              aria-hidden="true"
                            >
                              favorite
                            </span>
                          </button>
                        )}
                      </div>

                      <header className="mb-gutter-xs">
                        <p className="font-body text-body-sm text-light-on-surface-variant">
                          {product.category} •{' '}
                          {product.division === 'physical'
                            ? 'Physical'
                            : product.division === 'digital'
                              ? 'Digital'
                              : 'Subscription'}
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            trackViewed(product.id);
                            setSelectedProduct(product);
                          }}
                          className="text-left font-title text-title-md text-light-on-surface hover:text-light-primary cursor-pointer"
                        >
                          {product.title}
                        </button>
                      </header>

                      <div className="flex items-center gap-1 mb-gutter-sm">
                        <span
                          className="material-symbols-outlined material-symbols-filled text-body-md text-warning"
                          aria-hidden="true"
                        >
                          star
                        </span>
                        <span className="font-label text-label-md text-light-on-surface tabular-nums">
                          {product.rating.toFixed(1)}
                        </span>
                        <span className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
                          ({product.reviewsCount} verified)
                        </span>
                      </div>

                      <div className="flex items-baseline justify-between mb-gutter-md">
                        <span className="font-title text-title-lg text-light-on-surface tabular-nums">
                          {formatCurrency(product.priceUsd, currency)}
                        </span>
                        <span
                          className={`font-label text-label-sm ${
                            product.division === 'physical' && product.stockCount <= 0
                              ? 'text-light-error'
                              : product.availabilityTone === 'primary'
                                ? 'text-light-primary'
                                : 'text-success'
                          }`}
                        >
                          {product.division === 'physical' && product.stockCount <= 0
                            ? 'Out of Stock / Unavailable'
                            : product.availabilityLabel}
                        </span>
                      </div>
                    </div>

                    <footer className="pt-gutter-sm border-t border-light-outline-variant flex items-center gap-2">
                      <button
                        type="button"
                        disabled={product.division === 'physical' && product.stockCount <= 0}
                        onClick={() => handleAddProduct(product)}
                        className="flex-1 inline-flex items-center justify-center gap-gutter-xs px-gutter-md py-2 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container disabled:opacity-45 disabled:cursor-not-allowed transition-colors duration-150 cursor-pointer"
                      >
                        <span className="font-label text-label-lg">
                          {product.division === 'physical' && product.stockCount <= 0
                            ? 'Out of Stock'
                            : product.division === 'subscription'
                              ? 'Subscribe Now'
                              : 'Add to Cart'}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleCompare(product.id)}
                        title="Compare product"
                        aria-pressed={compareIds.includes(product.id)}
                        className={`px-2.5 py-2 rounded border cursor-pointer ${
                          compareIds.includes(product.id)
                            ? 'border-light-primary bg-light-surface-container text-light-primary'
                            : 'border-light-outline-variant text-light-on-surface-variant hover:border-light-primary'
                        }`}
                      >
                        <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                          compare_arrows
                        </span>
                      </button>
                    </footer>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Special Offers Banner */}
        {promoBannerEnabled && (
          <section id="special-offers" className="max-w-[1360px] mx-auto px-gutter-md lg:px-gutter-xl pb-section">
            <div className="rounded-lg bg-light-primary text-light-on-primary p-gutter-lg lg:p-gutter-xl flex flex-col md:flex-row items-start md:items-center justify-between gap-gutter-lg">
              <div className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-md text-light-on-primary-container uppercase tracking-wider">
                  Limited-Time Marketplace Offer
                </span>
                <h2 className="font-headline text-headline-md text-light-on-primary">
                  Save 15% on your first Digital &amp; Physical bundle
                </h2>
                <p className="font-body text-body-md text-light-on-primary-container">
                  Apply code at checkout across Nigeria, UK, and US.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-gutter-md shrink-0">
                <div className="px-gutter-md py-2.5 rounded border border-light-on-primary bg-light-primary-container font-mono text-mono-sm text-light-on-primary tracking-wider">
                  {promoBannerCode}
                </div>
                <button
                  type="button"
                  onClick={handleCopyCoupon}
                  className="px-gutter-lg py-2.5 rounded bg-light-surface text-light-primary font-label text-label-lg hover:bg-light-surface-container transition-colors duration-150 cursor-pointer"
                >
                  Copy Code
                </button>
              </div>
            </div>
          </section>
        )}

        {/* Authorised Subscriptions Section */}
        <section id="subscriptions-section" className="max-w-[1360px] mx-auto px-gutter-md lg:px-gutter-xl pb-section">
          <div className="flex flex-wrap items-end justify-between gap-gutter-md mb-gutter-lg">
            <div>
              <h2 className="font-headline text-headline-md text-light-on-surface">
                Authorised Digital Subscriptions
              </h2>
              <p className="font-body text-body-md text-light-on-surface-variant">
                Transparent duration, activation details, and expiry tracking inside your OGS Market account
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate('account')}
              className="font-label text-label-lg text-light-primary hover:underline cursor-pointer"
            >
              Manage Subscriptions
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-lg items-stretch">
            {SUBSCRIPTION_PLANS.map((plan) => (
              <article
                key={plan.id}
                className="h-full flex flex-col justify-between rounded-md border border-light-outline-variant bg-light-surface-container-low p-gutter-lg"
              >
                <div>
                  <div className="flex items-center justify-between gap-gutter-sm mb-gutter-md">
                    <span className="font-title text-title-lg text-light-on-surface">{plan.name}</span>
                    <span
                      className={`px-2.5 py-0.5 rounded-full font-label text-label-sm ${
                        plan.statusTone === 'success'
                          ? 'bg-success-container text-on-success-container'
                          : 'bg-light-surface-container text-light-primary'
                      }`}
                    >
                      {plan.statusBadge}
                    </span>
                  </div>
                  <p className="font-body text-body-md text-light-on-surface-variant mb-gutter-md">
                    {plan.description}
                  </p>
                  <dl className="space-y-2 border-t border-light-outline-variant pt-gutter-md mb-gutter-lg font-body text-body-sm">
                    <div className="flex justify-between">
                      <dt className="text-light-on-surface-variant">Duration</dt>
                      <dd className="font-semibold text-light-on-surface">{plan.duration}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-light-on-surface-variant">Activation</dt>
                      <dd className="font-semibold text-light-on-surface">{plan.activation}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-light-on-surface-variant">Expiry Preview</dt>
                      <dd className="font-mono text-mono-sm text-light-on-surface">{plan.expiryPreview}</dd>
                    </div>
                  </dl>
                </div>
                <div className="flex items-center justify-between gap-gutter-md pt-gutter-sm border-t border-light-outline-variant">
                  <span className="font-headline text-headline-sm text-light-on-surface tabular-nums">
                    {formatCurrency(plan.priceUsd, currency)}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      addToCart({
                        productId: plan.id,
                        title: plan.productTitle,
                        division: 'subscription',
                        category: plan.duration,
                        unitUsd: plan.priceUsd,
                        qty: 1,
                        iconName: 'subscriptions',
                        subtitle: `${plan.activation} • Valid until ${plan.expiryPreview}`,
                      })
                    }
                    className="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container transition-colors duration-150 cursor-pointer"
                  >
                    Subscribe
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>

        {/* Digital Products Library Highlight & Recently Viewed */}
        <section id="digital-products-section" className="max-w-[1360px] mx-auto px-gutter-md lg:px-gutter-xl pb-section">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg">
            <div className="lg:col-span-7 rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-lg flex flex-col justify-between gap-gutter-md">
              <div>
                <span className="font-label text-label-md text-light-primary">Digital Delivery Library</span>
                <h2 className="font-headline text-headline-md text-light-on-surface mt-1 mb-gutter-xs">
                  E-books, Templates &amp; Educational Materials
                </h2>
                <p className="font-body text-body-md text-light-on-surface-variant max-w-prose">
                  Every digital purchase is stored permanently in your OGS Market Customer Library with secure, time-stamped download links and version updates.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-gutter-md">
                {DIGITAL_SHOWCASE.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() =>
                      addToCart({
                        productId: item.id,
                        title: item.title,
                        division: 'digital',
                        category: 'Instant Download',
                        unitUsd: item.priceUsd,
                        qty: 1,
                        iconName: 'download',
                        subtitle: `${item.meta} • Delivered to Customer Library`,
                      })
                    }
                    className="text-left rounded bg-light-surface p-gutter-md border border-light-outline-variant hover:border-light-primary transition-colors cursor-pointer"
                  >
                    <p className="font-title text-title-md text-light-on-surface">{item.title}</p>
                    <p className="font-body text-body-sm text-light-on-surface-variant mb-2">{item.meta}</p>
                    <span className="font-label text-label-lg text-light-primary tabular-nums">
                      {formatCurrency(item.priceUsd, currency)}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="lg:col-span-5 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg flex flex-col justify-between gap-gutter-md">
              <div className="flex items-center justify-between">
                <h2 className="font-headline text-headline-sm text-light-on-surface">Recently Viewed</h2>
                <span className="font-label text-label-sm text-light-on-surface-variant">Synced to session</span>
              </div>
              <div className="divide-y divide-light-outline-variant">
                {recentProducts.map((item) => (
                  <div key={item.id} className="py-3 flex items-center justify-between gap-gutter-md">
                    <button
                      type="button"
                      onClick={() => setSelectedProduct(item)}
                      className="flex items-center gap-gutter-sm text-left cursor-pointer"
                    >
                      <ResilientImage
                        src={item.imageUrl}
                        alt={item.title}
                        className="w-12 h-12 rounded object-cover border border-light-outline-variant"
                        fallbackIcon={item.iconName || 'inventory_2'}
                      />
                      <div>
                        <p className="font-label text-label-lg text-light-on-surface hover:text-light-primary">
                          {item.title}
                        </p>
                        <p className="font-body text-body-sm text-light-on-surface-variant">
                          {item.division === 'physical'
                            ? `Physical • ${item.category}`
                            : item.division === 'digital'
                              ? 'Digital • Instant'
                              : 'Authorised • Subscription'}
                        </p>
                      </div>
                    </button>
                    <span className="font-label text-label-lg text-light-on-surface tabular-nums">
                      {formatCurrency(item.priceUsd, currency)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Customer Trust Section */}
        <section className="bg-light-surface-container-low border-y border-light-outline-variant py-gutter-xl">
          <div className="max-w-[1360px] mx-auto px-gutter-md lg:px-gutter-xl">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-lg">
              {[
                {
                  icon: 'verified_user',
                  title: 'Verified Checkout',
                  desc: 'Encrypted payment processing with transparent currency conversion.',
                },
                {
                  icon: 'local_shipping',
                  title: 'International Delivery',
                  desc: 'Tracked shipping across Nigeria, UK, and US.',
                },
                {
                  icon: 'reviews',
                  title: 'Verified Reviews',
                  desc: 'Every product rating comes from confirmed OGS Market buyers.',
                },
                {
                  icon: 'support_agent',
                  title: 'Live & WhatsApp Support',
                  desc: 'Fast ticket resolution, clear refund approvals, and live chat.',
                },
              ].map((pillar) => (
                <div key={pillar.title} className="flex items-start gap-gutter-md">
                  <div className="w-10 h-10 rounded-full bg-light-surface-container text-light-primary flex items-center justify-center shrink-0">
                    <span className="material-symbols-outlined text-title-lg" aria-hidden="true">
                      {pillar.icon}
                    </span>
                  </div>
                  <div>
                    <h3 className="font-title text-title-md text-light-on-surface">{pillar.title}</h3>
                    <p className="font-body text-body-sm text-light-on-surface-variant text-balance">
                      {pillar.desc}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Newsletter Subscription */}
        <section className="max-w-[1360px] mx-auto px-gutter-md lg:px-gutter-xl py-section">
          <div className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-lg lg:p-gutter-xl flex flex-col lg:flex-row items-start lg:items-center justify-between gap-gutter-lg">
            <div>
              <h2 className="font-headline text-headline-sm text-light-on-surface mb-1">
                Get OGS Market Restock &amp; Offer Alerts
              </h2>
              <p className="font-body text-body-md text-light-on-surface-variant">
                Weekly drops across physical products, digital kits, and authorised subscription deals.
              </p>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newsletterEmail.trim()) return;
                if (!newsletterConsent) {
                  setNewsletterFeedback({
                    ok: false,
                    text: 'Please confirm you want to receive promotional emails from OGS Market.',
                  });
                  return;
                }
                setNewsletterSubmitting(true);
                setNewsletterFeedback(null);
                try {
                  const res = await fetch('/api/marketing/newsletter/subscribe', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      email: newsletterEmail.trim(),
                      marketCode: CURRENCIES[currency].marketCode,
                      consentAccepted: true,
                      consentSource: 'homepage_newsletter',
                    }),
                  });
                  const json = (await res.json()) as { ok?: boolean; message?: string; error?: string };
                  if (!res.ok || !json.ok) {
                    setNewsletterFeedback({ ok: false, text: json.error || 'Could not subscribe right now.' });
                  } else {
                    setNewsletterFeedback({
                      ok: true,
                      text: json.message || 'Marketing consent recorded.',
                    });
                    setNewsletterEmail('');
                    setNewsletterConsent(false);
                  }
                } catch {
                  setNewsletterFeedback({ ok: false, text: 'Network error. Please try again.' });
                } finally {
                  setNewsletterSubmitting(false);
                }
              }}
              className="w-full lg:w-auto flex flex-col gap-2"
            >
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-gutter-sm">
                <label htmlFor="newsletter-email" className="sr-only">
                  Email address
                </label>
                <input
                  id="newsletter-email"
                  type="email"
                  required
                  value={newsletterEmail}
                  onChange={(e) => setNewsletterEmail(e.target.value)}
                  placeholder="Enter your email address"
                  className="w-full sm:w-72 rounded border border-light-outline-variant bg-light-surface px-gutter-md py-2.5 font-body text-body-md text-light-on-surface placeholder:text-light-outline focus:border-light-primary focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={newsletterSubmitting}
                  className="px-gutter-lg py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container transition-colors duration-150 disabled:opacity-60 cursor-pointer shrink-0"
                >
                  {newsletterSubmitting ? 'Saving…' : 'Subscribe'}
                </button>
              </div>
              <label className="flex items-start gap-2 font-body text-body-xs text-light-on-surface-variant cursor-pointer max-w-md">
                <input
                  type="checkbox"
                  checked={newsletterConsent}
                  onChange={(e) => setNewsletterConsent(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  I agree to receive promotional updates from OGS Market. You can{' '}
                  <button
                    type="button"
                    onClick={() => navigate('unsubscribe')}
                    className="underline text-light-primary cursor-pointer"
                  >
                    unsubscribe
                  </button>{' '}
                  at any time.
                </span>
              </label>
            </form>
          </div>
          {newsletterFeedback && (
            <p
              role="status"
              className={`mt-2 font-body text-body-sm ${newsletterFeedback.ok ? 'text-success' : 'text-error'}`}
            >
              {newsletterFeedback.text}
            </p>
          )}
        </section>
      </main>

      {/* Professional Footer */}
      <footer className="border-t border-light-outline-variant bg-light-surface-container-low">
        <div className="max-w-[1360px] mx-auto px-gutter-md lg:px-gutter-xl py-gutter-xl grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-xl">
          <div>
            <div className="flex items-center gap-gutter-sm mb-gutter-md">
              <ResilientImage
                src={BRAND_LOGO_URL}
                alt="OGS Market logo"
                className="w-8 h-8 rounded object-cover border border-light-outline-variant"
                fallbackIcon="storefront"
              />
              <span className="font-headline text-title-lg text-light-on-surface">OGS Market</span>
            </div>
            <p className="font-body text-body-sm text-light-on-surface-variant mb-gutter-md text-balance">
              Single-owner international marketplace for physical goods, instant digital downloads, and authorised digital subscriptions.
            </p>
            <p className="font-body text-body-sm text-light-on-surface-variant text-balance">
              Active Markets: Nigeria, United Kingdom, United States.
            </p>
          </div>

          <div>
            <h3 className="font-title text-title-md text-light-on-surface mb-gutter-md">Marketplace</h3>
            <ul className="space-y-2 font-body text-body-sm text-light-on-surface-variant">
              <li>
                <button
                  type="button"
                  onClick={() => {
                    setDivisionFilter('physical');
                    scrollToSection('trending-products');
                  }}
                  className="hover:text-light-primary cursor-pointer"
                >
                  Physical Products
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => scrollToSection('digital-products-section')}
                  className="hover:text-light-primary cursor-pointer"
                >
                  Digital Products
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => scrollToSection('subscriptions-section')}
                  className="hover:text-light-primary cursor-pointer"
                >
                  Subscription Products
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => scrollToSection('special-offers')}
                  className="hover:text-light-primary cursor-pointer"
                >
                  Special Offers
                </button>
              </li>
            </ul>
            <h4 className="font-label text-label-xs text-light-on-surface mt-4 mb-2 uppercase tracking-wider">
              Target Markets
            </h4>
            <div className="flex flex-wrap gap-x-3 gap-y-1 font-body text-body-xs text-light-on-surface-variant">
              {[
                { slug: 'nigeria', label: 'Nigeria' },
                { slug: 'united-kingdom', label: 'UK' },
                { slug: 'united-states', label: 'US' },
              ].map((m) => (
                <button
                  key={m.slug}
                  type="button"
                  onClick={() => navigate('market', { marketSlug: m.slug })}
                  className="hover:text-light-primary cursor-pointer"
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <h3 className="font-title text-title-md text-light-on-surface mb-gutter-md">Customer Care</h3>
            <ul className="space-y-2 font-body text-body-sm text-light-on-surface-variant">
              <li>
                <button
                  type="button"
                  onClick={() => navigate('account')}
                  className="hover:text-light-primary cursor-pointer"
                >
                  My Account &amp; Library
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => navigate('checkout')}
                  className="hover:text-light-primary cursor-pointer"
                >
                  Shopping Cart &amp; Checkout
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => navigate('auth')}
                  className="hover:text-light-primary cursor-pointer"
                >
                  Sign In / Sign Out
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => navigate('support')}
                  className="hover:text-light-primary cursor-pointer"
                >
                  FAQ &amp; Support Centre
                </button>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="font-title text-title-md text-light-on-surface mb-gutter-md">Operations &amp; Policies</h3>
            <ul className="space-y-2 font-body text-body-sm text-light-on-surface-variant">
              <li>
                <button
                  type="button"
                  onClick={() => {
                    setLegalTab('privacy');
                    setLegalOpen(true);
                  }}
                  className="hover:text-light-primary cursor-pointer"
                >
                  Privacy Policy
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => {
                    setLegalTab('terms');
                    setLegalOpen(true);
                  }}
                  className="hover:text-light-primary cursor-pointer"
                >
                  Terms &amp; Conditions
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => {
                    setLegalTab('refunds');
                    setLegalOpen(true);
                  }}
                  className="hover:text-light-primary cursor-pointer"
                >
                  Refund &amp; Return Policy
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => {
                    setLegalTab('shipping');
                    setLegalOpen(true);
                  }}
                  className="hover:text-light-primary cursor-pointer"
                >
                  International Delivery Info
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => {
                    setLegalTab('digital');
                    setLegalOpen(true);
                  }}
                  className="hover:text-light-primary cursor-pointer"
                >
                  Digital Product Terms
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => {
                    setLegalTab('subscriptions');
                    setLegalOpen(true);
                  }}
                  className="hover:text-light-primary cursor-pointer"
                >
                  Subscription Terms
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => {
                    setLegalTab('contact');
                    setLegalOpen(true);
                  }}
                  className="hover:text-light-primary cursor-pointer"
                >
                  Contact &amp; Support
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => navigate('admin-login')}
                  className="hover:text-light-primary cursor-pointer"
                >
                  Admin Sign In
                </button>
              </li>
            </ul>
          </div>
        </div>

        <div className="border-t border-light-outline-variant bg-light-surface pb-24">
          <div className="max-w-[1360px] mx-auto px-gutter-md lg:px-gutter-xl py-gutter-md flex flex-wrap items-center justify-between gap-gutter-sm font-body text-body-sm text-light-on-surface-variant">
            <span>© 2026 OGS Market. All rights reserved.</span>
            <span>
              Displayed local currencies are estimates; actual payment gateway settlement currency is confirmed at checkout.
            </span>
          </div>
        </div>
      </footer>

      <LegalPoliciesModal
        open={legalOpen}
        initialTab={legalTab}
        onClose={() => setLegalOpen(false)}
        onOpenSupport={() => {
          setLegalOpen(false);
          navigate('support');
        }}
      />

      {/* Quick Product Detail Modal */}
      {selectedProduct && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={selectedProduct.title}
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setSelectedProduct(null)}
        >
          <div
            className="max-w-xl w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg shadow-xl space-y-gutter-md"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-gutter-md">
              <div>
                <p className="font-label text-label-md text-light-primary">
                  {selectedProduct.category} • {selectedProduct.division.toUpperCase()}
                </p>
                <h3 className="font-headline text-headline-sm text-light-on-surface">
                  {selectedProduct.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedProduct(null)}
                aria-label="Close product details"
                className="p-1.5 rounded border border-light-outline-variant text-light-on-surface-variant hover:text-light-on-surface cursor-pointer"
              >
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                  close
                </span>
              </button>
            </div>

            {selectedProduct.imageUrl && (
              <div className="w-full h-56 rounded-lg overflow-hidden bg-light-surface-container-low border border-light-outline-variant">
                <ResilientImage
                  src={selectedProduct.imageUrl}
                  alt={selectedProduct.title}
                  className="w-full h-full object-cover"
                />
              </div>
            )}

            <p className="font-body text-body-md text-light-on-surface-variant">
              {selectedProduct.description}
            </p>

            <div className="flex items-center justify-between pt-gutter-sm border-t border-light-outline-variant">
              <div>
                <span className="font-headline text-headline-md text-light-on-surface tabular-nums">
                  {formatCurrency(selectedProduct.priceUsd, currency)}
                </span>
                <p
                  className={`font-body text-body-sm ${
                    selectedProduct.division === 'physical' && selectedProduct.stockCount <= 0
                      ? 'text-light-error'
                      : 'text-success'
                  }`}
                >
                  {selectedProduct.division === 'physical' && selectedProduct.stockCount <= 0
                    ? 'Out of Stock / Unavailable'
                    : selectedProduct.availabilityLabel}
                </p>
              </div>
              <div className="flex items-center gap-gutter-sm">
                <button
                  type="button"
                  onClick={() => {
                    const id = selectedProduct.id;
                    setSelectedProduct(null);
                    openProduct(id);
                  }}
                  className="px-gutter-md py-2.5 rounded border border-light-primary bg-light-surface text-light-primary font-label text-label-md hover:bg-light-surface-container cursor-pointer"
                >
                  Full Product Page
                </button>
                <button
                  type="button"
                  disabled={selectedProduct.division === 'physical' && selectedProduct.stockCount <= 0}
                  onClick={() => {
                    handleAddProduct(selectedProduct);
                    setSelectedProduct(null);
                  }}
                  className="px-gutter-lg py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                >
                  {selectedProduct.division === 'physical' && selectedProduct.stockCount <= 0
                    ? 'Unavailable'
                    : 'Add to Cart'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Floating AI Shopping Assistant Drawer */}
      <div className="fixed bottom-6 right-6 z-50 flex flex-col items-end gap-gutter-sm">
        {aiOpen && (
          <div
            role="dialog"
            aria-label="OGS Market AI Shopping Assistant"
            className="w-80 sm:w-96 rounded-lg border border-light-outline-variant bg-light-surface shadow-xl overflow-hidden"
          >
            <div className="bg-light-primary text-light-on-primary px-gutter-md py-3 flex items-center justify-between">
              <div className="flex items-center gap-gutter-sm">
                <span className="material-symbols-outlined text-title-lg" aria-hidden="true">
                  auto_awesome
                </span>
                <div>
                  <p className="font-title text-title-md">OGS Market Assistant</p>
                  <p className="font-body text-body-sm text-light-on-primary-container">Ask in plain English</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAiOpen(false)}
                aria-label="Close AI Shopping Assistant"
                className="p-1 rounded hover:bg-light-primary-container cursor-pointer"
              >
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                  close
                </span>
              </button>
            </div>

            <div className="p-gutter-md space-y-3 max-h-72 overflow-y-auto bg-light-surface-container-low">
              {aiMessages.map((msg, idx) => (
                <div
                  key={idx}
                  className={`rounded-md p-3 font-body text-body-sm ${
                    msg.role === 'user'
                      ? 'bg-light-primary text-light-on-primary ml-6'
                      : msg.role === 'error'
                        ? 'bg-light-error-container text-light-on-error-container mr-4'
                        : 'bg-light-surface border border-light-outline-variant text-light-on-surface mr-4'
                  }`}
                >
                  {msg.text}
                </div>
              ))}
              {aiLoading && (
                <div className="rounded-md bg-light-surface border border-light-outline-variant p-3 font-body text-body-sm text-light-on-surface-variant mr-4">
                  Searching catalog...
                </div>
              )}
            </div>

            <form
              onSubmit={handleAiSubmit}
              className="p-gutter-sm bg-light-surface border-t border-light-outline-variant flex items-center gap-gutter-xs"
            >
              <label htmlFor="ai-chat-input" className="sr-only">
                Describe what you need
              </label>
              <input
                id="ai-chat-input"
                type="text"
                value={aiInput}
                onChange={(e) => setAiInput(e.target.value)}
                placeholder="Describe what you need..."
                className="flex-1 rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2 font-body text-body-sm text-light-on-surface focus:border-light-primary focus:outline-none"
              />
              <button
                type="submit"
                disabled={aiLoading}
                aria-label="Send message"
                className="inline-flex items-center justify-center w-9 h-9 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container cursor-pointer disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                  send
                </span>
              </button>
            </form>
          </div>
        )}

        <button
          type="button"
          onClick={() => setAiOpen((o) => !o)}
          className="inline-flex items-center gap-gutter-xs px-gutter-md py-3 rounded-full bg-light-primary text-light-on-primary shadow-lg hover:bg-light-primary-container transition-colors duration-150 cursor-pointer"
        >
          <span className="material-symbols-outlined text-title-md" aria-hidden="true">
            auto_awesome
          </span>
          <span className="font-label text-label-lg">AI Assistant</span>
        </button>
      </div>
    </div>
  );
}
