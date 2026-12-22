import { useCallback, useEffect, useState } from 'react';
import { useStore } from '../context/StoreContext';
import { formatCurrency } from '../data/catalog';

const INTEREST_OPTIONS = [
  'Electronics',
  'Fashion',
  'Home & Kitchen',
  'Digital Kits',
  'Subscriptions',
  'Creative Applications',
  'Productivity',
  'Accessories',
];

interface LoyaltySummary {
  rules: {
    pointsPerUsd: number;
    pointsPerDollarDiscount: number;
    minRedeemPoints: number;
    expiryMonths: number;
  };
  availablePoints: number;
  equivalentDiscountUsd: number;
  lifetimeSpendUsd: number;
  verifiedOrdersCount: number;
  tier: 'Bronze' | 'Silver' | 'Gold' | 'Platinum';
  nextTier: string | null;
  nextTierSpendUsd: number | null;
  progressPct: number;
  milestones: Array<{ id: string; label: string; target: number; current: number; achieved: boolean }>;
  rewardCodes: Array<{ code: string; discountUsd: number; pointsSpent: number; used: boolean; expiresAt: string }>;
  history: Array<{ id: string; type: string; points: number; description: string; createdAt: string }>;
}

export function CustomerLoyaltyPanel({ onOpenOrders }: { onOpenOrders?: () => void }) {
  const { user, currency, orders, showToast } = useStore();
  const [loyalty, setLoyalty] = useState<LoyaltySummary | null>(null);
  const [personalisationEnabled, setPersonalisationEnabled] = useState(true);
  const [selectedInterests, setSelectedInterests] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [redeemPts, setRedeemPts] = useState('500');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const loadData = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const token = await user.getIdToken();
      const [loyRes, prefRes] = await Promise.all([
        fetch('/api/experience/loyalty/me', { headers: { Authorization: `Bearer ${token}` } }),
        fetch('/api/experience/preferences/me', { headers: { Authorization: `Bearer ${token}` } }),
      ]);
      const loyJson = (await loyRes.json()) as { ok?: boolean; loyalty?: LoyaltySummary };
      const prefJson = (await prefRes.json()) as {
        ok?: boolean;
        preferences?: { personalisationEnabled: boolean; selectedInterests: string[] };
      };
      if (loyJson.ok && loyJson.loyalty) setLoyalty(loyJson.loyalty);
      if (prefJson.ok && prefJson.preferences) {
        setPersonalisationEnabled(prefJson.preferences.personalisationEnabled);
        setSelectedInterests(prefJson.preferences.selectedInterests || []);
        try {
          localStorage.setItem('ogs_customer_interests_v1', JSON.stringify(prefJson.preferences.selectedInterests || []));
          localStorage.setItem('ogs_personalisation_enabled_v1', String(prefJson.preferences.personalisationEnabled));
        } catch {
          // ignore storage
        }
      }
    } catch {
      setErr('Unable to load loyalty & preferences right now.');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleSavePreferences(nextEnabled: boolean, nextInterests: string[]) {
    setPersonalisationEnabled(nextEnabled);
    setSelectedInterests(nextInterests);
    try {
      localStorage.setItem('ogs_customer_interests_v1', JSON.stringify(nextInterests));
      localStorage.setItem('ogs_personalisation_enabled_v1', String(nextEnabled));
      window.dispatchEvent(new Event('ogs-personalisation-updated'));
    } catch {
      // ignore storage
    }
    if (!user) return;
    const token = await user.getIdToken();
    const res = await fetch('/api/experience/preferences/me', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        personalisationEnabled: nextEnabled,
        selectedInterests: nextInterests,
        preferredCurrency: currency,
      }),
    });
    if (res.ok) showToast('Personalisation preferences saved');
  }

  async function handleRedeem(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    setErr('');
    setMsg('');
    const token = await user.getIdToken();
    const res = await fetch('/api/experience/loyalty/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ pointsToRedeem: Number(redeemPts || 0) }),
    });
    const json = (await res.json()) as {
      ok?: boolean;
      error?: string;
      reward?: { code: string; discountUsd: number };
    };
    if (!res.ok || !json.ok || !json.reward) {
      setErr(json.error || 'Could not redeem points.');
      return;
    }
    setMsg(`Created voucher ${json.reward.code} worth $${json.reward.discountUsd.toFixed(2)} USD.`);
    loadData();
  }

  const recentPurchased = orders.filter((o) => o.status === 'confirmed' || o.paymentStatus === 'paid').slice(0, 4);

  return (
    <div className="space-y-gutter-md">
      <div className="rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-headline text-title-lg text-light-on-surface">
              Loyalty Points &amp; Membership
            </h2>
            <p className="font-body text-body-xs text-light-on-surface-variant">
              Earn {loyalty?.rules.pointsPerUsd ?? 10} pts per $1 USD of verified paid orders • {loyalty?.rules.pointsPerDollarDiscount ?? 100} pts = $1.00 USD • Expires after {loyalty?.rules.expiryMonths ?? 12} months.
            </p>
          </div>
          {loyalty && (
            <span className="px-3 py-1 rounded-full bg-light-primary text-light-on-primary font-label text-label-sm">
              {loyalty.tier} Member
            </span>
          )}
        </div>

        {loading && <p className="font-body text-body-sm text-light-on-surface-variant">Loading loyalty account…</p>}

        {loyalty && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3 rounded-lg bg-light-surface-container-low border border-light-outline-variant">
                <p className="font-body text-body-xs text-light-on-surface-variant">Available Points</p>
                <p className="font-headline text-headline-sm text-light-primary tabular-nums">
                  {loyalty.availablePoints.toLocaleString()}
                </p>
                <p className="font-body text-body-xs text-light-on-surface-variant">
                  ≈ {formatCurrency(loyalty.equivalentDiscountUsd, currency)}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-light-surface-container-low border border-light-outline-variant">
                <p className="font-body text-body-xs text-light-on-surface-variant">Verified Spend</p>
                <p className="font-headline text-headline-sm text-light-on-surface tabular-nums">
                  {formatCurrency(loyalty.lifetimeSpendUsd, currency)}
                </p>
                <p className="font-body text-body-xs text-light-on-surface-variant">
                  {loyalty.verifiedOrdersCount} verified order(s)
                </p>
              </div>
              <div className="p-3 rounded-lg bg-light-surface-container-low border border-light-outline-variant">
                <p className="font-body text-body-xs text-light-on-surface-variant">Tier Progress</p>
                <p className="font-label text-label-md text-light-on-surface">
                  {loyalty.nextTier ? `${loyalty.progressPct}% to ${loyalty.nextTier}` : 'Top tier achieved'}
                </p>
                <div className="mt-2 h-2 rounded-full bg-light-outline-variant overflow-hidden">
                  <div className="h-full bg-light-primary" style={{ width: `${loyalty.progressPct}%` }} />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {loyalty.milestones.map((m) => (
                <div key={m.id} className="p-2.5 rounded-lg border border-light-outline-variant flex items-center justify-between gap-2 font-body text-body-xs">
                  <span className={m.achieved ? 'text-light-on-surface font-medium' : 'text-light-on-surface-variant'}>
                    {m.label}
                  </span>
                  <span className={`font-mono ${m.achieved ? 'text-success' : 'text-light-on-surface-variant'}`}>
                    {m.achieved ? 'Achieved' : `${m.current}/${m.target}`}
                  </span>
                </div>
              ))}
            </div>

            <form onSubmit={handleRedeem} className="flex flex-wrap items-center gap-2 pt-2 border-t border-light-outline-variant">
              <label htmlFor="redeem-pts" className="font-label text-label-xs text-light-on-surface">
                Redeem points (min {loyalty.rules.minRedeemPoints}):
              </label>
              <input
                id="redeem-pts"
                type="number"
                min={loyalty.rules.minRedeemPoints}
                step={100}
                value={redeemPts}
                onChange={(e) => setRedeemPts(e.target.value)}
                className="w-28 px-2.5 py-1.5 rounded border border-light-outline font-mono text-body-sm"
              />
              <button
                type="submit"
                disabled={loyalty.availablePoints < loyalty.rules.minRedeemPoints}
                className="px-3.5 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-xs disabled:opacity-50 cursor-pointer"
              >
                Create Voucher
              </button>
            </form>
            {err && <p role="alert" className="font-body text-body-xs text-error">{err}</p>}
            {msg && <p role="status" className="font-body text-body-xs text-success">{msg}</p>}

            {loyalty.rewardCodes.length > 0 && (
              <div className="space-y-1">
                <p className="font-label text-label-xs text-light-on-surface-variant">Your Reward Vouchers</p>
                {loyalty.rewardCodes.map((r) => (
                  <div key={r.code} className="p-2 rounded bg-light-surface-container-low flex justify-between font-mono text-body-xs">
                    <span className="text-light-primary">{r.code}</span>
                    <span>${r.discountUsd.toFixed(2)} USD • {r.used ? 'Used' : `Expires ${r.expiresAt.slice(0, 10)}`}</span>
                  </div>
                ))}
              </div>
            )}

            {loyalty.history.length > 0 && (
              <div className="pt-2 border-t border-light-outline-variant space-y-1">
                <p className="font-label text-label-xs text-light-on-surface-variant">Reward History</p>
                {loyalty.history.slice(0, 8).map((h) => (
                  <div key={h.id} className="flex justify-between gap-2 font-body text-body-xs">
                    <span className="text-light-on-surface-variant">{h.description}</span>
                    <span className={`font-mono ${h.points >= 0 ? 'text-success' : 'text-error'}`}>
                      {h.points >= 0 ? `+${h.points}` : h.points}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      <div className="rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="font-title text-title-md text-light-on-surface">Personalisation Preferences</h3>
            <p className="font-body text-body-xs text-light-on-surface-variant">
              Control homepage recommendations using your selected interests and browsing activity.
            </p>
          </div>
          <label className="flex items-center gap-2 font-label text-label-xs cursor-pointer">
            <input
              type="checkbox"
              checked={personalisationEnabled}
              onChange={(e) => handleSavePreferences(e.target.checked, selectedInterests)}
            />
            Enabled
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          {INTEREST_OPTIONS.map((tag) => {
            const active = selectedInterests.includes(tag);
            return (
              <button
                key={tag}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  const next = active
                    ? selectedInterests.filter((t) => t !== tag)
                    : [...selectedInterests, tag];
                  handleSavePreferences(personalisationEnabled, next);
                }}
                className={`px-3 py-1 rounded-full font-label text-label-xs border cursor-pointer ${
                  active
                    ? 'bg-light-primary text-light-on-primary border-light-primary'
                    : 'border-light-outline-variant text-light-on-surface-variant hover:border-light-primary'
                }`}
              >
                {tag}
              </button>
            );
          })}
        </div>
      </div>

      {recentPurchased.length > 0 && (
        <div className="rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-2">
          <h3 className="font-title text-title-sm text-light-on-surface">Recently Purchased Orders</h3>
          <div className="divide-y divide-light-outline-variant">
            {recentPurchased.map((o) => (
              <div key={o.id} className="py-2 flex justify-between items-center font-body text-body-xs">
                <span>Order {o.orderRef} ({o.itemTitles.length} item{o.itemTitles.length === 1 ? '' : 's'})</span>
                {onOpenOrders ? (
                  <button
                    type="button"
                    onClick={onOpenOrders}
                    className="text-light-primary font-label hover:underline cursor-pointer"
                  >
                    View Order ({formatCurrency(o.totalUsd, currency)})
                  </button>
                ) : (
                  <span className="font-label text-light-on-surface tabular-nums">
                    {formatCurrency(o.totalUsd, currency)}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
