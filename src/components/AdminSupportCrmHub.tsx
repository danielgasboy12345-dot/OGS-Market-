import { useCallback, useEffect, useState } from 'react';

type SubTab = 'inbox' | 'kb' | 'crm' | 'channels' | 'analytics';

interface InboxThread {
  id: string;
  channel: 'live_chat' | 'ticket' | 'email' | 'whatsapp';
  ticketRef?: string;
  customerName: string;
  customerEmailMasked: string;
  identityVerified: boolean;
  subject: string;
  category: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  status: 'open' | 'awaiting_customer' | 'escalated' | 'resolved';
  assignedStatus: string;
  orderRef?: string;
  requiresHumanApproval: boolean;
  overdue?: boolean;
  lastMessageAt: string;
  csatRating?: number;
  messages: Array<{
    id: string;
    senderRole: string;
    senderName: string;
    body: string;
    deliveryStatus: string;
    automatedAck?: boolean;
    timestamp: string;
  }>;
}

interface KbArticle {
  id: string;
  category: string;
  title: string;
  question: string;
  answer: string;
  keywords: string[];
  active: boolean;
  requiresReview: boolean;
  updatedAt: string;
}

interface SupportOverviewResponse {
  generatedAt: string;
  channels: {
    liveChat: { status: string; aiLive: boolean; detail: string };
    tickets: { status: string; detail: string };
    email: { status: string; detail: string; checklist: Array<{ item: string; done: boolean }> };
    whatsapp: { status: string; note: string; detail: string; checklist: Array<{ item: string; done: boolean }> };
  };
  analytics: {
    totalEnquiries: number;
    unresolvedCount: number;
    overdueCount: number;
    escalatedCount: number;
    escalationRatePct: number;
    avgFirstResponseMin: number | null;
    avgResolutionMin: number | null;
    csatAverage: number | null;
    csatResponsesCount: number;
    byChannel: Record<string, number>;
    byCategory: Record<string, number>;
    incompleteDatasetNotes: string[];
    sourceNote: string;
  };
  inbox: InboxThread[];
  kbArticles: KbArticle[];
}

interface CrmProfile {
  lookupKeyMasked: string;
  privacyNotice: string;
  openTicketsCount: number;
  conversations: Array<{ id: string; ticketRef?: string; channel: string; subject: string; status: string; priority: string; csatRating?: number; lastMessageAt: string }>;
  legacyTickets: Array<{ ticketRef: string; subject: string; status: string; priority: string; escalated: boolean; orderRef?: string }>;
  purchases: {
    verifiedPaymentsCount: number;
    physicalOrdersCount: number;
    subscriptionsCount: number;
    digitalDeliveriesCount: number;
    recentOrderRefs: Array<{ orderRef: string; status: string; totalUsd: number; createdAt: string }>;
  };
}

export function AdminSupportCrmHub({
  adminFetch,
  showToast,
}: {
  adminFetch: (input: string, init?: RequestInit) => Promise<Response>;
  showToast: (msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<SubTab>('inbox');
  const [data, setData] = useState<SupportOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);

  // Inbox filters & selection
  const [channelFilter, setChannelFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [sendExternal, setSendExternal] = useState(false);
  const [busy, setBusy] = useState(false);

  // KB form
  const [kbCategory, setKbCategory] = useState('ordering');
  const [kbTitle, setKbTitle] = useState('');
  const [kbQuestion, setKbQuestion] = useState('');
  const [kbAnswer, setKbAnswer] = useState('');
  const [kbKeywords, setKbKeywords] = useState('');

  // CRM lookup
  const [crmQuery, setCrmQuery] = useState('');
  const [crmResult, setCrmResult] = useState<CrmProfile | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminFetch('/api/admin/support/overview');
      if (res.ok) {
        const json = (await res.json()) as SupportOverviewResponse;
        setData(json);
        if (!selectedId && json.inbox[0]) setSelectedId(json.inbox[0].id);
      }
    } finally {
      setLoading(false);
    }
  }, [adminFetch, selectedId]);

  useEffect(() => {
    load();
  }, [load]);

  const filteredInbox = (data?.inbox || []).filter((t) => {
    if (channelFilter !== 'all' && t.channel !== channelFilter) return false;
    if (statusFilter === 'overdue') return Boolean(t.overdue);
    if (statusFilter !== 'all' && t.status !== statusFilter) return false;
    return true;
  });

  const activeThread = filteredInbox.find((t) => t.id === selectedId) || filteredInbox[0] || null;

  async function handleDraftReply() {
    if (!activeThread) return;
    setBusy(true);
    try {
      const res = await adminFetch('/api/admin/support/draft-reply', {
        method: 'POST',
        body: JSON.stringify({ threadId: activeThread.id }),
      });
      const json = (await res.json().catch(() => ({}))) as { draft?: string; mode?: string; error?: string };
      if (!res.ok || !json.draft) {
        showToast(json.error || 'Could not draft reply.');
        return;
      }
      setReplyText(json.draft);
      showToast(`Draft prepared (${json.mode}). Review before sending.`);
    } finally {
      setBusy(false);
    }
  }

  async function handleSendReply() {
    if (!activeThread || !replyText.trim()) return;
    setBusy(true);
    try {
      const res = await adminFetch(`/api/admin/support/threads/${encodeURIComponent(activeThread.id)}/reply`, {
        method: 'POST',
        body: JSON.stringify({ body: replyText.trim(), sendExternal }),
      });
      const json = (await res.json().catch(() => ({}))) as { deliveryNote?: string; error?: string };
      if (!res.ok) {
        showToast(json.error || 'Reply could not be saved.');
        return;
      }
      setReplyText('');
      showToast(json.deliveryNote || 'Reply saved.');
      load();
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateStatus(status: InboxThread['status']) {
    if (!activeThread) return;
    const res = await adminFetch(`/api/admin/support/threads/${encodeURIComponent(activeThread.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      showToast(`Updated thread status to ${status}.`);
      load();
    }
  }

  async function handleSaveKb() {
    const res = await adminFetch('/api/admin/support/knowledge-base', {
      method: 'POST',
      body: JSON.stringify({
        category: kbCategory,
        title: kbTitle,
        question: kbQuestion,
        answer: kbAnswer,
        keywords: kbKeywords.split(',').map((k) => k.trim()).filter(Boolean),
        active: true,
        requiresReview: false,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok) {
      showToast(json.error || 'Could not save KB article.');
      return;
    }
    setKbTitle('');
    setKbQuestion('');
    setKbAnswer('');
    setKbKeywords('');
    showToast('Knowledge base article saved.');
    load();
  }

  async function handleDeleteKb(id: string) {
    const res = await adminFetch(`/api/admin/support/knowledge-base/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (res.ok) {
      showToast('Knowledge base article deleted.');
      load();
    }
  }

  async function handleLookupCrm() {
    if (!crmQuery.trim()) return;
    const res = await adminFetch(`/api/admin/support/crm/${encodeURIComponent(crmQuery.trim())}`);
    if (res.ok) {
      setCrmResult((await res.json()) as CrmProfile);
    } else {
      showToast('Customer record lookup failed.');
    }
  }

  if (loading && !data) {
    return <div className="p-gutter-lg rounded-lg border border-light-outline-variant bg-light-surface">Loading Support &amp; CRM Hub...</div>;
  }
  if (!data) {
    return <div className="p-gutter-lg rounded-lg border border-light-error bg-light-error-container">Could not load Support &amp; CRM Hub.</div>;
  }

  return (
    <section className="space-y-gutter-md">
      <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-headline text-title-lg text-light-on-surface">Omnichannel Support &amp; CRM Hub</h2>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              {data.analytics.totalEnquiries} enquiries • {data.analytics.unresolvedCount} unresolved • {data.analytics.overdueCount} overdue
            </p>
          </div>
          <button type="button" onClick={load} className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer">
            Refresh Inbox
          </button>
        </div>
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {[
            { id: 'inbox', label: 'Unified Inbox' },
            { id: 'kb', label: 'Knowledge Base' },
            { id: 'crm', label: 'Customer CRM' },
            { id: 'channels', label: 'Channels & Checklists' },
            { id: 'analytics', label: 'Support Analytics' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id as SubTab)}
              className={`shrink-0 px-3 py-1.5 rounded font-label text-label-md cursor-pointer ${
                subTab === t.id ? 'bg-light-primary text-light-on-primary' : 'bg-light-surface-container-low text-light-on-surface-variant'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* UNIFIED INBOX */}
      {subTab === 'inbox' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-md">
          <div className="lg:col-span-5 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
            <div className="flex gap-2">
              <select value={channelFilter} onChange={(e) => setChannelFilter(e.target.value)} className="flex-1 h-9 rounded border border-light-outline-variant px-2 text-xs font-label">
                <option value="all">All Channels</option>
                <option value="live_chat">Live Chat</option>
                <option value="ticket">Tickets</option>
                <option value="email">Email</option>
                <option value="whatsapp">WhatsApp</option>
              </select>
              <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="flex-1 h-9 rounded border border-light-outline-variant px-2 text-xs font-label">
                <option value="all">All Status</option>
                <option value="open">Open</option>
                <option value="escalated">Escalated</option>
                <option value="overdue">Overdue</option>
                <option value="resolved">Resolved</option>
              </select>
            </div>
            <div className="space-y-1.5 max-h-[520px] overflow-y-auto">
              {filteredInbox.length === 0 ? (
                <p className="font-body text-body-sm text-light-on-surface-variant py-4">No conversations match these filters.</p>
              ) : (
                filteredInbox.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedId(t.id)}
                    className={`w-full text-left p-2.5 rounded border cursor-pointer space-y-1 ${
                      activeThread?.id === t.id ? 'border-light-primary bg-light-surface-container-low' : 'border-light-outline-variant'
                    }`}
                  >
                    <div className="flex justify-between gap-2 text-[11px] font-label uppercase">
                      <span>{t.channel} • {t.priority}</span>
                      <span className={t.overdue ? 'text-light-error' : 'text-light-on-surface-variant'}>{t.overdue ? 'OVERDUE' : t.status}</span>
                    </div>
                    <p className="font-title text-title-sm text-light-on-surface truncate">{t.subject}</p>
                    <p className="font-body text-xs text-light-on-surface-variant truncate">
                      {t.customerName} ({t.customerEmailMasked}) {t.orderRef ? `• ${t.orderRef}` : ''}
                    </p>
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="lg:col-span-7 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-3">
            {!activeThread ? (
              <p className="font-body text-body-sm text-light-on-surface-variant">Select a conversation to view history and reply.</p>
            ) : (
              <>
                <div className="flex flex-wrap justify-between gap-2 pb-2 border-b border-light-outline-variant">
                  <div>
                    <h3 className="font-title text-title-md">{activeThread.subject}</h3>
                    <p className="font-mono text-xs text-light-on-surface-variant">
                      {activeThread.ticketRef} • {activeThread.category} • Verified: {activeThread.identityVerified ? 'Yes' : 'No'}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(['open', 'escalated', 'resolved'] as const).map((st) => (
                      <button key={st} type="button" onClick={() => handleUpdateStatus(st)} className="px-2 py-1 rounded border border-light-outline-variant font-label text-xs cursor-pointer">
                        Mark {st}
                      </button>
                    ))}
                  </div>
                </div>
                {activeThread.requiresHumanApproval && (
                  <p className="p-2 rounded bg-warning-container text-on-warning-container font-body text-xs">
                    Sensitive enquiry (refund / compensation / legal / account action) — requires explicit Super Admin approval.
                  </p>
                )}
                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {activeThread.messages.map((m) => (
                    <div key={m.id} className={`p-2.5 rounded border text-sm ${m.senderRole === 'customer' ? 'bg-light-surface-container-low border-light-outline-variant' : 'bg-light-surface border-light-primary'}`}>
                      <div className="flex justify-between text-[11px] font-label text-light-on-surface-variant mb-1">
                        <span>{m.senderName} ({m.senderRole})</span>
                        <span>{m.deliveryStatus} • {new Date(m.timestamp).toLocaleString()}</span>
                      </div>
                      <p className="whitespace-pre-wrap">{m.body}</p>
                    </div>
                  ))}
                </div>
                <div className="space-y-2 pt-2 border-t border-light-outline-variant">
                  <textarea value={replyText} onChange={(e) => setReplyText(e.target.value)} rows={3} placeholder="Write a reply or generate an AI draft from approved Knowledge Base..." className="w-full rounded border border-light-outline-variant p-2 text-sm" />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-xs font-body cursor-pointer">
                      <input type="checkbox" checked={sendExternal} onChange={(e) => setSendExternal(e.target.checked)} />
                      Attempt external channel dispatch (when configured)
                    </label>
                    <div className="flex gap-2">
                      <button type="button" disabled={busy} onClick={handleDraftReply} className="px-3 py-1.5 rounded border border-light-primary text-light-primary font-label text-xs cursor-pointer">
                        AI Draft Reply
                      </button>
                      <button type="button" disabled={busy} onClick={handleSendReply} className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-xs cursor-pointer">
                        Send Reply
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* KNOWLEDGE BASE */}
      {subTab === 'kb' && (
        <div className="space-y-gutter-md">
          <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
            <h3 className="font-title text-title-md">Add Approved Knowledge Base Article</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <select value={kbCategory} onChange={(e) => setKbCategory(e.target.value)} className="h-9 rounded border border-light-outline-variant px-2 text-sm">
                <option value="ordering">Ordering</option>
                <option value="payments">Payments</option>
                <option value="shipping">Shipping</option>
                <option value="digital_downloads">Digital Downloads</option>
                <option value="subscriptions">Subscriptions</option>
                <option value="account_management">Account Management</option>
                <option value="refunds_returns">Refunds &amp; Returns</option>
                <option value="security_privacy">Security &amp; Privacy</option>
              </select>
              <input value={kbKeywords} onChange={(e) => setKbKeywords(e.target.value)} placeholder="Keywords (comma separated)" className="h-9 rounded border border-light-outline-variant px-2 text-sm" />
              <input value={kbTitle} onChange={(e) => setKbTitle(e.target.value)} placeholder="Article title" className="h-9 rounded border border-light-outline-variant px-2 text-sm" />
              <input value={kbQuestion} onChange={(e) => setKbQuestion(e.target.value)} placeholder="Customer question" className="h-9 rounded border border-light-outline-variant px-2 text-sm" />
              <textarea value={kbAnswer} onChange={(e) => setKbAnswer(e.target.value)} rows={2} placeholder="Approved factual answer retrieved by AI..." className="md:col-span-2 rounded border border-light-outline-variant p-2 text-sm" />
            </div>
            <button type="button" onClick={handleSaveKb} className="px-4 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-xs cursor-pointer">
              Save KB Article
            </button>
          </div>
          <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-2">
            <h3 className="font-title text-title-md">Articles ({data.kbArticles.length})</h3>
            {data.kbArticles.map((a) => (
              <div key={a.id} className="p-3 rounded border border-light-outline-variant space-y-1">
                <div className="flex justify-between gap-2">
                  <p className="font-title text-title-sm">{a.title} <span className="text-xs text-light-on-surface-variant">({a.category})</span></p>
                  <button type="button" onClick={() => handleDeleteKb(a.id)} className="text-xs text-light-error cursor-pointer">Delete</button>
                </div>
                <p className="font-body text-xs text-light-on-surface-variant">{a.answer}</p>
                {a.requiresReview && <span className="text-[11px] font-label text-warning">Flagged for periodic review</span>}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* CRM */}
      {subTab === 'crm' && (
        <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-3">
          <h3 className="font-title text-title-md">Customer Relationship Lookup (Support-Scoped)</h3>
          <div className="flex gap-2">
            <input value={crmQuery} onChange={(e) => setCrmQuery(e.target.value)} placeholder="Customer email or UID..." className="flex-1 h-10 rounded border border-light-outline-variant px-3 text-sm" />
            <button type="button" onClick={handleLookupCrm} className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-sm cursor-pointer">Lookup</button>
          </div>
          {crmResult && (
            <div className="p-3 rounded border border-light-outline-variant bg-light-surface-container-low space-y-2 text-sm">
              <p className="font-title text-title-sm">{crmResult.lookupKeyMasked} • {crmResult.openTicketsCount} open tickets</p>
              <p className="text-xs text-light-on-surface-variant">{crmResult.privacyNotice}</p>
              <p className="text-xs">Verified payments: {crmResult.purchases.verifiedPaymentsCount} • Physical orders: {crmResult.purchases.physicalOrdersCount} • Digital: {crmResult.purchases.digitalDeliveriesCount} • Subscriptions: {crmResult.purchases.subscriptionsCount}</p>
              <p className="text-xs">Support conversations: {crmResult.conversations.length} • Legacy tickets: {crmResult.legacyTickets.length}</p>
            </div>
          )}
        </div>
      )}

      {/* CHANNELS & CHECKLISTS */}
      {subTab === 'channels' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
          <div className="p-4 rounded-lg border border-light-outline-variant bg-light-surface space-y-1">
            <p className="font-title text-title-sm">Website Live Chat — {data.channels.liveChat.status}</p>
            <p className="text-xs text-light-on-surface-variant">{data.channels.liveChat.detail}</p>
          </div>
          <div className="p-4 rounded-lg border border-light-outline-variant bg-light-surface space-y-1">
            <p className="font-title text-title-sm">Support Tickets — {data.channels.tickets.status}</p>
            <p className="text-xs text-light-on-surface-variant">{data.channels.tickets.detail}</p>
          </div>
          <div className="p-4 rounded-lg border border-light-outline-variant bg-light-surface space-y-2">
            <p className="font-title text-title-sm">Email Support — {data.channels.email.status}</p>
            <p className="text-xs text-light-on-surface-variant">{data.channels.email.detail}</p>
            <ul className="text-xs space-y-1">
              {data.channels.email.checklist.map((c) => <li key={c.item}>{c.done ? '[OK]' : '[PENDING]'} {c.item}</li>)}
            </ul>
          </div>
          <div className="p-4 rounded-lg border border-light-outline-variant bg-light-surface space-y-2">
            <p className="font-title text-title-sm">WhatsApp Business API — {data.channels.whatsapp.status}</p>
            <p className="text-xs text-light-on-surface-variant">{data.channels.whatsapp.note}</p>
            <ul className="text-xs space-y-1">
              {data.channels.whatsapp.checklist.map((c) => <li key={c.item}>{c.done ? '[OK]' : '[PENDING]'} {c.item}</li>)}
            </ul>
          </div>
        </div>
      )}

      {/* ANALYTICS */}
      {subTab === 'analytics' && (
        <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md space-y-3">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
            <div className="p-3 rounded border border-light-outline-variant"><span className="text-xs block text-light-on-surface-variant">Total Enquiries</span><span className="font-headline text-headline-sm tabular-nums">{data.analytics.totalEnquiries}</span></div>
            <div className="p-3 rounded border border-light-outline-variant"><span className="text-xs block text-light-on-surface-variant">Unresolved / Overdue</span><span className="font-headline text-headline-sm tabular-nums">{data.analytics.unresolvedCount} / {data.analytics.overdueCount}</span></div>
            <div className="p-3 rounded border border-light-outline-variant"><span className="text-xs block text-light-on-surface-variant">Escalation Rate</span><span className="font-headline text-headline-sm tabular-nums">{data.analytics.escalationRatePct}%</span></div>
            <div className="p-3 rounded border border-light-outline-variant"><span className="text-xs block text-light-on-surface-variant">CSAT Average</span><span className="font-headline text-headline-sm tabular-nums">{data.analytics.csatAverage ?? 'N/A'}</span></div>
          </div>
          <p className="text-xs text-light-on-surface-variant">
            Avg First Response: {data.analytics.avgFirstResponseMin !== null ? `${data.analytics.avgFirstResponseMin} min` : 'Unavailable'} • Avg Resolution: {data.analytics.avgResolutionMin !== null ? `${data.analytics.avgResolutionMin} min` : 'Unavailable'}
          </p>
          {data.analytics.incompleteDatasetNotes.length > 0 && (
            <ul className="list-disc pl-5 text-xs text-light-on-surface-variant">
              {data.analytics.incompleteDatasetNotes.map((n) => <li key={n}>{n}</li>)}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
