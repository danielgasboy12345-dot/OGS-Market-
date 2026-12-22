import { useCallback, useEffect, useState } from 'react';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../lib/firebase';
import type { User } from 'firebase/auth';
import { ResilientImage } from './ResilientImage';
import { useStore } from '../context/StoreContext';

type DigitalPubStatus = 'draft' | 'published' | 'unpublished' | 'archived';

interface DigitalVersionEntry {
  version: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  checksumSha256: string;
  firebaseStoragePath?: string;
  firebaseStorageBucket?: string;
  firebaseStorageSynced: boolean;
  uploadedAt: string;
  uploadedBy: string;
  releaseNotes?: string;
}

interface AdminDigitalProduct {
  id: string;
  title: string;
  category: string;
  subcategory: string;
  formatFamily: string;
  description: string;
  thumbnailUrl?: string;
  priceUsd: number;
  costUsd: number;
  status: DigitalPubStatus;
  version: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  checksumSha256: string;
  firebaseStoragePath?: string;
  firebaseStorageBucket?: string;
  firebaseStorageSynced: boolean;
  maxDownloads: number;
  linkTtlMinutes: number;
  versionHistory: DigitalVersionEntry[];
  createdAt: string;
  updatedAt: string;
  activeSalesCount: number;
  revokedSalesCount: number;
  totalDownloads: number;
  revenueUsd: number;
}

interface AdminDigitalDelivery {
  deliveryId: string;
  orderRef: string;
  txRef: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  productId: string;
  productTitle: string;
  category: string;
  status: 'active' | 'revoked' | 'failed';
  revokedReason?: string;
  revokedAt?: string;
  versionGranted: string;
  downloadsUsed: number;
  maxDownloads: number;
  linkTtlMinutes: number;
  emailStatus: 'sent' | 'failed' | 'not_configured';
  emailDetail: string;
  lastDownloadAt?: string;
  createdAt: string;
}

interface DownloadEventItem {
  id: string;
  timestamp: string;
  deliveryId: string;
  orderRef: string;
  customerEmail: string;
  productTitle: string;
  version: string;
  fileName: string;
  outcome: string;
  detail: string;
}

interface EmailDispatchItem {
  id: string;
  timestamp: string;
  template: string;
  recipientEmail: string;
  subject: string;
  orderRef?: string;
  provider: string;
  status: 'sent' | 'failed' | 'not_configured';
  providerMessageId?: string;
  detail: string;
}

interface AdminDigitalOverview {
  metrics: {
    totalProducts: number;
    publishedProducts: number;
    unpublishedProducts: number;
    archivedProducts: number;
    totalDigitalSales: number;
    totalDigitalRevenueUsd: number;
    totalDownloadsCompleted: number;
    failedDeliveries: number;
    refundOrRevokedCount: number;
    blockedDownloadAttempts: number;
  };
  categories: string[];
  products: AdminDigitalProduct[];
  deliveries: AdminDigitalDelivery[];
  recentDownloads: DownloadEventItem[];
  emailStatus: {
    configured: boolean;
    provider: string;
    fromAddress: string;
    totalAttempted: number;
    sentCount: number;
    failedCount: number;
    unconfiguredCount: number;
    detail: string;
  };
  emailLogs: EmailDispatchItem[];
}

const DIGITAL_CATEGORIES = [
  'Templates & PDF',
  'E-Books & Kits',
  'Educational',
  'Documents & Word',
  'Spreadsheets & Excel',
  'Presentations & PPT',
  'Video & Assets',
  'Audio & Music',
  'Software & Tools',
];

const ACCEPTED_FILE_EXTENSIONS =
  '.pdf,.epub,.mobi,.azw3,.doc,.docx,.rtf,.txt,.xls,.xlsx,.csv,.ppt,.pptx,.mp4,.webm,.mov,.mp3,.wav,.m4a,.aac,.ogg,.zip,.gz,.tgz,.dmg,.pkg,.exe,.fig,.psd,.ai,.cube,.svg,.png,.jpg,.jpeg,.webp';

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return 'No file yet';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Could not read selected file.'));
    reader.readAsDataURL(file);
  });
}

async function tryUploadToFirebaseStorage(
  productId: string,
  version: string,
  file: File,
): Promise<{ synced: boolean; path: string; bucket?: string }> {
  // Firebase Storage is intentionally disabled (Spark plan); binaries are stored exclusively in the private server vault.
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '-');
  return {
    synced: false,
    path: `digital-products/${productId}/v-${version}/${safeName}`,
  };
}

export function AdminDigitalSection({
  user,
  getIdToken,
  refreshSyncedDigitalProducts,
  showToast,
}: {
  user: User | null;
  getIdToken: () => Promise<string | null>;
  refreshSyncedDigitalProducts: () => Promise<void>;
  showToast: (msg: string) => void;
}) {
  const { adminFetch } = useStore();
  const [overview, setOverview] = useState<AdminDigitalOverview | null>(null);
  const [loading, setLoading] = useState(false);

  // Filters & Sorting
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [sortOrder, setSortOrder] = useState('newest');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Create & Upload Modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newCategory, setNewCategory] = useState('Templates & PDF');
  const [newPrice, setNewPrice] = useState('24');
  const [newCost, setNewCost] = useState('0');
  const [newVersion, setNewVersion] = useState('1.0.0');
  const [newMaxDl, setNewMaxDl] = useState('5');
  const [newTtlMin, setNewTtlMin] = useState('15');
  const [newStatus, setNewStatus] = useState<DigitalPubStatus>('published');
  const [newThumbUrl, setNewThumbUrl] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newFile, setNewFile] = useState<File | null>(null);
  const [savingNew, setSavingNew] = useState(false);

  // Edit Metadata Modal
  const [editProd, setEditProd] = useState<AdminDigitalProduct | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editCat, setEditCat] = useState('');
  const [editPrice, setEditPrice] = useState('0');
  const [editStatus, setEditStatus] = useState<DigitalPubStatus>('published');
  const [editMaxDl, setEditMaxDl] = useState('5');
  const [editTtlMin, setEditTtlMin] = useState('15');
  const [editThumb, setEditThumb] = useState('');
  const [editDesc, setEditDesc] = useState('');

  // Upload New Version / Replace File Modal
  const [versionProd, setVersionProd] = useState<AdminDigitalProduct | null>(null);
  const [verString, setVerString] = useState('');
  const [verNotes, setVerNotes] = useState('');
  const [verFile, setVerFile] = useState<File | null>(null);
  const [verNotifyBuyers, setVerNotifyBuyers] = useState(true);
  const [uploadingVer, setUploadingVer] = useState(false);

  // Preview & Inspector Modals
  const [previewProd, setPreviewProd] = useState<AdminDigitalProduct | null>(null);
  const [inspectDelivery, setInspectDelivery] = useState<AdminDigitalDelivery | null>(null);
  const [revokeReasonInput, setRevokeReasonInput] = useState('Refund approved / Administrative access change');

  const loadDigitalOverview = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const token = await getIdToken();
      if (!token) return;
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (catFilter !== 'all') params.set('category', catFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (sortOrder) params.set('sort', sortOrder);
      if (fromDate) params.set('fromDate', fromDate);
      if (toDate) params.set('toDate', toDate);

      const res = await adminFetch(`/api/admin/digital/overview?${params.toString()}`);
      if (res.ok) {
        const data = (await res.json()) as AdminDigitalOverview;
        setOverview(data);
      }
    } finally {
      setLoading(false);
    }
  }, [user, adminFetch, search, catFilter, statusFilter, sortOrder, fromDate, toDate]);

  useEffect(() => {
    loadDigitalOverview();
  }, [loadDigitalOverview]);

  async function syncDigitalMetadataToFirestore(prod: AdminDigitalProduct) {
    try {
      await setDoc(doc(db, 'digitalProducts', prod.id), {
        id: prod.id,
        title: prod.title.slice(0, 140),
        category: prod.category.slice(0, 64),
        description: prod.description.slice(0, 1000),
        priceUsd: prod.priceUsd,
        costUsd: prod.costUsd,
        status: prod.status,
        version: prod.version.slice(0, 32),
        fileName: (prod.fileName || '').slice(0, 200),
        mimeType: (prod.mimeType || '').slice(0, 120),
        fileSizeBytes: prod.fileSizeBytes || 0,
        ...(prod.firebaseStoragePath ? { storagePath: prod.firebaseStoragePath.slice(0, 400) } : {}),
        ...(prod.firebaseStorageBucket ? { storageBucket: prod.firebaseStorageBucket.slice(0, 160) } : {}),
        ...(prod.checksumSha256 ? { checksumSha256: prod.checksumSha256.slice(0, 80) } : {}),
        maxDownloads: prod.maxDownloads,
        linkTtlMinutes: prod.linkTtlMinutes,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-blocking Firestore mirror; authoritative digital metadata remains on backend
    }
  }

  async function handleCreateDigitalProduct(e: React.FormEvent) {
    e.preventDefault();
    if (!newTitle.trim() || savingNew) return;
    if (!newFile) {
      showToast('Please select a digital file to upload.');
      return;
    }
    setSavingNew(true);
    try {
      const token = await getIdToken();
      if (!token) return;

      const createRes = await adminFetch('/api/admin/digital/products', {
        method: 'POST',
        body: JSON.stringify({
          title: newTitle.trim(),
          category: newCategory,
          description: newDesc.trim() || 'Curated OGS Market digital asset with expiring signed delivery.',
          thumbnailUrl: newThumbUrl.trim() || undefined,
          priceUsd: Number(newPrice) || 0,
          costUsd: Number(newCost) || 0,
          version: newVersion.trim() || '1.0.0',
          maxDownloads: Number(newMaxDl) || 5,
          linkTtlMinutes: Number(newTtlMin) || 15,
          status: newStatus,
        }),
      });
      const createData = (await createRes.json()) as { ok?: boolean; product?: AdminDigitalProduct; error?: string };
      if (!createRes.ok || !createData.product) {
        showToast(createData.error || 'Could not create digital product.');
        return;
      }

      const prodId = createData.product.id;
      const base64 = await readFileAsBase64(newFile);
      const fbSync = await tryUploadToFirebaseStorage(prodId, newVersion.trim() || '1.0.0', newFile);

      const uploadRes = await adminFetch(`/api/admin/digital/products/${encodeURIComponent(prodId)}/upload`, {
        method: 'POST',
        body: JSON.stringify({
          fileName: newFile.name,
          mimeType: newFile.type || 'application/octet-stream',
          contentBase64: base64,
          version: newVersion.trim() || '1.0.0',
          releaseNotes: 'Initial digital release.',
          firebaseStoragePath: fbSync.path,
          firebaseStorageBucket: fbSync.bucket,
          firebaseStorageSynced: fbSync.synced,
        }),
      });
      const uploadData = (await uploadRes.json()) as { ok?: boolean; product?: AdminDigitalProduct; error?: string };
      if (!uploadRes.ok || !uploadData.product) {
        showToast(uploadData.error || 'File validation or upload failed.');
        return;
      }

      await syncDigitalMetadataToFirestore(uploadData.product);
      await refreshSyncedDigitalProducts();
      await loadDigitalOverview();
      setCreateOpen(false);
      setNewTitle('');
      setNewDesc('');
      setNewThumbUrl('');
      setNewFile(null);
      showToast(
        fbSync.synced
          ? `Uploaded "${uploadData.product.title}" to Firebase Storage & Private Vault`
          : `Uploaded "${uploadData.product.title}" to Private Vault`,
      );
    } finally {
      setSavingNew(false);
    }
  }

  async function handleSaveEditProduct(e: React.FormEvent) {
    e.preventDefault();
    if (!editProd) return;
    const token = await getIdToken();
    if (!token) return;
    const res = await adminFetch(`/api/admin/digital/products/${encodeURIComponent(editProd.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        title: editTitle.trim(),
        category: editCat.trim(),
        priceUsd: Number(editPrice) || 0,
        status: editStatus,
        maxDownloads: Number(editMaxDl) || 5,
        linkTtlMinutes: Number(editTtlMin) || 15,
        thumbnailUrl: editThumb.trim() || undefined,
        description: editDesc.trim(),
      }),
    });
    const data = (await res.json()) as { ok?: boolean; product?: AdminDigitalProduct; error?: string };
    if (!res.ok || !data.product) {
      showToast(data.error || 'Update failed.');
      return;
    }
    await syncDigitalMetadataToFirestore(data.product);
    await refreshSyncedDigitalProducts();
    await loadDigitalOverview();
    setEditProd(null);
    showToast(`Saved changes to "${data.product.title}"`);
  }

  async function handleQuickStatus(prod: AdminDigitalProduct, nextStatus: DigitalPubStatus) {
    const token = await getIdToken();
    if (!token) return;
    const res = await adminFetch(`/api/admin/digital/products/${encodeURIComponent(prod.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: nextStatus }),
    });
    const data = (await res.json()) as { ok?: boolean; product?: AdminDigitalProduct; error?: string };
    if (!res.ok || !data.product) {
      showToast(data.error || 'Status update failed.');
      return;
    }
    await syncDigitalMetadataToFirestore(data.product);
    await refreshSyncedDigitalProducts();
    await loadDigitalOverview();
    showToast(`"${prod.title}" marked ${nextStatus}`);
  }

  async function handleUploadNewVersion(e: React.FormEvent) {
    e.preventDefault();
    if (!versionProd || !verFile || uploadingVer) return;
    setUploadingVer(true);
    try {
      const token = await getIdToken();
      if (!token) return;
      const base64 = await readFileAsBase64(verFile);
      const targetVer = verString.trim() || undefined;
      const fbSync = await tryUploadToFirebaseStorage(versionProd.id, targetVer || 'next', verFile);

      const res = await adminFetch(`/api/admin/digital/products/${encodeURIComponent(versionProd.id)}/upload`, {
        method: 'POST',
        body: JSON.stringify({
          fileName: verFile.name,
          mimeType: verFile.type || 'application/octet-stream',
          contentBase64: base64,
          version: targetVer,
          releaseNotes: verNotes.trim() || undefined,
          firebaseStoragePath: fbSync.path,
          firebaseStorageBucket: fbSync.bucket,
          firebaseStorageSynced: fbSync.synced,
          notifyEntitledBuyers: verNotifyBuyers,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        product?: AdminDigitalProduct;
        notifiedCustomers?: number;
        error?: string;
      };
      if (!res.ok || !data.product) {
        showToast(data.error || 'File replacement failed.');
        return;
      }
      await syncDigitalMetadataToFirestore(data.product);
      await refreshSyncedDigitalProducts();
      await loadDigitalOverview();
      setVersionProd(null);
      setVerFile(null);
      setVerNotes('');
      showToast(
        `Uploaded v${data.product.version} (${data.notifiedCustomers || 0} buyer notification(s) processed)`,
      );
    } finally {
      setUploadingVer(false);
    }
  }

  async function handleDeliveryToggle(delivery: AdminDigitalDelivery, action: 'revoke' | 'restore') {
    const token = await getIdToken();
    if (!token) return;
    const res = await adminFetch(`/api/admin/digital/deliveries/${encodeURIComponent(delivery.deliveryId)}/${action}`, {
      method: 'POST',
      body: JSON.stringify({ reason: revokeReasonInput }),
    });
    const data = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok) {
      showToast(data.error || 'Failed to update access status.');
      return;
    }
    showToast(
      action === 'revoke'
        ? `Revoked download access for ${delivery.orderRef}`
        : `Restored download access for ${delivery.orderRef}`,
    );
    setInspectDelivery(null);
    await loadDigitalOverview();
  }

  const m = overview?.metrics;

  return (
    <section className="space-y-gutter-lg">
      {/* Header + Action */}
      <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
        <div className="flex flex-wrap items-center justify-between gap-gutter-md">
          <div>
            <h2 className="font-headline text-headline-sm text-light-on-surface">
              Digital Products, Vault Storage &amp; Automatic Delivery
            </h2>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Upload PDFs, e-books, documents, spreadsheets, videos, audio, software &amp; templates; manage versions, expiring signed links, quotas, and refund revocations.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={loadDigitalOverview}
              disabled={loading}
              className="px-gutter-md py-2 rounded border border-light-outline-variant hover:border-light-primary text-light-primary font-label text-label-md cursor-pointer disabled:opacity-50"
            >
              {loading ? 'Refreshing...' : 'Refresh'}
            </button>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container cursor-pointer"
            >
              + Upload Digital Product
            </button>
          </div>
        </div>

        {/* Summary Metrics Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-gutter-sm">
          <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
            <p className="font-label text-label-sm text-light-on-surface-variant">Total Products</p>
            <p className="font-headline text-headline-sm text-light-on-surface tabular-nums">
              {m?.totalProducts ?? 0}
            </p>
          </div>
          <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
            <p className="font-label text-label-sm text-light-on-surface-variant">Published</p>
            <p className="font-headline text-headline-sm text-light-primary tabular-nums">
              {m?.publishedProducts ?? 0}
            </p>
          </div>
          <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
            <p className="font-label text-label-sm text-light-on-surface-variant">Draft / Unpub / Arch</p>
            <p className="font-headline text-headline-sm text-light-on-surface tabular-nums">
              {(m?.unpublishedProducts ?? 0) + (m?.archivedProducts ?? 0)}
            </p>
          </div>
          <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
            <p className="font-label text-label-sm text-light-on-surface-variant">Verified Sales</p>
            <p className="font-headline text-headline-sm text-success tabular-nums">
              {m?.totalDigitalSales ?? 0}{' '}
              <span className="font-body text-body-sm">(${(m?.totalDigitalRevenueUsd ?? 0).toFixed(2)})</span>
            </p>
          </div>
          <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
            <p className="font-label text-label-sm text-light-on-surface-variant">Downloads Logged</p>
            <p className="font-headline text-headline-sm text-light-primary tabular-nums">
              {m?.totalDownloadsCompleted ?? 0}
            </p>
          </div>
          <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low">
            <p className="font-label text-label-sm text-light-on-surface-variant">Failed / Revoked</p>
            <p className="font-headline text-headline-sm text-light-error tabular-nums">
              {m?.failedDeliveries ?? 0} / {m?.refundOrRevokedCount ?? 0}
            </p>
          </div>
        </div>

        {/* Search, Category, Status, Date & Sort Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 pt-2 border-t border-light-outline-variant">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search products, order refs, emails..."
            className="lg:col-span-2 rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
          />
          <select
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
            className="rounded border border-light-outline-variant px-2.5 py-2 font-body text-body-sm"
          >
            <option value="all">All Categories</option>
            {(overview?.categories || DIGITAL_CATEGORIES).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded border border-light-outline-variant px-2.5 py-2 font-body text-body-sm"
          >
            <option value="all">All Statuses</option>
            <option value="published">Published</option>
            <option value="unpublished">Unpublished</option>
            <option value="draft">Draft</option>
            <option value="archived">Archived</option>
          </select>
          <select
            value={sortOrder}
            onChange={(e) => setSortOrder(e.target.value)}
            className="rounded border border-light-outline-variant px-2.5 py-2 font-body text-body-sm"
          >
            <option value="newest">Newest Updated</option>
            <option value="sales_desc">Highest Sales</option>
            <option value="downloads_desc">Most Downloads</option>
            <option value="price_asc">Price: Low to High</option>
            <option value="price_desc">Price: High to Low</option>
            <option value="title_asc">Title A–Z</option>
          </select>
          <div className="flex gap-1">
            <input
              type="date"
              aria-label="Filter from date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-1/2 rounded border border-light-outline-variant px-2 py-2 font-body text-body-sm"
            />
            <input
              type="date"
              aria-label="Filter to date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="w-1/2 rounded border border-light-outline-variant px-2 py-2 font-body text-body-sm"
            />
          </div>
        </div>
      </div>

      {/* Digital Products Catalog Management Table */}
      <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-headline text-title-lg text-light-on-surface">
            Digital Product Catalog &amp; Version Storage ({overview?.products.length ?? 0})
          </h3>
          <span className="font-body text-body-sm text-light-on-surface-variant">
            Zero permanent public URLs exposed — files stream strictly via short-lived signed links
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left font-body text-body-sm">
            <thead className="border-b border-light-outline-variant text-light-on-surface-variant font-label text-label-md">
              <tr>
                <th className="py-2 pr-4">Product</th>
                <th className="py-2 pr-4">File &amp; Version</th>
                <th className="py-2 pr-4">Price / Sales</th>
                <th className="py-2 pr-4">Limits</th>
                <th className="py-2 pr-4">Status</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-light-outline-variant">
              {(overview?.products || []).map((prod) => (
                <tr key={prod.id}>
                  <td className="py-3 pr-4">
                    <div className="flex items-center gap-3">
                      <ResilientImage
                        src={prod.thumbnailUrl}
                        alt={prod.title}
                        className="w-10 h-10 rounded object-cover border border-light-outline-variant shrink-0"
                        fallbackIcon="description"
                      />
                      <div>
                        <p className="font-title text-title-sm text-light-on-surface">{prod.title}</p>
                        <p className="font-body text-body-sm text-light-on-surface-variant">
                          {prod.category} • <span className="font-mono text-mono-sm">{prod.id}</span>
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="py-3 pr-4">
                    <p className="font-mono text-mono-sm text-light-on-surface">
                      v{prod.version} • {formatBytes(prod.fileSizeBytes)}
                    </p>
                    <p className="font-body text-body-sm text-light-on-surface-variant truncate max-w-[220px]">
                      {prod.fileName || 'No file attached'} •{' '}
                      <span className={prod.firebaseStorageSynced ? 'text-success' : 'text-light-primary'}>
                        {prod.firebaseStorageSynced ? 'Firebase + Vault' : 'Private Server Vault'}
                      </span>
                    </p>
                  </td>
                  <td className="py-3 pr-4 tabular-nums">
                    <p className="font-semibold text-light-on-surface">${prod.priceUsd.toFixed(2)}</p>
                    <p className="text-light-on-surface-variant">
                      {prod.activeSalesCount} sales • {prod.totalDownloads} DL
                    </p>
                  </td>
                  <td className="py-3 pr-4 tabular-nums">
                    <p>{prod.maxDownloads} downloads max</p>
                    <p className="text-light-on-surface-variant">{prod.linkTtlMinutes}m link TTL</p>
                  </td>
                  <td className="py-3 pr-4">
                    <span
                      className={`px-2 py-0.5 rounded-full font-label text-label-sm ${
                        prod.status === 'published'
                          ? 'bg-success-container text-on-success-container'
                          : prod.status === 'archived'
                            ? 'bg-light-error-container text-light-on-error-container'
                            : 'bg-warning-container text-on-warning-container'
                      }`}
                    >
                      {prod.status}
                    </span>
                  </td>
                  <td className="py-3">
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => setPreviewProd(prod)}
                        className="px-2 py-1 rounded border border-light-outline-variant hover:border-light-primary font-label text-label-sm cursor-pointer"
                      >
                        Preview
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditProd(prod);
                          setEditTitle(prod.title);
                          setEditCat(prod.category);
                          setEditPrice(String(prod.priceUsd));
                          setEditStatus(prod.status);
                          setEditMaxDl(String(prod.maxDownloads));
                          setEditTtlMin(String(prod.linkTtlMinutes));
                          setEditThumb(prod.thumbnailUrl || '');
                          setEditDesc(prod.description);
                        }}
                        className="px-2 py-1 rounded border border-light-outline-variant hover:border-light-primary font-label text-label-sm text-light-primary cursor-pointer"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setVersionProd(prod);
                          setVerString('');
                          setVerNotes('');
                          setVerFile(null);
                          setVerNotifyBuyers(true);
                        }}
                        className="px-2 py-1 rounded border border-light-primary text-light-primary font-label text-label-sm cursor-pointer"
                      >
                        New Version
                      </button>
                      {prod.status !== 'published' ? (
                        <button
                          type="button"
                          onClick={() => handleQuickStatus(prod, 'published')}
                          className="px-2 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
                        >
                          Publish
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleQuickStatus(prod, 'unpublished')}
                          className="px-2 py-1 rounded border border-warning text-on-warning-container font-label text-label-sm cursor-pointer"
                        >
                          Unpublish
                        </button>
                      )}
                      {prod.status !== 'archived' && (
                        <button
                          type="button"
                          onClick={() => handleQuickStatus(prod, 'archived')}
                          className="px-2 py-1 rounded border border-light-error text-light-error font-label text-label-sm cursor-pointer"
                        >
                          Archive
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Digital Deliveries & Customer Licenses */}
      <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-headline text-title-lg text-light-on-surface">
            Digital Orders, Deliveries &amp; Access Controls ({overview?.deliveries.length ?? 0})
          </h3>
          <span className="font-body text-body-sm text-light-on-surface-variant">
            Unlocked exclusively after server payment verification • Revoked automatically on refund
          </span>
        </div>

        {(overview?.deliveries || []).length === 0 ? (
          <p className="font-body text-body-sm text-light-on-surface-variant py-4">
            No verified digital deliveries recorded yet. Complete a digital checkout to see live entitlements and signed download telemetry.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left font-body text-body-sm">
              <thead className="border-b border-light-outline-variant text-light-on-surface-variant font-label text-label-md">
                <tr>
                  <th className="py-2 pr-4">Order / License</th>
                  <th className="py-2 pr-4">Customer</th>
                  <th className="py-2 pr-4">Product &amp; Ver</th>
                  <th className="py-2 pr-4">Downloads</th>
                  <th className="py-2 pr-4">Email Status</th>
                  <th className="py-2 pr-4">Access</th>
                  <th className="py-2">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant">
                {(overview?.deliveries || []).map((del) => (
                  <tr key={del.deliveryId}>
                    <td className="py-2.5 pr-4">
                      <p className="font-mono text-mono-sm text-light-primary">{del.orderRef}</p>
                      <p className="font-mono text-mono-sm text-light-on-surface-variant">{del.deliveryId}</p>
                    </td>
                    <td className="py-2.5 pr-4">
                      <p className="font-semibold text-light-on-surface">{del.customerName}</p>
                      <p className="text-light-on-surface-variant">{del.customerEmail}</p>
                    </td>
                    <td className="py-2.5 pr-4">
                      <p className="font-semibold text-light-on-surface">{del.productTitle}</p>
                      <p className="font-mono text-mono-sm text-light-on-surface-variant">v{del.versionGranted}</p>
                    </td>
                    <td className="py-2.5 pr-4 tabular-nums">
                      {del.downloadsUsed} / {del.maxDownloads}
                    </td>
                    <td className="py-2.5 pr-4">
                      <span
                        className={`px-2 py-0.5 rounded-full font-label text-label-sm ${
                          del.emailStatus === 'sent'
                            ? 'bg-success-container text-on-success-container'
                            : del.emailStatus === 'failed'
                              ? 'bg-light-error-container text-light-on-error-container'
                              : 'bg-warning-container text-on-warning-container'
                        }`}
                      >
                        {del.emailStatus === 'not_configured' ? 'Not Configured' : del.emailStatus}
                      </span>
                    </td>
                    <td className="py-2.5 pr-4">
                      <span
                        className={`px-2 py-0.5 rounded-full font-label text-label-sm ${
                          del.status === 'active'
                            ? 'bg-success-container text-on-success-container'
                            : 'bg-light-error-container text-light-on-error-container'
                        }`}
                      >
                        {del.status}
                      </span>
                    </td>
                    <td className="py-2.5">
                      <button
                        type="button"
                        onClick={() => setInspectDelivery(del)}
                        className="px-2.5 py-1 rounded border border-light-outline-variant hover:border-light-primary text-light-primary font-label text-label-sm cursor-pointer"
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Transactional Email & Recent Download Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-lg">
        <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-headline text-title-lg text-light-on-surface">
              Transactional Email Status
            </h3>
            <span
              className={`px-2.5 py-0.5 rounded-full font-label text-label-sm ${
                overview?.emailStatus.configured
                  ? 'bg-success-container text-on-success-container'
                  : 'bg-warning-container text-on-warning-container'
              }`}
            >
              {overview?.emailStatus.configured ? `Live (${overview.emailStatus.provider})` : 'Secret Not Configured'}
            </span>
          </div>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            {overview?.emailStatus.detail}
          </p>
          <div className="space-y-2 max-h-60 overflow-y-auto divide-y divide-light-outline-variant">
            {(overview?.emailLogs || []).slice(0, 12).map((log) => (
              <div key={log.id} className="pt-2 font-body text-body-sm">
                <div className="flex justify-between gap-2">
                  <strong className="text-light-on-surface">{log.template}</strong>
                  <span className="font-mono text-mono-sm">{log.status}</span>
                </div>
                <p className="text-light-on-surface-variant">
                  To: {log.recipientEmail} • {log.detail}
                </p>
              </div>
            ))}
            {(overview?.emailLogs || []).length === 0 && (
              <p className="font-body text-body-sm text-light-on-surface-variant">No email events dispatched yet.</p>
            )}
          </div>
        </div>

        <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
          <h3 className="font-headline text-title-lg text-light-on-surface">
            Recent Signed Download Activity ({overview?.recentDownloads.length ?? 0})
          </h3>
          <div className="space-y-2 max-h-64 overflow-y-auto divide-y divide-light-outline-variant">
            {(overview?.recentDownloads || []).slice(0, 15).map((ev) => (
              <div key={ev.id} className="pt-2 font-body text-body-sm">
                <div className="flex justify-between gap-2">
                  <strong className="text-light-on-surface">{ev.productTitle}</strong>
                  <span
                    className={`font-mono text-mono-sm ${
                      ev.outcome === 'completed' ? 'text-success' : 'text-light-error'
                    }`}
                  >
                    {ev.outcome}
                  </span>
                </div>
                <p className="text-light-on-surface-variant">
                  {ev.orderRef} • {ev.customerEmail} • {ev.detail}
                </p>
              </div>
            ))}
            {(overview?.recentDownloads || []).length === 0 && (
              <p className="font-body text-body-sm text-light-on-surface-variant">No download activity recorded yet.</p>
            )}
          </div>
        </div>
      </div>

      {/* CREATE & UPLOAD MODAL */}
      {createOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md overflow-y-auto"
          onClick={() => setCreateOpen(false)}
        >
          <form
            onSubmit={handleCreateDigitalProduct}
            onClick={(e) => e.stopPropagation()}
            className="max-w-lg w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3 my-auto"
          >
            <h3 className="font-headline text-headline-sm text-light-on-surface">
              Upload New Digital Product
            </h3>
            <input
              required
              placeholder="Product Title"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
              >
                {DIGITAL_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select
                value={newStatus}
                onChange={(e) => setNewStatus(e.target.value as DigitalPubStatus)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
              >
                <option value="published">Published</option>
                <option value="draft">Draft</option>
                <option value="unpublished">Unpublished</option>
              </select>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <label className="text-body-sm">
                Price (USD)
                <input
                  required
                  type="number"
                  step="0.01"
                  value={newPrice}
                  onChange={(e) => setNewPrice(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-2.5 py-1.5 font-body text-body-sm"
                />
              </label>
              <label className="text-body-sm">
                Version
                <input
                  required
                  value={newVersion}
                  onChange={(e) => setNewVersion(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-2.5 py-1.5 font-mono text-mono-sm"
                />
              </label>
              <label className="text-body-sm">
                Max Downloads
                <input
                  required
                  type="number"
                  min={1}
                  max={1000}
                  value={newMaxDl}
                  onChange={(e) => setNewMaxDl(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-2.5 py-1.5 font-body text-body-sm"
                />
              </label>
              <label className="text-body-sm">
                Link TTL (min)
                <input
                  required
                  type="number"
                  min={1}
                  max={1440}
                  value={newTtlMin}
                  onChange={(e) => setNewTtlMin(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-2.5 py-1.5 font-body text-body-sm"
                />
              </label>
            </div>
            <input
              placeholder="Thumbnail Image URL (optional)"
              value={newThumbUrl}
              onChange={(e) => setNewThumbUrl(e.target.value)}
              className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
            />
            <textarea
              rows={2}
              placeholder="Product description & included resources..."
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
            />
            <div className="p-3 rounded border border-dashed border-light-primary bg-light-surface-container-low space-y-1">
              <label className="block font-label text-label-md text-light-on-surface">
                Digital Product File (PDF, EPUB, DOCX, XLSX, PPTX, MP4, MP3, ZIP, DMG, EXE, FIG, PSD)
              </label>
              <input
                required
                type="file"
                accept={ACCEPTED_FILE_EXTENSIONS}
                onChange={(e) => setNewFile(e.target.files?.[0] || null)}
                className="w-full font-body text-body-sm"
              />
              {newFile && (
                <p className="font-mono text-mono-sm text-light-primary">
                  Selected: {newFile.name} ({formatBytes(newFile.size)})
                </p>
              )}
            </div>
            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="flex-1 py-2 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingNew}
                className="flex-1 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer disabled:opacity-50"
              >
                {savingNew ? 'Uploading...' : 'Upload & Save Product'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* EDIT METADATA MODAL */}
      {editProd && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setEditProd(null)}
        >
          <form
            onSubmit={handleSaveEditProduct}
            onClick={(e) => e.stopPropagation()}
            className="max-w-lg w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3"
          >
            <h3 className="font-headline text-headline-sm text-light-on-surface">
              Edit Digital Product: {editProd.title}
            </h3>
            <input
              required
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-md"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={editCat}
                onChange={(e) => setEditCat(e.target.value)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
              >
                {DIGITAL_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select
                value={editStatus}
                onChange={(e) => setEditStatus(e.target.value as DigitalPubStatus)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
              >
                <option value="published">Published</option>
                <option value="unpublished">Unpublished</option>
                <option value="draft">Draft</option>
                <option value="archived">Archived</option>
              </select>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <label className="text-body-sm">
                Price (USD)
                <input
                  required
                  type="number"
                  step="0.01"
                  value={editPrice}
                  onChange={(e) => setEditPrice(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-2.5 py-1.5 font-body text-body-sm"
                />
              </label>
              <label className="text-body-sm">
                Max Downloads
                <input
                  required
                  type="number"
                  min={1}
                  max={1000}
                  value={editMaxDl}
                  onChange={(e) => setEditMaxDl(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-2.5 py-1.5 font-body text-body-sm"
                />
              </label>
              <label className="text-body-sm">
                Link TTL (min)
                <input
                  required
                  type="number"
                  min={1}
                  max={1440}
                  value={editTtlMin}
                  onChange={(e) => setEditTtlMin(e.target.value)}
                  className="w-full rounded border border-light-outline-variant px-2.5 py-1.5 font-body text-body-sm"
                />
              </label>
            </div>
            <input
              placeholder="Thumbnail URL (optional)"
              value={editThumb}
              onChange={(e) => setEditThumb(e.target.value)}
              className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
            />
            <textarea
              rows={3}
              value={editDesc}
              onChange={(e) => setEditDesc(e.target.value)}
              className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setEditProd(null)}
                className="flex-1 py-2 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
              >
                Save Updates
              </button>
            </div>
          </form>
        </div>
      )}

      {/* REPLACE FILE / NEW VERSION MODAL */}
      {versionProd && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setVersionProd(null)}
        >
          <form
            onSubmit={handleUploadNewVersion}
            onClick={(e) => e.stopPropagation()}
            className="max-w-md w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3"
          >
            <h3 className="font-headline text-headline-sm text-light-on-surface">
              Replace File &amp; Bump Version
            </h3>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              {versionProd.title} • Current Version: <strong>v{versionProd.version}</strong>
            </p>
            <input
              placeholder="New Version (leave blank to auto-increment)"
              value={verString}
              onChange={(e) => setVerString(e.target.value)}
              className="w-full rounded border border-light-outline-variant px-3 py-2 font-mono text-mono-sm"
            />
            <textarea
              rows={2}
              placeholder="Release notes for customers..."
              value={verNotes}
              onChange={(e) => setVerNotes(e.target.value)}
              className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
            />
            <input
              required
              type="file"
              accept={ACCEPTED_FILE_EXTENSIONS}
              onChange={(e) => setVerFile(e.target.files?.[0] || null)}
              className="w-full font-body text-body-sm"
            />
            <label className="flex items-center gap-2 font-body text-body-sm cursor-pointer">
              <input
                type="checkbox"
                checked={verNotifyBuyers}
                onChange={(e) => setVerNotifyBuyers(e.target.checked)}
              />
              <span>Notify active entitled customers via email about this update</span>
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setVersionProd(null)}
                className="flex-1 py-2 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={uploadingVer}
                className="flex-1 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer disabled:opacity-50"
              >
                {uploadingVer ? 'Uploading...' : 'Upload Version'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* PREVIEW & VERSION HISTORY MODAL */}
      {previewProd && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setPreviewProd(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-lg w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3"
          >
            <div className="flex justify-between items-start gap-2">
              <h3 className="font-headline text-headline-sm text-light-on-surface">{previewProd.title}</h3>
              <button
                type="button"
                onClick={() => setPreviewProd(null)}
                className="px-2 py-1 rounded border border-light-outline-variant font-label text-label-sm cursor-pointer"
              >
                Close
              </button>
            </div>
            <p className="font-body text-body-sm text-light-on-surface-variant">{previewProd.description}</p>
            <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low font-mono text-mono-sm space-y-1">
              <p>Active File: {previewProd.fileName || 'None'}</p>
              <p>MIME: {previewProd.mimeType || 'N/A'}</p>
              <p>Size: {formatBytes(previewProd.fileSizeBytes)}</p>
              <p>SHA-256: {previewProd.checksumSha256 ? `${previewProd.checksumSha256.slice(0, 24)}...` : 'N/A'}</p>
              <p>Firebase Path: {previewProd.firebaseStoragePath || 'N/A'}</p>
              <p>Firebase Synced: {previewProd.firebaseStorageSynced ? 'Yes' : 'Vault Only (Enable Storage Rules in Console)'}</p>
            </div>
            <div>
              <p className="font-label text-label-md text-light-on-surface mb-1">
                Version History ({previewProd.versionHistory.length})
              </p>
              <div className="space-y-1 max-h-40 overflow-y-auto divide-y divide-light-outline-variant">
                {previewProd.versionHistory.map((v, i) => (
                  <div key={`${v.version}-${i}`} className="pt-1.5 font-body text-body-sm">
                    <p>
                      <strong>v{v.version}</strong> • {v.fileName} ({formatBytes(v.fileSizeBytes)})
                    </p>
                    <p className="text-light-on-surface-variant">
                      {new Date(v.uploadedAt).toLocaleString()} {v.releaseNotes ? `• ${v.releaseNotes}` : ''}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* INSPECT DELIVERY MODAL */}
      {inspectDelivery && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setInspectDelivery(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-lg w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3"
          >
            <div className="flex justify-between items-start gap-2">
              <div>
                <h3 className="font-headline text-headline-sm text-light-on-surface">
                  Digital Delivery {inspectDelivery.deliveryId}
                </h3>
                <p className="font-mono text-mono-sm text-light-primary">
                  Order {inspectDelivery.orderRef} • Tx {inspectDelivery.txRef}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectDelivery(null)}
                className="px-2 py-1 rounded border border-light-outline-variant font-label text-label-sm cursor-pointer"
              >
                Close
              </button>
            </div>
            <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low font-body text-body-sm space-y-1">
              <p>Customer: <strong>{inspectDelivery.customerName}</strong> ({inspectDelivery.customerEmail})</p>
              <p>Product: <strong>{inspectDelivery.productTitle}</strong> (v{inspectDelivery.versionGranted})</p>
              <p>Quota Used: {inspectDelivery.downloadsUsed} of {inspectDelivery.maxDownloads} (TTL: {inspectDelivery.linkTtlMinutes}m)</p>
              <p>Email Dispatch: <strong>{inspectDelivery.emailStatus}</strong> — {inspectDelivery.emailDetail}</p>
              {inspectDelivery.revokedReason && (
                <p className="text-light-error">Revocation Reason: {inspectDelivery.revokedReason}</p>
              )}
            </div>
            {inspectDelivery.status === 'active' ? (
              <div className="space-y-2">
                <input
                  value={revokeReasonInput}
                  onChange={(e) => setRevokeReasonInput(e.target.value)}
                  placeholder="Reason for revoking access..."
                  className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
                />
                <button
                  type="button"
                  onClick={() => handleDeliveryToggle(inspectDelivery, 'revoke')}
                  className="w-full py-2 rounded bg-light-error text-light-on-error font-label text-label-md cursor-pointer"
                >
                  Revoke Customer Download Access
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => handleDeliveryToggle(inspectDelivery, 'restore')}
                className="w-full py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
              >
                Restore Customer Download Access
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
