import { useCallback, useEffect, useState } from 'react';
import { useStore } from '../context/StoreContext';

interface PrivacyReq {
  id: string;
  requestType: string;
  details: string;
  status: string;
  createdAt: string;
  resolutionNote?: string;
}

export function CustomerPrivacyControls() {
  const { user, showToast } = useStore();
  const [requests, setRequests] = useState<PrivacyReq[]>([]);
  const [reqType, setReqType] = useState<'data_export' | 'data_deletion' | 'data_access' | 'marketing_objection'>('data_export');
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    if (!user) return;
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/governance/privacy/requests/me', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = (await res.json()) as { ok?: boolean; requests?: PrivacyReq[] };
      if (res.ok && json.ok && Array.isArray(json.requests)) setRequests(json.requests);
    } catch {
      // non-fatal
    }
  }, [user]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    setSubmitting(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/governance/privacy/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ requestType: reqType, details }),
      });
      if (res.ok) {
        setDetails('');
        showToast('Privacy request submitted');
        load();
      } else {
        showToast('Could not submit privacy request');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="font-body text-body-xs text-light-on-surface-variant">
        Exercise your data rights (NDPA, GDPR/UK GDPR, and applicable US privacy laws). Requests are logged and reviewed by OGS Market administration.
      </p>
      <form onSubmit={handleSubmit} className="space-y-2.5">
        <div className="flex flex-wrap gap-2">
          <select
            value={reqType}
            onChange={(e) => setReqType(e.target.value as typeof reqType)}
            className="rounded border border-light-outline-variant bg-light-surface px-3 py-1.5 font-body text-body-sm"
          >
            <option value="data_export">Request Data Export</option>
            <option value="data_access">Request Data Access Summary</option>
            <option value="marketing_objection">Object to Direct Marketing</option>
            <option value="data_deletion">Request Account Deletion</option>
          </select>
          <input
            type="text"
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            placeholder="Optional context…"
            className="flex-1 min-w-[180px] rounded border border-light-outline-variant px-3 py-1.5 font-body text-body-sm"
          />
          <button
            type="submit"
            disabled={submitting || !user}
            className="px-3.5 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer disabled:opacity-50"
          >
            Submit Request
          </button>
        </div>
      </form>
      {requests.length > 0 && (
        <div className="space-y-1.5 pt-2 border-t border-light-outline-variant">
          {requests.map((r) => (
            <div key={r.id} className="flex justify-between gap-2 font-body text-body-xs">
              <span>{r.requestType.replace('_', ' ')} ({r.createdAt.slice(0, 10)})</span>
              <span className="font-mono text-light-primary">{r.status}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
