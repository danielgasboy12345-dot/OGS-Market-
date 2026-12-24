import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDurableFirestoreReady, loadDurableStoreSnapshot, registerDurableHydrator, scheduleDurableStoreSave } from "./firebaseDurable.ts";
import { isEphemeralTmpAllowed } from "./durableCoordinator.ts";
import { listVerifiedPaidTransactions } from "./payments.ts";
import { validatePromoCode } from "./marketing.ts";

export type MembershipTier = "Bronze" | "Silver" | "Gold" | "Platinum";

export interface LoyaltyTransactionRecord {
  id: string;
  userId: string;
  type: "earn" | "redeem" | "expire";
  points: number; // positive for earn, negative for redeem/expire
  orderRef?: string;
  txRef?: string;
  rewardCode?: string;
  description: string;
  createdAt: string;
  expiresAt?: string;
}

export interface LoyaltyRewardCodeRecord {
  code: string;
  ownerUid: string;
  pointsSpent: number;
  discountUsd: number;
  used: boolean;
  createdAt: string;
  expiresAt: string;
}

export interface CustomerPreferencesRecord {
  userId: string;
  personalisationEnabled: boolean;
  selectedInterests: string[];
  preferredCurrency: string;
  updatedAt: string;
}

export interface ProductQuestionRecord {
  id: string;
  productId: string;
  askerUid: string;
  askerName: string;
  question: string;
  answer?: string;
  answeredBy?: string;
  answeredAt?: string;
  status: "open" | "answered";
  createdAt: string;
}

interface ExperienceStore {
  loyaltyTransactions: LoyaltyTransactionRecord[];
  rewardCodes: LoyaltyRewardCodeRecord[];
  creditedTxRefs: Record<string, string>; // txRef -> userId (strict idempotency)
  preferences: Record<string, CustomerPreferencesRecord>;
  productQuestions: ProductQuestionRecord[];
}

const STORE_FILE = path.join(os.tmpdir(), "ogs-market-experience-v1.json");

export const LOYALTY_RULES = {
  pointsPerUsd: 10,
  pointsPerDollarDiscount: 100,
  minRedeemPoints: 500,
  maxRedeemPointsPerTx: 5000,
  expiryMonths: 12,
  tierThresholdsUsd: [
    { tier: "Bronze" as MembershipTier, minSpendUsd: 0 },
    { tier: "Silver" as MembershipTier, minSpendUsd: 250 },
    { tier: "Gold" as MembershipTier, minSpendUsd: 750 },
    { tier: "Platinum" as MembershipTier, minSpendUsd: 2000 },
  ],
};

function loadStore(): ExperienceStore {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8")) as Partial<ExperienceStore>;
      return {
        loyaltyTransactions: Array.isArray(parsed.loyaltyTransactions) ? parsed.loyaltyTransactions : [],
        rewardCodes: Array.isArray(parsed.rewardCodes) ? parsed.rewardCodes : [],
        creditedTxRefs: parsed.creditedTxRefs && typeof parsed.creditedTxRefs === "object" ? parsed.creditedTxRefs : {},
        preferences: parsed.preferences && typeof parsed.preferences === "object" ? parsed.preferences : {},
        productQuestions: Array.isArray(parsed.productQuestions) ? parsed.productQuestions : [],
      };
    }
  } catch {
    // Recreate empty clean store
  }
  return {
    loyaltyTransactions: [],
    rewardCodes: [],
    creditedTxRefs: {},
    preferences: {},
    productQuestions: [],
  };
}

const store: ExperienceStore = loadStore();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<Partial<ExperienceStore>>("experience_store");
  if (!snap || typeof snap !== "object") return;
  Object.assign(store, snap);
});

function saveStore() {
  try {
    if (store.loyaltyTransactions.length > 2000) {
      store.loyaltyTransactions = store.loyaltyTransactions.slice(0, 2000);
    }
    if (store.productQuestions.length > 1000) {
      store.productQuestions = store.productQuestions.slice(0, 1000);
    }
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("experience_store", store);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[experience] Refusing ephemeral /tmp write in production because durable Firestore is not ready.");
      return;
    }
    fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), { mode: 0o600 });
  } catch {
    // Best-effort tmp persistence only when FIREBASE_SERVICE_ACCOUNT_JSON is missing
  }
}

export function computeTier(lifetimeSpendUsd: number): {
  tier: MembershipTier;
  nextTier: MembershipTier | null;
  nextTierSpendUsd: number | null;
  progressPct: number;
} {
  let current: MembershipTier = "Bronze";
  let currentFloor = 0;
  let nextTier: MembershipTier | null = null;
  let nextSpend: number | null = null;

  for (let i = 0; i < LOYALTY_RULES.tierThresholdsUsd.length; i++) {
    const t = LOYALTY_RULES.tierThresholdsUsd[i];
    if (lifetimeSpendUsd >= t.minSpendUsd) {
      current = t.tier;
      currentFloor = t.minSpendUsd;
      const nxt = LOYALTY_RULES.tierThresholdsUsd[i + 1];
      nextTier = nxt ? nxt.tier : null;
      nextSpend = nxt ? nxt.minSpendUsd : null;
    }
  }

  const progressPct =
    nextSpend && nextSpend > currentFloor
      ? Math.min(100, Math.round(((lifetimeSpendUsd - currentFloor) / (nextSpend - currentFloor)) * 100))
      : 100;

  return { tier: current, nextTier, nextTierSpendUsd: nextSpend, progressPct };
}

/**
 * Credits loyalty points idempotently from genuinely verified server-side paid transactions.
 * Never credits unpaid, failed, pending, or duplicate txRefs.
 */
export function syncCustomerLoyaltyFromVerifiedPayments(userId: string, email?: string) {
  const normEmail = (email || "").trim().toLowerCase();
  const userPaid = listVerifiedPaidTransactions().filter(
    (t) =>
      t.status === "succeeded" &&
      (t.userId === userId || (normEmail && t.customerEmail.toLowerCase() === normEmail)),
  );

  let newlyCreditedCount = 0;
  let newlyCreditedPoints = 0;
  const now = new Date();
  const expiresAt = new Date(now);
  expiresAt.setMonth(expiresAt.getMonth() + LOYALTY_RULES.expiryMonths);

  for (const tx of userPaid) {
    if (store.creditedTxRefs[tx.txRef]) continue;
    const earnPts = Math.max(0, Math.floor((tx.totalUsd || 0) * LOYALTY_RULES.pointsPerUsd));
    if (earnPts <= 0) continue;

    store.creditedTxRefs[tx.txRef] = userId;
    store.loyaltyTransactions.unshift({
      id: `loy_${crypto.randomBytes(6).toString("hex")}`,
      userId,
      type: "earn",
      points: earnPts,
      orderRef: tx.orderRef,
      txRef: tx.txRef,
      description: `Earned from verified order ${tx.orderRef} ($${tx.totalUsd.toFixed(2)} USD)`,
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
    });
    newlyCreditedCount += 1;
    newlyCreditedPoints += earnPts;
  }

  if (newlyCreditedCount > 0) saveStore();
  return { newlyCreditedCount, newlyCreditedPoints };
}

export function getCustomerLoyaltySummary(userId: string, email?: string) {
  syncCustomerLoyaltyFromVerifiedPayments(userId, email);

  const nowMs = Date.now();
  const userTxs = store.loyaltyTransactions.filter((t) => t.userId === userId);
  const availablePoints = userTxs.reduce((sum, t) => {
    if (t.type === "earn" && t.expiresAt && Date.parse(t.expiresAt) < nowMs) {
      return sum;
    }
    return sum + t.points;
  }, 0);

  const normEmail = (email || "").trim().toLowerCase();
  const paidOrders = listVerifiedPaidTransactions().filter(
    (t) =>
      t.status === "succeeded" &&
      (t.userId === userId || (normEmail && t.customerEmail.toLowerCase() === normEmail)),
  );
  const lifetimeSpendUsd = Number(paidOrders.reduce((s, t) => s + (t.totalUsd || 0), 0).toFixed(2));
  const divisionsBought = new Set<string>();
  for (const tx of paidOrders) {
    for (const d of tx.fulfilment ? [tx.fulfilment.hasPhysical ? "physical" : "", tx.fulfilment.hasDigital ? "digital" : "", tx.fulfilment.hasSubscription ? "subscription" : ""] : []) {
      if (d) divisionsBought.add(d);
    }
  }

  const tierInfo = computeTier(lifetimeSpendUsd);
  const milestones = [
    {
      id: "first_order",
      label: "First Verified Order",
      target: 1,
      current: Math.min(1, paidOrders.length),
      achieved: paidOrders.length >= 1,
    },
    {
      id: "three_orders",
      label: "3 Verified Orders",
      target: 3,
      current: Math.min(3, paidOrders.length),
      achieved: paidOrders.length >= 3,
    },
    {
      id: "multi_division",
      label: "Multi-Division Explorer (2+ divisions)",
      target: 2,
      current: Math.min(2, divisionsBought.size),
      achieved: divisionsBought.size >= 2,
    },
    {
      id: "spend_250",
      label: "Silver Tier ($250 Lifetime Spend)",
      target: 250,
      current: Math.min(250, lifetimeSpendUsd),
      achieved: lifetimeSpendUsd >= 250,
    },
  ];

  return {
    rules: LOYALTY_RULES,
    availablePoints: Math.max(0, availablePoints),
    equivalentDiscountUsd: Number((Math.max(0, availablePoints) / LOYALTY_RULES.pointsPerDollarDiscount).toFixed(2)),
    lifetimeSpendUsd,
    verifiedOrdersCount: paidOrders.length,
    ...tierInfo,
    milestones,
    rewardCodes: store.rewardCodes.filter((r) => r.ownerUid === userId).slice(0, 15),
    history: userTxs.slice(0, 30),
  };
}

export function redeemCustomerLoyaltyPoints(params: {
  userId: string;
  email?: string;
  pointsToRedeem: number;
}):
  | { ok: true; reward: LoyaltyRewardCodeRecord; remainingPoints: number }
  | { ok: false; statusCode: number; error: string } {
  const summary = getCustomerLoyaltySummary(params.userId, params.email);
  const pts = Math.floor(Number(params.pointsToRedeem));

  if (!Number.isFinite(pts) || pts < LOYALTY_RULES.minRedeemPoints) {
    return {
      ok: false,
      statusCode: 400,
      error: `Minimum redemption is ${LOYALTY_RULES.minRedeemPoints} points ($${(LOYALTY_RULES.minRedeemPoints / LOYALTY_RULES.pointsPerDollarDiscount).toFixed(2)} USD).`,
    };
  }
  if (pts > LOYALTY_RULES.maxRedeemPointsPerTx) {
    return {
      ok: false,
      statusCode: 400,
      error: `Maximum redemption per voucher is ${LOYALTY_RULES.maxRedeemPointsPerTx} points.`,
    };
  }
  if (pts > summary.availablePoints) {
    return {
      ok: false,
      statusCode: 400,
      error: `Insufficient points balance. You have ${summary.availablePoints} available points.`,
    };
  }

  const discountUsd = Number((pts / LOYALTY_RULES.pointsPerDollarDiscount).toFixed(2));
  const code = `OGSLOY-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const now = new Date();
  const expiresAt = new Date(now);
  expiresAt.setDate(expiresAt.getDate() + 30);

  const reward: LoyaltyRewardCodeRecord = {
    code,
    ownerUid: params.userId,
    pointsSpent: pts,
    discountUsd,
    used: false,
    createdAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };

  store.rewardCodes.unshift(reward);
  store.loyaltyTransactions.unshift({
    id: `loy_${crypto.randomBytes(6).toString("hex")}`,
    userId: params.userId,
    type: "redeem",
    points: -pts,
    rewardCode: code,
    description: `Redeemed ${pts} pts for $${discountUsd.toFixed(2)} USD reward voucher (${code})`,
    createdAt: now.toISOString(),
  });
  saveStore();

  return {
    ok: true,
    reward,
    remainingPoints: Math.max(0, summary.availablePoints - pts),
  };
}

export function getCustomerPreferences(userId: string): CustomerPreferencesRecord {
  const existing = store.preferences[userId];
  if (existing) return existing;
  return {
    userId,
    personalisationEnabled: true,
    selectedInterests: [],
    preferredCurrency: "USD",
    updatedAt: new Date().toISOString(),
  };
}

export function updateCustomerPreferences(
  userId: string,
  patch: {
    personalisationEnabled?: boolean;
    selectedInterests?: string[];
    preferredCurrency?: string;
  },
): CustomerPreferencesRecord {
  const current = getCustomerPreferences(userId);
  const cleanInterests = Array.isArray(patch.selectedInterests)
    ? Array.from(
        new Set(
          patch.selectedInterests
            .map((s) => String(s || "").trim().slice(0, 40))
            .filter(Boolean),
        ),
      ).slice(0, 10)
    : current.selectedInterests;

  const allowedCurrencies = new Set(["USD", "NGN", "GBP"]);
  const preferredCurrency =
    patch.preferredCurrency && allowedCurrencies.has(patch.preferredCurrency.toUpperCase())
      ? patch.preferredCurrency.toUpperCase()
      : current.preferredCurrency;

  const updated: CustomerPreferencesRecord = {
    userId,
    personalisationEnabled:
      typeof patch.personalisationEnabled === "boolean"
        ? patch.personalisationEnabled
        : current.personalisationEnabled,
    selectedInterests: cleanInterests,
    preferredCurrency,
    updatedAt: new Date().toISOString(),
  };
  store.preferences[userId] = updated;
  saveStore();
  return updated;
}

/**
 * Authoritative server-side cart validation.
 * Validates quantities, prices, promo code, loyalty reward code ownership, and preserves selected currency explicitly.
 */
export function validateServerCart(input: {
  selectedCurrency: string;
  items: Array<{ productId: string; title: string; unitUsd: number; qty: number }>;
  promoCode?: string;
  customerUid?: string;
  customerEmail?: string;
}):
  | {
      ok: true;
      selectedCurrency: string;
      subtotalUsd: number;
      discountUsd: number;
      totalAfterDiscountUsd: number;
      appliedCode: string | null;
      currencyPreserved: true;
      note?: string;
    }
  | { ok: false; statusCode: number; error: string } {
  const allowedCurrencies = new Set(["USD", "NGN", "GBP"]);
  const currency = (input.selectedCurrency || "USD").toUpperCase();
  if (!allowedCurrencies.has(currency)) {
    return { ok: false, statusCode: 400, error: "Unsupported currency selected." };
  }
  if (!Array.isArray(input.items) || input.items.length === 0) {
    return { ok: false, statusCode: 400, error: "Cart is empty." };
  }

  let subtotalUsd = 0;
  for (const item of input.items) {
    const qty = Number(item.qty);
    const unitUsd = Number(item.unitUsd);
    if (!Number.isInteger(qty) || qty < 1 || qty > 99) {
      return { ok: false, statusCode: 400, error: `Invalid quantity for "${item.title || item.productId}".` };
    }
    if (!Number.isFinite(unitUsd) || unitUsd <= 0 || unitUsd > 100_000) {
      return { ok: false, statusCode: 400, error: `Invalid price for "${item.title || item.productId}".` };
    }
    subtotalUsd += unitUsd * qty;
  }
  subtotalUsd = Number(subtotalUsd.toFixed(2));

  let discountUsd = 0;
  let appliedCode: string | null = null;
  let note: string | undefined;

  const cleanCode = (input.promoCode || "").trim().toUpperCase();
  if (cleanCode) {
    if (cleanCode.startsWith("OGSLOY-")) {
      const reward = store.rewardCodes.find((r) => r.code === cleanCode);
      if (!reward) {
        return { ok: false, statusCode: 404, error: "Loyalty reward code not found." };
      }
      if (!input.customerUid || reward.ownerUid !== input.customerUid) {
        return { ok: false, statusCode: 403, error: "This loyalty voucher belongs to a different account." };
      }
      if (reward.used) {
        return { ok: false, statusCode: 409, error: "This loyalty voucher has already been used." };
      }
      if (Date.parse(reward.expiresAt) < Date.now()) {
        return { ok: false, statusCode: 400, error: "This loyalty voucher has expired." };
      }
      discountUsd = Math.min(subtotalUsd, reward.discountUsd);
      appliedCode = reward.code;
      note = "Loyalty reward voucher applied.";
    } else {
      const promoCheck = validatePromoCode({
        code: cleanCode,
        subtotalUsd,
        customerUid: input.customerUid,
        customerEmail: input.customerEmail,
      });
      if (!promoCheck.ok) {
        return promoCheck;
      }
      discountUsd = promoCheck.discountUsd;
      appliedCode = promoCheck.code;
      note = `${promoCheck.title} applied.`;
    }
  }

  const totalAfterDiscountUsd = Number(Math.max(0, subtotalUsd - discountUsd).toFixed(2));
  return {
    ok: true,
    selectedCurrency: currency,
    subtotalUsd,
    discountUsd: Number(discountUsd.toFixed(2)),
    totalAfterDiscountUsd,
    appliedCode,
    currencyPreserved: true,
    note,
  };
}

// === VERIFIED PRODUCT Q&A (ZERO FABRICATED QUESTIONS) ===

export function listProductQuestions(productId: string): ProductQuestionRecord[] {
  const cleanId = productId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  return store.productQuestions
    .filter((q) => q.productId === cleanId)
    .slice(0, 40);
}

export function submitProductQuestion(params: {
  productId: string;
  askerUid: string;
  askerName: string;
  question: string;
}): { ok: true; record: ProductQuestionRecord } | { ok: false; statusCode: number; error: string } {
  const cleanProductId = params.productId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  const cleanQuestion = params.question.trim().slice(0, 400);
  if (!cleanProductId || cleanQuestion.length < 8) {
    return { ok: false, statusCode: 400, error: "Please enter a question of at least 8 characters." };
  }
  const safeName = (params.askerName || "Verified Customer").trim().split(/\s+/)[0].slice(0, 32);
  const record: ProductQuestionRecord = {
    id: `pq_${crypto.randomBytes(5).toString("hex")}`,
    productId: cleanProductId,
    askerUid: params.askerUid,
    askerName: safeName,
    question: cleanQuestion,
    status: "open",
    createdAt: new Date().toISOString(),
  };
  store.productQuestions.unshift(record);
  saveStore();
  return { ok: true, record };
}

export function answerProductQuestion(params: {
  questionId: string;
  answer: string;
  answeredBy: string;
}): { ok: true; record: ProductQuestionRecord } | { ok: false; statusCode: number; error: string } {
  const q = store.productQuestions.find((x) => x.id === params.questionId);
  if (!q) return { ok: false, statusCode: 404, error: "Product question not found." };
  const cleanAnswer = params.answer.trim().slice(0, 800);
  if (cleanAnswer.length < 4) {
    return { ok: false, statusCode: 400, error: "Answer cannot be empty." };
  }
  q.answer = cleanAnswer;
  q.answeredBy = "OGS Market Support";
  q.answeredAt = new Date().toISOString();
  q.status = "answered";
  saveStore();
  return { ok: true, record: q };
}
