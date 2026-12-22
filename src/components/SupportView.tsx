import { useCallback, useEffect, useMemo, useState } from 'react';
import { FAQ_ITEMS } from '../data/catalog';
import type {
  FaqItem,
  SupportTicketCategory,
  SupportTicketPriority,
  TicketRecord,
} from '../data/catalog';
import { useStore } from '../context/StoreContext';
import { MarketplaceHeader } from './MarketplaceHeader';

interface LiveMessage {
  role: 'user' | 'agent';
  text: string;
  escalationSuggested?: boolean;
  complaintAcknowledged?: boolean;
  categoryDetected?: SupportTicketCategory;
  linkedTicketRef?: string | null;
  orderRef?: string;
}

const CATEGORY_LABELS: { id: SupportTicketCategory; label: string }[] = [
  { id: 'order_shipping', label: 'Order & Shipping' },
  { id: 'payment_billing', label: 'Payment & Billing' },
  { id: 'digital_delivery', label: 'Digital Downloads' },
  { id: 'subscription', label: 'Subscriptions' },
  { id: 'product_quality', label: 'Product Quality / Damage' },
  { id: 'complaint_escalation', label: 'Formal Complaint / Escalation' },
  { id: 'general', label: 'General Inquiry' },
];

const WELCOME_MSG: LiveMessage = {
  role: 'agent',
  text: 'Welcome to OGS Market Customer Care AI. Ask about products, subscriptions (Canva Pro, CapCut Pro, Netflix), digital downloads, shipping, or payment status. When signed in, I can retrieve your verified order, tracking, download, and subscription records directly.',
};

function getOrCreateGuestSessionId(): string {
  try {
    const existing = localStorage.getItem('ogs_support_session_id');
    if (existing && existing.length >= 8) return existing;
    const created = `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    localStorage.setItem('ogs_support_session_id', created);
    return created;
  } catch {
    return 'guest-default';
  }
}

export function SupportView() {
  const {
    orders,
    tickets,
    createTicket,
    escalateTicket,
    loadTicketMessages,
    replyToTicket,
    user,
    authReady,
    getIdToken,
    navigate,
    showToast,
  } = useStore();

  const [faqQuery, setFaqQuery] = useState('');
  const [faqCategory, setFaqCategory] = useState<'All' | FaqItem['category']>('All');
  const [openFaqId, setOpenFaqId] = useState<string | null>(FAQ_ITEMS[0]?.id || null);

  // Live Chat state (/api/support/chat & /api/support/history)
  const [guestSessionId] = useState<string>(() => getOrCreateGuestSessionId());
  const [chatInput, setChatInput] = useState('');
  const [chatOrderRef, setChatOrderRef] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [recordCounts, setRecordCounts] = useState<{
    payments: number;
    physicalOrders: number;
    digitalItems: number;
    subscriptions: number;
    tickets: number;
  } | null>(null);
  const [chatMessages, setChatMessages] = useState<LiveMessage[]>([WELCOME_MSG]);

  // Ticket submission
  const [ticketSubject, setTicketSubject] = useState('');
  const [ticketCategory, setTicketCategory] = useState<SupportTicketCategory>('general');
  const [ticketPriority, setTicketPriority] = useState<SupportTicketPriority>('medium');
  const [ticketOrderRef, setTicketOrderRef] = useState('');
  const [ticketEscalate, setTicketEscalate] = useState(false);
  const [ticketMessage, setTicketMessage] = useState('');
  const [ticketSource, setTicketSource] = useState<'manual' | 'ai_support'>('manual');
  const [submittingTicket, setSubmittingTicket] = useState(false);
  const [quickEscalatingIdx, setQuickEscalatingIdx] = useState<number | null>(null);

  // Ticket thread drawer
  const [activeTicketId, setActiveTicketId] = useState<string | null>(
    tickets[0]?.id || null,
  );
  const [replyInput, setReplyInput] = useState('');
  const [sendingReply, setSendingReply] = useState(false);
  const [escalatingActive, setEscalatingActive] = useState(false);

  // Phase 25: Live Knowledge Base, Offline Message & CSAT Rating
  const [kbArticles, setKbArticles] = useState<Array<{ id: string; category: string; title: string; question: string; answer: string }>>([]);
  const [offlineName, setOfflineName] = useState('');
  const [offlineEmail, setOfflineEmail] = useState('');
  const [offlineMsg, setOfflineMsg] = useState('');
  const [offlineBusy, setOfflineBusy] = useState(false);
  const [offlineRef, setOfflineRef] = useState<string | null>(null);
  const [csatRating, setCsatRating] = useState(5);
  const [csatComment, setCsatComment] = useState('');
  const [csatBusy, setCsatBusy] = useState(false);

  useEffect(() => {
    fetch('/api/support/knowledge-base')
      .then((r) => (r.ok ? r.json() : { articles: [] }))
      .then((d: { articles?: Array<{ id: string; category: string; title: string; question: string; answer: string }> }) => {
        if (Array.isArray(d.articles)) setKbArticles(d.articles);
      })
      .catch(() => undefined);
  }, []);

  async function handleSendOfflineMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!offlineMsg.trim() || offlineBusy) return;
    setOfflineBusy(true);
    try {
      const token = user ? await getIdToken() : null;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch('/api/support/offline-message', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: offlineName.trim() || undefined,
          email: offlineEmail.trim() || undefined,
          subject: 'Offline Support Enquiry',
          message: offlineMsg.trim(),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; ticketRef?: string; error?: string };
      if (!res.ok || !json.ok) {
        showToast(json.error || 'Could not submit offline message.');
        return;
      }
      setOfflineRef(json.ticketRef || 'LOGGED');
      setOfflineMsg('');
      showToast(`Message received. Reference: ${json.ticketRef}`);
    } finally {
      setOfflineBusy(false);
    }
  }

  async function handleSubmitCsat(ticketRef: string) {
    if (!user || csatBusy) return;
    setCsatBusy(true);
    try {
      const token = await getIdToken();
      if (!token) return;
      const res = await fetch('/api/support/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ticketRef, rating: csatRating, comment: csatComment.trim() }),
      });
      if (res.ok) {
        setCsatComment('');
        showToast('Thank you for rating our support!');
      } else {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(j.error || 'Could not submit rating.');
      }
    } finally {
      setCsatBusy(false);
    }
  }

  const loadPersistedHistory = useCallback(async () => {
    if (!authReady) return;
    setHistoryLoading(true);
    try {
      const token = user ? await getIdToken() : null;
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(
        `/api/support/history?sessionId=${encodeURIComponent(guestSessionId)}`,
        { headers },
      );
      if (!res.ok) return;
      const data = (await res.json()) as {
        messages?: {
          role: 'user' | 'agent';
          text: string;
          escalationSuggested?: boolean;
          complaintAcknowledged?: boolean;
          categoryDetected?: SupportTicketCategory;
          linkedTicketRef?: string;
          orderRef?: string;
        }[];
      };
      if (Array.isArray(data.messages) && data.messages.length > 0) {
        setChatMessages([
          WELCOME_MSG,
          ...data.messages.map((m) => ({
            role: m.role,
            text: m.text,
            escalationSuggested: m.escalationSuggested,
            complaintAcknowledged: m.complaintAcknowledged,
            categoryDetected: m.categoryDetected,
            linkedTicketRef: m.linkedTicketRef,
            orderRef: m.orderRef,
          })),
        ]);
      } else {
        setChatMessages([WELCOME_MSG]);
      }
    } catch {
      // Keep default welcome message on network error
    } finally {
      setHistoryLoading(false);
    }
  }, [authReady, user, getIdToken, guestSessionId]);

  useEffect(() => {
    loadPersistedHistory();
  }, [loadPersistedHistory]);

  const filteredFaqs = useMemo(() => {
    const q = faqQuery.trim().toLowerCase();
    return FAQ_ITEMS.filter((item) => {
      if (faqCategory !== 'All' && item.category !== faqCategory) return false;
      if (!q) return true;
      return `${item.question} ${item.answer} ${item.category}`.toLowerCase().includes(q);
    });
  }, [faqQuery, faqCategory]);

  const activeTicket: TicketRecord | null = useMemo(
    () => tickets.find((t) => t.id === activeTicketId) || tickets[0] || null,
    [tickets, activeTicketId],
  );

  async function handleClearChatHistory() {
    const token = user ? await getIdToken() : null;
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    await fetch(`/api/support/history?sessionId=${encodeURIComponent(guestSessionId)}`, {
      method: 'DELETE',
      headers,
    }).catch(() => undefined);
    setChatMessages([WELCOME_MSG]);
    setRecordCounts(null);
    showToast('Support chat history cleared');
  }

  async function sendSupportPrompt(promptText: string) {
    const prompt = promptText.trim();
    if (!prompt || chatLoading) return;

    const historySnapshot = chatMessages.slice(-6).map((m) => ({
      role: m.role,
      text: m.text,
    }));

    const matchedOrder =
      user && chatOrderRef.trim()
        ? orders.find(
            (o) => o.orderRef.toLowerCase() === chatOrderRef.trim().toLowerCase(),
          )
        : undefined;

    setChatMessages((prev) => [...prev, { role: 'user', text: prompt }]);
    setChatInput('');
    setChatLoading(true);
    try {
      const token = user ? await getIdToken() : null;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const res = await fetch('/api/support/chat', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          message: prompt,
          sessionId: guestSessionId,
          orderRef: chatOrderRef.trim() || undefined,
          orderContext: matchedOrder
            ? {
                orderRef: matchedOrder.orderRef,
                status: matchedOrder.status,
                shippingMethod: `${matchedOrder.countryCode} (${matchedOrder.divisions.join(' + ')})`,
                trackingNumber: matchedOrder.trackingNumber,
                dateLabel: matchedOrder.dateLabel,
                divisions: matchedOrder.divisions,
              }
            : undefined,
          history: historySnapshot,
        }),
      });
      const data = (await res.json()) as {
        reply?: string;
        error?: string;
        escalationSuggested?: boolean;
        complaintAcknowledged?: boolean;
        classification?: {
          category: SupportTicketCategory;
          priority: SupportTicketPriority;
          isComplaint: boolean;
          shouldEscalate: boolean;
        };
        customerRecordCounts?: {
          payments: number;
          physicalOrders: number;
          digitalItems: number;
          subscriptions: number;
          tickets: number;
        } | null;
      };
      if (data.customerRecordCounts) {
        setRecordCounts(data.customerRecordCounts);
      }
      setChatMessages((prev) => [
        ...prev,
        {
          role: 'agent',
          text:
            data.reply ||
            data.error ||
            'Please open a support ticket below so our human support team can assist you.',
          escalationSuggested: Boolean(data.escalationSuggested || data.classification?.shouldEscalate || !res.ok),
          complaintAcknowledged: Boolean(data.complaintAcknowledged || data.classification?.isComplaint),
          categoryDetected: data.classification?.category,
          orderRef: chatOrderRef.trim() || undefined,
        },
      ]);
    } catch {
      setChatMessages((prev) => [
        ...prev,
        {
          role: 'agent',
          text: 'Network error reaching live chat. You can open a support ticket below or email support@ogsmarket.com.',
          escalationSuggested: true,
        },
      ]);
    } finally {
      setChatLoading(false);
    }
  }

  async function handleLiveChatSubmit(e: React.FormEvent) {
    e.preventDefault();
    await sendSupportPrompt(chatInput);
  }

  async function handleOneClickCreateAndEscalate(msgIndex: number, agentMsg: LiveMessage) {
    const precedingUserMsg = [...chatMessages.slice(0, msgIndex)]
      .reverse()
      .find((m) => m.role === 'user')?.text;
    const category = agentMsg.categoryDetected || 'complaint_escalation';
    const orderRef = agentMsg.orderRef || chatOrderRef.trim() || undefined;
    const subject = `${orderRef ? `[${orderRef}] ` : ''}${
      precedingUserMsg ? precedingUserMsg.slice(0, 80) : 'Customer Support Escalation'
    }`;
    const body = [
      precedingUserMsg ? `Customer concern: ${precedingUserMsg}` : '',
      `AI Support acknowledgement: ${agentMsg.text.slice(0, 320)}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    if (!user || !user.emailVerified) {
      setTicketSubject(subject);
      setTicketCategory(category);
      setTicketPriority('high');
      setTicketOrderRef(orderRef || '');
      setTicketEscalate(true);
      setTicketMessage(body);
      setTicketSource('ai_support');
      showToast('Please sign in to submit and track your escalated ticket.');
      document.getElementById('support-tkt-subj')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    setQuickEscalatingIdx(msgIndex);
    try {
      const createdRef = await createTicket(subject, body, {
        category,
        priority: category === 'complaint_escalation' || agentMsg.complaintAcknowledged ? 'high' : 'medium',
        escalated: true,
        orderRef,
        source: 'ai_support',
      });
      if (createdRef) {
        setActiveTicketId(createdRef);
        setChatMessages((prev) =>
          prev.map((m, i) => (i === msgIndex ? { ...m, linkedTicketRef: createdRef } : m)),
        );
      }
    } finally {
      setQuickEscalatingIdx(null);
    }
  }

  function handlePrefillTicketFromChat(agentMsg: LiveMessage) {
    const lastUserMessage = [...chatMessages]
      .reverse()
      .find((m) => m.role === 'user')?.text;
    const refPart = chatOrderRef.trim() ? ` (${chatOrderRef.trim()})` : '';
    setTicketSubject(`Support Escalation${refPart}`);
    setTicketCategory(agentMsg.categoryDetected || 'complaint_escalation');
    setTicketPriority(agentMsg.complaintAcknowledged ? 'high' : 'medium');
    setTicketOrderRef(chatOrderRef.trim());
    setTicketEscalate(Boolean(agentMsg.escalationSuggested));
    setTicketSource('ai_support');
    setTicketMessage(
      [
        lastUserMessage ? `Customer summary: ${lastUserMessage}` : '',
        agentMsg.text ? `AI Support note: ${agentMsg.text.slice(0, 260)}` : '',
        'Please review and follow up with our team.',
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
    document.getElementById('support-tkt-subj')?.focus();
    document
      .getElementById('support-tkt-subj')
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  async function handleTicketCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!ticketSubject.trim() || !ticketMessage.trim() || submittingTicket) return;
    setSubmittingTicket(true);
    try {
      const createdRef = await createTicket(ticketSubject, ticketMessage, {
        category: ticketCategory,
        priority: ticketPriority,
        escalated: ticketEscalate,
        orderRef: ticketOrderRef.trim() || undefined,
        source: ticketSource,
      });
      if (createdRef) {
        setActiveTicketId(createdRef);
        setTicketSubject('');
        setTicketMessage('');
        setTicketOrderRef('');
        setTicketEscalate(false);
        setTicketSource('manual');
      }
    } finally {
      setSubmittingTicket(false);
    }
  }

  async function handleEscalateActiveTicket() {
    if (!activeTicket || activeTicket.escalated || escalatingActive) return;
    setEscalatingActive(true);
    try {
      await escalateTicket(
        activeTicket.id,
        'Customer requested urgent Super Administrator escalation from Support Portal.',
      );
    } finally {
      setEscalatingActive(false);
    }
  }

  async function handleReplySubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!activeTicket || !replyInput.trim() || sendingReply) return;
    setSendingReply(true);
    try {
      await replyToTicket(activeTicket.id, replyInput, false);
      setReplyInput('');
    } finally {
      setSendingReply(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-light-surface pb-16">
      {/* Unified Marketplace Header & Search */}
      <MarketplaceHeader showSearch={true} />

      <main className="flex-1 max-w-[1360px] w-full mx-auto px-gutter-md lg:px-gutter-xl py-gutter-lg space-y-section">
        {/* Hero Banner */}
        <section className="rounded-xl border border-light-outline-variant bg-light-surface-container-low p-gutter-lg lg:p-gutter-xl flex flex-col lg:flex-row items-start lg:items-center justify-between gap-gutter-lg">
          <div className="max-w-2xl space-y-2">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-light-surface-container text-light-primary font-label text-label-md">
              <span className="material-symbols-outlined text-body-md" aria-hidden="true">
                support_agent
              </span>
              24/7 AI &amp; Human Customer Care
            </span>
            <h1 className="font-headline text-headline-lg text-light-on-surface">
              How can OGS Market help you today?
            </h1>
            <p className="font-body text-body-md text-light-on-surface-variant">
              Chat with our AI support specialist backed by your verified order, download, and subscription records, or open and escalate a categorised ticket to our administrator team.
            </p>
          </div>

          {/* Direct Contact Entry Points */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md w-full lg:w-auto">
            <a
              href="https://wa.me/447700900421?text=Hello%20OGS%20Market%20Support%2C%20I%20need%20help%20with%20an%20order."
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-3 px-gutter-md py-3 rounded-lg border border-light-outline-variant bg-light-surface hover:border-light-primary transition-colors"
            >
              <span className="w-10 h-10 rounded-full bg-success-container text-on-success-container flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                  chat
                </span>
              </span>
              <div>
                <p className="font-title text-title-md text-light-on-surface">WhatsApp Support</p>
                <p className="font-body text-body-sm text-light-on-surface-variant">External WhatsApp chat</p>
              </div>
            </a>

            <a
              href="mailto:support@ogsmarket.com?subject=OGS%20Market%20Customer%20Support"
              className="flex items-center gap-3 px-gutter-md py-3 rounded-lg border border-light-outline-variant bg-light-surface hover:border-light-primary transition-colors"
            >
              <span className="w-10 h-10 rounded-full bg-light-surface-container text-light-primary flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                  mail
                </span>
              </span>
              <div>
                <p className="font-title text-title-md text-light-on-surface">Email Support</p>
                <p className="font-body text-body-sm text-light-on-surface-variant">support@ogsmarket.com</p>
              </div>
            </a>
          </div>
        </section>

        {/* FAQs & Live Chat */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-start">
          {/* Searchable FAQs */}
          <div className="lg:col-span-6 space-y-gutter-md">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-headline text-headline-md text-light-on-surface">
                Frequently Asked Questions
              </h2>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="search"
                value={faqQuery}
                onChange={(e) => setFaqQuery(e.target.value)}
                aria-label="Search FAQs"
                placeholder="Search delivery, digital files, refunds, subscriptions..."
                className="flex-1 rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md focus:border-light-primary focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              {(['All', 'Shipping', 'Digital', 'Subscriptions', 'Refunds', 'Payments'] as const).map(
                (cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setFaqCategory(cat)}
                    className={`px-3 py-1 rounded-full border font-label text-label-sm cursor-pointer ${
                      faqCategory === cat
                        ? 'border-light-primary bg-light-surface-container text-light-primary'
                        : 'border-light-outline-variant text-light-on-surface-variant'
                    }`}
                  >
                    {cat}
                  </button>
                ),
              )}
            </div>

            <div className="divide-y divide-light-outline-variant rounded-lg border border-light-outline-variant bg-light-surface">
              {filteredFaqs.length === 0 ? (
                <p className="p-gutter-lg font-body text-body-md text-light-on-surface-variant">
                  No FAQ articles match your query. Try the Live Chat or open a support ticket.
                </p>
              ) : (
                filteredFaqs.map((faq) => {
                  const isOpen = openFaqId === faq.id;
                  return (
                    <div key={faq.id}>
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={() => setOpenFaqId(isOpen ? null : faq.id)}
                        className="w-full px-gutter-md py-4 flex items-center justify-between gap-4 text-left hover:bg-light-surface-container-low cursor-pointer"
                      >
                        <div>
                          <span className="font-label text-label-sm text-light-primary uppercase block">
                            {faq.category}
                          </span>
                          <span className="font-title text-title-md text-light-on-surface">
                            {faq.question}
                          </span>
                        </div>
                        <span className="material-symbols-outlined text-title-md text-light-on-surface-variant shrink-0" aria-hidden="true">
                          {isOpen ? 'expand_less' : 'expand_more'}
                        </span>
                      </button>
                      {isOpen && (
                        <div className="px-gutter-md pb-4 font-body text-body-md text-light-on-surface-variant">
                          {faq.answer}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Interactive Live Chat Desk */}
          <div className="lg:col-span-6 rounded-xl border border-light-outline-variant bg-light-surface overflow-hidden flex flex-col">
            <div className="bg-light-primary text-light-on-primary px-gutter-md py-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-title-lg" aria-hidden="true">
                  support_agent
                </span>
                <div>
                  <h2 className="font-title text-title-md">OGS Customer Support Assistant</h2>
                  <p className="font-body text-body-sm text-light-on-primary-container">
                    {user
                      ? 'Verified Account Record Lookup Active'
                      : 'Guest Policy Mode • Sign in for personal order & download lookup'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {!user && (
                  <button
                    type="button"
                    onClick={() => navigate('auth')}
                    className="px-2.5 py-1 rounded bg-light-surface text-light-primary font-label text-label-sm cursor-pointer"
                  >
                    Sign In
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleClearChatHistory}
                  className="px-2.5 py-1 rounded border border-white/30 text-light-on-primary hover:bg-white/10 font-label text-label-sm cursor-pointer"
                >
                  New Chat
                </button>
              </div>
            </div>

            {/* Verified Records & Order Reference Bar */}
            <div className="px-gutter-md py-2 border-b border-light-outline-variant bg-light-surface-container-low space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="support-chat-order-ref" className="font-label text-label-sm text-light-on-surface-variant shrink-0">
                  Order / Tx Ref:
                </label>
                {user && orders.length > 0 ? (
                  <select
                    id="support-chat-order-ref"
                    value={chatOrderRef}
                    onChange={(e) => setChatOrderRef(e.target.value)}
                    className="flex-1 min-w-[170px] rounded border border-light-outline-variant bg-light-surface px-2.5 py-1 font-mono text-mono-sm text-light-on-surface focus:border-light-primary focus:outline-none"
                  >
                    <option value="">General question (auto-retrieve my account records)</option>
                    {orders.map((ord) => (
                      <option key={ord.id} value={ord.orderRef}>
                        {ord.orderRef} • {ord.status.replace('_', ' ')}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="support-chat-order-ref"
                    type="text"
                    value={chatOrderRef}
                    onChange={(e) => setChatOrderRef(e.target.value)}
                    placeholder="e.g. OGS-2026-84921"
                    className="flex-1 min-w-[170px] rounded border border-light-outline-variant bg-light-surface px-2.5 py-1 font-mono text-mono-sm text-light-on-surface focus:border-light-primary focus:outline-none"
                  />
                )}
              </div>
              {recordCounts && (
                <p className="font-label text-label-sm text-light-primary">
                  Verified records retrieved: {recordCounts.payments} payments • {recordCounts.physicalOrders} shipments • {recordCounts.digitalItems} digital items • {recordCounts.subscriptions} subscriptions • {recordCounts.tickets} tickets
                </p>
              )}
            </div>

            <div className="p-gutter-md space-y-3 h-80 overflow-y-auto bg-light-surface-container-low">
              {historyLoading ? (
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Loading conversation history...
                </p>
              ) : (
                chatMessages.map((m, idx) => (
                  <div
                    key={idx}
                    className={`rounded-lg p-3 font-body text-body-sm space-y-2 ${
                      m.role === 'user'
                        ? 'bg-light-primary text-light-on-primary ml-8'
                        : 'bg-light-surface border border-light-outline-variant text-light-on-surface mr-6'
                    }`}
                  >
                    {m.role === 'agent' && (m.complaintAcknowledged || m.categoryDetected) && (
                      <div className="flex flex-wrap items-center gap-1.5 pb-1">
                        {m.categoryDetected && (
                          <span className="px-2 py-0.5 rounded bg-light-surface-container text-light-primary font-label text-label-sm">
                            {CATEGORY_LABELS.find((c) => c.id === m.categoryDetected)?.label || m.categoryDetected}
                          </span>
                        )}
                        {m.complaintAcknowledged && (
                          <span className="px-2 py-0.5 rounded bg-warning-container text-on-warning-container font-label text-label-sm">
                            Complaint Acknowledged
                          </span>
                        )}
                        {m.linkedTicketRef && (
                          <span className="px-2 py-0.5 rounded bg-success-container text-on-success-container font-mono text-mono-sm">
                            Escalated: {m.linkedTicketRef}
                          </span>
                        )}
                      </div>
                    )}
                    <p className="whitespace-pre-wrap">{m.text}</p>
                    {m.role === 'agent' && (m.escalationSuggested || m.complaintAcknowledged) && !m.linkedTicketRef && (
                      <div className="pt-2 border-t border-light-outline-variant flex flex-wrap items-center justify-between gap-2">
                        <span className="font-label text-label-sm text-light-on-surface-variant">
                          Want admin attention?
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            disabled={quickEscalatingIdx === idx}
                            onClick={() => handleOneClickCreateAndEscalate(idx, m)}
                            className="px-2.5 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
                          >
                            {quickEscalatingIdx === idx ? 'Escalating...' : 'Create & Escalate Ticket'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handlePrefillTicketFromChat(m)}
                            className="px-2.5 py-1 rounded border border-light-primary text-light-primary hover:bg-light-surface-container font-label text-label-sm cursor-pointer"
                          >
                            Edit Form Below
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))
              )}
              {chatLoading && (
                <div className="rounded-lg bg-light-surface border border-light-outline-variant p-3 font-body text-body-sm text-light-on-surface-variant mr-8">
                  Reviewing your records and preparing response...
                </div>
              )}
            </div>

            {/* Quick Support Topics */}
            <div className="px-gutter-md py-2 border-t border-light-outline-variant bg-light-surface flex flex-wrap gap-1.5">
              {[
                { label: 'Check My Orders & Tracking', prompt: 'Check the status and tracking of my recent orders and shipments.' },
                { label: 'Digital Downloads', prompt: 'How are my digital product downloads and signed links working right now?' },
                { label: 'Subscriptions Status', prompt: 'Check the status and expiration of my Canva Pro, CapCut Pro, or Netflix subscriptions.' },
                { label: 'Report Complaint / Refund', prompt: 'I want to file a formal complaint about a damaged or failed order and request admin review.' },
              ].map((quick) => (
                <button
                  key={quick.label}
                  type="button"
                  disabled={chatLoading}
                  onClick={() => sendSupportPrompt(quick.prompt)}
                  className="px-2 py-1 rounded border border-light-outline-variant bg-light-surface-container-low hover:border-light-primary font-label text-label-sm text-light-on-surface cursor-pointer disabled:opacity-50"
                >
                  {quick.label}
                </button>
              ))}
            </div>

            <form
              onSubmit={handleLiveChatSubmit}
              className="p-gutter-sm border-t border-light-outline-variant bg-light-surface flex items-center gap-2"
            >
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                aria-label="Ask OGS Customer Support Assistant"
                placeholder="Ask about your order, tracking, digital file, subscription, or complaint..."
                className="flex-1 rounded border border-light-outline-variant bg-light-surface-container-low px-3 py-2 font-body text-body-sm focus:border-light-primary focus:outline-none"
              />
              <button
                type="submit"
                disabled={chatLoading}
                className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container disabled:opacity-50 cursor-pointer"
              >
                Send
              </button>
            </form>
          </div>
        </section>

        {/* Submit Categorised Ticket & Ticket Conversation History */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl pt-gutter-lg border-t border-light-outline-variant items-start">
          {/* Open New Categorised Ticket */}
          <form
            onSubmit={handleTicketCreate}
            className="lg:col-span-5 rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-lg space-y-gutter-md"
          >
            <div>
              <h2 className="font-headline text-headline-sm text-light-on-surface">
                Submit &amp; Categorise Support Ticket
              </h2>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Tickets are categorised automatically and can be escalated directly to the OGS Super Administrator.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="support-tkt-cat" className="block font-label text-label-md text-light-on-surface mb-1">
                  Category
                </label>
                <select
                  id="support-tkt-cat"
                  value={ticketCategory}
                  onChange={(e) => setTicketCategory(e.target.value as SupportTicketCategory)}
                  className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                >
                  {CATEGORY_LABELS.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="support-tkt-prio" className="block font-label text-label-md text-light-on-surface mb-1">
                  Priority
                </label>
                <select
                  id="support-tkt-prio"
                  value={ticketPriority}
                  onChange={(e) => setTicketPriority(e.target.value as SupportTicketPriority)}
                  className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High (Complaint)</option>
                  <option value="urgent">Urgent (Escalation)</option>
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="support-tkt-ref" className="block font-label text-label-md text-light-on-surface mb-1">
                Order / Tx Reference (optional)
              </label>
              <input
                id="support-tkt-ref"
                type="text"
                value={ticketOrderRef}
                onChange={(e) => setTicketOrderRef(e.target.value)}
                placeholder="e.g., OGS-2026-84921"
                className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-mono text-mono-sm"
              />
            </div>
            <div>
              <label htmlFor="support-tkt-subj" className="block font-label text-label-md text-light-on-surface mb-1">
                Subject
              </label>
              <input
                id="support-tkt-subj"
                type="text"
                required
                value={ticketSubject}
                onChange={(e) => setTicketSubject(e.target.value)}
                placeholder="e.g., DHL tracking update or billing complaint"
                className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md"
              />
            </div>
            <div>
              <label htmlFor="support-tkt-msg" className="block font-label text-label-md text-light-on-surface mb-1">
                Message
              </label>
              <textarea
                id="support-tkt-msg"
                rows={4}
                required
                value={ticketMessage}
                onChange={(e) => setTicketMessage(e.target.value)}
                placeholder="Describe your question or issue in detail..."
                className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md"
              />
            </div>
            <label className="flex items-center gap-2 font-body text-body-sm text-light-on-surface cursor-pointer">
              <input
                type="checkbox"
                checked={ticketEscalate}
                onChange={(e) => setTicketEscalate(e.target.checked)}
                className="rounded border-light-outline-variant"
              />
              Escalate complicated complaint directly to Administrator Notification Centre
            </label>
            <button
              type="submit"
              disabled={submittingTicket}
              className="w-full py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container disabled:opacity-50 cursor-pointer"
            >
              {submittingTicket
                ? 'Opening Ticket...'
                : ticketEscalate
                  ? 'Submit & Escalate Ticket'
                  : 'Create Support Ticket'}
            </button>
          </form>

          {/* Ticket List & Thread History */}
          <div className="lg:col-span-7 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-headline text-headline-sm text-light-on-surface">
                Your Support Tickets &amp; Conversation History ({tickets.length})
              </h2>
            </div>

            <div className="flex flex-wrap gap-2">
              {tickets.map((t) => {
                const selected = activeTicket?.id === t.id;
                const badgeCls =
                  t.status === 'resolved'
                    ? 'bg-success-container text-on-success-container'
                    : t.status === 'agent_replied'
                      ? 'bg-light-surface-container text-light-primary'
                      : 'bg-warning-container text-on-warning-container';
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setActiveTicketId(t.id);
                      loadTicketMessages(t.id);
                    }}
                    className={`px-3 py-2 rounded-md border text-left cursor-pointer ${
                      selected
                        ? 'border-light-primary bg-light-surface-container-low'
                        : 'border-light-outline-variant bg-light-surface hover:bg-light-surface-container-low'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-mono-sm text-light-primary">{t.ticketRef}</span>
                      <span className={`px-2 py-0.5 rounded-full font-label text-label-sm ${badgeCls}`}>
                        {t.status.replace('_', ' ')}
                      </span>
                      {t.escalated && (
                        <span className="px-2 py-0.5 rounded-full bg-light-error-container text-light-on-error-container font-label text-label-sm">
                          Escalated
                        </span>
                      )}
                    </div>
                    <p className="font-label text-label-md text-light-on-surface truncate max-w-[240px]">
                      {t.subject}
                    </p>
                  </button>
                );
              })}
            </div>

            {activeTicket ? (
              <div className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-md space-y-gutter-md">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-light-outline-variant pb-2">
                  <div>
                    <h3 className="font-title text-title-md text-light-on-surface">
                      {activeTicket.subject}
                    </h3>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      {activeTicket.ticketRef}
                      {activeTicket.category ? ` • ${CATEGORY_LABELS.find((c) => c.id === activeTicket.category)?.label || activeTicket.category}` : ''}
                      {activeTicket.priority ? ` • ${activeTicket.priority.toUpperCase()}` : ''}
                      {activeTicket.orderRef ? ` • Order ${activeTicket.orderRef}` : ''}
                      {` • ${activeTicket.updatedLabel}`}
                    </p>
                  </div>
                  {activeTicket.status !== 'resolved' && !activeTicket.escalated && (
                    <button
                      type="button"
                      disabled={escalatingActive}
                      onClick={handleEscalateActiveTicket}
                      className="px-3 py-1 rounded border border-light-primary text-light-primary hover:bg-light-surface font-label text-label-sm cursor-pointer disabled:opacity-50"
                    >
                      {escalatingActive ? 'Escalating...' : 'Escalate to Admin'}
                    </button>
                  )}
                </div>

                <div className="space-y-2.5 max-h-64 overflow-y-auto">
                  {(activeTicket.messages && activeTicket.messages.length > 0
                    ? activeTicket.messages
                    : [
                        {
                          id: 'initial',
                          senderUid: activeTicket.userId,
                          senderName: user?.displayName || 'Customer',
                          senderRole: 'customer' as const,
                          body: activeTicket.message,
                          dateLabel: activeTicket.updatedLabel,
                        },
                      ]
                  ).map((m) => (
                    <div
                      key={m.id}
                      className={`p-3 rounded-md border ${
                        m.senderRole === 'admin'
                          ? 'bg-light-surface border-light-primary/30 mr-6'
                          : 'bg-light-surface border-light-outline-variant ml-6'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="font-label text-label-sm text-light-primary">
                          {m.senderName}
                        </span>
                        <span className="font-body text-body-sm text-light-on-surface-variant">
                          {m.dateLabel}
                        </span>
                      </div>
                      <p className="font-body text-body-sm text-light-on-surface">{m.body}</p>
                    </div>
                  ))}
                </div>

                <form onSubmit={handleReplySubmit} className="flex items-center gap-2 pt-2">
                  <input
                    type="text"
                    required
                    value={replyInput}
                    onChange={(e) => setReplyInput(e.target.value)}
                    placeholder="Reply to this support ticket..."
                    className="flex-1 rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm"
                  />
                  <button
                    type="submit"
                    disabled={sendingReply}
                    className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container disabled:opacity-50 cursor-pointer"
                  >
                    {sendingReply ? 'Sending...' : 'Reply'}
                  </button>
                </form>

                {user && (
                  <div className="pt-3 mt-2 border-t border-light-outline-variant flex flex-wrap items-center gap-2">
                    <span className="font-label text-label-sm text-light-on-surface-variant">Rate this support experience:</span>
                    <select
                      value={csatRating}
                      onChange={(e) => setCsatRating(Number(e.target.value))}
                      aria-label="Support satisfaction rating"
                      className="h-8 rounded border border-light-outline-variant bg-light-surface px-2 text-xs"
                    >
                      {[5, 4, 3, 2, 1].map((n) => (
                        <option key={n} value={n}>{n} / 5</option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={csatComment}
                      onChange={(e) => setCsatComment(e.target.value)}
                      placeholder="Optional feedback..."
                      className="flex-1 min-w-[140px] h-8 rounded border border-light-outline-variant bg-light-surface px-2 text-xs"
                    />
                    <button
                      type="button"
                      disabled={csatBusy}
                      onClick={() => handleSubmitCsat(activeTicket.ticketRef)}
                      className="px-3 py-1 rounded border border-light-primary text-light-primary font-label text-xs cursor-pointer disabled:opacity-50"
                    >
                      Submit Rating
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <p className="font-body text-body-md text-light-on-surface-variant">
                No tickets found. Use the form on the left to open your first ticket.
              </p>
            )}
          </div>
        </section>

        {/* Live Approved Knowledge Base & Offline Message */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg">
          <div className="lg:col-span-7 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
            <h2 className="font-headline text-title-lg text-light-on-surface">
              Approved Support Knowledge Base
            </h2>
            <div className="space-y-2">
              {kbArticles.length === 0 ? (
                <p className="font-body text-body-sm text-light-on-surface-variant">Loading approved support articles...</p>
              ) : (
                kbArticles.map((art) => (
                  <details key={art.id} className="rounded border border-light-outline-variant bg-light-surface-container-low p-3">
                    <summary className="font-title text-title-sm text-light-on-surface cursor-pointer">
                      {art.title}
                    </summary>
                    <p className="font-body text-body-sm text-light-on-surface-variant mt-2">{art.answer}</p>
                  </details>
                ))
              )}
            </div>
          </div>

          <form onSubmit={handleSendOfflineMessage} className="lg:col-span-5 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-3">
            <h2 className="font-headline text-title-lg text-light-on-surface">Leave an Offline Message</h2>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Need help after hours or without signing in? Leave a message and receive a tracking reference.
            </p>
            {!user && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input value={offlineName} onChange={(e) => setOfflineName(e.target.value)} placeholder="Your name" className="h-9 rounded border border-light-outline-variant px-2.5 text-sm" />
                <input type="email" value={offlineEmail} onChange={(e) => setOfflineEmail(e.target.value)} placeholder="Your email" className="h-9 rounded border border-light-outline-variant px-2.5 text-sm" />
              </div>
            )}
            <textarea
              required
              rows={3}
              value={offlineMsg}
              onChange={(e) => setOfflineMsg(e.target.value)}
              placeholder="How can we help? (Never include card numbers or passwords)"
              className="w-full rounded border border-light-outline-variant p-2.5 text-sm"
            />
            <button
              type="submit"
              disabled={offlineBusy}
              className="w-full py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container disabled:opacity-50 cursor-pointer"
            >
              {offlineBusy ? 'Submitting...' : 'Send Offline Enquiry'}
            </button>
            {offlineRef && (
              <p className="font-mono text-xs text-light-primary">
                Message logged! Support Reference: {offlineRef}
              </p>
            )}
          </form>
        </section>
      </main>
    </div>
  );
}
