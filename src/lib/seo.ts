export interface SeoMetadataInput {
  title: string;
  description: string;
  canonicalPath: string;
  robots?: 'index,follow' | 'noindex,nofollow';
  ogType?: 'website' | 'product';
  ogImage?: string;
  includeHreflang?: boolean;
  jsonLd?: Record<string, unknown> | null;
}

const HREFLANG_MARKETS = [
  { hreflang: 'en-NG', path: '/markets/nigeria' },
  { hreflang: 'en-GB', path: '/markets/united-kingdom' },
  { hreflang: 'en-US', path: '/markets/united-states' },
  { hreflang: 'x-default', path: '/' },
];

function upsertMeta(attr: 'name' | 'property', key: string, content: string) {
  let el = document.head.querySelector(`meta[${attr}="${key}"]`) as HTMLMetaElement | null;
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertLink(rel: string, href: string, id?: string) {
  let el = (id
    ? document.head.querySelector(`#${id}`)
    : document.head.querySelector(`link[rel="${rel}"]`)) as HTMLLinkElement | null;
  if (!el) {
    el = document.createElement('link');
    el.rel = rel;
    if (id) el.id = id;
    document.head.appendChild(el);
  }
  el.href = href;
}

export function applySeoMetadata(input: SeoMetadataInput) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  const origin = window.location.origin;
  const cleanPath = input.canonicalPath.startsWith('/') ? input.canonicalPath : `/${input.canonicalPath}`;
  const fullUrl = `${origin}${cleanPath}`;
  const robots = input.robots || 'index,follow';

  document.title = input.title;
  upsertMeta('name', 'description', input.description);
  upsertMeta('name', 'robots', robots);

  upsertMeta('property', 'og:site_name', 'OGS Market');
  upsertMeta('property', 'og:type', input.ogType || 'website');
  upsertMeta('property', 'og:title', input.title);
  upsertMeta('property', 'og:description', input.description);
  upsertMeta('property', 'og:url', fullUrl);
  if (input.ogImage) {
    upsertMeta('property', 'og:image', input.ogImage);
    upsertMeta('name', 'twitter:image', input.ogImage);
  }

  upsertMeta('name', 'twitter:card', 'summary_large_image');
  upsertMeta('name', 'twitter:title', input.title);
  upsertMeta('name', 'twitter:description', input.description);

  upsertLink('canonical', fullUrl, 'ogs-canonical-link');

  // Remove old hreflang links and re-apply only on indexable home / market pages
  document.head.querySelectorAll('link[data-ogs-hreflang="true"]').forEach((n) => n.remove());
  if (input.includeHreflang && robots === 'index,follow') {
    for (const item of HREFLANG_MARKETS) {
      const link = document.createElement('link');
      link.rel = 'alternate';
      link.hreflang = item.hreflang;
      link.href = `${origin}${item.path}`;
      link.setAttribute('data-ogs-hreflang', 'true');
      document.head.appendChild(link);
    }
  }

  // Dynamic route-specific JSON-LD (Product, BreadcrumbList, etc.)
  const existingLd = document.getElementById('ogs-ld-json-dynamic');
  if (input.jsonLd && robots === 'index,follow') {
    const script = existingLd || document.createElement('script');
    script.id = 'ogs-ld-json-dynamic';
    script.setAttribute('type', 'application/ld+json');
    script.textContent = JSON.stringify(input.jsonLd);
    if (!existingLd) document.head.appendChild(script);
  } else if (existingLd) {
    existingLd.remove();
  }
}

export function buildProductJsonLd(params: {
  id: string;
  name: string;
  description: string;
  priceUsd: number;
  imageUrl?: string;
  category: string;
  brand?: string;
  verifiedReviewsCount: number;
  verifiedAverageRating?: number;
  inStock: boolean;
}) {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://ogsmarket.example';
  const productUrl = `${origin}/product/${encodeURIComponent(params.id)}`;

  const productSchema: Record<string, unknown> = {
    '@type': 'Product',
    name: params.name,
    description: params.description,
    sku: params.id,
    category: params.category,
    url: productUrl,
    ...(params.brand ? { brand: { '@type': 'Brand', name: params.brand } } : {}),
    ...(params.imageUrl ? { image: [params.imageUrl] } : {}),
    offers: {
      '@type': 'Offer',
      url: productUrl,
      priceCurrency: 'USD',
      price: params.priceUsd.toFixed(2),
      availability: params.inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
    },
  };

  // Only include aggregateRating when genuine verified customer reviews exist
  if (params.verifiedReviewsCount > 0 && params.verifiedAverageRating) {
    productSchema.aggregateRating = {
      '@type': 'AggregateRating',
      ratingValue: params.verifiedAverageRating.toFixed(1),
      reviewCount: params.verifiedReviewsCount,
    };
  }

  return {
    '@context': 'https://schema.org',
    '@graph': [
      productSchema,
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${origin}/` },
          { '@type': 'ListItem', position: 2, name: params.category, item: `${origin}/catalog` },
          { '@type': 'ListItem', position: 3, name: params.name, item: productUrl },
        ],
      },
    ],
  };
}
