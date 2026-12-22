import { useEffect, useState } from 'react';
import { getMarketingConsent, setMarketingConsent, type ConsentChoice } from '../lib/marketing';

export function ConsentBanner() {
  const [choice, setChoice] = useState<ConsentChoice>(() => getMarketingConsent());

  useEffect(() => {
    const onChange = (ev: Event) => {
      const detail = (ev as CustomEvent<ConsentChoice>).detail;
      setChoice(detail || getMarketingConsent());
    };
    window.addEventListener('ogs-consent-changed', onChange);
    return () => window.removeEventListener('ogs-consent-changed', onChange);
  }, []);

  if (choice !== 'unset') return null;

  return (
    <aside
      role="dialog"
      aria-label="Cookie and analytics preferences"
      className="fixed bottom-4 right-4 left-4 sm:left-auto sm:max-w-md z-50 rounded-xl border border-light-outline-variant bg-light-surface shadow-xl p-gutter-md space-y-3"
    >
      <div className="space-y-1">
        <h2 className="font-title text-title-sm text-light-on-surface">
          Privacy &amp; Analytics Preferences
        </h2>
        <p className="font-body text-body-xs text-light-on-surface-variant">
          We use essential storage for your cart and security. Optional analytics use anonymous session tokens (no email or phone tracking) to improve product discovery and checkout reliability.
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => setMarketingConsent('essential_only')}
          className="px-3 py-1.5 rounded-md border border-light-outline text-light-on-surface font-label text-label-sm hover:bg-light-surface-container-low cursor-pointer"
        >
          Essential only
        </button>
        <button
          type="button"
          onClick={() => setMarketingConsent('accepted')}
          className="px-3 py-1.5 rounded-md bg-light-primary text-light-on-primary font-label text-label-sm hover:opacity-95 cursor-pointer"
        >
          Accept analytics
        </button>
      </div>
    </aside>
  );
}
