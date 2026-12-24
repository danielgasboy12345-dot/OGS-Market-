import type { IncomingMessage, ServerResponse } from "node:http";

type ExpressBundleModule = typeof import("./_express.mjs");

let loadedBundle: ExpressBundleModule | null = null;
let loadError: string | null = null;
let durableInitPromise: Promise<void> | null = null;

function sendJsonError(
  res: ServerResponse,
  statusCode: number,
  code: string,
  reason: string,
): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  const body = JSON.stringify({
    verified: false,
    code,
    error: code,
    reason,
    message: reason,
  });
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
}

async function getExpressBundle(): Promise<ExpressBundleModule> {
  if (loadedBundle) return loadedBundle;
  if (loadError) {
    throw new Error(loadError);
  }
  try {
    const mod = await import("./_express.mjs");
    loadedBundle = mod;
    return mod;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Failed to load Express API bundle.";
    loadError = msg;
    console.error(`[vercel-api] Express bundle load failed: ${msg}`);
    throw err;
  }
}

async function ensureDurableHydrated(bundle: ExpressBundleModule): Promise<void> {
  const serviceAccountLoaded = bundle.isDurableFirestoreReady();
  const initError = bundle.getDurableInitError();
  if (process.env.NODE_ENV !== "production" && !process.env.VERCEL) {
    console.log("[admin-debug] vercel api handler", {
      serviceAccountLoaded,
      hasInitError: Boolean(initError),
    });
  }
  if (!serviceAccountLoaded) return;
  if (!durableInitPromise) {
    durableInitPromise = (async () => {
      const ping = await bundle.verifyDurableDatabaseAvailable();
      if (!ping.ok) {
        console.error(
          `[vercel-api] Durable ledger: BLOCKED — ${ping.reason}. Live payments refused.`,
        );
        return;
      }
      await bundle.hydrateAllDurableStores();
    })().catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : "unknown error";
      console.error(`[vercel-api] Durable hydration error: ${msg}`);
      durableInitPromise = null;
    });
  }
  await durableInitPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  let bundle: ExpressBundleModule;
  try {
    bundle = await getExpressBundle();
  } catch (err: unknown) {
    const rawReason =
      err instanceof Error ? err.message : "Serverless API bundle failed to initialize.";
    console.error(`[vercel-api] Bundle init failed: ${rawReason}`);
    const publicReason =
      process.env.NODE_ENV === "production" || process.env.VERCEL
        ? "Service initialization failed. Please try again later."
        : rawReason;
    return sendJsonError(res, 503, "FIREBASE_ADMIN_INIT_FAILED", publicReason);
  }

  try {
    await ensureDurableHydrated(bundle);
  } catch (err: unknown) {
    const reason =
      err instanceof Error ? err.message : "Durable store initialization failed.";
    console.error(`[vercel-api] Non-fatal durable hydration error: ${reason}`);
  }

  try {
    await new Promise<void>((resolve, reject) => {
      const onFinish = () => {
        res.off("close", onFinish);
        res.off("finish", onFinish);
        resolve();
      };
      res.once("finish", onFinish);
      res.once("close", onFinish);
      try {
        bundle.app(req as never, res as never, (err?: unknown) => {
          if (err) reject(err);
        });
      } catch (syncErr) {
        reject(syncErr);
      }
    });
    await bundle.flushPendingDurableWrites();
    return;
  } catch (err: unknown) {
    const rawReason = err instanceof Error ? err.message : "Unhandled API invocation error.";
    console.error(`[vercel-api] Unhandled request error: ${rawReason}`);
    const publicReason =
      process.env.NODE_ENV === "production" || process.env.VERCEL
        ? "An unexpected server error occurred. Please try again later."
        : rawReason;
    return sendJsonError(res, 500, "INTERNAL_SERVER_ERROR", publicReason);
  }
}
