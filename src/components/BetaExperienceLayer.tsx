import { useCallback, useEffect, useState } from 'react';
import { useStore } from '../context/StoreContext';
import { LegalPoliciesModal } from './LegalPoliciesModal';

interface BetaPublicStatus {
  betaEnabled: boolean;
  accessRule: string;
  registrationOpen: boolean;
  spotsRemaining: number;
  welcomeMessage: string;
  paymentMode: string;
  activeCustomerNotices: Array<{ id: string; severity: string; affectedFeature: string; notice: string }>;
}

interface OwnFeedbackItem {
  id: string;
  category: string;
  rating?: number;
  title: string;
  status: string;
  adminReply?: string;
  createdAt: string;
}

export function BetaExperienceLayer() {
  const { user, route, navigate, showToast } = useStore();
  const [status, setStatus] = useState<BetaPublicStatus | null>(null);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [policiesOpen, setPoliciesOpen] = useState(false);

  // Onboarding state (minimal data, skippable)
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [country, setCountry] = useState('NG');
  const [prefs, setPrefs] = useState<string[]>(['physical', 'digital', 'subscriptions']);
  const [notifOrders, setNotifOrders] = useState(true);
  const [notifSubs, setNotifSubs] = useState(true);
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [savingOnboarding, setSavingOnboarding] = useState(false);

  // Feedback state
  const [fbCategory, setFbCategory] = useState('bug');
  const [fbRating, setFbRating] = useState<number>(5);
  const [fbTitle, setFbTitle] = useState('');
  const [fbMessage, setFbMessage] = useState('');
  const [fbOrderRef, setFbOrderRef] = useState('');
  const [myFeedback, setMyFeedback] = useState<OwnFeedbackItem[]>([]);
  const [submittingFb, setSubmittingFb] = useState(false);

  const hideOnRoute = route === 'admin' || route === 'admin-login' || route === 'checkout';

  useEffect(() => {
    fetch('/api/beta/status')
      .then((r) => r.json())
      .then((j: BetaPublicStatus) => setStatus(j))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!user || hideOnRoute) return;
    const seenKey = `ogs_onboarding_seen_${user.uid}`;
    if (localStorage.getItem(seenKey) === '1') return;

    user.getIdToken().then((token) =>
      fetch('/api/beta/onboarding/me', { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => r.json())
        .then((j: { member?: { onboardingStatus?: string; country?: string } }) => {
          if (j.member?.country) setCountry(j.member.country);
          if (j.member?.onboardingStatus === 'not_started') {
            setOnboardingOpen(true);
          } else {
            localStorage.setItem(seenKey, '1');
          }
        })
        .catch(() => {}),
    );
  }, [user, hideOnRoute]);

  const loadMyFeedback = useCallback(async () => {
    if (!user) return;
    const token = await user.getIdToken();
    const res = await fetch('/api/beta/feedback/my', { headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) {
      const json = (await res.json()) as { items?: OwnFeedbackItem[] };
      setMyFeedback(Array.isArray(json.items) ? json.items : []);
    }
  }, [user]);

  useEffect(() => {
    if (feedbackOpen && user) {
      loadMyFeedback();
    }
  }, [feedbackOpen, user, loadMyFeedback]);

  async function finishOnboarding(onboardingStatus: 'completed' | 'skipped') {
    if (!user) {
      setOnboardingOpen(false);
      return;
    }
    setSavingOnboarding(true);
    try {
      const token = await user.getIdToken();
      await fetch('/api/beta/onboarding/me', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          country,
          shoppingPreferences: prefs,
          notificationOrders: notifOrders,
          notificationSubscriptions: notifSubs,
          marketingConsent,
          onboardingStatus,
        }),
      });
      localStorage.setItem(`ogs_onboarding_seen_${user.uid}`, '1');
      setOnboardingOpen(false);
      showToast(onboardingStatus === 'completed' ? 'Onboarding preferences saved.' : 'Onboarding skipped — revisit anytime in your account.');
    } finally {
      setSavingOnboarding(false);
    }
  }

  async function handleSubmitFeedback() {
    if (!user) {
      showToast('Please sign in to submit feedback.');
      navigate('auth');
      setFeedbackOpen(false);
      return;
    }
    if (fbTitle.trim().length < 3 || fbMessage.trim().length < 5) {
      showToast('Enter a short title and message.');
      return;
    }
    setSubmittingFb(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/beta/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          category: fbCategory,
          rating: fbCategory === 'experience_rating' ? fbRating : undefined,
          title: fbTitle.trim(),
          message: fbMessage.trim(),
          orderRef: fbOrderRef.trim() || undefined,
          pageContext: route,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (res.ok && json.ok) {
        setFbTitle('');
        setFbMessage('');
        setFbOrderRef('');
        showToast('Feedback submitted — thank you for helping validate OGS Market.');
        loadMyFeedback();
      } else {
        showToast(json.error || 'Could not submit feedback.');
      }
    } finally {
      setSubmittingFb(false);
    }
  }

  function togglePref(id: string) {
    setPrefs((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));
  }

  if (hideOnRoute) return null;

  return (
    <>
      {/* Active incident customer notices */}
      {status?.activeCustomerNotices && status.activeCustomerNotices.length > 0 && (
        <div role="status" className="bg-warning-container/70 border-b border-warning/40 px-4 py-2 text-center font-body text-body-xs text-light-on-surface">
          {status.activeCustomerNotices[0].notice}
        </div>
      )}

      {/* Subtle floating Beta Feedback & Policies utility button */}
      {status?.betaEnabled && (
        <div className="fixed bottom-20 md:bottom-5 left-4 z-40 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setFeedbackOpen(true)}
            className="px-3 py-2 rounded-lg border border-light-primary/40 bg-light-surface shadow-md font-label text-label-xs text-light-primary hover:bg-light-primary hover:text-light-on-primary cursor-pointer transition-colors"
          >
            Beta Feedback
          </button>
          <button
            type="button"
            onClick={() => setPoliciesOpen(true)}
            className="hidden sm:inline-flex px-3 py-2 rounded-lg border border-light-outline-variant bg-light-surface shadow-md font-label text-label-xs text-light-on-surface-variant hover:text-light-on-surface cursor-pointer"
          >
            Trust &amp; Policies
          </button>
        </div>
      )}

      {/* Customer Onboarding Modal (mobile-friendly, skippable) */}
      {onboardingOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Welcome to OGS Market onboarding"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-lg rounded-xl border border-light-outline-variant bg-light-surface shadow-2xl p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-headline text-headline-sm text-light-on-surface">Welcome to OGS Market</h2>
                <p className="font-body text-body-xs text-light-on-surface-variant mt-0.5">Step {step} of 3 • Quick setup (skip anytime)</p>
              </div>
              <button
                type="button"
                onClick={() => finishOnboarding('skipped')}
                className="font-label text-label-xs text-light-on-surface-variant hover:text-light-on-surface cursor-pointer"
              >
                Skip
              </button>
            </div>

            {step === 1 && (
              <div className="space-y-3 font-body text-body-sm text-light-on-surface">
                <p>
                  Shop curated <strong>physical goods</strong>, instant <strong>digital downloads</strong>, and <strong>authorised subscriptions</strong> in one account.
                </p>
                <p className="rounded-lg bg-light-surface-container-low border border-light-outline-variant p-3 text-body-xs text-light-on-surface-variant">
                  {status?.welcomeMessage || 'Beta preview mode: payments remain locked to test mode until live launch approval.'}
                </p>
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="w-full py-2.5 rounded-lg bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
                >
                  Continue
                </button>
              </div>
            )}

            {step === 2 && (
              <div className="space-y-4 font-body text-body-sm">
                <div>
                  <label className="block font-label text-label-xs text-light-on-surface mb-1">Country / Region</label>
                  <select
                    value={country}
                    onChange={(e) => setCountry(e.target.value)}
                    className="w-full rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                  >
                    <option value="NG">Nigeria (NG)</option>
                    <option value="UK">United Kingdom (UK)</option>
                    <option value="US">United States (US)</option>
                  </select>
                </div>
                <div>
                  <p className="font-label text-label-xs text-light-on-surface mb-1.5">Shopping Preferences</p>
                  <div className="flex flex-wrap gap-2">
                    {['physical', 'digital', 'subscriptions'].map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => togglePref(p)}
                        className={`px-3 py-1.5 rounded-lg border font-label text-label-xs capitalize cursor-pointer ${
                          prefs.includes(p) ? 'bg-light-primary text-light-on-primary border-light-primary' : 'border-light-outline-variant'
                        }`}
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-2 text-body-xs">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={notifOrders} onChange={(e) => setNotifOrders(e.target.checked)} />
                    Order &amp; shipping status notifications
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={notifSubs} onChange={(e) => setNotifSubs(e.target.checked)} />
                    Subscription activation &amp; expiry reminders
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={marketingConsent} onChange={(e) => setMarketingConsent(e.target.checked)} />
                    Optional promotional announcements (no spam, opt out anytime)
                  </label>
                </div>
                <div className="flex gap-2">
                  <button type="button" onClick={() => setStep(1)} className="flex-1 py-2.5 rounded-lg border border-light-outline-variant font-label text-label-sm cursor-pointer">
                    Back
                  </button>
                  <button type="button" onClick={() => setStep(3)} className="flex-1 py-2.5 rounded-lg bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer">
                    Next
                  </button>
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="space-y-4 font-body text-body-xs text-light-on-surface">
                <div className="space-y-2">
                  <p>• <strong>Orders &amp; Tracking:</strong> View verified payment status and fulfilment progress in your Account dashboard.</p>
                  <p>• <strong>Digital Products:</strong> Delivered via signed, private download links after payment verification.</p>
                  <p>• <strong>Subscriptions:</strong> Clear plan duration, currency, and activation tracking inside My Subscriptions.</p>
                  <p>• <strong>Support &amp; Policies:</strong> Submit tickets, refund requests, or review policies anytime from the Trust Centre.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setPoliciesOpen(true)}
                    className="px-3 py-2 rounded-lg border border-light-outline-variant font-label text-label-xs cursor-pointer"
                  >
                    Read Trust &amp; Policies
                  </button>
                  <button
                    type="button"
                    disabled={savingOnboarding}
                    onClick={() => finishOnboarding('completed')}
                    className="flex-1 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
                  >
                    {savingOnboarding ? 'Saving…' : 'Finish Setup'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Structured Beta Feedback Modal */}
      {feedbackOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Submit beta feedback"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setFeedbackOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-xl border border-light-outline-variant bg-light-surface shadow-2xl p-5 space-y-4 max-h-[88vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="font-headline text-headline-sm text-light-on-surface">Beta Feedback</h2>
                <p className="font-body text-body-xs text-light-on-surface-variant">Report bugs, checkout or delivery problems, or share suggestions.</p>
              </div>
              <button type="button" onClick={() => setFeedbackOpen(false)} className="px-2.5 py-1 rounded border border-light-outline-variant font-label text-label-xs cursor-pointer">
                Close
              </button>
            </div>

            <div className="space-y-3 font-body text-body-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  value={fbCategory}
                  onChange={(e) => setFbCategory(e.target.value)}
                  className="rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                >
                  <option value="bug">Bug Report</option>
                  <option value="improvement">Improvement Idea</option>
                  <option value="experience_rating">Shopping Experience Rating</option>
                  <option value="checkout_problem">Checkout Problem</option>
                  <option value="delivery_problem">Delivery Problem</option>
                  <option value="digital_delivery">Digital Delivery Problem</option>
                  <option value="general">General Feedback</option>
                </select>
                <input
                  type="text"
                  placeholder="Order ref (optional)"
                  value={fbOrderRef}
                  onChange={(e) => setFbOrderRef(e.target.value)}
                  className="rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
                />
              </div>

              {fbCategory === 'experience_rating' && (
                <div className="flex items-center gap-2">
                  <span>Rating:</span>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setFbRating(n)}
                      className={`w-8 h-8 rounded border font-mono cursor-pointer ${
                        fbRating === n ? 'bg-light-primary text-light-on-primary border-light-primary' : 'border-light-outline-variant'
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              )}

              <input
                type="text"
                placeholder="Short summary title"
                value={fbTitle}
                onChange={(e) => setFbTitle(e.target.value)}
                className="w-full rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
              />
              <textarea
                rows={3}
                placeholder="Describe what happened or what could be improved…"
                value={fbMessage}
                onChange={(e) => setFbMessage(e.target.value)}
                className="w-full rounded-lg border border-light-outline-variant bg-light-surface-container-low px-3 py-2"
              />
              <button
                type="button"
                disabled={submittingFb}
                onClick={handleSubmitFeedback}
                className="w-full py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
              >
                {submittingFb ? 'Submitting…' : 'Submit Feedback'}
              </button>
            </div>

            {myFeedback.length > 0 && (
              <div className="pt-3 border-t border-light-outline-variant space-y-2">
                <p className="font-label text-label-xs text-light-on-surface">Your Previous Submissions</p>
                {myFeedback.map((item) => (
                  <div key={item.id} className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-2.5 font-body text-body-xs">
                    <div className="flex justify-between gap-2">
                      <strong>{item.title}</strong>
                      <span className="font-mono">{item.status}</span>
                    </div>
                    {item.adminReply && (
                      <p className="mt-1 text-light-primary"><strong>OGS Reply:</strong> {item.adminReply}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <LegalPoliciesModal
        open={policiesOpen}
        onClose={() => setPoliciesOpen(false)}
        onOpenSupport={() => {
          setPoliciesOpen(false);
          navigate('support');
        }}
      />
    </>
  );
}
