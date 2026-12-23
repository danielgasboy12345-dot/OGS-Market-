import { useEffect, useMemo, useState } from 'react';
import { CURRENCIES, formatCurrency, isProductVisibleInMarket } from '../data/catalog';
import type { ProductItem } from '../data/catalog';
import { useStore } from '../context/StoreContext';
import { ResilientImage } from './ResilientImage';
import { MarketplaceHeader } from './MarketplaceHeader';
import { applySeoMetadata, buildProductJsonLd } from '../lib/seo';
import { mapCurrencyToMarketCode, trackMarketingEvent } from '../lib/marketing';

export function ProductDetailView() {
  const {
    navigate,
    openCatalog,
    openProduct,
    selectedProductId,
    products,
    reviews,
    recentlyViewedIds,
    currency,
    managedPricesLoaded,
    getProductCurrencyPrice,
    isProductPriceAutoConverted,
    formatProductPrice,
    wishlistIds,
    compareIds,
    addToCart,
    startDirectCheckout,
    toggleWishlist,
    toggleCompare,
    submitReview,
    user,
    isAdmin,
    showToast,
  } = useStore();

  const product = useMemo(
    () =>
      products.find((p) => p.id === selectedProductId) ||
      products.find((p) => p.status !== 'hidden') ||
      products[0],
    [products, selectedProductId],
  );

  const galleryImages = useMemo(() => {
    if (!product) return [];
    const list: string[] = [];
    if (product.imageUrl) list.push(product.imageUrl);
    if (product.galleryUrls) {
      for (const g of product.galleryUrls) {
        if (g && !list.includes(g)) list.push(g);
      }
    }
    return list;
  }, [product]);

  const [activeImage, setActiveImage] = useState<string | undefined>(galleryImages[0]);
  const [qty, setQty] = useState(1);

  const [reviewRating, setReviewRating] = useState(5);
  const [reviewTitle, setReviewTitle] = useState('');
  const [reviewComment, setReviewComment] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);

  const [questions, setQuestions] = useState<
    Array<{
      id: string;
      askerName: string;
      question: string;
      answer?: string;
      answeredBy?: string;
      status: 'open' | 'answered';
      createdAt: string;
      answeredAt?: string;
    }>
  >([]);
  const [questionsLoading, setQuestionsLoading] = useState(false);
  const [questionDraft, setQuestionDraft] = useState('');
  const [submittingQuestion, setSubmittingQuestion] = useState(false);
  const [questionFeedback, setQuestionFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [answerDrafts, setAnswerDrafts] = useState<Record<string, string>>({});
  const [answeringId, setAnsweringId] = useState<string | null>(null);

  useEffect(() => {
    setActiveImage(galleryImages[0]);
    setQty(1);
  }, [product?.id, galleryImages]);

  useEffect(() => {
    if (!product?.id) return;
    let cancelled = false;
    setQuestionsLoading(true);
    fetch(`/api/experience/products/${encodeURIComponent(product.id)}/questions`)
      .then((res) => res.json())
      .then((json: { ok?: boolean; questions?: typeof questions }) => {
        if (!cancelled && json.ok && Array.isArray(json.questions)) {
          setQuestions(json.questions);
        }
      })
      .catch(() => {
        if (!cancelled) setQuestions([]);
      })
      .finally(() => {
        if (!cancelled) setQuestionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [product?.id]);

  async function handleQuestionSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!product) return;
    setQuestionFeedback(null);
    if (!user) {
      setQuestionFeedback({ ok: false, text: 'Please sign in to submit a product question.' });
      return;
    }
    const trimmed = questionDraft.trim();
    if (trimmed.length < 8) {
      setQuestionFeedback({ ok: false, text: 'Please enter at least 8 characters.' });
      return;
    }
    setSubmittingQuestion(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/experience/products/${encodeURIComponent(product.id)}/questions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ question: trimmed }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        record?: (typeof questions)[number];
      };
      if (!res.ok || !json.ok || !json.record) {
        setQuestionFeedback({ ok: false, text: json.error || 'Could not submit your question.' });
        return;
      }
      setQuestions((prev) => [json.record!, ...prev]);
      setQuestionDraft('');
      setQuestionFeedback({ ok: true, text: 'Question submitted. Our team will respond here.' });
      showToast('Product question posted');
    } catch {
      setQuestionFeedback({ ok: false, text: 'Network error. Please try again.' });
    } finally {
      setSubmittingQuestion(false);
    }
  }

  async function handleAnswerQuestion(questionId: string) {
    if (!user || !isAdmin) return;
    const text = (answerDrafts[questionId] || '').trim();
    if (text.length < 4) return;
    setAnsweringId(questionId);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/admin/experience/questions/${encodeURIComponent(questionId)}/answer`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ answer: text }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        record?: (typeof questions)[number];
      };
      if (!res.ok || !json.ok || !json.record) {
        showToast(json.error || 'Could not save reply');
        return;
      }
      setQuestions((prev) => prev.map((q) => (q.id === questionId ? json.record! : q)));
      setAnswerDrafts((prev) => ({ ...prev, [questionId]: '' }));
      showToast('Official reply published');
    } catch {
      showToast('Network error while publishing reply');
    } finally {
      setAnsweringId(null);
    }
  }

  const productReviews = useMemo(
    () =>
      reviews.filter(
        (r) =>
          r.productId === product?.id &&
          (r.status === 'published' || isAdmin),
      ),
    [reviews, product?.id, isAdmin],
  );

  const verifiedAvgRating = useMemo(() => {
    const published = productReviews.filter((r) => r.status === 'published');
    if (published.length === 0) return undefined;
    return published.reduce((s, r) => s + r.rating, 0) / published.length;
  }, [productReviews]);

  useEffect(() => {
    if (!product) return;
    const publishedCount = productReviews.filter((r) => r.status === 'published').length;
    applySeoMetadata({
      title: `${product.title} — ${product.division.toUpperCase()} | OGS Market`,
      description: (product.subtitle || `Explore ${product.title} on OGS Market.`).slice(0, 155),
      canonicalPath: `/product/${encodeURIComponent(product.id)}`,
      robots: product.status === 'hidden' ? 'noindex,nofollow' : 'index,follow',
      ogType: 'product',
      ogImage: product.imageUrl,
      jsonLd: buildProductJsonLd({
        id: product.id,
        name: product.title,
        description: product.subtitle || product.title,
        priceUsd: product.priceUsd,
        imageUrl: product.imageUrl,
        category: product.category,
        brand: product.brand,
        verifiedReviewsCount: publishedCount,
        verifiedAverageRating: verifiedAvgRating,
        inStock: product.division !== 'physical' || product.stockCount > 0,
      }),
    });
    trackMarketingEvent({
      eventType: 'product_view',
      path: `/product/${encodeURIComponent(product.id)}`,
      productId: product.id,
      marketCode: mapCurrencyToMarketCode(currency),
    });
  }, [product, productReviews, verifiedAvgRating, currency]);

  const relatedProducts = useMemo(() => {
    if (!product) return [];
    return products
      .filter(
        (p) =>
          p.id !== product.id &&
          isProductVisibleInMarket(p, currency) &&
          (p.category === product.category || p.division === product.division),
      )
      .slice(0, 4);
  }, [products, product, currency]);

  const recentlyViewed = useMemo(
    () =>
      recentlyViewedIds
        .filter((id) => id !== product?.id)
        .map((id) => products.find((p) => p.id === id))
        .filter((p): p is ProductItem => Boolean(p) && isProductVisibleInMarket(p!, currency))
        .slice(0, 4),
    [recentlyViewedIds, products, product?.id, currency],
  );

  if (!product) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-light-surface p-gutter-lg text-center">
        <h1 className="font-headline text-headline-md text-light-on-surface mb-2">
          Product Not Found
        </h1>
        <button
          type="button"
          onClick={() => openCatalog({ division: 'all' })}
          className="px-gutter-lg py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
        >
          Browse All Products
        </button>
      </div>
    );
  }

  const isWishlisted = wishlistIds.includes(product.id);
  const isCompared = compareIds.includes(product.id);

  function handleAdd(goToCheckout = false) {
    const entry = {
      productId: product.id,
      title: product.title,
      division: product.division,
      category: product.category,
      unitUsd: product.priceUsd,
      qty: product.division === 'physical' ? qty : 1,
      imageUrl: product.imageUrl,
      iconName: product.iconName,
      subtitle: product.subtitle || product.availabilityLabel,
    };
    if (goToCheckout && (product.division === 'digital' || product.division === 'subscription')) {
      startDirectCheckout(entry);
      return;
    }
    addToCart(entry);
    if (goToCheckout) {
      navigate('checkout');
    }
  }

  async function handleReviewSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!reviewTitle.trim() || !reviewComment.trim() || submittingReview) return;
    setSubmittingReview(true);
    try {
      await submitReview({
        productId: product.id,
        rating: reviewRating,
        title: reviewTitle,
        comment: reviewComment,
      });
      setReviewTitle('');
      setReviewComment('');
      setReviewRating(5);
    } finally {
      setSubmittingReview(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-light-surface pb-24">
      <MarketplaceHeader showSearch={true} />

      <main className="flex-1 max-w-[1360px] w-full mx-auto px-gutter-md lg:px-gutter-xl py-gutter-lg space-y-section">
        {/* Breadcrumbs */}
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 font-body text-body-sm text-light-on-surface-variant">
          <button type="button" onClick={() => navigate('home')} className="hover:text-light-primary cursor-pointer">
            Marketplace
          </button>
          <span>/</span>
          <button
            type="button"
            onClick={() => openCatalog({ division: product.division })}
            className="capitalize hover:text-light-primary cursor-pointer"
          >
            {product.division} Products
          </button>
          <span>/</span>
          <button
            type="button"
            onClick={() => openCatalog({ division: product.division, category: product.category })}
            className="hover:text-light-primary cursor-pointer"
          >
            {product.category}
          </button>
          <span>/</span>
          <span className="text-light-on-surface font-medium">{product.title}</span>
        </nav>

        {/* Main PDP Two-Column Section */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-start">
          {/* Gallery */}
          <div className="lg:col-span-6 space-y-gutter-md">
            <div className="aspect-square rounded-xl border border-light-outline-variant bg-light-surface-container-low overflow-hidden">
              <ResilientImage
                src={activeImage}
                alt={product.title}
                className="w-full h-full object-cover"
                fallbackIcon={product.iconName || 'inventory_2'}
              />
            </div>

            {galleryImages.length > 1 && (
              <div className="flex items-center gap-3 overflow-x-auto pb-1">
                {galleryImages.map((img, idx) => (
                  <button
                    key={img + idx}
                    type="button"
                    onClick={() => setActiveImage(img)}
                    aria-label={`View image ${idx + 1}`}
                    className={`w-20 h-20 rounded-md overflow-hidden border-2 shrink-0 cursor-pointer ${
                      activeImage === img ? 'border-light-primary' : 'border-light-outline-variant'
                    }`}
                  >
                    <ResilientImage
                      src={img}
                      alt={`${product.title} thumbnail ${idx + 1}`}
                      className="w-full h-full object-cover"
                    />
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Purchase & Specifications Info */}
          <div className="lg:col-span-6 space-y-gutter-lg">
            <div>
              <div className="flex flex-wrap items-center gap-2 mb-2">
                <span className="px-2.5 py-0.5 rounded-full bg-light-surface-container text-light-primary font-label text-label-sm uppercase">
                  {product.division}
                </span>
                {product.brand && (
                  <span className="px-2.5 py-0.5 rounded-full border border-light-outline-variant font-label text-label-sm text-light-on-surface-variant">
                    Brand: {product.brand}
                  </span>
                )}
                <span className="px-2.5 py-0.5 rounded-full bg-light-surface-container-low border border-light-outline-variant font-mono text-mono-sm text-light-on-surface-variant">
                  {product.inventorySource === 'owned'
                    ? 'OGS Originals'
                    : product.inventorySource === 'supplier'
                      ? 'Supplier Feed'
                      : 'Sample Catalog'}
                </span>
              </div>

              <h1 className="font-headline text-headline-lg text-light-on-surface mb-2">
                {product.title}
              </h1>

              <div className="flex flex-wrap items-center gap-4">
                <div className="flex items-center gap-1">
                  <span className="material-symbols-outlined material-symbols-filled text-title-md text-warning" aria-hidden="true">
                    star
                  </span>
                  {verifiedAvgRating ? (
                    <>
                      <span className="font-label text-label-lg tabular-nums">{verifiedAvgRating.toFixed(1)}</span>
                      <span className="font-body text-body-sm text-light-on-surface-variant">
                        ({productReviews.filter((r) => r.status === 'published').length} published review
                        {productReviews.filter((r) => r.status === 'published').length === 1 ? '' : 's'})
                      </span>
                    </>
                  ) : (
                    <span className="font-body text-body-sm text-light-on-surface-variant">
                      No published customer reviews yet
                    </span>
                  )}
                </div>
                <span
                  className={`font-label text-label-md ${
                    product.division === 'physical' && product.stockCount <= 0
                      ? 'text-light-error'
                      : 'text-success'
                  }`}
                >
                  {product.division === 'physical' && product.stockCount <= 0
                    ? 'Out of Stock / Unavailable (0 available)'
                    : `${product.availabilityLabel}${product.division === 'physical' ? ` (${product.stockCount} available)` : ''}`}
                </span>
              </div>
            </div>

            <div className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-md space-y-1">
              <div className="flex items-baseline gap-3 flex-wrap">
                <span className={`font-headline tabular-nums ${managedPricesLoaded && getProductCurrencyPrice(product.id, currency) === null ? 'text-title-lg text-light-error' : 'text-display-lg-mobile text-light-primary'}`}>
                  {formatProductPrice(product.id, currency)}
                </span>
                <span className="font-mono text-mono-sm text-light-on-surface-variant">
                  {isProductPriceAutoConverted(product.id, currency)
                    ? `Converted ${currency} price (Global access)`
                    : `Independent ${currency} price`}
                </span>
              </div>
              {managedPricesLoaded && getProductCurrencyPrice(product.id, currency) === null ? (
                <p className="font-body text-body-sm text-light-error">
                  This product does not have an approved {currency} price configured by the store administrator. Select another supported currency (NGN, USD, or GBP).
                </p>
              ) : isProductPriceAutoConverted(product.id, currency) ? (
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Global instant {product.division === 'digital' ? 'digital download' : 'subscription'} — converted from the base USD price at OGS Market&apos;s verified server rate for {CURRENCIES[currency].bannerLabel}.
                </p>
              ) : (
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Exact retail price in {CURRENCIES[currency].bannerLabel}. Verified server-side before payment.
                </p>
              )}
            </div>

            <p className="font-body text-body-lg text-light-on-surface-variant leading-relaxed">
              {product.description}
            </p>

            {/* Controls */}
            <div className="space-y-gutter-md pt-gutter-sm border-t border-light-outline-variant">
              {product.division === 'physical' && (
                <div className="flex items-center gap-4">
                  <span className="font-label text-label-md text-light-on-surface">Quantity</span>
                  <div className="inline-flex items-center rounded border border-light-outline-variant bg-light-surface-container-low">
                    <button
                      type="button"
                      onClick={() => setQty((q) => Math.max(1, q - 1))}
                      className="w-10 h-10 flex items-center justify-center font-label text-title-md cursor-pointer"
                    >
                      −
                    </button>
                    <span className="w-10 text-center font-label text-label-lg tabular-nums">{qty}</span>
                    <button
                      type="button"
                      disabled={product.stockCount <= 0}
                      onClick={() => setQty((q) => Math.min(Math.min(20, Math.max(1, product.stockCount)), q + 1))}
                      className="w-10 h-10 flex items-center justify-center font-label text-title-md disabled:opacity-40 cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3">
                {product.division === 'digital' || product.division === 'subscription' ? (
                  <>
                    <button
                      type="button"
                      disabled={managedPricesLoaded && getProductCurrencyPrice(product.id, currency) === null}
                      onClick={() => handleAdd(true)}
                      className="flex-1 min-w-[200px] inline-flex items-center justify-center gap-2 py-3 px-gutter-lg rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                        bolt
                      </span>
                      <span>
                        {managedPricesLoaded && getProductCurrencyPrice(product.id, currency) === null
                          ? `Unavailable in ${currency}`
                          : 'Buy Now / Checkout Now'}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={managedPricesLoaded && getProductCurrencyPrice(product.id, currency) === null}
                      onClick={() => handleAdd(false)}
                      className="py-3 px-gutter-lg rounded border border-light-primary bg-light-surface text-light-primary font-label text-label-lg hover:bg-light-surface-container disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    >
                      {product.division === 'subscription' ? 'Add to Cart' : 'Add to Cart'}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={
                        product.stockCount <= 0 ||
                        (managedPricesLoaded && getProductCurrencyPrice(product.id, currency) === null)
                      }
                      onClick={() => handleAdd(false)}
                      className="flex-1 min-w-[180px] py-3 px-gutter-lg rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    >
                      {product.stockCount <= 0
                        ? 'Out of Stock / Unavailable'
                        : managedPricesLoaded && getProductCurrencyPrice(product.id, currency) === null
                          ? `Unavailable in ${currency}`
                          : 'Add to Cart'}
                    </button>
                    <button
                      type="button"
                      disabled={
                        product.stockCount <= 0 ||
                        (managedPricesLoaded && getProductCurrencyPrice(product.id, currency) === null)
                      }
                      onClick={() => handleAdd(true)}
                      className="py-3 px-gutter-lg rounded border border-light-primary bg-light-surface text-light-primary font-label text-label-lg hover:bg-light-surface-container disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    >
                      Buy Now
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => toggleWishlist(product.id)}
                  aria-label="Toggle wishlist"
                  className={`h-12 px-4 rounded border flex items-center gap-1.5 font-label text-label-md cursor-pointer ${
                    isWishlisted
                      ? 'border-light-primary bg-light-surface-container text-light-primary'
                      : 'border-light-outline-variant text-light-on-surface'
                  }`}
                >
                  <span
                    className={`material-symbols-outlined text-title-md ${isWishlisted ? 'material-symbols-filled' : ''}`}
                    aria-hidden="true"
                  >
                    favorite
                  </span>
                  <span className="hidden sm:inline">{isWishlisted ? 'Saved' : 'Wishlist'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => toggleCompare(product.id)}
                  aria-pressed={isCompared}
                  className={`h-12 px-4 rounded border flex items-center gap-1.5 font-label text-label-md cursor-pointer ${
                    isCompared
                      ? 'border-light-primary bg-light-surface-container text-light-primary'
                      : 'border-light-outline-variant text-light-on-surface'
                  }`}
                >
                  <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                    compare_arrows
                  </span>
                  <span className="hidden sm:inline">{isCompared ? 'Comparing' : 'Compare'}</span>
                </button>
              </div>
            </div>

            {/* Trust Indicators & Shareable Social Links */}
            <div className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-md space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-body text-body-xs text-light-on-surface-variant">
                <div className="flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-title-sm text-light-primary" aria-hidden="true">
                    verified_user
                  </span>
                  <span>Server-verified checkout</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-title-sm text-light-primary" aria-hidden="true">
                    assignment_return
                  </span>
                  <span>Documented refund review</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-title-sm text-light-primary" aria-hidden="true">
                    local_shipping
                  </span>
                  <span>Transparent market status</span>
                </div>
              </div>
              <div className="pt-2 border-t border-light-outline-variant flex flex-wrap items-center gap-2">
                <span className="font-label text-label-xs text-light-on-surface-variant">Share:</span>
                {(() => {
                  const shareUrl = `${window.location.origin}/product/${encodeURIComponent(product.id)}`;
                  const encodedUrl = encodeURIComponent(shareUrl);
                  const encodedText = encodeURIComponent(`${product.title} on OGS Market`);
                  return (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          if (navigator.share) {
                            navigator
                              .share({
                                title: product.title,
                                text: `${product.title} on OGS Market`,
                                url: shareUrl,
                              })
                              .catch(() => {});
                          } else {
                            navigator.clipboard?.writeText(shareUrl).catch(() => {});
                            showToast('Share link copied to clipboard');
                          }
                          trackMarketingEvent({
                            eventType: 'share_click',
                            productId: product.id,
                            shareNetwork: 'native_share',
                          });
                        }}
                        className="px-2.5 py-1 rounded border border-light-primary bg-light-surface text-light-primary font-label text-label-xs hover:bg-light-surface-container-low cursor-pointer"
                      >
                        Share
                      </button>
                      <a
                        href={`https://wa.me/?text=${encodedText}%20${encodedUrl}%3Futm_source%3Dwhatsapp%26utm_medium%3Dsocial`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() =>
                          trackMarketingEvent({
                            eventType: 'share_click',
                            productId: product.id,
                            shareNetwork: 'whatsapp',
                          })
                        }
                        className="px-2.5 py-1 rounded border border-light-outline-variant bg-light-surface font-label text-label-xs hover:text-light-primary"
                      >
                        WhatsApp
                      </a>
                      <a
                        href={`https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() =>
                          trackMarketingEvent({
                            eventType: 'share_click',
                            productId: product.id,
                            shareNetwork: 'facebook',
                          })
                        }
                        className="px-2.5 py-1 rounded border border-light-outline-variant bg-light-surface font-label text-label-xs hover:text-light-primary"
                      >
                        Facebook
                      </a>
                      <a
                        href={`https://twitter.com/intent/tweet?text=${encodedText}&url=${encodedUrl}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() =>
                          trackMarketingEvent({
                            eventType: 'share_click',
                            productId: product.id,
                            shareNetwork: 'x',
                          })
                        }
                        className="px-2.5 py-1 rounded border border-light-outline-variant bg-light-surface font-label text-label-xs hover:text-light-primary"
                      >
                        X
                      </a>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(`${shareUrl}?utm_source=social&utm_medium=share`).catch(() => {});
                          trackMarketingEvent({
                            eventType: 'share_click',
                            productId: product.id,
                            shareNetwork: 'copy_link',
                          });
                          showToast('Share link copied (ready for Instagram / TikTok)');
                        }}
                        className="px-2.5 py-1 rounded border border-light-outline-variant bg-light-surface font-label text-label-xs hover:text-light-primary cursor-pointer"
                      >
                        Copy Link (IG / TikTok)
                      </button>
                    </>
                  );
                })()}
              </div>
            </div>

            {/* Technical Specifications */}
            {product.specs && product.specs.length > 0 && (
              <div className="rounded-lg border border-light-outline-variant bg-light-surface overflow-hidden">
                <div className="px-gutter-md py-3 bg-light-surface-container-low border-b border-light-outline-variant">
                  <h2 className="font-title text-title-md text-light-on-surface">
                    Specifications &amp; Delivery Details
                  </h2>
                </div>
                <dl className="divide-y divide-light-outline-variant">
                  {product.specs.map((spec) => (
                    <div key={spec.label} className="px-gutter-md py-3 flex justify-between gap-4 font-body text-body-sm">
                      <dt className="text-light-on-surface-variant">{spec.label}</dt>
                      <dd className="font-medium text-light-on-surface text-right">{spec.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
            {/* Division-Specific Verified Delivery & Terms */}
            <div className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-md space-y-2">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-title-sm text-light-primary" aria-hidden="true">
                  {product.division === 'digital'
                    ? 'cloud_download'
                    : product.division === 'subscription'
                      ? 'verified_user'
                      : 'local_shipping'}
                </span>
                <h2 className="font-title text-title-md text-light-on-surface">
                  {product.division === 'digital'
                    ? 'Digital Access & Download Terms'
                    : product.division === 'subscription'
                      ? 'Subscription Activation & Renewal Terms'
                      : 'Shipping & Fulfilment Transparency'}
                </h2>
              </div>
              {product.division === 'digital' && (
                <ul className="space-y-1 font-body text-body-xs text-light-on-surface-variant list-disc pl-5">
                  <li>Delivered to your Digital Library after independent server payment verification.</li>
                  <li>Downloads use time-limited signed access links with per-order download tracking.</li>
                  <li>No physical parcel is shipped. Final refund eligibility follows our Digital Refund Policy.</li>
                </ul>
              )}
              {product.division === 'subscription' && (
                <ul className="space-y-1 font-body text-body-xs text-light-on-surface-variant list-disc pl-5">
                  <li>Activation is processed through our authorised subscription fulfilment flow after verified payment.</li>
                  <li>Plan duration, billing currency, and renewal status are shown clearly in your Subscriptions dashboard before renewal.</li>
                  <li>If automated activation is delayed, your order is queued for manual review rather than silently marked active.</li>
                </ul>
              )}
              {product.division === 'physical' && (
                <ul className="space-y-1 font-body text-body-xs text-light-on-surface-variant list-disc pl-5">
                  <li>Orders move to supplier fulfilment only after verified payment confirmation.</li>
                  <li>Shipping availability, carrier details, and duties vary by destination country and are confirmed at checkout.</li>
                  <li>Delivery windows are supplier estimates, not guarantees; tracking updates appear in Orders &amp; Tracking once dispatched.</li>
                </ul>
              )}
            </div>
          </div>
        </section>

        {/* Verified Reviews & Submit Review */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl pt-gutter-lg border-t border-light-outline-variant">
          <div className="lg:col-span-7 space-y-gutter-md">
            <div>
              <h2 className="font-headline text-headline-sm text-light-on-surface">
                Customer Reviews &amp; Ratings
              </h2>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Showing verified marketplace reviews ({productReviews.length} detailed comments)
              </p>
            </div>

            {productReviews.length === 0 ? (
              <div className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-lg">
                <p className="font-body text-body-md text-light-on-surface-variant">
                  No written reviews yet for this product. Share your experience using the review form.
                </p>
              </div>
            ) : (
              <div className="space-y-gutter-md">
                {productReviews.map((rev) => (
                  <article
                    key={rev.id}
                    className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-title text-title-md text-light-on-surface">
                          {rev.authorName}
                        </span>
                        {rev.verifiedPurchase && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-success-container text-on-success-container font-label text-label-sm">
                            <span className="material-symbols-outlined text-body-sm" aria-hidden="true">
                              verified
                            </span>
                            Verified Purchase
                          </span>
                        )}
                        {rev.status === 'held' && (
                          <span className="px-2 py-0.5 rounded-full bg-warning-container text-on-warning-container font-label text-label-sm">
                            Held by Admin
                          </span>
                        )}
                      </div>
                      <span className="font-body text-body-sm text-light-on-surface-variant">
                        {rev.dateLabel}
                      </span>
                    </div>
                    <div className="flex items-center gap-0.5 text-warning">
                      {Array.from({ length: 5 }, (_, i) => (
                        <span
                          key={i}
                          className={`material-symbols-outlined text-body-md ${i < rev.rating ? 'material-symbols-filled' : 'opacity-30'}`}
                          aria-hidden="true"
                        >
                          star
                        </span>
                      ))}
                    </div>
                    <h3 className="font-title text-title-md text-light-on-surface">{rev.title}</h3>
                    <p className="font-body text-body-md text-light-on-surface-variant">{rev.comment}</p>
                  </article>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-5">
            <form
              onSubmit={handleReviewSubmit}
              className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-lg space-y-gutter-md"
            >
              <div>
                <h3 className="font-headline text-title-lg text-light-on-surface">Write a Review</h3>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  {user
                    ? 'Verified purchase badges are applied automatically when matched to your order history.'
                    : 'Submitting as Guest. Sign in with Google to verify past purchases.'}
                </p>
              </div>

              <div>
                <label className="block font-label text-label-md text-light-on-surface mb-1">
                  Star Rating
                </label>
                <div className="flex items-center gap-2">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => setReviewRating(star)}
                      aria-label={`Rate ${star} out of 5`}
                      className={`p-1.5 rounded border cursor-pointer ${
                        reviewRating >= star
                          ? 'border-warning bg-warning-container text-on-warning-container'
                          : 'border-light-outline-variant bg-light-surface text-light-outline'
                      }`}
                    >
                      <span className="material-symbols-outlined material-symbols-filled text-title-md" aria-hidden="true">
                        star
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="rev-title" className="block font-label text-label-md text-light-on-surface mb-1">
                  Review Headline
                </label>
                <input
                  id="rev-title"
                  type="text"
                  required
                  value={reviewTitle}
                  onChange={(e) => setReviewTitle(e.target.value)}
                  placeholder="Summarize your experience"
                  className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md"
                />
              </div>

              <div>
                <label htmlFor="rev-comment" className="block font-label text-label-md text-light-on-surface mb-1">
                  Review Details
                </label>
                <textarea
                  id="rev-comment"
                  rows={4}
                  required
                  value={reviewComment}
                  onChange={(e) => setReviewComment(e.target.value)}
                  placeholder="Share product quality, delivery speed, or setup tips..."
                  className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md"
                />
              </div>

              <button
                type="submit"
                disabled={submittingReview}
                className="w-full py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container disabled:opacity-50 cursor-pointer"
              >
                {submittingReview ? 'Submitting...' : 'Submit Review'}
              </button>
            </form>
          </div>
        </section>

        {/* Genuine Product Questions & Answers */}
        <section
          aria-labelledby="product-qa-heading"
          className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl pt-gutter-lg border-t border-light-outline-variant"
        >
          <div className="lg:col-span-7 space-y-gutter-md">
            <div>
              <h2 id="product-qa-heading" className="font-headline text-headline-sm text-light-on-surface">
                Product Questions &amp; Answers
              </h2>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                {questions.length} genuine question{questions.length === 1 ? '' : 's'} submitted by shoppers
              </p>
            </div>

            {questionsLoading ? (
              <p className="font-body text-body-sm text-light-on-surface-variant">Loading questions…</p>
            ) : questions.length === 0 ? (
              <div className="rounded-lg border border-dashed border-light-outline-variant bg-light-surface-container-low p-gutter-lg font-body text-body-sm text-light-on-surface-variant">
                No questions have been asked about this product yet. Ask about sizing, compatibility, delivery, or access rules using the form.
              </div>
            ) : (
              <div className="space-y-3">
                {questions.map((q) => (
                  <article
                    key={q.id}
                    className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <p className="font-title text-title-sm text-light-on-surface">Q: {q.question}</p>
                      <span className="shrink-0 font-body text-body-xs text-light-on-surface-variant">
                        {q.askerName} • {q.createdAt.slice(0, 10)}
                      </span>
                    </div>
                    {q.answer ? (
                      <div className="rounded bg-light-surface-container-low p-3 border-l-2 border-light-primary space-y-1">
                        <p className="font-body text-body-sm text-light-on-surface">{q.answer}</p>
                        <p className="font-body text-body-xs text-light-on-surface-variant">
                          Answered by {q.answeredBy || 'OGS Market Support'}
                          {q.answeredAt ? ` • ${q.answeredAt.slice(0, 10)}` : ''}
                        </p>
                      </div>
                    ) : (
                      <p className="font-body text-body-xs text-light-on-surface-variant">
                        Awaiting official reply from OGS Market Support.
                      </p>
                    )}

                    {isAdmin && !q.answer && (
                      <div className="flex flex-wrap gap-2 pt-2 border-t border-light-outline-variant">
                        <input
                          type="text"
                          value={answerDrafts[q.id] || ''}
                          onChange={(e) => setAnswerDrafts((prev) => ({ ...prev, [q.id]: e.target.value }))}
                          placeholder="Write official support reply…"
                          className="flex-1 min-w-[200px] rounded border border-light-outline-variant px-2.5 py-1.5 font-body text-body-xs"
                        />
                        <button
                          type="button"
                          disabled={answeringId === q.id}
                          onClick={() => handleAnswerQuestion(q.id)}
                          className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer disabled:opacity-50"
                        >
                          {answeringId === q.id ? 'Posting…' : 'Post Reply'}
                        </button>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-5">
            <form
              onSubmit={handleQuestionSubmit}
              className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-lg space-y-3"
            >
              <div>
                <h3 className="font-headline text-title-lg text-light-on-surface">Ask a Question</h3>
                <p className="font-body text-body-xs text-light-on-surface-variant">
                  Only your first name is displayed publicly. Never share payment details or passwords.
                </p>
              </div>
              <textarea
                rows={3}
                value={questionDraft}
                onChange={(e) => setQuestionDraft(e.target.value)}
                placeholder="Ask about compatibility, delivery countries, digital format, or plan duration…"
                aria-label="Product question"
                className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
              />
              {questionFeedback && (
                <p
                  role={questionFeedback.ok ? 'status' : 'alert'}
                  className={`font-body text-body-xs ${questionFeedback.ok ? 'text-success' : 'text-error'}`}
                >
                  {questionFeedback.text}
                </p>
              )}
              <button
                type="submit"
                disabled={submittingQuestion || !user}
                className="w-full py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container disabled:opacity-50 cursor-pointer"
              >
                {user
                  ? submittingQuestion
                    ? 'Submitting…'
                    : 'Submit Question'
                  : 'Sign In to Ask a Question'}
              </button>
            </form>
          </div>
        </section>

        {/* Related Products */}
        {relatedProducts.length > 0 && (
          <section className="pt-gutter-lg border-t border-light-outline-variant space-y-gutter-md">
            <h2 className="font-headline text-headline-sm text-light-on-surface">Related Products</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-lg">
              {relatedProducts.map((rel) => (
                <button
                  key={rel.id}
                  type="button"
                  onClick={() => openProduct(rel.id)}
                  className="text-left rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md hover:border-light-primary transition-colors cursor-pointer"
                >
                  <div className="aspect-square rounded bg-light-surface-container-low overflow-hidden mb-3">
                    <ResilientImage
                      src={rel.imageUrl}
                      alt={rel.title}
                      className="w-full h-full object-cover"
                      fallbackIcon={rel.iconName || 'inventory_2'}
                    />
                  </div>
                  <p className="font-body text-body-sm text-light-on-surface-variant">{rel.category}</p>
                  <p className="font-title text-title-md text-light-on-surface truncate">{rel.title}</p>
                  <p className="font-label text-label-lg text-light-primary mt-1 tabular-nums">
                    {formatProductPrice(rel.id, currency)}
                  </p>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Recently Viewed */}
        {recentlyViewed.length > 0 && (
          <section className="pt-gutter-lg border-t border-light-outline-variant space-y-gutter-md">
            <h2 className="font-headline text-headline-sm text-light-on-surface">Recently Viewed</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-md">
              {recentlyViewed.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => openProduct(item.id)}
                  className="flex items-center gap-3 rounded-lg border border-light-outline-variant bg-light-surface-container-low p-3 text-left hover:border-light-primary cursor-pointer"
                >
                  <ResilientImage
                    src={item.imageUrl}
                    alt={item.title}
                    className="w-14 h-14 rounded object-cover border border-light-outline-variant shrink-0"
                    fallbackIcon={item.iconName || 'inventory_2'}
                  />
                  <div className="min-w-0">
                    <p className="font-title text-title-md text-light-on-surface truncate">{item.title}</p>
                    <p className="font-label text-label-md text-light-primary tabular-nums">
                      {formatProductPrice(item.id, currency)}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
