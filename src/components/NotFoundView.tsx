import { useEffect } from 'react';
import { MarketplaceHeader } from './MarketplaceHeader';
import { useStore } from '../context/StoreContext';
import { applySeoMetadata } from '../lib/seo';

export function NotFoundView() {
  const { navigate, openCatalog } = useStore();

  useEffect(() => {
    applySeoMetadata({
      title: 'Page Not Found (404) — OGS Market',
      description: 'The requested page could not be found on OGS Market.',
      canonicalPath: '/404',
      robots: 'noindex,nofollow',
    });
  }, []);

  return (
    <div className="min-h-screen bg-light-background text-light-on-background flex flex-col">
      <MarketplaceHeader />
      <main className="flex-1 max-w-2xl mx-auto px-gutter-md py-16 text-center space-y-gutter-md">
        <p className="font-mono text-label-md text-light-primary tracking-wider uppercase">
          Error 404
        </p>
        <h1 className="font-headline text-headline-lg text-light-on-surface">
          We couldn&apos;t find that page
        </h1>
        <p className="font-body text-body-md text-light-on-surface-variant">
          The link may be outdated, moved, or unavailable. Explore our physical goods, digital downloads, and authorised subscriptions below.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => navigate('home')}
            className="px-5 py-2.5 rounded-md bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
          >
            Back to Home
          </button>
          <button
            type="button"
            onClick={() => openCatalog({ division: 'all' })}
            className="px-5 py-2.5 rounded-md border border-light-outline text-light-on-surface font-label text-label-md cursor-pointer"
          >
            Browse Catalog
          </button>
          <button
            type="button"
            onClick={() => navigate('support')}
            className="px-5 py-2.5 rounded-md border border-light-outline-variant text-light-on-surface-variant font-label text-label-md cursor-pointer"
          >
            Contact Support
          </button>
        </div>
      </main>
    </div>
  );
}
