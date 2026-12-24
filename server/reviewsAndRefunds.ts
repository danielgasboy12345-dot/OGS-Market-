import crypto from "node:crypto";
import { getActiveCoordinatorDb, runAtomicTransactionWithRetry } from "./durableCoordinator.ts";
import { sanitizeForFirestore, SERVER_COLLECTIONS, toSafeFirestoreDocId } from "./firebaseDurable.ts";

/**
 * Phase 1H: Server-Authoritative Reviews & Refunds Service
 *
 * Guarantees:
 * - Reviews: verified-purchase eligibility computed strictly on server, atomic duplicate-review prevention.
 * - Refunds: order ownership enforced on server, amount capped at order totalUsd, duplicate active refund blocked,
 *   Super Admin atomic state machine (pending -> approved/rejected -> processed/failed).
 * - Preserves existing `reviews` and `refunds` collections and document fields.
 */

export type RefundLifecycleStatus = "pending" | "approved" | "rejected" | "processed" | "failed";

const ALLOWED_REFUND_TRANSITIONS: Record<RefundLifecycleStatus, ReadonlySet<RefundLifecycleStatus>> = {
  pending: new Set<RefundLifecycleStatus>(["approved", "rejected"]),
  approved: new Set<RefundLifecycleStatus>(["processed", "failed", "rejected"]),
  failed: new Set<RefundLifecycleStatus>(["approved", "processed", "rejected"]),
  processed: new Set<RefundLifecycleStatus>(), // Terminal
  rejected: new Set<RefundLifecycleStatus>(), // Terminal
};

export interface VerifiedReviewResult {
  ok: true;
  review: {
    id: string;
    productId: string;
    userId: string;
    authorName: string;
    rating: number;
    title: string;
    comment: string;
    verifiedPurchase: boolean;
    status: "published";
    createdAt: string;
    updatedAt: string;
  };
}

export interface RefundRecordServer {
  id: string;
  refundRef: string;
  orderRef: string;
  userId: string;
  customerEmail: string;
  customerName: string;
  itemTitle: string;
  market: string;
  reason: string;
  amountUsd: number;
  status: RefundLifecycleStatus;
  decidedBy?: string;
  decidedAt?: string;
  decisionNote?: string;
  auditTrail: Array<{
    at: string;
    actor: string;
    from: string;
    to: string;
    note: string;
  }>;
  createdAt: string;
  updatedAt: string;
}

export function makeReviewIdempotencyDocId(userId: string, productId: string): string {
  const hash = crypto
    .createHash("sha256")
    .update(`${userId.trim().toLowerCase()}::${productId.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 32);
  return `revk_${hash}`;
}

export function makeActiveRefundLockDocId(orderRef: string): string {
  const hash = crypto
    .createHash("sha256")
    .update(`refund-order::${orderRef.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 32);
  return `rfk_${hash}`;
}

export async function submitAuthoritativeReview(params: {
  userId: string;
  userEmail: string;
  authorName: string;
  productId: string;
  productTitle?: string;
  rating: number;
  title: string;
  comment: string;
  orderRef?: string;
  /** Server-side lookup confirming whether user has a paid/succeeded order containing this product. */
  checkServerPurchaseEligibility?: (args: {
    userId: string;
    userEmail: string;
    productId: string;
    productTitle?: string;
    orderRef?: string;
  }) => Promise<boolean>;
}): Promise<VerifiedReviewResult | { ok: false; statusCode: number; code: string; error: string }> {
  const cleanProductId = params.productId.trim().slice(0, 120);
  const cleanTitle = params.title.trim().slice(0, 120);
  const cleanComment = params.comment.trim().slice(0, 1000);
  const cleanRating = Math.min(5, Math.max(1, Math.round(Number(params.rating))));

  if (!cleanProductId || !cleanTitle || !cleanComment || !Number.isFinite(cleanRating)) {
    return {
      ok: false,
      statusCode: 400,
      code: "INVALID_REVIEW",
      error: "Product ID, rating (1-5), title, and comment are required.",
    };
  }

  let verifiedPurchase = false;
  if (params.checkServerPurchaseEligibility) {
    verifiedPurchase = await params.checkServerPurchaseEligibility({
      userId: params.userId,
      userEmail: params.userEmail,
      productId: cleanProductId,
      productTitle: params.productTitle,
      orderRef: params.orderRef,
    });
  }

  const db = getActiveCoordinatorDb();
  const nowIso = new Date().toISOString();
  const lockId = makeReviewIdempotencyDocId(params.userId, cleanProductId);
  const reviewId = `rev-${lockId.slice(5, 21)}`;

  const reviewDoc = {
    id: reviewId,
    productId: cleanProductId,
    userId: params.userId,
    authorName: (params.authorName || "OGS Customer").trim().slice(0, 100),
    rating: cleanRating,
    title: cleanTitle,
    comment: cleanComment,
    verifiedPurchase,
    status: "published" as const,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  if (!db) {
    return {
      ok: false,
      statusCode: 503,
      code: "DATABASE_UNAVAILABLE",
      error: "Durable review store is unavailable; please try again shortly.",
    };
  }

  const lockRef = db.collection(SERVER_COLLECTIONS.reviewIdempotency).doc(lockId);
  const reviewRef = db.collection(SERVER_COLLECTIONS.reviews).doc(reviewId);

  const txRes = await runAtomicTransactionWithRetry(db, async (tx) => {
    const existingLock = await tx.get(lockRef);
    if (existingLock.exists) {
      return { duplicate: true as const };
    }
    tx.create(lockRef, {
      userId: params.userId,
      productId: cleanProductId,
      reviewId,
      createdAt: nowIso,
    });
    tx.create(reviewRef, sanitizeForFirestore(reviewDoc));
    return { duplicate: false as const };
  });

  if (!txRes.ok) {
    if (txRes.error.toLowerCase().includes("already exists") || txRes.error.toLowerCase().includes("already_exists")) {
      return {
        ok: false,
        statusCode: 409,
        code: "DUPLICATE_REVIEW",
        error: "You have already submitted a review for this product.",
      };
    }
    return {
      ok: false,
      statusCode: 503,
      code: "REVIEW_TX_FAILED",
      error: `Failed to save review: ${txRes.error}`,
    };
  }

  if (txRes.value.duplicate) {
    return {
      ok: false,
      statusCode: 409,
      code: "DUPLICATE_REVIEW",
      error: "You have already submitted a review for this product.",
    };
  }

  return { ok: true, review: reviewDoc };
}

export async function createAuthoritativeRefundRequest(params: {
  userId: string;
  userEmail: string;
  customerName: string;
  orderRef: string;
  itemTitle: string;
  market: string;
  reason: string;
  amountUsd: number;
  /** Optional server-side order lookup for offline/local-ledger compatibility. */
  fallbackOrderLookup?: (orderRef: string) => {
    userId: string;
    customerEmail: string;
    totalUsd: number;
    paymentStatus?: string;
  } | null;
}): Promise<{ ok: true; refund: RefundRecordServer } | { ok: false; statusCode: number; code: string; error: string }> {
  const cleanOrderRef = params.orderRef.trim().slice(0, 80);
  const cleanReason = params.reason.trim().slice(0, 300);
  const cleanItemTitle = params.itemTitle.trim().slice(0, 140) || "Order item";
  const cleanMarket = params.market.trim().slice(0, 12) || "NGN";
  const requestedAmount = Number(Number(params.amountUsd).toFixed(2));

  if (!cleanOrderRef || !cleanReason) {
    return { ok: false, statusCode: 400, code: "INVALID_REFUND", error: "Order reference and refund reason are required." };
  }
  if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
    return { ok: false, statusCode: 400, code: "AMOUNT_INVALID", error: "Refund amount must be a positive number." };
  }

  const db = getActiveCoordinatorDb();
  if (!db) {
    return {
      ok: false,
      statusCode: 503,
      code: "DATABASE_UNAVAILABLE",
      error: "Durable refund store is unavailable; please try again shortly.",
    };
  }

  const orderDocRef = db.collection(SERVER_COLLECTIONS.orders).doc(toSafeFirestoreDocId(cleanOrderRef));
  const orderSnap = await orderDocRef.get();
  const orderData = orderSnap.exists
    ? (orderSnap.data() as { userId?: string; customerEmail?: string; totalUsd?: number; paymentStatus?: string })
    : params.fallbackOrderLookup?.(cleanOrderRef) || null;

  if (!orderData) {
    return { ok: false, statusCode: 404, code: "ORDER_NOT_FOUND", error: "Order not found." };
  }

  const normEmail = params.userEmail.trim().toLowerCase();
  const ownsByUid = Boolean(orderData.userId && orderData.userId !== "guest" && orderData.userId === params.userId);
  const ownsByEmail = Boolean(normEmail && orderData.customerEmail && orderData.customerEmail.toLowerCase() === normEmail);
  if (!ownsByUid && !ownsByEmail) {
    return {
      ok: false,
      statusCode: 403,
      code: "FORBIDDEN",
      error: "Forbidden: You cannot request a refund for another customer's order.",
    };
  }

  const maxOrderUsd = Number(orderData.totalUsd || 0);
  if (maxOrderUsd > 0 && requestedAmount > maxOrderUsd + 0.01) {
    return {
      ok: false,
      statusCode: 400,
      code: "AMOUNT_EXCEEDS_ORDER",
      error: `Requested refund ($${requestedAmount.toFixed(2)}) exceeds the verified order total ($${maxOrderUsd.toFixed(2)}).`,
    };
  }

  const nowIso = new Date().toISOString();
  const refundRef = `RF-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const lockId = makeActiveRefundLockDocId(cleanOrderRef);
  const lockRef = db.collection(SERVER_COLLECTIONS.reviewIdempotency).doc(lockId);
  const refundDocRef = db.collection(SERVER_COLLECTIONS.refunds).doc(refundRef);

  const record: RefundRecordServer = {
    id: refundRef,
    refundRef,
    orderRef: cleanOrderRef,
    userId: params.userId,
    customerEmail: normEmail,
    customerName: (params.customerName || "OGS Customer").trim().slice(0, 120),
    itemTitle: cleanItemTitle,
    market: cleanMarket,
    reason: cleanReason,
    amountUsd: requestedAmount,
    status: "pending",
    auditTrail: [
      {
        at: nowIso,
        actor: normEmail || params.userId,
        from: "none",
        to: "pending",
        note: `Customer refund request submitted ($${requestedAmount.toFixed(2)}).`,
      },
    ],
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const txRes = await runAtomicTransactionWithRetry(db, async (tx) => {
    const lockSnap = await tx.get(lockRef);
    if (lockSnap.exists) {
      const existingLock = lockSnap.data() as { status?: string; refundRef?: string };
      if (existingLock.status === "pending" || existingLock.status === "approved" || existingLock.status === "processed") {
        return { conflict: true as const, existingRefundRef: existingLock.refundRef || "", existingStatus: existingLock.status };
      }
    }
    tx.set(lockRef, {
      orderRef: cleanOrderRef,
      refundRef,
      status: "pending",
      updatedAt: nowIso,
    });
    tx.create(refundDocRef, sanitizeForFirestore(record) as unknown as Record<string, unknown>);
    return { conflict: false as const };
  });

  if (!txRes.ok) {
    return { ok: false, statusCode: 503, code: "REFUND_TX_FAILED", error: `Failed to submit refund request: ${txRes.error}` };
  }
  if (txRes.value.conflict) {
    return {
      ok: false,
      statusCode: 409,
      code: "REFUND_ALREADY_EXISTS",
      error: `An active or completed refund (${txRes.value.existingRefundRef || txRes.value.existingStatus}) already exists for order ${cleanOrderRef}.`,
    };
  }

  return { ok: true, refund: record };
}

export async function transitionRefundStatusAtomic(params: {
  refundRef: string;
  targetStatus: RefundLifecycleStatus;
  adminEmail: string;
  note?: string;
}): Promise<{ ok: true; refund: RefundRecordServer } | { ok: false; statusCode: number; code: string; error: string }> {
  const cleanRef = params.refundRef.trim();
  const cleanNote = (params.note || "").trim().slice(0, 300) || `Transitioned to ${params.targetStatus} by Super Admin.`;
  const db = getActiveCoordinatorDb();
  if (!db) {
    return { ok: false, statusCode: 503, code: "DATABASE_UNAVAILABLE", error: "Durable refund store is unavailable." };
  }

  const refundDocRef = db.collection(SERVER_COLLECTIONS.refunds).doc(toSafeFirestoreDocId(cleanRef));
  const txRes = await runAtomicTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(refundDocRef);
    if (!snap.exists) {
      return { ok: false as const, statusCode: 404, code: "REFUND_NOT_FOUND", error: `Refund ${cleanRef} not found.` };
    }
    const existing = snap.data() as unknown as RefundRecordServer;
    const currentStatus = (existing.status || "pending") as RefundLifecycleStatus;
    const allowed = ALLOWED_REFUND_TRANSITIONS[currentStatus];
    if (!allowed || !allowed.has(params.targetStatus)) {
      return {
        ok: false as const,
        statusCode: 409,
        code: "INVALID_REFUND_TRANSITION",
        error: `Cannot transition refund ${cleanRef} from '${currentStatus}' to '${params.targetStatus}'.`,
      };
    }

    const nowIso = new Date().toISOString();
    const trail = Array.isArray(existing.auditTrail) ? [...existing.auditTrail] : [];
    trail.push({
      at: nowIso,
      actor: params.adminEmail,
      from: currentStatus,
      to: params.targetStatus,
      note: cleanNote,
    });

    const updated: RefundRecordServer = {
      ...existing,
      status: params.targetStatus,
      decidedBy: params.adminEmail,
      decidedAt: nowIso,
      decisionNote: cleanNote,
      auditTrail: trail.slice(-50),
      updatedAt: nowIso,
    };

    tx.set(refundDocRef, sanitizeForFirestore(updated) as unknown as Record<string, unknown>, { merge: true });
    const lockRef = db
      .collection(SERVER_COLLECTIONS.reviewIdempotency)
      .doc(makeActiveRefundLockDocId(String(existing.orderRef || "")));
    tx.set(lockRef, {
      orderRef: existing.orderRef,
      refundRef: cleanRef,
      status: params.targetStatus,
      updatedAt: nowIso,
    });

    return { ok: true as const, refund: updated };
  });

  if (!txRes.ok) {
    return { ok: false, statusCode: 503, code: "REFUND_TX_FAILED", error: `Refund transition failed: ${txRes.error}` };
  }
  return txRes.value;
}
