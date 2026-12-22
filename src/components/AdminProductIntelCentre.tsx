import { useCallback, useEffect, useState } from 'react';

type SubTab = 'catalog' | 'imports' | 'pricing' | 'media' | 'performance' | 'quality';

interface QualityBreakdownItem {
  criterion: string;
  pointsEarned: number;
  maxPoints: number;
  passed: boolean;
  note: string;
}

interface QualityReport {
  productId: string;
  title: string;
  division: string;
  score: number;
  maxScore: number;
  grade: 'complete' | 'good' | 'needs_attention' | 'critical';
  issues: { code: string; severity: 'warning' | 'critical'; message: string }[];
  breakdown: QualityBreakdownItem[];
}

interface MediaAsset {
  id: string;
  url: string;
  altText: string;
  order: number;
  optimizationHint: string;
  rightsConfirmed: boolean;
  rightsNote?: string;
}

interface AiDraft {
  generatedAt: string;
  generatorMode: string;
  modelUsed?: string;
  title: string;
  shortDescription: string;
  detailedDescription: string;
  highlights: string[];
  specificationsSummary: string;
  seoTitle: string;
  seoDescription: string;
  searchKeywords: string[];
  faqs: { question: string; answer: string }[];
  unverifiedClaimsWarning: string;
}

interface ManagedProduct {
  id: string;
  sku?: string;
  title: string;
  shortDescription?: string;
  description: string;
  division: 'physical' | 'digital' | 'subscription';
  category: string;
  subcategory?: string;
  brand?: string;
  supplierName?: string;
  source: string;
  approvalStatus: 'draft' | 'pending_review' | 'approved_published' | 'paused' | 'archived';
  priceUsd: number;
  costUsd: number | null;
  markupType: 'percent' | 'fixed' | 'manual';
  markupValue: number;
  manualPriceOverride: boolean;
  stockCount: number;
  availabilityVerified: boolean;
  unavailableMarkets: string[];
  specs: { label: string; value: string; verified?: boolean }[];
  variations: { name: string; options: string[] }[];
  media: MediaAsset[];
  pendingAiDraft?: AiDraft;
  pendingCategorySuggestion?: {
    division: string;
    category: string;
    subcategory: string;
    confidence: number;
    rationale: string;
    status: string;
  };
  priceHistory: {
    id: string;
    changedAt: string;
    actorEmail: string;
    previousPriceUsd: number | null;
    newPriceUsd: number;
    reason: string;
    mode: string;
  }[];
}

interface ImportBatch {
  batchId: string;
  createdAt: string;
  sourceType: string;
  status: string;
  totalRows: number;
  validRows: number;
  duplicateRows: number;
  invalidRows: number;
  disclaimer: string;
  previewItems: {
    tempId: string;
    normalizedTitle: string;
    division: string;
    category: string;
    priceUsd: number;
    costUsd: number | null;
    imageValid: boolean;
    imageIssue?: string;
    priceValid: boolean;
    priceIssue?: string;
    duplicateMatchId?: string;
    duplicateReason?: string;
    existingProtectedMatch: boolean;
  }[];
}

interface ProductIntelOverview {
  summary: {
    managedTotal: number;
    publishedCount: number;
    pendingReviewCount: number;
    draftCount: number;
    archivedCount: number;
    avgQualityScore: number | null;
    liveCatalogCount: number;
    verifiedStorePayments: number;
    verifiedStoreRefunds: number;
  };
  fxSnapshot: {
    source: string;
    sourceLabel: string;
    verifiedLive: boolean;
    rateDate: string;
    disclaimer: string;
  };
  products: ManagedProduct[];
  qualityReports: QualityReport[];
  pricingSummary: {
    productId: string;
    title: string;
    priceUsd: number;
    costUsd: number | null;
    marginUsd: number | null;
    marginPercent: number | null;
    manualPriceOverride: boolean;
    regionalPrices: Record<string, number>;
    historyCount: number;
  }[];
  pricingAlerts: { id: string; productId: string; title: string; severity: string; message: string }[];
  performance: {
    productId: string;
    title: string;
    division: string;
    stockCount: number;
    views: number;
    searchImpressions: number;
    addToCartCount: number;
    purchases: number;
    refunds: number;
    conversionRate: number | null;
    profitUsd: number | null;
  }[];
  attentionList: { productId: string; title: string; reason: string; severity: string }[];
  importBatches: ImportBatch[];
  recentSearchLogs: { query: string; parsedIntent: string; resultCount: number; at: string }[];
  honestyNotes: string[];
}

interface Props {
  adminFetch: (url: string, init?: RequestInit) => Promise<Response>;
  showToast: (msg: string) => void;
}

const MARKETS = ['NG', 'UK', 'US'] as const;

export function AdminProductIntelCentre({ adminFetch, showToast }: Props) {
  const [subTab, setSubTab] = useState<SubTab>('catalog');
  const [data, setData] = useState<ProductIntelOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [selectedProductId, setSelectedProductId] = useState<string>('');

  // Create Product Form
  const [newTitle, setNewTitle] = useState('');
  const [newDivision, setNewDivision] = useState<'physical' | 'digital' | 'subscription'>('physical');
  const [newCategory, setNewCategory] = useState('');
  const [newBrand, setNewBrand] = useState('');
  const [newPrice, setNewPrice] = useState('49.99');
  const [newCost, setNewCost] = useState('25');
  const [newStock, setNewStock] = useState('15');
  const [newDescription, setNewDescription] = useState('');
  const [newImageUrl, setNewImageUrl] = useState('');
  const [newUnavailable, setNewUnavailable] = useState<string[]>([]);

  // Import Staging Form
  const [csvText, setCsvText] = useState(
    'title,division,category,priceUsd,costUsd,stockCount,description\n"Compact Ergonomic Mesh Chair",physical,Furniture,129,72,20,"Compact office chair with breathable mesh back for small home workspaces."',
  );
  const [importSource, setImportSource] = useState<'bulk_csv' | 'supplier_feed'>('bulk_csv');

  // Pricing Edit
  const [editPrice, setEditPrice] = useState('');
  const [editCost, setEditCost] = useState('');
  const [editMarkup, setEditMarkup] = useState('30');
  const [editMarkupType, setEditMarkupType] = useState<'percent' | 'fixed' | 'manual'>('manual');
  const [editReason, setEditReason] = useState('');

  // Media Edit
  const [mediaUrl, setMediaUrl] = useState('');
  const [mediaAlt, setMediaAlt] = useState('');
  const [mediaRights, setMediaRights] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminFetch('/api/admin/product-intel/overview');
      const json = (await res.json()) as ProductIntelOverview;
      if (res.ok) {
        setData(json);
        if (!selectedProductId && json.products.length > 0) {
          setSelectedProductId(json.products[0].id);
        }
      } else {
        showToast('Failed to load Product Intelligence overview.');
      }
    } catch {
      showToast('Network error loading Product Intelligence.');
    } finally {
      setLoading(false);
    }
  }, [adminFetch, selectedProductId, showToast]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const selectedProduct = data?.products.find((p) => p.id === selectedProductId) || null;
  const selectedQuality = data?.qualityReports.find((q) => q.productId === selectedProductId) || null;

  async function handleCreateProduct(e: React.FormEvent) {
    e.preventDefault();
    if (!newTitle.trim()) return;
    setBusy(true);
    try {
      const res = await adminFetch('/api/admin/product-intel/products', {
        method: 'POST',
        body: JSON.stringify({
          title: newTitle.trim(),
          division: newDivision,
          category: newCategory.trim() || undefined,
          brand: newBrand.trim() || undefined,
          priceUsd: Number(newPrice),
          costUsd: newCost.trim() ? Number(newCost) : null,
          manualPriceOverride: true,
          stockCount: Number(newStock),
          description: newDescription.trim(),
          availabilityVerified: true,
          unavailableMarkets: newUnavailable,
          media: newImageUrl.trim() ? [{ url: newImageUrl.trim(), altText: newTitle.trim(), rightsConfirmed: false }] : [],
          approvalStatus: 'draft',
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Could not create product.');
        return;
      }
      showToast(json.duplicateWarning ? `Created draft (Duplicate warning: ${json.duplicateWarning})` : 'Product draft created.');
      setNewTitle('');
      setNewCategory('');
      setNewBrand('');
      setNewDescription('');
      setNewImageUrl('');
      setNewUnavailable([]);
      setSelectedProductId(json.product.id);
      await loadOverview();
    } finally {
      setBusy(false);
    }
  }

  async function handleStatusChange(productId: string, approvalStatus: ManagedProduct['approvalStatus']) {
    setBusy(true);
    try {
      const res = await adminFetch(`/api/admin/product-intel/products/${productId}`, {
        method: 'PATCH',
        body: JSON.stringify({ approvalStatus }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Status update blocked.');
        return;
      }
      showToast(`Product status set to ${approvalStatus}.`);
      await loadOverview();
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerateAiDraft(productId: string) {
    setBusy(true);
    try {
      const res = await adminFetch(`/api/admin/product-intel/products/${productId}/ai-draft`, {
        method: 'POST',
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'AI draft generation failed.');
        return;
      }
      showToast(`AI draft ready (${json.draft.generatorMode}). Review before approving.`);
      await loadOverview();
    } finally {
      setBusy(false);
    }
  }

  async function handleAiDraftDecision(productId: string, approve: boolean) {
    setBusy(true);
    try {
      const res = await adminFetch(`/api/admin/product-intel/products/${productId}/ai-draft/decision`, {
        method: 'POST',
        body: JSON.stringify({ approve }),
      });
      if (res.ok) {
        showToast(approve ? 'AI draft approved and applied.' : 'AI draft discarded.');
        await loadOverview();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleCategoryDecision(productId: string, decision: 'approve' | 'reject') {
    setBusy(true);
    try {
      const res = await adminFetch(`/api/admin/product-intel/products/${productId}/category/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      if (res.ok) {
        showToast(decision === 'approve' ? 'Suggested category approved.' : 'Category suggestion rejected.');
        await loadOverview();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleStageImport(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await adminFetch('/api/admin/product-intel/imports/stage', {
        method: 'POST',
        body: JSON.stringify({ sourceType: importSource, csvText }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Import preview failed.');
        return;
      }
      showToast(`Staged ${json.batch.totalRows} row(s) for review.`);
      await loadOverview();
    } finally {
      setBusy(false);
    }
  }

  async function handleDecideBatch(batchId: string, decision: 'approve_stage' | 'reject') {
    setBusy(true);
    try {
      const res = await adminFetch(`/api/admin/product-intel/imports/${batchId}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision, skipDuplicates: true }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Batch decision failed.');
        return;
      }
      showToast(
        decision === 'reject'
          ? 'Import batch rejected.'
          : `Staged ${json.createdCount} item(s) to pending_review (${json.skippedCount} skipped).`,
      );
      await loadOverview();
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdatePricing(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProduct) return;
    setBusy(true);
    try {
      const res = await adminFetch(`/api/admin/product-intel/products/${selectedProduct.id}/pricing`, {
        method: 'POST',
        body: JSON.stringify({
          costUsd: editCost.trim() ? Number(editCost) : selectedProduct.costUsd,
          markupType: editMarkupType,
          markupValue: Number(editMarkup) || 0,
          manualPriceOverride: editMarkupType === 'manual',
          priceUsd: editPrice.trim() ? Number(editPrice) : selectedProduct.priceUsd,
          reason: editReason.trim() || 'Super Admin manual pricing update',
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Pricing update rejected.');
        return;
      }
      showToast(`Price updated to $${json.product.priceUsd.toFixed(2)}.`);
      setEditReason('');
      await loadOverview();
    } finally {
      setBusy(false);
    }
  }

  async function handleAddMedia(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProduct || !mediaUrl.trim()) return;
    setBusy(true);
    try {
      const next = [
        ...selectedProduct.media.map((m) => ({
          url: m.url,
          altText: m.altText,
          order: m.order,
          rightsConfirmed: m.rightsConfirmed,
          rightsNote: m.rightsNote,
        })),
        {
          url: mediaUrl.trim(),
          altText: mediaAlt.trim() || selectedProduct.title,
          order: selectedProduct.media.length,
          rightsConfirmed: mediaRights,
        },
      ];
      const res = await adminFetch(`/api/admin/product-intel/products/${selectedProduct.id}/media`, {
        method: 'POST',
        body: JSON.stringify({ media: next }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Image rejected by validation.');
        return;
      }
      showToast('Validated media asset added to gallery.');
      setMediaUrl('');
      setMediaAlt('');
      setMediaRights(false);
      await loadOverview();
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="p-gutter-lg rounded-xl border border-light-outline-variant bg-light-surface text-light-on-surface-variant font-body text-body-sm">
        Loading Product Intelligence Centre…
      </div>
    );
  }

  return (
    <div className="space-y-gutter-lg">
      {/* Summary Header */}
      <div className="p-gutter-lg rounded-xl border border-light-outline-variant bg-light-surface space-y-gutter-md">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-headline text-headline-sm text-light-on-surface">
              AI-Powered Product Intelligence &amp; Catalogue Centre
            </h2>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Single-owner catalogue controls. All AI descriptions, category suggestions, and imports require explicit Super Admin approval before publication.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="px-3 py-1.5 rounded border border-light-outline-variant bg-light-surface-container-low hover:border-light-primary font-label text-label-md cursor-pointer"
          >
            Refresh
          </button>
        </div>

        {data && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              { label: 'Active Live Catalogue', value: String(data.summary.liveCatalogCount) },
              { label: 'Managed Overlays', value: String(data.summary.managedTotal) },
              { label: 'Pending Review', value: String(data.summary.pendingReviewCount) },
              { label: 'Published Overlays', value: String(data.summary.publishedCount) },
              { label: 'Avg Quality Score', value: data.summary.avgQualityScore !== null ? `${data.summary.avgQualityScore}/100` : 'N/A' },
              { label: 'Pricing Alerts', value: String(data.pricingAlerts.length) },
            ].map((k) => (
              <div key={k.label} className="p-3 rounded-lg border border-light-outline-variant bg-light-surface-container-low">
                <p className="font-label text-label-sm text-light-on-surface-variant">{k.label}</p>
                <p className="font-headline text-headline-sm text-light-primary tabular-nums mt-0.5">{k.value}</p>
              </div>
            ))}
          </div>
        )}

        <div className="flex flex-wrap gap-2 border-t border-light-outline-variant pt-3">
          {(
            [
              { id: 'catalog', label: 'Catalogue & AI Copy' },
              { id: 'imports', label: 'Bulk & Supplier Imports' },
              { id: 'pricing', label: 'Pricing & Margins' },
              { id: 'media', label: 'Media Gallery' },
              { id: 'quality', label: 'Data Quality' },
              { id: 'performance', label: 'Performance & Logs' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`px-3 py-1.5 rounded font-label text-label-md cursor-pointer ${
                subTab === t.id
                  ? 'bg-light-primary text-light-on-primary'
                  : 'border border-light-outline-variant text-light-on-surface-variant hover:border-light-primary'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* TAB 1: CATALOGUE & AI COPY */}
      {subTab === 'catalog' && data && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-gutter-lg">
          <form onSubmit={handleCreateProduct} className="p-gutter-md rounded-xl border border-light-outline-variant bg-light-surface space-y-3 h-fit">
            <h3 className="font-title text-title-md text-light-on-surface">Create Managed Product</h3>
            <input
              type="text"
              required
              placeholder="Product title"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              className="w-full px-3 py-2 rounded border border-light-outline-variant bg-light-surface font-body text-body-sm"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={newDivision}
                onChange={(e) => setNewDivision(e.target.value as 'physical' | 'digital' | 'subscription')}
                className="px-3 py-2 rounded border border-light-outline-variant bg-light-surface font-body text-body-sm"
              >
                <option value="physical">Physical</option>
                <option value="digital">Digital</option>
                <option value="subscription">Subscription</option>
              </select>
              <input
                type="text"
                placeholder="Category (blank = AI suggest)"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                className="px-3 py-2 rounded border border-light-outline-variant bg-light-surface font-body text-body-sm"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <input type="number" step="0.01" placeholder="Price USD" value={newPrice} onChange={(e) => setNewPrice(e.target.value)} className="px-2 py-2 rounded border border-light-outline-variant font-body text-body-sm" />
              <input type="number" step="0.01" placeholder="Cost USD" value={newCost} onChange={(e) => setNewCost(e.target.value)} className="px-2 py-2 rounded border border-light-outline-variant font-body text-body-sm" />
              <input type="number" placeholder="Stock" value={newStock} onChange={(e) => setNewStock(e.target.value)} className="px-2 py-2 rounded border border-light-outline-variant font-body text-body-sm" />
            </div>
            <input type="text" placeholder="Brand" value={newBrand} onChange={(e) => setNewBrand(e.target.value)} className="w-full px-3 py-2 rounded border border-light-outline-variant font-body text-body-sm" />
            <input type="url" placeholder="Validated Image URL (optional)" value={newImageUrl} onChange={(e) => setNewImageUrl(e.target.value)} className="w-full px-3 py-2 rounded border border-light-outline-variant font-body text-body-sm" />
            <textarea
              rows={3}
              placeholder="Verified description (no unverified claims)"
              value={newDescription}
              onChange={(e) => setNewDescription(e.target.value)}
              className="w-full px-3 py-2 rounded border border-light-outline-variant font-body text-body-sm"
            />
            <div className="space-y-1">
              <p className="font-label text-label-sm text-light-on-surface-variant">Restrict Unavailable Markets:</p>
              <div className="flex flex-wrap gap-2">
                {MARKETS.map((m) => (
                  <label key={m} className="inline-flex items-center gap-1 font-body text-body-sm cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newUnavailable.includes(m)}
                      onChange={(e) =>
                        setNewUnavailable((prev) => (e.target.checked ? [...prev, m] : prev.filter((x) => x !== m)))
                      }
                    />
                    {m}
                  </label>
                ))}
              </div>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container disabled:opacity-50 cursor-pointer"
            >
              Save Product Draft
            </button>
          </form>

          <div className="lg:col-span-2 space-y-gutter-md">
            <div className="p-gutter-md rounded-xl border border-light-outline-variant bg-light-surface space-y-2">
              <h3 className="font-title text-title-md text-light-on-surface">Managed Products ({data.products.length})</h3>
              {data.products.length === 0 ? (
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  No managed overlay products yet. Create a product draft or stage a bulk/supplier import batch.
                </p>
              ) : (
                <div className="space-y-2 max-h-[300px] overflow-auto">
                  {data.products.map((p) => {
                    const q = data.qualityReports.find((r) => r.productId === p.id);
                    const active = p.id === selectedProductId;
                    return (
                      <div
                        key={p.id}
                        onClick={() => setSelectedProductId(p.id)}
                        className={`p-3 rounded-lg border cursor-pointer flex flex-wrap items-center justify-between gap-2 ${
                          active ? 'border-light-primary bg-light-surface-container-low' : 'border-light-outline-variant'
                        }`}
                      >
                        <div>
                          <p className="font-title text-title-sm text-light-on-surface">{p.title}</p>
                          <p className="font-body text-body-sm text-light-on-surface-variant">
                            {p.division} • {p.category || 'Uncategorised'} • ${p.priceUsd.toFixed(2)} • Status: {p.approvalStatus}
                          </p>
                        </div>
                        <span className="font-label text-label-sm px-2 py-1 rounded border border-light-outline-variant tabular-nums">
                          Quality {q?.score ?? 0}/100
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {selectedProduct && (
              <div className="p-gutter-md rounded-xl border border-light-outline-variant bg-light-surface space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="font-title text-title-md text-light-on-surface">{selectedProduct.title}</h4>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" disabled={busy} onClick={() => void handleGenerateAiDraft(selectedProduct.id)} className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer">
                      Generate AI Copy Draft
                    </button>
                    <button type="button" disabled={busy} onClick={() => void handleStatusChange(selectedProduct.id, 'approved_published')} className="px-3 py-1.5 rounded border border-light-primary text-light-primary font-label text-label-sm cursor-pointer">
                      Approve &amp; Publish
                    </button>
                    <button type="button" disabled={busy} onClick={() => void handleStatusChange(selectedProduct.id, 'paused')} className="px-3 py-1.5 rounded border border-light-outline-variant font-label text-label-sm cursor-pointer">
                      Pause
                    </button>
                    <button type="button" disabled={busy} onClick={() => void handleStatusChange(selectedProduct.id, 'archived')} className="px-3 py-1.5 rounded border border-light-outline-variant text-light-error font-label text-label-sm cursor-pointer">
                      Archive
                    </button>
                  </div>
                </div>

                {selectedProduct.pendingCategorySuggestion?.status === 'pending_approval' && (
                  <div className="p-3 rounded-lg border border-light-primary bg-light-surface-container-low space-y-2">
                    <p className="font-label text-label-md text-light-primary">
                      Suggested Category: {selectedProduct.pendingCategorySuggestion.category} / {selectedProduct.pendingCategorySuggestion.subcategory} ({Math.round(selectedProduct.pendingCategorySuggestion.confidence * 100)}%)
                    </p>
                    <p className="font-body text-body-sm text-light-on-surface-variant">{selectedProduct.pendingCategorySuggestion.rationale}</p>
                    <div className="flex gap-2">
                      <button type="button" disabled={busy} onClick={() => void handleCategoryDecision(selectedProduct.id, 'approve')} className="px-3 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer">Approve Category</button>
                      <button type="button" disabled={busy} onClick={() => void handleCategoryDecision(selectedProduct.id, 'reject')} className="px-3 py-1 rounded border border-light-outline-variant font-label text-label-sm cursor-pointer">Reject</button>
                    </div>
                  </div>
                )}

                {selectedProduct.pendingAiDraft && (
                  <div className="p-3 rounded-lg border border-light-primary bg-light-surface-container-low space-y-2">
                    <p className="font-label text-label-md text-light-primary">
                      Pending AI Copy Draft ({selectedProduct.pendingAiDraft.generatorMode}) — Review Required
                    </p>
                    <p className="font-body text-body-sm text-light-on-surface-variant">{selectedProduct.pendingAiDraft.unverifiedClaimsWarning}</p>
                    <p className="font-body text-body-sm"><strong>SEO Title:</strong> {selectedProduct.pendingAiDraft.seoTitle}</p>
                    <p className="font-body text-body-sm"><strong>Short:</strong> {selectedProduct.pendingAiDraft.shortDescription}</p>
                    <p className="font-body text-body-sm"><strong>Detailed:</strong> {selectedProduct.pendingAiDraft.detailedDescription}</p>
                    <p className="font-body text-body-sm"><strong>Keywords:</strong> {selectedProduct.pendingAiDraft.searchKeywords.join(', ')}</p>
                    <div className="flex gap-2">
                      <button type="button" disabled={busy} onClick={() => void handleAiDraftDecision(selectedProduct.id, true)} className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer">Approve &amp; Apply Draft</button>
                      <button type="button" disabled={busy} onClick={() => void handleAiDraftDecision(selectedProduct.id, false)} className="px-3 py-1.5 rounded border border-light-outline-variant font-label text-label-sm cursor-pointer">Discard</button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: BULK & SUPPLIER IMPORTS */}
      {subTab === 'imports' && data && (
        <div className="space-y-gutter-md">
          <form onSubmit={handleStageImport} className="p-gutter-md rounded-xl border border-light-outline-variant bg-light-surface space-y-3">
            <h3 className="font-title text-title-md text-light-on-surface">Stage Bulk CSV or Supplier Feed Import</h3>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Staged imports run duplicate detection, URL/price validation, and protected-record checks. Nothing auto-publishes or proves destination authorisation.
            </p>
            <select value={importSource} onChange={(e) => setImportSource(e.target.value as 'bulk_csv' | 'supplier_feed')} className="px-3 py-2 rounded border border-light-outline-variant font-body text-body-sm">
              <option value="bulk_csv">Bulk CSV Import</option>
              <option value="supplier_feed">Supplier Feed Preview</option>
            </select>
            <textarea rows={5} value={csvText} onChange={(e) => setCsvText(e.target.value)} className="w-full px-3 py-2 rounded border border-light-outline-variant font-mono text-body-sm" />
            <button type="submit" disabled={busy} className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer">
              Generate Import Preview
            </button>
          </form>

          {data.importBatches.map((b) => (
            <div key={b.batchId} className="p-gutter-md rounded-xl border border-light-outline-variant bg-light-surface space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-title text-title-sm text-light-on-surface">Batch {b.batchId} ({b.sourceType}) — {b.status}</p>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Rows: {b.totalRows} | Valid: {b.validRows} | Duplicates: {b.duplicateRows} | Invalid: {b.invalidRows}
                  </p>
                </div>
                {b.status === 'preview_pending' && (
                  <div className="flex gap-2">
                    <button type="button" disabled={busy} onClick={() => void handleDecideBatch(b.batchId, 'approve_stage')} className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer">
                      Stage Valid to Pending Review
                    </button>
                    <button type="button" disabled={busy} onClick={() => void handleDecideBatch(b.batchId, 'reject')} className="px-3 py-1.5 rounded border border-light-outline-variant font-label text-label-sm cursor-pointer">
                      Reject Batch
                    </button>
                  </div>
                )}
              </div>
              <p className="font-body text-body-sm text-light-on-surface-variant">{b.disclaimer}</p>
            </div>
          ))}
        </div>
      )}

      {/* TAB 3: PRICING & MARGINS */}
      {subTab === 'pricing' && data && (
        <div className="space-y-gutter-md">
          <div className="p-gutter-md rounded-xl border border-light-outline-variant bg-light-surface">
            <p className="font-label text-label-md text-light-on-surface">FX Snapshot Source: {data.fxSnapshot.sourceLabel} ({data.fxSnapshot.rateDate})</p>
            <p className="font-body text-body-sm text-light-on-surface-variant">{data.fxSnapshot.disclaimer}</p>
          </div>
          {selectedProduct && (
            <form onSubmit={handleUpdatePricing} className="p-gutter-md rounded-xl border border-light-outline-variant bg-light-surface grid grid-cols-1 sm:grid-cols-5 gap-3 items-end">
              <div className="sm:col-span-5 font-title text-title-sm text-light-on-surface">Adjust Pricing: {selectedProduct.title} (Current: ${selectedProduct.priceUsd.toFixed(2)})</div>
              <input type="number" step="0.01" placeholder="Cost USD" value={editCost} onChange={(e) => setEditCost(e.target.value)} className="px-3 py-2 rounded border border-light-outline-variant font-body text-body-sm" />
              <select value={editMarkupType} onChange={(e) => setEditMarkupType(e.target.value as 'percent' | 'fixed' | 'manual')} className="px-3 py-2 rounded border border-light-outline-variant font-body text-body-sm">
                <option value="manual">Manual Override</option>
                <option value="percent">% Markup</option>
                <option value="fixed">Fixed $ Markup</option>
              </select>
              {editMarkupType === 'manual' ? (
                <input type="number" step="0.01" placeholder="New Price USD" value={editPrice} onChange={(e) => setEditPrice(e.target.value)} className="px-3 py-2 rounded border border-light-outline-variant font-body text-body-sm" />
              ) : (
                <input type="number" step="0.01" placeholder="Markup Value" value={editMarkup} onChange={(e) => setEditMarkup(e.target.value)} className="px-3 py-2 rounded border border-light-outline-variant font-body text-body-sm" />
              )}
              <input type="text" placeholder="Change reason" value={editReason} onChange={(e) => setEditReason(e.target.value)} className="px-3 py-2 rounded border border-light-outline-variant font-body text-body-sm" />
              <button type="submit" disabled={busy} className="px-3 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer">Save Price</button>
            </form>
          )}
          <div className="p-gutter-md rounded-xl border border-light-outline-variant bg-light-surface overflow-auto">
            <table className="w-full text-left border-collapse min-w-[680px] font-body text-body-sm">
              <thead>
                <tr className="border-b border-light-outline-variant text-light-on-surface-variant font-label text-label-sm">
                  <th className="py-2 pr-3">Product</th>
                  <th className="py-2 pr-3">Price (USD)</th>
                  <th className="py-2 pr-3">Cost (USD)</th>
                  <th className="py-2 pr-3">Margin</th>
                  <th className="py-2 pr-3">NGN / GBP / USD</th>
                  <th className="py-2">History</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant">
                {data.pricingSummary.map((p) => (
                  <tr key={p.productId} onClick={() => setSelectedProductId(p.productId)} className="cursor-pointer hover:bg-light-surface-container-low">
                    <td className="py-2 pr-3">{p.title}</td>
                    <td className="py-2 pr-3 tabular-nums">${p.priceUsd.toFixed(2)}</td>
                    <td className="py-2 pr-3 tabular-nums">{p.costUsd !== null ? `$${p.costUsd.toFixed(2)}` : 'Unrecorded'}</td>
                    <td className="py-2 pr-3 tabular-nums">{p.marginPercent !== null ? `${p.marginPercent}% ($${p.marginUsd?.toFixed(2)})` : 'N/A'}</td>
                    <td className="py-2 pr-3 tabular-nums">₦{p.regionalPrices.NG} / £{p.regionalPrices.UK} / ${p.regionalPrices.US ?? p.priceUsd.toFixed(2)}</td>
                    <td className="py-2 tabular-nums">{p.historyCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.pricingAlerts.length > 0 && (
            <div className="p-gutter-md rounded-xl border border-light-outline-variant bg-light-surface space-y-1.5">
              <h4 className="font-title text-title-sm text-light-on-surface">Pricing Alerts ({data.pricingAlerts.length})</h4>
              {data.pricingAlerts.map((a) => (
                <p key={a.id} className={`font-body text-body-sm ${a.severity === 'critical' ? 'text-light-error' : 'text-light-on-surface-variant'}`}>
                  [{a.severity.toUpperCase()}] {a.title}: {a.message}
                </p>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: MEDIA GALLERY */}
      {subTab === 'media' && data && (
        <div className="p-gutter-md rounded-xl border border-light-outline-variant bg-light-surface space-y-3">
          <h3 className="font-title text-title-md text-light-on-surface">
            Media Gallery &amp; Validation {selectedProduct ? `— ${selectedProduct.title}` : ''}
          </h3>
          {!selectedProduct ? (
            <p className="font-body text-body-sm text-light-on-surface-variant">Select a managed product from the Catalogue tab first.</p>
          ) : (
            <>
              <form onSubmit={handleAddMedia} className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-center">
                <input type="url" required placeholder="https:// image URL (no SVG/JS)" value={mediaUrl} onChange={(e) => setMediaUrl(e.target.value)} className="sm:col-span-2 px-3 py-2 rounded border border-light-outline-variant font-body text-body-sm" />
                <input type="text" placeholder="Alt text" value={mediaAlt} onChange={(e) => setMediaAlt(e.target.value)} className="px-3 py-2 rounded border border-light-outline-variant font-body text-body-sm" />
                <label className="inline-flex items-center gap-1.5 font-body text-body-sm cursor-pointer">
                  <input type="checkbox" checked={mediaRights} onChange={(e) => setMediaRights(e.target.checked)} />
                  Usage rights verified
                </label>
                <button type="submit" disabled={busy} className="sm:col-span-4 px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer w-fit">
                  Validate &amp; Add Image
                </button>
              </form>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {selectedProduct.media.map((m) => (
                  <div key={m.id} className="p-2 rounded border border-light-outline-variant space-y-1">
                    <img src={m.url} alt={m.altText} className="w-full h-36 object-cover rounded bg-light-surface-container-low" />
                    <p className="font-label text-label-sm">{m.altText || 'Missing alt text'}</p>
                    <p className="font-body text-body-sm text-light-on-surface-variant">{m.rightsConfirmed ? 'Rights confirmed' : 'Rights NOT confirmed'}</p>
                    <p className="font-body text-body-sm text-light-on-surface-variant">{m.optimizationHint}</p>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 5: DATA QUALITY */}
      {subTab === 'quality' && data && (
        <div className="p-gutter-md rounded-xl border border-light-outline-variant bg-light-surface space-y-4">
          <h3 className="font-title text-title-md text-light-on-surface">Transparent Data Quality Audit (100-Point Rubric)</h3>
          {selectedQuality ? (
            <div className="space-y-3">
              <p className="font-label text-label-md text-light-primary">
                {selectedQuality.title}: {selectedQuality.score}/{selectedQuality.maxScore} ({selectedQuality.grade})
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {selectedQuality.breakdown.map((b) => (
                  <div key={b.criterion} className="p-2.5 rounded border border-light-outline-variant flex items-start justify-between gap-2">
                    <div>
                      <p className="font-label text-label-sm text-light-on-surface">{b.criterion}</p>
                      <p className="font-body text-body-sm text-light-on-surface-variant">{b.note}</p>
                    </div>
                    <span className="font-label text-label-sm tabular-nums shrink-0">{b.pointsEarned}/{b.maxPoints}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <p className="font-body text-body-sm text-light-on-surface-variant">Create or select a managed product to inspect its 10-criterion quality breakdown.</p>
          )}
          {data.attentionList.length > 0 && (
            <div className="border-t border-light-outline-variant pt-3 space-y-1.5">
              <h4 className="font-title text-title-sm text-light-on-surface">Products Needing Attention ({data.attentionList.length})</h4>
              {data.attentionList.map((a, i) => (
                <p key={`${a.productId}-${i}`} className="font-body text-body-sm text-light-on-surface-variant">
                  [{a.severity.toUpperCase()}] {a.title} — {a.reason}
                </p>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 6: PERFORMANCE & LOGS */}
      {subTab === 'performance' && data && (
        <div className="space-y-gutter-md">
          <div className="p-gutter-md rounded-xl border border-light-outline-variant bg-light-surface overflow-auto">
            <h3 className="font-title text-title-md text-light-on-surface mb-2">Product Performance Telemetry</h3>
            <table className="w-full text-left border-collapse min-w-[640px] font-body text-body-sm">
              <thead>
                <tr className="border-b border-light-outline-variant font-label text-label-sm text-light-on-surface-variant">
                  <th className="py-2 pr-3">Product</th>
                  <th className="py-2 pr-3">Views</th>
                  <th className="py-2 pr-3">Impressions</th>
                  <th className="py-2 pr-3">Add-to-Cart</th>
                  <th className="py-2 pr-3">Purchases</th>
                  <th className="py-2 pr-3">Conv.</th>
                  <th className="py-2">Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant tabular-nums">
                {data.performance.map((row) => (
                  <tr key={row.productId}>
                    <td className="py-2 pr-3">{row.title}</td>
                    <td className="py-2 pr-3">{row.views}</td>
                    <td className="py-2 pr-3">{row.searchImpressions}</td>
                    <td className="py-2 pr-3">{row.addToCartCount}</td>
                    <td className="py-2 pr-3">{row.purchases}</td>
                    <td className="py-2 pr-3">{row.conversionRate !== null ? `${row.conversionRate}%` : 'N/A'}</td>
                    <td className="py-2">{row.profitUsd !== null ? `$${row.profitUsd.toFixed(2)}` : 'N/A'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="p-gutter-md rounded-xl border border-light-outline-variant bg-light-surface space-y-1.5">
            <h3 className="font-title text-title-md text-light-on-surface">Recent Natural-Language Search Logs</h3>
            {data.recentSearchLogs.length === 0 ? (
              <p className="font-body text-body-sm text-light-on-surface-variant">No smart searches recorded yet.</p>
            ) : (
              data.recentSearchLogs.map((l, i) => (
                <p key={i} className="font-body text-body-sm text-light-on-surface-variant">
                  &ldquo;{l.query}&rdquo; → {l.resultCount} results ({l.parsedIntent})
                </p>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
