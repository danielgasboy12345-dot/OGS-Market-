import { useEffect, useMemo, useState } from 'react';
import { formatCurrency } from '../data/catalog';
import type { ProductItem } from '../data/catalog';
import { useStore } from '../context/StoreContext';
import { ResilientImage } from './ResilientImage';

const QUICK_INTERESTS = ['Electronics', 'Digital Kits', 'Subscriptions', 'Home & Kitchen', 'Fashion'];

function readStoredInterests(): string[] {
  try {
    const raw = localStorage.getItem('ogs_customer_interests_v1');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function readPersonalisationEnabled(): boolean {
  try {
    return localStorage.getItem('ogs_personalisation_enabled_v1') !== 'false';
  } catch {
    return true;
  }
}

export function HomepagePersonalisedSection({ onAdd }: { onAdd: (p: ProductItem) => void }) {
  const { products, recentlyViewedIds, currency, openProduct, orders } = useStore();
  const [interests, setInterests] = useState<string[]>(() => readStoredInterests());
  const [enabled, setEnabled] = useState<boolean>(() => readPersonalisationEnabled());

  useEffect(() => {
    const sync = () => {
      setInterests(readStoredInterests());
      setEnabled(readPersonalisationEnabled());
    };
    window.addEventListener('ogs-personalisation-updated', sync);
    return () => window.removeEventListener('ogs-personalisation-updated', sync);
  }, []);

  function toggleInterest(label: string) {
    const next = interests.includes(label)
      ? interests.filter((x) => x !== label)
      : [...interests, label];
    setInterests(next);
    try {
      localStorage.setItem('ogs_customer_interests_v1', JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }

  const recommendations = useMemo(() => {
    const active = products.filter((p) => p.status !== 'hidden');
    if (!enabled) {
      return {
        heading: 'Curated Across Divisions',
        reason: 'Personalisation is paused — showing balanced picks across physical, digital, and subscription categories.',
        items: active.slice(0, 4),
      };
    }

    const recentCats = new Set(
      recentlyViewedIds
        .map((id) => active.find((p) => p.id === id)?.category?.toLowerCase())
        .filter((x): x is string => Boolean(x)),
    );
    const interestLow = interests.map((x) => x.toLowerCase());

    const scored = active
      .filter((p) => !recentlyViewedIds.slice(0, 2).includes(p.id))
      .map((p) => {
        let score = 0;
        const cat = p.category.toLowerCase();
        const div = p.division.toLowerCase();
        if (
          interestLow.some(
            (i) =>
              cat.includes(i) ||
              div.includes(i) ||
              (i === 'digital kits' && div === 'digital') ||
              (i === 'subscriptions' && div === 'subscription') ||
              (i === 'home & kitchen' && cat === 'appliances') ||
              (i === 'fashion' && (cat === 'bags' || cat === 'shoes')),
          )
        ) {
          score += 3;
        }
        if (recentCats.has(cat)) score += 2;
        return { product: p, score };
      })
      .sort((a, b) => b.score - a.score);

    const hasSignal = scored.some((s) => s.score > 0);
    const picks = hasSignal
      ? scored.slice(0, 4).map((s) => s.product)
      : [
          ...active.filter((p) => p.division === 'physical').slice(0, 2),
          ...active.filter((p) => p.division === 'digital').slice(0, 1),
          ...active.filter((p) => p.division === 'subscription').slice(0, 1),
        ];

    return {
      heading: hasSignal ? 'Recommended For You' : 'Starter Picks Across Divisions',
      reason:
        interests.length > 0
          ? `Tailored from your selected interests (${interests.join(', ')}).`
          : recentCats.size > 0
            ? 'Inspired by categories you recently browsed.'
            : 'Select interests below to personalise your homepage. No simulated popularity scores are shown.',
      items: picks.slice(0, 4),
    };
  }, [products, recentlyViewedIds, interests, enabled]);

  const confirmedOrdersCount = orders.filter((o) => o.status === 'confirmed' || o.paymentStatus === 'paid').length;

  return (
    <section
      aria-labelledby="personalised-heading"
      className="max-w-[1360px] mx-auto px-gutter-md lg:px-gutter-xl py-gutter-lg space-y-gutter-md"
    >
      <div className="rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
        <div className="flex flex-wrap items-start justify-between gap-gutter-md">
          <div>
            <h2 id="personalised-heading" className="font-headline text-headline-sm text-light-on-surface">
              {recommendations.heading}
            </h2>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              {recommendations.reason}
              {confirmedOrdersCount > 0 ? ` • ${confirmedOrdersCount} verified order(s) in your account.` : ''}
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Personalise by interest">
            {QUICK_INTERESTS.map((label) => {
              const active = interests.includes(label);
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleInterest(label)}
                  className={`px-3 py-1 rounded-full font-label text-label-xs border transition-colors cursor-pointer ${
                    active
                      ? 'bg-light-primary text-light-on-primary border-light-primary'
                      : 'border-light-outline-variant text-light-on-surface-variant hover:border-light-primary'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-md">
          {recommendations.items.map((p) => (
            <article
              key={p.id}
              className="rounded-lg border border-light-outline-variant bg-light-surface-container-low overflow-hidden flex flex-col"
            >
              <button
                type="button"
                onClick={() => openProduct(p.id)}
                className="aspect-[4/3] w-full overflow-hidden bg-light-surface cursor-pointer"
                aria-label={`View ${p.title}`}
              >
                <ResilientImage
                  src={p.imageUrl}
                  alt={p.title}
                  className="w-full h-full object-cover hover:scale-[1.02] transition-transform"
                />
              </button>
              <div className="p-gutter-sm flex-1 flex flex-col justify-between gap-2">
                <div>
                  <p className="font-mono text-mono-xs text-light-primary uppercase">{p.division}</p>
                  <button
                    type="button"
                    onClick={() => openProduct(p.id)}
                    className="font-title text-title-sm text-light-on-surface text-left hover:text-light-primary line-clamp-2 cursor-pointer"
                  >
                    {p.title}
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="font-label text-label-md text-light-on-surface tabular-nums">
                    {formatCurrency(p.priceUsd, currency)}
                  </span>
                  <button
                    type="button"
                    onClick={() => onAdd(p)}
                    className="px-2.5 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer"
                  >
                    Add
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
