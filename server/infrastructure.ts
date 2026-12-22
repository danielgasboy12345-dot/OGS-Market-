import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getDurableBackendStatus } from "./firebaseDurable.ts";
import zlib from "node:zlib";
import type { NextFunction, Request, Response } from "express";

export type CircuitState = "closed" | "open" | "half_open";

export interface CircuitBreakerEntry {
  service: string;
  state: CircuitState;
  failureCount: number;
  successCount: number;
  failureThreshold: number;
  cooldownMs: number;
  openedAt?: number;
  lastError?: string;
  lastCheckedAt: string;
}

export interface UsageThresholds {
  apiRequestsPerHourWarn: number;
  errorRatePctWarn: number;
  heapUsedMbWarn: number;
  tmpLedgerMbWarn: number;
}

const MAX_LATENCY_SAMPLES = 600;
const startedAtMs = Date.now();

const metrics = {
  totalRequests: 0,
  totalErrors5xx: 0,
  totalClient4xx: 0,
  totalRateLimited429: 0,
  bytesSavedByGzip: 0,
  gzipResponses: 0,
  latenciesMs: [] as number[],
  byGroup: new Map<string, { count: number; errors: number; avgMs: number; totalMs: number }>(),
  lastHourTimestamps: [] as number[],
};

const thresholds: UsageThresholds = {
  apiRequestsPerHourWarn: 10_000,
  errorRatePctWarn: 2.0,
  heapUsedMbWarn: 512,
  tmpLedgerMbWarn: 50,
};

// STRICT ALLOWLIST: Only non-PII, read-only public metadata may carry short public cache headers.
// Customer, admin, auth, payment, checkout, and live stock availability MUST remain "no-store, private".
export const SAFE_PUBLIC_CACHE_PATHS = new Set<string>([
  "/api/international/markets",
  "/api/governance/brand",
  "/api/governance/policies",
  "/api/subscriptions/catalog",
]);

const circuits = new Map<string, CircuitBreakerEntry>();

function ensureCircuit(service: string): CircuitBreakerEntry {
  const existing = circuits.get(service);
  if (existing) {
    if (existing.state === "open" && existing.openedAt && Date.now() - existing.openedAt >= existing.cooldownMs) {
      existing.state = "half_open";
    }
    return existing;
  }
  const fresh: CircuitBreakerEntry = {
    service,
    state: "closed",
    failureCount: 0,
    successCount: 0,
    failureThreshold: 5,
    cooldownMs: 30_000,
    lastCheckedAt: new Date().toISOString(),
  };
  circuits.set(service, fresh);
  return fresh;
}

export function initDefaultCircuits() {
  for (const svc of ["firebase_auth", "firestore", "flutterwave", "suppliers", "email", "fx_open_er_api", "gemini_ai"]) {
    ensureCircuit(svc);
  }
}
initDefaultCircuits();

export function recordCircuitResult(service: string, ok: boolean, errorMessage?: string) {
  const c = ensureCircuit(service);
  c.lastCheckedAt = new Date().toISOString();
  if (ok) {
    c.successCount += 1;
    c.failureCount = 0;
    c.state = "closed";
    c.openedAt = undefined;
    c.lastError = undefined;
    return;
  }
  c.failureCount += 1;
  c.lastError = errorMessage ? errorMessage.slice(0, 180) : "Upstream error";
  if (c.failureCount >= c.failureThreshold || c.state === "half_open") {
    c.state = "open";
    c.openedAt = Date.now();
  }
}

export function isCircuitOpen(service: string): boolean {
  return ensureCircuit(service).state === "open";
}

export function resetCircuit(service: string) {
  const c = ensureCircuit(service);
  c.state = "closed";
  c.failureCount = 0;
  c.openedAt = undefined;
  c.lastError = undefined;
  c.lastCheckedAt = new Date().toISOString();
  return c;
}

/**
 * Resilient wrapper with timeout, circuit-breaker guard, and bounded retries for IDEMPOTENT calls only.
 * Never pass non-idempotent payment charge creation with retries > 0.
 */
export async function executeWithResilience<T>(
  service: string,
  fn: (signal: AbortSignal) => Promise<T>,
  opts: { timeoutMs?: number; idempotentRetries?: number } = {},
): Promise<T> {
  if (isCircuitOpen(service)) {
    throw new Error(`Circuit breaker open for service "${service}". Failing fast to protect availability.`);
  }
  const timeoutMs = Math.max(500, Math.min(opts.timeoutMs ?? 8000, 30_000));
  const retries = Math.max(0, Math.min(opts.idempotentRetries ?? 0, 3));
  let lastErr: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const value = await fn(controller.signal);
      clearTimeout(timer);
      recordCircuitResult(service, true);
      return value;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      recordCircuitResult(service, false, err instanceof Error ? err.message : String(err));
      if (attempt < retries) {
        const backoff = 150 * Math.pow(2, attempt) + Math.floor(Math.random() * 80);
        await new Promise((r) => setTimeout(r, backoff));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function classifyRouteGroup(reqPath: string): string {
  if (reqPath.startsWith("/api/admin/")) return "admin";
  if (reqPath.startsWith("/api/payments/")) return "payments";
  if (reqPath.startsWith("/api/international/")) return "international";
  if (reqPath.startsWith("/api/governance/")) return "governance";
  if (reqPath.startsWith("/api/experience/")) return "experience";
  if (reqPath.startsWith("/api/marketing/")) return "marketing";
  if (reqPath.startsWith("/api/subscriptions/")) return "subscriptions";
  if (reqPath.startsWith("/api/digital/")) return "digital";
  if (reqPath.startsWith("/api/shipping/")) return "shipping";
  if (reqPath.startsWith("/api/ai/")) return "ai";
  if (reqPath === "/api/health") return "health";
  return "other_api";
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

export function telemetryAndCachingMiddleware(req: Request, res: Response, next: NextFunction) {
  if (!req.path.startsWith("/api/")) {
    next();
    return;
  }

  // Apply strict safe caching policy: public only on exact non-PII read-only allowlist
  if (req.method === "GET" && SAFE_PUBLIC_CACHE_PATHS.has(req.path)) {
    res.setHeader("Cache-Control", "public, max-age=60, stale-while-revalidate=120");
    res.setHeader("Vary", "Accept-Encoding");
  } else {
    res.setHeader("Cache-Control", "no-store, private, max-age=0");
  }

  const start = performance.now();
  res.on("finish", () => {
    const ms = Math.max(0, performance.now() - start);
    const now = Date.now();
    metrics.totalRequests += 1;
    metrics.lastHourTimestamps.push(now);
    const hourAgo = now - 3600_000;
    while (metrics.lastHourTimestamps.length > 0 && metrics.lastHourTimestamps[0] < hourAgo) {
      metrics.lastHourTimestamps.shift();
    }
    if (res.statusCode >= 500) metrics.totalErrors5xx += 1;
    else if (res.statusCode === 429) metrics.totalRateLimited429 += 1;
    else if (res.statusCode >= 400) metrics.totalClient4xx += 1;

    metrics.latenciesMs.push(ms);
    if (metrics.latenciesMs.length > MAX_LATENCY_SAMPLES) metrics.latenciesMs.shift();

    const grp = classifyRouteGroup(req.path);
    const entry = metrics.byGroup.get(grp) || { count: 0, errors: 0, avgMs: 0, totalMs: 0 };
    entry.count += 1;
    entry.totalMs += ms;
    entry.avgMs = Number((entry.totalMs / entry.count).toFixed(2));
    if (res.statusCode >= 500) entry.errors += 1;
    metrics.byGroup.set(grp, entry);
  });

  // Zero-dependency gzip compression for JSON/text API responses >= 1KB
  const acceptEnc = String(req.headers["accept-encoding"] || "");
  if (acceptEnc.includes("gzip") && req.method !== "HEAD") {
    const origJson = res.json.bind(res);
    res.json = (body: unknown) => {
      try {
        if (res.headersSent) return origJson(body);
        const serialized = JSON.stringify(body);
        const buf = Buffer.from(serialized, "utf8");
        if (buf.length >= 1024) {
          const zipped = zlib.gzipSync(buf, { level: 6 });
          if (zipped.length < buf.length) {
            metrics.bytesSavedByGzip += buf.length - zipped.length;
            metrics.gzipResponses += 1;
            res.setHeader("Content-Encoding", "gzip");
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Vary", "Accept-Encoding");
            res.setHeader("Content-Length", String(zipped.length));
            return res.send(zipped);
          }
        }
      } catch {
        // Fall through to standard JSON response
      }
      return origJson(body);
    };
  }

  next();
}

export function updateUsageThresholds(patch: Partial<UsageThresholds>) {
  if (Number.isFinite(patch.apiRequestsPerHourWarn) && Number(patch.apiRequestsPerHourWarn) >= 100) {
    thresholds.apiRequestsPerHourWarn = Math.floor(Number(patch.apiRequestsPerHourWarn));
  }
  if (Number.isFinite(patch.errorRatePctWarn) && Number(patch.errorRatePctWarn) > 0) {
    thresholds.errorRatePctWarn = Number(Number(patch.errorRatePctWarn).toFixed(2));
  }
  if (Number.isFinite(patch.heapUsedMbWarn) && Number(patch.heapUsedMbWarn) >= 64) {
    thresholds.heapUsedMbWarn = Math.floor(Number(patch.heapUsedMbWarn));
  }
  if (Number.isFinite(patch.tmpLedgerMbWarn) && Number(patch.tmpLedgerMbWarn) >= 1) {
    thresholds.tmpLedgerMbWarn = Math.floor(Number(patch.tmpLedgerMbWarn));
  }
  return { ...thresholds };
}

function inspectTmpLedgers() {
  const tmp = os.tmpdir();
  try {
    const files = fs.readdirSync(tmp).filter((f) => f.startsWith("ogs-market") && f.endsWith(".json"));
    let totalBytes = 0;
    const items = files.map((f) => {
      const stat = fs.statSync(path.join(tmp, f));
      totalBytes += stat.size;
      return { file: f, bytes: stat.size, modifiedAt: stat.mtime.toISOString() };
    });
    return { count: files.length, totalBytes, totalMb: Number((totalBytes / (1024 * 1024)).toFixed(3)), files: items };
  } catch {
    return { count: 0, totalBytes: 0, totalMb: 0, files: [] };
  }
}

function inspectDeploymentFiles() {
  const cwd = process.cwd();
  const exists = (rel: string) => fs.existsSync(path.join(cwd, rel));
  return {
    hasFirestoreRules: exists("firestore.rules"),
    hasStorageRules: exists("storage.rules"),
    hasFirebaseBlueprint: exists("firebase-blueprint.json"),
    hasFirestoreIndexes: exists("firestore.indexes.json"),
    hasNetlifyToml: exists("netlify.toml"),
    hasGithubWorkflow: exists(".github/workflows"),
    hasEnvExample: exists(".env.example"),
    hasRobotsTxt: exists("public/robots.txt"),
  };
}

export function getInfrastructureOverview() {
  const sorted = [...metrics.latenciesMs].sort((a, b) => a - b);
  const mem = process.memoryUsage();
  const heapUsedMb = Number((mem.heapUsed / (1024 * 1024)).toFixed(2));
  const rssMb = Number((mem.rss / (1024 * 1024)).toFixed(2));
  const errorRatePct = metrics.totalRequests > 0
    ? Number(((metrics.totalErrors5xx / metrics.totalRequests) * 100).toFixed(2))
    : 0;
  const ledgers = inspectTmpLedgers();
  const deploymentFiles = inspectDeploymentFiles();

  const alerts: string[] = [];
  if (metrics.lastHourTimestamps.length > thresholds.apiRequestsPerHourWarn) {
    alerts.push(`API volume (${metrics.lastHourTimestamps.length}/hr) exceeded threshold (${thresholds.apiRequestsPerHourWarn}/hr).`);
  }
  if (errorRatePct > thresholds.errorRatePctWarn) {
    alerts.push(`5xx error rate (${errorRatePct}%) exceeded threshold (${thresholds.errorRatePctWarn}%).`);
  }
  if (heapUsedMb > thresholds.heapUsedMbWarn) {
    alerts.push(`Node heap usage (${heapUsedMb} MB) exceeded threshold (${thresholds.heapUsedMbWarn} MB).`);
  }
  if (ledgers.totalMb > thresholds.tmpLedgerMbWarn) {
    alerts.push(`Temporary ledger disk usage (${ledgers.totalMb} MB) exceeded threshold (${thresholds.tmpLedgerMbWarn} MB).`);
  }
  for (const c of circuits.values()) {
    if (c.state === "open") alerts.push(`Circuit breaker OPEN for "${c.service}" (${c.lastError || "upstream failure"}).`);
  }

  return {
    uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
    measuredSince: new Date(startedAtMs).toISOString(),
    nodeVersion: process.version,
    memory: { heapUsedMb, rssMb },
    requests: {
      total: metrics.totalRequests,
      lastHour: metrics.lastHourTimestamps.length,
      errors5xx: metrics.totalErrors5xx,
      client4xx: metrics.totalClient4xx,
      rateLimited429: metrics.totalRateLimited429,
      errorRatePct,
      latencyMs: {
        p50: percentile(sorted, 50),
        p95: percentile(sorted, 95),
        p99: percentile(sorted, 99),
        sampleSize: sorted.length,
      },
      gzipResponses: metrics.gzipResponses,
      bytesSavedByGzip: metrics.bytesSavedByGzip,
      byGroup: Array.from(metrics.byGroup.entries()).map(([group, stats]) => ({ group, ...stats })),
    },
    cachingPolicy: {
      publicAllowlist: Array.from(SAFE_PUBLIC_CACHE_PATHS),
      privateRule: "All /api/* routes not on publicAllowlist return Cache-Control: no-store, private, max-age=0.",
    },
    circuitBreakers: Array.from(circuits.values()),
    thresholds,
    activeAlerts: alerts,
    tmpLedgers: ledgers,
    deploymentReadiness: deploymentFiles,
    costMonitoring: {
      exactBillingConnected: false,
      note: "Exact billed USD amounts require cloud billing API credentials (Firebase/GCP, Netlify, Resend, Gemini). Live internal counters are shown without automatic plan upgrades.",
      estimatedItems: [
        { service: "Local API / Node.js", metric: `${metrics.totalRequests} requests served`, billingSource: "Live in-process counter" },
        { service: "Temp JSON Ledgers", metric: `${ledgers.count} files (${ledgers.totalMb} MB)`, billingSource: "Live disk stat (ephemeral — migrate to durable DB)" },
        { service: "Firebase Auth / Firestore / Storage", metric: "Console usage required", billingSource: "Unavailable without GCP Billing API" },
        { service: "Netlify Bandwidth / Builds", metric: deploymentFiles.hasNetlifyToml ? "netlify.toml found" : "netlify.toml missing", billingSource: "Unavailable without Netlify API" },
        { service: "Gemini AI / Email / Suppliers", metric: "Track via provider dashboards", billingSource: "Estimated / external dashboard only" },
      ],
    },
    databaseScalabilityChecklist: [
      { item: "Firestore composite indexes (firestore.indexes.json)", status: deploymentFiles.hasFirestoreIndexes ? "present" : "missing" },
      {
        item: `Server ledgers durable persistence (${getDurableBackendStatus().label})`,
        status: getDurableBackendStatus().configured ? "implemented" : "blocked_missing_service_account",
      },
      { item: "Order payment field hardening in firestore.rules (prepared locally, awaiting manual deploy)", status: "pending_manual_deploy" },
      { item: "Route-level code splitting & vendor manualChunks", status: "implemented" },
      { item: "API gzip compression & strict safe public cache allowlist", status: "implemented" },
    ],
  };
}
