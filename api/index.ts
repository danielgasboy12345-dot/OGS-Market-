import type { IncomingMessage, ServerResponse } from "node:http";
import { app } from "../server.ts";
import {
  hydrateAllDurableStores,
  isDurableFirestoreReady,
  verifyDurableDatabaseAvailable,
} from "../server/firebaseDurable.ts";

let durableInitPromise: Promise<void> | null = null;

async function ensureDurableHydrated(): Promise<void> {
  const serviceAccountLoaded = isDurableFirestoreReady();
  console.log("[admin-debug] vercel api handler", { serviceAccountLoaded });
  if (!serviceAccountLoaded) return;
  if (!durableInitPromise) {
    durableInitPromise = (async () => {
      const ping = await verifyDurableDatabaseAvailable();
      if (!ping.ok) {
        console.error(
          `[vercel-api] Durable ledger: BLOCKED — ${ping.reason}. Live payments refused.`,
        );
        return;
      }
      await hydrateAllDurableStores();
    })().catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : "unknown error";
      console.error(`[vercel-api] Durable hydration error: ${msg}`);
      durableInitPromise = null;
    });
  }
  await durableInitPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  await ensureDurableHydrated();
  return app(req, res);
}
