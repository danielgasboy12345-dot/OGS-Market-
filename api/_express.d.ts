import type { Express } from "express";

declare module "./_express.mjs" {
  export const app: Express;
  export function flushPendingDurableWrites(): Promise<void>;
  export function hydrateAllDurableStores(): Promise<{ hydrated: number; keys?: string[] }>;
  export function isDurableFirestoreReady(): boolean;
  export function verifyDurableDatabaseAvailable(): Promise<{ ok: boolean; reason?: string }>;
  export function getDurableBackendStatus(): {
    configured: boolean;
    label: string;
    reason?: string;
    projectId?: string;
    databaseId?: string;
  };
  export function getDurableInitError(): string | null;
  export default app;
}
