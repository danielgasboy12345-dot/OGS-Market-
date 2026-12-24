import crypto from "node:crypto";
import { getDurableFirebaseResources, sanitizeForFirestore, SERVER_COLLECTIONS, toSafeFirestoreDocId } from "./firebaseDurable.ts";

/**
 * Minimal Firestore-compatible interface shared by real `firebase-admin` Firestore,
 * the local Firestore Emulator (`FIRESTORE_EMULATOR_HOST`), and isolated local tests.
 */
export interface DurableDocSnapshot {
  exists: boolean;
  data(): Record<string, unknown> | undefined;
}

export interface DurableDocRef {
  path?: string;
  get(): Promise<DurableDocSnapshot>;
  set(data: Record<string, unknown>, options?: { merge?: boolean }): Promise<unknown>;
  delete?(): Promise<unknown>;
}

export interface DurableCollectionRef {
  doc(id: string): DurableDocRef;
}

export interface DurableTransaction {
  get(ref: DurableDocRef): Promise<DurableDocSnapshot>;
  set(ref: DurableDocRef, data: Record<string, unknown>, options?: { merge?: boolean }): unknown;
  create(ref: DurableDocRef, data: Record<string, unknown>): unknown;
  update(ref: DurableDocRef, data: Record<string, unknown>): unknown;
  delete?(ref: DurableDocRef): unknown;
}

export interface DurableDbClient {
  collection(name: string): DurableCollectionRef;
  runTransaction<T>(fn: (tx: DurableTransaction) => Promise<T>): Promise<T>;
}

let testInjectedDb: DurableDbClient | null = null;

/**
 * Strictly for isolated local concurrency/unit testing.
 * Never used in production or preview runtime.
 */
export function setDurableCoordinatorDbOverride(db: DurableDbClient | null): void {
  if (db !== null && (process.env.NODE_ENV === "production" || process.env.VERCEL)) {
    throw new Error("Test database override is forbidden in production.");
  }
  testInjectedDb = db;
}

export function getActiveCoordinatorDb(): DurableDbClient | null {
  if (testInjectedDb) return testInjectedDb;
  const res = getDurableFirebaseResources();
  if (!res.ready || !res.db) return null;
  return res.db as unknown as DurableDbClient;
}

/**
 * Returns false in production/Vercel so authoritative state never silently falls back to /tmp.
 */
export function isEphemeralTmpAllowed(): boolean {
  return process.env.NODE_ENV !== "production" && !process.env.VERCEL;
}

export function isTransactionConflictError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const maybeCode = (err as { code?: unknown }).code;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  if (maybeCode === 10 || maybeCode === 9 || maybeCode === "aborted" || maybeCode === "failed-precondition") {
    return true;
  }
  return (
    msg.includes("aborted") ||
    msg.includes("contention") ||
    msg.includes("transaction conflict") ||
    msg.includes("too much contention") ||
    msg.includes("failed_precondition") ||
    msg.includes("concurrent modification")
  );
}

export async function runAtomicTransactionWithRetry<T>(
  db: DurableDbClient,
  fn: (tx: DurableTransaction) => Promise<T>,
  maxAttempts = 6,
): Promise<{ ok: true; value: T; attempts: number } | { ok: false; error: string; attempts: number; conflict: boolean }> {
  let lastErr: unknown = null;
  let lastWasConflict = false;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const value = await db.runTransaction(fn);
      return { ok: true, value, attempts: attempt };
    } catch (err: unknown) {
      lastErr = err;
      lastWasConflict = isTransactionConflictError(err);
      if (!lastWasConflict || attempt >= maxAttempts) {
        break;
      }
      const jitterMs = 8 + Math.floor(Math.random() * (12 * attempt));
      await new Promise((resolve) => setTimeout(resolve, jitterMs));
    }
  }
  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr || "Unknown transaction failure");
  return { ok: false, error: msg, attempts: maxAttempts, conflict: lastWasConflict };
}

// --- Deterministic cross-instance document ID helpers ---

export function makeOrderIdempotencyDocId(idempotencyKey: string): string {
  return `idem_${crypto.createHash("sha256").update(idempotencyKey.trim()).digest("hex").slice(0, 48)}`;
}

export function makeWebhookDedupeDocId(dedupeKey: string): string {
  return `ev_${crypto.createHash("sha256").update(dedupeKey).digest("hex").slice(0, 48)}`;
}

export function makeDigitalDeliveryDocId(orderRef: string, productId: string): string {
  const hash = crypto
    .createHash("sha256")
    .update(`${orderRef.trim().toLowerCase()}::${productId.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 32);
  return `del_${hash}`;
}

export function makeInventoryDocId(productKey: string): string {
  return toSafeFirestoreDocId(`inv_${productKey.trim().toLowerCase()}`);
}

// --- 1. Atomic Checkout / Order Idempotency Claim ---

export async function claimOrderIdempotencyAtomically(params: {
  idempotencyKey: string;
  orderRef: string;
  txRef: string;
  userId: string;
}): Promise<
  | { mode: "local_only" }
  | { mode: "claimed" }
  | { mode: "duplicate"; existingOrderRef: string; existingTxRef: string }
  | { mode: "error"; error: string }
> {
  const cleanKey = params.idempotencyKey.trim();
  if (!cleanKey) return { mode: "local_only" };
  const db = getActiveCoordinatorDb();
  if (!db) return { mode: "local_only" };

  const ref = db.collection(SERVER_COLLECTIONS.orderIdempotency).doc(makeOrderIdempotencyDocId(cleanKey));
  const res = await runAtomicTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      const data = snap.data() || {};
      return {
        claimed: false as const,
        existingOrderRef: String(data.orderRef || ""),
        existingTxRef: String(data.txRef || ""),
      };
    }
    tx.create(ref, sanitizeForFirestore({
      idempotencyKeyHash: crypto.createHash("sha256").update(cleanKey).digest("hex"),
      orderRef: params.orderRef,
      txRef: params.txRef,
      userId: params.userId,
      claimedAt: new Date().toISOString(),
    }));
    return { claimed: true as const };
  });

  if (!res.ok) {
    if (res.error.toLowerCase().includes("already exists") || res.error.toLowerCase().includes("already_exists")) {
      const snap = await ref.get().catch(() => null);
      const data = snap?.data() || {};
      return {
        mode: "duplicate",
        existingOrderRef: String(data.orderRef || ""),
        existingTxRef: String(data.txRef || ""),
      };
    }
    return { mode: "error", error: res.error };
  }
  if (!res.value.claimed) {
    return {
      mode: "duplicate",
      existingOrderRef: res.value.existingOrderRef,
      existingTxRef: res.value.existingTxRef,
    };
  }
  return { mode: "claimed" };
}

// --- 2. Atomic Payment Settlement + Order Status Transition ---

const TERMINAL_SETTLED_STATUSES = new Set(["succeeded", "refunded", "partially_refunded"]);

export async function atomicTransitionPaymentSettlement(params: {
  txRef: string;
  orderRef: string;
  providerId: string;
  eventId: string;
  verifiedVia: string;
  providerReference?: string;
  orderPatch: Record<string, unknown>;
  txPatch: Record<string, unknown>;
}): Promise<
  | { mode: "local_only"; won: true }
  | { mode: "committed"; won: boolean; previousStatus: string; dedupeBlocked: boolean }
  | { mode: "error"; won: false; error: string }
> {
  const db = getActiveCoordinatorDb();
  if (!db) return { mode: "local_only", won: true };

  const dedupeKey = `txref:${params.providerId}:${params.txRef}:settled`;
  const evRef = db.collection(SERVER_COLLECTIONS.webhookEvents).doc(makeWebhookDedupeDocId(dedupeKey));
  const txRef = db.collection(SERVER_COLLECTIONS.paymentTransactions).doc(toSafeFirestoreDocId(params.txRef));
  const orderRef = db.collection(SERVER_COLLECTIONS.orders).doc(toSafeFirestoreDocId(params.orderRef));

  const outcome = await runAtomicTransactionWithRetry(db, async (tx) => {
    const [evSnap, txSnap, orderSnap] = await Promise.all([tx.get(evRef), tx.get(txRef), tx.get(orderRef)]);
    const prevData = txSnap.data() || {};
    const previousStatus = String(prevData.status || "pending");
    const nowIso = new Date().toISOString();

    if (evSnap.exists || TERMINAL_SETTLED_STATUSES.has(previousStatus)) {
      return { won: false, previousStatus, dedupeBlocked: evSnap.exists };
    }

    tx.create(evRef, sanitizeForFirestore({
      dedupeKey,
      providerId: params.providerId.slice(0, 40),
      txRef: params.txRef.slice(0, 120),
      eventId: params.eventId.slice(0, 160),
      eventType: "payment_settled_atomic",
      claimedAt: nowIso,
    }));

    const nextTxData = sanitizeForFirestore({
      ...prevData,
      ...params.txPatch,
      status: "succeeded",
      verifiedByServer: true,
      verifiedVia: params.verifiedVia,
      ...(params.providerReference ? { providerReference: params.providerReference } : {}),
      verifiedAt: prevData.verifiedAt || nowIso,
      updatedAt: nowIso,
    });
    tx.set(txRef, nextTxData, { merge: true });

    const existingOrder = orderSnap.data() || {};
    const nextOrder = sanitizeForFirestore({
      ...existingOrder,
      ...params.orderPatch,
      paymentStatus: "succeeded",
      updatedAt: nowIso,
    });
    if (!orderSnap.exists) {
      tx.set(orderRef, { ...nextOrder, createdAt: existingOrder.createdAt || nowIso });
    } else {
      tx.set(orderRef, nextOrder, { merge: true });
    }

    return { won: true, previousStatus, dedupeBlocked: false };
  });

  if (!outcome.ok) {
    return { mode: "error", won: false, error: outcome.error };
  }
  return { mode: "committed", ...outcome.value };
}

// --- 3. Atomic Inventory Reservation & Release ---

export async function atomicReserveInventory(params: {
  productKey: string;
  orderRef: string;
  qty: number;
  initialStockIfMissing?: number;
}): Promise<
  | { mode: "local_only" }
  | { ok: true; mode: "committed"; alreadyReserved: boolean; remainingStock: number }
  | { ok: false; mode: "committed"; code: "OUT_OF_STOCK" | "INSUFFICIENT_STOCK" | "NOT_INITIALIZED"; availableStock: number; error: string }
  | { ok: false; mode: "error"; error: string }
> {
  const cleanQty = Math.max(1, Math.round(params.qty));
  const db = getActiveCoordinatorDb();
  if (!db) return { mode: "local_only" };

  const ref = db.collection(SERVER_COLLECTIONS.supplierInventory).doc(makeInventoryDocId(params.productKey));
  const res = await runAtomicTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(ref);
    const nowIso = new Date().toISOString();

    if (!snap.exists) {
      if (typeof params.initialStockIfMissing !== "number" || !Number.isFinite(params.initialStockIfMissing)) {
        return {
          ok: false as const,
          code: "NOT_INITIALIZED" as const,
          availableStock: 0,
          error: `Inventory record for ${params.productKey} is not initialized.`,
        };
      }
      const startStock = Math.max(0, Math.round(params.initialStockIfMissing));
      if (startStock <= 0) {
        return { ok: false as const, code: "OUT_OF_STOCK" as const, availableStock: 0, error: "Product is out of stock." };
      }
      if (cleanQty > startStock) {
        return {
          ok: false as const,
          code: "INSUFFICIENT_STOCK" as const,
          availableStock: startStock,
          error: `Requested ${cleanQty} unit(s), only ${startStock} available.`,
        };
      }
      const remainingStock = startStock - cleanQty;
      tx.set(ref, sanitizeForFirestore({
        productKey: params.productKey,
        availableStock: remainingStock,
        reservations: {
          [params.orderRef]: { qty: cleanQty, status: "reserved", reservedAt: nowIso },
        },
        updatedAt: nowIso,
      }));
      return { ok: true as const, alreadyReserved: false, remainingStock };
    }

    const data = snap.data() || {};
    const currentStock = Math.max(0, Math.round(Number(data.availableStock ?? 0)));
    const reservations = (data.reservations && typeof data.reservations === "object"
      ? { ...(data.reservations as Record<string, { qty: number; status: string; reservedAt: string }>) }
      : {});

    const existingRes = reservations[params.orderRef];
    if (existingRes && (existingRes.status === "reserved" || existingRes.status === "committed")) {
      return { ok: true as const, alreadyReserved: true, remainingStock: currentStock };
    }

    if (currentStock <= 0) {
      return { ok: false as const, code: "OUT_OF_STOCK" as const, availableStock: 0, error: "Product is out of stock." };
    }
    if (cleanQty > currentStock) {
      return {
        ok: false as const,
        code: "INSUFFICIENT_STOCK" as const,
        availableStock: currentStock,
        error: `Requested ${cleanQty} unit(s), only ${currentStock} available.`,
      };
    }

    const remainingStock = currentStock - cleanQty;
    reservations[params.orderRef] = { qty: cleanQty, status: "reserved", reservedAt: nowIso };
    tx.set(ref, sanitizeForFirestore({
      ...data,
      productKey: params.productKey,
      availableStock: remainingStock,
      reservations,
      updatedAt: nowIso,
    }), { merge: true });
    return { ok: true as const, alreadyReserved: false, remainingStock };
  });

  if (!res.ok) return { ok: false, mode: "error", error: res.error };
  if (!res.value.ok) return { mode: "committed", ...res.value };
  return { mode: "committed", ...res.value };
}

export async function atomicReleaseInventoryReservation(params: {
  productKey: string;
  orderRef: string;
  reason?: string;
}): Promise<
  | { mode: "local_only" }
  | { mode: "committed"; ok: true; releasedQty: number; availableStock: number }
  | { mode: "error"; ok: false; error: string }
> {
  const db = getActiveCoordinatorDb();
  if (!db) return { mode: "local_only" };

  const ref = db.collection(SERVER_COLLECTIONS.supplierInventory).doc(makeInventoryDocId(params.productKey));
  const res = await runAtomicTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { releasedQty: 0, availableStock: 0 };
    const data = snap.data() || {};
    const currentStock = Math.max(0, Math.round(Number(data.availableStock ?? 0)));
    const reservations = (data.reservations && typeof data.reservations === "object"
      ? { ...(data.reservations as Record<string, { qty: number; status: string; releasedAt?: string; reason?: string }>) }
      : {});
    const existing = reservations[params.orderRef];
    if (!existing || existing.status !== "reserved") {
      return { releasedQty: 0, availableStock: currentStock };
    }
    const releasedQty = Math.max(0, Math.round(Number(existing.qty || 0)));
    const nextStock = currentStock + releasedQty;
    reservations[params.orderRef] = {
      ...existing,
      status: "released",
      releasedAt: new Date().toISOString(),
      reason: (params.reason || "order_cancelled").slice(0, 120),
    };
    tx.set(ref, sanitizeForFirestore({
      ...data,
      availableStock: nextStock,
      reservations,
      updatedAt: new Date().toISOString(),
    }), { merge: true });
    return { releasedQty, availableStock: nextStock };
  });

  if (!res.ok) return { mode: "error", ok: false, error: res.error };
  return { mode: "committed", ok: true, ...res.value };
}

export async function atomicSeedInventoryFloor(params: {
  productKey: string;
  availableStock: number;
}): Promise<boolean> {
  const db = getActiveCoordinatorDb();
  if (!db) return false;
  const ref = db.collection(SERVER_COLLECTIONS.supplierInventory).doc(makeInventoryDocId(params.productKey));
  const res = await runAtomicTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data() || {};
    const reservations = (data.reservations && typeof data.reservations === "object"
      ? (data.reservations as Record<string, { qty?: number; status?: string }>)
      : {});
    const reservedCount = Object.values(reservations)
      .filter((r) => r && r.status === "reserved")
      .reduce((acc, r) => acc + Math.max(0, Math.round(Number(r.qty || 0))), 0);
    const nextAvailable = Math.max(0, Math.round(params.availableStock) - reservedCount);
    tx.set(ref, sanitizeForFirestore({
      productKey: params.productKey,
      availableStock: nextAvailable,
      reservations,
      updatedAt: new Date().toISOString(),
    }), { merge: true });
    return true;
  });
  return res.ok;
}

// --- 4. Atomic Digital Delivery Entitlement Grant ---

export async function atomicGrantDigitalDelivery<T extends Record<string, unknown>>(params: {
  orderRef: string;
  productId: string;
  deliveryRecord: T & { deliveryId: string };
}): Promise<
  | { mode: "local_only"; created: true; record: T }
  | { mode: "committed"; created: boolean; record: T }
  | { mode: "error"; created: false; error: string }
> {
  const db = getActiveCoordinatorDb();
  if (!db) return { mode: "local_only", created: true, record: params.deliveryRecord };

  const docId = makeDigitalDeliveryDocId(params.orderRef, params.productId);
  const ref = db.collection(SERVER_COLLECTIONS.digitalDeliveries).doc(docId);
  const res = await runAtomicTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      return { created: false, record: (snap.data() || params.deliveryRecord) as T };
    }
    const toStore = sanitizeForFirestore({
      ...params.deliveryRecord,
      deliveryId: docId,
      deterministicKey: docId,
    });
    tx.create(ref, toStore);
    return { created: true, record: toStore as T };
  });

  if (!res.ok) return { mode: "error", created: false, error: res.error };
  return { mode: "committed", ...res.value };
}

// --- 5. Atomic Digital Download Quota Redemption ---

export async function atomicRedeemDigitalDownloadQuota(params: {
  deliveryId: string;
  fallbackRecord?: Record<string, unknown>;
}): Promise<
  | { mode: "local_only" }
  | { ok: true; mode: "committed"; downloadsUsed: number; maxDownloads: number; record: Record<string, unknown> }
  | {
      ok: false;
      mode: "committed";
      code: "NOT_FOUND" | "ACCESS_REVOKED" | "DOWNLOAD_LIMIT_REACHED";
      error: string;
      downloadsUsed: number;
      maxDownloads: number;
    }
  | { ok: false; mode: "error"; error: string }
> {
  const db = getActiveCoordinatorDb();
  if (!db) return { mode: "local_only" };

  const ref = db.collection(SERVER_COLLECTIONS.digitalDeliveries).doc(toSafeFirestoreDocId(params.deliveryId));
  const res = await runAtomicTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists ? snap.data() || {} : params.fallbackRecord;
    if (!data) {
      return {
        ok: false as const,
        code: "NOT_FOUND" as const,
        error: "Digital license record not found.",
        downloadsUsed: 0,
        maxDownloads: 0,
      };
    }
    const status = String(data.status || "active");
    const downloadsUsed = Math.max(0, Math.round(Number(data.downloadsUsed || 0)));
    const maxDownloads = Math.max(1, Math.round(Number(data.maxDownloads || 5)));

    if (status !== "active") {
      return {
        ok: false as const,
        code: "ACCESS_REVOKED" as const,
        error: data.revokedReason
          ? `Access revoked: ${String(data.revokedReason)}`
          : "Download access has been revoked for this order.",
        downloadsUsed,
        maxDownloads,
      };
    }
    if (downloadsUsed >= maxDownloads) {
      return {
        ok: false as const,
        code: "DOWNLOAD_LIMIT_REACHED" as const,
        error: `Download limit reached (${downloadsUsed}/${maxDownloads} used).`,
        downloadsUsed,
        maxDownloads,
      };
    }

    const nextUsed = downloadsUsed + 1;
    const nowIso = new Date().toISOString();
    const updated = sanitizeForFirestore({
      ...data,
      downloadsUsed: nextUsed,
      lastDownloadAt: nowIso,
      updatedAt: nowIso,
    });
    tx.set(ref, updated, { merge: true });
    return { ok: true as const, downloadsUsed: nextUsed, maxDownloads, record: updated };
  });

  if (!res.ok) return { ok: false, mode: "error", error: res.error };
  return { mode: "committed", ...res.value };
}

// --- 6. Optimistic-Concurrency Versioned Snapshot Helper (for serverStores/*) ---

export async function saveVersionedStoreSnapshot<T>(params: {
  storeKey: string;
  expectedVersion: number;
  payload: T;
}): Promise<
  | { mode: "local_only" }
  | { mode: "committed"; ok: true; version: number }
  | { mode: "committed" | "error"; ok: false; conflict: boolean; currentVersion: number; error: string }
> {
  const db = getActiveCoordinatorDb();
  if (!db) return { mode: "local_only" };

  const ref = db.collection(SERVER_COLLECTIONS.stores).doc(toSafeFirestoreDocId(params.storeKey));
  const res = await runAtomicTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data() || {};
    const currentVersion = Number(data.version || 0);
    if (snap.exists && currentVersion !== params.expectedVersion) {
      return { ok: false as const, conflict: true, currentVersion, error: `Store version conflict for ${params.storeKey} (expected ${params.expectedVersion}, found ${currentVersion}).` };
    }
    const nextVersion = currentVersion + 1;
    tx.set(ref, sanitizeForFirestore({
      storeKey: params.storeKey,
      version: nextVersion,
      payload: params.payload,
      updatedAt: new Date().toISOString(),
    }));
    return { ok: true as const, version: nextVersion };
  });

  if (!res.ok) return { mode: "error", ok: false, conflict: res.conflict, currentVersion: params.expectedVersion, error: res.error };
  return { mode: "committed", ...res.value };
}
