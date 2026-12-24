// CAD and GHS are retained ONLY for historical read-only record display. Active checkout supports NGN, USD, and GBP only.
export type CurrencyCode = 'USD' | 'NGN' | 'GBP' | 'CAD' | 'GHS';
export type DivisionType = 'physical' | 'digital' | 'subscription';

export interface CurrencyMeta {
  code: CurrencyCode;
  symbol: string;
  rate: number;
  country: string;
  shortLabel: string;
  selectLabel: string;
  bannerLabel: string;
  dashLabel: string;
  marketCode: 'NG' | 'UK' | 'US' | 'CA' | 'GH'; // CA/GH historical read-only only
}

export const ACTIVE_CHECKOUT_CURRENCIES: readonly CurrencyCode[] = ['NGN', 'USD', 'GBP'] as const;

export const CURRENCIES: Record<CurrencyCode, CurrencyMeta> = {
  NGN: {
    code: 'NGN',
    symbol: '₦',
    rate: 1620,
    country: 'Nigeria',
    shortLabel: 'NGN (₦)',
    selectLabel: 'Nigeria • NGN (₦)',
    bannerLabel: 'Nigeria — NGN (₦)',
    dashLabel: 'Nigeria (NGN)',
    marketCode: 'NG',
  },
  GBP: {
    code: 'GBP',
    symbol: '£',
    rate: 0.79,
    country: 'United Kingdom',
    shortLabel: 'GBP (£)',
    selectLabel: 'United Kingdom • GBP (£)',
    bannerLabel: 'United Kingdom — GBP (£)',
    dashLabel: 'United Kingdom (GBP)',
    marketCode: 'UK',
  },
  USD: {
    code: 'USD',
    symbol: '$',
    rate: 1,
    country: 'United States',
    shortLabel: 'USD ($)',
    selectLabel: 'United States • USD ($)',
    bannerLabel: 'United States — USD ($)',
    dashLabel: 'United States (USD)',
    marketCode: 'US',
  },
  // Historical read-only entries retained solely so legacy CAD/GHS records remain readable.
  CAD: {
    code: 'CAD',
    symbol: 'CA$',
    rate: 1.38,
    country: 'Canada (Historical)',
    shortLabel: 'CAD (Historical)',
    selectLabel: 'Canada • CAD (Historical)',
    bannerLabel: 'Canada — CAD (Historical)',
    dashLabel: 'Canada (Historical CAD)',
    marketCode: 'CA',
  },
  GHS: {
    code: 'GHS',
    symbol: 'GH₵',
    rate: 15.4,
    country: 'Ghana (Historical)',
    shortLabel: 'GHS (Historical)',
    selectLabel: 'Ghana • GHS (Historical)',
    bannerLabel: 'Ghana — GHS (Historical)',
    dashLabel: 'Ghana (Historical GHS)',
    marketCode: 'GH',
  },
};

export type MarketConfigMap = Record<CurrencyCode, boolean>;

export const DEFAULT_MARKET_CONFIG: MarketConfigMap = {
  NGN: true,
  GBP: true,
  USD: true,
  CAD: false,
  GHS: false,
};

export function formatCurrency(usdAmount: number, code: CurrencyCode): string {
  const cfg = CURRENCIES[code] || CURRENCIES.USD;
  const val = usdAmount * cfg.rate;
  if (code === 'NGN') {
    return cfg.symbol + Math.round(val).toLocaleString('en-US');
  }
  return (
    cfg.symbol +
    val.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

export const BRAND_LOGO_URL =
  'https://lh3.googleusercontent.com/aida/ALJJyrAQszaW_lVUBDXJ1jKvp9fzoX4CRwHULN9mcsceRobguygomUdv0cKao5OrEiiuqZ9NezBBw3XnFkF_yE2It6Qe11lYXk6gnAn3RXhm62M-qm0zFomKQjJx3wb3TURGGzu04xcuogiGDcv7RgtzoSpjVgTYQScdZPrsX8iasC9BpTJv8bOsyCrrbdntne49zCUdBqFkP5vO2XmU5-SuheQQ-Kc2Rlk_4V96zzMpguY2TNkEtz_S5savQhQ';

export const HERO_SHOWCASE_URL =
  'https://lh3.googleusercontent.com/aida/ALJJyrA-x7oKWxTBiAuGoRgE6VE3ce_HNa_OAJRCjCCMMv2XCyGYpWE-GdjNfAmL29VnCJL0rXIMnwIBb0Yu8Ifjno8xS0V53lwPxdZasFP1jQGo-IA50niKbd0lLIWE7ssoCAu6F-q0S5tu-Iu4mtKcRwAzGYlDrCppNIODpM8qI-kq1OsTfk5-8KMFU1tBLw6EOAGXnRiMVQW2L-W2iEemWhJGKFBFgFO1-0JyeTsO8XmTV2yVrYXD';

export interface ProductSpec {
  label: string;
  value: string;
}

export interface ProductItem {
  id: string;
  title: string;
  division: DivisionType;
  category: string;
  subcategory?: string;
  brand?: string;
  inventorySource?: 'sample' | 'supplier' | 'owned';
  priceUsd: number;
  costUsd?: number;
  markupLabel: string;
  rating: number;
  reviewsCount: number;
  badge?: string;
  badgeTone?: 'neutral' | 'primary' | 'warning' | 'success';
  availabilityLabel: string;
  availabilityTone?: 'success' | 'primary';
  imageUrl?: string;
  galleryUrls?: string[];
  iconName?: string;
  subtitle?: string;
  description: string;
  specs?: ProductSpec[];
  status: 'published' | 'active' | 'draft' | 'hidden';
  stockCount: number;
  createdOrder?: number;
  supplierId?: string;
  supplierProductId?: string;
  lastStockSyncAt?: string;
  unavailableMarkets?: ('NG' | 'UK' | 'US')[];
  variations?: { name: string; options: string[] }[];
}

export const INITIAL_PRODUCTS: ProductItem[] = [
  {
    id: 'headphones',
    title: 'Studio Wireless ANC Headphones',
    division: 'physical',
    category: 'Electronics',
    subcategory: 'Audio & Headphones',
    brand: 'SoundPulse',
    inventorySource: 'sample',
    priceUsd: 189.0,
    markupLabel: 'Standard',
    rating: 4.9,
    reviewsCount: 412,
    badge: 'Best Seller',
    badgeTone: 'neutral',
    availabilityLabel: 'In Stock',
    availabilityTone: 'success',
    imageUrl:
      'https://lh3.googleusercontent.com/aida/ALJJyrCkGRbvPS_k8psfaNUOOOp7MLPyxb_7Z3gkDs3xJ6ua7vL2r_CKE6v5DIWwspwBEmIRcq9H6eIgWYgriJv3Zh9t_1mQ3ieK1g65URdttNmbsK4NYWJerAAkM5MS0iF36nrQU9djg1lt2THWT-jLdnacn3XnW9znzWe67cl3bY4B1ZZjjQhlghmB3YJKRVMIo7dauOsTeFzJGXCi6xda_entM46lPyq_cjgzGPtV62cv6cvr08HdIDa5',
    galleryUrls: [
      'https://lh3.googleusercontent.com/aida/ALJJyrCkGRbvPS_k8psfaNUOOOp7MLPyxb_7Z3gkDs3xJ6ua7vL2r_CKE6v5DIWwspwBEmIRcq9H6eIgWYgriJv3Zh9t_1mQ3ieK1g65URdttNmbsK4NYWJerAAkM5MS0iF36nrQU9djg1lt2THWT-jLdnacn3XnW9znzWe67cl3bY4B1ZZjjQhlghmB3YJKRVMIo7dauOsTeFzJGXCi6xda_entM46lPyq_cjgzGPtV62cv6cvr08HdIDa5',
      HERO_SHOWCASE_URL,
    ],
    subtitle: 'Matte White / Cobalt Blue • Ships in 2–4 days',
    description:
      '40-hour active noise cancellation headphones with spatial audio, dual-device Bluetooth 5.4 pairing, and USB-C fast charging.',
    specs: [
      { label: 'Driver Size', value: '40mm Custom Dynamic' },
      { label: 'Battery Life', value: '40h ANC On / 60h ANC Off' },
      { label: 'Connectivity', value: 'Bluetooth 5.4 + 3.5mm Aux + USB-C' },
      { label: 'Warranty', value: '12-Month International OGS Cover' },
    ],
    status: 'published',
    stockCount: 48,
    createdOrder: 16,
  },
  {
    id: 'laptop',
    title: 'AeroBook Pro 14" Ultrabook',
    division: 'physical',
    category: 'Computers',
    subcategory: 'Laptops',
    brand: 'AeroTech',
    inventorySource: 'sample',
    priceUsd: 949.0,
    markupLabel: 'Standard',
    rating: 4.8,
    reviewsCount: 196,
    badge: 'Trending',
    badgeTone: 'primary',
    availabilityLabel: 'Ships 2–4 days',
    availabilityTone: 'success',
    imageUrl:
      'https://lh3.googleusercontent.com/aida/ALJJyrCo4vstRd4sVeGEGBZID7Dd5peqdPQ33Zf2QPs185qGNlRSnoThBlob0R31AC_7-XaK6aymtXgAJwxulMIx8fLWJwj0LXGWNw259XW0BGC0Fb_HBvCHu8kGZhQPWyxEZAbPjKvn9ULQOqo71TdV-JmaEho2u0cH5I1n9Ari5LQkNeZP_1HP5u-lxYc6j76vVgxKL58vZi3ndC8u0nvOqEspP521Lhdnx15NuU7eDTqy69Ohnw',
    galleryUrls: [
      'https://lh3.googleusercontent.com/aida/ALJJyrCo4vstRd4sVeGEGBZID7Dd5peqdPQ33Zf2QPs185qGNlRSnoThBlob0R31AC_7-XaK6aymtXgAJwxulMIx8fLWJwj0LXGWNw259XW0BGC0Fb_HBvCHu8kGZhQPWyxEZAbPjKvn9ULQOqo71TdV-JmaEho2u0cH5I1n9Ari5LQkNeZP_1HP5u-lxYc6j76vVgxKL58vZi3ndC8u0nvOqEspP521Lhdnx15NuU7eDTqy69Ohnw',
      HERO_SHOWCASE_URL,
    ],
    subtitle: '16GB RAM / 512GB NVMe • Global Voltage',
    description:
      'Featherweight 14-inch aluminum ultrabook engineered for creators and international professionals with dual Thunderbolt 4 ports.',
    specs: [
      { label: 'Display', value: '14.2" 2.8K IPS Anti-Glare 120Hz' },
      { label: 'Memory & Storage', value: '16GB LPDDR5X / 512GB Gen4 NVMe' },
      { label: 'Charger', value: '65W GaN Universal (NG/UK/US/CA/GH)' },
      { label: 'Weight', value: '1.28 kg Anodized Chassis' },
    ],
    status: 'published',
    stockCount: 14,
    createdOrder: 15,
  },
  {
    id: 'smartphone-x',
    title: 'Lumina 5G Flagship Smartphone',
    division: 'physical',
    category: 'Phones',
    subcategory: 'Smartphones',
    brand: 'Lumina',
    inventorySource: 'sample',
    priceUsd: 689.0,
    markupLabel: 'Standard',
    rating: 4.9,
    reviewsCount: 264,
    badge: 'Unlocked Global 5G',
    badgeTone: 'primary',
    availabilityLabel: 'In Stock',
    availabilityTone: 'success',
    imageUrl: '/src/assets/images/product_smartphone_pro_1797501178582.jpg',
    galleryUrls: [
      '/src/assets/images/product_smartphone_pro_1797501178582.jpg',
      HERO_SHOWCASE_URL,
    ],
    subtitle: '256GB Titanium Blue • Dual eSIM + Physical SIM',
    description:
      'Factory-unlocked 5G smartphone compatible with Nigerian, UK, and US bands with pro triple-lens camera.',
    specs: [
      { label: 'Display', value: '6.5" LTPO OLED 120Hz' },
      { label: 'SIM Support', value: 'Dual SIM (Nano + eSIM) Unlocked' },
      { label: 'Storage', value: '256GB UFS 4.0' },
      { label: 'Battery', value: '5000 mAh • 45W USB-C' },
    ],
    status: 'published',
    stockCount: 22,
    createdOrder: 18,
  },
  {
    id: 'watch',
    title: 'Chrono Steel Minimalist Watch',
    division: 'physical',
    category: 'Watches',
    subcategory: 'Chronographs',
    brand: 'Vanguard',
    inventorySource: 'sample',
    priceUsd: 145.0,
    markupLabel: 'Standard',
    rating: 4.7,
    reviewsCount: 89,
    availabilityLabel: 'In Stock',
    availabilityTone: 'success',
    imageUrl:
      'https://lh3.googleusercontent.com/aida/ALJJyrBAdPQR0n7VbID4C1vrK6NxXXnnzUtFMgs0IA-w5DsUUIqM-U6ZKUIDE9_bCAZKGjZEMEa3-chnFoSQMonSS3HrIB2LkzkXqWnw1RUKbiD5wTHXT4l8m0qmeQOt7LIOyCX8gSEbvszQhPv-WmnWpjsN9tLn2350ySPLP0brMNrp2X6uyKuD51-o1UeuPPTis7X4v4tEC31m4XKISLOGOCG353Fs-jwZW98c1maXVnzDHFcjDw',
    galleryUrls: [
      'https://lh3.googleusercontent.com/aida/ALJJyrBAdPQR0n7VbID4C1vrK6NxXXnnzUtFMgs0IA-w5DsUUIqM-U6ZKUIDE9_bCAZKGjZEMEa3-chnFoSQMonSS3HrIB2LkzkXqWnw1RUKbiD5wTHXT4l8m0qmeQOt7LIOyCX8gSEbvszQhPv-WmnWpjsN9tLn2350ySPLP0brMNrp2X6uyKuD51-o1UeuPPTis7X4v4tEC31m4XKISLOGOCG353Fs-jwZW98c1maXVnzDHFcjDw',
    ],
    subtitle: 'Brushed 316L Steel • Sapphire Glass',
    description:
      'Minimalist sapphire-crystal chronograph wristwatch with Japanese quartz movement and 5ATM water resistance.',
    specs: [
      { label: 'Case Material', value: '316L Brushed Stainless Steel (40mm)' },
      { label: 'Crystal', value: 'Scratch-Resistant Sapphire' },
      { label: 'Water Resistance', value: '5 ATM (50 meters)' },
    ],
    status: 'published',
    stockCount: 26,
    createdOrder: 12,
  },
  {
    id: 'sneakers',
    title: 'Velocity Knit Running Sneakers',
    division: 'physical',
    category: 'Shoes',
    subcategory: 'Athletic Footwear',
    brand: 'AeroStride',
    inventorySource: 'sample',
    priceUsd: 118.0,
    markupLabel: 'Standard',
    rating: 4.8,
    reviewsCount: 328,
    badge: 'Save 15%',
    badgeTone: 'warning',
    availabilityLabel: 'In Stock',
    availabilityTone: 'success',
    imageUrl:
      'https://lh3.googleusercontent.com/aida/ALJJyrDqEwv0GbeJk2ySxkWATJ9zZeeHhsvPwDUT-wMUYGHAtaSZhfrAJRdB2PdhB9lUxk9z3UPVB9obic4tdysDg1TAmV_EY1_U3frwSKP-vjtOoz0RO38UH7EZFWiq_w30SYtXAu6RI8anGKke1dgf1xP4QUfBTwJ31945aLCrFlNa4ymkLHMktiiqvOfGntKsf_bwuv4RUG5a6lRYsXlTP23mTuS0EMTV-MI9qWagHbViCDX2k4RDxQ',
    galleryUrls: [
      'https://lh3.googleusercontent.com/aida/ALJJyrDqEwv0GbeJk2ySxkWATJ9zZeeHhsvPwDUT-wMUYGHAtaSZhfrAJRdB2PdhB9lUxk9z3UPVB9obic4tdysDg1TAmV_EY1_U3frwSKP-vjtOoz0RO38UH7EZFWiq_w30SYtXAu6RI8anGKke1dgf1xP4QUfBTwJ31945aLCrFlNa4ymkLHMktiiqvOfGntKsf_bwuv4RUG5a6lRYsXlTP23mTuS0EMTV-MI9qWagHbViCDX2k4RDxQ',
    ],
    subtitle: 'Breathable Engineered Mesh • Unisex',
    description:
      'Responsive nitrogen-infused midsole running sneakers built for daily mileage, studio sessions, and airport travel.',
    specs: [
      { label: 'Upper', value: '3D Breathable Knit Mesh' },
      { label: 'Cushioning', value: 'Nitrogen Foam Midsole' },
      { label: 'Sizing', value: 'EU 38 – EU 46 Available' },
    ],
    status: 'published',
    stockCount: 9,
    createdOrder: 11,
  },
  {
    id: 'espresso',
    title: 'Barista Compact Espresso Maker',
    division: 'physical',
    category: 'Appliances',
    subcategory: 'Home & Kitchen',
    brand: 'BrewCraft',
    inventorySource: 'sample',
    priceUsd: 265.0,
    markupLabel: 'Standard',
    rating: 4.8,
    reviewsCount: 214,
    availabilityLabel: 'In Stock',
    availabilityTone: 'success',
    imageUrl:
      'https://lh3.googleusercontent.com/aida/ALJJyrC4zykREZvQTeJ-wrHjQ8JXPWJaePedGIWiCvvcWRrY_1U5rG5nsRCnspPH1hRt_CzX5pO-UBqggKsr2srevFbN22vefTL8MkfUFaaqfmaO4O7u7t2WRp6pf0ucID4QeQa0c1Pgl08yTfyR_JMPrOfbzXu9l0W04lcaYz5PHbjEBfb_nBr6rzHtUXX0YqiBttbVNMljhccrg5joijEr2qdZBjbwIDvfYnEJfJ-TM6Br4sSQRTPZZg',
    galleryUrls: [
      'https://lh3.googleusercontent.com/aida/ALJJyrC4zykREZvQTeJ-wrHjQ8JXPWJaePedGIWiCvvcWRrY_1U5rG5nsRCnspPH1hRt_CzX5pO-UBqggKsr2srevFbN22vefTL8MkfUFaaqfmaO4O7u7t2WRp6pf0ucID4QeQa0c1Pgl08yTfyR_JMPrOfbzXu9l0W04lcaYz5PHbjEBfb_nBr6rzHtUXX0YqiBttbVNMljhccrg5joijEr2qdZBjbwIDvfYnEJfJ-TM6Br4sSQRTPZZg',
    ],
    subtitle: '15-Bar Stainless Steel • 110V/230V',
    description:
      'Compact stainless steel espresso machine with PID thermal control, 58mm portafilter, and commercial steam wand.',
    specs: [
      { label: 'Pump Pressure', value: '15-Bar Italian ULKA Pump' },
      { label: 'Voltage Options', value: '110V (US/CA) & 230V (NG/UK/GH)' },
      { label: 'Water Tank', value: '1.5L Removable Reservoir' },
    ],
    status: 'published',
    stockCount: 19,
    createdOrder: 10,
  },
  {
    id: 'tote-bag',
    title: 'Structured Leather Work Tote',
    division: 'physical',
    category: 'Bags',
    subcategory: 'Fashion & Accessories',
    brand: 'Atelier Lagos',
    inventorySource: 'sample',
    priceUsd: 135.0,
    markupLabel: 'Standard',
    rating: 4.9,
    reviewsCount: 178,
    availabilityLabel: 'In Stock',
    availabilityTone: 'success',
    imageUrl:
      'https://lh3.googleusercontent.com/aida/ALJJyrBaQs5x7lRWkg4yMGEHWAJLpNYt6KJ6z7WWyO-nZJFdEvkj115RbyJaL8oOVixNyiUtQPJjWj1n3P2dOiSsWpkmoCu14hYraTu-DySJFXcIX91gWRcYLcLeo2smf9rueW74CEKIkIWXFilqxqZ3kDUlMUnEsEAxoSZ7ZeNTWmkG_VWgHIUhsYAr_s2zcWDRpNJx0oVZS0S-Cckoj6Ea9Le4h9tVAeSFnWu_vpdNKIRn2y5-5Oq3mw',
    galleryUrls: [
      'https://lh3.googleusercontent.com/aida/ALJJyrBaQs5x7lRWkg4yMGEHWAJLpNYt6KJ6z7WWyO-nZJFdEvkj115RbyJaL8oOVixNyiUtQPJjWj1n3P2dOiSsWpkmoCu14hYraTu-DySJFXcIX91gWRcYLcLeo2smf9rueW74CEKIkIWXFilqxqZ3kDUlMUnEsEAxoSZ7ZeNTWmkG_VWgHIUhsYAr_s2zcWDRpNJx0oVZS0S-Cckoj6Ea9Le4h9tVAeSFnWu_vpdNKIRn2y5-5Oq3mw',
    ],
    subtitle: 'Full-Grain Leather • Fits 15" Laptop',
    description:
      'Structured full-grain pebble leather work tote with padded laptop sleeve, internal bottle pocket, and zip top closure.',
    specs: [
      { label: 'Material', value: 'Full-Grain Pebble Cowhide Leather' },
      { label: 'Laptop Fit', value: 'Up to 15-inch MacBook / Ultrabook' },
      { label: 'Dimensions', value: '38 cm × 29 cm × 13 cm' },
    ],
    status: 'published',
    stockCount: 31,
    createdOrder: 9,
  },
  {
    id: 'ergo-chair',
    title: 'ErgoMesh Pro Task Chair',
    division: 'physical',
    category: 'Furniture',
    subcategory: 'Home Office',
    brand: 'WorkCraft',
    inventorySource: 'sample',
    priceUsd: 329.0,
    markupLabel: 'Standard',
    rating: 4.8,
    reviewsCount: 142,
    badge: 'Home Office Pick',
    badgeTone: 'neutral',
    availabilityLabel: 'In Stock',
    availabilityTone: 'success',
    imageUrl: '/src/assets/images/product_ergo_chair_1797501178365.jpg',
    galleryUrls: ['/src/assets/images/product_ergo_chair_1797501178365.jpg'],
    subtitle: 'Cobalt Mesh / White Frame • Adaptive Lumbar',
    description:
      'Breathable ergonomic mesh office chair featuring 4D armrests, synchronized tilt lock, and dynamic lumbar support.',
    specs: [
      { label: 'Lumbar Support', value: 'Dynamic Self-Adjusting Spine Rest' },
      { label: 'Weight Capacity', value: 'Up to 136 kg (300 lbs)' },
      { label: 'Assembly', value: '15-Minute Tool-Included Setup' },
    ],
    status: 'published',
    stockCount: 12,
    createdOrder: 17,
  },
  {
    id: 'serum-kit',
    title: 'Radiance Vitamin C + HA Serum',
    division: 'physical',
    category: 'Beauty',
    subcategory: 'Skincare',
    brand: 'PureBotanics',
    inventorySource: 'sample',
    priceUsd: 44.0,
    markupLabel: 'Standard',
    rating: 4.9,
    reviewsCount: 310,
    badge: 'Clean Formula',
    badgeTone: 'success',
    availabilityLabel: 'In Stock',
    availabilityTone: 'success',
    imageUrl: '/src/assets/images/product_skincare_serum_1797501178682.jpg',
    galleryUrls: ['/src/assets/images/product_skincare_serum_1797501178682.jpg'],
    subtitle: '30ml Frosted Dropper • Dermatologist Tested',
    description:
      'Stabilized 15% Vitamin C and hyaluronic acid hydrating facial serum formulated for daily barrier brightening.',
    specs: [
      { label: 'Active Ingredients', value: '15% L-Ascorbic Acid + Hyaluronic Acid' },
      { label: 'Volume', value: '30 ml / 1.0 fl oz' },
      { label: 'Skin Type', value: 'All Skin Types, Fragrance-Free' },
    ],
    status: 'published',
    stockCount: 64,
    createdOrder: 14,
  },
  {
    id: 'notion-kit',
    title: 'Business & Finance Notion Kit',
    division: 'digital',
    category: 'Templates & PDF',
    subcategory: 'Productivity Kits',
    brand: 'OGS Originals',
    inventorySource: 'owned',
    priceUsd: 29.0,
    markupLabel: 'Owned Digital',
    rating: 4.9,
    reviewsCount: 540,
    badge: 'Instant Download',
    badgeTone: 'primary',
    availabilityLabel: 'PDF + ZIP',
    availabilityTone: 'primary',
    imageUrl:
      'https://lh3.googleusercontent.com/aida/ALJJyrCGvqvssP2fTNBuaBk-dSkm9qtZ3swozZzAtB87gZiGNetVcXeFkwZMVj8PpvEWdWSuqf2Xajxq9vuGUTyapO0gPoMrDc9XXKC0gam_sZ7dlrDCmE9IoKM4Sq1U_BEexixnDvxwFC8cbNJ-UPuyVRYnhWCSMBxs0R9QenTIN_L4jYaLObAZm_ijq11tgF9Wd4QFASl6NVPNz0MkzBarRD76X6NzakyxBupM8rO4fxLTWS-Is9yBnr5muPM',
    galleryUrls: [
      'https://lh3.googleusercontent.com/aida/ALJJyrCGvqvssP2fTNBuaBk-dSkm9qtZ3swozZzAtB87gZiGNetVcXeFkwZMVj8PpvEWdWSuqf2Xajxq9vuGUTyapO0gPoMrDc9XXKC0gam_sZ7dlrDCmE9IoKM4Sq1U_BEexixnDvxwFC8cbNJ-UPuyVRYnhWCSMBxs0R9QenTIN_L4jYaLObAZm_ijq11tgF9Wd4QFASl6NVPNz0MkzBarRD76X6NzakyxBupM8rO4fxLTWS-Is9yBnr5muPM',
    ],
    subtitle: 'PDF + ZIP • Delivered to Customer Library',
    description:
      'Complete multi-currency cashflow tracker, invoice generator, and operating handbook built for international founders.',
    specs: [
      { label: 'Delivery Format', value: 'Notion Workspace Link + PDF Handbook + CSV Pack' },
      { label: 'Version', value: 'v2.4 Updated Dec 2026' },
      { label: 'License', value: 'Single Commercial & Personal License' },
    ],
    status: 'published',
    stockCount: 999,
    createdOrder: 13,
  },
  {
    id: 'ebook-playbook',
    title: 'International E-Commerce Playbook',
    division: 'digital',
    category: 'E-Books & Kits',
    subcategory: 'E-Books',
    brand: 'OGS Originals',
    inventorySource: 'owned',
    priceUsd: 18.0,
    markupLabel: 'Owned Digital',
    rating: 4.8,
    reviewsCount: 382,
    badge: 'E-Book PDF',
    badgeTone: 'primary',
    availabilityLabel: 'PDF • 184 Pages',
    availabilityTone: 'primary',
    imageUrl: '/src/assets/images/product_ebook_playbook_1797501178588.jpg',
    galleryUrls: ['/src/assets/images/product_ebook_playbook_1797501178588.jpg'],
    subtitle: '184-Page Guide • Cross-Border Logistics & Pricing',
    description:
      'Actionable frameworks for sourcing, customs duties, multi-currency pricing, and customer retention across West Africa, UK, and North America.',
    specs: [
      { label: 'Format', value: 'High-Resolution Interactive PDF (12.6 MB)' },
      { label: 'Pages', value: '184 Illustrated Pages' },
      { label: 'Updates', value: 'Lifetime Free Edition Updates' },
    ],
    status: 'published',
    stockCount: 999,
    createdOrder: 19,
  },
  {
    id: 'figma-ui-kit',
    title: 'Figma SaaS & Marketplace UI Kit',
    division: 'digital',
    category: 'Templates & PDF',
    subcategory: 'Design Systems',
    brand: 'OGS Originals',
    inventorySource: 'owned',
    priceUsd: 42.0,
    markupLabel: 'Owned Digital',
    rating: 4.9,
    reviewsCount: 215,
    badge: 'Instant ZIP',
    badgeTone: 'primary',
    availabilityLabel: 'Figma + ZIP',
    availabilityTone: 'primary',
    iconName: 'design_services',
    subtitle: '120+ Auto-Layout Screens • Design Tokens',
    description:
      'Production-ready Figma design system featuring responsive storefront grids, checkout flows, and executive analytics dashboards.',
    specs: [
      { label: 'Components', value: '450+ Variable-Bound Components' },
      { label: 'File Format', value: '.fig Source + Token JSON' },
      { label: 'License', value: 'Unlimited Client Projects' },
    ],
    status: 'published',
    stockCount: 999,
    createdOrder: 8,
  },
  {
    id: 'video-luts',
    title: '4K Creator Video LUTs & Audio Pack',
    division: 'digital',
    category: 'Video & Assets',
    subcategory: 'Creator Assets',
    brand: 'StudioKit',
    inventorySource: 'owned',
    priceUsd: 24.0,
    markupLabel: 'Owned Digital',
    rating: 4.7,
    reviewsCount: 164,
    availabilityLabel: '4K Pack • 320 MB',
    availabilityTone: 'primary',
    iconName: 'movie',
    subtitle: '35 Cinema LUTs + 80 Foley Audio Stems',
    description:
      'Color grading LUTs compatible with Premiere, DaVinci Resolve, and CapCut Desktop paired with royalty-free sound effects.',
    specs: [
      { label: 'Compatibility', value: 'DaVinci Resolve, Premiere, Final Cut, CapCut' },
      { label: 'File Types', value: '.CUBE + 24-bit WAV Audio' },
      { label: 'Size', value: '320 MB Secure Archive' },
    ],
    status: 'published',
    stockCount: 999,
    createdOrder: 7,
  },
  {
    id: 'canva-pro',
    title: 'Canva Pro Annual Seat',
    division: 'subscription',
    category: 'Authorised',
    subcategory: 'Design Suites',
    brand: 'Canva',
    inventorySource: 'sample',
    priceUsd: 54.0,
    markupLabel: 'Standard',
    rating: 5.0,
    reviewsCount: 890,
    badge: 'Instant Activation',
    badgeTone: 'success',
    availabilityLabel: '365 Days',
    availabilityTone: 'primary',
    iconName: 'design_services',
    subtitle: 'Authorised Email Activation • Valid until 17 Dec 2027',
    description:
      'Full brand kits, background remover, magic resize, and 100M+ stock assets activated on your personal or team email.',
    specs: [
      { label: 'Duration', value: '12 Months (365 Days)' },
      { label: 'Activation Method', value: 'Direct Email Team Seat Invite' },
      { label: 'Renewal', value: 'Reminder Sent 7 Days Before Expiry' },
    ],
    status: 'active',
    stockCount: 999,
    createdOrder: 6,
  },
  {
    id: 'capcut-pro',
    title: 'CapCut Pro (6-Month Plan)',
    division: 'subscription',
    category: 'Authorised',
    subcategory: 'Video Editing',
    brand: 'CapCut',
    inventorySource: 'sample',
    priceUsd: 38.0,
    markupLabel: 'Standard',
    rating: 4.9,
    reviewsCount: 412,
    badge: '6-Month Authorised',
    badgeTone: 'success',
    availabilityLabel: '180 Days',
    availabilityTone: 'primary',
    iconName: 'video_settings',
    subtitle: 'Instant License Key • 4K Export & Cloud Sync',
    description:
      '4K HDR export, AI auto-captions, vocal isolation, and pro transitions across desktop and mobile apps.',
    specs: [
      { label: 'Duration', value: '6 Months (180 Days)' },
      { label: 'Activation Method', value: 'Authorised License Key' },
      { label: 'Devices', value: 'Desktop + iOS + Android' },
    ],
    status: 'active',
    stockCount: 999,
    createdOrder: 5,
  },
  {
    id: 'netflix-4k',
    title: 'Netflix Premium 4K (1-Month)',
    division: 'subscription',
    category: 'Authorised',
    subcategory: 'Streaming',
    brand: 'Netflix',
    inventorySource: 'sample',
    priceUsd: 19.5,
    markupLabel: 'Standard',
    rating: 4.8,
    reviewsCount: 520,
    badge: 'Renewable',
    badgeTone: 'primary',
    availabilityLabel: '30 Days',
    availabilityTone: 'primary',
    iconName: 'subscriptions',
    subtitle: 'Ultra HD Streaming Voucher • Automated Reminders',
    description:
      'Ultra HD 4K streaming access voucher with transparent billing period and expiry reminders inside your OGS account.',
    specs: [
      { label: 'Duration', value: '1 Month (Renewable)' },
      { label: 'Quality', value: '4K Ultra HD + Spatial Audio' },
      { label: 'Expiry Tracking', value: 'Tracked in Customer Dashboard' },
    ],
    status: 'active',
    stockCount: 999,
    createdOrder: 4,
  },
];

export interface SubscriptionPlan {
  id: string;
  name: string;
  productTitle: string;
  statusBadge: string;
  statusTone: 'success' | 'primary';
  description: string;
  duration: string;
  activation: string;
  expiryPreview: string;
  priceUsd: number;
}

export const SUBSCRIPTION_PLANS: SubscriptionPlan[] = [
  {
    id: 'canva-pro',
    name: 'Canva Pro',
    productTitle: 'Canva Pro Annual Seat',
    statusBadge: 'Active • Authorised',
    statusTone: 'success',
    description: 'Full brand kits, background remover, and 100M+ stock assets activated on your email.',
    duration: '12 Months',
    activation: 'Email Invite (15 mins)',
    expiryPreview: '17 Dec 2027',
    priceUsd: 54.0,
  },
  {
    id: 'capcut-pro',
    name: 'CapCut Pro',
    productTitle: 'CapCut Pro (6-Month Plan)',
    statusBadge: 'Active • Authorised',
    statusTone: 'success',
    description: '4K export, AI auto-captions, cloud workspace, and pro transitions for creators.',
    duration: '6 Months',
    activation: 'Instant License Key',
    expiryPreview: '17 Jun 2027',
    priceUsd: 38.0,
  },
  {
    id: 'netflix-4k',
    name: 'Netflix Premium 4K',
    productTitle: 'Netflix Premium 4K (1-Month)',
    statusBadge: 'Renewable',
    statusTone: 'primary',
    description: 'Ultra HD streaming voucher with automated renewal reminders before expiry.',
    duration: '1 Month (Renewable)',
    activation: 'Authorised Voucher',
    expiryPreview: '17 Jan 2027',
    priceUsd: 19.5,
  },
];

export interface DigitalShowcaseItem {
  id: string;
  title: string;
  meta: string;
  priceUsd: number;
}

export const DIGITAL_SHOWCASE: DigitalShowcaseItem[] = [
  { id: 'ebook-playbook', title: 'E-Commerce Playbook', meta: 'PDF • 184 Pages', priceUsd: 18.0 },
  { id: 'figma-ui-kit', title: 'Figma SaaS UI Kit', meta: 'Design File • ZIP', priceUsd: 42.0 },
  { id: 'video-luts', title: 'Video Editing LUTs', meta: '4K Video Pack', priceUsd: 24.0 },
];

export const POPULAR_CATEGORIES = [
  { label: 'Electronics', icon: 'devices', division: 'physical' as const },
  { label: 'Phones', icon: 'smartphone', division: 'physical' as const },
  { label: 'Computers', icon: 'laptop_mac', division: 'physical' as const },
  { label: 'Fashion', icon: 'checkroom', division: 'physical' as const },
  { label: 'Watches', icon: 'watch', division: 'physical' as const },
  { label: 'Home & Kitchen', icon: 'coffee_maker', division: 'physical' as const },
  { label: 'E-Books & Kits', icon: 'menu_book', division: 'digital' as const },
  { label: 'Subscriptions', icon: 'bolt', division: 'subscription' as const },
];

export interface CategoryRecord {
  id: string;
  name: string;
  division: DivisionType;
  icon: string;
  subcategories: string[];
  active: boolean;
}

export const INITIAL_CATEGORIES: CategoryRecord[] = [
  {
    id: 'cat-electronics',
    name: 'Electronics',
    division: 'physical',
    icon: 'devices',
    subcategories: ['Audio & Headphones', 'Smart Accessories', 'Chargers & Power'],
    active: true,
  },
  {
    id: 'cat-phones',
    name: 'Phones',
    division: 'physical',
    icon: 'smartphone',
    subcategories: ['Smartphones', 'Cases & Screen Protection'],
    active: true,
  },
  {
    id: 'cat-computers',
    name: 'Computers',
    division: 'physical',
    icon: 'laptop_mac',
    subcategories: ['Laptops', 'Monitors & Docks'],
    active: true,
  },
  {
    id: 'cat-fashion',
    name: 'Fashion',
    division: 'physical',
    icon: 'checkroom',
    subcategories: ['Bags', 'Shoes', 'Apparel'],
    active: true,
  },
  {
    id: 'cat-watches',
    name: 'Watches',
    division: 'physical',
    icon: 'watch',
    subcategories: ['Chronographs', 'Minimalist Quartz'],
    active: true,
  },
  {
    id: 'cat-home-kitchen',
    name: 'Home & Kitchen',
    division: 'physical',
    icon: 'coffee_maker',
    subcategories: ['Appliances', 'Furniture', 'Home Office'],
    active: true,
  },
  {
    id: 'cat-beauty',
    name: 'Beauty',
    division: 'physical',
    icon: 'spa',
    subcategories: ['Skincare', 'Personal Care'],
    active: true,
  },
  {
    id: 'cat-digital',
    name: 'Templates & PDF',
    division: 'digital',
    icon: 'menu_book',
    subcategories: ['Productivity Kits', 'E-Books', 'Design Systems', 'Creator Packs'],
    active: true,
  },
  {
    id: 'cat-subscriptions',
    name: 'Authorised',
    division: 'subscription',
    icon: 'subscriptions',
    subcategories: ['Design Suites', 'Video Editing', 'Streaming'],
    active: true,
  },
];

export interface ReviewRecord {
  id: string;
  productId: string;
  userId: string;
  authorName: string;
  rating: number;
  title: string;
  comment: string;
  verifiedPurchase: boolean;
  status: 'published' | 'held';
  dateLabel: string;
}

export const INITIAL_REVIEWS: ReviewRecord[] = [
  {
    id: 'rev-headphones-1',
    productId: 'headphones',
    userId: 'demo-user',
    authorName: 'Adaeze Okafor',
    rating: 5,
    title: 'Crisp ANC for flights between Lagos and London',
    comment:
      'Battery lasted two full long-haul flights without recharging and dual pairing switches smoothly between my laptop and phone.',
    verifiedPurchase: true,
    status: 'published',
    dateLabel: '16 Dec 2026',
  },
  {
    id: 'rev-headphones-2',
    productId: 'headphones',
    userId: 'buyer-uk-1',
    authorName: 'Marcus Reid',
    rating: 5,
    title: 'Clean build quality and fast UK dispatch',
    comment: 'Arrived in 3 business days with DHL tracking. Comfortable ear cups for 8-hour studio calls.',
    verifiedPurchase: true,
    status: 'published',
    dateLabel: '12 Dec 2026',
  },
  {
    id: 'rev-notion-1',
    productId: 'notion-kit',
    userId: 'demo-user',
    authorName: 'Adaeze Okafor',
    rating: 5,
    title: 'Multi-currency cashflow sheets saved hours',
    comment: 'Downloaded immediately from the Digital Library right after order confirmation.',
    verifiedPurchase: true,
    status: 'published',
    dateLabel: '11 Dec 2026',
  },
  {
    id: 'rev-canva-1',
    productId: 'canva-pro',
    userId: 'buyer-gh-1',
    authorName: 'Kwame Mensah',
    rating: 5,
    title: 'Verified seat invite arrived promptly',
    comment: 'Clear expiry date in my dashboard and works across all brand kits.',
    verifiedPurchase: true,
    status: 'published',
    dateLabel: '09 Dec 2026',
  },
];

export interface CartEntry {
  productId: string;
  title: string;
  division: DivisionType;
  category: string;
  unitUsd: number;
  qty: number;
  imageUrl?: string;
  iconName?: string;
  subtitle: string;
}

export const DEFAULT_CART_ITEMS: CartEntry[] = [
  {
    productId: 'headphones',
    title: 'Studio Wireless ANC Headphones',
    division: 'physical',
    category: 'Electronics',
    unitUsd: 189.0,
    qty: 1,
    imageUrl: INITIAL_PRODUCTS[0].imageUrl,
    subtitle: 'Matte White / Cobalt Blue • Ships in 2–4 days',
  },
  {
    productId: 'notion-kit',
    title: 'Business & Finance Notion Kit',
    division: 'digital',
    category: 'Instant Download',
    unitUsd: 29.0,
    qty: 1,
    imageUrl: INITIAL_PRODUCTS[9].imageUrl,
    subtitle: 'PDF + ZIP • Delivered to Customer Library',
  },
  {
    productId: 'canva-pro',
    title: 'Canva Pro Annual Seat',
    division: 'subscription',
    category: '12 Months',
    unitUsd: 54.0,
    qty: 1,
    iconName: 'design_services',
    subtitle: 'Authorised Email Activation • Valid until 17 Dec 2027',
  },
];

export const DEFAULT_SAVED_ITEMS: CartEntry[] = [
  {
    productId: 'watch',
    title: 'Chrono Steel Minimalist Watch',
    division: 'physical',
    category: 'Watches',
    unitUsd: 145.0,
    qty: 1,
    imageUrl: INITIAL_PRODUCTS[3].imageUrl,
    subtitle: 'Physical • Watches • Ships in 2–4 days',
  },
];

export type PaymentProviderId = 'flutterwave';
export type HistoricalPaymentProviderId = PaymentProviderId | 'paystack' | 'stripe' | 'paypal';
export type OrderPaymentStatus =
  | 'pending'
  | 'processing'
  | 'paid'
  | 'failed'
  | 'cancelled'
  | 'refunded'
  | 'partially_refunded'
  | 'currency_mismatch';
export type FulfilmentState =
  | 'locked_unpaid'
  | 'awaiting_supplier_fulfilment'
  | 'digital_unlocked'
  | 'awaiting_subscription_activation'
  | 'fulfilled'
  | 'cancelled'
  | 'refunded';

export interface PaymentProviderCapability {
  id: PaymentProviderId;
  name: string;
  priority: 'initial_candidate' | 'awaiting_merchant_approval';
  nigeriaBusinessEligible: boolean;
  eligibilitySummary: string;
  merchantOnboardingRequirements: string[];
  eligibleCountries: string[];
  supportedTransactionCurrencies: CurrencyCode[];
  settlementCurrencies: CurrencyCode[];
  settlementNotes: string;
  paymentMethods: string[];
  paymentOptionsByCurrency?: Record<string, string>;
  supportsRefunds: boolean;
  supportsRecurring: boolean;
  webhookSignatureHeader: string;
  requiredEnvVars: string[];
  credentialsConfigured: boolean;
  testModeAvailable: boolean;
  liveModeAllowed: boolean;
  enabledInTestMode: boolean;
  status: 'test_mode_ready' | 'awaiting_merchant_approval' | 'disabled';
}

export interface CurrencyQuoteInfo {
  displayCurrency: CurrencyCode;
  displayAmount: number;
  displayRateFromUsd: number;
  transactionCurrency: CurrencyCode;
  transactionAmount: number;
  transactionRateFromUsd: number;
  settlementCurrency: CurrencyCode;
  settlementAmount: number;
  exchangeRateDisplayToTransaction: number;
  fxRateSource?: 'independent_admin_price' | 'static_reference_sandbox';
  autoConverted?: boolean;
  fxRateDisclaimer?: string;
  fxDisclosure: string;
}

export type TrackingStage =
  | 'payment_confirmed'
  | 'awaiting_supplier_submission'
  | 'order_submitted'
  | 'supplier_accepted'
  | 'processing'
  | 'processing_delayed'
  | 'shipped'
  | 'in_transit'
  | 'customs_processing'
  | 'out_for_delivery'
  | 'delivered'
  | 'delivery_failed'
  | 'cancelled'
  | 'return_requested'
  | 'returned'
  | 'refund_processing'
  | 'refunded'
  | 'failed_fulfilment'
  | 'refund_or_return_processing';

export const TRACKING_STAGE_META: Record<
  TrackingStage,
  { label: string; stepIndex: number; tone: 'primary' | 'success' | 'warning' | 'error' }
> = {
  payment_confirmed: { label: 'Payment Confirmed', stepIndex: 0, tone: 'primary' },
  awaiting_supplier_submission: { label: 'Awaiting Supplier Submission', stepIndex: 1, tone: 'warning' },
  order_submitted: { label: 'Order Submitted', stepIndex: 1, tone: 'primary' },
  supplier_accepted: { label: 'Supplier Accepted', stepIndex: 2, tone: 'primary' },
  processing: { label: 'Supplier Processing', stepIndex: 2, tone: 'primary' },
  processing_delayed: { label: 'Processing Delayed', stepIndex: 2, tone: 'warning' },
  shipped: { label: 'Dispatched', stepIndex: 3, tone: 'primary' },
  in_transit: { label: 'In Transit', stepIndex: 4, tone: 'primary' },
  customs_processing: { label: 'Customs Processing', stepIndex: 5, tone: 'warning' },
  out_for_delivery: { label: 'Out for Delivery', stepIndex: 6, tone: 'primary' },
  delivered: { label: 'Delivered', stepIndex: 7, tone: 'success' },
  delivery_failed: { label: 'Delivery Failed', stepIndex: -1, tone: 'error' },
  cancelled: { label: 'Cancelled', stepIndex: -1, tone: 'error' },
  return_requested: { label: 'Return Requested', stepIndex: -1, tone: 'warning' },
  returned: { label: 'Returned', stepIndex: -1, tone: 'warning' },
  refund_processing: { label: 'Refund Processing', stepIndex: -1, tone: 'warning' },
  refunded: { label: 'Refunded', stepIndex: -1, tone: 'success' },
  failed_fulfilment: { label: 'Failed Fulfilment', stepIndex: -1, tone: 'error' },
  refund_or_return_processing: { label: 'Refund / Return Processing', stepIndex: -1, tone: 'warning' },
};

export interface OrderRecord {
  id: string;
  orderRef: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  countryCode: CurrencyCode;
  gatewayCurrency: CurrencyCode;
  subtotalUsd: number;
  shippingUsd: number;
  discountUsd: number;
  taxUsd: number;
  totalUsd: number;
  status: 'pending_payment' | 'confirmed' | 'dispatched' | 'in_transit' | 'delivered' | 'cancelled';
  paymentStatus?: OrderPaymentStatus;
  paymentProvider?: PaymentProviderId;
  transactionRef?: string;
  displayCurrency?: CurrencyCode;
  transactionCurrency?: CurrencyCode;
  transactionAmount?: number;
  settlementCurrency?: CurrencyCode;
  fulfilmentState?: FulfilmentState;
  trackingStage?: TrackingStage;
  trackingNumber: string;
  carrierName?: string;
  supplierOrderRef?: string;
  estimatedDeliveryWindow?: string;
  shippingAddressSummary?: string;
  itemTitles: string[];
  divisions: string[];
  dateLabel: string;
  primaryImageUrl?: string;
}

export const INITIAL_ORDERS: OrderRecord[] = [
  {
    id: 'OGS-2026-84921',
    orderRef: 'OGS-2026-84921',
    userId: 'demo-user',
    customerName: 'Adaeze Okafor',
    customerEmail: 'adaeze.okafor@example-mail.com',
    countryCode: 'USD',
    gatewayCurrency: 'USD',
    subtotalUsd: 189.0,
    shippingUsd: 28.0,
    discountUsd: 0,
    taxUsd: 9.45,
    totalUsd: 226.45,
    status: 'in_transit',
    trackingNumber: 'DHL-8829-4410-UK',
    shippingAddressSummary: '742 Market Street, Suite 4B, San Francisco, CA 94102, United States',
    itemTitles: ['Studio Wireless ANC Headphones'],
    divisions: ['Physical'],
    dateLabel: '15 Dec 2026',
    primaryImageUrl: INITIAL_PRODUCTS[0].imageUrl,
  },
  {
    id: 'OGS-2026-84102',
    orderRef: 'OGS-2026-84102',
    userId: 'demo-user',
    customerName: 'Adaeze Okafor',
    customerEmail: 'adaeze.okafor@example-mail.com',
    countryCode: 'USD',
    gatewayCurrency: 'USD',
    subtotalUsd: 29.0,
    shippingUsd: 0,
    discountUsd: 0,
    taxUsd: 1.45,
    totalUsd: 30.45,
    status: 'delivered',
    trackingNumber: 'DIGI-INSTANT-84102',
    shippingAddressSummary: 'Digital Delivery — Customer Account Library',
    itemTitles: ['Business & Finance Notion Kit'],
    divisions: ['Digital'],
    dateLabel: '11 Dec 2026',
    primaryImageUrl: INITIAL_PRODUCTS[9].imageUrl,
  },
  {
    id: 'OGS-2026-81004',
    orderRef: 'OGS-2026-81004',
    userId: 'demo-user',
    customerName: 'Adaeze Okafor',
    customerEmail: 'adaeze.okafor@example-mail.com',
    countryCode: 'USD',
    gatewayCurrency: 'USD',
    subtotalUsd: 145.0,
    shippingUsd: 12.0,
    discountUsd: 0,
    taxUsd: 7.25,
    totalUsd: 164.25,
    status: 'delivered',
    trackingNumber: 'FDX-1904-US',
    shippingAddressSummary: '742 Market Street, Suite 4B, San Francisco, CA 94102, United States',
    itemTitles: ['Chrono Steel Minimalist Watch'],
    divisions: ['Physical'],
    dateLabel: '28 Nov 2026',
    primaryImageUrl: INITIAL_PRODUCTS[3].imageUrl,
  },
];

export interface RefundRecord {
  id: string;
  refundRef: string;
  orderRef: string;
  userId: string;
  itemTitle: string;
  customerName: string;
  market: 'NG' | 'UK' | 'US' | 'CA' | 'GH'; // CA/GH historical read-only only
  reason: string;
  amountUsd: number;
  status: 'pending' | 'approved' | 'rejected';
}

export const INITIAL_REFUNDS: RefundRecord[] = [
  {
    id: 'RF-108',
    refundRef: 'RF-108',
    orderRef: 'OGS-2026-84810',
    userId: 'tunde-bakare',
    itemTitle: 'Velocity Knit Running Sneakers',
    customerName: 'Tunde Bakare',
    market: 'NG',
    reason: 'Wrong size received',
    amountUsd: 118.0,
    status: 'pending',
  },
  {
    id: 'RF-109',
    refundRef: 'RF-109',
    orderRef: 'OGS-2026-84855',
    userId: 'sarah-jenkins',
    itemTitle: 'CapCut Pro 6-Month Plan',
    customerName: 'Sarah Jenkins',
    market: 'UK',
    reason: 'Duplicate checkout',
    amountUsd: 38.0,
    status: 'pending',
  },
];

export interface TicketMessageRecord {
  id: string;
  senderUid: string;
  senderName: string;
  senderRole: 'customer' | 'admin';
  body: string;
  dateLabel: string;
}

export type SupportTicketCategory =
  | 'order_shipping'
  | 'payment_billing'
  | 'digital_delivery'
  | 'subscription'
  | 'product_quality'
  | 'complaint_escalation'
  | 'general';

export type SupportTicketPriority = 'low' | 'medium' | 'high' | 'urgent';

export interface TicketRecord {
  id: string;
  ticketRef: string;
  userId: string;
  subject: string;
  message: string;
  category?: SupportTicketCategory;
  priority?: SupportTicketPriority;
  escalated?: boolean;
  orderRef?: string;
  source?: 'manual' | 'ai_support';
  status: 'open' | 'agent_replied' | 'resolved';
  updatedLabel: string;
  messages?: TicketMessageRecord[];
}

export const INITIAL_TICKETS: TicketRecord[] = [
  {
    id: 'TKT-4012',
    ticketRef: 'TKT-4012',
    userId: 'demo-user',
    subject: 'Customs invoice copy for Lagos shipment',
    message: 'Please attach the commercial customs PDF for order OGS-2026-84921.',
    status: 'agent_replied',
    updatedLabel: 'Updated 2 hours ago',
    messages: [
      {
        id: 'msg-1',
        senderUid: 'demo-user',
        senderName: 'Adaeze Okafor',
        senderRole: 'customer',
        body: 'Please attach the commercial customs PDF for order OGS-2026-84921.',
        dateLabel: 'Today • 09:12 AM',
      },
      {
        id: 'msg-2',
        senderUid: 'ogs-support',
        senderName: 'OGS Support Desk',
        senderRole: 'admin',
        body: 'We have queued your commercial customs manifest inside Receipts & Invoices for OGS-2026-84921. Let us know if customs requires any extra recipient ID.',
        dateLabel: 'Today • 11:05 AM',
      },
    ],
  },
  {
    id: 'TKT-3890',
    ticketRef: 'TKT-3890',
    userId: 'demo-user',
    subject: 'Canva Pro seat email confirmation',
    message: 'Canva Pro team invite received and activated successfully.',
    status: 'resolved',
    updatedLabel: 'Resolved 10 Dec 2026',
    messages: [
      {
        id: 'msg-3',
        senderUid: 'demo-user',
        senderName: 'Adaeze Okafor',
        senderRole: 'customer',
        body: 'Checking when my annual Canva Pro seat invite will arrive.',
        dateLabel: '10 Dec 2026 • 14:20',
      },
      {
        id: 'msg-4',
        senderUid: 'ogs-support',
        senderName: 'OGS Support Desk',
        senderRole: 'admin',
        body: 'Authorised invite dispatched and confirmed active through 17 Dec 2027.',
        dateLabel: '10 Dec 2026 • 14:32',
      },
    ],
  },
];

export type CountryIsoCode = 'NG' | 'GB' | 'US' | 'CA' | 'GH';

export interface AddressCountryMeta {
  code: CountryIsoCode;
  name: string;
  currencyKey: CurrencyCode;
}

export const SUPPORTED_ADDRESS_COUNTRIES: readonly AddressCountryMeta[] = [
  { code: 'NG', name: 'Nigeria', currencyKey: 'NGN' },
  { code: 'GB', name: 'United Kingdom', currencyKey: 'GBP' },
  { code: 'US', name: 'United States', currencyKey: 'USD' },
  { code: 'CA', name: 'Canada', currencyKey: 'CAD' },
  { code: 'GH', name: 'Ghana', currencyKey: 'GHS' },
] as const;

const LEGACY_TO_ISO_COUNTRY: Record<string, CountryIsoCode> = {
  NG: 'NG',
  NGN: 'NG',
  GB: 'GB',
  UK: 'GB',
  GBP: 'GB',
  US: 'US',
  USD: 'US',
  CA: 'CA',
  CAD: 'CA',
  GH: 'GH',
  GHS: 'GH',
};

export function normalizeAddressCountryToIso(raw: string | undefined | null): CountryIsoCode {
  const clean = String(raw || '').trim().toUpperCase();
  return LEGACY_TO_ISO_COUNTRY[clean] || 'US';
}

export function isoCountryToMarketCurrencyKey(raw: CountryIsoCode | CurrencyCode | string): CurrencyCode {
  const iso = normalizeAddressCountryToIso(raw);
  const found = SUPPORTED_ADDRESS_COUNTRIES.find((c) => c.code === iso);
  return found?.currencyKey || 'USD';
}

export function formatAddressCountryLabel(raw: CountryIsoCode | CurrencyCode | string): string {
  const iso = normalizeAddressCountryToIso(raw);
  const found = SUPPORTED_ADDRESS_COUNTRIES.find((c) => c.code === iso);
  return found?.name || iso;
}

export interface AddressRecord {
  id: string;
  label: string;
  country: CountryIsoCode;
  street: string;
  city: string;
  postal: string;
  phone: string;
  isPrimary: boolean;
}

export const INITIAL_ADDRESSES: AddressRecord[] = [
  {
    id: 'addr-us-default',
    label: 'United States (Default)',
    country: 'US',
    street: '742 Market Street, Suite 4B',
    city: 'San Francisco',
    postal: 'CA 94102',
    phone: '+1 (415) 555-0194',
    isPrimary: true,
  },
  {
    id: 'addr-ng-lagos',
    label: 'Nigeria (Lagos Hub)',
    country: 'NG',
    street: '14 Admiralty Way, Lekki Phase 1',
    city: 'Lagos',
    postal: '106104',
    phone: '+234 803 555 0142',
    isPrimary: false,
  },
];

export interface CouponRecord {
  id: string;
  code: string;
  discountPercent: number;
  description: string;
  usesCount: number;
  maxUses: number;
  active: boolean;
}

export const INITIAL_COUPONS: CouponRecord[] = [
  {
    id: 'OGS15',
    code: 'OGS15',
    discountPercent: 15,
    description: '15% Off Digital & Physical Bundle • Expires 31 Dec 2026',
    usesCount: 412,
    maxUses: 1000,
    active: true,
  },
];

export interface AuditLogRecord {
  id: string;
  actorUid: string;
  actorEmail: string;
  action: string;
  target: string;
  details: string;
  timestampLabel: string;
}

export const INITIAL_AUDIT_LOGS: AuditLogRecord[] = [
  {
    id: 'audit-boot-1',
    actorUid: 'system',
    actorEmail: 'system@ogsmarket.com',
    action: 'POLICY_VERIFIED',
    target: 'firestore.rules',
    details: 'Super Admin RBAC and server-side Firebase ID token verification active.',
    timestampLabel: '17 Dec 2026 • 04:00 UTC',
  },
];

export interface FaqItem {
  id: string;
  category: 'Shipping' | 'Digital' | 'Subscriptions' | 'Refunds' | 'Payments';
  question: string;
  answer: string;
}

export const FAQ_ITEMS: FaqItem[] = [
  {
    id: 'faq-ship-1',
    category: 'Shipping',
    question: 'Which countries does OGS Market ship physical items to?',
    answer:
      'We ship tracked physical goods to Nigeria, the United Kingdom, and the United States. Super Admin settings control live country availability.',
  },
  {
    id: 'faq-digi-1',
    category: 'Digital',
    question: 'How do I access purchased PDFs, Notion kits, and e-books?',
    answer:
      'Digital items appear inside Customer Account > Digital Library immediately after order confirmation. Note: downloadable files in this phase are license summaries until cloud file storage is connected.',
  },
  {
    id: 'faq-sub-1',
    category: 'Subscriptions',
    question: 'How are Canva Pro, CapCut Pro, and Netflix plans activated and tracked?',
    answer:
      'Each subscription displays its activation method, billing duration, and exact expiry date in Customer Account > Subscriptions with a 7-day renewal reminder preference.',
  },
  {
    id: 'faq-ref-1',
    category: 'Refunds',
    question: 'How do refunds and cancellations work?',
    answer:
      'Confirmed orders that have not yet dispatched can be cancelled in Order Details. Refund requests are submitted directly from Order Details and require explicit Super Administrator approval.',
  },
  {
    id: 'faq-pay-1',
    category: 'Payments',
    question: 'Why does checkout separate Display Currency, Transaction Currency, and Merchant Settlement?',
    answer:
      'OGS Market supports manual selection of NGN, USD, or GBP with independent administrator-managed product prices (no automatic price conversion). All new checkouts are processed through Flutterwave (currently in Test Mode), and digital/subscription fulfilment unlocks only after independent server payment verification.',
  },
];

// Lightweight fuzzy matching for spelling correction in product search
function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

export function suggestCatalogCorrection(
  rawQuery: string,
  catalog: ProductItem[],
): string | null {
  const q = rawQuery.trim().toLowerCase();
  if (q.length < 3) return null;
  const vocab = new Set<string>();
  for (const p of catalog) {
    vocab.add(p.category.toLowerCase());
    if (p.brand) vocab.add(p.brand.toLowerCase());
    for (const word of p.title.toLowerCase().split(/\s+/)) {
      const clean = word.replace(/[^a-z0-9]/g, '');
      if (clean.length >= 4) vocab.add(clean);
    }
  }
  const commonKeywords = [
    'headphones',
    'ultrabook',
    'laptop',
    'smartphone',
    'espresso',
    'sneakers',
    'canva',
    'capcut',
    'netflix',
    'notion',
    'ebook',
    'figma',
    'watch',
    'leather',
    'chair',
    'serum',
  ];
  for (const w of commonKeywords) vocab.add(w);

  if (vocab.has(q)) return null;

  let bestWord: string | null = null;
  let bestDist = Infinity;
  for (const candidate of vocab) {
    const dist = levenshtein(q, candidate);
    const maxAllowed = candidate.length <= 5 ? 2 : 3;
    if (dist > 0 && dist <= maxAllowed && dist < bestDist) {
      bestDist = dist;
      bestWord = candidate;
    }
  }
  return bestWord;
}

export interface PhoneCountryOption {
  id: 'NG' | 'UK' | 'US';
  currencyCode: CurrencyCode;
  country: string;
  dialCode: string;
  minDigits: number;
  maxDigits: number;
  exampleLocal: string;
  stripLeadingZero: boolean;
}

export const PHONE_COUNTRIES: PhoneCountryOption[] = [
  {
    id: 'NG',
    currencyCode: 'NGN',
    country: 'Nigeria',
    dialCode: '+234',
    minDigits: 10,
    maxDigits: 10,
    exampleLocal: '801 234 5678',
    stripLeadingZero: true,
  },
  {
    id: 'UK',
    currencyCode: 'GBP',
    country: 'United Kingdom',
    dialCode: '+44',
    minDigits: 9,
    maxDigits: 10,
    exampleLocal: '7700 900123',
    stripLeadingZero: true,
  },
  {
    id: 'US',
    currencyCode: 'USD',
    country: 'United States',
    dialCode: '+1',
    minDigits: 10,
    maxDigits: 10,
    exampleLocal: '415 555 0198',
    stripLeadingZero: false,
  },
];

export function normalizeAndValidateInternationalPhone(
  rawDialCode: string,
  rawLocalNumber: string,
  countryId?: string,
): { valid: boolean; e164: string; dialCode: string; error?: string } {
  const cleanDial = rawDialCode.trim().replace(/\s+/g, '');
  const normalizedDial = cleanDial.startsWith('+') ? cleanDial : `+${cleanDial.replace(/^0+/, '')}`;
  if (!/^\+[1-9]\d{0,3}$/.test(normalizedDial)) {
    return {
      valid: false,
      e164: '',
      dialCode: normalizedDial,
      error: 'Enter a valid international dialling code (e.g. +234, +44, +1, +233).',
    };
  }

  let digits = rawLocalNumber.replace(/[^\d]/g, '');
  if (!digits) {
    return {
      valid: false,
      e164: '',
      dialCode: normalizedDial,
      error: 'Please enter your phone number.',
    };
  }

  // If user pasted full E.164/country-prefixed digits inside local field, avoid duplicating dial code
  const dialDigits = normalizedDial.slice(1);
  if (digits.startsWith(dialDigits) && digits.length >= dialDigits.length + 7) {
    digits = digits.slice(dialDigits.length);
  }

  const matchedCountry = PHONE_COUNTRIES.find(
    (c) => (countryId ? c.id === countryId : c.dialCode === normalizedDial),
  );
  if (
    (matchedCountry?.stripLeadingZero || ['+234', '+44', '+233'].includes(normalizedDial)) &&
    digits.startsWith('0')
  ) {
    digits = digits.replace(/^0+/, '');
  }

  if (matchedCountry && matchedCountry.dialCode === normalizedDial) {
    if (digits.length < matchedCountry.minDigits || digits.length > matchedCountry.maxDigits) {
      return {
        valid: false,
        e164: '',
        dialCode: normalizedDial,
        error: `Enter a valid ${matchedCountry.country} phone number (${matchedCountry.minDigits}${
          matchedCountry.maxDigits !== matchedCountry.minDigits ? `–${matchedCountry.maxDigits}` : ''
        } digits, e.g. ${matchedCountry.exampleLocal}).`,
      };
    }
  } else if (digits.length < 6 || digits.length > 13) {
    return {
      valid: false,
      e164: '',
      dialCode: normalizedDial,
      error: 'Phone number must contain between 6 and 13 local digits.',
    };
  }

  const e164 = `${normalizedDial}${digits}`;
  if (!/^\+[1-9]\d{6,14}$/.test(e164)) {
    return {
      valid: false,
      e164: '',
      dialCode: normalizedDial,
      error: 'Phone number is not in valid international format.',
    };
  }

  return { valid: true, e164, dialCode: normalizedDial };
}

export const ACTIVE_FX_RATES_FROM_USD: Record<'NGN' | 'USD' | 'GBP', number> = {
  USD: 1,
  NGN: 1620,
  GBP: 0.79,
};

export function convertActiveCurrencyAmount(
  amount: number,
  from: 'NGN' | 'USD' | 'GBP',
  to: 'NGN' | 'USD' | 'GBP',
): number {
  if (from === to) {
    return to === 'NGN' ? Math.round(amount) : Number(amount.toFixed(2));
  }
  const usd = amount / ACTIVE_FX_RATES_FROM_USD[from];
  const converted = usd * ACTIVE_FX_RATES_FROM_USD[to];
  return to === 'NGN' ? Math.round(converted) : Number(converted.toFixed(2));
}

export function currencyToMarketCode(code: CurrencyCode): 'NG' | 'UK' | 'US' {
  if (code === 'NGN') return 'NG';
  if (code === 'GBP') return 'UK';
  return 'US';
}

/**
 * Digital and subscription products are globally visible & purchasable in every country.
 * Physical products unavailable/unshippable in the visitor's selected market are hidden completely.
 */
export function isProductVisibleInMarket(product: ProductItem, curr: CurrencyCode): boolean {
  if (product.status === 'hidden') return false;
  if (product.division === 'digital' || product.division === 'subscription') {
    return true;
  }
  if (Array.isArray(product.unavailableMarkets) && product.unavailableMarkets.length > 0) {
    const market = currencyToMarketCode(curr);
    if (product.unavailableMarkets.includes(market)) {
      return false;
    }
  }
  return true;
}

