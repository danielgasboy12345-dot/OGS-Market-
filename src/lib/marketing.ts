const CONSENT_KEY = 'ogs_marketing_consent_v1';
const ANON_SESSION_KEY = 'ogs_anon_sid_v1';
const UTM_KEY = 'ogs_utm_attribution_v1';

export type ConsentChoice = 'accepted' | 'essential_only' | 'unset';

export interface UtmAttribution {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  referralCode?: string;
  capturedAt: string;
}

export function getMarketingConsent(): ConsentChoice {
  try {
    const val = localStorage.getItem(CONSENT_KEY);
    if (val === 'accepted' || val === 'essential_only') return val;
    return 'unset';
  } catch {
    return 'unset';
  }
}

export function setMarketingConsent(choice: 'accepted' | 'essential_only') {
  try {
    localStorage.setItem(CONSENT_KEY, choice);
    if (choice === 'essential_only') {
      localStorage.removeItem(ANON_SESSION_KEY);
      localStorage.removeItem(UTM_KEY);
    }
    window.dispatchEvent(new CustomEvent('ogs-consent-changed', { detail: choice }));
  } catch {
    // ignore storage errors
  }
}

function getOrCreateAnonSessionToken(): string {
  try {
    const existing = localStorage.getItem(ANON_SESSION_KEY);
    if (existing && existing.startsWith('ogs_s_') && !existing.includes('@')) {
      return existing;
    }
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    const token =
      'ogs_s_' +
      Array.from(bytes)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    localStorage.setItem(ANON_SESSION_KEY, token);
    return token;
  } catch {
    return 'ogs_s_ephemeral';
  }
}

export function captureUtmParamsFromUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    const utmSource = params.get('utm_source')?.trim().slice(0, 48) || undefined;
    const utmMedium = params.get('utm_medium')?.trim().slice(0, 48) || undefined;
    const utmCampaign = params.get('utm_campaign')?.trim().slice(0, 64) || undefined;
    const referralCode = params.get('ref')?.trim().toUpperCase().slice(0, 32) || undefined;
    if (!utmSource && !utmMedium && !utmCampaign && !referralCode) return;
    if (getMarketingConsent() !== 'accepted' && !referralCode) return;
    const payload: UtmAttribution = {
      utmSource,
      utmMedium,
      utmCampaign,
      referralCode,
      capturedAt: new Date().toISOString(),
    };
    localStorage.setItem(UTM_KEY, JSON.stringify(payload));
  } catch {
    // ignore parse errors
  }
}

export function getCapturedUtm(): UtmAttribution | null {
  try {
    const raw = localStorage.getItem(UTM_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as UtmAttribution;
  } catch {
    return null;
  }
}

export function mapCurrencyToMarketCode(currency: string): 'NG' | 'UK' | 'US' {
  switch (currency) {
    case 'NGN':
      return 'NG';
    case 'GBP':
      return 'UK';
    default:
      return 'US';
  }
}

export function trackMarketingEvent(params: {
  eventType:
    | 'page_view'
    | 'country_landing_view'
    | 'product_view'
    | 'add_to_cart'
    | 'checkout_start'
    | 'checkout_complete'
    | 'share_click';
  path?: string;
  marketCode?: 'NG' | 'UK' | 'US';
  productId?: string;
  shareNetwork?: string;
  orderValueUsd?: number;
}) {
  if (getMarketingConsent() !== 'accepted') return;
  const utm = getCapturedUtm();
  const payload = {
    consentGranted: true,
    sessionToken: getOrCreateAnonSessionToken(),
    eventType: params.eventType,
    path: params.path || window.location.pathname,
    marketCode: params.marketCode,
    productId: params.productId,
    utmSource: utm?.utmSource,
    utmMedium: utm?.utmMedium,
    utmCampaign: utm?.utmCampaign,
    referralCode: utm?.referralCode,
    referrer: document.referrer ? new URL(document.referrer).hostname : undefined,
    shareNetwork: params.shareNetwork,
    orderValueUsd: params.orderValueUsd,
  };
  fetch('/api/marketing/track', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    keepalive: true,
  }).catch(() => {});
}

export function syncAbandonedCartSnapshot(params: {
  itemTitles: string[];
  subtotalUsd: number;
  marketCode: 'NG' | 'UK' | 'US';
  customerEmail?: string;
  customerName?: string;
}) {
  if (getMarketingConsent() !== 'accepted') return;
  if (params.itemTitles.length === 0 || params.subtotalUsd <= 0) return;
  fetch('/api/marketing/cart/snapshot', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      consentGranted: true,
      sessionToken: getOrCreateAnonSessionToken(),
      ...params,
    }),
    keepalive: true,
  }).catch(() => {});
}
