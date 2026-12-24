import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import {
  createUserWithEmailAndPassword,
  getRedirectResult,
  GoogleAuthProvider,
  linkWithCredential,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  updateProfile,
} from 'firebase/auth';
import type { AuthCredential, User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import { applySeoMetadata } from '../lib/seo';
import {
  captureUtmParamsFromUrl,
  mapCurrencyToMarketCode,
  trackMarketingEvent,
} from '../lib/marketing';
import {
  CURRENCIES,
  DEFAULT_CART_ITEMS,
  DEFAULT_MARKET_CONFIG,
  DEFAULT_SAVED_ITEMS,
  INITIAL_CATEGORIES,
  INITIAL_COUPONS,
  INITIAL_PRODUCTS,
  INITIAL_REVIEWS,
  convertActiveCurrencyAmount,
  normalizeAddressCountryToIso,
} from '../data/catalog';
import type {
  AddressRecord,
  AuditLogRecord,
  CartEntry,
  CategoryRecord,
  CouponRecord,
  CurrencyCode,
  DivisionType,
  FulfilmentState,
  MarketConfigMap,
  OrderPaymentStatus,
  OrderRecord,
  PaymentProviderId,
  ProductItem,
  RefundRecord,
  ReviewRecord,
  SupportTicketCategory,
  SupportTicketPriority,
  TicketMessageRecord,
  TicketRecord,
  TrackingStage,
} from '../data/catalog';

export type AppRoute =
  | 'home'
  | 'catalog'
  | 'product'
  | 'checkout'
  | 'auth'
  | 'reset-password'
  | 'account'
  | 'support'
  | 'admin'
  | 'admin-login'
  | 'market'
  | 'unsubscribe'
  | 'not-found';

export type CustomerGenderOption = 'Male' | 'Female' | 'Prefer not to say' | '';
export type CustomerReferralOption =
  | 'Social media'
  | 'Friend or family'
  | 'Search engine'
  | 'Advertisement'
  | 'Other'
  | '';

export interface CustomerDeviceSummary {
  deviceId?: string;
  label: string;
  userAgentSummary: string;
  ipMasked: string;
  registeredAt?: string;
  lastSeenAt: string;
}

export interface CustomerSecurityState {
  loaded: boolean;
  emailVerified: boolean;
  phoneVerified: boolean;
  phoneMasked: string | null;
  pinConfigured: boolean;
  pinVerified: boolean;
  pinLockout: { locked: boolean; retryAfterSeconds: number; failedAttempts: number };
  recentAuth: boolean;
  tokenRevoked: boolean;
  sessionActive: boolean;
  sessionExpired: boolean;
  csrfToken: string | null;
  sessionExpiresAt: string | null;
  sessionAbsoluteExpiresAt: string | null;
  activeDevice: CustomerDeviceSummary | null;
  otherDeviceConflict: CustomerDeviceSummary | null;
  activeSessions: Array<{
    id: string;
    userAgentSummary: string;
    ipMasked: string;
    createdAt: string;
    lastSeenAt: string;
    expiresAt: string;
    absoluteExpiresAt: string;
    isCurrent: boolean;
    pinVerified: boolean;
  }>;
  browserAccountCount: number;
  singleAccountWarning: string | null;
  lastPasswordResetAt: string | null;
}

export interface CatalogFilterInit {
  division?: 'all' | DivisionType;
  category?: string | null;
  subcategory?: string | null;
  query?: string;
  sort?: 'popular' | 'price_asc' | 'price_desc' | 'rating' | 'newest';
  offersOnly?: boolean;
}

export interface AuthActionResult {
  ok: boolean;
  needsEmailVerification?: boolean;
  error?: string;
  code?: string;
  message?: string;
  linkedGoogle?: boolean;
}

interface StoreContextValue {
  route: AppRoute;
  selectedProductId: string | null;
  selectedMarketSlug: string | null;
  catalogPreset: CatalogFilterInit;
  navigate: (next: AppRoute, opts?: { marketSlug?: string }) => void;
  openProduct: (productId: string) => void;
  openCatalog: (preset?: CatalogFilterInit) => void;
  currency: CurrencyCode;
  setCurrency: (code: CurrencyCode) => void;
  managedPrices: Record<string, { NGN: number; USD: number; GBP: number }>;
  managedPricesLoaded: boolean;
  refreshManagedPrices: () => Promise<void>;
  getProductCurrencyPrice: (productId: string, curr?: CurrencyCode) => number | null;
  isProductPriceAutoConverted: (productId: string, curr?: CurrencyCode) => boolean;
  formatIndependentPrice: (amount: number, curr?: CurrencyCode) => string;
  formatProductPrice: (productId: string, curr?: CurrencyCode, fallbackUsd?: number) => string;
  activeMarkets: MarketConfigMap;
  toggleMarketActive: (code: CurrencyCode) => Promise<void>;
  promoBannerEnabled: boolean;
  promoBannerCode: string;
  updatePromoCampaign: (enabled: boolean, code: string) => Promise<void>;
  products: ProductItem[];
  categories: CategoryRecord[];
  reviews: ReviewRecord[];
  auditLogs: AuditLogRecord[];
  cart: CartEntry[];
  directCheckoutItem: CartEntry | null;
  startDirectCheckout: (item: CartEntry) => void;
  clearDirectCheckout: () => void;
  savedCart: CartEntry[];
  wishlistIds: string[];
  compareIds: string[];
  recentlyViewedIds: string[];
  recentSearches: string[];
  addRecentSearch: (term: string) => void;
  clearRecentSearches: () => void;
  orders: OrderRecord[];
  refunds: RefundRecord[];
  tickets: TicketRecord[];
  addresses: AddressRecord[];
  coupons: CouponRecord[];
  profilePhone: string;
  profilePhoneVerified: boolean;
  profileCountry: string;
  profileStateRegion: string;
  profileGender: CustomerGenderOption;
  profileReferralSource: CustomerReferralOption;
  notifOrders: boolean;
  notifSubs: boolean;
  setNotifPrefs: (orders: boolean, subs: boolean) => Promise<void>;
  updateUserProfile: (payload: {
    displayName: string;
    phone: string;
    preferredCurrency: CurrencyCode;
    countryOfResidence?: string;
    stateRegion?: string;
    gender?: CustomerGenderOption;
    referralSource?: CustomerReferralOption;
  }) => Promise<void>;
  user: User | null;
  authReady: boolean;
  isAdmin: boolean;
  adminSessionVerified: boolean;
  adminCsrfToken: string | null;
  setAdminSessionState: (verified: boolean, csrfToken?: string | null) => void;
  adminFetch: (url: string, init?: RequestInit) => Promise<Response>;
  customerSecurity: CustomerSecurityState;
  customerFetch: (url: string, init?: RequestInit) => Promise<Response>;
  refreshCustomerSecurity: () => Promise<CustomerSecurityState | null>;
  registerCustomerSession: (options?: {
    confirmReplaceDevice?: boolean;
    deviceLabel?: string;
  }) => Promise<{ ok: boolean; conflict?: CustomerDeviceSummary; error?: string; code?: string }>;
  clearCustomerSessionState: () => void;
  pendingGoogleLinkEmail: string | null;
  clearPendingGoogleLink: () => void;
  signedOutNotice: boolean;
  signInWithGoogle: (selectAccount?: boolean) => Promise<AuthActionResult>;
  registerWithEmail: (payload: {
    fullName: string;
    email: string;
    password: string;
    countryCurrency: CurrencyCode;
    countryOfResidence?: string;
    stateRegion?: string;
    phoneE164: string;
    gender?: CustomerGenderOption;
    referralSource?: CustomerReferralOption;
  }) => Promise<AuthActionResult>;
  signInWithEmail: (email: string, password: string) => Promise<AuthActionResult>;
  sendPasswordReset: (email: string) => Promise<AuthActionResult>;
  resendVerificationEmail: () => Promise<AuthActionResult>;
  refreshAuthSession: () => Promise<boolean>;
  signOutUser: () => Promise<void>;
  getIdToken: () => Promise<string | null>;
  addToCart: (item: CartEntry) => void;
  updateCartQty: (productId: string, delta: number) => void;
  removeFromCart: (productId: string) => void;
  clearCart: () => void;
  saveForLater: (productId: string) => void;
  moveToCart: (productId: string) => void;
  toggleWishlist: (productId: string) => void;
  toggleCompare: (productId: string) => void;
  clearCompare: () => void;
  trackViewed: (productId: string) => void;
  validateCoupon: (code: string) => Promise<CouponRecord | null>;
  placeOrder: (payload: {
    orderRef?: string;
    customerName: string;
    customerEmail: string;
    countryCode: CurrencyCode;
    gatewayCurrency: CurrencyCode;
    subtotalUsd: number;
    shippingUsd: number;
    discountUsd: number;
    taxUsd: number;
    totalUsd: number;
    shippingMethod: string;
    shippingAddressSummary: string;
    status?: OrderRecord['status'];
    paymentStatus?: OrderPaymentStatus;
    paymentProvider?: PaymentProviderId;
    transactionRef?: string;
    displayCurrency?: CurrencyCode;
    transactionCurrency?: CurrencyCode;
    transactionAmount?: number;
    settlementCurrency?: CurrencyCode;
    fulfilmentState?: FulfilmentState;
    trackingStage?: TrackingStage;
    carrierName?: string;
    supplierOrderRef?: string;
    estimatedDeliveryWindow?: string;
    clearCartOnCreate?: boolean;
    itemsOverride?: CartEntry[];
  }) => Promise<OrderRecord>;
  updateOrderPaymentResult: (
    orderId: string,
    patch: {
      status: OrderRecord['status'];
      paymentStatus: OrderPaymentStatus;
      fulfilmentState: FulfilmentState;
      trackingStage?: TrackingStage;
      carrierName?: string;
      supplierOrderRef?: string;
      estimatedDeliveryWindow?: string;
      paymentProvider?: PaymentProviderId;
      transactionRef?: string;
      displayCurrency?: CurrencyCode;
      transactionCurrency?: CurrencyCode;
      transactionAmount?: number;
      settlementCurrency?: CurrencyCode;
      preserveCart?: boolean;
    },
  ) => Promise<void>;
  cancelOrder: (orderId: string) => Promise<void>;
  requestRefund: (payload: {
    orderRef: string;
    itemTitle: string;
    market: 'NG' | 'UK' | 'US' | 'CA' | 'GH'; // CA/GH historical read-only orders only
    reason: string;
    amountUsd: number;
  }) => Promise<void>;
  submitReview: (payload: {
    productId: string;
    rating: number;
    title: string;
    comment: string;
  }) => Promise<void>;
  moderateReview: (reviewId: string, status: 'published' | 'held') => Promise<void>;
  createTicket: (
    subject: string,
    message: string,
    options?: {
      category?: SupportTicketCategory;
      priority?: SupportTicketPriority;
      escalated?: boolean;
      orderRef?: string;
      source?: 'manual' | 'ai_support';
    },
  ) => Promise<string | null>;
  escalateTicket: (ticketId: string, reason?: string) => Promise<void>;
  replyToTicket: (ticketId: string, body: string, asAdmin?: boolean, resolveTicket?: boolean) => Promise<void>;
  loadTicketMessages: (ticketId: string) => Promise<void>;
  syncAdminPermissionFromProposal: (
    targetUid: string,
    targetEmail: string,
    action: 'grant' | 'revoke',
  ) => Promise<void>;
  addAddress: (addr: Omit<AddressRecord, 'id'>) => Promise<void>;
  setPrimaryAddress: (addressId: string) => Promise<void>;
  deleteAddress: (addressId: string) => Promise<void>;
  decideRefund: (refundId: string, decision: 'approved' | 'rejected') => Promise<void>;
  updateOrderStatus: (
    orderId: string,
    status: OrderRecord['status'],
    trackingNumber?: string,
    extras?: {
      trackingStage?: TrackingStage;
      carrierName?: string;
      supplierOrderRef?: string;
      estimatedDeliveryWindow?: string;
    },
  ) => Promise<void>;
  refreshSyncedSupplierProducts: () => Promise<void>;
  refreshSyncedDigitalProducts: () => Promise<void>;
  refreshSyncedSubscriptionProducts: () => Promise<void>;
  createProduct: (product: Omit<ProductItem, 'id' | 'rating' | 'reviewsCount'>) => Promise<void>;
  updateProduct: (
    productId: string,
    patch: Partial<Pick<ProductItem, 'title' | 'category' | 'subcategory' | 'brand' | 'priceUsd' | 'costUsd' | 'status' | 'stockCount' | 'description' | 'markupLabel' | 'availabilityLabel'>>,
  ) => Promise<void>;
  adjustProductStock: (productId: string, delta: number) => Promise<void>;
  createCategory: (payload: {
    name: string;
    division: DivisionType;
    icon: string;
    subcategories: string[];
  }) => Promise<void>;
  toggleCategoryActive: (categoryId: string) => Promise<void>;
  createCoupon: (coupon: Omit<CouponRecord, 'id' | 'usesCount'>) => Promise<void>;
  toggleCouponActive: (couponId: string) => Promise<void>;
  toastMessage: string | null;
  showToast: (msg: string) => void;
}

const StoreContext = createContext<StoreContextValue | null>(null);

const DEFAULT_CUSTOMER_SECURITY: CustomerSecurityState = {
  loaded: false,
  emailVerified: false,
  phoneVerified: false,
  phoneMasked: null,
  pinConfigured: false,
  pinVerified: false,
  pinLockout: { locked: false, retryAfterSeconds: 0, failedAttempts: 0 },
  recentAuth: false,
  tokenRevoked: false,
  sessionActive: false,
  sessionExpired: false,
  csrfToken: null,
  sessionExpiresAt: null,
  sessionAbsoluteExpiresAt: null,
  activeDevice: null,
  otherDeviceConflict: null,
  activeSessions: [],
  browserAccountCount: 1,
  singleAccountWarning: null,
  lastPasswordResetAt: null,
};

const VALID_MARKET_SLUGS = new Set([
  'nigeria',
  'united-kingdom',
  'united-states',
]);

function parseHashState(): {
  route: AppRoute;
  productId: string | null;
  marketSlug?: string | null;
  divisionPreset?: 'all' | DivisionType;
} {
  try {
    const searchParams = new URLSearchParams(window.location.search);
    if (searchParams.get('mode') === 'resetPassword' && searchParams.get('oobCode')) {
      return { route: 'reset-password', productId: null };
    }
  } catch {
    // ignore URL parsing issues
  }

  const hashRaw = window.location.hash.replace(/^#\/?/, '').split('?')[0];
  const pathRaw = window.location.pathname.replace(/^\/+/, '').replace(/\/+$/, '');
  const raw = hashRaw || pathRaw;
  if (!raw) return { route: 'home', productId: null };

  const segments = raw.split('/').filter(Boolean);
  const head = (segments[0] || '').toLowerCase();

  if (head === 'product' && segments[1]) {
    return { route: 'product', productId: decodeURIComponent(segments[1]) };
  }
  if (head === 'markets' && segments[1]) {
    const slug = segments[1].toLowerCase();
    if (VALID_MARKET_SLUGS.has(slug)) {
      return { route: 'market', productId: null, marketSlug: slug };
    }
    return { route: 'not-found', productId: null };
  }
  if (head === 'unsubscribe') {
    return { route: 'unsubscribe', productId: null };
  }
  if (head === 'catalog' || head === 'products') {
    const sub = segments[1]?.toLowerCase();
    const div: 'all' | DivisionType =
      sub === 'physical' || sub === 'digital' || sub === 'subscription' ? sub : 'all';
    return { route: 'catalog', productId: null, divisionPreset: div };
  }
  if (head === 'physical' || head === 'digital') {
    return { route: 'catalog', productId: null, divisionPreset: head };
  }
  if (head === 'subscriptions') {
    return { route: 'catalog', productId: null, divisionPreset: 'subscription' };
  }
  if (head === 'support' || head === 'help') return { route: 'support', productId: null };
  if (head === 'checkout' || head === 'cart') return { route: 'checkout', productId: null };
  if (head === 'reset-password') return { route: 'reset-password', productId: null };
  if (head === 'auth' || head === 'signin') return { route: 'auth', productId: null };
  if (head === 'account' || head === 'dashboard') return { route: 'account', productId: null };
  if (
    head === 'admin-login' ||
    head === 'admin-signin' ||
    (head === 'admin' && segments[1]?.toLowerCase() === 'login')
  ) {
    return { route: 'admin-login', productId: null };
  }
  if (head === 'admin') return { route: 'admin', productId: null };
  if (head === 'index.html' || head === 'home') return { route: 'home', productId: null };
  return { route: 'not-found', productId: null };
}

function readLocalJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 120) || 'item-1';
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const initialHash = parseHashState();
  const [route, setRoute] = useState<AppRoute>(initialHash.route);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(
    initialHash.productId,
  );
  const [selectedMarketSlug, setSelectedMarketSlug] = useState<string | null>(
    initialHash.marketSlug || null,
  );
  const [catalogPreset, setCatalogPreset] = useState<CatalogFilterInit>(() => ({
    division: initialHash.divisionPreset || 'all',
    category: null,
    subcategory: null,
    query: '',
  }));

  const [currency, setCurrencyState] = useState<CurrencyCode>(() => {
    const saved = readLocalJson<CurrencyCode>('ogs_currency', 'NGN');
    return saved === 'NGN' || saved === 'USD' || saved === 'GBP' ? saved : 'NGN';
  });
  const [managedPrices, setManagedPrices] = useState<Record<string, { NGN: number; USD: number; GBP: number }>>({});
  const [managedPricesLoaded, setManagedPricesLoaded] = useState(false);
  const [activeMarkets, setActiveMarkets] = useState<MarketConfigMap>(DEFAULT_MARKET_CONFIG);
  const [promoBannerEnabled, setPromoBannerEnabled] = useState(true);
  const [promoBannerCode, setPromoBannerCode] = useState('OGS15');

  const [products, setProducts] = useState<ProductItem[]>(INITIAL_PRODUCTS);
  const [categories, setCategories] = useState<CategoryRecord[]>(INITIAL_CATEGORIES);
  const [reviews, setReviews] = useState<ReviewRecord[]>(INITIAL_REVIEWS);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);

  const [cart, setCart] = useState<CartEntry[]>(() =>
    readLocalJson<CartEntry[]>('ogs_cart', DEFAULT_CART_ITEMS),
  );
  const [directCheckoutItem, setDirectCheckoutItem] = useState<CartEntry | null>(null);
  const [savedCart, setSavedCart] = useState<CartEntry[]>(() =>
    readLocalJson<CartEntry[]>('ogs_saved_cart', DEFAULT_SAVED_ITEMS),
  );
  const [wishlistIds, setWishlistIds] = useState<string[]>(() =>
    readLocalJson<string[]>('ogs_wishlist', ['laptop', 'espresso']),
  );
  const [compareIds, setCompareIds] = useState<string[]>(() =>
    readLocalJson<string[]>('ogs_compare', ['headphones', 'laptop']),
  );
  const [recentlyViewedIds, setRecentlyViewedIds] = useState<string[]>(() =>
    readLocalJson<string[]>('ogs_recent', ['headphones', 'watch', 'notion-kit']),
  );
  const [recentSearches, setRecentSearches] = useState<string[]>(() =>
    readLocalJson<string[]>('ogs_recent_searches', ['Canva Pro', 'Wireless Headphones']),
  );
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [refunds, setRefunds] = useState<RefundRecord[]>([]);
  const [tickets, setTickets] = useState<TicketRecord[]>([]);
  const [addresses, setAddresses] = useState<AddressRecord[]>([]);
  const [coupons, setCoupons] = useState<CouponRecord[]>(INITIAL_COUPONS);
  const [profilePhone, setProfilePhone] = useState('');
  const [profilePhoneVerified, setProfilePhoneVerified] = useState(false);
  const [profileCountry, setProfileCountry] = useState('');
  const [profileStateRegion, setProfileStateRegion] = useState('');
  const [profileGender, setProfileGender] = useState<CustomerGenderOption>('');
  const [profileReferralSource, setProfileReferralSource] = useState<CustomerReferralOption>('');
  const [notifOrders, setNotifOrders] = useState(true);
  const [notifSubs, setNotifSubs] = useState(true);

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminSessionVerified, setAdminSessionVerified] = useState(false);
  const [adminCsrfToken, setAdminCsrfToken] = useState<string | null>(null);
  const [customerSecurity, setCustomerSecurity] = useState<CustomerSecurityState>(
    DEFAULT_CUSTOMER_SECURITY,
  );
  const [pendingGoogleCredential, setPendingGoogleCredential] = useState<AuthCredential | null>(null);
  const [pendingGoogleLinkEmail, setPendingGoogleLinkEmail] = useState<string | null>(null);
  const clearPendingGoogleLink = useCallback(() => {
    setPendingGoogleCredential(null);
    setPendingGoogleLinkEmail(null);
  }, []);
  const clearCustomerSessionState = useCallback(() => {
    setCustomerSecurity(DEFAULT_CUSTOMER_SECURITY);
  }, []);
  const setAdminSessionState = useCallback((verified: boolean, csrfToken?: string | null) => {
    setAdminSessionVerified(verified);
    setAdminCsrfToken(verified ? (csrfToken ?? null) : null);
  }, []);
  const [signedOutNotice, setSignedOutNotice] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => setToastMessage(null), 3000);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

  useEffect(() => {
    captureUtmParamsFromUrl();
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const next = parseHashState();
      setRoute(next.route);
      if (next.productId) setSelectedProductId(next.productId);
      if (next.marketSlug !== undefined) setSelectedMarketSlug(next.marketSlug || null);
      if (next.divisionPreset) {
        setCatalogPreset((prev) => ({
          ...prev,
          division: next.divisionPreset,
        }));
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // Route-level SEO metadata & strict noindex enforcement for private/account/admin screens
  useEffect(() => {
    const marketCode = mapCurrencyToMarketCode(currency);
    if (route === 'home') {
      applySeoMetadata({
        title: 'OGS Market — International Physical, Digital & Subscription Marketplace',
        description:
          'Shop curated physical goods, instant digital downloads, and authorised subscriptions across Nigeria, UK, and US with OGS Market.',
        canonicalPath: '/',
        robots: 'index,follow',
        includeHreflang: true,
      });
      trackMarketingEvent({ eventType: 'page_view', path: '/', marketCode });
    } else if (route === 'catalog') {
      applySeoMetadata({
        title: 'Catalog — Physical, Digital & Subscription Products | OGS Market',
        description:
          'Explore physical electronics, instant digital downloads, and authorised subscriptions on OGS Market.',
        canonicalPath:
          catalogPreset.division && catalogPreset.division !== 'all'
            ? `/catalog/${catalogPreset.division}`
            : '/catalog',
        robots: 'index,follow',
      });
      trackMarketingEvent({ eventType: 'page_view', path: '/catalog', marketCode });
    } else if (route === 'support') {
      applySeoMetadata({
        title: 'Customer Support & Help Centre — OGS Market',
        description: 'Get help with orders, shipping, digital downloads, subscriptions, and returns at OGS Market.',
        canonicalPath: '/support',
        robots: 'index,follow',
      });
      trackMarketingEvent({ eventType: 'page_view', path: '/support', marketCode });
    } else if (
      route === 'admin' ||
      route === 'admin-login' ||
      route === 'account' ||
      route === 'checkout' ||
      route === 'auth' ||
      route === 'reset-password'
    ) {
      applySeoMetadata({
        title: 'OGS Market — Secure Portal',
        description: 'Protected OGS Market customer or administrator page.',
        canonicalPath: `/${route}`,
        robots: 'noindex,nofollow',
      });
      if (route === 'checkout') {
        trackMarketingEvent({ eventType: 'checkout_start', path: '/checkout', marketCode });
      }
    }
  }, [route, catalogPreset.division, currency]);

  const navigate = useCallback((next: AppRoute, opts?: { marketSlug?: string }) => {
    if (next === 'market' && opts?.marketSlug) {
      const slug = opts.marketSlug.toLowerCase();
      setSelectedMarketSlug(slug);
      const targetHash = `#/markets/${slug}`;
      if (window.location.hash !== targetHash) {
        window.location.hash = targetHash;
      }
    } else {
      const targetHash = next === 'home' ? '#/' : `#/${next}`;
      if (window.location.hash !== targetHash) {
        window.location.hash = targetHash;
      }
    }
    setRoute(next);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const openProduct = useCallback((productId: string) => {
    setSelectedProductId(productId);
    setRecentlyViewedIds((prev) =>
      [productId, ...prev.filter((id) => id !== productId)].slice(0, 6),
    );
    const targetHash = `#/product/${encodeURIComponent(productId)}`;
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
    setRoute('product');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const openCatalog = useCallback((preset?: CatalogFilterInit) => {
    const nextPreset: CatalogFilterInit = {
      division: preset?.division ?? 'all',
      category: preset?.category ?? null,
      subcategory: preset?.subcategory ?? null,
      query: preset?.query ?? '',
      sort: preset?.sort ?? 'popular',
      offersOnly: preset?.offersOnly ?? false,
    };
    setCatalogPreset(nextPreset);
    const divSuffix =
      nextPreset.division && nextPreset.division !== 'all'
        ? `/${nextPreset.division}`
        : '';
    const targetHash = `#/catalog${divSuffix}`;
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
    setRoute('catalog');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const addRecentSearch = useCallback((rawTerm: string) => {
    const clean = rawTerm.trim().slice(0, 80);
    if (clean.length < 2) return;
    setRecentSearches((prev) =>
      [clean, ...prev.filter((t) => t.toLowerCase() !== clean.toLowerCase())].slice(0, 6),
    );
  }, []);

  const clearRecentSearches = useCallback(() => {
    setRecentSearches([]);
  }, []);

  // Persist anonymous shopping preferences only (never private orders/account data)
  useEffect(() => {
    try {
      localStorage.setItem('ogs_currency', JSON.stringify(currency));
      localStorage.setItem('ogs_cart', JSON.stringify(cart));
      localStorage.setItem('ogs_saved_cart', JSON.stringify(savedCart));
      localStorage.setItem('ogs_wishlist', JSON.stringify(wishlistIds));
      localStorage.setItem('ogs_compare', JSON.stringify(compareIds));
      localStorage.setItem('ogs_recent', JSON.stringify(recentlyViewedIds));
      localStorage.setItem('ogs_recent_searches', JSON.stringify(recentSearches));
      localStorage.removeItem('ogs_orders');
    } catch {
      // Ignore storage quota errors
    }
  }, [currency, cart, savedCart, wishlistIds, compareIds, recentlyViewedIds, recentSearches]);

  const refreshSyncedSupplierProducts = useCallback(async () => {
    try {
      const res = await fetch('/api/catalog/synced-products');
      if (!res.ok) return;
      const data = (await res.json()) as {
        publishedProducts?: (ProductItem & { productId?: string })[];
      };
      const synced = Array.isArray(data.publishedProducts) ? data.publishedProducts : [];
      if (synced.length === 0) return;

      setProducts((prev) => {
        const merged = new Map<string, ProductItem>();
        for (const p of prev) merged.set(p.id, p);
        for (const s of synced) {
          const id = s.id || s.productId || '';
          if (!id) continue;
          const existing = merged.get(id);
          merged.set(id, {
            ...existing,
            ...s,
            id,
          });
        }
        return Array.from(merged.values());
      });
    } catch {
      // Best-effort supplier catalog sync
    }
  }, []);

  const refreshSyncedDigitalProducts = useCallback(async () => {
    try {
      const res = await fetch('/api/catalog/digital-products');
      if (!res.ok) return;
      const data = (await res.json()) as {
        publishedProducts?: ProductItem[];
        hiddenIds?: string[];
      };
      const synced = Array.isArray(data.publishedProducts) ? data.publishedProducts : [];
      const hidden = new Set(Array.isArray(data.hiddenIds) ? data.hiddenIds : []);

      setProducts((prev) => {
        const merged = new Map<string, ProductItem>();
        for (const p of prev) {
          if (hidden.has(p.id)) {
            merged.set(p.id, { ...p, status: 'hidden' });
          } else {
            merged.set(p.id, p);
          }
        }
        for (const s of synced) {
          if (!s.id) continue;
          const existing = merged.get(s.id);
          merged.set(s.id, {
            ...existing,
            ...s,
            id: s.id,
          });
        }
        return Array.from(merged.values());
      });
    } catch {
      // Best-effort digital catalog sync
    }
  }, []);

  const refreshSyncedSubscriptionProducts = useCallback(async () => {
    try {
      const res = await fetch('/api/catalog/subscriptions');
      if (!res.ok) return;
      const data = (await res.json()) as {
        publishedProducts?: ProductItem[];
        hiddenIds?: string[];
      };
      const synced = Array.isArray(data.publishedProducts) ? data.publishedProducts : [];
      const hidden = new Set(Array.isArray(data.hiddenIds) ? data.hiddenIds : []);

      setProducts((prev) => {
        const merged = new Map<string, ProductItem>();
        for (const p of prev) {
          if (hidden.has(p.id)) {
            merged.set(p.id, { ...p, status: 'hidden' });
          } else {
            merged.set(p.id, p);
          }
        }
        for (const s of synced) {
          if (!s.id) continue;
          const existing = merged.get(s.id);
          merged.set(s.id, {
            ...existing,
            ...s,
            id: s.id,
          });
        }
        return Array.from(merged.values());
      });
    } catch {
      // Best-effort subscription catalog sync
    }
  }, []);

  // Load public catalog, categories, market config & published reviews from Firestore + supplier, digital & subscription APIs
  useEffect(() => {
    let active = true;
    async function loadPublicData() {
      try {
        const snap = await getDocs(query(collection(db, 'products'), limit(60)));
        if (active && !snap.empty) {
          const remote = snap.docs.map((d) => {
            const raw = d.data() as ProductItem;
            const { costUsd: _omitCost, ...publicFields } = raw;
            const safeMarkup =
              typeof publicFields.markupLabel === 'string' && /^[+-]?\d+%/.test(publicFields.markupLabel.trim())
                ? 'Standard'
                : publicFields.markupLabel;
            return { ...publicFields, markupLabel: safeMarkup } as ProductItem;
          });
          const mergedMap = new Map<string, ProductItem>();
          for (const p of INITIAL_PRODUCTS) mergedMap.set(p.id, p);
          for (const r of remote) {
            const base = mergedMap.get(r.id);
            mergedMap.set(r.id, { ...base, ...r });
          }
          setProducts(Array.from(mergedMap.values()));
        }
      } catch (err) {
        console.warn('Using bundled catalog fallback:', err);
      }

      if (active) {
        await refreshSyncedSupplierProducts();
        await refreshSyncedDigitalProducts();
        await refreshSyncedSubscriptionProducts();
      }

      try {
        const catSnap = await getDocs(query(collection(db, 'categories'), limit(40)));
        if (active && !catSnap.empty) {
          const remoteCats = catSnap.docs.map((d) => d.data() as CategoryRecord);
          const mergedCats = new Map<string, CategoryRecord>();
          for (const c of INITIAL_CATEGORIES) mergedCats.set(c.id, c);
          for (const rc of remoteCats) mergedCats.set(rc.id, rc);
          setCategories(Array.from(mergedCats.values()));
        }
      } catch {
        // Fallback to INITIAL_CATEGORIES
      }

      try {
        const cfgSnap = await getDoc(doc(db, 'marketplaceConfig', 'settings'));
        if (active && cfgSnap.exists()) {
          const d = cfgSnap.data() as Partial<MarketConfigMap> & {
            promoBannerEnabled?: boolean;
            promoBannerCode?: string;
          };
          setActiveMarkets({
            NGN: d.NGN ?? true,
            GBP: d.GBP ?? true,
            USD: d.USD ?? true,
            CAD: false,
            GHS: false,
          });
          if (typeof d.promoBannerEnabled === 'boolean') {
            setPromoBannerEnabled(d.promoBannerEnabled);
          }
          if (typeof d.promoBannerCode === 'string' && d.promoBannerCode) {
            setPromoBannerCode(d.promoBannerCode);
          }
        }
      } catch {
        // Fallback to DEFAULT_MARKET_CONFIG
      }

      try {
        const revSnap = await getDocs(
          query(
            collection(db, 'reviews'),
            where('status', '==', 'published'),
            limit(60),
          ),
        );
        if (active && !revSnap.empty) {
          const remoteRevs = revSnap.docs.map((d) => {
            const data = d.data() as Record<string, unknown>;
            return {
              id: d.id,
              productId: String(data.productId || ''),
              userId: String(data.userId || ''),
              authorName: String(data.authorName || 'Verified Shopper'),
              rating: Number(data.rating || 5),
              title: String(data.title || ''),
              comment: String(data.comment || ''),
              verifiedPurchase: Boolean(data.verifiedPurchase),
              status: (data.status as ReviewRecord['status']) || 'published',
              dateLabel: 'Synced',
            };
          });
          setReviews([
            ...remoteRevs,
            ...INITIAL_REVIEWS.filter((ir) => !remoteRevs.some((rr) => rr.id === ir.id)),
          ]);
        }
      } catch {
        // Fallback to INITIAL_REVIEWS
      }
    }
    loadPublicData();
    return () => {
      active = false;
    };
  }, []);

  // Complete Google signInWithRedirect fallback if returning from mobile OAuth redirect
  useEffect(() => {
    getRedirectResult(auth)
      .then((res) => {
        if (res?.user) {
          setSignedOutNotice(false);
          showToast(`Signed in as ${res.user.displayName || res.user.email}`);
        }
      })
      .catch((err: unknown) => {
        const code =
          typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code || '')
            : '';
        if (code === 'auth/account-exists-with-different-credential') {
          const email =
            typeof err === 'object' && err !== null && 'customData' in err
              ? String((err as { customData?: { email?: string } }).customData?.email || '')
              : '';
          const cred = err ? GoogleAuthProvider.credentialFromError(err as Parameters<typeof GoogleAuthProvider.credentialFromError>[0]) : null;
          if (cred && email) {
            setPendingGoogleCredential(cred);
            setPendingGoogleLinkEmail(email);
          }
          showToast('An account already exists with this email. Sign in with your password to link Google.');
        }
      });
  }, [showToast]);

  // Firebase Auth listener + load user/admin-scoped Firestore data
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      if (!nextUser) {
        setIsAdmin(false);
        setAdminSessionVerified(false);
        setAdminCsrfToken(null);
        setCustomerSecurity(DEFAULT_CUSTOMER_SECURITY);
        setRefunds([]);
        setTickets([]);
        setAddresses([]);
        setAuditLogs([]);
        setOrders([]);
        setProfilePhone('');
        setProfilePhoneVerified(false);
        setProfileCountry('');
        setProfileStateRegion('');
        setProfileGender('');
        setProfileReferralSource('');
        setAuthReady(true);
        return;
      }

      let adminFlag = false;
      let sessionVerifiedFlag = false;
      let csrfTok: string | null = null;
      let idTokenForSession: string | null = null;
      try {
        idTokenForSession = await nextUser.getIdToken(true);
      } catch {
        idTokenForSession = null;
      }
      if (!nextUser.emailVerified) {
        console.log('[admin-debug] Frontend admin check skipped: emailVerified=false', {
          idTokenAttached: Boolean(idTokenForSession),
        });
      }
      if (nextUser.emailVerified && idTokenForSession) {
        try {
          console.log('[admin-debug] Calling GET /api/admin/verify-session', {
            emailVerified: Boolean(nextUser.emailVerified),
            idTokenAttached: true,
          });
          const verifyRes = await fetch('/api/admin/verify-session', {
            credentials: 'include',
            headers: {
              Authorization: `Bearer ${idTokenForSession}`,
              'X-Requested-With': 'OGSMarket',
            },
          });
          const contentType = verifyRes.headers.get('content-type') || '';
          if (verifyRes.ok && contentType.includes('application/json')) {
            const payload = (await verifyRes.json()) as {
              verified?: boolean;
              role?: string;
              sessionVerified?: boolean;
              csrfToken?: string | null;
            };
            adminFlag = Boolean(payload.verified && payload.role === 'super_admin');
            sessionVerifiedFlag = Boolean(adminFlag && payload.sessionVerified);
            csrfTok = sessionVerifiedFlag ? (payload.csrfToken ?? null) : null;
            if (adminFlag) {
              try {
                for (const key of ['ogs_is_admin', 'ogs_admin_verified', 'isAdmin']) {
                  localStorage.removeItem(key);
                  sessionStorage.removeItem(key);
                }
              } catch {
                // Ignore storage access errors in restricted browsing contexts
              }
            }
            console.log('[admin-debug] /api/admin/verify-session succeeded', {
              status: verifyRes.status,
              contentType,
              verified: Boolean(payload.verified),
              role: payload.role || null,
              isAdmin: adminFlag,
              sessionVerified: sessionVerifiedFlag,
            });
          } else {
            console.log('[admin-debug] /api/admin/verify-session non-OK or non-JSON response', {
              status: verifyRes.status,
              contentType: contentType || 'unknown',
              idTokenAttached: true,
            });
          }
        } catch (err: unknown) {
          console.log('[admin-debug] /api/admin/verify-session request failed', {
            idTokenAttached: true,
            error: err instanceof Error ? err.message : 'network error',
          });
          adminFlag = false;
          sessionVerifiedFlag = false;
          csrfTok = null;
        }
      }
      console.log('[admin-debug] Final frontend admin state', {
        isAdmin: adminFlag,
        adminSessionVerified: sessionVerifiedFlag,
        idTokenAttached: Boolean(idTokenForSession),
      });
      setIsAdmin(adminFlag);
      setAdminSessionVerified(sessionVerifiedFlag);
      setAdminCsrfToken(csrfTok);

      // Register or inspect Phase 10 Customer Security session (strictly isolated from admin cookie)
      if (idTokenForSession) {
        try {
          const regRes = await fetch('/api/customer/auth/session/register', {
            method: 'POST',
            credentials: 'include',
            headers: {
              Authorization: `Bearer ${idTokenForSession}`,
              'Content-Type': 'application/json',
              'X-Requested-With': 'OGSMarket',
            },
            body: JSON.stringify({ confirmReplaceDevice: false }),
          });
          if (regRes.ok) {
            const regPayload = (await regRes.json()) as {
              security?: Partial<CustomerSecurityState>;
              singleAccountWarning?: string | null;
              csrfToken?: string | null;
            };
            setCustomerSecurity({
              ...DEFAULT_CUSTOMER_SECURITY,
              ...(regPayload.security || {}),
              loaded: true,
              emailVerified: nextUser.emailVerified,
              sessionActive: true,
              sessionExpired: false,
              csrfToken: regPayload.csrfToken || regPayload.security?.csrfToken || null,
              singleAccountWarning: regPayload.singleAccountWarning || null,
            });
          } else if (regRes.status === 409) {
            const conflictPayload = (await regRes.json()) as {
              code?: string;
              currentDevice?: CustomerDeviceSummary;
            };
            const statusRes = await fetch('/api/customer/auth/status', {
              credentials: 'include',
              headers: {
                Authorization: `Bearer ${idTokenForSession}`,
                'X-Requested-With': 'OGSMarket',
              },
            });
            const snap = statusRes.ok ? ((await statusRes.json()) as Partial<CustomerSecurityState>) : {};
            setCustomerSecurity({
              ...DEFAULT_CUSTOMER_SECURITY,
              ...snap,
              loaded: true,
              emailVerified: nextUser.emailVerified,
              sessionActive: false,
              otherDeviceConflict: conflictPayload.currentDevice || snap.otherDeviceConflict || null,
            });
          } else if (regRes.status === 401) {
            const errBody = (await regRes.json().catch(() => ({}))) as { code?: string };
            setCustomerSecurity({
              ...DEFAULT_CUSTOMER_SECURITY,
              loaded: true,
              emailVerified: nextUser.emailVerified,
              sessionExpired: errBody.code === 'TOKEN_REVOKED' || errBody.code === 'INVALID_TOKEN',
              tokenRevoked: errBody.code === 'TOKEN_REVOKED',
            });
          }
        } catch {
          setCustomerSecurity((prev) => ({
            ...prev,
            loaded: true,
            emailVerified: nextUser.emailVerified,
          }));
        }
      }

      setAuthReady(true);

      // Sync user profile (and apply any pending verified-registration fields)
      const userRef = doc(db, 'users', nextUser.uid);
      const pendingKey = `ogs_pending_profile_${nextUser.uid}`;
      const pendingMeta = readLocalJson<{
        phoneE164?: string;
        preferredCurrency?: CurrencyCode;
        fullName?: string;
        countryOfResidence?: string;
        stateRegion?: string;
        gender?: CustomerGenderOption;
        referralSource?: CustomerReferralOption;
      } | null>(pendingKey, null);

      try {
        const profileSnap = await getDoc(userRef);
        if (!profileSnap.exists() && nextUser.emailVerified) {
          const preferred = pendingMeta?.preferredCurrency || currency;
          const initialPhone = (pendingMeta?.phoneE164 || '').slice(0, 32);
          const initialCountry = (pendingMeta?.countryOfResidence || '').slice(0, 80);
          const initialRegion = (pendingMeta?.stateRegion || '').slice(0, 80);
          const initialGender = pendingMeta?.gender || '';
          const initialReferral = pendingMeta?.referralSource || '';
          await setDoc(userRef, {
            uid: nextUser.uid,
            displayName: (pendingMeta?.fullName || nextUser.displayName || 'OGS Customer').slice(0, 100),
            email: (nextUser.email || 'customer@example.com').slice(0, 160),
            ...(initialPhone ? { phone: initialPhone } : {}),
            phoneVerified: false,
            ...(initialCountry ? { countryOfResidence: initialCountry } : {}),
            ...(initialRegion ? { stateRegion: initialRegion } : {}),
            ...(initialGender ? { gender: initialGender } : {}),
            ...(initialReferral ? { referralSource: initialReferral } : {}),
            preferredCurrency: preferred,
            notifOrders: true,
            notifSubs: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          if (initialPhone) setProfilePhone(initialPhone);
          setProfilePhoneVerified(false);
          if (initialCountry) setProfileCountry(initialCountry);
          if (initialRegion) setProfileStateRegion(initialRegion);
          if (initialGender) setProfileGender(initialGender);
          if (initialReferral) setProfileReferralSource(initialReferral);
          setCurrencyState(preferred);
          try {
            localStorage.removeItem(pendingKey);
          } catch {
            // ignore
          }
        } else if (profileSnap.exists()) {
          const data = profileSnap.data();
          if (data.preferredCurrency) {
            setCurrencyState(data.preferredCurrency as CurrencyCode);
          }
          if (typeof data.phone === 'string' && data.phone) {
            setProfilePhone(data.phone);
          } else if (pendingMeta?.phoneE164 && nextUser.emailVerified) {
            await updateDoc(userRef, {
              phone: pendingMeta.phoneE164.slice(0, 32),
              preferredCurrency: pendingMeta.preferredCurrency || currency,
              ...(pendingMeta.countryOfResidence ? { countryOfResidence: pendingMeta.countryOfResidence.slice(0, 80) } : {}),
              ...(pendingMeta.stateRegion ? { stateRegion: pendingMeta.stateRegion.slice(0, 80) } : {}),
              ...(pendingMeta.gender ? { gender: pendingMeta.gender } : {}),
              ...(pendingMeta.referralSource ? { referralSource: pendingMeta.referralSource } : {}),
              updatedAt: serverTimestamp(),
            });
            setProfilePhone(pendingMeta.phoneE164);
            try {
              localStorage.removeItem(pendingKey);
            } catch {
              // ignore
            }
          }
          setProfilePhoneVerified(Boolean(data.phoneVerified));
          if (typeof data.countryOfResidence === 'string') setProfileCountry(data.countryOfResidence);
          if (typeof data.stateRegion === 'string') setProfileStateRegion(data.stateRegion);
          if (typeof data.gender === 'string') setProfileGender(data.gender as CustomerGenderOption);
          if (typeof data.referralSource === 'string') setProfileReferralSource(data.referralSource as CustomerReferralOption);
          if (typeof data.notifOrders === 'boolean') setNotifOrders(data.notifOrders);
          if (typeof data.notifSubs === 'boolean') setNotifSubs(data.notifSubs);
        } else if (pendingMeta) {
          if (pendingMeta.phoneE164) setProfilePhone(pendingMeta.phoneE164);
          if (pendingMeta.countryOfResidence) setProfileCountry(pendingMeta.countryOfResidence);
          if (pendingMeta.stateRegion) setProfileStateRegion(pendingMeta.stateRegion);
          if (pendingMeta.gender) setProfileGender(pendingMeta.gender);
          if (pendingMeta.referralSource) setProfileReferralSource(pendingMeta.referralSource);
        }
      } catch (err) {
        console.warn('Unable to sync user profile:', err);
      }

      // Load user addresses
      try {
        const addrSnap = await getDocs(
          query(collection(db, 'users', nextUser.uid, 'addresses'), limit(20)),
        );
        const loaded = addrSnap.docs.map((d) => {
          const data = d.data() as Omit<AddressRecord, 'id'> & { country?: string };
          return {
            id: d.id,
            ...data,
            country: normalizeAddressCountryToIso(data.country),
          };
        });
        setAddresses(loaded);
      } catch (err) {
        console.warn('Unable to load saved addresses:', err);
      }

      // Load orders (admin sees all, ordinary user strictly scoped to own userId)
      try {
        const ordersQuery = adminFlag
          ? query(collection(db, 'orders'), limit(50))
          : query(collection(db, 'orders'), where('userId', '==', nextUser.uid), limit(50));
        const orderSnap = await getDocs(ordersQuery);
        const loadedOrders = orderSnap.docs.map((d) => {
          const data = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            orderRef: String(data.orderRef || d.id),
            userId: String(data.userId || nextUser.uid),
            customerName: String(data.customerName || 'Customer'),
            customerEmail: String(data.customerEmail || ''),
            countryCode: (data.countryCode as CurrencyCode) || 'USD',
            gatewayCurrency: (data.gatewayCurrency as CurrencyCode) || 'USD',
            subtotalUsd: Number(data.subtotalUsd || 0),
            shippingUsd: Number(data.shippingUsd || 0),
            discountUsd: Number(data.discountUsd || 0),
            taxUsd: Number(data.taxUsd || 0),
            totalUsd: Number(data.totalUsd || 0),
            status: (data.status as OrderRecord['status']) || 'confirmed',
            paymentStatus: (data.paymentStatus as OrderPaymentStatus | undefined) || undefined,
            paymentProvider: (data.paymentProvider as PaymentProviderId | undefined) || undefined,
            transactionRef: typeof data.transactionRef === 'string' ? data.transactionRef : undefined,
            displayCurrency: (data.displayCurrency as CurrencyCode | undefined) || undefined,
            transactionCurrency: (data.transactionCurrency as CurrencyCode | undefined) || undefined,
            transactionAmount:
              typeof data.transactionAmount === 'number' ? data.transactionAmount : undefined,
            settlementCurrency: (data.settlementCurrency as CurrencyCode | undefined) || undefined,
            fulfilmentState: (data.fulfilmentState as FulfilmentState | undefined) || undefined,
            trackingStage: (data.trackingStage as TrackingStage | undefined) || undefined,
            trackingNumber: String(data.trackingNumber || 'OGS-TRACK-PENDING'),
            carrierName: typeof data.carrierName === 'string' ? data.carrierName : undefined,
            supplierOrderRef: typeof data.supplierOrderRef === 'string' ? data.supplierOrderRef : undefined,
            estimatedDeliveryWindow:
              typeof data.estimatedDeliveryWindow === 'string' ? data.estimatedDeliveryWindow : undefined,
            shippingAddressSummary:
              typeof data.shippingAddressSummary === 'string'
                ? data.shippingAddressSummary
                : undefined,
            itemTitles: Array.isArray(data.itemTitles) ? (data.itemTitles as string[]) : [],
            divisions: Array.isArray(data.divisions) ? (data.divisions as string[]) : ['Physical'],
            dateLabel: 'Synced',
          };
        });
        setOrders(loadedOrders);
      } catch (err) {
        console.warn('Unable to load orders:', err);
      }

      // Load tickets (admin sees all, ordinary user strictly scoped to own userId)
      try {
        const ticketsQuery = adminFlag
          ? query(collection(db, 'tickets'), limit(50))
          : query(collection(db, 'tickets'), where('userId', '==', nextUser.uid), limit(50));
        const tSnap = await getDocs(ticketsQuery);
        const loadedTickets = tSnap.docs.map((d) => {
          const data = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            ticketRef: String(data.ticketRef || d.id),
            userId: String(data.userId || nextUser.uid),
            subject: String(data.subject || ''),
            message: String(data.message || ''),
            category: typeof data.category === 'string' ? (data.category as SupportTicketCategory) : undefined,
            priority: typeof data.priority === 'string' ? (data.priority as SupportTicketPriority) : undefined,
            escalated: Boolean(data.escalated),
            orderRef: typeof data.orderRef === 'string' ? data.orderRef : undefined,
            source: data.source === 'ai_support' ? ('ai_support' as const) : ('manual' as const),
            status: (data.status as TicketRecord['status']) || 'open',
            updatedLabel: 'Synced',
          };
        });
        setTickets(loadedTickets);
      } catch (err) {
        console.warn('Unable to load tickets:', err);
      }

      // Admin-only collections
      if (adminFlag) {
        try {
          const rSnap = await getDocs(query(collection(db, 'refunds'), limit(50)));
          const loadedRefunds = rSnap.docs.map((d) => {
            const data = d.data() as Record<string, unknown>;
            return {
              id: d.id,
              refundRef: String(data.refundRef || d.id),
              orderRef: String(data.orderRef || ''),
              userId: String(data.userId || ''),
              itemTitle: String(data.itemTitle || ''),
              customerName: String(data.customerName || ''),
              market: (data.market as RefundRecord['market']) || 'US',
              reason: String(data.reason || ''),
              amountUsd: Number(data.amountUsd || 0),
              status: (data.status as RefundRecord['status']) || 'pending',
            };
          });
          setRefunds(loadedRefunds);
        } catch (err) {
          console.warn('Unable to load admin refunds:', err);
        }

        try {
          const cSnap = await getDocs(query(collection(db, 'coupons'), limit(25)));
          if (!cSnap.empty) {
            const loadedCoupons = cSnap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<CouponRecord, 'id'>),
            }));
            setCoupons([
              ...loadedCoupons,
              ...INITIAL_COUPONS.filter((ic) => !loadedCoupons.some((lc) => lc.code === ic.code)),
            ]);
          }
        } catch (err) {
          console.warn('Unable to load admin coupons:', err);
        }

        try {
          const revAllSnap = await getDocs(query(collection(db, 'reviews'), limit(60)));
          if (!revAllSnap.empty) {
            const loadedAllRevs = revAllSnap.docs.map((d) => {
              const data = d.data() as Record<string, unknown>;
              return {
                id: d.id,
                productId: String(data.productId || ''),
                userId: String(data.userId || ''),
                authorName: String(data.authorName || 'Customer'),
                rating: Number(data.rating || 5),
                title: String(data.title || ''),
                comment: String(data.comment || ''),
                verifiedPurchase: Boolean(data.verifiedPurchase),
                status: (data.status as ReviewRecord['status']) || 'published',
                dateLabel: 'Synced',
              };
            });
            setReviews([
              ...loadedAllRevs,
              ...INITIAL_REVIEWS.filter((ir) => !loadedAllRevs.some((lr) => lr.id === ir.id)),
            ]);
          }
        } catch {
          // Ignore non-fatal
        }

        try {
          const logSnap = await getDocs(query(collection(db, 'auditLogs'), limit(40)));
          const loadedLogs = logSnap.docs.map((d) => {
            const data = d.data() as Record<string, unknown>;
            return {
              id: d.id,
              actorUid: String(data.actorUid || ''),
              actorEmail: String(data.actorEmail || ''),
              action: String(data.action || ''),
              target: String(data.target || ''),
              details: String(data.details || ''),
              timestampLabel: 'Synced',
            };
          });
          setAuditLogs(loadedLogs);
        } catch {
          // Ignore non-fatal
        }
      } else {
        setRefunds([]);
        setAuditLogs([]);
      }
    });
    return () => unsub();
  }, []);

  const getIdToken = useCallback(async () => {
    if (!auth.currentUser) return null;
    try {
      return await auth.currentUser.getIdToken();
    } catch {
      return null;
    }
  }, []);

  const recordAuditLog = useCallback(
    async (action: string, target: string, details: string) => {
      if (!isAdmin || !user || !user.emailVerified) return;
      const id = sanitizeId(`log-${Date.now()}-${Math.floor(Math.random() * 999)}`);
      const entry: AuditLogRecord = {
        id,
        actorUid: user.uid,
        actorEmail: user.email || 'admin@ogsmarket.com',
        action: action.slice(0, 80),
        target: target.slice(0, 120),
        details: details.slice(0, 400),
        timestampLabel: 'Just now',
      };
      setAuditLogs((prev) => [entry, ...prev]);
      try {
        await setDoc(doc(db, 'auditLogs', id), {
          id,
          actorUid: user.uid,
          actorEmail: (user.email || 'admin@ogsmarket.com').slice(0, 160),
          action: entry.action,
          target: entry.target,
          details: entry.details,
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        console.warn('Audit log write skipped:', err);
      }
    },
    [isAdmin, user],
  );

  const refreshManagedPrices = useCallback(async () => {
    try {
      const res = await fetch('/api/pricing/catalog');
      if (!res.ok) return;
      const data = (await res.json()) as {
        products?: { productId: string; prices: { NGN: number; USD: number; GBP: number } }[];
      };
      if (Array.isArray(data.products)) {
        const map: Record<string, { NGN: number; USD: number; GBP: number }> = {};
        for (const p of data.products) {
          if (p?.productId && p.prices) {
            map[p.productId] = {
              NGN: Number(p.prices.NGN) || 0,
              USD: Number(p.prices.USD) || 0,
              GBP: Number(p.prices.GBP) || 0,
            };
          }
        }
        setManagedPrices(map);
      }
    } catch {
      // Fail quietly; checkout strictly validates on backend before charging.
    } finally {
      setManagedPricesLoaded(true);
    }
  }, []);

  useEffect(() => {
    void refreshManagedPrices();
  }, [refreshManagedPrices]);

  const setCurrency = useCallback(
    (code: CurrencyCode) => {
      const activeCode: CurrencyCode =
        code === 'NGN' || code === 'USD' || code === 'GBP' ? code : 'NGN';
      setCurrencyState(activeCode);
      if (user && user.emailVerified) {
        updateDoc(doc(db, 'users', user.uid), {
          preferredCurrency: activeCode,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
    },
    [user],
  );

  const resolveProductCurrencyPriceInfo = useCallback(
    (productId: string, curr?: CurrencyCode): { price: number; autoConverted: boolean } | null => {
      const target = (curr || currency) as CurrencyCode;
      if (target !== 'NGN' && target !== 'USD' && target !== 'GBP') return null;

      // 1. Always prefer explicit Admin-configured price in the selected currency first.
      const rec = managedPrices[productId];
      if (rec) {
        const val = Number(rec[target]);
        if (Number.isFinite(val) && val > 0) {
          return { price: val, autoConverted: false };
        }
      }

      // 2. If no explicit price is saved in the chosen currency, fall back cleanly via verified FX rates
      const catalogItem = products.find((p) => p.id === productId);
      if (rec) {
        for (const baseCurr of ['USD', 'GBP', 'NGN'] as const) {
          const baseVal = Number(rec[baseCurr]);
          if (Number.isFinite(baseVal) && baseVal > 0) {
            return {
              price: convertActiveCurrencyAmount(baseVal, baseCurr, target),
              autoConverted: baseCurr !== target,
            };
          }
        }
      }
      const usdVal = Number(catalogItem?.priceUsd || 0);
      if (Number.isFinite(usdVal) && usdVal > 0) {
        return {
          price: convertActiveCurrencyAmount(usdVal, 'USD', target),
          autoConverted: target !== 'USD',
        };
      }

      return null;
    },
    [managedPrices, currency, products],
  );

  const getProductCurrencyPrice = useCallback(
    (productId: string, curr?: CurrencyCode): number | null => {
      const resolved = resolveProductCurrencyPriceInfo(productId, curr);
      return resolved ? resolved.price : null;
    },
    [resolveProductCurrencyPriceInfo],
  );

  const isProductPriceAutoConverted = useCallback(
    (productId: string, curr?: CurrencyCode): boolean => {
      const resolved = resolveProductCurrencyPriceInfo(productId, curr);
      return Boolean(resolved?.autoConverted);
    },
    [resolveProductCurrencyPriceInfo],
  );

  const formatIndependentPrice = useCallback(
    (amount: number, curr?: CurrencyCode): string => {
      const target = (curr || currency) as CurrencyCode;
      if (target === 'NGN') return `₦${Math.round(amount).toLocaleString('en-NG')}`;
      if (target === 'GBP') return `£${amount.toFixed(2)}`;
      return `$${amount.toFixed(2)}`;
    },
    [currency],
  );

  const formatProductPrice = useCallback(
    (productId: string, curr?: CurrencyCode, _fallbackUsd?: number): string => {
      const target = (curr || currency) as CurrencyCode;
      if (target !== 'NGN' && target !== 'USD' && target !== 'GBP') {
        return `Unavailable in ${target}`;
      }
      const price = getProductCurrencyPrice(productId, target);
      if (price === null) {
        return managedPricesLoaded ? `Unavailable in ${target}` : 'Loading price...';
      }
      return formatIndependentPrice(price, target);
    },
    [currency, getProductCurrencyPrice, formatIndependentPrice, managedPricesLoaded],
  );

  const toggleMarketActive = useCallback(
    async (code: CurrencyCode) => {
      if (!isAdmin || !user || !user.emailVerified) {
        showToast('403 Forbidden: Super Administrator privileges required');
        return;
      }
      const next: MarketConfigMap = { ...activeMarkets, [code]: !activeMarkets[code] };
      setActiveMarkets(next);
      try {
        await setDoc(doc(db, 'marketplaceConfig', 'settings'), {
          ...next,
          promoBannerEnabled,
          promoBannerCode: promoBannerCode.slice(0, 32),
          updatedAt: serverTimestamp(),
        });
        await recordAuditLog(
          'MARKET_STATUS_TOGGLED',
          `marketplaceConfig/${code}`,
          `${CURRENCIES[code].country} set to ${next[code] ? 'Active' : 'Paused'}`,
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'marketplaceConfig/settings');
      }
      showToast(
        `${CURRENCIES[code].country} market ${next[code] ? 'activated' : 'paused'}`,
      );
    },
    [activeMarkets, promoBannerEnabled, promoBannerCode, isAdmin, user, recordAuditLog, showToast],
  );

  const updatePromoCampaign = useCallback(
    async (enabled: boolean, code: string) => {
      if (!isAdmin || !user || !user.emailVerified) {
        showToast('403 Forbidden: Super Administrator privileges required');
        return;
      }
      const cleanCode = code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32) || 'OGS15';
      setPromoBannerEnabled(enabled);
      setPromoBannerCode(cleanCode);
      try {
        await setDoc(doc(db, 'marketplaceConfig', 'settings'), {
          ...activeMarkets,
          promoBannerEnabled: enabled,
          promoBannerCode: cleanCode,
          updatedAt: serverTimestamp(),
        });
        await recordAuditLog(
          'CAMPAIGN_UPDATED',
          'marketplaceConfig/promo',
          `Promo banner ${enabled ? 'enabled' : 'disabled'} (${cleanCode})`,
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'marketplaceConfig/settings');
      }
      showToast('Promotional campaign settings saved');
    },
    [activeMarkets, isAdmin, user, recordAuditLog, showToast],
  );

  const signInWithGoogle = useCallback(
    async (selectAccount = true): Promise<AuthActionResult> => {
      try {
        const provider = selectAccount
          ? (() => {
              const p = new GoogleAuthProvider();
              p.setCustomParameters({ prompt: 'select_account' });
              return p;
            })()
          : googleProvider;
        const cred = await signInWithPopup(auth, provider);
        setSignedOutNotice(false);
        showToast(`Signed in as ${cred.user.displayName || cred.user.email}`);
        return { ok: true, needsEmailVerification: !cred.user.emailVerified };
      } catch (err: unknown) {
        const code =
          typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code || '')
            : '';
        if (code === 'auth/account-exists-with-different-credential') {
          const email =
            typeof err === 'object' && err !== null && 'customData' in err
              ? String((err as { customData?: { email?: string } }).customData?.email || '')
              : '';
          const gCred = err ? GoogleAuthProvider.credentialFromError(err as Parameters<typeof GoogleAuthProvider.credentialFromError>[0]) : null;
          if (gCred && email) {
            setPendingGoogleCredential(gCred);
            setPendingGoogleLinkEmail(email);
          }
          return {
            ok: false,
            code,
            error: 'An account already exists with this email using a password. Sign in with your password below to safely link your Google account.',
          };
        }
        if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
          const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
          if (isMobile) {
            try {
              const redirectProvider = new GoogleAuthProvider();
              redirectProvider.setCustomParameters({ prompt: 'select_account' });
              await signInWithRedirect(auth, redirectProvider);
              return { ok: true };
            } catch {
              return {
                ok: false,
                code,
                error: 'Google redirect sign-in was blocked by this browser. Please allow redirects or sign in with email and password.',
              };
            }
          }
          return {
            ok: false,
            code,
            error: 'Your browser blocked the Google sign-in popup. Please allow popups for this site and try again.',
          };
        }
        if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
          return {
            ok: false,
            code,
            error: 'Google sign-in was cancelled before completing.',
          };
        }
        if (code === 'auth/network-request-failed') {
          return {
            ok: false,
            code,
            error: 'Network error communicating with Google. Please check your connection and try again.',
          };
        }
        const msg = err instanceof Error ? err.message : 'Unable to complete Google sign-in.';
        return { ok: false, code, error: msg };
      }
    },
    [showToast],
  );

  const mapFirebaseAuthError = (err: unknown, fallback: string): string => {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    switch (code) {
      case 'auth/operation-not-allowed':
        return 'Email/Password sign-in is not yet enabled in Firebase Console (Authentication > Sign-in method). You can continue with Google Sign-In or enable Email/Password in Firebase Console.';
      case 'auth/email-already-in-use':
        return 'An account with this email address already exists. Please sign in or reset your password.';
      case 'auth/invalid-email':
        return 'Please enter a valid email address.';
      case 'auth/weak-password':
        return 'Password is too weak. Use at least 8 characters with uppercase, lowercase, and a number.';
      case 'auth/invalid-credential':
      case 'auth/wrong-password':
      case 'auth/user-not-found':
        return 'Incorrect email address or password. Please check your credentials or use Forgot Password.';
      case 'auth/too-many-requests':
        return 'Too many attempts. Please wait a few minutes before trying again.';
      case 'auth/network-request-failed':
        return 'Network error communicating with Firebase Authentication.';
      default:
        return err instanceof Error && err.message ? err.message : fallback;
    }
  };

  const registerWithEmail = useCallback(
    async (payload: {
      fullName: string;
      email: string;
      password: string;
      countryCurrency: CurrencyCode;
      countryOfResidence?: string;
      stateRegion?: string;
      phoneE164: string;
      gender?: CustomerGenderOption;
      referralSource?: CustomerReferralOption;
    }): Promise<AuthActionResult> => {
      try {
        const cleanName = payload.fullName.trim().slice(0, 100);
        const cleanEmail = payload.email.trim().toLowerCase();
        const cleanPhone = payload.phoneE164.trim().slice(0, 32);
        const cleanCountry = (payload.countryOfResidence || '').trim().slice(0, 80);
        const cleanRegion = (payload.stateRegion || '').trim().slice(0, 80);
        const cleanGender = payload.gender || '';
        const cleanReferral = payload.referralSource || '';

        const cred = await createUserWithEmailAndPassword(auth, cleanEmail, payload.password);
        await updateProfile(cred.user, { displayName: cleanName });

        // Reserve phone atomically on server (never treats unverified phone as verified)
        if (cleanPhone) {
          try {
            const idToken = await cred.user.getIdToken();
            const reserveRes = await fetch('/api/customer/auth/phone/reserve', {
              method: 'POST',
              credentials: 'include',
              headers: {
                Authorization: `Bearer ${idToken}`,
                'Content-Type': 'application/json',
                'X-Requested-With': 'OGSMarket',
              },
              body: JSON.stringify({ phoneE164: cleanPhone }),
            });
            if (reserveRes.status === 409) {
              const rBody = (await reserveRes.json().catch(() => ({}))) as { error?: string };
              showToast(rBody.error || 'That phone number is already registered with another account.');
            }
          } catch {
            // Non-blocking best-effort reservation during initial signup
          }
        }

        try {
          localStorage.setItem(
            `ogs_pending_profile_${cred.user.uid}`,
            JSON.stringify({
              phoneE164: cleanPhone,
              preferredCurrency: payload.countryCurrency,
              fullName: cleanName,
              countryOfResidence: cleanCountry,
              stateRegion: cleanRegion,
              gender: cleanGender,
              referralSource: cleanReferral,
            }),
          );
        } catch {
          // ignore
        }

        setProfilePhone(cleanPhone);
        setProfilePhoneVerified(false);
        setProfileCountry(cleanCountry);
        setProfileStateRegion(cleanRegion);
        setProfileGender(cleanGender);
        setProfileReferralSource(cleanReferral);
        setCurrencyState(payload.countryCurrency);
        setSignedOutNotice(false);

        if (cred.user.emailVerified) {
          await setDoc(doc(db, 'users', cred.user.uid), {
            uid: cred.user.uid,
            displayName: cleanName || 'OGS Customer',
            email: cleanEmail.slice(0, 160),
            phone: cleanPhone,
            phoneVerified: false,
            ...(cleanCountry ? { countryOfResidence: cleanCountry } : {}),
            ...(cleanRegion ? { stateRegion: cleanRegion } : {}),
            ...(cleanGender ? { gender: cleanGender } : {}),
            ...(cleanReferral ? { referralSource: cleanReferral } : {}),
            preferredCurrency: payload.countryCurrency,
            notifOrders: true,
            notifSubs: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          showToast(`Welcome to OGS Market, ${cleanName}!`);
          return { ok: true, needsEmailVerification: false };
        }

        try {
          await sendEmailVerification(cred.user);
        } catch {
          // Verification email delivery may fail if sender quota reached; still inform user honestly
        }
        showToast('Account created! Please verify your email address.');
        return { ok: true, needsEmailVerification: true };
      } catch (err: unknown) {
        const error = mapFirebaseAuthError(err, 'Unable to create your account.');
        return { ok: false, error };
      }
    },
    [showToast],
  );

  const signInWithEmail = useCallback(
    async (email: string, password: string): Promise<AuthActionResult> => {
      try {
        const cleanEmail = email.trim().toLowerCase();
        const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
        setSignedOutNotice(false);

        let linkedGoogle = false;
        if (
          pendingGoogleCredential &&
          (!pendingGoogleLinkEmail || pendingGoogleLinkEmail.toLowerCase() === cleanEmail)
        ) {
          try {
            await linkWithCredential(cred.user, pendingGoogleCredential);
            linkedGoogle = true;
            setPendingGoogleCredential(null);
            setPendingGoogleLinkEmail(null);
            showToast('Signed in and linked your Google account safely!');
          } catch {
            // Leave account signed in even if linking failed
          }
        }
        if (!linkedGoogle) {
          showToast(`Signed in as ${cred.user.displayName || cred.user.email}`);
        }
        return {
          ok: true,
          needsEmailVerification: !cred.user.emailVerified,
          linkedGoogle,
        };
      } catch (err: unknown) {
        return {
          ok: false,
          error: mapFirebaseAuthError(err, 'Unable to sign in with email and password.'),
        };
      }
    },
    [pendingGoogleCredential, pendingGoogleLinkEmail, showToast],
  );

  // Non-enumerating, rate-limited password reset request
  const sendPasswordReset = useCallback(
    async (email: string): Promise<AuthActionResult> => {
      const cleanEmail = email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        return { ok: false, error: 'Please enter a valid email address.' };
      }
      try {
        const gateRes = await fetch('/api/customer/auth/password-reset-gate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OGSMarket' },
          body: JSON.stringify({ email: cleanEmail }),
        });
        if (gateRes.status === 429) {
          const body = (await gateRes.json().catch(() => ({}))) as { error?: string };
          return {
            ok: false,
            code: 'RATE_LIMITED',
            error: body.error || 'Too many password reset requests. Please wait a few minutes.',
          };
        }
      } catch {
        // Proceed with Firebase call even if gate check is momentarily unreachable
      }
      try {
        await sendPasswordResetEmail(auth, cleanEmail, {
          url: `${window.location.origin}/?from=password-reset`,
          handleCodeInApp: false,
        });
      } catch (err: unknown) {
        const code =
          typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code || '')
            : '';
        // Deliberately swallow user-not-found to prevent account enumeration
        if (code && code !== 'auth/user-not-found') {
          if (code === 'auth/too-many-requests' || code === 'auth/invalid-email' || code === 'auth/network-request-failed') {
            return {
              ok: false,
              code,
              error: mapFirebaseAuthError(err, 'Unable to send password reset email.'),
            };
          }
        }
      }
      const genericMsg =
        'If an account exists for that email address, a password reset link has been sent. Please check your inbox and spam folder.';
      showToast('Password reset link requested');
      return { ok: true, message: genericMsg };
    },
    [showToast],
  );

  const resendVerificationEmail = useCallback(async (): Promise<AuthActionResult> => {
    if (!auth.currentUser) {
      return { ok: false, error: 'Please sign in first.' };
    }
    try {
      await sendEmailVerification(auth.currentUser);
      showToast('Verification email sent');
      return { ok: true };
    } catch (err: unknown) {
      return {
        ok: false,
        error: mapFirebaseAuthError(err, 'Unable to send verification email.'),
      };
    }
  }, [showToast]);

  const refreshAuthSession = useCallback(async (): Promise<boolean> => {
    if (!auth.currentUser) return false;
    try {
      await auth.currentUser.reload();
      const refreshed = auth.currentUser;
      setUser(refreshed);
      if (refreshed.emailVerified) {
        const pendingKey = `ogs_pending_profile_${refreshed.uid}`;
        const pendingMeta = readLocalJson<{
          phoneE164?: string;
          preferredCurrency?: CurrencyCode;
          fullName?: string;
          countryOfResidence?: string;
          stateRegion?: string;
          gender?: CustomerGenderOption;
          referralSource?: CustomerReferralOption;
        } | null>(pendingKey, null);
        const userRef = doc(db, 'users', refreshed.uid);
        const snap = await getDoc(userRef);
        if (!snap.exists()) {
          await setDoc(userRef, {
            uid: refreshed.uid,
            displayName: (pendingMeta?.fullName || refreshed.displayName || 'OGS Customer').slice(0, 100),
            email: (refreshed.email || 'customer@example.com').slice(0, 160),
            ...(pendingMeta?.phoneE164 ? { phone: pendingMeta.phoneE164.slice(0, 32) } : {}),
            phoneVerified: false,
            ...(pendingMeta?.countryOfResidence ? { countryOfResidence: pendingMeta.countryOfResidence.slice(0, 80) } : {}),
            ...(pendingMeta?.stateRegion ? { stateRegion: pendingMeta.stateRegion.slice(0, 80) } : {}),
            ...(pendingMeta?.gender ? { gender: pendingMeta.gender } : {}),
            ...(pendingMeta?.referralSource ? { referralSource: pendingMeta.referralSource } : {}),
            preferredCurrency: pendingMeta?.preferredCurrency || currency,
            notifOrders: true,
            notifSubs: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        try {
          localStorage.removeItem(pendingKey);
        } catch {
          // ignore
        }
        setCustomerSecurity((prev) => ({ ...prev, emailVerified: true }));
        showToast('Email verification confirmed!');
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, [currency, showToast]);

  const adminFetch = useCallback(
    async (url: string, init: RequestInit = {}): Promise<Response> => {
      const headers = new Headers(init.headers || undefined);
      headers.set('X-Requested-With', 'OGSMarket');
      if (adminCsrfToken && !headers.has('X-OGS-CSRF')) {
        headers.set('X-OGS-CSRF', adminCsrfToken);
      }
      if (init.body && !headers.has('Content-Type') && typeof init.body === 'string') {
        headers.set('Content-Type', 'application/json');
      }
      if (auth.currentUser && !headers.has('Authorization')) {
        try {
          const idToken = await auth.currentUser.getIdToken();
          if (idToken) headers.set('Authorization', `Bearer ${idToken}`);
        } catch {
          // Let server reject unauthenticated request
        }
      }
      const res = await fetch(url, {
        ...init,
        credentials: 'include',
        headers,
      });
      if (res.status === 401) {
        try {
          const clone = await res.clone().json() as { code?: string };
          if (clone?.code === 'ADMIN_SESSION_REQUIRED') {
            setAdminSessionVerified(false);
            setAdminCsrfToken(null);
          }
        } catch {
          // ignore non-JSON 401 bodies
        }
      }
      return res;
    },
    [adminCsrfToken],
  );

  const customerFetch = useCallback(
    async (url: string, init: RequestInit = {}): Promise<Response> => {
      const headers = new Headers(init.headers || undefined);
      headers.set('X-Requested-With', 'OGSMarket');
      if (customerSecurity.csrfToken && !headers.has('x-ogs-cust-csrf')) {
        headers.set('x-ogs-cust-csrf', customerSecurity.csrfToken);
      }
      if (init.body && !headers.has('Content-Type') && typeof init.body === 'string') {
        headers.set('Content-Type', 'application/json');
      }
      if (auth.currentUser && !headers.has('Authorization')) {
        try {
          const idToken = await auth.currentUser.getIdToken();
          if (idToken) headers.set('Authorization', `Bearer ${idToken}`);
        } catch {
          // Let server respond 401
        }
      }
      const res = await fetch(url, {
        ...init,
        credentials: 'include',
        headers,
      });
      if (res.status === 401) {
        try {
          const clone = (await res.clone().json()) as { code?: string };
          if (clone?.code === 'TOKEN_REVOKED' || clone?.code === 'INVALID_TOKEN') {
            setCustomerSecurity((prev) => ({
              ...prev,
              sessionActive: false,
              sessionExpired: true,
              tokenRevoked: clone.code === 'TOKEN_REVOKED',
            }));
          }
        } catch {
          // ignore
        }
      }
      return res;
    },
    [customerSecurity.csrfToken],
  );

  const refreshCustomerSecurity = useCallback(async (): Promise<CustomerSecurityState | null> => {
    if (!auth.currentUser) return null;
    try {
      const res = await customerFetch('/api/customer/auth/status');
      if (!res.ok) return null;
      const snap = (await res.json()) as Partial<CustomerSecurityState>;
      const next: CustomerSecurityState = {
        ...DEFAULT_CUSTOMER_SECURITY,
        ...snap,
        loaded: true,
        emailVerified: auth.currentUser.emailVerified,
        singleAccountWarning: customerSecurity.singleAccountWarning,
      };
      setCustomerSecurity(next);
      return next;
    } catch {
      return null;
    }
  }, [customerFetch, customerSecurity.singleAccountWarning]);

  const registerCustomerSession = useCallback(
    async (options?: {
      confirmReplaceDevice?: boolean;
      deviceLabel?: string;
    }): Promise<{ ok: boolean; conflict?: CustomerDeviceSummary; error?: string; code?: string }> => {
      if (!auth.currentUser) {
        return { ok: false, error: 'Please sign in first.' };
      }
      try {
        const res = await customerFetch('/api/customer/auth/session/register', {
          method: 'POST',
          body: JSON.stringify({
            confirmReplaceDevice: Boolean(options?.confirmReplaceDevice),
            deviceLabel: options?.deviceLabel,
          }),
        });
        const body = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          code?: string;
          error?: string;
          csrfToken?: string | null;
          singleAccountWarning?: string | null;
          currentDevice?: CustomerDeviceSummary;
          security?: Partial<CustomerSecurityState>;
        };
        if (res.status === 409 && body.code === 'DEVICE_REPLACEMENT_REQUIRED') {
          setCustomerSecurity((prev) => ({
            ...prev,
            loaded: true,
            sessionActive: false,
            otherDeviceConflict: body.currentDevice || null,
          }));
          return {
            ok: false,
            code: body.code,
            conflict: body.currentDevice,
            error: body.error,
          };
        }
        if (!res.ok) {
          return { ok: false, code: body.code, error: body.error || 'Could not verify device session.' };
        }
        setCustomerSecurity({
          ...DEFAULT_CUSTOMER_SECURITY,
          ...(body.security || {}),
          loaded: true,
          emailVerified: auth.currentUser.emailVerified,
          sessionActive: true,
          sessionExpired: false,
          otherDeviceConflict: null,
          csrfToken: body.csrfToken || body.security?.csrfToken || null,
          singleAccountWarning: body.singleAccountWarning || null,
        });
        return { ok: true };
      } catch {
        return { ok: false, error: 'Network error while registering trusted device.' };
      }
    },
    [customerFetch],
  );

  const signOutUser = useCallback(async () => {
    try {
      await fetch('/api/customer/auth/session/logout', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'X-Requested-With': 'OGSMarket',
          ...(customerSecurity.csrfToken ? { 'x-ogs-cust-csrf': customerSecurity.csrfToken } : {}),
        },
      });
    } catch {
      // Best-effort customer session revocation
    }
    try {
      await fetch('/api/admin/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'X-Requested-With': 'OGSMarket',
          ...(adminCsrfToken ? { 'X-OGS-CSRF': adminCsrfToken } : {}),
        },
      });
    } catch {
      // Best-effort server admin session revocation
    }
    await signOut(auth);
    setIsAdmin(false);
    setAdminSessionVerified(false);
    setAdminCsrfToken(null);
    setCustomerSecurity(DEFAULT_CUSTOMER_SECURITY);
    setSignedOutNotice(true);
    showToast('You have signed out safely');
    navigate('auth');
  }, [adminCsrfToken, customerSecurity.csrfToken, navigate, showToast]);

  const addToCart = useCallback(
    (item: CartEntry) => {
      const catalogItem = products.find((p) => p.id === item.productId);
      if (catalogItem && catalogItem.division === 'physical' && catalogItem.stockCount <= 0) {
        showToast(`"${catalogItem.title}" is currently out of stock / unavailable.`);
        return;
      }
      setCart((prev) => {
        const existing = prev.find((c) => c.productId === item.productId);
        const desiredQty = (existing?.qty || 0) + item.qty;
        if (catalogItem && catalogItem.division === 'physical' && desiredQty > catalogItem.stockCount) {
          showToast(`Only ${catalogItem.stockCount} unit(s) of "${catalogItem.title}" available in stock.`);
          return prev;
        }
        if (existing) {
          return prev.map((c) =>
            c.productId === item.productId ? { ...c, qty: c.qty + item.qty } : c,
          );
        }
        return [...prev, item];
      });
      trackMarketingEvent({
        eventType: 'add_to_cart',
        path: `/product/${encodeURIComponent(item.productId)}`,
        productId: item.productId,
        marketCode: mapCurrencyToMarketCode(currency),
      });
      showToast(`Added "${item.title}" to cart`);
    },
    [products, showToast, currency],
  );

  const startDirectCheckout = useCallback(
    (item: CartEntry) => {
      setDirectCheckoutItem(item);
      trackMarketingEvent({
        eventType: 'add_to_cart',
        path: `/product/${encodeURIComponent(item.productId)}`,
        productId: item.productId,
        marketCode: mapCurrencyToMarketCode(currency),
      });
      navigate('checkout');
    },
    [currency, navigate],
  );

  const clearDirectCheckout = useCallback(() => {
    setDirectCheckoutItem(null);
  }, []);

  const updateCartQty = useCallback(
    (productId: string, delta: number) => {
      const catalogItem = products.find((p) => p.id === productId);
      setCart((prev) =>
        prev.map((c) => {
          if (c.productId !== productId) return c;
          const nextQty = Math.max(1, c.qty + delta);
          if (
            delta > 0 &&
            catalogItem &&
            catalogItem.division === 'physical' &&
            nextQty > catalogItem.stockCount
          ) {
            showToast(
              catalogItem.stockCount <= 0
                ? `"${catalogItem.title}" is currently out of stock / unavailable.`
                : `Only ${catalogItem.stockCount} unit(s) of "${catalogItem.title}" available in stock.`,
            );
            return c;
          }
          return { ...c, qty: nextQty };
        }),
      );
    },
    [products, showToast],
  );

  const removeFromCart = useCallback(
    (productId: string) => {
      setCart((prev) => prev.filter((c) => c.productId !== productId));
      showToast('Item removed from cart');
    },
    [showToast],
  );

  const clearCart = useCallback(() => {
    setCart([]);
    showToast('Cart cleared');
  }, [showToast]);

  const saveForLater = useCallback(
    (productId: string) => {
      setCart((prev) => {
        const found = prev.find((c) => c.productId === productId);
        if (found) {
          setSavedCart((s) =>
            s.some((x) => x.productId === found.productId) ? s : [...s, found],
          );
        }
        return prev.filter((c) => c.productId !== productId);
      });
      showToast('Saved item for later');
    },
    [showToast],
  );

  const moveToCart = useCallback(
    (productId: string) => {
      const catalogItem = products.find((p) => p.id === productId);
      if (catalogItem && catalogItem.division === 'physical' && catalogItem.stockCount <= 0) {
        showToast(`"${catalogItem.title}" is currently out of stock / unavailable.`);
        return;
      }
      setSavedCart((prev) => {
        const found = prev.find((c) => c.productId === productId);
        if (found) {
          setCart((c) =>
            c.some((x) => x.productId === found.productId) ? c : [...c, found],
          );
        }
        return prev.filter((c) => c.productId !== productId);
      });
      showToast('Moved item back to cart');
    },
    [products, showToast],
  );

  const toggleWishlist = useCallback(
    (productId: string) => {
      setWishlistIds((prev) => {
        const exists = prev.includes(productId);
        const next = exists ? prev.filter((id) => id !== productId) : [...prev, productId];
        showToast(exists ? 'Removed from wishlist' : 'Saved to wishlist');
        return next;
      });
    },
    [showToast],
  );

  const toggleCompare = useCallback(
    (productId: string) => {
      setCompareIds((prev) => {
        if (prev.includes(productId)) {
          showToast('Removed from comparison');
          return prev.filter((id) => id !== productId);
        }
        if (prev.length >= 4) {
          showToast('Compare up to 4 products at a time');
          return prev;
        }
        showToast('Added to product comparison');
        return [...prev, productId];
      });
    },
    [showToast],
  );

  const clearCompare = useCallback(() => {
    setCompareIds([]);
    showToast('Comparison tray cleared');
  }, [showToast]);

  const trackViewed = useCallback((productId: string) => {
    setRecentlyViewedIds((prev) => [productId, ...prev.filter((id) => id !== productId)].slice(0, 6));
  }, []);

  const validateCoupon = useCallback(
    async (rawCode: string): Promise<CouponRecord | null> => {
      const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
      if (!code) return null;
      const localMatch = coupons.find((c) => c.code === code);
      if (localMatch) return localMatch.active ? localMatch : null;
      try {
        const snap = await getDoc(doc(db, 'coupons', code));
        if (snap.exists()) {
          const data = snap.data() as Omit<CouponRecord, 'id'>;
          if (data.active) return { id: snap.id, ...data };
        }
      } catch {
        // Fallback to local
      }
      return null;
    },
    [coupons],
  );

  const placeOrder: StoreContextValue['placeOrder'] = useCallback(
    async (payload) => {
      const orderRef =
        payload.orderRef || `OGS-2026-${Math.floor(10000 + Math.random() * 89999)}`;
      const sourceItems =
        Array.isArray(payload.itemsOverride) && payload.itemsOverride.length > 0
          ? payload.itemsOverride
          : cart;
      const itemTitles = sourceItems.map((c) => c.title).slice(0, 25);
      const divisions = Array.from(new Set(sourceItems.map((c) => c.division))).slice(0, 10);
      const hasPhysical = divisions.includes('physical');
      const trackingNumber = hasPhysical
        ? `DHL-${Math.floor(1000 + Math.random() * 8999)}-${payload.countryCode}`
        : `DIGI-${orderRef}`;
      const orderStatus: OrderRecord['status'] = payload.status || 'pending_payment';
      const paymentStatus: OrderPaymentStatus = payload.paymentStatus || 'pending';
      const fulfilmentState: FulfilmentState = payload.fulfilmentState || 'locked_unpaid';

      const record: OrderRecord = {
        id: orderRef,
        orderRef,
        userId: user?.uid || 'guest',
        customerName: payload.customerName.slice(0, 120),
        customerEmail: payload.customerEmail.slice(0, 160),
        countryCode: payload.countryCode,
        gatewayCurrency: payload.gatewayCurrency,
        subtotalUsd: Number(payload.subtotalUsd.toFixed(2)),
        shippingUsd: Number(payload.shippingUsd.toFixed(2)),
        discountUsd: Number(payload.discountUsd.toFixed(2)),
        taxUsd: Number(payload.taxUsd.toFixed(2)),
        totalUsd: Number(payload.totalUsd.toFixed(2)),
        status: orderStatus,
        paymentStatus,
        paymentProvider: payload.paymentProvider,
        transactionRef: payload.transactionRef,
        displayCurrency: payload.displayCurrency,
        transactionCurrency: payload.transactionCurrency,
        transactionAmount: payload.transactionAmount,
        settlementCurrency: payload.settlementCurrency,
        fulfilmentState,
        trackingStage: payload.trackingStage,
        trackingNumber,
        carrierName: payload.carrierName,
        supplierOrderRef: payload.supplierOrderRef,
        estimatedDeliveryWindow: payload.estimatedDeliveryWindow,
        shippingAddressSummary: payload.shippingAddressSummary.slice(0, 280),
        itemTitles: itemTitles.length > 0 ? itemTitles : ['OGS Market Order'],
        divisions: divisions.length > 0 ? divisions : ['physical'],
        dateLabel: 'Just now',
        primaryImageUrl: sourceItems[0]?.imageUrl,
      };

      // Order creation and authoritative payment, status, fulfilment, and amount writes
      // are performed exclusively by the server via the Firebase Admin SDK after verified
      // payment initialization, webhook confirmation, or verify calls.
      if (user && user.emailVerified) {
        setOrders((prev) => [record, ...prev.filter((o) => o.id !== record.id)]);
      }
      if (payload.clearCartOnCreate !== false && paymentStatus === 'paid') {
        setCart([]);
      }
      showToast(
        paymentStatus === 'paid'
          ? `Payment verified — Order ${orderRef} confirmed`
          : `Order ${orderRef} created (awaiting payment verification)`,
      );
      return record;
    },
    [cart, user, showToast],
  );

  const updateOrderPaymentResult: StoreContextValue['updateOrderPaymentResult'] = useCallback(
    async (orderId, patch) => {
      // Never write payment, status, fulfilment, or amount fields from the browser client.
      // Authoritative Firestore updates are written exclusively by the backend after verified
      // Flutterwave webhook or verify API confirmation.
      setOrders((prev) =>
        prev.map((o) =>
          o.id === orderId || o.orderRef === orderId
            ? {
                ...o,
                status: patch.status,
                paymentStatus: patch.paymentStatus,
                fulfilmentState: patch.fulfilmentState,
                trackingStage: patch.trackingStage || o.trackingStage,
                carrierName: patch.carrierName || o.carrierName,
                supplierOrderRef: patch.supplierOrderRef || o.supplierOrderRef,
                estimatedDeliveryWindow: patch.estimatedDeliveryWindow || o.estimatedDeliveryWindow,
                paymentProvider: patch.paymentProvider || o.paymentProvider,
                transactionRef: patch.transactionRef || o.transactionRef,
                displayCurrency: patch.displayCurrency || o.displayCurrency,
                transactionCurrency: patch.transactionCurrency || o.transactionCurrency,
                transactionAmount:
                  typeof patch.transactionAmount === 'number'
                    ? patch.transactionAmount
                    : o.transactionAmount,
                settlementCurrency: patch.settlementCurrency || o.settlementCurrency,
              }
            : o,
        ),
      );
      if (patch.paymentStatus === 'paid' && !patch.preserveCart) {
        setCart([]);
      }
    },
    [],
  );

  const cancelOrder = useCallback(
    async (orderId: string) => {
      if (!user || !user.emailVerified) {
        showToast('Please sign in with a verified account to request order cancellation.');
        return;
      }
      try {
        const token = await user.getIdToken();
        const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/request-cancellation`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ reason: 'Customer requested cancellation' }),
        });
        const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; message?: string };
        if (!res.ok || data.ok === false) {
          showToast(data.error || 'Could not submit cancellation request.');
          return;
        }
        showToast(data.message || `Cancellation requested for order ${orderId}`);
      } catch {
        showToast('Network error submitting cancellation request. Please try again.');
      }
    },
    [user, showToast],
  );

  const requestRefund: StoreContextValue['requestRefund'] = useCallback(
    async (payload) => {
      if (!user || !user.emailVerified) {
        showToast('Please sign in with a verified account to request a refund.');
        return;
      }
      const cleanReason = payload.reason.trim().slice(0, 300) || 'Customer refund request';
      try {
        const idToken = await user.getIdToken();
        const resp = await fetch('/api/refunds', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            orderRef: payload.orderRef,
            itemTitle: payload.itemTitle.slice(0, 140),
            market: payload.market,
            reason: cleanReason,
            amountUsd: Number(payload.amountUsd.toFixed(2)),
          }),
        });
        const data = (await resp.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          refund?: {
            refundRef: string;
            orderRef: string;
            userId: string;
            itemTitle: string;
            customerName: string;
            market: string;
            reason: string;
            amountUsd: number;
            status: RefundRecord['status'];
          };
        };
        if (!resp.ok || !data.ok || !data.refund) {
          showToast(data.error || 'Unable to submit refund request. Please try again.');
          return;
        }
        const entry: RefundRecord = {
          id: data.refund.refundRef,
          refundRef: data.refund.refundRef,
          orderRef: data.refund.orderRef,
          userId: data.refund.userId,
          itemTitle: data.refund.itemTitle,
          customerName: data.refund.customerName,
          market: data.refund.market as RefundRecord['market'],
          reason: data.refund.reason,
          amountUsd: data.refund.amountUsd,
          status: data.refund.status,
        };
        setRefunds((prev) => [entry, ...prev]);
        showToast(`Refund request ${entry.refundRef} submitted for Super Admin review`);
      } catch {
        showToast('Network error submitting refund request. Please try again.');
      }
    },
    [user, showToast],
  );

  const submitReview: StoreContextValue['submitReview'] = useCallback(
    async (payload) => {
      const targetProd = products.find((p) => p.id === payload.productId);
      const cleanTitle = payload.title.trim().slice(0, 120);
      const cleanComment = payload.comment.trim().slice(0, 1000);
      const cleanRating = Math.min(5, Math.max(1, Math.round(payload.rating)));
      if (!cleanTitle || !cleanComment) return;

      if (user && user.emailVerified) {
        try {
          const idToken = await user.getIdToken();
          const resp = await fetch('/api/reviews', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({
              productId: payload.productId,
              productTitle: targetProd?.title,
              rating: cleanRating,
              title: cleanTitle,
              comment: cleanComment,
            }),
          });
          const data = (await resp.json().catch(() => ({}))) as {
            ok?: boolean;
            code?: string;
            error?: string;
            review?: {
              id: string;
              productId: string;
              userId: string;
              authorName: string;
              rating: number;
              title: string;
              comment: string;
              verifiedPurchase: boolean;
              status: 'published';
            };
          };
          if (!resp.ok || !data.ok || !data.review) {
            showToast(data.error || 'Unable to submit review. Please try again.');
            return;
          }
          const entry: ReviewRecord = {
            ...data.review,
            dateLabel: 'Just now',
          };
          setReviews((prev) => [entry, ...prev]);
          showToast(
            entry.verifiedPurchase
              ? 'Verified purchase review submitted'
              : 'Review submitted',
          );
          return;
        } catch {
          showToast('Network error submitting review. Please try again.');
          return;
        }
      }

      // Guest / unverified local preview fallback (never persisted to Firestore)
      const id = sanitizeId(`rev-${payload.productId}-${Date.now()}`);
      const entry: ReviewRecord = {
        id,
        productId: payload.productId,
        userId: user?.uid || 'demo-user',
        authorName: (user?.displayName || 'Guest Customer').slice(0, 100),
        rating: cleanRating,
        title: cleanTitle,
        comment: cleanComment,
        verifiedPurchase: false,
        status: 'published',
        dateLabel: 'Just now',
      };
      setReviews((prev) => [entry, ...prev]);
      showToast('Review added locally (sign in with a verified account to publish).');
    },
    [products, user, showToast],
  );

  const moderateReview = useCallback(
    async (reviewId: string, status: 'published' | 'held') => {
      if (!isAdmin || !user || !user.emailVerified) {
        showToast('403 Forbidden: Super Administrator privileges required');
        return;
      }
      try {
        const revDoc = doc(db, 'reviews', reviewId);
        const snap = await getDoc(revDoc);
        if (snap.exists()) {
          await updateDoc(revDoc, {
            status,
            updatedAt: serverTimestamp(),
          });
        }
        await recordAuditLog(
          'REVIEW_MODERATED',
          `reviews/${reviewId}`,
          `Review status changed to ${status}`,
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `reviews/${reviewId}`);
      }
      setReviews((prev) =>
        prev.map((r) => (r.id === reviewId ? { ...r, status } : r)),
      );
      showToast(`Review ${status === 'published' ? 'approved' : 'held for moderation'}`);
    },
    [isAdmin, user, recordAuditLog, showToast],
  );

  const createTicket = useCallback(
    async (
      subject: string,
      message: string,
      options?: {
        category?: SupportTicketCategory;
        priority?: SupportTicketPriority;
        escalated?: boolean;
        orderRef?: string;
        source?: 'manual' | 'ai_support';
      },
    ): Promise<string | null> => {
      if (!user || !user.emailVerified) {
        showToast('Please sign in with a verified account to open a support ticket.');
        return null;
      }
      const ticketRef = `TKT-${Math.floor(4100 + Math.random() * 5800)}`;
      const cleanSub = subject.trim().slice(0, 160);
      const cleanMsg = message.trim().slice(0, 1200);
      if (!cleanSub || !cleanMsg) return null;

      const cleanOrderRef = options?.orderRef?.trim().slice(0, 40) || undefined;
      const category = options?.category || 'general';
      const priority = options?.priority || (options?.escalated ? 'high' : 'medium');
      const escalated = Boolean(options?.escalated);
      const source = options?.source === 'ai_support' ? 'ai_support' : 'manual';

      try {
        await setDoc(doc(db, 'tickets', ticketRef), {
          userId: user.uid,
          ticketRef,
          subject: cleanSub,
          message: cleanMsg,
          category,
          priority,
          escalated,
          ...(cleanOrderRef ? { orderRef: cleanOrderRef } : {}),
          source,
          status: 'open',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        const firstMsgId = sanitizeId(`msg-${Date.now()}`);
        await setDoc(doc(db, 'tickets', ticketRef, 'messages', firstMsgId), {
          senderUid: user.uid,
          senderName: (user.displayName || 'Customer').slice(0, 100),
          senderRole: 'customer',
          body: cleanMsg,
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `tickets/${ticketRef}`);
      }

      try {
        const token = await user.getIdToken();
        await fetch('/api/support/tickets', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            ticketRef,
            subject: cleanSub,
            message: cleanMsg,
            category,
            priority,
            escalateToAdmin: escalated,
            orderRef: cleanOrderRef,
            source,
          }),
        });
      } catch {
        // Non-fatal server ticket sync fallback
      }

      setTickets((prev) => [
        {
          id: ticketRef,
          ticketRef,
          userId: user.uid,
          subject: cleanSub,
          message: cleanMsg,
          category,
          priority,
          escalated,
          orderRef: cleanOrderRef,
          source,
          status: 'open',
          updatedLabel: 'Just now',
          messages: [
            {
              id: `msg-${Date.now()}`,
              senderUid: user.uid,
              senderName: user.displayName || 'Customer',
              senderRole: 'customer',
              body: cleanMsg,
              dateLabel: 'Just now',
            },
          ],
        },
        ...prev,
      ]);
      showToast(escalated ? `Ticket ${ticketRef} escalated to Admin` : `Ticket ${ticketRef} opened`);
      return ticketRef;
    },
    [user, showToast],
  );

  const escalateTicket = useCallback(
    async (ticketId: string, reason?: string) => {
      if (!user || !user.emailVerified) {
        showToast('Please sign in with a verified account to escalate a ticket.');
        return;
      }
      try {
        const tSnap = await getDoc(doc(db, 'tickets', ticketId));
        if (tSnap.exists()) {
          await updateDoc(doc(db, 'tickets', ticketId), {
            escalated: true,
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `tickets/${ticketId}`);
      }
      try {
        const token = await user.getIdToken();
        await fetch(`/api/support/tickets/${encodeURIComponent(ticketId)}/escalate`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ reason }),
        });
      } catch {
        // Best-effort server notification sync
      }
      setTickets((prev) =>
        prev.map((t) =>
          t.id === ticketId
            ? {
                ...t,
                escalated: true,
                priority: t.priority === 'urgent' ? 'urgent' : 'high',
                updatedLabel: 'Escalated just now',
              }
            : t,
        ),
      );
      showToast(`Ticket ${ticketId} escalated to Super Administrator`);
    },
    [user, showToast],
  );

  const loadTicketMessages = useCallback(
    async (ticketId: string) => {
      if (!user) return;
      try {
        const snap = await getDocs(
          query(collection(db, 'tickets', ticketId, 'messages'), limit(30)),
        );
        if (!snap.empty) {
          const msgs: TicketMessageRecord[] = snap.docs.map((d) => {
            const data = d.data() as Record<string, unknown>;
            return {
              id: d.id,
              senderUid: String(data.senderUid || ''),
              senderName: String(data.senderName || 'User'),
              senderRole: data.senderRole === 'admin' ? 'admin' : 'customer',
              body: String(data.body || ''),
              dateLabel: 'Synced',
            };
          });
          setTickets((prev) =>
            prev.map((t) => (t.id === ticketId ? { ...t, messages: msgs } : t)),
          );
        }
      } catch {
        // Fallback to local ticket messages
      }
    },
    [user],
  );

  const replyToTicket = useCallback(
    async (ticketId: string, body: string, asAdmin = false, resolveTicket = false) => {
      if (!user || !user.emailVerified) {
        showToast('Please sign in with a verified account to reply to tickets.');
        return;
      }
      const cleanBody = body.trim().slice(0, 1200);
      if (!cleanBody) return;
      const role: 'customer' | 'admin' = asAdmin && isAdmin ? 'admin' : 'customer';
      const nextStatus: TicketRecord['status'] =
        role === 'admin' ? (resolveTicket ? 'resolved' : 'agent_replied') : 'open';
      const msgId = sanitizeId(`msg-${Date.now()}`);

      try {
        const tSnap = await getDoc(doc(db, 'tickets', ticketId));
        if (tSnap.exists()) {
          await setDoc(doc(db, 'tickets', ticketId, 'messages', msgId), {
            senderUid: user.uid,
            senderName: (role === 'admin' ? 'OGS Super Admin' : user.displayName || 'Customer').slice(0, 100),
            senderRole: role,
            body: cleanBody,
            createdAt: serverTimestamp(),
          });
          await updateDoc(doc(db, 'tickets', ticketId), {
            status: nextStatus,
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `tickets/${ticketId}/messages/${msgId}`);
      }

      try {
        const token = await user.getIdToken();
        const endpoint =
          role === 'admin'
            ? `/api/admin/support/tickets/${encodeURIComponent(ticketId)}/reply`
            : `/api/support/tickets/${encodeURIComponent(ticketId)}/reply`;
        await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ body: cleanBody, resolveTicket }),
        });
      } catch {
        // Non-fatal server ticket sync
      }

      const newMsg: TicketMessageRecord = {
        id: msgId,
        senderUid: user.uid,
        senderName: role === 'admin' ? 'OGS Support Desk' : user.displayName || 'Customer',
        senderRole: role,
        body: cleanBody,
        dateLabel: 'Just now',
      };
      setTickets((prev) =>
        prev.map((t) =>
          t.id === ticketId
            ? {
                ...t,
                status: nextStatus,
                updatedLabel: 'Just now',
                messages: [...(t.messages || []), newMsg],
              }
            : t,
        ),
      );
      showToast(resolveTicket ? `Ticket ${ticketId} resolved` : 'Reply sent');
    },
    [user, isAdmin, showToast],
  );

  const syncAdminPermissionFromProposal = useCallback(
    async (targetUid: string, targetEmail: string, action: 'grant' | 'revoke') => {
      if (!isAdmin || !user || !user.emailVerified) {
        showToast('Super Administrator verification required to modify /admins permissions.');
        return;
      }
      const cleanUid = sanitizeId(targetUid);
      try {
        if (action === 'grant') {
          await setDoc(doc(db, 'admins', cleanUid), {
            uid: cleanUid,
            displayName: 'OGS Authorised Admin',
            email: targetEmail.trim().slice(0, 160),
            preferredCurrency: 'USD',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          await deleteDoc(doc(db, 'admins', cleanUid));
        }
        await recordAuditLog(
          'ADMIN_PERMISSION_APPROVED',
          `admins/${cleanUid}`,
          `${action === 'grant' ? 'Granted' : 'Revoked'} admin permission for ${targetEmail} via Approval Queue`,
        );
      } catch (err) {
        handleFirestoreError(err, action === 'grant' ? OperationType.CREATE : OperationType.DELETE, `admins/${cleanUid}`);
      }
    },
    [isAdmin, user, recordAuditLog, showToast],
  );

  const addAddress = useCallback(
    async (addr: Omit<AddressRecord, 'id'>) => {
      if (!user || !user.emailVerified) {
        showToast('Please sign in with a verified account to save delivery addresses.');
        return;
      }
      const id = sanitizeId(`addr-${Date.now()}`);
      try {
        await setDoc(doc(db, 'users', user.uid, 'addresses', id), {
          userId: user.uid,
          label: addr.label.slice(0, 80),
          country: normalizeAddressCountryToIso(addr.country),
          street: addr.street.slice(0, 200),
          city: addr.city.slice(0, 100),
          postal: addr.postal.slice(0, 32),
          phone: addr.phone.slice(0, 32),
          isPrimary: addr.isPrimary,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `users/${user.uid}/addresses/${id}`);
      }
      setAddresses((prev) => [
        { id, ...addr },
        ...prev.map((a) => (addr.isPrimary ? { ...a, isPrimary: false } : a)),
      ]);
      showToast('Delivery address saved');
    },
    [user, showToast],
  );

  const setPrimaryAddress = useCallback(
    async (addressId: string) => {
      if (!user || !user.emailVerified) {
        showToast('Please sign in to manage saved addresses.');
        return;
      }
      setAddresses((prev) =>
        prev.map((a) => ({ ...a, isPrimary: a.id === addressId })),
      );
      try {
        const targetDoc = doc(db, 'users', user.uid, 'addresses', addressId);
        const snap = await getDoc(targetDoc);
        if (snap.exists()) {
          await updateDoc(targetDoc, {
            isPrimary: true,
            updatedAt: serverTimestamp(),
          });
        }
      } catch {
        // Ignore sync failure for sample address IDs
      }
      showToast('Primary delivery address updated');
    },
    [user, showToast],
  );

  const deleteAddress = useCallback(
    async (addressId: string) => {
      if (!user || !user.emailVerified) {
        showToast('Please sign in to remove saved addresses.');
        return;
      }
      setAddresses((prev) => prev.filter((a) => a.id !== addressId));
      try {
        await deleteDoc(doc(db, 'users', user.uid, 'addresses', addressId));
      } catch {
        // Ignore missing remote doc
      }
      showToast('Delivery address removed');
    },
    [user, showToast],
  );

  const updateUserProfile = useCallback(
    async (payload: {
      displayName: string;
      phone: string;
      preferredCurrency: CurrencyCode;
      countryOfResidence?: string;
      stateRegion?: string;
      gender?: CustomerGenderOption;
      referralSource?: CustomerReferralOption;
    }) => {
      if (!user || !user.emailVerified) {
        showToast('Please sign in with a verified account to update profile details.');
        return;
      }
      const cleanName = payload.displayName.trim().slice(0, 100) || 'OGS Customer';
      const cleanPhone = payload.phone.trim().slice(0, 32);
      const cleanCountry = (payload.countryOfResidence ?? profileCountry).trim().slice(0, 80);
      const cleanRegion = (payload.stateRegion ?? profileStateRegion).trim().slice(0, 80);
      const cleanGender = payload.gender !== undefined ? payload.gender : profileGender;
      const cleanReferral = payload.referralSource !== undefined ? payload.referralSource : profileReferralSource;
      setProfilePhone(cleanPhone);
      setProfileCountry(cleanCountry);
      setProfileStateRegion(cleanRegion);
      setProfileGender(cleanGender);
      setProfileReferralSource(cleanReferral);
      setCurrencyState(payload.preferredCurrency);
      try {
        await updateDoc(doc(db, 'users', user.uid), {
          displayName: cleanName,
          phone: cleanPhone,
          ...(cleanCountry ? { countryOfResidence: cleanCountry } : {}),
          ...(cleanRegion ? { stateRegion: cleanRegion } : {}),
          ...(cleanGender ? { gender: cleanGender } : {}),
          ...(cleanReferral ? { referralSource: cleanReferral } : {}),
          preferredCurrency: payload.preferredCurrency,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}`);
      }
      showToast('Customer profile updated');
    },
    [user, profileCountry, profileStateRegion, profileGender, profileReferralSource, showToast],
  );

  const setNotifPrefs = useCallback(
    async (ordersPref: boolean, subsPref: boolean) => {
      if (!user || !user.emailVerified) {
        showToast('Please sign in to update notification preferences.');
        return;
      }
      setNotifOrders(ordersPref);
      setNotifSubs(subsPref);
      try {
        await updateDoc(doc(db, 'users', user.uid), {
          notifOrders: ordersPref,
          notifSubs: subsPref,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}`);
      }
      showToast('Notification preferences updated');
    },
    [user, showToast],
  );

  const decideRefund = useCallback(
    async (refundId: string, decision: 'approved' | 'rejected') => {
      if (!isAdmin || !user || !user.emailVerified) {
        showToast('403 Forbidden: Super Administrator privileges required');
        return;
      }
      const target = refunds.find((r) => r.id === refundId);
      if (target) {
        try {
          const refDoc = doc(db, 'refunds', refundId);
          const snap = await getDoc(refDoc);
          if (snap.exists()) {
            await updateDoc(refDoc, {
              status: decision,
              updatedAt: serverTimestamp(),
            });
          }
          await recordAuditLog(
            'REFUND_DECIDED',
            `refunds/${refundId}`,
            `Refund ${refundId} marked ${decision} by Super Admin`,
          );
          if (decision === 'approved') {
            try {
              await adminFetch(`/api/admin/digital/orders/${encodeURIComponent(target.orderRef)}/revoke`, {
                method: 'POST',
                body: JSON.stringify({ reason: `Refund ${refundId} approved by Super Admin` }),
              });
              await adminFetch(`/api/admin/subscriptions/orders/${encodeURIComponent(target.orderRef)}/revoke`, {
                method: 'POST',
                body: JSON.stringify({ reason: `Refund ${refundId} approved by Super Admin` }),
              });
            } catch {
              // Best-effort server digital & subscription revocation sync
            }
          }
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `refunds/${refundId}`);
        }
      }
      setRefunds((prev) =>
        prev.map((r) => (r.id === refundId ? { ...r, status: decision } : r)),
      );
      showToast(
        decision === 'approved'
          ? `Refund ${refundId} approved & digital/subscription access revoked`
          : `Refund ${refundId} rejected by Super Admin`,
      );
    },
    [isAdmin, user, refunds, adminFetch, recordAuditLog, showToast],
  );

  const updateOrderStatus: StoreContextValue['updateOrderStatus'] = useCallback(
    async (orderId, status, trackingNumber, extras) => {
      if (!isAdmin || !user || !user.emailVerified) {
        showToast('403 Forbidden: Super Administrator privileges required');
        return;
      }
      try {
        const orderDoc = doc(db, 'orders', orderId);
        const snap = await getDoc(orderDoc);
        if (snap.exists()) {
          await updateDoc(orderDoc, {
            status,
            ...(trackingNumber ? { trackingNumber: trackingNumber.slice(0, 64) } : {}),
            ...(extras?.trackingStage ? { trackingStage: extras.trackingStage } : {}),
            ...(extras?.carrierName ? { carrierName: extras.carrierName.slice(0, 80) } : {}),
            ...(extras?.supplierOrderRef ? { supplierOrderRef: extras.supplierOrderRef.slice(0, 80) } : {}),
            ...(extras?.estimatedDeliveryWindow ? { estimatedDeliveryWindow: extras.estimatedDeliveryWindow.slice(0, 80) } : {}),
            updatedAt: serverTimestamp(),
          });
        }
        await recordAuditLog(
          'ORDER_UPDATED',
          `orders/${orderId}`,
          `Order status set to ${extras?.trackingStage || status}${trackingNumber ? ` (${trackingNumber})` : ''}`,
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `orders/${orderId}`);
      }
      setOrders((prev) =>
        prev.map((o) =>
          o.id === orderId || o.orderRef === orderId
            ? {
                ...o,
                status,
                trackingNumber: trackingNumber || o.trackingNumber,
                trackingStage: extras?.trackingStage || o.trackingStage,
                carrierName: extras?.carrierName || o.carrierName,
                supplierOrderRef: extras?.supplierOrderRef || o.supplierOrderRef,
                estimatedDeliveryWindow: extras?.estimatedDeliveryWindow || o.estimatedDeliveryWindow,
              }
            : o,
        ),
      );
      showToast(`Order ${orderId} updated to ${(extras?.trackingStage || status).replace(/_/g, ' ')}`);
    },
    [isAdmin, user, recordAuditLog, showToast],
  );

  const createProduct = useCallback(
    async (prod: Omit<ProductItem, 'id' | 'rating' | 'reviewsCount'>) => {
      if (!isAdmin || !user || !user.emailVerified) {
        showToast('403 Forbidden: Super Administrator privileges required');
        return;
      }
      const id =
        sanitizeId(prod.title.toLowerCase().replace(/\s+/g, '-')) +
        '-' +
        String(Date.now()).slice(-4);
      const item: ProductItem = {
        ...prod,
        id,
        inventorySource: prod.inventorySource || 'owned',
        rating: 5.0,
        reviewsCount: 1,
        createdOrder: 100 + products.length,
      };

      try {
        await setDoc(doc(db, 'products', id), {
          id: item.id,
          title: item.title.slice(0, 140),
          division: item.division,
          category: item.category.slice(0, 64),
          subcategory: (item.subcategory || item.category).slice(0, 64),
          brand: (item.brand || 'OGS Market').slice(0, 64),
          inventorySource: item.inventorySource,
          priceUsd: item.priceUsd,
          markupLabel: /^[+-]?\d+%/.test((item.markupLabel || '').trim()) ? 'Standard' : item.markupLabel.slice(0, 32),
          rating: item.rating,
          reviewsCount: item.reviewsCount,
          badge: (item.badge || 'New').slice(0, 40),
          availabilityLabel: item.availabilityLabel.slice(0, 48),
          imageUrl: (item.imageUrl || '').slice(0, 1000),
          description: item.description.slice(0, 500),
          status: item.status,
          stockCount: item.stockCount,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        if (typeof item.costUsd === 'number' && Number.isFinite(item.costUsd) && item.costUsd >= 0) {
          await setDoc(doc(db, 'productCosts', id), {
            productId: id,
            costUsd: item.costUsd,
            updatedAt: serverTimestamp(),
          });
        }
        await recordAuditLog(
          'PRODUCT_CREATED',
          `products/${id}`,
          `Published "${item.title}" ($${item.priceUsd})`,
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `products/${id}`);
      }

      setProducts((prev) => [item, ...prev]);
      showToast(`Product "${item.title}" published`);
    },
    [isAdmin, user, products.length, recordAuditLog, showToast],
  );

  const updateProduct: StoreContextValue['updateProduct'] = useCallback(
    async (productId, patch) => {
      if (!isAdmin || !user || !user.emailVerified) {
        showToast('403 Forbidden: Super Administrator privileges required');
        return;
      }
      const target = products.find((p) => p.id === productId);
      if (!target) return;
      const merged: ProductItem = { ...target, ...patch };
      try {
        const pDoc = doc(db, 'products', productId);
        const snap = await getDoc(pDoc);
        if (snap.exists()) {
          await updateDoc(pDoc, {
            title: merged.title.slice(0, 140),
            category: merged.category.slice(0, 64),
            subcategory: (merged.subcategory || merged.category).slice(0, 64),
            brand: (merged.brand || 'OGS Market').slice(0, 64),
            priceUsd: merged.priceUsd,
            markupLabel: /^[+-]?\d+%/.test((merged.markupLabel || '').trim()) ? 'Standard' : merged.markupLabel.slice(0, 32),
            availabilityLabel: merged.availabilityLabel.slice(0, 48),
            description: merged.description.slice(0, 500),
            status: merged.status,
            stockCount: merged.stockCount,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(pDoc, {
            id: merged.id,
            title: merged.title.slice(0, 140),
            division: merged.division,
            category: merged.category.slice(0, 64),
            subcategory: (merged.subcategory || merged.category).slice(0, 64),
            brand: (merged.brand || 'OGS Market').slice(0, 64),
            inventorySource: merged.inventorySource || 'sample',
            priceUsd: merged.priceUsd,
            markupLabel: /^[+-]?\d+%/.test((merged.markupLabel || '').trim()) ? 'Standard' : merged.markupLabel.slice(0, 32),
            rating: merged.rating,
            reviewsCount: merged.reviewsCount,
            badge: (merged.badge || 'Updated').slice(0, 40),
            availabilityLabel: merged.availabilityLabel.slice(0, 48),
            imageUrl: (merged.imageUrl || '').slice(0, 1000),
            description: merged.description.slice(0, 500),
            status: merged.status,
            stockCount: merged.stockCount,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        if (typeof patch.costUsd === 'number' && Number.isFinite(patch.costUsd) && patch.costUsd >= 0) {
          await setDoc(doc(db, 'productCosts', productId), {
            productId,
            costUsd: patch.costUsd,
            updatedAt: serverTimestamp(),
          });
        }
        await recordAuditLog(
          'PRODUCT_UPDATED',
          `products/${productId}`,
          `Updated "${merged.title}" ($${merged.priceUsd}, stock: ${merged.stockCount})`,
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `products/${productId}`);
      }
      setProducts((prev) => prev.map((p) => (p.id === productId ? merged : p)));
      showToast(`Saved updates for "${merged.title}"`);
    },
    [products, isAdmin, user, recordAuditLog, showToast],
  );

  const adjustProductStock = useCallback(
    async (productId: string, delta: number) => {
      if (!isAdmin || !user || !user.emailVerified) {
        showToast('403 Forbidden: Super Administrator privileges required');
        return;
      }
      const target = products.find((p) => p.id === productId);
      if (!target) return;
      const nextStock = Math.max(0, target.stockCount + delta);
      await updateProduct(productId, {
        stockCount: nextStock,
        availabilityLabel: nextStock === 0 ? 'Out of Stock' : target.division === 'physical' ? 'In Stock' : target.availabilityLabel,
      });
    },
    [products, isAdmin, user, updateProduct, showToast],
  );

  const createCategory: StoreContextValue['createCategory'] = useCallback(
    async (payload) => {
      if (!isAdmin || !user || !user.emailVerified) {
        showToast('403 Forbidden: Super Administrator privileges required');
        return;
      }
      const cleanName = payload.name.trim().slice(0, 64);
      if (!cleanName) return;
      const id = sanitizeId(`cat-${cleanName.toLowerCase()}`);
      const record: CategoryRecord = {
        id,
        name: cleanName,
        division: payload.division,
        icon: payload.icon.slice(0, 48) || 'category',
        subcategories: payload.subcategories.slice(0, 20),
        active: true,
      };
      try {
        await setDoc(doc(db, 'categories', id), {
          id: record.id,
          name: record.name,
          division: record.division,
          icon: record.icon,
          subcategories: record.subcategories,
          active: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await recordAuditLog(
          'CATEGORY_CREATED',
          `categories/${id}`,
          `Added category "${cleanName}" (${payload.division})`,
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `categories/${id}`);
      }
      setCategories((prev) => [record, ...prev.filter((c) => c.id !== id)]);
      showToast(`Category "${cleanName}" saved`);
    },
    [isAdmin, user, recordAuditLog, showToast],
  );

  const toggleCategoryActive = useCallback(
    async (categoryId: string) => {
      if (!isAdmin || !user || !user.emailVerified) {
        showToast('403 Forbidden: Super Administrator privileges required');
        return;
      }
      const target = categories.find((c) => c.id === categoryId);
      if (!target) return;
      const nextActive = !target.active;
      setCategories((prev) =>
        prev.map((c) => (c.id === categoryId ? { ...c, active: nextActive } : c)),
      );
      try {
        const catDoc = doc(db, 'categories', categoryId);
        const snap = await getDoc(catDoc);
        if (snap.exists()) {
          await updateDoc(catDoc, { active: nextActive, updatedAt: serverTimestamp() });
        } else {
          await setDoc(catDoc, {
            ...target,
            active: nextActive,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        await recordAuditLog(
          'CATEGORY_TOGGLED',
          `categories/${categoryId}`,
          `Category ${target.name} ${nextActive ? 'enabled' : 'hidden'}`,
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `categories/${categoryId}`);
      }
      showToast(`Category "${target.name}" ${nextActive ? 'enabled' : 'paused'}`);
    },
    [categories, isAdmin, user, recordAuditLog, showToast],
  );

  const createCoupon = useCallback(
    async (coupon: Omit<CouponRecord, 'id' | 'usesCount'>) => {
      if (!isAdmin || !user || !user.emailVerified) {
        showToast('403 Forbidden: Super Administrator privileges required');
        return;
      }
      const code = coupon.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
      if (!code) return;

      try {
        await setDoc(doc(db, 'coupons', code), {
          code,
          discountPercent: coupon.discountPercent,
          description: coupon.description.slice(0, 160),
          usesCount: 0,
          maxUses: coupon.maxUses,
          active: coupon.active,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await recordAuditLog(
          'COUPON_CREATED',
          `coupons/${code}`,
          `Created ${coupon.discountPercent}% promo coupon ${code}`,
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `coupons/${code}`);
      }

      setCoupons((prev) => [{ ...coupon, id: code, code, usesCount: 0 }, ...prev]);
      showToast(`Coupon ${code} created`);
    },
    [isAdmin, user, recordAuditLog, showToast],
  );

  const toggleCouponActive = useCallback(
    async (couponId: string) => {
      if (!isAdmin || !user || !user.emailVerified) {
        showToast('403 Forbidden: Super Administrator privileges required');
        return;
      }
      const target = coupons.find((c) => c.id === couponId);
      if (!target) return;
      const nextActive = !target.active;
      setCoupons((prev) =>
        prev.map((c) => (c.id === couponId ? { ...c, active: nextActive } : c)),
      );
      try {
        const cDoc = doc(db, 'coupons', couponId);
        const snap = await getDoc(cDoc);
        if (snap.exists()) {
          await updateDoc(cDoc, { active: nextActive, updatedAt: serverTimestamp() });
        }
        await recordAuditLog(
          'COUPON_TOGGLED',
          `coupons/${couponId}`,
          `Coupon ${target.code} ${nextActive ? 'activated' : 'paused'}`,
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `coupons/${couponId}`);
      }
      showToast(`Coupon ${target.code} ${nextActive ? 'activated' : 'paused'}`);
    },
    [coupons, isAdmin, user, recordAuditLog, showToast],
  );

  const value = useMemo<StoreContextValue>(
    () => ({
      route,
      selectedProductId,
      selectedMarketSlug,
      catalogPreset,
      navigate,
      openProduct,
      openCatalog,
      currency,
      setCurrency,
      managedPrices,
      managedPricesLoaded,
      refreshManagedPrices,
      getProductCurrencyPrice,
      isProductPriceAutoConverted,
      formatIndependentPrice,
      formatProductPrice,
      activeMarkets,
      toggleMarketActive,
      promoBannerEnabled,
      promoBannerCode,
      updatePromoCampaign,
      products,
      categories,
      reviews,
      auditLogs,
      cart,
      directCheckoutItem,
      startDirectCheckout,
      clearDirectCheckout,
      savedCart,
      wishlistIds,
      compareIds,
      recentlyViewedIds,
      recentSearches,
      addRecentSearch,
      clearRecentSearches,
      orders,
      refunds,
      tickets,
      addresses,
      coupons,
      profilePhone,
      profilePhoneVerified,
      profileCountry,
      profileStateRegion,
      profileGender,
      profileReferralSource,
      notifOrders,
      notifSubs,
      setNotifPrefs,
      updateUserProfile,
      user,
      authReady,
      isAdmin,
      adminSessionVerified,
      adminCsrfToken,
      setAdminSessionState,
      adminFetch,
      customerSecurity,
      customerFetch,
      refreshCustomerSecurity,
      registerCustomerSession,
      clearCustomerSessionState,
      pendingGoogleLinkEmail,
      clearPendingGoogleLink,
      signedOutNotice,
      signInWithGoogle,
      registerWithEmail,
      signInWithEmail,
      sendPasswordReset,
      resendVerificationEmail,
      refreshAuthSession,
      signOutUser,
      getIdToken,
      addToCart,
      updateCartQty,
      removeFromCart,
      clearCart,
      saveForLater,
      moveToCart,
      toggleWishlist,
      toggleCompare,
      clearCompare,
      trackViewed,
      validateCoupon,
      placeOrder,
      updateOrderPaymentResult,
      cancelOrder,
      requestRefund,
      submitReview,
      moderateReview,
      createTicket,
      escalateTicket,
      replyToTicket,
      loadTicketMessages,
      syncAdminPermissionFromProposal,
      addAddress,
      setPrimaryAddress,
      deleteAddress,
      decideRefund,
      updateOrderStatus,
      refreshSyncedSupplierProducts,
      refreshSyncedDigitalProducts,
      refreshSyncedSubscriptionProducts,
      createProduct,
      updateProduct,
      adjustProductStock,
      createCategory,
      toggleCategoryActive,
      createCoupon,
      toggleCouponActive,
      toastMessage,
      showToast,
    }),
    [
      route,
      selectedProductId,
      selectedMarketSlug,
      catalogPreset,
      navigate,
      openProduct,
      openCatalog,
      currency,
      setCurrency,
      managedPrices,
      managedPricesLoaded,
      refreshManagedPrices,
      getProductCurrencyPrice,
      isProductPriceAutoConverted,
      formatIndependentPrice,
      formatProductPrice,
      activeMarkets,
      toggleMarketActive,
      promoBannerEnabled,
      promoBannerCode,
      updatePromoCampaign,
      products,
      categories,
      reviews,
      auditLogs,
      cart,
      directCheckoutItem,
      startDirectCheckout,
      clearDirectCheckout,
      savedCart,
      wishlistIds,
      compareIds,
      recentlyViewedIds,
      recentSearches,
      addRecentSearch,
      clearRecentSearches,
      orders,
      refunds,
      tickets,
      addresses,
      coupons,
      profilePhone,
      profilePhoneVerified,
      profileCountry,
      profileStateRegion,
      profileGender,
      profileReferralSource,
      notifOrders,
      notifSubs,
      setNotifPrefs,
      updateUserProfile,
      user,
      authReady,
      isAdmin,
      adminSessionVerified,
      adminCsrfToken,
      setAdminSessionState,
      adminFetch,
      customerSecurity,
      customerFetch,
      refreshCustomerSecurity,
      registerCustomerSession,
      clearCustomerSessionState,
      pendingGoogleLinkEmail,
      clearPendingGoogleLink,
      signedOutNotice,
      signInWithGoogle,
      registerWithEmail,
      signInWithEmail,
      sendPasswordReset,
      resendVerificationEmail,
      refreshAuthSession,
      signOutUser,
      getIdToken,
      addToCart,
      updateCartQty,
      removeFromCart,
      clearCart,
      saveForLater,
      moveToCart,
      toggleWishlist,
      toggleCompare,
      clearCompare,
      trackViewed,
      validateCoupon,
      placeOrder,
      updateOrderPaymentResult,
      cancelOrder,
      requestRefund,
      submitReview,
      moderateReview,
      createTicket,
      escalateTicket,
      replyToTicket,
      loadTicketMessages,
      syncAdminPermissionFromProposal,
      addAddress,
      setPrimaryAddress,
      deleteAddress,
      decideRefund,
      updateOrderStatus,
      refreshSyncedSupplierProducts,
      refreshSyncedDigitalProducts,
      refreshSyncedSubscriptionProducts,
      createProduct,
      updateProduct,
      adjustProductStock,
      createCategory,
      toggleCategoryActive,
      createCoupon,
      toggleCouponActive,
      toastMessage,
      showToast,
    ],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreContextValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used inside StoreProvider');
  return ctx;
}
