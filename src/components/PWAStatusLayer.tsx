import { useEffect, useState } from 'react';
import { useStore } from '../context/StoreContext';
import { useOnlineStatus } from '../hooks/usePWAInstall';

export function PWAStatusLayer() {
  const { route, navigate, openCatalog, cart, user } = useStore();
  const totalCartCount = cart.reduce((sum, item) => sum + item.qty, 0);
  const isOnline = useOnlineStatus();
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    let refreshing = false;

    const onControllerChange = () => {
      if (refreshing) return;
      // Avoid sudden mid-checkout reloads; user can refresh after checkout
      if (window.location.pathname.toLowerCase().startsWith('/checkout')) return;
      refreshing = true;
      window.location.reload();
    };

    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);

    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((reg) => {
        if (reg.waiting) {
          setWaitingWorker(reg.waiting);
        }
        reg.addEventListener('updatefound', () => {
          const next = reg.installing;
          if (!next) return;
          next.addEventListener('statechange', () => {
            if (next.state === 'installed' && navigator.serviceWorker.controller) {
              setWaitingWorker(next);
              setUpdateDismissed(false);
            }
          });
        });
      })
      .catch(() => {
        // Non-fatal in environments restricting SW registration
      });

    return () => {
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
    };
  }, []);

  function applyUpdate() {
    if (!waitingWorker) return;
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    setWaitingWorker(null);
  }

  const hideBottomNav = route === 'admin' || route === 'admin-login' || route === 'checkout';

  return (
    <>
      {/* Offline Connectivity Banner */}
      {!isOnline && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-0 inset-x-0 z-50 bg-warning text-on-warning px-4 py-2 text-center font-label text-label-sm flex items-center justify-center gap-2 shadow"
        >
          <span className="material-symbols-outlined text-title-md" aria-hidden="true">
            wifi_off
          </span>
          <span>
            Offline Mode — cached public pages only. Checkout, payments &amp; live orders require an internet connection.
          </span>
        </div>
      )}

      {/* Safe Update Available Banner */}
      {waitingWorker && !updateDismissed && (
        <div
          role="region"
          aria-label="Application update available"
          className="fixed bottom-20 md:bottom-5 right-4 left-4 md:left-auto z-50 max-w-sm rounded-xl border border-light-primary bg-light-surface shadow-2xl p-4 flex items-center justify-between gap-3"
        >
          <div className="min-w-0">
            <p className="font-label text-label-md text-light-on-surface">
              Update Available
            </p>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              {route === 'checkout'
                ? 'Finish checkout, then refresh to load the latest version.'
                : 'A newer version of OGS Market is ready.'}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setUpdateDismissed(true)}
              className="px-2 py-1.5 rounded border border-light-outline-variant font-label text-label-sm text-light-on-surface-variant cursor-pointer"
            >
              Later
            </button>
            <button
              type="button"
              onClick={applyUpdate}
              disabled={route === 'checkout'}
              className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm disabled:opacity-50 cursor-pointer"
            >
              Refresh
            </button>
          </div>
        </div>
      )}

      {/* App-Like Mobile Bottom Navigation Bar (preserves desktop layout untouched) */}
      {!hideBottomNav && (
        <nav
          aria-label="Mobile app navigation"
          className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t border-light-outline-variant bg-light-surface/95 backdrop-blur pb-[env(safe-area-inset-bottom)]"
        >
          <div className="grid grid-cols-5 h-16">
            {[
              { id: 'home', label: 'Home', icon: 'home', active: route === 'home', onClick: () => navigate('home') },
              { id: 'catalog', label: 'Shop', icon: 'storefront', active: route === 'catalog' || route === 'product', onClick: () => openCatalog({ division: 'all', sort: 'popular' }) },
              { id: 'checkout', label: totalCartCount > 0 ? `Cart (${totalCartCount})` : 'Cart', icon: 'shopping_cart', active: false, onClick: () => navigate('checkout') },
              { id: 'account', label: user ? 'Account' : 'Sign In', icon: 'person', active: route === 'account' || route === 'auth', onClick: () => navigate(user ? 'account' : 'auth') },
              { id: 'support', label: 'Help', icon: 'support_agent', active: route === 'support', onClick: () => navigate('support') },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={item.onClick}
                aria-label={item.label}
                className={`flex flex-col items-center justify-center gap-0.5 min-h-[44px] cursor-pointer transition-colors ${
                  item.active ? 'text-light-primary' : 'text-light-on-surface-variant'
                }`}
              >
                <span className="material-symbols-outlined text-title-lg" aria-hidden="true">
                  {item.icon}
                </span>
                <span className="font-label text-label-sm leading-none">{item.label}</span>
              </button>
            ))}
          </div>
        </nav>
      )}
    </>
  );
}
