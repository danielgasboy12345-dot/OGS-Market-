import { useMemo, useState } from 'react';
import { CURRENCIES, formatCurrency } from '../data/catalog';
import type { ProductItem } from '../data/catalog';
import { useStore } from '../context/StoreContext';
import { ResilientImage } from './ResilientImage';

export function CompareBarModal() {
  const {
    products,
    compareIds,
    toggleCompare,
    clearCompare,
    currency,
    addToCart,
    openProduct,
  } = useStore();
  const [modalOpen, setModalOpen] = useState(false);

  const comparedProducts = useMemo(
    () =>
      compareIds
        .map((id) => products.find((p) => p.id === id))
        .filter((p): p is ProductItem => Boolean(p)),
    [compareIds, products],
  );

  if (comparedProducts.length === 0) return null;

  const allSpecLabels = Array.from(
    new Set(
      comparedProducts.flatMap((p) => (p.specs ? p.specs.map((s) => s.label) : [])),
    ),
  ).slice(0, 6);

  const distinctDivisions = Array.from(new Set(comparedProducts.map((p) => p.division)));
  const distinctCategories = Array.from(new Set(comparedProducts.map((p) => p.category)));
  const isCrossDivision = distinctDivisions.length > 1;
  const isMixedCategory = !isCrossDivision && distinctCategories.length > 1;

  return (
    <>
      {/* Floating Comparison Bar */}
      <div
        role="region"
        aria-label="Product comparison tray"
        className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 w-[calc(100%-24px)] max-w-4xl rounded-xl border border-light-primary bg-light-surface shadow-xl px-gutter-md py-3 flex flex-wrap items-center justify-between gap-gutter-md"
      >
        <div className="flex items-center gap-gutter-sm overflow-x-auto max-w-full">
          <div className="flex items-center gap-1.5 text-light-primary shrink-0">
            <span className="material-symbols-outlined text-title-md" aria-hidden="true">
              compare_arrows
            </span>
            <span className="font-label text-label-md">
              Compare ({comparedProducts.length}/4)
            </span>
          </div>
          <div className="flex items-center gap-2">
            {comparedProducts.map((item) => (
              <div
                key={item.id}
                className="inline-flex items-center gap-1.5 pl-1.5 pr-2 py-1 rounded border border-light-outline-variant bg-light-surface-container-low shrink-0"
              >
                <ResilientImage
                  src={item.imageUrl}
                  alt={item.title}
                  className="w-6 h-6 rounded object-cover"
                  fallbackIcon={item.iconName || 'inventory_2'}
                />
                <span className="font-body text-body-sm text-light-on-surface max-w-[110px] truncate">
                  {item.title}
                </span>
                <button
                  type="button"
                  onClick={() => toggleCompare(item.id)}
                  aria-label={`Remove ${item.title} from comparison`}
                  className="text-light-on-surface-variant hover:text-light-error cursor-pointer"
                >
                  <span className="material-symbols-outlined text-body-md" aria-hidden="true">
                    close
                  </span>
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-gutter-sm shrink-0">
          <button
            type="button"
            onClick={clearCompare}
            className="px-2.5 py-1.5 rounded border border-light-outline-variant text-light-on-surface-variant hover:text-light-on-surface font-label text-label-md cursor-pointer"
          >
            Clear
          </button>
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            disabled={comparedProducts.length < 2}
            className="px-gutter-md py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container disabled:opacity-50 cursor-pointer"
          >
            Compare Side-by-Side
          </button>
        </div>
      </div>

      {/* Side-by-Side Comparison Modal */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Product comparison matrix"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="max-w-5xl w-full max-h-[90vh] flex flex-col rounded-xl border border-light-outline-variant bg-light-surface shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-gutter-lg py-gutter-md border-b border-light-outline-variant bg-light-surface-container-low flex items-center justify-between gap-gutter-md">
              <div>
                <h2 className="font-headline text-headline-sm text-light-on-surface">
                  Side-by-Side Product Comparison
                </h2>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Prices displayed in {CURRENCIES[currency].bannerLabel}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close comparison dialog"
                className="p-2 rounded border border-light-outline-variant bg-light-surface text-light-on-surface-variant hover:text-light-on-surface cursor-pointer"
              >
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                  close
                </span>
              </button>
            </div>

            {(isCrossDivision || isMixedCategory) && (
              <div className="px-gutter-lg py-3 border-b border-light-outline-variant bg-light-surface-container text-light-on-surface font-body text-body-sm">
                <strong className="text-light-primary">Compatibility Notice: </strong>
                {isCrossDivision
                  ? `You are comparing different product types (${distinctDivisions.join(' vs ')}). Attributes like stock, downloads, and shipping are not directly equivalent.`
                  : `You are comparing different categories (${distinctCategories.join(' vs ')}). Missing specifications are marked “—” rather than estimated.`}
              </div>
            )}

            <div className="overflow-auto p-gutter-lg">
              <table className="w-full text-left border-collapse min-w-[640px]">
                <thead>
                  <tr className="border-b border-light-outline-variant">
                    <th className="py-3 pr-4 w-40 font-label text-label-md text-light-on-surface-variant uppercase">
                      Attribute
                    </th>
                    {comparedProducts.map((item) => (
                      <th key={item.id} className="py-3 px-3 align-top min-w-[180px]">
                        <div className="flex flex-col gap-2">
                          <div className="w-20 h-20 rounded border border-light-outline-variant bg-light-surface-container-low overflow-hidden">
                            <ResilientImage
                              src={item.imageUrl}
                              alt={item.title}
                              className="w-full h-full object-cover"
                              fallbackIcon={item.iconName || 'inventory_2'}
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setModalOpen(false);
                              openProduct(item.id);
                            }}
                            className="text-left font-title text-title-md text-light-on-surface hover:text-light-primary cursor-pointer"
                          >
                            {item.title}
                          </button>
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-light-outline-variant font-body text-body-sm">
                  <tr>
                    <td className="py-3 pr-4 font-label text-label-md text-light-on-surface-variant">
                      Price ({currency})
                    </td>
                    {comparedProducts.map((item) => (
                      <td key={item.id} className="py-3 px-3 font-title text-title-md text-light-primary tabular-nums">
                        {formatCurrency(item.priceUsd, currency)}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="py-3 pr-4 font-label text-label-md text-light-on-surface-variant">
                      Division &amp; Category
                    </td>
                    {comparedProducts.map((item) => (
                      <td key={item.id} className="py-3 px-3 text-light-on-surface capitalize">
                        {item.division} • {item.category}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="py-3 pr-4 font-label text-label-md text-light-on-surface-variant">
                      Brand
                    </td>
                    {comparedProducts.map((item) => (
                      <td key={item.id} className="py-3 px-3 text-light-on-surface">
                        {item.brand || 'OGS Curated'}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="py-3 pr-4 font-label text-label-md text-light-on-surface-variant">
                      Verified Rating
                    </td>
                    {comparedProducts.map((item) => (
                      <td key={item.id} className="py-3 px-3 text-light-on-surface tabular-nums">
                        {item.rating.toFixed(1)} ★ ({item.reviewsCount} verified)
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="py-3 pr-4 font-label text-label-md text-light-on-surface-variant">
                      Availability &amp; Stock
                    </td>
                    {comparedProducts.map((item) => (
                      <td key={item.id} className="py-3 px-3 text-success font-medium">
                        {item.availabilityLabel} ({item.division === 'physical' ? `${item.stockCount} units` : 'Instant'})
                      </td>
                    ))}
                  </tr>
                  {allSpecLabels.map((specLabel) => (
                    <tr key={specLabel}>
                      <td className="py-3 pr-4 font-label text-label-md text-light-on-surface-variant">
                        {specLabel}
                      </td>
                      {comparedProducts.map((item) => {
                        const found = item.specs?.find((s) => s.label === specLabel);
                        return (
                          <td key={item.id} className="py-3 px-3 text-light-on-surface">
                            {found ? found.value : '—'}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                  <tr>
                    <td className="py-4 pr-4 font-label text-label-md text-light-on-surface-variant">
                      Action
                    </td>
                    {comparedProducts.map((item) => (
                      <td key={item.id} className="py-4 px-3">
                        <div className="flex flex-col gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              addToCart({
                                productId: item.id,
                                title: item.title,
                                division: item.division,
                                category: item.category,
                                unitUsd: item.priceUsd,
                                qty: 1,
                                imageUrl: item.imageUrl,
                                iconName: item.iconName,
                                subtitle: item.subtitle || item.availabilityLabel,
                              })
                            }
                            className="px-3 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container cursor-pointer"
                          >
                            {item.division === 'subscription' ? 'Subscribe' : 'Add to Cart'}
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleCompare(item.id)}
                            className="px-3 py-1.5 rounded border border-light-outline-variant text-light-on-surface-variant hover:text-light-error font-label text-label-sm cursor-pointer"
                          >
                            Remove
                          </button>
                        </div>
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
