import { useEffect, useMemo, useState } from 'react';
import {
  CURRENCIES,
  formatCurrency,
  isProductVisibleInMarket,
  suggestCatalogCorrection,
} from '../data/catalog';
import type { DivisionType, ProductItem } from '../data/catalog';
import { useStore } from '../context/StoreContext';
import { ResilientImage } from './ResilientImage';
import { MarketplaceHeader } from './MarketplaceHeader';

type SortOption = 'popular' | 'price_asc' | 'price_desc' | 'rating' | 'newest';

const PAGE_SIZE = 8;

export function CatalogView() {
  const {
    navigate,
    openProduct,
    catalogPreset,
    currency,
    getProductCurrencyPrice,
    formatProductPrice,
    products,
    categories,
    wishlistIds,
    compareIds,
    addToCart,
    toggleWishlist,
    toggleCompare,
  } = useStore();

  const [division, setDivision] = useState<'all' | DivisionType>(
    catalogPreset.division ?? 'all',
  );
  const [selectedCategory, setSelectedCategory] = useState<string | null>(
    catalogPreset.category ?? null,
  );
  const [selectedSubcategory, setSelectedSubcategory] = useState<string | null>(
    catalogPreset.subcategory ?? null,
  );
  const [searchQuery, setSearchQuery] = useState(catalogPreset.query ?? '');
  const [offersOnly, setOffersOnly] = useState(Boolean(catalogPreset.offersOnly));

  const [selectedBrand, setSelectedBrand] = useState<string>('all');
  const [availabilityFilter, setAvailabilityFilter] = useState<'all' | 'in_stock' | 'instant'>('all');
  const [minRating, setMinRating] = useState<number>(0);
  const [minPriceUsd, setMinPriceUsd] = useState<string>('');
  const [maxPriceUsd, setMaxPriceUsd] = useState<string>('');
  const [sortBy, setSortBy] = useState<SortOption>(catalogPreset.sort ?? 'popular');
  const [page, setPage] = useState<number>(1);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [smartResult, setSmartResult] = useState<{
    query: string;
    parsedIntents: string[];
    resultCount: number;
    results: { id: string; title: string; priceUsd: number; availabilityLabel: string; inStock: boolean; division: string; category: string }[];
  } | null>(null);
  const [smartLoading, setSmartLoading] = useState(false);

  async function runSmartDiscovery(q: string) {
    const trimmed = q.trim();
    if (!trimmed) {
      setSmartResult(null);
      return;
    }
    setSmartLoading(true);
    setSearchQuery(trimmed);
    try {
      const market = CURRENCIES[currency].marketCode;
      const res = await fetch(`/api/catalog/smart-search?q=${encodeURIComponent(trimmed)}&market=${encodeURIComponent(market)}`);
      if (res.ok) {
        const json = await res.json();
        setSmartResult(json);
      }
    } catch {
      // Fall back to client-side filtering seamlessly
    } finally {
      setSmartLoading(false);
    }
  }

  // Sync preset when navigated to catalog via division/category shortcuts
  useEffect(() => {
    setDivision(catalogPreset.division ?? 'all');
    setSelectedCategory(catalogPreset.category ?? null);
    setSelectedSubcategory(catalogPreset.subcategory ?? null);
    if (catalogPreset.query !== undefined) {
      setSearchQuery(catalogPreset.query);
    }
    setSortBy(catalogPreset.sort ?? 'popular');
    setOffersOnly(Boolean(catalogPreset.offersOnly));
    setPage(1);
  }, [catalogPreset]);

  const visibleCategories = useMemo(
    () =>
      categories.filter(
        (c) => c.active && (division === 'all' || c.division === division),
      ),
    [categories, division],
  );

  const availableBrands = useMemo(() => {
    const brands = new Set<string>();
    for (const p of products) {
      if (!isProductVisibleInMarket(p, currency)) continue;
      if (division !== 'all' && p.division !== division) continue;
      if (p.brand) brands.add(p.brand);
    }
    return Array.from(brands).sort();
  }, [products, currency, division]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const minP = minPriceUsd ? Number(minPriceUsd) : null;
    const maxP = maxPriceUsd ? Number(maxPriceUsd) : null;

    const list = products.filter((p) => {
      if (!isProductVisibleInMarket(p, currency)) return false;
      if (offersOnly && !p.badge) return false;
      if (division !== 'all' && p.division !== division) return false;
      if (selectedCategory) {
        const catMatch =
          p.category.toLowerCase() === selectedCategory.toLowerCase() ||
          (selectedCategory === 'Home & Kitchen' &&
            (p.category === 'Appliances' || p.category === 'Furniture')) ||
          (selectedCategory === 'Fashion' &&
            (p.category === 'Bags' || p.category === 'Shoes')) ||
          (selectedCategory === 'E-Books & Kits' && p.division === 'digital') ||
          (selectedCategory === 'Subscriptions' && p.division === 'subscription');
        if (!catMatch) return false;
      }
      if (selectedSubcategory) {
        const subMatch =
          p.subcategory?.toLowerCase() === selectedSubcategory.toLowerCase() ||
          p.category.toLowerCase() === selectedSubcategory.toLowerCase();
        if (!subMatch) return false;
      }
      if (selectedBrand !== 'all' && p.brand !== selectedBrand) return false;
      if (availabilityFilter === 'in_stock' && p.stockCount <= 0) return false;
      if (availabilityFilter === 'instant' && p.division === 'physical') return false;
      if (minRating > 0 && p.rating < minRating) return false;
      if (minP !== null && !Number.isNaN(minP) && p.priceUsd < minP) return false;
      if (maxP !== null && !Number.isNaN(maxP) && p.priceUsd > maxP) return false;

      if (q) {
        const hay = `${p.title} ${p.category} ${p.subcategory || ''} ${p.brand || ''} ${p.division} ${p.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      if (sortBy === 'price_asc') return a.priceUsd - b.priceUsd;
      if (sortBy === 'price_desc') return b.priceUsd - a.priceUsd;
      if (sortBy === 'rating') return b.rating - a.rating || b.reviewsCount - a.reviewsCount;
      if (sortBy === 'newest') return (b.createdOrder || 0) - (a.createdOrder || 0);
      return b.reviewsCount - a.reviewsCount;
    });
    return sorted;
  }, [
    products,
    currency,
    division,
    offersOnly,
    selectedCategory,
    selectedSubcategory,
    selectedBrand,
    availabilityFilter,
    minRating,
    minPriceUsd,
    maxPriceUsd,
    searchQuery,
    sortBy,
  ]);

  const spellingSuggestion = useMemo(() => {
    if (!searchQuery.trim() || filteredProducts.length > 0) return null;
    return suggestCatalogCorrection(searchQuery, products.filter((p) => isProductVisibleInMarket(p, currency)));
  }, [searchQuery, filteredProducts.length, products, currency]);

  const totalPages = Math.max(1, Math.ceil(filteredProducts.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedProducts = useMemo(
    () => filteredProducts.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filteredProducts, safePage],
  );

  function resetAllFilters() {
    setDivision('all');
    setSelectedCategory(null);
    setSelectedSubcategory(null);
    setSelectedBrand('all');
    setAvailabilityFilter('all');
    setMinRating(0);
    setMinPriceUsd('');
    setMaxPriceUsd('');
    setSearchQuery('');
    setPage(1);
  }

  function handleQuickAdd(p: ProductItem) {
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

  const pageHeading =
    division === 'physical'
      ? 'Physical Products Marketplace'
      : division === 'digital'
        ? 'Digital Products & Downloads'
        : division === 'subscription'
          ? 'Authorised Subscriptions'
          : 'All-Products Marketplace';

  const filterSidebar = (
    <div className="space-y-gutter-lg">
      {/* Division Tabs inside Sidebar */}
      <div>
        <h3 className="font-title text-title-md text-light-on-surface mb-gutter-sm">Division</h3>
        <div className="space-y-1.5">
          {(
            [
              { id: 'all', label: 'All Marketplace', count: products.filter((p) => isProductVisibleInMarket(p, currency)).length },
              {
                id: 'physical',
                label: 'Physical Goods',
                count: products.filter((p) => isProductVisibleInMarket(p, currency) && p.division === 'physical').length,
              },
              {
                id: 'digital',
                label: 'Digital Downloads',
                count: products.filter((p) => isProductVisibleInMarket(p, currency) && p.division === 'digital').length,
              },
              {
                id: 'subscription',
                label: 'Subscriptions',
                count: products.filter((p) => isProductVisibleInMarket(p, currency) && p.division === 'subscription').length,
              },
            ] as const
          ).map((item) => {
            const active = division === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setDivision(item.id);
                  setSelectedCategory(null);
                  setSelectedSubcategory(null);
                  setSelectedBrand('all');
                  setPage(1);
                }}
                className={`w-full flex items-center justify-between px-3 py-2 rounded font-label text-label-md cursor-pointer ${
                  active
                    ? 'bg-light-primary text-light-on-primary'
                    : 'bg-light-surface-container-low text-light-on-surface hover:bg-light-surface-container'
                }`}
              >
                <span>{item.label}</span>
                <span className="tabular-nums opacity-80">{item.count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Category & Subcategory Tree */}
      <div className="border-t border-light-outline-variant pt-gutter-md">
        <h3 className="font-title text-title-md text-light-on-surface mb-gutter-sm">
          Categories &amp; Subcategories
        </h3>
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => {
              setSelectedCategory(null);
              setSelectedSubcategory(null);
              setPage(1);
            }}
            className={`w-full text-left px-3 py-1.5 rounded font-label text-label-md cursor-pointer ${
              !selectedCategory
                ? 'bg-light-surface-container text-light-primary'
                : 'text-light-on-surface-variant hover:text-light-primary'
            }`}
          >
            All Categories
          </button>
          {visibleCategories.map((cat) => {
            const activeCat = selectedCategory?.toLowerCase() === cat.name.toLowerCase();
            return (
              <div key={cat.id} className="space-y-1">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCategory(activeCat ? null : cat.name);
                    setSelectedSubcategory(null);
                    setPage(1);
                  }}
                  className={`w-full flex items-center justify-between px-3 py-1.5 rounded font-label text-label-md cursor-pointer ${
                    activeCat
                      ? 'bg-light-surface-container text-light-primary'
                      : 'text-light-on-surface hover:bg-light-surface-container-low'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-body-md text-light-primary" aria-hidden="true">
                      {cat.icon}
                    </span>
                    {cat.name}
                  </span>
                </button>
                {activeCat && cat.subcategories.length > 0 && (
                  <div className="pl-7 space-y-1">
                    {cat.subcategories.map((sub) => {
                      const activeSub = selectedSubcategory === sub;
                      return (
                        <button
                          key={sub}
                          type="button"
                          onClick={() => {
                            setSelectedSubcategory(activeSub ? null : sub);
                            setPage(1);
                          }}
                          className={`block w-full text-left px-2.5 py-1 rounded font-body text-body-sm cursor-pointer ${
                            activeSub
                              ? 'bg-light-primary text-light-on-primary font-medium'
                              : 'text-light-on-surface-variant hover:text-light-primary'
                          }`}
                        >
                          {sub}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Price Range (USD Base) */}
      <div className="border-t border-light-outline-variant pt-gutter-md">
        <h3 className="font-title text-title-md text-light-on-surface mb-gutter-sm">
          Price Filter (USD Equivalent)
        </h3>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label htmlFor="min-price-usd" className="block font-label text-label-sm text-light-on-surface-variant mb-1">
              Min ($)
            </label>
            <input
              id="min-price-usd"
              type="number"
              min="0"
              value={minPriceUsd}
              onChange={(e) => {
                setMinPriceUsd(e.target.value);
                setPage(1);
              }}
              placeholder="0"
              className="w-full rounded border border-light-outline-variant bg-light-surface px-2.5 py-1.5 font-body text-body-sm"
            />
          </div>
          <div>
            <label htmlFor="max-price-usd" className="block font-label text-label-sm text-light-on-surface-variant mb-1">
              Max ($)
            </label>
            <input
              id="max-price-usd"
              type="number"
              min="0"
              value={maxPriceUsd}
              onChange={(e) => {
                setMaxPriceUsd(e.target.value);
                setPage(1);
              }}
              placeholder="1000"
              className="w-full rounded border border-light-outline-variant bg-light-surface px-2.5 py-1.5 font-body text-body-sm"
            />
          </div>
        </div>
      </div>

      {/* Brand Filter */}
      {availableBrands.length > 0 && (
        <div className="border-t border-light-outline-variant pt-gutter-md">
          <label htmlFor="brand-filter" className="block font-title text-title-md text-light-on-surface mb-gutter-sm">
            Brand
          </label>
          <select
            id="brand-filter"
            value={selectedBrand}
            onChange={(e) => {
              setSelectedBrand(e.target.value);
              setPage(1);
            }}
            className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
          >
            <option value="all">All Brands</option>
            {availableBrands.map((brand) => (
              <option key={brand} value={brand}>
                {brand}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Availability & Rating */}
      <div className="border-t border-light-outline-variant pt-gutter-md space-y-gutter-md">
        <div>
          <h3 className="font-title text-title-md text-light-on-surface mb-gutter-sm">Availability</h3>
          <div className="space-y-1.5 font-body text-body-sm">
            {(
              [
                { id: 'all', label: 'All Availability' },
                { id: 'in_stock', label: 'In Stock Only' },
                { id: 'instant', label: 'Instant Digital / Subscription' },
              ] as const
            ).map((opt) => (
              <label key={opt.id} className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="availability-filter"
                  checked={availabilityFilter === opt.id}
                  onChange={() => {
                    setAvailabilityFilter(opt.id);
                    setPage(1);
                  }}
                  className="text-light-primary focus:ring-light-primary"
                />
                <span>{opt.label}</span>
              </label>
            ))}
          </div>
        </div>

        <div>
          <h3 className="font-title text-title-md text-light-on-surface mb-gutter-sm">
            Minimum Customer Rating
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {[0, 4.5, 4.8].map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => {
                  setMinRating(r);
                  setPage(1);
                }}
                className={`px-3 py-1 rounded-full border font-label text-label-sm cursor-pointer ${
                  minRating === r
                    ? 'border-light-primary bg-light-surface-container text-light-primary'
                    : 'border-light-outline-variant text-light-on-surface-variant'
                }`}
              >
                {r === 0 ? 'Any Rating' : `${r}+ ★`}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={resetAllFilters}
          className="w-full py-2 rounded border border-light-outline-variant text-light-on-surface hover:border-light-primary font-label text-label-md cursor-pointer"
        >
          Reset All Filters
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col bg-light-surface pb-24">
      <MarketplaceHeader
        showSearch={true}
        searchQuery={searchQuery}
        onSearchChange={(val) => {
          setSearchQuery(val);
          setPage(1);
        }}
        onSearchSubmit={(q, scope) => {
          setSearchQuery(q);
          if (scope.startsWith('division:')) {
            setDivision(scope.replace('division:', '') as DivisionType);
            setSelectedCategory(null);
            setSelectedSubcategory(null);
          } else if (scope.startsWith('category:')) {
            setDivision('all');
            setSelectedCategory(scope.replace('category:', ''));
            setSelectedSubcategory(null);
          }
          setPage(1);
        }}
      />

      <main className="flex-1 max-w-[1360px] w-full mx-auto px-gutter-md lg:px-gutter-xl py-gutter-lg">
        {/* Breadcrumb & Header */}
        <div className="flex flex-wrap items-end justify-between gap-gutter-md mb-gutter-lg pb-gutter-md border-b border-light-outline-variant">
          <div>
            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 font-body text-body-sm text-light-on-surface-variant mb-1">
              <button
                type="button"
                onClick={() => navigate('home')}
                className="hover:text-light-primary cursor-pointer"
              >
                Home
              </button>
              <span>/</span>
              <span className="text-light-on-surface font-medium">{pageHeading}</span>
              {selectedCategory && (
                <>
                  <span>/</span>
                  <span className="text-light-primary">{selectedCategory}</span>
                </>
              )}
            </nav>
            <h1 className="font-headline text-headline-lg text-light-on-surface">{pageHeading}</h1>
            <p className="font-body text-body-md text-light-on-surface-variant">
              Browse verified physical inventory, instant digital downloads, and authorised software plans in {CURRENCIES[currency].country}.
            </p>
          </div>

          <div className="flex items-center gap-gutter-sm">
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((v) => !v)}
              className="lg:hidden inline-flex items-center gap-1.5 px-3 py-2 rounded border border-light-outline-variant bg-light-surface font-label text-label-md cursor-pointer"
            >
              <span className="material-symbols-outlined text-title-md text-light-primary" aria-hidden="true">
                tune
              </span>
              <span>Filters</span>
            </button>

            <label htmlFor="catalog-sort" className="sr-only">
              Sort products
            </label>
            <select
              id="catalog-sort"
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value as SortOption);
                setPage(1);
              }}
              className="rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-label text-label-md text-light-on-surface focus:border-light-primary focus:outline-none cursor-pointer"
            >
              <option value="popular">Sort: Popularity</option>
              <option value="price_asc">Price: Low to High</option>
              <option value="price_desc">Price: High to Low</option>
              <option value="rating">Highest Rated</option>
              <option value="newest">Newest Arrivals</option>
            </select>
          </div>
        </div>

        {/* Smart Natural-Language Discovery Hints */}
        <div className="mb-gutter-md p-3 rounded-lg border border-light-outline-variant bg-light-surface-container-low space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-label text-label-sm text-light-on-surface-variant">
              Smart Product Discovery — try natural-language queries:
            </span>
            {smartResult && (
              <button
                type="button"
                onClick={() => setSmartResult(null)}
                className="font-label text-label-sm text-light-primary hover:underline cursor-pointer"
              >
                Clear Smart Results
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {[
              'Find affordable wireless headphones',
              'Office chairs for small spaces',
              'Digital products for business administration',
              'Available subscription products',
            ].map((prompt) => (
              <button
                key={prompt}
                type="button"
                onClick={() => void runSmartDiscovery(prompt)}
                className="px-2.5 py-1 rounded border border-light-outline-variant bg-light-surface hover:border-light-primary font-body text-body-sm text-light-on-surface cursor-pointer"
              >
                {prompt}
              </button>
            ))}
          </div>
          {smartLoading && (
            <p className="font-body text-body-sm text-light-on-surface-variant">Searching live catalogue…</p>
          )}
          {smartResult && !smartLoading && (
            <div className="pt-2 border-t border-light-outline-variant space-y-1.5">
              <p className="font-body text-body-sm text-light-on-surface">
                <strong>{smartResult.resultCount}</strong> real catalogue match(es) for &ldquo;{smartResult.query}&rdquo;
                {smartResult.parsedIntents.length > 0 && ` • Detected: ${smartResult.parsedIntents.join(', ')}`}
              </p>
              {smartResult.results.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {smartResult.results.slice(0, 6).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => openProduct(item.id)}
                      className="px-2.5 py-1 rounded border border-light-primary bg-light-surface text-left font-body text-body-sm cursor-pointer"
                    >
                      {item.title} ({formatProductPrice(item.id, currency)}) — {item.inStock ? 'Available' : 'Unavailable'}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Spelling Suggestion Banner */}
        {spellingSuggestion && (
          <div className="mb-gutter-lg rounded-md border border-light-primary bg-light-surface-container-low px-gutter-md py-3 flex flex-wrap items-center justify-between gap-2">
            <p className="font-body text-body-md text-light-on-surface">
              No exact matches for <strong>&ldquo;{searchQuery}&rdquo;</strong>. Did you mean{' '}
              <button
                type="button"
                onClick={() => {
                  setSearchQuery(spellingSuggestion);
                  setPage(1);
                }}
                className="font-semibold text-light-primary underline cursor-pointer"
              >
                {spellingSuggestion}
              </button>
              ?
            </p>
            <button
              type="button"
              onClick={resetAllFilters}
              className="font-label text-label-md text-light-primary hover:underline cursor-pointer"
            >
              Show all items
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-start">
          {/* Desktop Sidebar */}
          <aside className="hidden lg:block lg:col-span-3 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg sticky top-24">
            {filterSidebar}
          </aside>

          {/* Mobile Collapsible Filters */}
          {mobileFiltersOpen && (
            <div className="lg:hidden rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg mb-gutter-md">
              {filterSidebar}
            </div>
          )}

          {/* Product Results Grid */}
          <div className="lg:col-span-9 space-y-gutter-lg">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Showing <strong className="text-light-on-surface tabular-nums">{filteredProducts.length}</strong> results
                {searchQuery ? ` matching "${searchQuery}"` : ''}
              </p>
              <p className="font-mono text-mono-sm text-light-primary">
                Page {safePage} of {totalPages}
              </p>
            </div>

            {pagedProducts.length === 0 ? (
              <div className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-xl text-center space-y-gutter-sm">
                <span className="material-symbols-outlined text-display-lg text-light-primary" aria-hidden="true">
                  search_off
                </span>
                <h2 className="font-headline text-headline-sm text-light-on-surface">
                  No products match your filters
                </h2>
                <p className="font-body text-body-md text-light-on-surface-variant">
                  Adjust price, brand, category, or clear your search term.
                </p>
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="px-gutter-lg py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
                >
                  Clear All Filters
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-gutter-lg">
                {pagedProducts.map((product) => {
                  const isWishlisted = wishlistIds.includes(product.id);
                  const isCompared = compareIds.includes(product.id);
                  return (
                    <article
                      key={product.id}
                      className="flex flex-col justify-between rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md hover:shadow-md transition-shadow"
                    >
                      <div>
                        <div className="relative aspect-square rounded bg-light-surface-container-low overflow-hidden mb-gutter-md">
                          <button
                            type="button"
                            onClick={() => openProduct(product.id)}
                            className="w-full h-full block cursor-pointer"
                            aria-label={`View ${product.title}`}
                          >
                            <ResilientImage
                              src={product.imageUrl}
                              alt={product.title}
                              className="w-full h-full object-cover"
                              fallbackIcon={product.iconName || 'inventory_2'}
                            />
                          </button>

                          {product.badge && (
                            <span className="absolute top-2.5 left-2.5 px-2.5 py-0.5 rounded-full bg-light-surface text-light-on-surface border border-light-outline-variant font-label text-label-sm">
                              {product.badge}
                            </span>
                          )}

                          <button
                            type="button"
                            onClick={() => toggleWishlist(product.id)}
                            aria-label={`Toggle wishlist for ${product.title}`}
                            className={`absolute top-2.5 right-2.5 w-8 h-8 rounded-full bg-light-surface border border-light-outline-variant flex items-center justify-center cursor-pointer ${
                              isWishlisted ? 'text-light-primary' : 'text-light-on-surface-variant'
                            }`}
                          >
                            <span
                              className={`material-symbols-outlined text-title-md ${isWishlisted ? 'material-symbols-filled' : ''}`}
                              aria-hidden="true"
                            >
                              favorite
                            </span>
                          </button>
                        </div>

                        <p className="font-body text-body-sm text-light-on-surface-variant mb-0.5">
                          {product.brand ? `${product.brand} • ` : ''}
                          {product.category}
                        </p>
                        <button
                          type="button"
                          onClick={() => openProduct(product.id)}
                          className="text-left font-title text-title-md text-light-on-surface hover:text-light-primary cursor-pointer"
                        >
                          {product.title}
                        </button>

                        <div className="flex items-center gap-1 my-2">
                          <span className="material-symbols-outlined material-symbols-filled text-body-md text-warning" aria-hidden="true">
                            star
                          </span>
                          <span className="font-label text-label-md tabular-nums">{product.rating.toFixed(1)}</span>
                          <span className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
                            ({product.reviewsCount} verified)
                          </span>
                        </div>

                        <div className="flex items-baseline justify-between mb-gutter-md">
                          <span className={`font-headline text-headline-sm tabular-nums ${getProductCurrencyPrice(product.id, currency) === null ? 'text-light-error text-body-sm font-label' : 'text-light-on-surface'}`}>
                            {formatProductPrice(product.id, currency)}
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

                      <div className="pt-gutter-sm border-t border-light-outline-variant flex items-center gap-2">
                        <button
                          type="button"
                          disabled={product.division === 'physical' && product.stockCount <= 0}
                          onClick={() => handleQuickAdd(product)}
                          className="flex-1 py-2 px-3 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                        >
                          {product.division === 'physical' && product.stockCount <= 0
                            ? 'Unavailable'
                            : product.division === 'subscription'
                              ? 'Subscribe'
                              : 'Add to Cart'}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleCompare(product.id)}
                          aria-pressed={isCompared}
                          title="Compare product"
                          className={`px-2.5 py-2 rounded border font-label text-label-sm cursor-pointer ${
                            isCompared
                              ? 'border-light-primary bg-light-surface-container text-light-primary'
                              : 'border-light-outline-variant text-light-on-surface-variant hover:border-light-primary'
                          }`}
                        >
                          <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                            compare_arrows
                          </span>
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {/* Pagination */}
            {totalPages > 1 && (
              <nav aria-label="Catalog pagination" className="flex items-center justify-center gap-2 pt-gutter-md">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 rounded border border-light-outline-variant font-label text-label-md disabled:opacity-40 cursor-pointer"
                >
                  Previous
                </button>
                {Array.from({ length: totalPages }, (_, idx) => idx + 1).map((num) => (
                  <button
                    key={num}
                    type="button"
                    onClick={() => setPage(num)}
                    className={`w-9 h-9 rounded font-label text-label-md tabular-nums cursor-pointer ${
                      num === safePage
                        ? 'bg-light-primary text-light-on-primary'
                        : 'border border-light-outline-variant text-light-on-surface hover:bg-light-surface-container-low'
                    }`}
                  >
                    {num}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="px-3 py-1.5 rounded border border-light-outline-variant font-label text-label-md disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </nav>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
