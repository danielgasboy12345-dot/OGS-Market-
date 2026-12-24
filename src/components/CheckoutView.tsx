import { useEffect, useMemo, useState } from 'react';
import { CURRENCIES, formatCurrency, isoCountryToMarketCurrencyKey, normalizeAddressCountryToIso } from '../data/catalog';
import type {
  CurrencyCode,
  CurrencyQuoteInfo,
  OrderRecord,
  PaymentProviderCapability,
  PaymentProviderId,
} from '../data/catalog';
import { useStore } from '../context/StoreContext';
import { MarketplaceHeader } from './MarketplaceHeader';
import { ResilientImage } from './ResilientImage';

interface ActivePaymentSession {
  txRef: string;
  orderRef: string;
  providerId: PaymentProviderId;
  providerName: string;
  mode: 'provider_sandbox' | 'test_sandbox_harness';
  authorizationUrl?: string;
  quote: CurrencyQuoteInfo;
  status: 'pending' | 'processing' | 'succeeded' | 'failed' | 'cancelled' | 'currency_mismatch';
  failureReason?: string;
  recordedOrderId?: string;
}

interface ShippingQuoteMethod {
  id: string;
  label: string;
  carrier: string;
  feeUsd: number;
  estimatedDeliveryWindow: string;
}

interface PhysicalShippingQuoteState {
  loading: boolean;
  available: boolean;
  marketCode?: string;
  destinationCountry?: string;
  methods: ShippingQuoteMethod[];
  restrictions: string[];
  supplierNames: string[];
  reason?: string;
  containsSandboxEstimate: boolean;
}

interface AvailabilityCheckState {
  loading: boolean;
  available: boolean;
  unavailableItems: { productId: string; title: string; reason: string }[];
}

function formatExactCurrencyAmount(amount: number, code: CurrencyCode): string {
  const cfg = CURRENCIES[code] || CURRENCIES.USD;
  if (code === 'NGN') {
    return `${cfg.symbol}${Math.round(amount).toLocaleString('en-US')}`;
  }
  return `${cfg.symbol}${amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function CheckoutView() {
  const {
    navigate,
    openCatalog,
    currency,
    managedPricesLoaded,
    getProductCurrencyPrice,
    formatIndependentPrice,
    activeMarkets,
    products,
    cart,
    directCheckoutItem,
    clearDirectCheckout,
    savedCart,
    updateCartQty,
    removeFromCart,
    clearCart,
    saveForLater,
    moveToCart,
    validateCoupon,
    placeOrder,
    updateOrderPaymentResult,
    user,
    getIdToken,
    addresses,
    addAddress,
    showToast,
  } = useStore();

  const primaryAddr = addresses.find((a) => a.isPrimary) || addresses[0];

  const [customerMode, setCustomerMode] = useState<'registered' | 'guest'>(() =>
    user ? 'registered' : 'guest',
  );
  const [guestName, setGuestName] = useState('');
  const [guestEmail, setGuestEmail] = useState('');

  const [deliveryCountry, setDeliveryCountry] = useState<CurrencyCode>(currency);
  const [phone, setPhone] = useState(user && primaryAddr?.phone ? primaryAddr.phone : '');
  const [street, setStreet] = useState(user && primaryAddr?.street ? primaryAddr.street : '');
  const [city, setCity] = useState(user && primaryAddr?.city ? primaryAddr.city : '');
  const [postal, setPostal] = useState(user && primaryAddr?.postal ? primaryAddr.postal : '');

  const [selectedShippingMethodId, setSelectedShippingMethodId] = useState<string>('standard');
  const [shippingQuote, setShippingQuote] = useState<PhysicalShippingQuoteState>({
    loading: false,
    available: true,
    methods: [],
    restrictions: [],
    supplierNames: [],
    containsSandboxEstimate: false,
  });
  const [availabilityCheck, setAvailabilityCheck] = useState<AvailabilityCheckState>({
    loading: false,
    available: true,
    unavailableItems: [],
  });
  const [gatewayCurrency, setGatewayCurrency] = useState<CurrencyCode>(currency);
  const [selectedProvider, setSelectedProvider] = useState<PaymentProviderId>('flutterwave');
  const [providers, setProviders] = useState<PaymentProviderCapability[]>([]);
  const [quote, setQuote] = useState<CurrencyQuoteInfo | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [orderSyncNotice, setOrderSyncNotice] = useState<{
    orderRef: string;
    txRef: string;
    recordedOrderId?: string;
    error: string;
    retrying?: boolean;
  } | null>(null);
  const [paymentSession, setPaymentSession] = useState<ActivePaymentSession | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(
    () => `IDEM-CHK-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
  );

  const [couponInput, setCouponInput] = useState('');
  const [discountRate, setDiscountRate] = useState(0);
  const [appliedCouponCode, setAppliedCouponCode] = useState<string | null>(null);
  const [couponFeedback, setCouponFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const [confirmedOrder, setConfirmedOrder] = useState<OrderRecord | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [verifyingPayment, setVerifyingPayment] = useState(false);
  const [reviewModalOpen, setReviewModalOpen] = useState(false);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);

  const isDirectCheckout = Boolean(directCheckoutItem);
  const activeItems = useMemo(
    () => (directCheckoutItem ? [directCheckoutItem] : cart),
    [directCheckoutItem, cart],
  );
  const totalQty = useMemo(() => activeItems.reduce((sum, item) => sum + item.qty, 0), [activeItems]);
  const hasPhysical = useMemo(() => activeItems.some((item) => item.division === 'physical'), [activeItems]);
  const physicalItemsPayload = useMemo(
    () =>
      activeItems
        .filter((item) => item.division === 'physical')
        .map((item) => ({
          productId: item.productId,
          title: item.title,
          qty: item.qty,
          division: item.division,
          stockCount: products.find((p) => p.id === item.productId)?.stockCount,
        })),
    [activeItems, products],
  );
  const digitalItemsPayload = useMemo(
    () =>
      activeItems
        .filter((item) => item.division === 'digital')
        .map((item) => ({
          productId: item.productId,
          title: item.title,
          qty: item.qty,
        })),
    [activeItems],
  );
  const subscriptionItemsPayload = useMemo(() => {
    const activeEmail =
      customerMode === 'guest'
        ? guestEmail.trim()
        : user?.email || guestEmail.trim() || '';
    return activeItems
      .filter((item) => item.division === 'subscription')
      .map((item) => ({
        productId: item.productId,
        title: item.title,
        qty: item.qty,
        activationEmail: activeEmail || undefined,
      }));
  }, [activeItems, customerMode, guestEmail, user]);
  const hasSubscription = useMemo(() => activeItems.some((i) => i.division === 'subscription'), [activeItems]);
  const missingCurrencyPriceItems = useMemo(() => {
    if (!managedPricesLoaded) return [];
    return activeItems.filter((item) => getProductCurrencyPrice(item.productId, gatewayCurrency) === null);
  }, [activeItems, gatewayCurrency, getProductCurrencyPrice, managedPricesLoaded]);
  const isCurrencyPriceBlocked = missingCurrencyPriceItems.length > 0;
  const selectedShippingOption = useMemo(() => {
    if (!hasPhysical || !shippingQuote.available || shippingQuote.methods.length === 0) return null;
    return (
      shippingQuote.methods.find((m) => m.id === selectedShippingMethodId) ||
      shippingQuote.methods[0]
    );
  }, [hasPhysical, shippingQuote, selectedShippingMethodId]);

  const subtotalUsd = useMemo(
    () => activeItems.reduce((sum, item) => sum + item.unitUsd * item.qty, 0),
    [activeItems],
  );
  const activeShippingUsd =
    activeItems.length > 0 && hasPhysical ? (selectedShippingOption ? selectedShippingOption.feeUsd : 0) : 0;
  const discountUsd = subtotalUsd * discountRate;
  const taxUsd = Math.max(0, (subtotalUsd - discountUsd) * 0.05);
  const totalUsd = Math.max(0, subtotalUsd - discountUsd + activeShippingUsd + taxUsd);

  const [intlMarketInfo, setIntlMarketInfo] = useState<
    Record<
      string,
      {
        phoneCountryCode: string;
        postalCodeRequired: boolean;
        postalCodeExample: string;
        taxDisclosure: { taxName: string; ratePercent: number; rateVerifiedByProfessional: boolean };
        regionalRestrictions: string[];
      }
    >
  >({});

  useEffect(() => {
    let active = true;
    fetch('/api/international/markets')
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          json: {
            ok?: boolean;
            markets?: Array<{
              currencyCode: string;
              phoneCountryCode: string;
              postalCodeRequired: boolean;
              postalCodeExample: string;
              taxDisclosure: { taxName: string; ratePercent: number; rateVerifiedByProfessional: boolean };
              regionalRestrictions: string[];
            }>;
          } | null,
        ) => {
          if (!active || !json?.ok || !Array.isArray(json.markets)) return;
          const map: Record<
            string,
            {
              phoneCountryCode: string;
              postalCodeRequired: boolean;
              postalCodeExample: string;
              taxDisclosure: { taxName: string; ratePercent: number; rateVerifiedByProfessional: boolean };
              regionalRestrictions: string[];
            }
          > = {};
          for (const m of json.markets) map[m.currencyCode] = m;
          setIntlMarketInfo(map);
        },
      )
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    fetch('/api/payments/providers')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { providers?: PaymentProviderCapability[] } | null) => {
        if (!active || !data?.providers) return;
        setProviders(data.providers);
      })
      .catch(() => {
        // Fallback handled gracefully
      });
    return () => {
      active = false;
    };
  }, []);

  // Strictly enforce single-gateway routing and manual NGN / USD / GBP selection on Flutterwave.
  useEffect(() => {
    if (selectedProvider !== 'flutterwave') setSelectedProvider('flutterwave');
    const allowedFlw: CurrencyCode[] = ['NGN', 'USD', 'GBP'];
    if (!allowedFlw.includes(gatewayCurrency)) {
      setGatewayCurrency(allowedFlw.includes(currency) ? currency : 'NGN');
    }
  }, [deliveryCountry, providers, selectedProvider, gatewayCurrency, currency]);

  const cartItemsPricingPayload = useMemo(
    () =>
      activeItems.map((c) => ({
        productId: c.productId,
        qty: c.qty,
        division: c.division,
      })),
    [activeItems],
  );

  useEffect(() => {
    let active = true;
    fetch('/api/payments/quote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        totalUsd,
        countryCode: deliveryCountry,
        displayCurrency: gatewayCurrency,
        transactionCurrency: gatewayCurrency,
        providerId: selectedProvider,
        shippingMethod: selectedShippingOption?.label || 'standard',
        cartItems: cartItemsPricingPayload,
      }),
    })
      .then(async (res) => {
        const data = (await res.json()) as {
          ok?: boolean;
          quote?: CurrencyQuoteInfo;
          error?: string;
        };
        if (!active) return;
        if (res.ok && data.quote) {
          setQuote(data.quote);
          setQuoteError(null);
        } else {
          setQuote(null);
          setQuoteError(data.error || 'Selected provider does not support this country or currency.');
        }
      })
      .catch(() => {
        if (active) setQuoteError('Unable to reach server payment quote calculator.');
      });
    return () => {
      active = false;
    };
  }, [totalUsd, deliveryCountry, currency, gatewayCurrency, selectedProvider, selectedShippingOption, cartItemsPricingPayload]);

  useEffect(() => {
    let active = true;
    if (!hasPhysical || physicalItemsPayload.length === 0) {
      setAvailabilityCheck({ loading: false, available: true, unavailableItems: [] });
      setShippingQuote({
        loading: false,
        available: true,
        methods: [],
        restrictions: [],
        supplierNames: [],
        containsSandboxEstimate: false,
      });
      return;
    }

    setAvailabilityCheck((prev) => ({ ...prev, loading: true }));
    setShippingQuote((prev) => ({ ...prev, loading: true }));

    Promise.all([
      fetch('/api/catalog/validate-availability', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          countryCode: deliveryCountry,
          items: physicalItemsPayload,
        }),
      }).then((r) => r.json()),
      fetch('/api/shipping/quote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          countryCode: deliveryCountry,
          items: physicalItemsPayload,
        }),
      }).then((r) => r.json()),
    ])
      .then(
        ([availData, shipData]: [
          { available?: boolean; unavailableItems?: { productId: string; title: string; reason: string }[] },
          {
            available?: boolean;
            marketCode?: string;
            destinationCountry?: string;
            methods?: ShippingQuoteMethod[];
            restrictions?: string[];
            supplierNames?: string[];
            reason?: string;
            containsSandboxEstimate?: boolean;
          },
        ]) => {
          if (!active) return;
          setAvailabilityCheck({
            loading: false,
            available: Boolean(availData?.available),
            unavailableItems: Array.isArray(availData?.unavailableItems) ? availData.unavailableItems : [],
          });
          setShippingQuote({
            loading: false,
            available: Boolean(shipData?.available),
            marketCode: shipData?.marketCode,
            destinationCountry: shipData?.destinationCountry,
            methods: Array.isArray(shipData?.methods) ? shipData.methods : [],
            restrictions: Array.isArray(shipData?.restrictions) ? shipData.restrictions : [],
            supplierNames: Array.isArray(shipData?.supplierNames) ? shipData.supplierNames : [],
            reason: shipData?.reason,
            containsSandboxEstimate: Boolean(shipData?.containsSandboxEstimate),
          });
        },
      )
      .catch(() => {
        if (!active) return;
        setAvailabilityCheck({
          loading: false,
          available: false,
          unavailableItems: [
            {
              productId: 'network',
              title: 'Stock Verification',
              reason: 'Could not reach server stock validation endpoint.',
            },
          ],
        });
        setShippingQuote({
          loading: false,
          available: false,
          methods: [],
          restrictions: [],
          supplierNames: [],
          reason: 'Shipping quotation unavailable: unable to reach server shipping calculator.',
          containsSandboxEstimate: false,
        });
      });

    return () => {
      active = false;
    };
  }, [hasPhysical, deliveryCountry, physicalItemsPayload]);

  async function handleApplyCoupon(e: React.FormEvent) {
    e.preventDefault();
    const coupon = await validateCoupon(couponInput);
    if (coupon) {
      setDiscountRate(coupon.discountPercent / 100);
      setAppliedCouponCode(coupon.code);
      setCouponFeedback({
        ok: true,
        text: `Coupon ${coupon.code} applied (${coupon.discountPercent}% off subtotal).`,
      });
    } else {
      setDiscountRate(0);
      setAppliedCouponCode(null);
      setCouponFeedback({
        ok: false,
        text: 'Try OGS15 for 15% off.',
      });
    }
  }

  const isMarketPaused = hasPhysical && !activeMarkets[deliveryCountry];
  const shippingAddressSummary = hasPhysical
    ? `${street.trim()}, ${city.trim()}, ${postal.trim()}, ${CURRENCIES[deliveryCountry].country}`
    : 'Digital / Subscription Electronic Delivery';

  const isPhysicalBlocked =
    hasPhysical &&
    (!availabilityCheck.available ||
      !shippingQuote.available ||
      availabilityCheck.loading ||
      shippingQuote.loading);

  function handleOpenFinalReview() {
    if (activeItems.length === 0 || submitting) return;
    if (isMarketPaused) {
      showToast(`${CURRENCIES[deliveryCountry].country} is currently paused for new orders.`);
      return;
    }
    if (hasPhysical && (availabilityCheck.loading || shippingQuote.loading)) {
      showToast('Validating live supplier stock and shipping quotation...');
      return;
    }
    if (hasPhysical && !availabilityCheck.available) {
      showToast(
        availabilityCheck.unavailableItems.map((u) => `${u.title}: ${u.reason}`).join(' | ') ||
          'One or more physical items are out of stock / unavailable.',
      );
      return;
    }
    if (hasPhysical && !shippingQuote.available) {
      showToast(
        shippingQuote.reason ||
          `Shipping quotation unavailable for ${CURRENCIES[deliveryCountry].country}.`,
      );
      return;
    }
    if (isCurrencyPriceBlocked) {
      showToast(
        `Checkout blocked: ${missingCurrencyPriceItems.map((i) => i.title).join(', ')} has no configured ${gatewayCurrency} price. Select another currency or contact support.`,
      );
      return;
    }
    if (quoteError || !quote) {
      showToast(quoteError || 'Select a compatible payment provider and transaction currency.');
      return;
    }
    if (customerMode === 'guest' && (!guestName.trim() || !guestEmail.trim())) {
      showToast('Please enter guest name and email before reviewing your order.');
      return;
    }
    if (hasPhysical && (!street.trim() || !city.trim())) {
      showToast('Please provide a valid street address and city.');
      return;
    }
    if (customerMode === 'registered' && !user) {
      showToast('Please sign in or switch to Guest Checkout.');
      return;
    }
    setReviewModalOpen(true);
  }

  async function handleInitializeServerPayment() {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      showToast('Checkout requires an active internet connection. No payment was initiated or order submitted.');
      return;
    }
    if (activeItems.length === 0 || submitting || isMarketPaused || !quote || isPhysicalBlocked || isCurrencyPriceBlocked) return;
    if (customerMode === 'registered' && !user) {
      showToast('Please sign in or use Guest Checkout.');
      return;
    }
    setSubmitting(true);
    try {
      const custName =
        customerMode === 'guest'
          ? guestName.trim() || 'Guest Shopper'
          : user?.displayName || 'Registered Customer';
      const custEmail =
        customerMode === 'guest'
          ? guestEmail.trim() || 'guest@ogsmarket.com'
          : user?.email || 'customer@ogsmarket.com';

      const shippingLabel = selectedShippingOption
        ? `${selectedShippingOption.label} (${selectedShippingOption.carrier})`
        : 'Digital Electronic Delivery';

      const idToken = await getIdToken();
      const initRes = await fetch('/api/payments/initialize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({
          idempotencyKey,
          customerName: custName,
          customerEmail: custEmail,
          countryCode: deliveryCountry,
          displayCurrency: currency,
          transactionCurrency: gatewayCurrency,
          expectedTransactionCurrency: quote.transactionCurrency,
          expectedTransactionAmount: quote.transactionAmount,
          providerId: selectedProvider,
          subtotalUsd,
          shippingUsd: activeShippingUsd,
          discountUsd,
          taxUsd,
          totalUsd,
          cartItems: cartItemsPricingPayload,
          itemTitles: activeItems.map((c) => c.title),
          divisions: Array.from(new Set(activeItems.map((c) => c.division))),
          physicalItems: physicalItemsPayload,
          digitalItems: digitalItemsPayload,
          subscriptionItems: subscriptionItemsPayload,
          shippingMethod: shippingLabel,
          shippingAddressSummary,
          callbackUrl: window.location.href,
        }),
      });

      const initData = (await initRes.json()) as {
        ok?: boolean;
        error?: string;
        transaction?: {
          txRef: string;
          orderRef: string;
          providerId: PaymentProviderId;
          providerName: string;
          mode: 'provider_sandbox' | 'test_sandbox_harness';
          authorizationUrl?: string;
          quote: CurrencyQuoteInfo;
          status: ActivePaymentSession['status'];
        };
      };

      if (!initRes.ok || !initData.transaction) {
        showToast(initData.error || 'Could not initialize payment session.');
        return;
      }

      const tx = initData.transaction;
      let recordedOrderId: string | undefined;
      if (user && user.emailVerified) {
        const pendingOrder = await placeOrder({
          orderRef: tx.orderRef,
          customerName: custName,
          customerEmail: custEmail,
          countryCode: deliveryCountry,
          gatewayCurrency,
          subtotalUsd,
          shippingUsd: activeShippingUsd,
          discountUsd,
          taxUsd,
          totalUsd,
          shippingMethod: shippingLabel,
          shippingAddressSummary,
          status: 'pending_payment',
          paymentStatus: 'pending',
          paymentProvider: tx.providerId,
          transactionRef: tx.txRef,
          displayCurrency: tx.quote.displayCurrency,
          transactionCurrency: tx.quote.transactionCurrency,
          transactionAmount: tx.quote.transactionAmount,
          settlementCurrency: tx.quote.settlementCurrency,
          fulfilmentState: 'locked_unpaid',
          carrierName: selectedShippingOption?.carrier,
          estimatedDeliveryWindow: selectedShippingOption?.estimatedDeliveryWindow,
          clearCartOnCreate: false,
          itemsOverride: isDirectCheckout ? activeItems : undefined,
        });
        recordedOrderId = pendingOrder.id;
      }

      setReviewModalOpen(false);
      setPaymentSession({
        txRef: tx.txRef,
        orderRef: tx.orderRef,
        providerId: tx.providerId,
        providerName: tx.providerName,
        mode: tx.mode,
        authorizationUrl: tx.authorizationUrl,
        quote: tx.quote,
        status: tx.status,
        recordedOrderId,
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSandboxOutcomeAndVerify(
    outcome: 'succeeded' | 'failed' | 'cancelled' | 'currency_mismatch' | 'check_only',
  ) {
    if (!paymentSession || verifyingPayment) return;
    setVerifyingPayment(true);
    try {
      const idToken = await getIdToken();
      const authHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      };

      if (outcome !== 'check_only') {
        await fetch('/api/payments/sandbox-complete', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            txRef: paymentSession.txRef,
            outcome,
          }),
        });
      }

      const verifyRes = await fetch('/api/payments/verify', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          txRef: paymentSession.txRef,
          physicalItems: physicalItemsPayload,
          digitalItems: digitalItemsPayload,
          subscriptionItems: subscriptionItemsPayload,
        }),
      });

      const verifyData = (await verifyRes.json()) as {
        verified?: boolean;
        status: ActivePaymentSession['status'];
        error?: string;
        transaction?: {
          txRef: string;
          orderRef: string;
          customerName: string;
          customerEmail: string;
          countryCode: CurrencyCode;
          providerId: PaymentProviderId;
          subtotalUsd: number;
          shippingUsd: number;
          discountUsd: number;
          taxUsd: number;
          totalUsd: number;
          quote: CurrencyQuoteInfo;
          itemTitles: string[];
          divisions: string[];
          shippingMethod?: string;
          shippingAddressSummary: string;
          fulfilment: {
            overallState: OrderRecord['fulfilmentState'];
          };
          failureReason?: string;
        };
      };

      const nextStatus = verifyData.status || 'failed';
      const nextFulfilment =
        verifyData.transaction?.fulfilment?.overallState || 'locked_unpaid';

      setPaymentSession((prev) =>
        prev
          ? {
              ...prev,
              status: nextStatus,
              failureReason: verifyData.error || verifyData.transaction?.failureReason,
            }
          : null,
      );

      if (verifyData.verified && verifyData.transaction) {
        const tx = verifyData.transaction;
        const txHasPhysical = tx.divisions.some((d) => d.toLowerCase() === 'physical');
        const nextTrackingStage = txHasPhysical ? 'awaiting_supplier_submission' : 'payment_confirmed';

        let syncOk = true;
        let syncErrMsg = '';
        try {
          if (paymentSession.recordedOrderId && user && user.emailVerified) {
            await updateOrderPaymentResult(paymentSession.recordedOrderId, {
              status: 'confirmed',
              paymentStatus: 'paid',
              fulfilmentState: nextFulfilment || 'fulfilled',
              trackingStage: nextTrackingStage,
              carrierName: selectedShippingOption?.carrier,
              estimatedDeliveryWindow: selectedShippingOption?.estimatedDeliveryWindow,
              paymentProvider: tx.providerId,
              transactionRef: tx.txRef,
              displayCurrency: tx.quote.displayCurrency,
              transactionCurrency: tx.quote.transactionCurrency,
              transactionAmount: tx.quote.transactionAmount,
              settlementCurrency: tx.quote.settlementCurrency,
              preserveCart: isDirectCheckout,
            });
          } else {
            await placeOrder({
              orderRef: tx.orderRef,
              customerName: tx.customerName,
              customerEmail: tx.customerEmail,
              countryCode: tx.countryCode,
              gatewayCurrency: tx.quote.transactionCurrency,
              subtotalUsd: tx.subtotalUsd,
              shippingUsd: tx.shippingUsd,
              discountUsd: tx.discountUsd,
              taxUsd: tx.taxUsd,
              totalUsd: tx.totalUsd,
              shippingMethod:
                tx.shippingMethod ||
                selectedShippingOption?.label ||
                (txHasPhysical ? 'Standard Tracked International' : 'Digital Electronic Delivery'),
              shippingAddressSummary: tx.shippingAddressSummary,
              status: 'confirmed',
              paymentStatus: 'paid',
              paymentProvider: tx.providerId,
              transactionRef: tx.txRef,
              displayCurrency: tx.quote.displayCurrency,
              transactionCurrency: tx.quote.transactionCurrency,
              transactionAmount: tx.quote.transactionAmount,
              settlementCurrency: tx.quote.settlementCurrency,
              fulfilmentState: nextFulfilment,
              trackingStage: nextTrackingStage,
              carrierName: selectedShippingOption?.carrier,
              estimatedDeliveryWindow: selectedShippingOption?.estimatedDeliveryWindow,
              clearCartOnCreate: !isDirectCheckout,
              itemsOverride: isDirectCheckout ? activeItems : undefined,
            });
          }
        } catch (syncErr) {
          syncOk = false;
          syncErrMsg = syncErr instanceof Error ? syncErr.message : 'Order record update failed.';
        }

        // Report sync result back to payment ledger for safe reconciliation
        try {
          await fetch(`/api/payments/orders/${encodeURIComponent(tx.orderRef)}/sync-status`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              synced: syncOk,
              ...(syncErrMsg ? { errorMessage: syncErrMsg } : {}),
            }),
          });
        } catch {
          // Non-fatal; admin reconciliation will still track pending sync state
        }

        if (!syncOk) {
          setOrderSyncNotice({
            orderRef: tx.orderRef,
            txRef: tx.txRef,
            recordedOrderId: paymentSession.recordedOrderId,
            error: syncErrMsg,
          });
        } else {
          setOrderSyncNotice(null);
        }

        setConfirmedOrder({
          id: tx.orderRef,
          orderRef: tx.orderRef,
          userId: user?.uid || 'guest',
          customerName: tx.customerName,
          customerEmail: tx.customerEmail,
          countryCode: tx.countryCode,
          gatewayCurrency: tx.quote.transactionCurrency,
          subtotalUsd: tx.subtotalUsd,
          shippingUsd: tx.shippingUsd,
          discountUsd: tx.discountUsd,
          taxUsd: tx.taxUsd,
          totalUsd: tx.totalUsd,
          status: 'confirmed',
          paymentStatus: 'paid',
          paymentProvider: tx.providerId,
          transactionRef: tx.txRef,
          displayCurrency: tx.quote.displayCurrency,
          transactionCurrency: tx.quote.transactionCurrency,
          transactionAmount: tx.quote.transactionAmount,
          settlementCurrency: tx.quote.settlementCurrency,
          fulfilmentState: nextFulfilment,
          trackingStage: nextTrackingStage,
          carrierName: selectedShippingOption?.carrier,
          estimatedDeliveryWindow: selectedShippingOption?.estimatedDeliveryWindow,
          trackingNumber: txHasPhysical
            ? `QUEUED-${tx.orderRef.slice(-4)}`
            : `DIGI-${tx.orderRef}`,
          shippingAddressSummary: tx.shippingAddressSummary,
          itemTitles: tx.itemTitles,
          divisions: tx.divisions,
          dateLabel: 'Just now',
          primaryImageUrl: activeItems[0]?.imageUrl,
        });
        if (isDirectCheckout) {
          clearDirectCheckout();
        }
        setPaymentSession(null);
        setIdempotencyKey(`IDEM-CHK-${Date.now()}-${Math.floor(Math.random() * 9999)}`);
        showToast(`Verified payment ${tx.txRef} — Fulfilment unlocked`);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        if (paymentSession.recordedOrderId && user && user.emailVerified) {
          await updateOrderPaymentResult(paymentSession.recordedOrderId, {
            status: nextStatus === 'cancelled' ? 'cancelled' : 'pending_payment',
            paymentStatus:
              nextStatus === 'cancelled'
                ? 'cancelled'
                : nextStatus === 'succeeded'
                  ? 'pending'
                  : nextStatus,
            fulfilmentState: 'locked_unpaid',
            paymentProvider: paymentSession.providerId,
            transactionRef: paymentSession.txRef,
          });
        }
        // Reset idempotency key on failed/cancelled attempt so customer can cleanly retry
        if (nextStatus === 'failed' || nextStatus === 'cancelled' || nextStatus === 'currency_mismatch') {
          setIdempotencyKey(`IDEM-CHK-${Date.now()}-${Math.floor(Math.random() * 9999)}`);
        }
        showToast(verifyData.error || 'Payment not verified yet; fulfilment stays locked.');
      }
    } finally {
      setVerifyingPayment(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-light-surface">
      {/* Unified Header */}
      <MarketplaceHeader showSearch={false} />

      <main className="flex-1 max-w-[1360px] w-full mx-auto px-gutter-md lg:px-gutter-xl py-gutter-lg lg:py-gutter-xl">
        {/* Checkout Step Indicator */}
        <div className="flex flex-wrap items-center justify-between gap-gutter-md mb-gutter-lg pb-gutter-md border-b border-light-outline-variant">
          <div>
            <h1 className="font-headline text-headline-lg text-light-on-surface">
              Shopping Cart &amp; Checkout
            </h1>
            <p className="font-body text-body-md text-light-on-surface-variant">
              Review physical, digital, and subscription items in one unified order.
            </p>
          </div>
          <div className="flex items-center gap-gutter-sm">
            <span
              className={`px-3 py-1 rounded-full font-label text-label-md ${
                !confirmedOrder
                  ? 'bg-light-primary text-light-on-primary'
                  : 'bg-light-surface-container text-light-on-surface-variant'
              }`}
            >
              1. Cart &amp; Details
            </span>
            <span className="material-symbols-outlined text-title-md text-light-outline" aria-hidden="true">
              chevron_right
            </span>
            <span
              className={`px-3 py-1 rounded-full font-label text-label-md ${
                confirmedOrder
                  ? 'bg-light-primary text-light-on-primary'
                  : 'bg-light-surface-container text-light-on-surface-variant'
              }`}
            >
              2. Confirmation
            </span>
          </div>
        </div>

        {!confirmedOrder ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-start">
            {/* Left Column */}
            <div className="lg:col-span-7 flex flex-col gap-gutter-lg">
              {/* Section 1: Shopping Cart */}
              <section className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg">
                <div className="flex flex-wrap items-center justify-between gap-gutter-sm mb-gutter-md">
                  <h2 className="font-headline text-headline-sm text-light-on-surface">
                    {isDirectCheckout ? (
                      <>Instant Checkout ({totalQty} item)</>
                    ) : (
                      <>
                        Your Cart (<span className="tabular-nums">{totalQty}</span> items)
                      </>
                    )}
                  </h2>
                  <div className="flex items-center gap-3">
                    <span className="font-label text-label-md text-light-primary">
                      {!hasPhysical
                        ? 'Instant Electronic Delivery • Global'
                        : 'Mixed Divisions'}
                    </span>
                    {isDirectCheckout ? (
                      <button
                        type="button"
                        onClick={() => clearDirectCheckout()}
                        className="font-label text-label-sm text-light-primary hover:underline cursor-pointer"
                      >
                        Switch to Cart
                      </button>
                    ) : (
                      cart.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setClearConfirmOpen(true)}
                          className="font-label text-label-sm text-light-error hover:underline cursor-pointer"
                        >
                          Clear Cart
                        </button>
                      )
                    )}
                  </div>
                </div>

                {activeItems.length === 0 ? (
                  <div className="py-gutter-lg text-center space-y-gutter-sm">
                    <p className="font-body text-body-md text-light-on-surface-variant">
                      Your cart is currently empty.
                    </p>
                    <button
                      type="button"
                      onClick={() => openCatalog({ division: 'all' })}
                      className="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md cursor-pointer"
                    >
                      Browse Marketplace
                    </button>
                  </div>
                ) : (
                  <div className="divide-y divide-light-outline-variant">
                    {activeItems.map((item) => {
                      const lineTotal = item.unitUsd * item.qty;
                      const badgeCls =
                        item.division === 'digital'
                          ? 'bg-light-surface-container text-light-primary'
                          : item.division === 'subscription'
                            ? 'bg-success-container text-on-success-container'
                            : 'bg-light-surface-variant text-light-on-surface-variant';
                      const divLabel =
                        item.division === 'physical'
                          ? `Physical • ${item.category}`
                          : item.division === 'digital'
                            ? 'Digital • Instant Download'
                            : `Subscription • ${item.category}`;

                      return (
                        <article
                          key={item.productId}
                          className="py-gutter-md flex flex-col sm:flex-row items-start sm:items-center justify-between gap-gutter-md"
                        >
                          <div className="flex items-start gap-gutter-md">
                            {item.imageUrl ? (
                              <ResilientImage
                                src={item.imageUrl}
                                alt={item.title}
                                className="w-20 h-20 rounded object-cover border border-light-outline-variant shrink-0"
                              />
                            ) : (
                              <div className="w-20 h-20 rounded bg-light-surface-container border border-light-outline-variant flex items-center justify-center shrink-0">
                                <span
                                  className="material-symbols-outlined text-headline-md text-light-primary"
                                  aria-hidden="true"
                                >
                                  {item.iconName || 'design_services'}
                                </span>
                              </div>
                            )}

                            <div>
                              <span
                                className={`inline-block px-2 py-0.5 rounded-full font-label text-label-sm mb-1 ${badgeCls}`}
                              >
                                {divLabel}
                              </span>
                              <h3 className="font-title text-title-md text-light-on-surface">
                                {item.title}
                              </h3>
                              <p className="font-body text-body-sm text-light-on-surface-variant">
                                {item.subtitle}
                              </p>
                              {(() => {
                                const issue = availabilityCheck.unavailableItems.find(
                                  (u) => u.productId === item.productId,
                                );
                                if (!issue) return null;
                                return (
                                  <p className="mt-1 px-2 py-1 rounded bg-light-error-container text-light-on-error-container font-label text-label-sm">
                                    Unavailable: {issue.reason}
                                  </p>
                                );
                              })()}
                              {!isDirectCheckout && (
                                <div className="flex items-center gap-gutter-md mt-2">
                                  <button
                                    type="button"
                                    onClick={() => saveForLater(item.productId)}
                                    className="font-label text-label-md text-light-primary hover:underline cursor-pointer"
                                  >
                                    Save for later
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => removeFromCart(item.productId)}
                                    className="font-label text-label-md text-light-error hover:underline cursor-pointer"
                                  >
                                    Remove
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="flex sm:flex-col items-center sm:items-end justify-between w-full sm:w-auto gap-gutter-sm">
                            <span className={`font-title text-title-lg tabular-nums ${managedPricesLoaded && getProductCurrencyPrice(item.productId, gatewayCurrency) === null ? 'text-light-error text-body-sm' : 'text-light-on-surface'}`}>
                              {(() => {
                                const unit = getProductCurrencyPrice(item.productId, gatewayCurrency);
                                return unit === null
                                  ? managedPricesLoaded
                                    ? `Unavailable in ${gatewayCurrency}`
                                    : 'Loading...'
                                  : formatIndependentPrice(unit * item.qty, gatewayCurrency);
                              })()}
                            </span>

                            {item.division === 'physical' ? (
                              <div className="inline-flex items-center rounded border border-light-outline-variant bg-light-surface-container-low">
                                <button
                                  type="button"
                                  aria-label="Decrease quantity"
                                  onClick={() => updateCartQty(item.productId, -1)}
                                  className="w-8 h-8 flex items-center justify-center text-light-on-surface hover:bg-light-surface-container cursor-pointer"
                                >
                                  −
                                </button>
                                <span className="w-8 text-center font-label text-label-md tabular-nums">
                                  {item.qty}
                                </span>
                                <button
                                  type="button"
                                  aria-label="Increase quantity"
                                  onClick={() => updateCartQty(item.productId, 1)}
                                  className="w-8 h-8 flex items-center justify-center text-light-on-surface hover:bg-light-surface-container cursor-pointer"
                                >
                                  +
                                </button>
                              </div>
                            ) : item.division === 'digital' ? (
                              <span className="font-label text-label-sm text-light-on-surface-variant">
                                License Qty: {item.qty}
                              </span>
                            ) : (
                              <span className="font-label text-label-sm text-light-primary">
                                Auto-renew: Off
                              </span>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Section 2: Saved Cart (hidden during instant single-item checkout) */}
              {!isDirectCheckout && (
              <section className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-lg">
                <div className="flex items-center justify-between mb-gutter-sm">
                  <h2 className="font-headline text-title-lg text-light-on-surface">
                    Saved Cart (<span className="tabular-nums">{savedCart.length}</span>)
                  </h2>
                  <span className="font-body text-body-sm text-light-on-surface-variant">
                    Move items back whenever you&apos;re ready
                  </span>
                </div>
                {savedCart.length === 0 ? (
                  <p className="font-body text-body-sm text-light-on-surface-variant py-2">
                    No saved items right now.
                  </p>
                ) : (
                  <div className="divide-y divide-light-outline-variant">
                    {savedCart.map((item) => (
                      <div
                        key={item.productId}
                        className="py-3 flex items-center justify-between gap-gutter-md"
                      >
                        <div className="flex items-center gap-gutter-sm">
                          <ResilientImage
                            src={item.imageUrl}
                            alt={item.title}
                            className="w-12 h-12 rounded object-cover border border-light-outline-variant"
                            fallbackIcon={item.iconName || 'inventory_2'}
                          />
                          <div>
                            <p className="font-title text-title-md text-light-on-surface">{item.title}</p>
                            <p className="font-body text-body-sm text-light-on-surface-variant">
                              {item.division === 'physical' ? 'Physical' : item.division} • {item.category}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-gutter-md">
                          <span className="font-label text-label-lg text-light-on-surface tabular-nums">
                            {(() => {
                              const unit = getProductCurrencyPrice(item.productId, gatewayCurrency);
                              return unit === null
                                ? managedPricesLoaded
                                  ? `Unavailable in ${gatewayCurrency}`
                                  : 'Loading...'
                                : formatIndependentPrice(unit, gatewayCurrency);
                            })()}
                          </span>
                          <button
                            type="button"
                            onClick={() => moveToCart(item.productId)}
                            className="px-3 py-1.5 rounded border border-light-primary bg-light-surface text-light-primary font-label text-label-md hover:bg-light-surface-container transition-colors cursor-pointer whitespace-nowrap"
                          >
                            Move to Cart
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
              )}

              {/* Section 3: Guest vs Registered Customer Checkout */}
              <section className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg">
                <h2 className="font-headline text-headline-sm text-light-on-surface mb-gutter-md">
                  1. Customer Details
                </h2>
                <div className="grid grid-cols-2 gap-gutter-sm p-1 rounded bg-light-surface-container-low border border-light-outline-variant mb-gutter-md">
                  <button
                    type="button"
                    aria-pressed={customerMode === 'registered'}
                    onClick={() => setCustomerMode('registered')}
                    className={`py-2 px-3 rounded font-label text-label-lg cursor-pointer transition-colors ${
                      customerMode === 'registered'
                        ? 'bg-light-surface text-light-primary shadow-sm'
                        : 'text-light-on-surface-variant hover:text-light-on-surface'
                    }`}
                  >
                    Registered Customer
                  </button>
                  <button
                    type="button"
                    aria-pressed={customerMode === 'guest'}
                    onClick={() => setCustomerMode('guest')}
                    className={`py-2 px-3 rounded font-label text-label-lg cursor-pointer transition-colors ${
                      customerMode === 'guest'
                        ? 'bg-light-surface text-light-primary shadow-sm'
                        : 'text-light-on-surface-variant hover:text-light-on-surface'
                    }`}
                  >
                    Guest Checkout
                  </button>
                </div>

                {customerMode === 'registered' ? (
                  <div className="rounded-md bg-light-surface-container-low border border-light-outline-variant p-gutter-md flex flex-wrap items-center justify-between gap-gutter-md">
                    <div className="flex items-center gap-gutter-sm">
                      <div className="w-10 h-10 rounded-full bg-light-primary text-light-on-primary flex items-center justify-center font-label text-label-lg">
                        {(user?.displayName || 'OG')
                          .split(' ')
                          .map((p) => p[0])
                          .join('')
                          .slice(0, 2)
                          .toUpperCase()}
                      </div>
                      <div>
                        <p className="font-title text-title-md text-light-on-surface">
                          {user ? user.displayName || 'Verified Customer' : 'Sign in required'}
                        </p>
                        <p className="font-body text-body-sm text-light-on-surface-variant">
                          {user
                            ? `${user.email || ''} • Saved addresses & digital library active`
                            : 'Sign in with your account to use saved addresses and account order tracking.'}
                        </p>
                      </div>
                    </div>
                    {user ? (
                      <span className="px-2.5 py-0.5 rounded-full bg-success-container text-on-success-container font-label text-label-sm">
                        Signed In
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => navigate('auth')}
                        className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm cursor-pointer"
                      >
                        Sign In / Create Account
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
                    <div>
                      <label htmlFor="guest-name" className="block font-label text-label-md text-light-on-surface mb-1">
                        Full Name
                      </label>
                      <input
                        id="guest-name"
                        type="text"
                        value={guestName}
                        onChange={(e) => setGuestName(e.target.value)}
                        placeholder="Enter your full name"
                        className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md focus:border-light-primary focus:outline-none"
                      />
                    </div>
                    <div>
                      <label htmlFor="guest-email" className="block font-label text-label-md text-light-on-surface mb-1">
                        Email (for receipts &amp; digital delivery)
                      </label>
                      <input
                        id="guest-email"
                        type="email"
                        value={guestEmail}
                        onChange={(e) => setGuestEmail(e.target.value)}
                        placeholder="you@domain.com"
                        className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md focus:border-light-primary focus:outline-none"
                      />
                    </div>
                  </div>
                )}
              </section>

              {/* Section 4: Delivery Address & Shipping (PHYSICAL ORDERS ONLY — completely hidden for digital/subscription orders) */}
              {hasPhysical && (
              <section className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-gutter-md">
                  <h2 className="font-headline text-headline-sm text-light-on-surface">
                    2. Delivery Address &amp; Shipping
                  </h2>
                  {user && (
                    <button
                      type="button"
                      onClick={() =>
                        addAddress({
                          label: `${CURRENCIES[deliveryCountry].country} Address`,
                          country: normalizeAddressCountryToIso(deliveryCountry),
                          street: street.trim() || 'Pending street',
                          city: city.trim() || 'Pending city',
                          postal: postal.trim() || '00000',
                          phone: phone.trim() || '+1 000 000 0000',
                          isPrimary: false,
                        })
                      }
                      className="font-label text-label-sm text-light-primary hover:underline cursor-pointer"
                    >
                      + Save to Address Book
                    </button>
                  )}
                </div>

                {addresses.length > 0 && (
                  <div className="mb-gutter-md">
                    <p className="font-label text-label-sm text-light-on-surface-variant mb-2">
                      Quick-fill from saved addresses:
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {addresses.map((addr) => (
                        <button
                          key={addr.id}
                          type="button"
                          onClick={() => {
                            setDeliveryCountry(isoCountryToMarketCurrencyKey(addr.country));
                            setStreet(addr.street);
                            setCity(addr.city);
                            setPostal(addr.postal);
                            setPhone(addr.phone);
                            showToast(`Loaded "${addr.label}"`);
                          }}
                          className="px-3 py-1.5 rounded border border-light-outline-variant bg-light-surface-container-low hover:border-light-primary font-label text-label-sm text-light-on-surface cursor-pointer"
                        >
                          {addr.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {isMarketPaused && (
                  <div className="mb-gutter-md p-3 rounded border border-light-error bg-light-error-container text-light-on-error-container font-body text-body-sm">
                    Orders to <strong>{CURRENCIES[deliveryCountry].country}</strong> are currently paused by OGS Market Admin. Please select another active region.
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md mb-gutter-lg">
                  <div>
                    <label htmlFor="delivery-country" className="block font-label text-label-md text-light-on-surface mb-1">
                      Destination Country
                    </label>
                    <select
                      id="delivery-country"
                      value={deliveryCountry}
                      onChange={(e) => setDeliveryCountry(e.target.value as CurrencyCode)}
                      className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md focus:border-light-primary focus:outline-none"
                    >
                      {Object.values(CURRENCIES)
                        .filter((c) => c.code === 'NGN' || c.code === 'USD' || c.code === 'GBP')
                        .map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.country}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="delivery-phone" className="block font-label text-label-md text-light-on-surface mb-1">
                      Phone Number ({intlMarketInfo[deliveryCountry]?.phoneCountryCode || '+234'})
                    </label>
                    <input
                      id="delivery-phone"
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder={`${intlMarketInfo[deliveryCountry]?.phoneCountryCode || '+234'} ...`}
                      className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md focus:border-light-primary focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="delivery-street" className="block font-label text-label-md text-light-on-surface mb-1">
                      Street Address
                    </label>
                    <input
                      id="delivery-street"
                      type="text"
                      value={street}
                      onChange={(e) => setStreet(e.target.value)}
                      className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md focus:border-light-primary focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="delivery-city" className="block font-label text-label-md text-light-on-surface mb-1">
                      City
                    </label>
                    <input
                      id="delivery-city"
                      type="text"
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md focus:border-light-primary focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="delivery-postal" className="block font-label text-label-md text-light-on-surface mb-1">
                      State / Postal Code{intlMarketInfo[deliveryCountry]?.postalCodeRequired ? ' *' : ''}
                    </label>
                    <input
                      id="delivery-postal"
                      type="text"
                      value={postal}
                      onChange={(e) => setPostal(e.target.value)}
                      placeholder={intlMarketInfo[deliveryCountry]?.postalCodeExample ? `e.g. ${intlMarketInfo[deliveryCountry].postalCodeExample}` : ''}
                      className="w-full rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md focus:border-light-primary focus:outline-none"
                    />
                  </div>
                  {intlMarketInfo[deliveryCountry] && (
                    <div className="sm:col-span-2 rounded border border-light-outline-variant bg-light-surface-container-low p-2.5 font-body text-body-xs text-light-on-surface-variant space-y-1">
                      <p>
                        <strong>{CURRENCIES[deliveryCountry].country} Tax Notice:</strong>{' '}
                        {intlMarketInfo[deliveryCountry].taxDisclosure.taxName} —{' '}
                        {intlMarketInfo[deliveryCountry].taxDisclosure.rateVerifiedByProfessional
                          ? `${intlMarketInfo[deliveryCountry].taxDisclosure.ratePercent}% applied.`
                          : 'Rate pending professional tax confirmation (not charged in sandbox).'}
                      </p>
                      {intlMarketInfo[deliveryCountry].regionalRestrictions[0] && (
                        <p>
                          <strong>Market Note:</strong> {intlMarketInfo[deliveryCountry].regionalRestrictions[0]}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 mb-gutter-sm">
                  <h3 className="font-title text-title-md text-light-on-surface">
                    Shipping Method (Physical Items)
                  </h3>
                  {hasPhysical && shippingQuote.containsSandboxEstimate && shippingQuote.available && (
                    <span className="px-2 py-0.5 rounded-full bg-warning-container text-on-warning-container font-label text-label-sm">
                      Sandbox Carrier Estimate
                    </span>
                  )}
                </div>

                {!hasPhysical ? (
                  <div className="p-3 rounded-md bg-light-surface-container border border-light-outline-variant flex items-center justify-between">
                    <div className="flex items-center gap-gutter-xs">
                      <span className="material-symbols-outlined text-title-md text-light-primary" aria-hidden="true">
                        bolt
                      </span>
                      <span className="font-body text-body-sm text-light-on-secondary-container">
                        Digital downloads &amp; subscriptions deliver electronically immediately after payment confirmation.
                      </span>
                    </div>
                    <span className="font-label text-label-md text-success">Free</span>
                  </div>
                ) : shippingQuote.loading ? (
                  <div className="p-3 rounded-md border border-light-outline-variant bg-light-surface-container-low font-body text-body-sm text-light-on-surface-variant">
                    Calculating international shipping quote for {CURRENCIES[deliveryCountry].country}...
                  </div>
                ) : !shippingQuote.available ? (
                  <div className="p-3 rounded-md border border-light-error bg-light-error-container text-light-on-error-container font-body text-body-sm space-y-1">
                    <p className="font-label text-label-md">Shipping Quotation Unavailable</p>
                    <p>
                      {shippingQuote.reason ||
                        `Shipping quotation unavailable for ${CURRENCIES[deliveryCountry].country}. Checkout is blocked until an active shipping route is available.`}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {shippingQuote.methods.map((method) => {
                      const isSelected = selectedShippingOption?.id === method.id;
                      return (
                        <label
                          key={method.id}
                          className={`flex items-center justify-between p-3 rounded-md border cursor-pointer ${
                            isSelected
                              ? 'border-light-primary bg-light-surface-container-low'
                              : 'border-light-outline-variant bg-light-surface hover:bg-light-surface-container-low'
                          }`}
                        >
                          <div className="flex items-center gap-gutter-sm">
                            <input
                              type="radio"
                              name="shipping-option"
                              checked={isSelected}
                              onChange={() => setSelectedShippingMethodId(method.id)}
                              className="text-light-primary focus:ring-light-primary"
                            />
                            <div>
                              <p className="font-label text-label-lg text-light-on-surface">
                                {method.label} ({method.carrier})
                              </p>
                              <p className="font-body text-body-sm text-light-on-surface-variant">
                                Estimated {method.estimatedDeliveryWindow}
                              </p>
                            </div>
                          </div>
                          <span className="font-label text-label-lg text-light-on-surface tabular-nums">
                            {formatCurrency(method.feeUsd, currency)}
                          </span>
                        </label>
                      );
                    })}
                    {shippingQuote.restrictions.length > 0 && (
                      <div className="p-2.5 rounded bg-warning-container/60 text-on-warning-container font-body text-body-sm">
                        {shippingQuote.restrictions.join(' ')}
                      </div>
                    )}
                    <div className="p-3 rounded-md bg-light-surface-container border border-light-outline-variant flex items-center justify-between">
                      <div className="flex items-center gap-gutter-xs">
                        <span className="material-symbols-outlined text-title-md text-light-primary" aria-hidden="true">
                          bolt
                        </span>
                        <span className="font-body text-body-sm text-light-on-secondary-container">
                          Any digital downloads &amp; subscriptions in your cart deliver electronically at no shipping cost.
                        </span>
                      </div>
                      <span className="font-label text-label-md text-success">Free</span>
                    </div>
                  </div>
                )}
              </section>
              )}

              {/* Section 5: Payment Provider & International Currency */}
              <section className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
                <div>
                  <h2 className="font-headline text-headline-sm text-light-on-surface mb-1">
                    {hasPhysical ? '3.' : '2.'} Payment Gateway &amp; Charge Currency
                  </h2>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    All new checkouts for Nigeria (NGN) and supported international markets are processed securely via Flutterwave. We verify every payment on the server and never silently switch your gateway or currency.
                  </p>
                </div>

                {/* Provider Adapter Card (Flutterwave-Only Routing, Unrestricted Multi-Currency) */}
                <div className="space-y-2.5">
                  <p className="font-label text-label-md text-light-on-surface">
                    Payment Gateway (All Countries • NGN, USD, GBP)
                  </p>
                  {((providers.length > 0
                    ? providers
                    : ([
                        {
                          id: 'flutterwave',
                          name: 'Flutterwave',
                          priority: 'initial_candidate',
                          supportedTransactionCurrencies: ['NGN', 'USD', 'GBP'],
                          settlementCurrencies: ['NGN', 'USD'],
                          paymentMethods: [
                            'Card (Visa, Mastercard, Verve — International)',
                            'Bank Transfer',
                            'USSD (NG)',
                            'Account',
                            'Internet Banking',
                            'OPay',
                            'NQR',
                          ],
                          paymentOptionsByCurrency: {
                            NGN: 'card,banktransfer,ussd,account,internetbanking,opay,nqr',
                            USD: 'card,account',
                            GBP: 'card,account',
                          },
                          status: 'test_mode_ready',
                          eligibilitySummary: 'Sole active payment gateway worldwide — choose NGN, USD, or GBP from any country.',
                        },
                      ] as unknown as PaymentProviderCapability[])
                  )
                    .filter((prov) => prov.id === 'flutterwave')
                  ).map((prov) => {
                    const isReady = prov.status === 'test_mode_ready';
                    const isSelected = selectedProvider === prov.id;
                    const activeOptionsCsv =
                      prov.paymentOptionsByCurrency?.[gatewayCurrency] ||
                      (gatewayCurrency === 'NGN'
                        ? 'card,banktransfer,ussd,account,internetbanking,opay,nqr'
                        : 'card,account');
                    return (
                      <label
                        key={prov.id}
                        className={`flex items-start justify-between gap-3 p-3 rounded-md border transition-colors ${
                          !isReady
                            ? 'border-light-outline-variant bg-light-surface-container-low opacity-70 cursor-not-allowed'
                            : isSelected
                              ? 'border-light-primary bg-light-surface-container-low cursor-pointer'
                              : 'border-light-outline-variant bg-light-surface hover:bg-light-surface-container-low cursor-pointer'
                        }`}
                      >
                        <div className="flex items-start gap-gutter-sm">
                          <input
                            type="radio"
                            name="payment-provider"
                            disabled={!isReady}
                            checked={isSelected}
                            onChange={() => setSelectedProvider(prov.id)}
                            className="mt-1 text-light-primary focus:ring-light-primary"
                          />
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-label text-label-lg text-light-on-surface">
                                {prov.name}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-full font-label text-label-sm ${
                                  isReady
                                    ? 'bg-warning-container text-on-warning-container'
                                    : 'bg-light-surface-variant text-light-on-surface-variant'
                                }`}
                              >
                                {isReady ? 'Test Mode Ready' : 'Temporarily Disabled'}
                              </span>
                            </div>
                            <p className="font-body text-body-sm text-light-on-surface-variant mt-0.5">
                              {prov.eligibilitySummary}
                            </p>
                            <p className="font-mono text-mono-sm text-light-primary mt-1">
                              Active Currencies: {prov.supportedTransactionCurrencies.join(', ')} • {gatewayCurrency} Methods:{' '}
                              {activeOptionsCsv}
                            </p>
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>

                {/* Actual Transaction Currency Selection (Unrestricted across all countries) */}
                <div className="pt-2 border-t border-light-outline-variant space-y-2">
                  <div>
                    <p className="font-label text-label-md text-light-on-surface">
                      Choose Charge Currency (Available Worldwide)
                    </p>
                    <p className="font-body text-body-sm text-light-on-surface-variant mt-0.5">
                      Pay in NGN, USD, or GBP regardless of your country. Buyers in Nigeria can pay in USD or GBP using an international Mastercard/Visa card or supported bank account.
                    </p>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {(['NGN', 'USD', 'GBP'] as CurrencyCode[]).map((code) => {
                      const activeProv = providers.find((p) => p.id === selectedProvider);
                      const supported = activeProv
                        ? activeProv.supportedTransactionCurrencies.includes(code)
                        : true;
                      const selected = gatewayCurrency === code;
                      const currencySublabel =
                        code === 'NGN'
                          ? 'Nigerian Naira'
                          : code === 'USD'
                            ? 'US Dollar (Intl)'
                            : 'British Pound (Intl)';
                      return (
                        <button
                          key={code}
                          type="button"
                          disabled={!supported}
                          onClick={() => setGatewayCurrency(code)}
                          className={`p-2.5 rounded-md border text-left transition-colors ${
                            !supported
                              ? 'border-light-outline-variant bg-light-surface-container-low opacity-60 cursor-not-allowed'
                              : selected
                                ? 'border-light-primary bg-light-surface-container text-light-primary cursor-pointer'
                                : 'border-light-outline-variant bg-light-surface hover:border-light-primary cursor-pointer'
                          }`}
                        >
                          <p className="font-label text-label-md">{code}</p>
                          <p className="font-body text-body-sm truncate">
                            {currencySublabel}
                          </p>
                          {!supported && (
                            <p className="font-label text-label-sm text-light-error mt-0.5">
                              Not enabled
                            </p>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    {gatewayCurrency === 'NGN'
                      ? 'Enabled NGN methods: Card (Visa, Mastercard, Verve), Bank Transfer, USSD, Account, Internet Banking, OPay, and NQR.'
                      : `Enabled ${gatewayCurrency} methods: International Card (Visa, Mastercard) and supported Bank Account payments.`}
                  </p>
                </div>

                {quoteError && (
                  <div className="p-3 rounded-md border border-light-error bg-light-error-container text-light-on-error-container font-body text-body-sm flex flex-wrap items-center justify-between gap-2">
                    <span>{quoteError}</span>
                  </div>
                )}
              </section>
            </div>

            {/* Right Column: Sticky Order Summary */}
            <aside className="lg:col-span-5 lg:sticky lg:top-24 rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-lg flex flex-col gap-gutter-md">
              <h2 className="font-headline text-headline-sm text-light-on-surface">Order Summary</h2>

              <form onSubmit={handleApplyCoupon} className="flex items-center gap-gutter-xs">
                <label htmlFor="coupon-input" className="sr-only">
                  Discount or coupon code
                </label>
                <input
                  id="coupon-input"
                  type="text"
                  value={couponInput}
                  onChange={(e) => setCouponInput(e.target.value)}
                  placeholder="Coupon code (try OGS15)"
                  className="flex-1 rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-mono text-mono-sm text-light-on-surface placeholder:text-light-outline focus:border-light-primary focus:outline-none"
                />
                <button
                  type="submit"
                  className="px-gutter-md py-2 rounded border border-light-primary bg-light-surface text-light-primary font-label text-label-md hover:bg-light-surface-container transition-colors cursor-pointer"
                >
                  Apply
                </button>
              </form>
              {couponFeedback && (
                <p className={`font-body text-body-sm ${couponFeedback.ok ? 'text-success' : 'text-light-error'}`}>
                  {couponFeedback.text}
                </p>
              )}

              <dl className="space-y-2.5 border-t border-light-outline-variant pt-gutter-md font-body text-body-md">
                {(() => {
                  const isExpress = (selectedShippingOption?.label || selectedShippingOption?.id || '')
                    .toLowerCase()
                    .includes('express');
                  const shipFees: Record<string, { standard: number; express: number }> = {
                    NGN: { standard: 5500, express: 12000 },
                    USD: { standard: 12.0, express: 24.0 },
                    GBP: { standard: 9.5, express: 19.0 },
                  };
                  const activeFeeTable = shipFees[gatewayCurrency] || shipFees.USD;
                  const indieShip = hasPhysical ? (isExpress ? activeFeeTable.express : activeFeeTable.standard) : 0;
                  const indieSubtotal = isCurrencyPriceBlocked
                    ? null
                    : activeItems.reduce((sum, item) => {
                        const unit = getProductCurrencyPrice(item.productId, gatewayCurrency);
                        return sum + (unit ?? 0) * item.qty;
                      }, 0);
                  const indieTotal =
                    quote && quote.transactionCurrency === gatewayCurrency
                      ? quote.transactionAmount
                      : indieSubtotal === null
                        ? null
                        : indieSubtotal + indieShip;
                  return (
                    <>
                      <div className="flex justify-between">
                        <dt className="text-light-on-surface-variant">Subtotal ({gatewayCurrency})</dt>
                        <dd className="font-semibold text-light-on-surface tabular-nums">
                          {indieSubtotal === null
                            ? `Unavailable in ${gatewayCurrency}`
                            : formatIndependentPrice(indieSubtotal, gatewayCurrency)}
                        </dd>
                      </div>
                      {hasPhysical && (
                        <div className="flex justify-between">
                          <dt className="text-light-on-surface-variant">Shipping (Physical)</dt>
                          <dd className="font-semibold text-light-on-surface tabular-nums">
                            {formatIndependentPrice(indieShip, gatewayCurrency)}
                          </dd>
                        </div>
                      )}
                      {!hasPhysical && activeItems.length > 0 && (
                        <div className="flex justify-between">
                          <dt className="text-light-on-surface-variant">Electronic Delivery</dt>
                          <dd className="font-semibold text-success">Instant &bull; Free</dd>
                        </div>
                      )}
                      <div className="flex justify-between border-t border-light-outline-variant pt-gutter-sm">
                        <dt className="font-headline text-title-lg text-light-on-surface">
                          Total ({gatewayCurrency})
                        </dt>
                        <dd className="font-headline text-headline-sm text-light-primary tabular-nums">
                          {indieTotal === null
                            ? `Unavailable in ${gatewayCurrency}`
                            : formatIndependentPrice(indieTotal, gatewayCurrency)}
                        </dd>
                      </div>
                    </>
                  );
                })()}
              </dl>

              {/* Transparent Independent Currency Breakdown */}
              <div className="rounded-md bg-light-surface border border-light-outline-variant p-3 space-y-1.5">
                <div className="flex items-center justify-between font-label text-label-sm">
                  <span className="text-light-on-surface-variant">Selected Currency</span>
                  <span className="text-light-on-surface font-mono">
                    {quote
                      ? `${quote.displayCurrency} (${formatExactCurrencyAmount(quote.displayAmount, quote.displayCurrency)})`
                      : `${gatewayCurrency}`}
                  </span>
                </div>
                <div className="flex items-center justify-between font-label text-label-sm">
                  <span className="text-light-on-surface-variant">Transaction Charge</span>
                  <span className="text-light-primary font-mono font-semibold">
                    {quote
                      ? `${quote.transactionCurrency} (${formatExactCurrencyAmount(quote.transactionAmount, quote.transactionCurrency)})`
                      : `${gatewayCurrency} — Select compatible provider`}
                  </span>
                </div>
                <div className="flex items-center justify-between font-label text-label-sm">
                  <span className="text-light-on-surface-variant">Exchange Rate</span>
                  <span className="font-mono text-light-on-surface">
                    {quote
                      ? `1 ${quote.displayCurrency} = ${quote.exchangeRateDisplayToTransaction} ${quote.transactionCurrency}`
                      : '—'}
                  </span>
                </div>
                <div className="flex items-center justify-between font-label text-label-sm">
                  <span className="text-light-on-surface-variant">Merchant Settlement</span>
                  <span className="font-mono text-light-on-surface">
                    {quote
                      ? `${quote.settlementCurrency} (${formatExactCurrencyAmount(quote.settlementAmount, quote.settlementCurrency)})`
                      : '—'}
                  </span>
                </div>
                {quote && (
                  <div className="pt-1 border-t border-light-outline-variant space-y-1">
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      {quote.fxDisclosure}
                    </p>
                    <p className="font-label text-label-sm text-on-warning-container bg-warning-container/40 px-2 py-1 rounded">
                      {quote.fxRateDisclaimer ||
                        'Indicative reference exchange rate used for sandbox estimates only — not a live bank or FX feed.'}
                    </p>
                  </div>
                )}
              </div>

              <div className="rounded bg-warning-container/60 border border-warning/30 p-2.5 font-body text-body-sm text-on-warning-container">
                <strong>TEST MODE ACTIVE:</strong> Orders initialize server-side via{' '}
                <strong className="capitalize">{selectedProvider}</strong> adapter with HMAC webhook &amp; independent verification. No live bank card is charged.
              </div>

              {hasPhysical && !availabilityCheck.available && (
                <div className="p-3 rounded-md border border-light-error bg-light-error-container text-light-on-error-container font-body text-body-sm space-y-1">
                  <p className="font-label text-label-md">Unavailable Physical Item(s)</p>
                  {availabilityCheck.unavailableItems.map((u) => (
                    <p key={u.productId}>
                      • <strong>{u.title}:</strong> {u.reason}
                    </p>
                  ))}
                </div>
              )}

              {isCurrencyPriceBlocked && (
                <div className="p-3 rounded-md border border-light-error bg-light-error-container text-light-on-error-container font-body text-body-sm">
                  <strong>Missing {gatewayCurrency} Price:</strong>{' '}
                  {missingCurrencyPriceItems.map((i) => i.title).join(', ')} does not have an approved {gatewayCurrency} price configured by the store administrator. Switch to another supported currency (NGN, USD, or GBP).
                </div>
              )}

              {hasSubscription && (
                <div className="p-3 rounded-md border border-light-outline-variant bg-light-surface-container-low text-light-on-surface-variant font-body text-body-sm">
                  <strong>Subscription Billing Notice:</strong> Unless a verified Flutterwave recurring payment plan is linked to your selected plan, this checkout processes as a <strong>one-time payment</strong> requiring manual renewal (no silent auto-debit).
                </div>
              )}

              {hasPhysical && !shippingQuote.available && !shippingQuote.loading && (
                <div className="p-3 rounded-md border border-light-error bg-light-error-container text-light-on-error-container font-body text-body-sm">
                  {shippingQuote.reason || 'Shipping quotation unavailable for selected destination.'}
                </div>
              )}

              <button
                type="button"
                disabled={
                  activeItems.length === 0 ||
                  submitting ||
                  isMarketPaused ||
                  isPhysicalBlocked ||
                  isCurrencyPriceBlocked ||
                  Boolean(quoteError) ||
                  !quote
                }
                onClick={handleOpenFinalReview}
                className="w-full inline-flex items-center justify-center gap-gutter-xs px-gutter-lg py-3 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container transition-colors duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                  verified_user
                </span>
                <span className="font-label text-label-lg">
                  {isMarketPaused
                    ? 'Destination Region Paused'
                    : isCurrencyPriceBlocked
                      ? `Price Missing in ${gatewayCurrency}`
                      : hasPhysical && !availabilityCheck.available
                        ? 'Unavailable Item in Cart'
                        : hasPhysical && !shippingQuote.available
                          ? 'Shipping Quotation Unavailable'
                          : quote
                            ? `Proceed to Pay ${formatExactCurrencyAmount(quote.transactionAmount, quote.transactionCurrency)}`
                            : 'Select Compatible Gateway Currency'}
                </span>
              </button>

              <p className="font-body text-body-sm text-light-on-surface-variant text-center">
                Digital downloads &amp; subscriptions unlock only after verified payment confirmation.
              </p>
            </aside>
          </div>
        ) : (
          /* VIEW 2: VERIFIED ORDER CONFIRMATION */
          <section className="max-w-3xl mx-auto rounded-xl border border-light-outline-variant bg-light-surface-container-low p-gutter-lg lg:p-gutter-xl">
            <div className="flex items-center gap-gutter-md mb-gutter-lg">
              <div className="w-12 h-12 rounded-full bg-success-container text-on-success-container flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined text-headline-md" aria-hidden="true">
                  check_circle
                </span>
              </div>
              <div>
                <span className="font-label text-label-md text-success">
                  Payment Verified &bull; Order Confirmed
                </span>
                <h2 className="font-headline text-headline-md text-light-on-surface">
                  Thank you for shopping with OGS Market
                </h2>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Order Reference:{' '}
                  <span className="font-mono text-light-on-surface">{confirmedOrder.orderRef}</span> &bull; TxRef:{' '}
                  <span className="font-mono text-light-primary">{confirmedOrder.transactionRef}</span>
                </p>
              </div>
            </div>

            {orderSyncNotice && (
              <div className="mb-gutter-lg rounded-md border border-warning bg-warning-container/60 p-gutter-md font-body text-body-sm text-on-warning-container space-y-2">
                <p>
                  <strong>Payment Verified — Order Sync Pending:</strong> Your payment ({orderSyncNotice.txRef}) succeeded safely, but updating your order view encountered a temporary sync error ({orderSyncNotice.error}). You will not be charged again.
                </p>
                <button
                  type="button"
                  disabled={orderSyncNotice.retrying}
                  onClick={async () => {
                    if (!confirmedOrder) return;
                    setOrderSyncNotice((prev) => (prev ? { ...prev, retrying: true } : null));
                    try {
                      const token = await getIdToken();
                      if (orderSyncNotice.recordedOrderId && user && user.emailVerified) {
                        await updateOrderPaymentResult(orderSyncNotice.recordedOrderId, {
                          status: 'confirmed',
                          paymentStatus: 'paid',
                          fulfilmentState: confirmedOrder.fulfilmentState || 'fulfilled',
                          trackingStage: confirmedOrder.trackingStage,
                          paymentProvider: confirmedOrder.paymentProvider,
                          transactionRef: confirmedOrder.transactionRef,
                          displayCurrency: confirmedOrder.displayCurrency,
                          transactionCurrency: confirmedOrder.transactionCurrency,
                          transactionAmount: confirmedOrder.transactionAmount,
                          settlementCurrency: confirmedOrder.settlementCurrency,
                        });
                      }
                      await fetch(`/api/payments/orders/${encodeURIComponent(orderSyncNotice.orderRef)}/sync-status`, {
                        method: 'POST',
                        headers: {
                          'Content-Type': 'application/json',
                          ...(token ? { Authorization: `Bearer ${token}` } : {}),
                        },
                        body: JSON.stringify({ synced: true }),
                      });
                      setOrderSyncNotice(null);
                      showToast(`Order ${orderSyncNotice.orderRef} synchronized successfully.`);
                    } catch (err) {
                      setOrderSyncNotice((prev) =>
                        prev
                          ? {
                              ...prev,
                              retrying: false,
                              error: err instanceof Error ? err.message : 'Retry failed; please contact support with your TxRef.',
                            }
                          : null,
                      );
                    }
                  }}
                  className="px-3 py-1.5 rounded bg-light-surface border border-warning text-on-warning-container font-label text-label-sm cursor-pointer disabled:opacity-50"
                >
                  {orderSyncNotice.retrying ? 'Retrying Sync...' : 'Retry Order Sync'}
                </button>
              </div>
            )}

            <div className="rounded-md bg-light-surface border border-light-outline-variant p-gutter-md mb-gutter-lg grid grid-cols-1 sm:grid-cols-3 gap-gutter-sm font-body text-body-sm">
              <div>
                <span className="text-light-on-surface-variant block">Provider (Test Mode)</span>
                <strong className="capitalize text-light-on-surface">{confirmedOrder.paymentProvider}</strong>
              </div>
              <div>
                <span className="text-light-on-surface-variant block">Charged Amount</span>
                <strong className="font-mono text-light-primary">
                  {confirmedOrder.transactionCurrency}{' '}
                  {typeof confirmedOrder.transactionAmount === 'number'
                    ? formatExactCurrencyAmount(
                        confirmedOrder.transactionAmount,
                        confirmedOrder.transactionCurrency || 'USD',
                      )
                    : formatCurrency(confirmedOrder.totalUsd, confirmedOrder.gatewayCurrency)}
                </strong>
              </div>
              <div>
                <span className="text-light-on-surface-variant block">Settlement Currency</span>
                <strong className="font-mono text-light-on-surface">
                  {confirmedOrder.settlementCurrency || confirmedOrder.gatewayCurrency}
                </strong>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md mb-gutter-lg">
              <div className="rounded-md bg-light-surface border border-light-outline-variant p-gutter-md">
                <p className="font-label text-label-md text-light-primary mb-1">Physical Fulfilment</p>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  {confirmedOrder.divisions.some((d) => d.toLowerCase() === 'physical')
                    ? `Queued for supplier dispatch (${confirmedOrder.trackingNumber}).`
                    : 'No physical items in this order.'}
                </p>
              </div>
              <div className="rounded-md bg-light-surface border border-light-outline-variant p-gutter-md">
                <p className="font-label text-label-md text-light-primary mb-1">Digital Library</p>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  {confirmedOrder.divisions.some((d) => d.toLowerCase() === 'digital')
                    ? 'Verified payment unlocked secure downloads inside My Account > Digital Library.'
                    : 'No digital downloads in this order.'}
                </p>
              </div>
              <div className="rounded-md bg-light-surface border border-light-outline-variant p-gutter-md">
                <p className="font-label text-label-md text-light-primary mb-1">Subscription Queue</p>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  {confirmedOrder.divisions.some((d) => d.toLowerCase() === 'subscription')
                    ? `Authorised subscription provisioning queued for ${confirmedOrder.customerEmail}.`
                    : 'No subscription plans in this order.'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-gutter-md">
              <button
                type="button"
                onClick={() => navigate('home')}
                className="inline-flex items-center justify-center px-gutter-lg py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container transition-colors cursor-pointer"
              >
                Continue Shopping
              </button>
              <button
                type="button"
                onClick={() => navigate('account')}
                className="inline-flex items-center justify-center px-gutter-lg py-2.5 rounded border border-light-primary bg-light-surface text-light-primary font-label text-label-lg hover:bg-light-surface-container cursor-pointer"
              >
                View Order &amp; Downloads
              </button>
              <button
                type="button"
                onClick={() => setConfirmedOrder(null)}
                className="inline-flex items-center justify-center px-gutter-lg py-2.5 rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-label text-label-lg hover:bg-light-surface-container cursor-pointer"
              >
                Back to Checkout
              </button>
            </div>
          </section>
        )}
      </main>

      {/* Final Order & Currency Review Modal */}
      {reviewModalOpen && quote && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Final order review"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setReviewModalOpen(false)}
        >
          <div
            className="max-w-lg w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-headline text-headline-sm text-light-on-surface">
              Confirm Currency &amp; Initialize Payment
            </h2>
            <div className="rounded-md bg-light-surface-container-low border border-light-outline-variant p-gutter-md space-y-2 font-body text-body-sm">
              <p>
                <strong>Customer:</strong>{' '}
                {customerMode === 'guest'
                  ? `${guestName || 'Guest'} (${guestEmail || 'guest@ogsmarket.com'})`
                  : `${user?.displayName || 'Customer'} (${user?.email || 'Not signed in'})`}
              </p>
              <p>
                <strong>Delivery / Fulfilment:</strong> {shippingAddressSummary}
              </p>
              <p>
                <strong>Items ({totalQty}):</strong> {activeItems.map((c) => `${c.title} ×${c.qty}`).join(', ')}
              </p>
              <p>
                <strong>Display Currency Total:</strong> {quote.displayCurrency}{' '}
                {formatExactCurrencyAmount(quote.displayAmount, quote.displayCurrency)}
              </p>
              <p className="text-light-primary">
                <strong>Actual Charge ({selectedProvider.toUpperCase()}):</strong>{' '}
                {quote.transactionCurrency}{' '}
                {formatExactCurrencyAmount(quote.transactionAmount, quote.transactionCurrency)}
              </p>
              <p>
                <strong>Merchant Settlement:</strong> {quote.settlementCurrency}{' '}
                {formatExactCurrencyAmount(quote.settlementAmount, quote.settlementCurrency)}
              </p>
              <p className="text-light-on-surface-variant">
                <strong>FX Rate Basis:</strong> 1 {quote.displayCurrency} = {quote.exchangeRateDisplayToTransaction}{' '}
                {quote.transactionCurrency} (indicative sandbox reference rate, not a live FX feed).
              </p>
            </div>
            <p className="font-body text-body-sm text-on-warning-container bg-warning-container p-2.5 rounded">
              Server initialization creates a unique transaction reference (txRef) and locks fulfilment until payment is independently verified in Test Mode.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setReviewModalOpen(false)}
                className="flex-1 py-2.5 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Edit Details
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleInitializeServerPayment}
                className="flex-1 py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container disabled:opacity-50 cursor-pointer"
              >
                {submitting ? 'Initializing...' : 'Initialize Secure Payment'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Server-Backed Test-Mode Gateway Verification Modal */}
      {paymentSession && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Test mode payment verification"
          className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-gutter-md"
        >
          <div className="max-w-lg w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <span className="px-2 py-0.5 rounded-full bg-warning-container text-on-warning-container font-label text-label-sm">
                  TEST MODE ONLY &bull; NO LIVE CHARGE
                </span>
                <h2 className="font-headline text-headline-sm text-light-on-surface mt-1">
                  {paymentSession.providerName} Gateway Verification
                </h2>
              </div>
              <button
                type="button"
                disabled={verifyingPayment}
                onClick={() => handleSandboxOutcomeAndVerify('cancelled')}
                className="p-1 rounded border border-light-outline-variant cursor-pointer"
                aria-label="Cancel payment"
              >
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                  close
                </span>
              </button>
            </div>

            <dl className="rounded-md bg-light-surface-container-low border border-light-outline-variant p-gutter-md space-y-1.5 font-body text-body-sm">
              <div className="flex justify-between">
                <dt className="text-light-on-surface-variant">Transaction Reference</dt>
                <dd className="font-mono text-light-on-surface">{paymentSession.txRef}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-light-on-surface-variant">Order Reference</dt>
                <dd className="font-mono text-light-on-surface">{paymentSession.orderRef}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-light-on-surface-variant">Charge Amount</dt>
                <dd className="font-mono text-light-primary font-semibold">
                  {paymentSession.quote.transactionCurrency}{' '}
                  {formatExactCurrencyAmount(
                    paymentSession.quote.transactionAmount,
                    paymentSession.quote.transactionCurrency,
                  )}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-light-on-surface-variant">Server Verification Status</dt>
                <dd className="font-label text-light-on-surface uppercase">{paymentSession.status}</dd>
              </div>
            </dl>

            {paymentSession.failureReason && (
              <div className="p-3 rounded bg-light-error-container text-light-on-error-container font-body text-body-sm">
                <strong>Blocked / Failed:</strong> {paymentSession.failureReason}
              </div>
            )}

            {paymentSession.authorizationUrl && (
              <a
                href={paymentSession.authorizationUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="block w-full text-center py-2.5 rounded border border-light-primary text-light-primary font-label text-label-md hover:bg-light-surface-container-low"
              >
                Open {paymentSession.providerName} Test Checkout Window
              </a>
            )}

            <div className="space-y-2 pt-1">
              {paymentSession.mode === 'provider_sandbox' ? (
                <button
                  type="button"
                  disabled={verifyingPayment}
                  onClick={() => handleSandboxOutcomeAndVerify('check_only')}
                  className="w-full py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container disabled:opacity-50 cursor-pointer"
                >
                  {verifyingPayment
                    ? 'Verifying with Provider API...'
                    : `Verify Payment Status via ${paymentSession.providerName} API`}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={verifyingPayment}
                    onClick={() => handleSandboxOutcomeAndVerify('succeeded')}
                    className="w-full py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container disabled:opacity-50 cursor-pointer"
                  >
                    {verifyingPayment
                      ? 'Verifying on Server...'
                      : `Authorize Test Payment (${paymentSession.quote.transactionCurrency} ${formatExactCurrencyAmount(
                          paymentSession.quote.transactionAmount,
                          paymentSession.quote.transactionCurrency,
                        )})`}
                  </button>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <button
                      type="button"
                      disabled={verifyingPayment}
                      onClick={() => handleSandboxOutcomeAndVerify('failed')}
                      className="py-2 px-2 rounded border border-light-error text-light-error font-label text-label-sm hover:bg-light-error-container cursor-pointer"
                    >
                      Simulate Card Decline
                    </button>
                    <button
                      type="button"
                      disabled={verifyingPayment}
                      onClick={() => handleSandboxOutcomeAndVerify('currency_mismatch')}
                      className="py-2 px-2 rounded border border-warning text-on-warning-container bg-warning-container/40 font-label text-label-sm cursor-pointer"
                    >
                      Test Currency Mismatch
                    </button>
                    <button
                      type="button"
                      disabled={verifyingPayment}
                      onClick={() => handleSandboxOutcomeAndVerify('cancelled')}
                      className="py-2 px-2 rounded border border-light-outline-variant text-light-on-surface font-label text-label-sm hover:bg-light-surface-container-low cursor-pointer"
                    >
                      Cancel Payment
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={verifyingPayment}
                    onClick={() => handleSandboxOutcomeAndVerify('check_only')}
                    className="w-full py-2 rounded border border-light-outline-variant text-light-on-surface-variant font-label text-label-sm hover:bg-light-surface-container-low cursor-pointer"
                  >
                    Verify Status Without Paying (Confirms Fulfilment Stays Locked)
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Clear Cart Confirmation Dialog */}
      {clearConfirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm clear cart"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setClearConfirmOpen(false)}
        >
          <div
            className="max-w-sm w-full rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-headline text-title-lg text-light-on-surface">Clear shopping cart?</h3>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              This will remove all {totalQty} items from your active cart. Items in Saved Cart will remain untouched.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setClearConfirmOpen(false)}
                className="flex-1 py-2 rounded border border-light-outline-variant font-label text-label-md cursor-pointer"
              >
                Keep Items
              </button>
              <button
                type="button"
                onClick={() => {
                  clearCart();
                  setClearConfirmOpen(false);
                }}
                className="flex-1 py-2 rounded bg-light-error text-light-on-error font-label text-label-md cursor-pointer"
              >
                Yes, Clear Cart
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
