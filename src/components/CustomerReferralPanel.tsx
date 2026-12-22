import { useEffect, useState } from 'react';
import { useStore } from '../context/StoreContext';

interface ReferralInfo {
  code: string;
  referredCount: number;
  qualifiedCount: number;
  maxRewards: number;
  estimatedRewardUsd: number;
}

export function CustomerReferralPanel() {
  const { user, showToast, navigate } = useStore();
  const [referral, setReferral] = useState<ReferralInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [applyCode, setApplyCode] = useState('');
  const [applyMsg, setApplyMsg] = useState('');
  const [applyError, setApplyError] = useState('');

  useEffect(() => {
    if (!user) return;
    let active = true;
    setLoading(true);
    user
      .getIdToken()
      .then((token) =>
        fetch('/api/marketing/referral/me', {
          headers: { Authorization: `Bearer ${token}` },
        }),
      )
      .then((r) => r.json())
      .then((d: { ok?: boolean; referral?: ReferralInfo }) => {
        if (active && d.ok && d.referral) setReferral(d.referral);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user]);

  const referralUrl = referral
    ? `${window.location.origin}/?ref=${encodeURIComponent(referral.code)}&utm_source=referral&utm_medium=referral`
    : '';

  async function handleApplyReferral(e: React.FormEvent) {
    e.preventDefault();
    if (!user || !applyCode.trim()) return;
    setApplyMsg('');
    setApplyError('');
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/marketing/referral/apply', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ code: applyCode.trim() }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; discountUsd?: number };
      if (!res.ok || !json.ok) {
        setApplyError(json.error || 'Could not apply referral code.');
        return;
      }
      setApplyMsg(
        `Referral applied. Eligible $${json.discountUsd || 5} USD credit is pending your first verified order.`,
      );
      setApplyCode('');
    } catch {
      setApplyError('Network error while checking referral code.');
    }
  }

  return (
    <div className="space-y-gutter-md">
      <div className="rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-4">
        <div>
          <h2 className="font-headline text-title-lg text-light-on-surface">
            Refer a Friend
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Share your personal link. Self-referrals and duplicate accounts are automatically blocked; credits only qualify after a verified paid order.
          </p>
        </div>

        {loading ? (
          <p className="font-body text-body-sm text-light-on-surface-variant">Loading your referral code…</p>
        ) : referral ? (
          <>
            <div className="flex flex-wrap items-center gap-3 p-3 rounded-lg bg-light-surface-container-low border border-light-outline-variant">
              <div className="flex-1 min-w-[200px]">
                <p className="font-label text-label-xs text-light-on-surface-variant">Your Referral Code</p>
                <p className="font-mono text-title-md text-light-primary">{referral.code}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(referralUrl).catch(() => {});
                  showToast('Referral link copied');
                }}
                className="px-4 py-2 rounded-md bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
              >
                Copy Share Link
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 font-body text-body-sm">
              <div className="p-3 rounded-lg border border-light-outline-variant">
                <p className="text-light-on-surface-variant text-body-xs">Referrals Recorded</p>
                <p className="font-headline text-headline-sm text-light-on-surface">{referral.referredCount}</p>
              </div>
              <div className="p-3 rounded-lg border border-light-outline-variant">
                <p className="text-light-on-surface-variant text-body-xs">Qualified Rewards</p>
                <p className="font-headline text-headline-sm text-light-on-surface">
                  {referral.qualifiedCount} / {referral.maxRewards}
                </p>
              </div>
              <div className="p-3 rounded-lg border border-light-outline-variant">
                <p className="text-light-on-surface-variant text-body-xs">Verified Credits</p>
                <p className="font-headline text-headline-sm text-light-on-surface">
                  ${referral.estimatedRewardUsd.toFixed(2)}
                </p>
              </div>
            </div>
          </>
        ) : (
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Referral program unavailable right now. Please try again later.
          </p>
        )}
      </div>

      <div className="rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
        <h3 className="font-title text-title-md text-light-on-surface">Apply a Referral Code</h3>
        <form onSubmit={handleApplyReferral} className="flex flex-wrap gap-2">
          <input
            type="text"
            value={applyCode}
            onChange={(e) => setApplyCode(e.target.value.toUpperCase())}
            placeholder="OGSREF-XXXXXX"
            className="flex-1 min-w-[180px] px-3 py-2 rounded-md border border-light-outline bg-light-surface font-mono text-body-sm"
          />
          <button
            type="submit"
            className="px-4 py-2 rounded-md border border-light-primary text-light-primary font-label text-label-sm hover:bg-light-surface-container-low cursor-pointer"
          >
            Apply Code
          </button>
        </form>
        {applyError && <p className="font-body text-body-xs text-error">{applyError}</p>}
        {applyMsg && <p className="font-body text-body-xs text-success">{applyMsg}</p>}
      </div>

      <div className="rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-title text-title-sm text-light-on-surface">Promotional Email Preferences</h3>
          <p className="font-body text-body-xs text-light-on-surface-variant">
            Unsubscribe from newsletters and marketing offers anytime without affecting order or security alerts.
          </p>
        </div>
        <button
          type="button"
          onClick={() => navigate('unsubscribe')}
          className="px-3 py-1.5 rounded-md border border-light-outline text-light-on-surface font-label text-label-xs cursor-pointer"
        >
          Manage / Unsubscribe
        </button>
      </div>
    </div>
  );
}
