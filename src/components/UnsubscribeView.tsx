import { useEffect, useState } from 'react';
import { MarketplaceHeader } from './MarketplaceHeader';
import { useStore } from '../context/StoreContext';
import { applySeoMetadata } from '../lib/seo';

export function UnsubscribeView() {
  const { navigate } = useStore();
  const [token] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('token') || '';
    } catch {
      return '';
    }
  });
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<'idle' | 'submitting' | 'done' | 'error'>('idle');
  const [message, setMessage] = useState('');

  useEffect(() => {
    applySeoMetadata({
      title: 'Email Preferences & Unsubscribe — OGS Market',
      description: 'Manage your OGS Market promotional email preferences.',
      canonicalPath: '/unsubscribe',
      robots: 'noindex,nofollow',
    });
  }, []);

  async function submitUnsubscribe(payload: { token?: string; email?: string }) {
    setStatus('submitting');
    setMessage('');
    try {
      const res = await fetch('/api/marketing/newsletter/unsubscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      if (!res.ok) {
        setStatus('error');
        setMessage(json.message || json.error || 'Could not process unsubscribe request.');
        return;
      }
      setStatus('done');
      setMessage(json.message || 'You have been unsubscribed from promotional emails.');
    } catch {
      setStatus('error');
      setMessage('Network error. Please try again.');
    }
  }

  return (
    <div className="min-h-screen bg-light-background text-light-on-background flex flex-col">
      <MarketplaceHeader />
      <main className="flex-1 max-w-lg w-full mx-auto px-gutter-md py-16 space-y-gutter-md">
        <div className="rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-4">
          <h1 className="font-headline text-headline-sm text-light-on-surface">
            Unsubscribe from Promotional Emails
          </h1>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Opt out of newsletters, offers, and retention messages. Essential transactional emails (order confirmations, digital downloads, security alerts) are unaffected.
          </p>

          {token ? (
            <button
              type="button"
              disabled={status === 'submitting' || status === 'done'}
              onClick={() => submitUnsubscribe({ token })}
              className="w-full py-2.5 rounded-md bg-light-primary text-light-on-primary font-label text-label-md disabled:opacity-60 cursor-pointer"
            >
              {status === 'submitting' ? 'Processing…' : status === 'done' ? 'Unsubscribed' : 'Confirm Unsubscribe'}
            </button>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitUnsubscribe({ email });
              }}
              className="space-y-3"
            >
              <label htmlFor="unsub-email" className="block font-label text-label-sm text-light-on-surface">
                Email address
              </label>
              <input
                id="unsub-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full px-3 py-2 rounded-md border border-light-outline bg-light-surface text-light-on-surface font-body text-body-sm"
              />
              <button
                type="submit"
                disabled={status === 'submitting'}
                className="w-full py-2.5 rounded-md bg-light-primary text-light-on-primary font-label text-label-md disabled:opacity-60 cursor-pointer"
              >
                {status === 'submitting' ? 'Updating…' : 'Unsubscribe Email'}
              </button>
            </form>
          )}

          {message && (
            <p
              role="status"
              className={`p-3 rounded-md font-body text-body-sm ${
                status === 'error'
                  ? 'bg-error-container text-on-error-container'
                  : 'bg-success-container text-on-success-container'
              }`}
            >
              {message}
            </p>
          )}

          <button
            type="button"
            onClick={() => navigate('home')}
            className="text-light-primary font-label text-label-sm hover:underline cursor-pointer"
          >
            &larr; Return to OGS Market
          </button>
        </div>
      </main>
    </div>
  );
}
