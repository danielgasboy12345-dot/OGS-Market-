import { lazy, Suspense } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { StoreProvider, useStore } from './context/StoreContext';
import { HomepageView } from './components/HomepageView';
import { ConsentBanner } from './components/ConsentBanner';
import { PWAStatusLayer } from './components/PWAStatusLayer';
import { BetaExperienceLayer } from './components/BetaExperienceLayer';

// Route-level code splitting so customers loading "/" do not download admin,
// analytics, governance, or checkout bundles until actually navigating there.
const CatalogView = lazy(() =>
  import('./components/CatalogView').then((m) => ({ default: m.CatalogView })),
);
const ProductDetailView = lazy(() =>
  import('./components/ProductDetailView').then((m) => ({ default: m.ProductDetailView })),
);
const SupportView = lazy(() =>
  import('./components/SupportView').then((m) => ({ default: m.SupportView })),
);
const CompareBarModal = lazy(() =>
  import('./components/CompareBarModal').then((m) => ({ default: m.CompareBarModal })),
);
const CheckoutView = lazy(() =>
  import('./components/CheckoutView').then((m) => ({ default: m.CheckoutView })),
);
const AuthView = lazy(() =>
  import('./components/AuthView').then((m) => ({ default: m.AuthView })),
);
const CustomerDashboardView = lazy(() =>
  import('./components/CustomerDashboardView').then((m) => ({ default: m.CustomerDashboardView })),
);
const AdminDashboardView = lazy(() =>
  import('./components/AdminDashboardView').then((m) => ({ default: m.AdminDashboardView })),
);
const AdminLoginView = lazy(() =>
  import('./components/AdminLoginView').then((m) => ({ default: m.AdminLoginView })),
);
const ResetPasswordView = lazy(() =>
  import('./components/ResetPasswordView').then((m) => ({ default: m.ResetPasswordView })),
);
const CountryLandingView = lazy(() =>
  import('./components/CountryLandingView').then((m) => ({ default: m.CountryLandingView })),
);
const UnsubscribeView = lazy(() =>
  import('./components/UnsubscribeView').then((m) => ({ default: m.UnsubscribeView })),
);
const NotFoundView = lazy(() =>
  import('./components/NotFoundView').then((m) => ({ default: m.NotFoundView })),
);

function RouteLoadingFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="min-h-[55vh] flex items-center justify-center bg-light-surface px-4"
    >
      <div className="flex items-center gap-3 text-light-on-surface-variant font-label text-label-md">
        <span className="w-4 h-4 rounded-full border-2 border-light-primary border-t-transparent animate-spin" />
        <span>Loading view…</span>
      </div>
    </div>
  );
}

function AppShell() {
  const { route, selectedMarketSlug, toastMessage } = useStore();
  const showCompareTray = route === 'home' || route === 'catalog' || route === 'product';

  return (
    <>
      <Suspense fallback={<RouteLoadingFallback />}>
        {route === 'home' && <HomepageView />}
        {route === 'catalog' && <CatalogView />}
        {route === 'product' && <ProductDetailView />}
        {route === 'support' && <SupportView />}
        {route === 'checkout' && <CheckoutView />}
        {route === 'auth' && <AuthView />}
        {route === 'reset-password' && <ResetPasswordView />}
        {route === 'account' && <CustomerDashboardView />}
        {route === 'admin' && <AdminDashboardView />}
        {route === 'admin-login' && <AdminLoginView />}
        {route === 'market' && <CountryLandingView slug={selectedMarketSlug || 'nigeria'} />}
        {route === 'unsubscribe' && <UnsubscribeView />}
        {route === 'not-found' && <NotFoundView />}
        {showCompareTray && <CompareBarModal />}
      </Suspense>

      <ConsentBanner />
      <PWAStatusLayer />
      <BetaExperienceLayer />

      {toastMessage && (
        <div
          role="status"
          className="fixed bottom-6 left-6 z-50 px-gutter-md py-3 rounded-md bg-light-inverse-surface text-light-inverse-on-surface shadow-lg font-label text-label-md flex items-center gap-gutter-sm"
        >
          <span
            className="material-symbols-outlined text-title-md text-light-inverse-primary"
            aria-hidden="true"
          >
            check_circle
          </span>
          <span>{toastMessage}</span>
        </div>
      )}
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <StoreProvider>
        <AppShell />
      </StoreProvider>
    </ErrorBoundary>
  );
}
