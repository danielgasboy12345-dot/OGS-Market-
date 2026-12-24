import crypto from "node:crypto";
import { getActiveCoordinatorDb, runAtomicTransactionWithRetry } from "./durableCoordinator.ts";
import { sanitizeForFirestore, SERVER_COLLECTIONS, toSafeFirestoreDocId } from "./firebaseDurable.ts";

/**
 * Phase 1H: Serverless-Compatible Scheduled Job Runner & Durable Queue
 *
 * Designed for Vercel Cron or any approved external HTTP trigger sending `CRON_SECRET`.
 * - Strictly fails closed (`503`) if `CRON_SECRET` is missing/placeholder.
 * - Constant-time secret verification (`crypto.timingSafeEqual`).
 * - Atomic window-scoped dedupe locks in `serverScheduledJobRuns` with stale-lease recovery.
 * - Durable retry/dead-letter queue in `serverJobQueue` for email/notifications/cart follow-ups.
 * - Does NOT enable any paid service or external scheduler automatically.
 */

export type ScheduledJobName =
  | "subscription_renewals"
  | "abandoned_carts"
  | "automation_workflows"
  | "notification_email_queue";

export interface QueuedJobRecord {
  id: string;
  jobType: "email" | "notification" | "abandoned_cart" | "subscription_renewal";
  dedupeKey: string;
  payload: Record<string, unknown>;
  status: "pending" | "processing" | "completed" | "failed_retryable" | "failed_permanent";
  attempts: number;
  maxAttempts: number;
  lastError?: string;
  leaseExpiresAt?: string;
  createdAt: string;
  updatedAt: string;
}

const DEFAULT_LEASE_MS = 5 * 60 * 1000; // 5-minute lease prevents concurrent double-runs while allowing crash recovery

export function verifyCronSecretHeader(providedHeader: string | undefined): {
  ok: boolean;
  statusCode: 200 | 401 | 503;
  error?: string;
} {
  const configured = (process.env.CRON_SECRET || "").trim();
  if (!configured || configured.length < 16 || configured.startsWith("MY_")) {
    return {
      ok: false,
      statusCode: 503,
      error: "CRON_SECRET is not configured on the server; scheduled endpoint fails closed.",
    };
  }
  const raw = (providedHeader || "").trim();
  const token = raw.toLowerCase().startsWith("bearer ") ? raw.slice(7).trim() : raw;
  if (!token) {
    return { ok: false, statusCode: 401, error: "Missing cron authorization token." };
  }
  const a = Buffer.from(token, "utf8");
  const b = Buffer.from(configured, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, statusCode: 401, error: "Invalid cron authorization token." };
  }
  return { ok: true, statusCode: 200 };
}

export function getWindowBucket(intervalMinutes = 15, nowMs = Date.now()): string {
  const bucketMs = Math.max(1, intervalMinutes) * 60 * 1000;
  return String(Math.floor(nowMs / bucketMs));
}

export async function runScheduledJobWithLock(params: {
  jobName: ScheduledJobName;
  windowBucket: string;
  maxAttempts?: number;
  leaseMs?: number;
  nowMs?: number;
  handler: () => Promise<Record<string, unknown>>;
}): Promise<{
  ok: boolean;
  skipped: boolean;
  reason?: string;
  attempts: number;
  runDocId: string;
  result?: Record<string, unknown>;
  error?: string;
}> {
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const maxAttempts = Math.max(1, params.maxAttempts ?? 3);
  const leaseMs = Math.max(10_000, params.leaseMs ?? DEFAULT_LEASE_MS);
  const runDocId = toSafeFirestoreDocId(`cron_${params.jobName}_${params.windowBucket}`);
  const db = getActiveCoordinatorDb();

  if (!db) {
    return {
      ok: false,
      skipped: true,
      reason: "durable_db_unavailable",
      attempts: 0,
      runDocId,
      error: "Durable Firestore is unavailable; refusing uncoordinated scheduled job execution.",
    };
  }

  const ref = db.collection(SERVER_COLLECTIONS.scheduledJobRuns).doc(runDocId);
  const claimRes = await runAtomicTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(ref);
    const data = (snap.data() || {}) as {
      status?: string;
      attempts?: number;
      leaseExpiresAtMs?: number;
    };
    const prevAttempts = Number(data.attempts || 0);

    if (snap.exists) {
      if (data.status === "completed") {
        return { claimed: false as const, reason: "already_completed", attempts: prevAttempts };
      }
      if (data.status === "failed_permanent" || prevAttempts >= maxAttempts) {
        return { claimed: false as const, reason: "max_attempts_exhausted", attempts: prevAttempts };
      }
      if (data.status === "running" && Number(data.leaseExpiresAtMs || 0) > nowMs) {
        return { claimed: false as const, reason: "lease_active", attempts: prevAttempts };
      }
    }

    const nextAttempts = prevAttempts + 1;
    tx.set(ref, sanitizeForFirestore({
      runDocId,
      jobName: params.jobName,
      windowBucket: params.windowBucket,
      status: "running",
      attempts: nextAttempts,
      maxAttempts,
      leaseExpiresAtMs: nowMs + leaseMs,
      startedAt: nowIso,
      updatedAt: nowIso,
    }), { merge: true });
    return { claimed: true as const, attempts: nextAttempts };
  });

  if (!claimRes.ok) {
    return {
      ok: false,
      skipped: true,
      reason: "lock_tx_failed",
      attempts: 0,
      runDocId,
      error: claimRes.error,
    };
  }
  if (!claimRes.value.claimed) {
    return {
      ok: true,
      skipped: true,
      reason: claimRes.value.reason,
      attempts: claimRes.value.attempts,
      runDocId,
    };
  }

  try {
    const result = await params.handler();
    const doneIso = new Date().toISOString();
    await ref.set(
      sanitizeForFirestore({
        status: "completed",
        completedAt: doneIso,
        updatedAt: doneIso,
        leaseExpiresAtMs: 0,
        resultSummary: result,
      }),
      { merge: true },
    );
    return { ok: true, skipped: false, attempts: claimRes.value.attempts, runDocId, result };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err || "Job handler failed");
    const isFinal = claimRes.value.attempts >= maxAttempts;
    await ref.set(
      sanitizeForFirestore({
        status: isFinal ? "failed_permanent" : "failed_retryable",
        lastError: msg.slice(0, 320),
        leaseExpiresAtMs: 0,
        updatedAt: new Date().toISOString(),
      }),
      { merge: true },
    );
    return {
      ok: false,
      skipped: false,
      attempts: claimRes.value.attempts,
      runDocId,
      error: msg,
    };
  }
}

export async function enqueueDurableJob(params: {
  jobType: QueuedJobRecord["jobType"];
  dedupeKey: string;
  payload: Record<string, unknown>;
  maxAttempts?: number;
}): Promise<{ ok: true; id: string; duplicate: boolean } | { ok: false; error: string }> {
  const db = getActiveCoordinatorDb();
  if (!db) {
    return { ok: false, error: "Durable Firestore is unavailable; cannot enqueue job." };
  }
  const jobId = `job_${crypto.createHash("sha256").update(`${params.jobType}:${params.dedupeKey}`).digest("hex").slice(0, 36)}`;
  const ref = db.collection(SERVER_COLLECTIONS.jobQueue).doc(jobId);
  const nowIso = new Date().toISOString();

  const res = await runAtomicTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) return { duplicate: true as const };
    const record: QueuedJobRecord = {
      id: jobId,
      jobType: params.jobType,
      dedupeKey: params.dedupeKey.slice(0, 180),
      payload: sanitizeForFirestore(params.payload),
      status: "pending",
      attempts: 0,
      maxAttempts: Math.max(1, params.maxAttempts ?? 3),
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    tx.create(ref, record as unknown as Record<string, unknown>);
    return { duplicate: false as const };
  });

  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, id: jobId, duplicate: res.value.duplicate };
}

export async function processQueuedJobAtomically(params: {
  jobId: string;
  nowMs?: number;
  handler: (job: QueuedJobRecord) => Promise<void>;
}): Promise<{ ok: boolean; status: QueuedJobRecord["status"] | "skipped"; attempts: number; error?: string }> {
  const db = getActiveCoordinatorDb();
  if (!db) return { ok: false, status: "skipped", attempts: 0, error: "Durable DB unavailable." };

  const nowMs = params.nowMs ?? Date.now();
  const ref = db.collection(SERVER_COLLECTIONS.jobQueue).doc(toSafeFirestoreDocId(params.jobId));

  const claim = await runAtomicTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { claimed: false as const, status: "skipped" as const, attempts: 0 };
    const job = snap.data() as unknown as QueuedJobRecord;
    const leaseExpired = !job.leaseExpiresAt || Date.parse(job.leaseExpiresAt) <= nowMs;
    if (job.status === "completed" || job.status === "failed_permanent") {
      return { claimed: false as const, status: job.status, attempts: job.attempts };
    }
    if (job.status === "processing" && !leaseExpired) {
      return { claimed: false as const, status: "skipped" as const, attempts: job.attempts };
    }
    const nextAttempts = Number(job.attempts || 0) + 1;
    const updated: QueuedJobRecord = {
      ...job,
      status: "processing",
      attempts: nextAttempts,
      leaseExpiresAt: new Date(nowMs + DEFAULT_LEASE_MS).toISOString(),
      updatedAt: new Date(nowMs).toISOString(),
    };
    tx.set(ref, sanitizeForFirestore(updated) as unknown as Record<string, unknown>, { merge: true });
    return { claimed: true as const, job: updated, attempts: nextAttempts };
  });

  if (!claim.ok) return { ok: false, status: "skipped", attempts: 0, error: claim.error };
  if (!claim.value.claimed) {
    return { ok: true, status: claim.value.status, attempts: claim.value.attempts };
  }

  try {
    await params.handler(claim.value.job);
    await ref.set(
      { status: "completed", leaseExpiresAt: "", updatedAt: new Date().toISOString() },
      { merge: true },
    );
    return { ok: true, status: "completed", attempts: claim.value.attempts };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err || "Queued job failed");
    const finalStatus: QueuedJobRecord["status"] =
      claim.value.attempts >= claim.value.job.maxAttempts ? "failed_permanent" : "failed_retryable";
    await ref.set(
      {
        status: finalStatus,
        lastError: msg.slice(0, 320),
        leaseExpiresAt: "",
        updatedAt: new Date().toISOString(),
      },
      { merge: true },
    );
    return { ok: false, status: finalStatus, attempts: claim.value.attempts, error: msg };
  }
}
