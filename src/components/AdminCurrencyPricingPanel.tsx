import React, { useEffect, useState } from 'react';

interface ManagedPriceRow {
  productId: string;
  title: string;
  division: 'physical' | 'digital' | 'subscription';
  prices: {
    NGN: number;
    USD: number;
    GBP: number;
  };
  updatedAt: string;
  updatedBy: string;
}

export const AdminCurrencyPricingPanel: React.FC<{
  adminFetch: (url: string, init?: RequestInit) => Promise<Response>;
}> = ({ adminFetch }) => {
  const [rows, setRows] = useState<ManagedPriceRow[]>([]);
  const [drafts, setDrafts] = useState<Record<string, { NGN: string; USD: string; GBP: string }>>({});
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; message: string } | null>(null);
  const [newProduct, setNewProduct] = useState({
    productId: '',
    title: '',
    division: 'physical' as 'physical' | 'digital' | 'subscription',
    NGN: '',
    USD: '',
    GBP: '',
  });
  const [creating, setCreating] = useState(false);

  const loadPrices = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/pricing/catalog');
      const data = (await res.json()) as { products?: ManagedPriceRow[] };
      if (res.ok && Array.isArray(data.products)) {
        setRows(data.products);
        const initDrafts: Record<string, { NGN: string; USD: string; GBP: string }> = {};
        for (const row of data.products) {
          initDrafts[row.productId] = {
            NGN: String(row.prices.NGN),
            USD: String(row.prices.USD),
            GBP: String(row.prices.GBP),
          };
        }
        setDrafts(initDrafts);
      }
    } catch {
      setFeedback({ type: 'err', message: 'Unable to load server-managed currency prices.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPrices();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = newProduct.productId.trim();
    const ngn = newProduct.NGN.trim() === '' ? 0 : Number(newProduct.NGN);
    const usd = newProduct.USD.trim() === '' ? 0 : Number(newProduct.USD);
    const gbp = newProduct.GBP.trim() === '' ? 0 : Number(newProduct.GBP);
    if (!id || !newProduct.title.trim()) {
      setFeedback({ type: 'err', message: 'Product ID and title are required.' });
      return;
    }
    if ([ngn, usd, gbp].some((v) => !Number.isFinite(v) || v < 0) || (ngn <= 0 && usd <= 0 && gbp <= 0)) {
      setFeedback({ type: 'err', message: 'Enter at least one positive price in NGN, USD, or GBP (0 or blank marks a currency unavailable).' });
      return;
    }
    setCreating(true);
    setFeedback(null);
    try {
      const res = await adminFetch('/api/admin/pricing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: id,
          title: newProduct.title.trim(),
          division: newProduct.division,
          NGN: ngn,
          USD: usd,
          GBP: gbp,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; record?: ManagedPriceRow };
      if (!res.ok || !json.ok || !json.record) {
        setFeedback({ type: 'err', message: json.error || `Failed to create pricing (HTTP ${res.status}).` });
        return;
      }
      setNewProduct({ productId: '', title: '', division: 'physical', NGN: '', USD: '', GBP: '' });
      setFeedback({ type: 'ok', message: `Created independent currency prices for "${json.record.title}".` });
      await loadPrices();
    } catch {
      setFeedback({ type: 'err', message: 'Network error creating currency pricing.' });
    } finally {
      setCreating(false);
    }
  };

  const handleSave = async (row: ManagedPriceRow) => {
    const draft = drafts[row.productId];
    if (!draft) return;
    const ngn = draft.NGN.trim() === '' ? 0 : Number(draft.NGN);
    const usd = draft.USD.trim() === '' ? 0 : Number(draft.USD);
    const gbp = draft.GBP.trim() === '' ? 0 : Number(draft.GBP);
    if (!Number.isFinite(ngn) || ngn < 0 || !Number.isFinite(usd) || usd < 0 || !Number.isFinite(gbp) || gbp < 0) {
      setFeedback({ type: 'err', message: 'NGN, USD, and GBP prices must be 0 (not offered) or positive numbers.' });
      return;
    }
    setSavingId(row.productId);
    setFeedback(null);
    try {
      const res = await adminFetch(`/api/admin/pricing/${encodeURIComponent(row.productId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ NGN: ngn, USD: usd, GBP: gbp }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; record?: ManagedPriceRow };
      if (!res.ok || !json.ok || !json.record) {
        setFeedback({ type: 'err', message: json.error || `Failed to save pricing (HTTP ${res.status}).` });
        return;
      }
      setRows((prev) => prev.map((r) => (r.productId === row.productId ? json.record! : r)));
      setDrafts((prev) => ({
        ...prev,
        [row.productId]: {
          NGN: String(json.record!.prices.NGN),
          USD: String(json.record!.prices.USD),
          GBP: String(json.record!.prices.GBP),
        },
      }));
      setFeedback({
        type: 'ok',
        message: `Saved independent NGN / USD / GBP prices for "${row.title}". Currencies set to 0 are blocked from checkout.`,
      });
    } catch {
      setFeedback({ type: 'err', message: 'Network error saving currency prices.' });
    } finally {
      setSavingId(null);
    }
  };

  return (
    <section className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-headline text-title-lg text-light-on-surface">
            Independent Multi-Currency Pricing (NGN / USD / GBP)
          </h3>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Manage each product&apos;s exact retail price independently in NGN, USD, and GBP. Checkout validates these server-stored prices directly with zero automatic currency conversion.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadPrices()}
          className="px-3 py-1.5 rounded border border-light-outline-variant bg-light-surface-container-low font-label text-label-sm text-light-on-surface hover:border-light-primary cursor-pointer"
        >
          Refresh Prices
        </button>
      </div>

      {feedback && (
        <div
          className={`p-2.5 rounded border font-body text-body-sm ${
            feedback.type === 'ok'
              ? 'border-success bg-success-container/60 text-on-success-container'
              : 'border-light-error bg-light-error-container/70 text-light-on-error-container'
          }`}
        >
          {feedback.message}
        </div>
      )}

      {/* Create New Product Pricing Entry */}
      <form
        onSubmit={(e) => void handleCreate(e)}
        className="grid grid-cols-1 md:grid-cols-6 gap-2 rounded-md border border-light-outline-variant bg-light-surface-container-low p-3 items-end"
      >
        <input
          type="text"
          placeholder="product-id"
          value={newProduct.productId}
          onChange={(e) => setNewProduct((p) => ({ ...p, productId: e.target.value }))}
          className="rounded border border-light-outline-variant bg-light-surface px-2 py-1.5 font-mono text-mono-sm"
          aria-label="New product ID"
        />
        <input
          type="text"
          placeholder="Product Title"
          value={newProduct.title}
          onChange={(e) => setNewProduct((p) => ({ ...p, title: e.target.value }))}
          className="rounded border border-light-outline-variant bg-light-surface px-2 py-1.5 font-body text-body-sm"
          aria-label="New product title"
        />
        <input
          type="number"
          min="0"
          step="1"
          placeholder="NGN (0 = unset)"
          value={newProduct.NGN}
          onChange={(e) => setNewProduct((p) => ({ ...p, NGN: e.target.value }))}
          className="rounded border border-light-outline-variant bg-light-surface px-2 py-1.5 font-mono text-mono-sm"
          aria-label="New product NGN price"
        />
        <input
          type="number"
          min="0"
          step="0.01"
          placeholder="USD (0 = unset)"
          value={newProduct.USD}
          onChange={(e) => setNewProduct((p) => ({ ...p, USD: e.target.value }))}
          className="rounded border border-light-outline-variant bg-light-surface px-2 py-1.5 font-mono text-mono-sm"
          aria-label="New product USD price"
        />
        <input
          type="number"
          min="0"
          step="0.01"
          placeholder="GBP (0 = unset)"
          value={newProduct.GBP}
          onChange={(e) => setNewProduct((p) => ({ ...p, GBP: e.target.value }))}
          className="rounded border border-light-outline-variant bg-light-surface px-2 py-1.5 font-mono text-mono-sm"
          aria-label="New product GBP price"
        />
        <button
          type="submit"
          disabled={creating}
          className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
        >
          {creating ? 'Creating...' : 'Create Price'}
        </button>
      </form>

      {loading ? (
        <p className="font-body text-body-sm text-light-on-surface-variant">Loading configured product prices...</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse font-body text-body-sm">
            <thead>
              <tr className="border-b border-light-outline-variant text-light-on-surface-variant font-label text-label-sm">
                <th className="py-2 pr-3">Product</th>
                <th className="py-2 pr-3">Division</th>
                <th className="py-2 pr-3">NGN (₦)</th>
                <th className="py-2 pr-3">USD ($)</th>
                <th className="py-2 pr-3">GBP (£)</th>
                <th className="py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const draft = drafts[row.productId] || {
                  NGN: String(row.prices.NGN),
                  USD: String(row.prices.USD),
                  GBP: String(row.prices.GBP),
                };
                return (
                  <tr key={row.productId} className="border-b border-light-outline-variant/60">
                    <td className="py-2 pr-3">
                      <span className="font-label text-light-on-surface block">{row.title}</span>
                      <span className="font-mono text-label-sm text-light-on-surface-variant">{row.productId}</span>
                    </td>
                    <td className="py-2 pr-3 capitalize text-light-on-surface-variant">{row.division}</td>
                    <td className="py-2 pr-3">
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={draft.NGN}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [row.productId]: { ...draft, NGN: e.target.value },
                          }))
                        }
                        aria-label={`${row.title} NGN price`}
                        className={`w-28 rounded border bg-light-surface-container-low px-2 py-1 font-mono text-mono-sm ${Number(draft.NGN) <= 0 ? 'border-light-error text-light-error' : 'border-light-outline-variant'}`}
                      />
                      {row.prices.NGN <= 0 && <span className="block text-label-sm text-light-error">Unset (blocked)</span>}
                    </td>
                    <td className="py-2 pr-3">
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={draft.USD}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [row.productId]: { ...draft, USD: e.target.value },
                          }))
                        }
                        aria-label={`${row.title} USD price`}
                        className={`w-24 rounded border bg-light-surface-container-low px-2 py-1 font-mono text-mono-sm ${Number(draft.USD) <= 0 ? 'border-light-error text-light-error' : 'border-light-outline-variant'}`}
                      />
                      {row.prices.USD <= 0 && <span className="block text-label-sm text-light-error">Unset (blocked)</span>}
                    </td>
                    <td className="py-2 pr-3">
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={draft.GBP}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [row.productId]: { ...draft, GBP: e.target.value },
                          }))
                        }
                        aria-label={`${row.title} GBP price`}
                        className={`w-24 rounded border bg-light-surface-container-low px-2 py-1 font-mono text-mono-sm ${Number(draft.GBP) <= 0 ? 'border-light-error text-light-error' : 'border-light-outline-variant'}`}
                      />
                      {row.prices.GBP <= 0 && <span className="block text-label-sm text-light-error">Unset (blocked)</span>}
                    </td>
                    <td className="py-2 text-right">
                      <button
                        type="button"
                        disabled={savingId === row.productId}
                        onClick={() => void handleSave(row)}
                        className="px-3 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
                      >
                        {savingId === row.productId ? 'Saving...' : 'Save'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
