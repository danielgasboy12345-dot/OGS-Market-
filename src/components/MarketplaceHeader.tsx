import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BRAND_LOGO_URL,
  CURRENCIES,
  formatCurrency,
  isProductVisibleInMarket,
  suggestCatalogCorrection,
} from '../data/catalog';
import type { CurrencyCode, DivisionType } from '../data/catalog';
import { useStore } from '../context/StoreContext';
import { ResilientImage } from './ResilientImage';
import { GuestOrderTrackingModal } from './GuestOrderTrackingModal';
import { PWAInstallButton } from './PWAInstallButton';

interface MarketplaceHeaderProps {
  showSearch?: boolean;
  searchQuery?: string;
  onSearchChange?: (value: string) => void;
  onSearchSubmit?: (query: string, scope: string) => void;
  onScrollToOffers?: () => void;
}

const POPULAR_TERMS: { label: string; scope: string; divisionLabel: string }[] = [
  { label: 'Canva Pro', scope: 'division:subscription', divisionLabel: 'Subscription' },
  { label: 'Wireless Headphones', scope: 'division:physical', divisionLabel: 'Physical' },
  { label: 'Notion Kit', scope: 'division:digital', divisionLabel: 'Digital' },
  { label: 'Ultrabook', scope: 'division:physical', divisionLabel: 'Physical' },
];

export function MarketplaceHeader({
  showSearch = true,
  searchQuery: controlledQuery,
  onSearchChange,
  onSearchSubmit,
  onScrollToOffers,
}: MarketplaceHeaderProps) {
  const {
    route,
    navigate,
    openCatalog,
    openProduct,
    currency,
    setCurrency,
    formatProductPrice,
    activeMarkets,
    products,
    categories,
    cart,
    clearDirectCheckout,
    recentSearches,
    addRecentSearch,
    clearRecentSearches,
    user,
    isAdmin,
    adminSessionVerified,
    signOutUser,
  } = useStore();

  const isOwnerAdminFallback = Boolean(
    user?.emailVerified &&
      user?.email?.trim().toLowerCase() === 'olamidegraphicstudio@gmail.com',
  );
  const showAdminConsoleEntry = Boolean(user && (isAdmin || isOwnerAdminFallback));

  const [localQuery, setLocalQuery] = useState(controlledQuery ?? '');
  const [searchScope, setSearchScope] = useState<string>('all');
  const [searchOpen, setSearchOpen] = useState(false);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerCategoriesOpen, setDrawerCategoriesOpen] = useState(false);
  const [guestTrackOpen, setGuestTrackOpen] = useState(false);

  const categoriesRef = useRef<HTMLDivElement | null>(null);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);

  const queryValue = controlledQuery !== undefined ? controlledQuery : localQuery;

  function updateQuery(next: string) {
    if (controlledQuery === undefined) {
      setLocalQuery(next);
    }
    onSearchChange?.(next);
  }

  const totalCartCount = useMemo(
    () => cart.reduce((sum, item) => sum + item.qty, 0),
    [cart],
  );

  // Close menus on outside click or Escape
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setCategoriesOpen(false);
        setSearchOpen(false);
        setDrawerOpen(false);
      }
    }
    function handlePointerDown(e: MouseEvent) {
      const target = e.target as Node;
      if (categoriesRef.current && !categoriesRef.current.contains(target)) {
        setCategoriesOpen(false);
      }
      if (searchBoxRef.current && !searchBoxRef.current.contains(target)) {
        setSearchOpen(false);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, []);

  const groupedCategories = useMemo(() => {
    const active = categories.filter((c) => c.active);
    return {
      physical: active.filter((c) => c.division === 'physical'),
      digital: active.filter((c) => c.division === 'digital'),
      subscription: active.filter((c) => c.division === 'subscription'),
    };
  }, [categories]);

  const scopedMatches = useMemo(() => {
    const q = queryValue.trim().toLowerCase();
    const list = products.filter((p) => {
      if (!isProductVisibleInMarket(p, currency)) return false;
      if (searchScope.startsWith('division:')) {
        const div = searchScope.replace('division:', '') as DivisionType;
        if (p.division !== div) return false;
      } else if (searchScope.startsWith('category:')) {
        const cat = searchScope.replace('category:', '').toLowerCase();
        if (p.category.toLowerCase() !== cat) return false;
      }
      if (!q) return true;
      const hay = `${p.title} ${p.category} ${p.subcategory || ''} ${p.brand || ''} ${p.division} ${p.description}`.toLowerCase();
      return hay.includes(q);
    });
    return list.slice(0, 6);
  }, [products, currency, queryValue, searchScope]);

  const spellingSuggestion = useMemo(() => {
    if (!queryValue.trim() || scopedMatches.length > 0) return null;
    return suggestCatalogCorrection(queryValue, products.filter((p) => isProductVisibleInMarket(p, currency)));
  }, [queryValue, scopedMatches.length, products, currency]);

  function executeSearch(term: string, scopeOverride?: string) {
    const trimmed = term.trim();
    const activeScope = scopeOverride ?? searchScope;
    if (trimmed) {
      addRecentSearch(trimmed);
    }
    setSearchOpen(false);

    if (onSearchSubmit) {
      onSearchSubmit(trimmed, activeScope);
      return;
    }

    let division: 'all' | DivisionType = 'all';
    let category: string | null = null;
    if (activeScope.startsWith('division:')) {
      division = activeScope.replace('division:', '') as DivisionType;
    } else if (activeScope.startsWith('category:')) {
      const catName = activeScope.replace('category:', '');
      category = catName;
      const matchedCat = categories.find(
        (c) => c.name.toLowerCase() === catName.toLowerCase(),
      );
      if (matchedCat) division = matchedCat.division;
    }

    openCatalog({ division, category, query: trimmed });
  }

  function handleOffersClick() {
    setCategoriesOpen(false);
    setDrawerOpen(false);
    if (onScrollToOffers && route === 'home') {
      onScrollToOffers();
      return;
    }
    openCatalog({ division: 'all', offersOnly: true, sort: 'popular' });
  }

  return (
    <>
      {/* Main Horizontal Sticky Header */}
      <header className="sticky top-0 z-40 bg-light-surface border-b border-light-outline-variant">
        <div className="max-w-[1360px] mx-auto px-gutter-md lg:px-gutter-xl h-16 flex items-center justify-between gap-4 lg:gap-8">
          {/* 1. OGS Market Logo & Brand Name */}
          <button
            type="button"
            onClick={() => navigate('home')}
            className="flex items-center gap-2.5 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-light-primary rounded cursor-pointer text-left"
          >
            <ResilientImage
              src={BRAND_LOGO_URL}
              alt="OGS Market monogram logo"
              className="w-9 h-9 rounded object-cover border border-light-outline-variant shrink-0"
              fallbackIcon="storefront"
            />
            <span className="font-headline text-title-lg text-light-on-surface tracking-tight whitespace-nowrap shrink-0">
              OGS Market
            </span>
          </button>

          {/* Desktop Unified Marketplace Navigation */}
          <nav
            aria-label="Primary marketplace navigation"
            className="hidden lg:flex items-center gap-6"
          >
            <button
              type="button"
              onClick={() => openCatalog({ division: 'all', sort: 'popular' })}
              className={`font-label text-label-lg whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors duration-150 cursor-pointer ${
                route === 'catalog'
                  ? 'border-light-primary text-light-primary'
                  : 'border-transparent text-light-on-surface hover:text-light-primary'
              }`}
            >
              All Products
            </button>

            {/* Categories Dropdown */}
            <div className="relative" ref={categoriesRef}>
              <button
                type="button"
                aria-expanded={categoriesOpen}
                onClick={() => setCategoriesOpen((prev) => !prev)}
                className={`inline-flex items-center gap-1 font-label text-label-lg whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors duration-150 cursor-pointer ${
                  categoriesOpen
                    ? 'border-light-primary text-light-primary'
                    : 'border-transparent text-light-on-surface hover:text-light-primary'
                }`}
              >
                <span>Categories</span>
                <span
                  className={`material-symbols-outlined text-title-md transition-transform duration-150 ${
                    categoriesOpen ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                >
                  expand_more
                </span>
              </button>

              {categoriesOpen && (
                <div
                  role="region"
                  aria-label="Marketplace categories"
                  className="absolute left-0 top-full mt-3 w-[560px] rounded-xl border border-light-outline-variant bg-light-surface shadow-xl p-gutter-lg z-50 grid grid-cols-3 gap-gutter-md"
                >
                  {(
                    [
                      {
                        division: 'physical' as DivisionType,
                        title: 'Physical Products',
                        items: groupedCategories.physical,
                      },
                      {
                        division: 'digital' as DivisionType,
                        title: 'Digital Products',
                        items: groupedCategories.digital,
                      },
                      {
                        division: 'subscription' as DivisionType,
                        title: 'Subscriptions',
                        items: groupedCategories.subscription,
                      },
                    ] as const
                  ).map((group) => (
                    <div key={group.division} className="space-y-2">
                      <button
                        type="button"
                        onClick={() => {
                          setCategoriesOpen(false);
                          openCatalog({ division: group.division });
                        }}
                        className="font-title text-title-md text-light-primary hover:underline cursor-pointer text-left block"
                      >
                        {group.title}
                      </button>
                      <ul className="space-y-1.5">
                        {group.items.map((cat) => (
                          <li key={cat.id}>
                            <button
                              type="button"
                              onClick={() => {
                                setCategoriesOpen(false);
                                openCatalog({
                                  division: group.division,
                                  category: cat.name,
                                });
                              }}
                              className="font-body text-body-sm text-light-on-surface-variant hover:text-light-primary cursor-pointer text-left"
                            >
                              {cat.name}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handleOffersClick}
              className="font-label text-label-lg text-light-on-surface hover:text-light-primary whitespace-nowrap shrink-0 py-1 border-b-2 border-transparent transition-colors duration-150 cursor-pointer"
            >
              Special Offers
            </button>

            <button
              type="button"
              onClick={() => openCatalog({ division: 'all', sort: 'newest' })}
              className="font-label text-label-lg text-light-on-surface hover:text-light-primary whitespace-nowrap shrink-0 py-1 border-b-2 border-transparent transition-colors duration-150 cursor-pointer"
            >
              New Arrivals
            </button>

            <button
              type="button"
              onClick={() => (user ? navigate('account') : setGuestTrackOpen(true))}
              className="font-label text-label-lg text-light-on-surface hover:text-light-primary whitespace-nowrap shrink-0 py-1 border-b-2 border-transparent transition-colors duration-150 cursor-pointer"
            >
              Track Order
            </button>
          </nav>

          {/* 2, 3, 4: Install PWA, Country/Currency beside Cart + Far-Right Navigation Menu Button */}
          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            {showAdminConsoleEntry && (
              <button
                type="button"
                onClick={() => navigate(adminSessionVerified ? 'admin' : 'admin-login')}
                aria-label="Open Admin Console"
                className="hidden sm:inline-flex items-center gap-1.5 h-10 px-3 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-md whitespace-nowrap transition-colors duration-150 cursor-pointer shrink-0"
              >
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                  admin_panel_settings
                </span>
                <span className="hidden lg:inline">Admin Console</span>
                <span className="lg:hidden">Admin</span>
              </button>
            )}
            <div className="hidden sm:block">
              <PWAInstallButton compact />
            </div>
            {/* Compact Country & Currency Selector (immediately beside Cart) */}
            <div className="h-10 flex items-center gap-1 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-low hover:border-light-primary transition-colors duration-150">
              <span
                className="material-symbols-outlined text-title-md text-light-primary hidden sm:inline-block"
                aria-hidden="true"
              >
                public
              </span>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
                aria-label="Country and currency"
                className="bg-transparent border-0 p-0 pr-1 font-label text-label-md text-light-on-surface focus:outline-none focus:ring-0 cursor-pointer"
              >
                {Object.values(CURRENCIES)
                  .filter((c) => c.code === 'NGN' || c.code === 'USD' || c.code === 'GBP')
                  .map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.marketCode} • {c.shortLabel}
                    {!activeMarkets[c.code] ? ' (Paused)' : ''}
                  </option>
                ))}
              </select>
            </div>

            {/* Compact Shopping Cart Icon with Live Count */}
            <button
              type="button"
              onClick={() => {
                clearDirectCheckout();
                navigate('checkout');
              }}
              aria-label={`Shopping cart (${totalCartCount} items)`}
              className="relative inline-flex items-center justify-center w-10 h-10 rounded border border-light-outline-variant bg-light-surface text-light-on-surface hover:border-light-primary hover:text-light-primary transition-colors duration-150 cursor-pointer shrink-0"
            >
              <span className="material-symbols-outlined text-title-lg" aria-hidden="true">
                shopping_cart
              </span>
              <span
                aria-hidden="true"
                className="absolute -top-1.5 -right-1.5 inline-flex items-center justify-center min-w-5 h-5 px-1 rounded-full bg-light-primary text-light-on-primary font-label text-label-sm tabular-nums"
              >
                {totalCartCount}
              </span>
            </button>

            {/* Clean Navigation Menu Button at Far Right */}
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation menu"
              aria-expanded={drawerOpen}
              className="inline-flex items-center justify-center w-10 h-10 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container transition-colors duration-150 cursor-pointer shrink-0"
            >
              <span className="material-symbols-outlined text-title-lg" aria-hidden="true">
                menu
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Modern Responsive Search Section Below Main Header */}
      {showSearch && (
        <section
          aria-label="Marketplace search"
          className="bg-light-surface-container-low border-b border-light-outline-variant"
        >
          <div className="max-w-[1360px] mx-auto px-gutter-md lg:px-gutter-xl py-3">
            <div ref={searchBoxRef} className="relative max-w-3xl mx-auto">
              <form
                role="search"
                onSubmit={(e) => {
                  e.preventDefault();
                  executeSearch(queryValue);
                }}
                className="flex flex-col sm:flex-row sm:items-center rounded-lg border border-light-outline-variant bg-light-surface focus-within:border-light-primary transition-colors duration-150 overflow-hidden shadow-xs"
              >
                {/* Category-Aware Scope Selector */}
                <div className="flex items-center border-b sm:border-b-0 sm:border-r border-light-outline-variant bg-light-surface-container-low/60 px-3 py-2 sm:py-0 sm:h-11 shrink-0">
                  <label htmlFor="header-search-scope" className="sr-only">
                    Search category scope
                  </label>
                  <select
                    id="header-search-scope"
                    value={searchScope}
                    onChange={(e) => setSearchScope(e.target.value)}
                    className="w-full sm:w-auto bg-transparent border-0 p-0 pr-2 font-label text-label-md text-light-on-surface focus:outline-none focus:ring-0 cursor-pointer"
                  >
                    <option value="all">All Divisions</option>
                    <option value="division:physical">Physical Products</option>
                    <option value="division:digital">Digital Products</option>
                    <option value="division:subscription">Subscriptions</option>
                    {categories
                      .filter((c) => c.active)
                      .map((cat) => (
                        <option key={cat.id} value={`category:${cat.name}`}>
                          {cat.name}
                        </option>
                      ))}
                  </select>
                </div>

                {/* Search Input & Submit */}
                <div className="flex-1 flex items-center min-w-0">
                  <input
                    id="marketplace-search"
                    type="search"
                    value={queryValue}
                    onFocus={() => setSearchOpen(true)}
                    onChange={(e) => {
                      updateQuery(e.target.value);
                      setSearchOpen(true);
                    }}
                    aria-label="Search OGS Market products"
                    placeholder="Search physical goods, e-books, templates, Canva Pro..."
                    className="w-full bg-transparent border-0 px-3.5 py-2.5 font-body text-body-md text-light-on-surface placeholder:text-light-outline focus:outline-none focus:ring-0 min-w-0"
                  />
                  {queryValue && (
                    <button
                      type="button"
                      onClick={() => {
                        updateQuery('');
                        setSearchOpen(true);
                      }}
                      aria-label="Clear search query"
                      className="px-2 text-light-outline hover:text-light-on-surface cursor-pointer shrink-0"
                    >
                      <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                        close
                      </span>
                    </button>
                  )}
                  <button
                    type="submit"
                    aria-label="Search catalog"
                    className="inline-flex items-center justify-center gap-1.5 h-11 px-4 bg-light-primary text-light-on-primary hover:bg-light-primary-container transition-colors duration-150 cursor-pointer shrink-0"
                  >
                    <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                      search
                    </span>
                    <span className="font-label text-label-md hidden sm:inline">Search</span>
                  </button>
                </div>
              </form>

              {/* Suggestions, Recent Searches & Live Results Dropdown */}
              {searchOpen && (
                <div
                  role="region"
                  aria-label="Search suggestions and live results"
                  className="absolute left-0 right-0 mt-1.5 rounded-lg border border-light-outline-variant bg-light-surface shadow-xl z-50 divide-y divide-light-outline-variant max-h-[70vh] overflow-y-auto"
                >
                  {queryValue.trim() ? (
                    <div className="p-3 space-y-2">
                      <div className="flex items-center justify-between px-1">
                        <span className="font-label text-label-sm text-light-on-surface-variant uppercase tracking-wide">
                          Matching Results ({scopedMatches.length})
                        </span>
                        <button
                          type="button"
                          onClick={() => executeSearch(queryValue)}
                          className="font-label text-label-md text-light-primary hover:underline cursor-pointer"
                        >
                          View all results
                        </button>
                      </div>

                      {scopedMatches.length > 0 ? (
                        <ul className="divide-y divide-light-outline-variant">
                          {scopedMatches.map((item) => (
                            <li key={item.id}>
                              <button
                                type="button"
                                onClick={() => {
                                  addRecentSearch(item.title);
                                  setSearchOpen(false);
                                  openProduct(item.id);
                                }}
                                className="w-full px-2 py-2.5 flex items-center justify-between gap-3 hover:bg-light-surface-container-low rounded text-left cursor-pointer"
                              >
                                <div className="min-w-0">
                                  <p className="font-label text-label-md text-light-on-surface truncate">
                                    {item.title}
                                  </p>
                                  <p className="font-body text-body-sm text-light-on-surface-variant">
                                    {item.division === 'physical'
                                      ? 'Physical'
                                      : item.division === 'digital'
                                        ? 'Digital'
                                        : 'Subscription'}{' '}
                                    · {item.category}
                                  </p>
                                </div>
                                <span className="font-label text-label-md text-light-primary tabular-nums shrink-0">
                                  {formatProductPrice(item.id, currency)}
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <div className="px-2 py-3 text-center space-y-1.5">
                          <p className="font-body text-body-sm text-light-on-surface-variant">
                            No products matched &ldquo;{queryValue}&rdquo; in this scope.
                          </p>
                          {spellingSuggestion && (
                            <p className="font-body text-body-sm text-light-on-surface">
                              Did you mean{' '}
                              <button
                                type="button"
                                onClick={() => {
                                  updateQuery(spellingSuggestion);
                                  executeSearch(spellingSuggestion);
                                }}
                                className="font-semibold text-light-primary underline cursor-pointer"
                              >
                                {spellingSuggestion}
                              </button>
                              ?
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      {/* Recent Searches */}
                      {recentSearches.length > 0 && (
                        <div className="p-3 space-y-2">
                          <div className="flex items-center justify-between px-1">
                            <span className="font-label text-label-sm text-light-on-surface-variant uppercase tracking-wide">
                              Recent Searches
                            </span>
                            <button
                              type="button"
                              onClick={clearRecentSearches}
                              className="font-label text-label-sm text-light-on-surface-variant hover:text-light-primary cursor-pointer"
                            >
                              Clear
                            </button>
                          </div>
                          <div className="flex flex-wrap gap-2 px-1">
                            {recentSearches.map((term) => (
                              <button
                                key={term}
                                type="button"
                                onClick={() => {
                                  updateQuery(term);
                                  executeSearch(term);
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-light-outline-variant bg-light-surface-container-low hover:border-light-primary font-body text-body-sm text-light-on-surface cursor-pointer"
                              >
                                <span
                                  className="material-symbols-outlined text-body-md text-light-on-surface-variant"
                                  aria-hidden="true"
                                >
                                  history
                                </span>
                                <span>{term}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Popular Suggestions */}
                      <div className="p-3 space-y-1.5">
                        <span className="block px-1 font-label text-label-sm text-light-on-surface-variant uppercase tracking-wide">
                          Popular Suggestions
                        </span>
                        <ul className="divide-y divide-light-outline-variant">
                          {POPULAR_TERMS.map((item) => (
                            <li key={item.label}>
                              <button
                                type="button"
                                onClick={() => {
                                  setSearchScope(item.scope);
                                  updateQuery(item.label);
                                  executeSearch(item.label, item.scope);
                                }}
                                className="w-full px-2 py-2 flex items-center justify-between hover:bg-light-surface-container-low rounded text-left cursor-pointer"
                              >
                                <span className="font-body text-body-md text-light-on-surface">
                                  {item.label}
                                </span>
                                <span className="font-body text-body-sm text-light-primary">
                                  {item.divisionLabel}
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Right-Side Slide-Out Navigation Panel */}
      {drawerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="OGS Market navigation menu"
          className="fixed inset-0 z-50 bg-black/45 flex justify-end transition-opacity duration-200"
          onClick={() => setDrawerOpen(false)}
        >
          <aside
            className="w-80 sm:w-96 max-w-[90vw] h-full bg-light-surface border-l border-light-outline-variant shadow-2xl flex flex-col justify-between overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-gutter-lg space-y-gutter-md">
              {/* Drawer Header */}
              <div className="flex items-center justify-between pb-3 border-b border-light-outline-variant">
                <div className="flex items-center gap-2">
                  <ResilientImage
                    src={BRAND_LOGO_URL}
                    alt="OGS Market monogram logo"
                    className="w-8 h-8 rounded object-cover border border-light-outline-variant"
                    fallbackIcon="storefront"
                  />
                  <span className="font-headline text-title-lg text-light-on-surface">
                    OGS Market
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  aria-label="Close navigation menu"
                  className="w-9 h-9 rounded border border-light-outline-variant flex items-center justify-center text-light-on-surface hover:border-light-primary cursor-pointer"
                >
                  <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                    close
                  </span>
                </button>
              </div>

              {/* Signed-In User Summary (if active) */}
              {user && (
                <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant p-3 space-y-0.5">
                  <p className="font-title text-title-md text-light-on-surface truncate">
                    {user.displayName || 'OGS Customer'}
                  </p>
                  <p className="font-body text-body-sm text-light-on-surface-variant truncate">
                    {user.email}
                  </p>
                </div>
              )}

              {/* Primary Navigation Destinations */}
              <nav aria-label="Full navigation menu" className="space-y-1">
                <DrawerItem
                  icon="home"
                  label="Home"
                  onClick={() => {
                    setDrawerOpen(false);
                    navigate('home');
                  }}
                />
                <DrawerItem
                  icon="storefront"
                  label="Explore Marketplace"
                  onClick={() => {
                    setDrawerOpen(false);
                    openCatalog({ division: 'all' });
                  }}
                />

                {/* Divisions */}
                <div className="pt-2 pb-1 px-3">
                  <span className="font-label text-label-sm text-light-on-surface-variant uppercase tracking-wider">
                    Marketplace Divisions
                  </span>
                </div>
                <DrawerItem
                  icon="inventory_2"
                  label="Physical Products"
                  onClick={() => {
                    setDrawerOpen(false);
                    openCatalog({ division: 'physical' });
                  }}
                />
                <DrawerItem
                  icon="folder_zip"
                  label="Digital Products"
                  onClick={() => {
                    setDrawerOpen(false);
                    openCatalog({ division: 'digital' });
                  }}
                />
                <DrawerItem
                  icon="subscriptions"
                  label="Subscriptions"
                  onClick={() => {
                    setDrawerOpen(false);
                    openCatalog({ division: 'subscription' });
                  }}
                />

                {/* Expandable Categories Accordion */}
                <div>
                  <button
                    type="button"
                    aria-expanded={drawerCategoriesOpen}
                    onClick={() => setDrawerCategoriesOpen((v) => !v)}
                    className="w-full flex items-center justify-between px-3 py-2.5 rounded hover:bg-light-surface-container-low text-light-on-surface font-label text-label-lg cursor-pointer"
                  >
                    <span className="flex items-center gap-3">
                      <span
                        className="material-symbols-outlined text-title-md text-light-primary"
                        aria-hidden="true"
                      >
                        category
                      </span>
                      <span>Categories</span>
                    </span>
                    <span
                      className={`material-symbols-outlined text-title-md transition-transform duration-150 ${
                        drawerCategoriesOpen ? 'rotate-180' : ''
                      }`}
                      aria-hidden="true"
                    >
                      expand_more
                    </span>
                  </button>

                  {drawerCategoriesOpen && (
                    <div className="ml-9 pl-3 border-l border-light-outline-variant py-1.5 space-y-2">
                      {categories
                        .filter((c) => c.active)
                        .map((cat) => (
                          <button
                            key={cat.id}
                            type="button"
                            onClick={() => {
                              setDrawerOpen(false);
                              openCatalog({ division: cat.division, category: cat.name });
                            }}
                            className="block w-full text-left py-1 font-body text-body-md text-light-on-surface-variant hover:text-light-primary cursor-pointer"
                          >
                            {cat.name}
                          </button>
                        ))}
                    </div>
                  )}
                </div>

                <DrawerItem
                  icon="local_offer"
                  label="Special Offers"
                  onClick={handleOffersClick}
                />

                <div className="pt-2 px-3">
                  <PWAInstallButton />
                </div>

                <div className="pt-2 pb-1 px-3 border-t border-light-outline-variant mt-2">
                  <span className="font-label text-label-sm text-light-on-surface-variant uppercase tracking-wider">
                    Orders &amp; Account
                  </span>
                </div>
                <DrawerItem
                  icon="local_shipping"
                  label="Track Order"
                  onClick={() => {
                    setDrawerOpen(false);
                    if (user) {
                      navigate('account');
                    } else {
                      setGuestTrackOpen(true);
                    }
                  }}
                />
                <DrawerItem
                  icon="support_agent"
                  label="Customer Support"
                  onClick={() => {
                    setDrawerOpen(false);
                    navigate('support');
                  }}
                />
                <DrawerItem
                  icon="person"
                  label="My Account"
                  onClick={() => {
                    setDrawerOpen(false);
                    navigate(user ? 'account' : 'auth');
                  }}
                />

                {!user ? (
                  <DrawerItem
                    icon="login"
                    label="Sign In / Sign Up"
                    highlight
                    onClick={() => {
                      setDrawerOpen(false);
                      navigate('auth');
                    }}
                  />
                ) : (
                  <DrawerItem
                    icon="logout"
                    label="Sign Out"
                    onClick={async () => {
                      setDrawerOpen(false);
                      await signOutUser();
                    }}
                  />
                )}

                {/* Authorised Super Admin Console (UI fallback for verified owner email; backend & PIN/MFA enforced) */}
                {showAdminConsoleEntry && (
                  <div className="pt-2 mt-2 border-t border-light-outline-variant">
                    <DrawerItem
                      icon="admin_panel_settings"
                      label="Admin Console"
                      highlight
                      onClick={() => {
                        setDrawerOpen(false);
                        navigate(adminSessionVerified ? 'admin' : 'admin-login');
                      }}
                    />
                  </div>
                )}
              </nav>
            </div>

            {/* Drawer Footer */}
            <div className="p-gutter-lg border-t border-light-outline-variant bg-light-surface-container-low space-y-2">
              <p className="font-label text-label-sm text-light-on-surface-variant">
                Active Region &amp; Currency
              </p>
              <p className="font-body text-body-sm text-light-on-surface">
                {CURRENCIES[currency].bannerLabel}
              </p>
            </div>
          </aside>
        </div>
      )}

      <GuestOrderTrackingModal open={guestTrackOpen} onClose={() => setGuestTrackOpen(false)} />
    </>
  );
}

function DrawerItem({
  icon,
  label,
  onClick,
  highlight = false,
}: {
  icon: string;
  label: string;
  onClick: () => void;
  highlight?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full flex items-center gap-3 px-3 py-2.5 rounded font-label text-label-lg transition-colors duration-150 cursor-pointer text-left ${
        highlight
          ? 'bg-light-surface-container text-light-primary hover:bg-light-surface-container-high'
          : 'text-light-on-surface hover:bg-light-surface-container-low'
      }`}
    >
      <span className="material-symbols-outlined text-title-md text-light-primary" aria-hidden="true">
        {icon}
      </span>
      <span>{label}</span>
    </button>
  );
}
