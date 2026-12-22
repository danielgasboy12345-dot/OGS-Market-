import { useCallback, useEffect, useState } from 'react';

interface GovernanceOverview {
  brand: {
    brandName: string;
    tagline: string;
    primaryColorHex: string;
    backgroundColorHex: string;
    logoUrl: string;
    faviconUrl: string;
    officialEmail: string;
    supportEmail: string;
    copyrightNotice: string;
    emailFooterText: string;
    receiptBrandingNote: string;
    legalEntityNote: string;
    businessAddressNote: string;
  };
  policies: Array<{
    slug: string;
    title: string;
    currentVersion: number;
    status: 'draft' | 'published';
    content: string;
    effectiveDate: string;
    reviewDueDate: string;
    verifiedByLegalCounsel: boolean;
    counselReviewNote: string;
    versions: Array<{ version: number; status: string; effectiveDate: string; changeNote: string }>;
  }>;
  policyAcceptancesCount: number;
  complianceRecords: Array<{
    id: string;
    entityType: 'supplier' | 'product' | 'subscription';
    entityId: string;
    entityName: string;
    supplierName: string;
    authorisationEvidence: string;
    applicableLicences: string;
    restrictions: string;
    status: 'pending_review' | 'verified' | 'restricted' | 'rejected';
  }>;
  privacyRequests: Array<{
    id: string;
    userEmailMasked: string;
    requestType: string;
    details: string;
    status: 'open' | 'in_review' | 'completed' | 'rejected';
    resolutionNote?: string;
    createdAt: string;
  }>;
  businessDocuments: Array<{
    id: string;
    category: string;
    title: string;
    referenceCode: string;
    status: 'missing' | 'draft' | 'on_file_unverified' | 'verified';
    ownerNote: string;
  }>;
  auditChain: Array<{
    id: string;
    seq: number;
    timestamp: string;
    actor: string;
    action: string;
    affectedRecord: string;
    result: string;
    detail: string;
    hash: string;
  }>;
  auditIntegrity: { intact: boolean; totalEntries: number; brokenAtSeq: number | null };
  ipProtectionSummary: {
    signedExpiringLinks: boolean;
    scriptUploadBlocking: boolean;
    revocationOnFullRefund: boolean;
    watermarkingImplemented: boolean;
    honestDisclosure: string;
  };
  riskSummary: {
    sourceNote: string;
    unverifiedSuppliersCount: number;
    productsOrSuppliersAwaitingCompliance: number;
    policiesAwaitingLegalReviewCount: number;
    unresolvedPrivacyRequestsCount: number;
    missingOrUnverifiedDocumentsCount: number;
    auditChainIntact: boolean;
  };
}

export function AdminGovernanceCentre({
  adminFetch,
  onToast,
}: {
  adminFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onToast: (msg: string) => void;
}) {
  const [data, setData] = useState<GovernanceOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeSub, setActiveSub] = useState<'risk' | 'brand' | 'policies' | 'compliance' | 'privacy' | 'documents' | 'audit'>('risk');
  const [selectedSlug, setSelectedSlug] = useState('privacy');
  const [policyContent, setPolicyContent] = useState('');
  const [policyNote, setPolicyNote] = useState('');
  const [counselVerified, setCounselVerified] = useState(false);
  const [brandDraft, setBrandDraft] = useState<GovernanceOverview['brand'] | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminFetch('/api/admin/governance/overview');
      const json = (await res.json()) as { ok?: boolean } & GovernanceOverview;
      if (res.ok && json.ok) {
        setData(json);
        setBrandDraft(json.brand);
      } else {
        onToast('Unable to load governance overview.');
      }
    } catch {
      onToast('Network error loading governance centre.');
    } finally {
      setLoading(false);
    }
  }, [adminFetch, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  const activePolicy = data?.policies.find((p) => p.slug === selectedSlug) || null;

  useEffect(() => {
    if (!activePolicy) return;
    setPolicyContent(activePolicy.content);
    setCounselVerified(activePolicy.verifiedByLegalCounsel);
    setPolicyNote('');
  }, [activePolicy]);

  async function saveBrand(e: React.FormEvent) {
    e.preventDefault();
    if (!brandDraft) return;
    setSaving(true);
    try {
      const res = await adminFetch('/api/admin/governance/brand', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(brandDraft),
      });
      if (res.ok) {
        onToast('Brand identity updated');
        load();
      } else {
        onToast('Could not update brand identity');
      }
    } finally {
      setSaving(false);
    }
  }

  async function savePolicy(status: 'draft' | 'published') {
    if (!activePolicy) return;
    setSaving(true);
    try {
      const res = await adminFetch(`/api/admin/governance/policies/${activePolicy.slug}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: policyContent,
          status,
          verifiedByLegalCounsel: counselVerified,
          changeNote: policyNote || (status === 'published' ? 'Published from Governance Centre' : 'Saved draft'),
        }),
      });
      if (res.ok) {
        onToast(`${activePolicy.title} saved (${status})`);
        load();
      } else {
        onToast('Failed to update policy');
      }
    } finally {
      setSaving(false);
    }
  }

  async function verifyAuditChain() {
    const res = await adminFetch('/api/admin/governance/audit/verify');
    const json = (await res.json()) as { ok?: boolean; intact?: boolean; totalEntries?: number };
    if (res.ok && json.ok) {
      onToast(
        json.intact
          ? `Audit chain intact (${json.totalEntries} entries verified)`
          : 'WARNING: Audit chain integrity mismatch detected!',
      );
      load();
    }
  }

  async function resolvePrivacy(id: string, status: 'in_review' | 'completed' | 'rejected') {
    const res = await adminFetch(`/api/admin/governance/privacy/requests/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, resolutionNote: `Marked ${status} by Super Admin.` }),
    });
    if (res.ok) {
      onToast(`Privacy request updated -> ${status}`);
      load();
    }
  }

  async function updateDocStatus(doc: GovernanceOverview['businessDocuments'][number], status: GovernanceOverview['businessDocuments'][number]['status']) {
    const res = await adminFetch('/api/admin/governance/documents', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...doc, status }),
    });
    if (res.ok) {
      onToast(`Document ${doc.referenceCode} -> ${status}`);
      load();
    }
  }

  if (loading && !data) {
    return (
      <div className="rounded-xl border border-light-outline-variant bg-light-surface p-6 font-body text-body-sm text-light-on-surface-variant">
        Loading Brand, Legal &amp; Governance Centre…
      </div>
    );
  }
  if (!data) return null;

  const subTabs: Array<{ id: typeof activeSub; label: string }> = [
    { id: 'risk', label: 'Risk Overview' },
    { id: 'brand', label: 'Brand Identity' },
    { id: 'policies', label: 'Legal Policies (9)' },
    { id: 'compliance', label: 'Supplier Compliance' },
    { id: 'privacy', label: 'Privacy Requests' },
    { id: 'documents', label: 'Private Documents' },
    { id: 'audit', label: 'Audit Chain' },
  ];

  return (
    <div className="space-y-5">
      <div>
        <h2 className="font-headline text-headline-sm text-light-on-surface">
          Brand Protection, Legal Readiness &amp; Governance
        </h2>
        <p className="font-body text-body-sm text-light-on-surface-variant">
          Central Super Admin control for brand assets, 9 legal policies with versioning, IP controls, supplier compliance, privacy requests, private documents, and SHA-256 tamper-evident audit logs.
        </p>
      </div>

      <div className="flex flex-wrap gap-1.5 border-b border-light-outline-variant pb-3">
        {subTabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveSub(t.id)}
            className={`px-3 py-1.5 rounded font-label text-label-xs cursor-pointer ${
              activeSub === t.id
                ? 'bg-light-primary text-light-on-primary'
                : 'border border-light-outline-variant text-light-on-surface-variant hover:border-light-primary'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {activeSub === 'risk' && (
        <div className="space-y-4">
          <p className="font-body text-body-xs text-light-on-surface-variant">{data.riskSummary.sourceNote}</p>
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
            {[
              ['Unverified Suppliers', data.riskSummary.unverifiedSuppliersCount],
              ['Awaiting Compliance Review', data.riskSummary.productsOrSuppliersAwaitingCompliance],
              ['Policies Needing Legal Review', data.riskSummary.policiesAwaitingLegalReviewCount],
              ['Unresolved Privacy Requests', data.riskSummary.unresolvedPrivacyRequestsCount],
              ['Missing / Unverified Documents', data.riskSummary.missingOrUnverifiedDocumentsCount],
              ['Audit Chain Integrity', data.riskSummary.auditChainIntact ? 'Intact' : 'Broken'],
            ].map(([label, val]) => (
              <div key={String(label)} className="rounded-xl border border-light-outline-variant bg-light-surface p-4">
                <p className="font-body text-body-xs text-light-on-surface-variant">{label}</p>
                <p className="font-headline text-headline-sm text-light-on-surface tabular-nums mt-1">{val}</p>
              </div>
            ))}
          </div>
          <div className="rounded-xl border border-light-outline-variant bg-light-surface-container-low p-4 space-y-1 font-body text-body-xs">
            <p className="font-label text-label-xs text-light-on-surface">Digital IP Protection Status</p>
            <p className="text-light-on-surface-variant">{data.ipProtectionSummary.honestDisclosure}</p>
          </div>
        </div>
      )}

      {activeSub === 'brand' && brandDraft && (
        <form onSubmit={saveBrand} className="rounded-xl border border-light-outline-variant bg-light-surface p-5 grid grid-cols-1 md:grid-cols-2 gap-3">
          {([
            ['brandName', 'Brand Name'],
            ['tagline', 'Tagline'],
            ['primaryColorHex', 'Primary Colour Hex'],
            ['backgroundColorHex', 'Background Colour Hex'],
            ['officialEmail', 'Official Email'],
            ['supportEmail', 'Support Email'],
            ['logoUrl', 'Logo URL'],
            ['faviconUrl', 'Favicon URL'],
            ['legalEntityNote', 'Legal Entity Status Note'],
            ['businessAddressNote', 'Business Postal Address Note'],
          ] as const).map(([field, label]) => (
            <label key={field} className="font-label text-label-xs space-y-1">
              <span>{label}</span>
              <input
                type="text"
                value={brandDraft[field]}
                onChange={(e) => setBrandDraft({ ...brandDraft, [field]: e.target.value })}
                className="w-full rounded border border-light-outline-variant px-2.5 py-1.5 font-body text-body-sm"
              />
            </label>
          ))}
          <label className="md:col-span-2 font-label text-label-xs space-y-1">
            <span>Copyright Notice</span>
            <input
              type="text"
              value={brandDraft.copyrightNotice}
              onChange={(e) => setBrandDraft({ ...brandDraft, copyrightNotice: e.target.value })}
              className="w-full rounded border border-light-outline-variant px-2.5 py-1.5 font-body text-body-sm"
            />
          </label>
          <div className="md:col-span-2">
            <button type="submit" disabled={saving} className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer">
              Save Brand Identity
            </button>
          </div>
        </form>
      )}

      {activeSub === 'policies' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-4 space-y-1.5">
            {data.policies.map((p) => (
              <button
                key={p.slug}
                type="button"
                onClick={() => setSelectedSlug(p.slug)}
                className={`w-full text-left px-3 py-2 rounded-lg border font-body text-body-xs cursor-pointer ${
                  selectedSlug === p.slug
                    ? 'border-light-primary bg-light-primary-container/20'
                    : 'border-light-outline-variant bg-light-surface'
                }`}
              >
                <div className="flex justify-between gap-2">
                  <strong className="text-light-on-surface">{p.title}</strong>
                  <span className="font-mono text-light-primary">v{p.currentVersion}</span>
                </div>
                <p className="text-light-on-surface-variant">
                  {p.status} • {p.verifiedByLegalCounsel ? 'Counsel Verified' : 'Needs Legal Review'}
                </p>
              </button>
            ))}
            <p className="pt-2 font-body text-body-xs text-light-on-surface-variant">
              Recorded customer acknowledgements: <strong>{data.policyAcceptancesCount}</strong>
            </p>
          </div>
          {activePolicy && (
            <div className="lg:col-span-8 rounded-xl border border-light-outline-variant bg-light-surface p-5 space-y-3">
              <div className="flex justify-between items-start gap-2">
                <div>
                  <h3 className="font-title text-title-md text-light-on-surface">{activePolicy.title} (v{activePolicy.currentVersion})</h3>
                  <p className="font-body text-body-xs text-light-on-surface-variant">{activePolicy.counselReviewNote}</p>
                </div>
                <span className="font-mono text-label-xs px-2 py-0.5 rounded bg-light-surface-container-low border border-light-outline-variant">
                  {activePolicy.status}
                </span>
              </div>
              <textarea
                rows={7}
                value={policyContent}
                onChange={(e) => setPolicyContent(e.target.value)}
                className="w-full rounded border border-light-outline-variant px-3 py-2 font-body text-body-sm"
              />
              <input
                type="text"
                placeholder="Version change note"
                value={policyNote}
                onChange={(e) => setPolicyNote(e.target.value)}
                className="w-full rounded border border-light-outline-variant px-3 py-1.5 font-body text-body-xs"
              />
              <label className="flex items-center gap-2 font-body text-body-xs cursor-pointer">
                <input type="checkbox" checked={counselVerified} onChange={(e) => setCounselVerified(e.target.checked)} />
                Reviewed &amp; approved by qualified legal counsel
              </label>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={saving} onClick={() => savePolicy('draft')} className="px-3.5 py-1.5 rounded border border-light-outline-variant font-label text-label-xs cursor-pointer">
                  Save Draft Version
                </button>
                <button type="button" disabled={saving} onClick={() => savePolicy('published')} className="px-3.5 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer">
                  Publish Version
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {activeSub === 'compliance' && (
        <div className="space-y-2.5">
          {data.complianceRecords.map((r) => (
            <div key={r.id} className="rounded-xl border border-light-outline-variant bg-light-surface p-4 font-body text-body-xs space-y-1">
              <div className="flex justify-between gap-2">
                <strong className="text-light-on-surface">{r.entityName} ({r.entityType})</strong>
                <span className={`font-mono ${r.status === 'verified' ? 'text-success' : 'text-warning'}`}>{r.status}</span>
              </div>
              <p className="text-light-on-surface-variant">Supplier: {r.supplierName} • Evidence: {r.authorisationEvidence}</p>
              <p className="text-light-on-surface-variant">Restrictions: {r.restrictions || 'None'}</p>
            </div>
          ))}
        </div>
      )}

      {activeSub === 'privacy' && (
        <div className="space-y-2.5">
          {data.privacyRequests.length === 0 ? (
            <p className="rounded-xl border border-dashed border-light-outline-variant p-5 font-body text-body-sm text-light-on-surface-variant">
              No customer privacy requests submitted yet.
            </p>
          ) : (
            data.privacyRequests.map((req) => (
              <div key={req.id} className="rounded-xl border border-light-outline-variant bg-light-surface p-4 font-body text-body-xs space-y-2">
                <div className="flex justify-between gap-2">
                  <strong>{req.requestType} — {req.userEmailMasked}</strong>
                  <span className="font-mono">{req.status}</span>
                </div>
                <p className="text-light-on-surface-variant">{req.details || 'No extra details provided.'}</p>
                <div className="flex gap-2">
                  {(['in_review', 'completed', 'rejected'] as const).map((st) => (
                    <button key={st} type="button" onClick={() => resolvePrivacy(req.id, st)} className="px-2.5 py-1 rounded border border-light-outline-variant font-label text-label-xs cursor-pointer">
                      Mark {st}
                    </button>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {activeSub === 'documents' && (
        <div className="space-y-2.5">
          <p className="font-body text-body-xs text-light-on-surface-variant">
            Private Super Admin document register — never exposed on public or customer endpoints.
          </p>
          {data.businessDocuments.map((doc) => (
            <div key={doc.id} className="rounded-xl border border-light-outline-variant bg-light-surface p-4 flex flex-wrap items-center justify-between gap-3 font-body text-body-xs">
              <div>
                <strong className="text-light-on-surface">{doc.title} ({doc.referenceCode})</strong>
                <p className="text-light-on-surface-variant">{doc.ownerNote}</p>
              </div>
              <select
                value={doc.status}
                onChange={(e) => updateDocStatus(doc, e.target.value as typeof doc.status)}
                className="rounded border border-light-outline-variant px-2 py-1 bg-light-surface font-mono text-body-xs"
              >
                <option value="missing">missing</option>
                <option value="draft">draft</option>
                <option value="on_file_unverified">on_file_unverified</option>
                <option value="verified">verified</option>
              </select>
            </div>
          ))}
        </div>
      )}

      {activeSub === 'audit' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-body text-body-xs text-light-on-surface-variant">
              SHA-256 hash-chained log: <strong>{data.auditIntegrity.intact ? 'INTACT' : 'BROKEN'}</strong> ({data.auditIntegrity.totalEntries} entries)
            </p>
            <button type="button" onClick={verifyAuditChain} className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-xs cursor-pointer">
              Verify Chain Integrity
            </button>
          </div>
          <div className="overflow-x-auto rounded-xl border border-light-outline-variant bg-light-surface">
            <table className="w-full text-left font-body text-body-xs">
              <thead className="bg-light-surface-container-low border-b border-light-outline-variant">
                <tr>
                  <th className="p-2">#</th>
                  <th className="p-2">Time</th>
                  <th className="p-2">Actor</th>
                  <th className="p-2">Action</th>
                  <th className="p-2">Result</th>
                  <th className="p-2">Hash</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant">
                {data.auditChain.slice(0, 20).map((a) => (
                  <tr key={a.id}>
                    <td className="p-2 font-mono">{a.seq}</td>
                    <td className="p-2 font-mono">{a.timestamp.slice(0, 19).replace('T', ' ')}</td>
                    <td className="p-2">{a.actor}</td>
                    <td className="p-2 font-mono">{a.action}</td>
                    <td className="p-2">{a.result}</td>
                    <td className="p-2 font-mono">{a.hash.slice(0, 12)}…</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
