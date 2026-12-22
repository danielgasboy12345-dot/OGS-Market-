import { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import type { OrderRecord } from '../data/catalog';
import { ResilientImage } from './ResilientImage';

interface DownloadHistoryEvent {
  id: string;
  timestamp: string;
  version: string;
  fileName: string;
  outcome: string;
  detail: string;
}

export interface CustomerDigitalLibraryItem {
  deliveryId: string;
  orderRef: string;
  txRef: string;
  productId: string;
  productTitle: string;
  category: string;
  formatFamily: string;
  description: string;
  thumbnailUrl?: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  versionGranted: string;
  latestVersion: string;
  hasNewerVersion: boolean;
  releaseNotes?: string;
  status: 'active' | 'revoked' | 'failed';
  revokedReason?: string;
  downloadsUsed: number;
  maxDownloads: number;
  remainingDownloads: number;
  linkTtlMinutes: number;
  emailStatus: string;
  purchasedAt: string;
  lastDownloadAt?: string;
  downloadHistory: DownloadHistoryEvent[];
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return 'Digital File';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function CustomerDigitalLibrarySection({
  user,
  orders,
  getIdToken,
  onNavigateCheckout,
  onActiveCountChange,
  showToast,
}: {
  user: User;
  orders: OrderRecord[];
  getIdToken: () => Promise<string | null>;
  onNavigateCheckout: () => void;
  onActiveCountChange?: (count: number) => void;
  showToast: (msg: string) => void;
}) {
  const [libraryItems, setLibraryItems] = useState<CustomerDigitalLibraryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const loadLibrary = useCallback(async () => {
    setLoading(true);
    try {
      const token = await getIdToken();
      if (!token) return;
      const res = await fetch('/api/digital/my-library', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = (await res.json()) as { items?: CustomerDigitalLibraryItem[] };
        const list = Array.isArray(data.items) ? data.items : [];
        setLibraryItems(list);
        if (onActiveCountChange) {
          onActiveCountChange(list.filter((i) => i.status === 'active').length);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [getIdToken, onActiveCountChange]);

  useEffect(() => {
    loadLibrary();
  }, [loadLibrary]);

  // Also detect any pending/unpaid digital orders from Firestore so customer sees they stay strictly locked
  const lockedPendingOrders = useMemo(() => {
    const ownedRefs = new Set(libraryItems.map((i) => i.orderRef));
    return orders.filter((ord) => {
      const hasDigital = ord.divisions.some((d) => d.toLowerCase() === 'digital');
      if (!hasDigital) return false;
      if (ownedRefs.has(ord.orderRef)) return false;
      const paid = ord.paymentStatus === 'paid';
      return !paid || ord.paymentStatus === 'refunded';
    });
  }, [orders, libraryItems]);

  const categories = useMemo(
    () => Array.from(new Set(libraryItems.map((i) => i.category))),
    [libraryItems],
  );

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return libraryItems.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (q) {
        const hay = `${item.productTitle} ${item.orderRef} ${item.txRef} ${item.category} ${item.formatFamily} ${item.fileName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [libraryItems, searchQuery, categoryFilter]);

  async function handleSecureDownload(item: CustomerDigitalLibraryItem, requestedVersion?: string) {
    if (downloadingId) return;
    setDownloadingId(item.deliveryId);
    try {
      const token = await getIdToken();
      if (!token) {
        showToast('Please sign in again to request a secure download link.');
        return;
      }

      const linkRes = await fetch(
        `/api/digital/my-library/${encodeURIComponent(item.deliveryId)}/download-link`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(requestedVersion ? { version: requestedVersion } : {}),
        },
      );
      const linkData = (await linkRes.json()) as {
        ok?: boolean;
        downloadUrl?: string;
        expiresInMinutes?: number;
        version?: string;
        error?: string;
      };

      if (!linkRes.ok || !linkData.downloadUrl) {
        showToast(linkData.error || 'Could not generate temporary download link.');
        await loadLibrary();
        return;
      }

      const fileRes = await fetch(linkData.downloadUrl);
      if (!fileRes.ok) {
        const errJson = (await fileRes.json().catch(() => ({}))) as { error?: string };
        showToast(errJson.error || `Download blocked (HTTP ${fileRes.status}).`);
        await loadLibrary();
        return;
      }

      const blob = await fileRes.blob();
      const blobUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = item.fileName || `${item.productId}-v${linkData.version || item.versionGranted}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(blobUrl);

      showToast(
        `Downloaded ${item.fileName || item.productTitle} (v${linkData.version || item.versionGranted}) via expiring signed link`,
      );
      await loadLibrary();
    } finally {
      setDownloadingId(null);
    }
  }

  return (
    <section className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
      <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
        <div>
          <h2 className="font-headline text-headline-sm text-light-on-surface">
            Digital Product Library
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Every purchase unlocks automatically upon server payment verification. Files stream via private short-lived signed links.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="px-2.5 py-0.5 rounded-full bg-light-surface-container text-light-primary font-label text-label-sm">
            Payment-Gated Access
          </span>
          <button
            type="button"
            onClick={loadLibrary}
            disabled={loading}
            className="px-3 py-1 rounded border border-light-outline-variant hover:border-light-primary text-light-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
          >
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* Search & Category Filter */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <input
          type="search"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search your purchased digital files..."
          className="sm:col-span-2 rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
        />
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
        >
          <option value="all">All Categories</option>
          {categories.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>
      </div>

      {/* Locked / Unpaid Digital Orders Notice */}
      {lockedPendingOrders.length > 0 && (
        <div className="space-y-2">
          {lockedPendingOrders.map((ord) => (
            <div
              key={ord.id}
              className="p-3 rounded-md border border-warning bg-warning-container/30 flex flex-wrap items-center justify-between gap-2"
            >
              <div>
                <p className="font-title text-title-sm text-light-on-surface">
                  {ord.itemTitles.join(', ')} — Locked ({ord.paymentStatus || ord.status})
                </p>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Order <span className="font-mono">{ord.orderRef}</span> • Digital access unlocks automatically after server payment verification.
                </p>
              </div>
              <button
                type="button"
                onClick={onNavigateCheckout}
                className="px-3 py-1.5 rounded border border-warning font-label text-label-sm text-on-warning-container cursor-pointer"
              >
                Complete Payment
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Library Items List */}
      {filteredItems.length === 0 ? (
        <div className="p-gutter-lg rounded-md border border-light-outline-variant bg-light-surface-container-low text-center space-y-2">
          <p className="font-body text-body-md text-light-on-surface">
            {libraryItems.length === 0
              ? 'No verified digital product purchases found on your account yet.'
              : 'No purchased digital products match your search or category filter.'}
          </p>
          {libraryItems.length === 0 && (
            <button
              type="button"
              onClick={onNavigateCheckout}
              className="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
            >
              Browse &amp; Checkout
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filteredItems.map((item) => {
            const isRevoked = item.status === 'revoked';
            const isFailed = item.status === 'failed';
            const isLimitReached = item.status === 'active' && item.remainingDownloads <= 0;
            const historyOpen = expandedHistoryId === item.deliveryId;

            return (
              <article
                key={item.deliveryId}
                className="rounded-lg border border-light-outline-variant bg-light-surface-container-low/50 p-gutter-md space-y-3"
              >
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-gutter-md">
                  <div className="flex items-start gap-gutter-md">
                    <ResilientImage
                      src={item.thumbnailUrl}
                      alt={item.productTitle}
                      className="w-16 h-16 rounded object-cover border border-light-outline-variant shrink-0"
                      fallbackIcon="description"
                    />
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-title text-title-md text-light-on-surface">
                          {item.productTitle}
                        </h3>
                        <span
                          className={`px-2 py-0.5 rounded-full font-label text-label-sm ${
                            isRevoked || isFailed
                              ? 'bg-light-error-container text-light-on-error-container'
                              : isLimitReached
                                ? 'bg-warning-container text-on-warning-container'
                                : 'bg-success-container text-on-success-container'
                          }`}
                        >
                          {isRevoked
                            ? 'Access Revoked'
                            : isFailed
                              ? 'Delivery Issue'
                              : isLimitReached
                                ? 'Download Limit Reached'
                                : 'Verified & Unlocked'}
                        </span>
                        {item.hasNewerVersion && item.status === 'active' && (
                          <span className="px-2 py-0.5 rounded-full bg-light-primary text-light-on-primary font-label text-label-sm">
                            Update v{item.latestVersion} Ready
                          </span>
                        )}
                      </div>
                      <p className="font-body text-body-sm text-light-on-surface-variant">
                        {item.description}
                      </p>
                      <p className="font-body text-body-sm text-light-on-surface-variant">
                        {item.category} • {item.formatFamily.toUpperCase()} ({formatFileSize(item.fileSizeBytes)}) • Purchased{' '}
                        {new Date(item.purchasedAt).toLocaleDateString()} • Order{' '}
                        <span className="font-mono">{item.orderRef}</span>
                      </p>
                      <p className="font-mono text-mono-sm text-light-primary">
                        Version: v{item.versionGranted}
                        {item.hasNewerVersion ? ` (Latest: v${item.latestVersion})` : ''} • Downloads Remaining:{' '}
                        {item.remainingDownloads}/{item.maxDownloads} • Link expires in {item.linkTtlMinutes}m
                      </p>
                      {isRevoked && item.revokedReason && (
                        <p className="font-body text-body-sm text-light-error">
                          Reason: {item.revokedReason}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap md:flex-col items-stretch md:items-end gap-2 shrink-0">
                    {item.status === 'active' && !isLimitReached ? (
                      <>
                        <button
                          type="button"
                          disabled={downloadingId === item.deliveryId}
                          onClick={() => handleSecureDownload(item, item.latestVersion)}
                          className="inline-flex items-center justify-center gap-gutter-xs px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container cursor-pointer disabled:opacity-50"
                        >
                          <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                            download
                          </span>
                          <span>
                            {downloadingId === item.deliveryId
                              ? 'Generating Signed Link...'
                              : item.hasNewerVersion
                                ? `Download Latest (v${item.latestVersion})`
                                : 'Download File'}
                          </span>
                        </button>
                      </>
                    ) : (
                      <span className="inline-flex items-center justify-center gap-1 px-3 py-2 rounded border border-light-outline-variant bg-light-surface text-light-on-surface-variant font-label text-label-sm">
                        <span className="material-symbols-outlined text-title-sm" aria-hidden="true">
                          lock
                        </span>
                        <span>{isRevoked ? 'Revoked' : isLimitReached ? 'Limit Reached' : 'Unavailable'}</span>
                      </span>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        setExpandedHistoryId(historyOpen ? null : item.deliveryId)
                      }
                      className="px-3 py-1.5 rounded border border-light-outline-variant hover:border-light-primary font-label text-label-sm text-light-primary cursor-pointer"
                    >
                      {historyOpen
                        ? 'Hide Download History'
                        : `Download History (${item.downloadHistory.length})`}
                    </button>
                  </div>
                </div>

                {item.hasNewerVersion && item.releaseNotes && (
                  <div className="p-2.5 rounded border border-light-primary/30 bg-light-surface-container text-body-sm">
                    <strong className="text-light-primary">v{item.latestVersion} Release Notes:</strong>{' '}
                    {item.releaseNotes}
                  </div>
                )}

                {historyOpen && (
                  <div className="pt-2 border-t border-light-outline-variant space-y-1.5">
                    <p className="font-label text-label-sm text-light-on-surface">
                      Verified Download Activity Log
                    </p>
                    {item.downloadHistory.length === 0 ? (
                      <p className="font-body text-body-sm text-light-on-surface-variant">
                        No download attempts recorded for this license yet.
                      </p>
                    ) : (
                      <div className="space-y-1">
                        {item.downloadHistory.map((ev) => (
                          <p key={ev.id} className="font-body text-body-sm text-light-on-surface-variant">
                            <span
                              className={`font-mono text-mono-sm ${
                                ev.outcome === 'completed' ? 'text-success' : 'text-light-error'
                              }`}
                            >
                              [{ev.outcome}]
                            </span>{' '}
                            {new Date(ev.timestamp).toLocaleString()} — {ev.detail}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
