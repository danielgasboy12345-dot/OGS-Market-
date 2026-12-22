import { useEffect, useState } from 'react';
import { useStore } from '../context/StoreContext';

export type LegalPolicyTab =
  | 'privacy'
  | 'terms'
  | 'refunds'
  | 'shipping'
  | 'digital'
  | 'subscriptions'
  | 'cookies'
  | 'acceptable-use'
  | 'contact';

interface PublicPolicy {
  slug: LegalPolicyTab;
  title: string;
  currentVersion: number;
  status: 'draft' | 'published';
  content: string;
  effectiveDate: string;
  requiresLegalReview: boolean;
  verifiedByLegalCounsel: boolean;
  counselReviewNote: string;
}

const FALLBACK_TABS: { id: LegalPolicyTab; label: string }[] = [
  { id: 'privacy', label: 'Privacy Policy' },
  { id: 'terms', label: 'Terms & Conditions' },
  { id: 'refunds', label: 'Refund & Returns' },
  { id: 'shipping', label: 'Shipping & Delivery' },
  { id: 'digital', label: 'Digital Terms' },
  { id: 'subscriptions', label: 'Subscription Terms' },
  { id: 'cookies', label: 'Cookie Policy' },
  { id: 'acceptable-use', label: 'Acceptable Use' },
  { id: 'contact', label: 'Customer Support' },
];

export function LegalPoliciesModal({
  open,
  initialTab = 'privacy',
  onClose,
  onOpenSupport,
}: {
  open: boolean;
  initialTab?: LegalPolicyTab;
  onClose: () => void;
  onOpenSupport: () => void;
}) {
  const { user, showToast } = useStore();
  const [activeTab, setActiveTab] = useState<LegalPolicyTab>(initialTab);
  const [policies, setPolicies] = useState<PublicPolicy[]>([]);
  const [brandSupportEmail, setBrandSupportEmail] = useState('support@ogsmarket.com');
  const [accepting, setAccepting] = useState(false);

  useEffect(() => {
    if (open) setActiveTab(initialTab);
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    fetch('/api/governance/policies')
      .then((r) => r.json())
      .then((j: { ok?: boolean; policies?: PublicPolicy[] }) => {
        if (j.ok && Array.isArray(j.policies)) setPolicies(j.policies);
      })
      .catch(() => {});
    fetch('/api/governance/brand')
      .then((r) => r.json())
      .then((j: { ok?: boolean; brand?: { supportEmail?: string } }) => {
        if (j.ok && j.brand?.supportEmail) setBrandSupportEmail(j.brand.supportEmail);
      })
      .catch(() => {});
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  if (!open) return null;

  const currentPolicy = policies.find((p) => p.slug === activeTab);

  async function handleAccept() {
    if (!user || !currentPolicy) return;
    setAccepting(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/governance/policies/${currentPolicy.slug}/accept`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        showToast(`Acknowledged ${currentPolicy.title} v${currentPolicy.currentVersion}`);
      }
    } finally {
      setAccepting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="OGS Market Trust Centre and Policies"
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[85vh] flex flex-col rounded-lg border border-light-outline-variant bg-light-surface shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 p-5 border-b border-light-outline-variant">
          <div>
            <h2 className="font-headline text-headline-sm text-light-on-surface">
              Trust Centre, Policies &amp; Customer Rights
            </h2>
            <p className="font-body text-body-xs text-light-on-surface-variant">
              Official contact: {brandSupportEmail} • No unverified certifications or trust badges are displayed. Draft policies require qualified legal review prior to live launch.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close policies dialog"
            className="px-3 py-1.5 rounded-md border border-light-outline-variant text-light-on-surface hover:border-light-primary font-label text-label-sm cursor-pointer shrink-0"
          >
            Close
          </button>
        </div>

        <div className="flex flex-wrap gap-1 px-5 py-3 bg-light-surface-container-low border-b border-light-outline-variant overflow-x-auto">
          {FALLBACK_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`px-3 py-1.5 rounded font-label text-label-xs whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === t.id
                  ? 'bg-light-primary text-light-on-primary'
                  : 'text-light-on-surface-variant hover:text-light-on-surface hover:bg-light-surface'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="p-5 overflow-y-auto space-y-4 font-body text-body-sm text-light-on-surface leading-relaxed">
          {currentPolicy ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-title text-title-md">
                  {currentPolicy.title} — v{currentPolicy.currentVersion}
                </h3>
                <span className="font-mono text-label-xs px-2.5 py-0.5 rounded border border-light-outline-variant bg-light-surface-container-low">
                  {currentPolicy.status} • Effective {currentPolicy.effectiveDate}
                </span>
              </div>
              <p className="whitespace-pre-line">{currentPolicy.content}</p>
              {currentPolicy.requiresLegalReview && (
                <p className="rounded bg-warning-container/40 border border-warning/40 p-3 font-body text-body-xs text-light-on-surface">
                  Legal Review Notice: {currentPolicy.counselReviewNote}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-light-outline-variant">
                {user && (
                  <button
                    type="button"
                    disabled={accepting}
                    onClick={handleAccept}
                    className="px-3.5 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer disabled:opacity-50"
                  >
                    {accepting ? 'Recording…' : `Acknowledge v${currentPolicy.currentVersion}`}
                  </button>
                )}
                {activeTab === 'contact' && (
                  <button
                    type="button"
                    onClick={onOpenSupport}
                    className="px-3.5 py-1.5 rounded border border-light-primary text-light-primary font-label text-label-xs cursor-pointer"
                  >
                    Open Support Centre
                  </button>
                )}
              </div>
            </>
          ) : (
            <p className="text-light-on-surface-variant">Loading live policy document…</p>
          )}
        </div>
      </div>
    </div>
  );
}
