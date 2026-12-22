import { useState } from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface Props {
  compact?: boolean;
}

export function PWAInstallButton({ compact = false }: Props) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  // Never show when already launched as an installed standalone PWA
  if (isInstalled) return null;

  async function handleClick() {
    if (isInstallable) {
      await install();
      return;
    }
    setShowGuide(true);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        aria-label="Install OGS Market app"
        className={
          compact
            ? 'inline-flex items-center justify-center gap-1.5 h-10 px-2.5 rounded border border-light-primary bg-light-surface text-light-primary hover:bg-light-surface-container-low font-label text-label-sm cursor-pointer shrink-0 whitespace-nowrap'
            : 'inline-flex items-center justify-center gap-2 w-full px-3 py-2.5 rounded-lg bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-md cursor-pointer'
        }
      >
        <span className="material-symbols-outlined text-title-md" aria-hidden="true">
          install_mobile
        </span>
        <span>{compact ? 'Install' : 'Install OGS App'}</span>
      </button>

      {showGuide && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Install OGS Market"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="max-w-sm w-full rounded-xl border border-light-outline-variant bg-light-surface shadow-2xl p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-headline text-headline-sm text-light-on-surface">
                  Install OGS Market
                </h3>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Add this web app to your home screen or desktop for faster access.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close installation instructions"
                className="p-1.5 rounded border border-light-outline-variant text-light-on-surface-variant hover:text-light-on-surface cursor-pointer"
              >
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                  close
                </span>
              </button>
            </div>

            {isIOS ? (
              <ol className="list-decimal pl-5 space-y-1.5 font-body text-body-sm text-light-on-surface">
                <li>Tap the <strong>Share</strong> icon in the Safari toolbar.</li>
                <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
                <li>Tap <strong>Add</strong> to launch OGS Market in standalone app mode.</li>
              </ol>
            ) : (
              <div className="space-y-2 font-body text-body-sm text-light-on-surface">
                <p>
                  Your current browser does not expose an automatic install button right now. You can still install OGS Market directly from your browser menu:
                </p>
                <ul className="list-disc pl-5 space-y-1 text-light-on-surface-variant">
                  <li><strong>Chrome / Edge (Desktop):</strong> Click the install icon in the address bar or Menu → Install OGS Market.</li>
                  <li><strong>Chrome (Android):</strong> Open Menu → Add to Home screen / Install app.</li>
                  <li><strong>Firefox / Safari:</strong> Bookmark or use Add to Home Screen where supported.</li>
                </ul>
              </div>
            )}

            <p className="font-body text-body-sm text-light-on-surface-variant border-t border-light-outline-variant pt-3">
              OGS Market is distributed as an installable Progressive Web App directly from your browser (not currently listed on Google Play Store or Apple App Store).
            </p>

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full py-2.5 rounded-lg bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container cursor-pointer"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
}
