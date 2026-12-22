# OGS Market — Controlled Payment Go-Live Test Plan (Flutterwave Only)

> **Safety Notice:** Live payment processing is **DISABLED** and locked to `TEST MODE` in `server/payments.ts`. **Do not execute any real-money transaction** until fresh Flutterwave credentials are verified, every pre-condition below passes, and the owner explicitly authorizes activation.

## Final Payment Gateway Policy
- **Flutterwave**: Sole active payment gateway for all new transactions — Nigeria (`NG` / `NGN`) and international markets (`USD`, `GBP`, `CAD`, `GHS`), strictly restricted to currencies confirmed in `FLW_VERIFIED_LIVE_CURRENCIES` for live mode.
- **Paystack, DPO Pay / Network International, Stripe & PayPal**: Permanently disabled for new checkout processing; existing historical records remain read-only.

---

## Phase 1 — Mandatory Pre-Conditions (Must All Pass Before Any Live Test)
1. **Durable Server Persistence**: Migrate `os.tmpdir()/ogs-market-payment-ledger-v1.json` (and related security/audit stores) to a durable database.
2. **Firebase Security Hardening**: Remove customer client-side write access to payment/fulfilment fields on `orders` (`firestore.rules` line 473) after moving order sync to server-side Admin IAM, then deploy updated rules/indexes/storage rules with explicit owner approval.
3. **Production HTTPS Domain**: Connect custom HTTPS domain (`CANONICAL_URL` and `APP_URL` set to `https://...`) and configure `ALLOWED_CORS_ORIGINS`.
4. **Server-Side Secrets Only**: Set keys exclusively in the backend host secret manager (never in chat, never committed to source control, and never prefix private keys with `VITE_`):
   - Flutterwave: `FLW_PUBLIC_KEY`, `FLW_SECRET_KEY`, `FLW_SECRET_HASH`, optional `FLW_ENCRYPTION_KEY`, `FLW_ENABLED_CURRENCIES`, `FLW_VERIFIED_LIVE_CURRENCIES`
   - Platform: `PAYMENT_MODE`, `FIREBASE_PROJECT_ID`, `SUPER_ADMIN_EMAIL`, `RESEND_API_KEY`
5. **Webhook URL Registered**:
   - Flutterwave Dashboard → `https://<api-domain>/api/payments/webhook/flutterwave` (matching `FLW_SECRET_HASH` sent in `verif-hash`)
6. **Sandbox API Verification Complete**:
   - Verify fresh `FLWPUBK_TEST` / `FLWSECK_TEST` Flutterwave sandbox connection, checkout across `NGN` and intended international currencies, webhook (`verif-hash` / `flutterwave-signature`), Verify API, and refund.
7. **Phase 30 Beta Gate Active**: Keep storefront in `restricted_beta` or `admin_only` mode throughout live testing so public customers cannot trigger charges prematurely.

---

## Phase 2 — Authorized Low-Value Live Payment Test
Perform these tests using an **owner-owned payment method** only after Phase 1 is complete and explicitly authorized:

1. Confirm Flutterwave merchant compliance, Nigeria `NGN` collection, international collection activation, and **each individual currency** (`NGN`, `USD`, `GBP`, `CAD`, `GHS`) enabled in your live Flutterwave Dashboard.
2. List **only** approved currencies in `FLW_VERIFIED_LIVE_CURRENCIES` (do not include unapproved currencies).
3. Switch backend secrets to live keys (`FLWPUBK-...`, `FLWSECK-...`) inside the backend secret manager only and confirm `FLW_SECRET_HASH` matches the live dashboard webhook hash.
4. Place one low-value live order for **each** approved currency using an authorized payment method.
5. Verify that attempting checkout with any unapproved currency or any retired gateway (`paystack`, `stripe`, `paypal`, `dpo`) is rejected server-side without silently switching currencies or gateways.

---

## Phase 3 — Independent Provider & Webhook Verification
For every test transaction:
1. **Provider Dashboard**: Confirm status is `Successful`, exact amount and currency match the order quote, and zero duplicate charges occurred.
2. **Server Verify API**: Call `POST /api/payments/verify` (or review the audit log for `PAYMENT_VERIFIED_FLW_API`) to confirm independent server-to-provider verification succeeded.
3. **Webhook Health**: In Super Admin → **Payment Go-Live Readiness Centre**, confirm:
   - `Valid` counter incremented by `1`.
   - `Rejected Invalid` remains `0` for real Flutterwave events.
   - Replaying the webhook increments `Duplicate Ignored` and does **not** re-trigger fulfilment.
4. **Fulfilment Check**: Confirm digital/subscription/physical fulfilment unlocked **exactly once** and order sync state is `synced`.
5. **Reconciliation Check**: Run **Reconcile Ledger** in Super Admin → Payments and verify `0` anomalies.

---

## Phase 4 — Settlement Confirmation
1. Confirm each tested currency (`NGN`, and any approved foreign currencies) settles according to your Flutterwave payout/domiciliary bank settings and bank receipt matches the Flutterwave payout report.
2. Only then set `FLW_SETTLEMENT_VERIFIED=true`.

---

## Phase 5 — Authorized Refund Verification
1. From Super Admin → Payments (fresh step-up PIN/MFA session required), issue a **partial refund** on a test transaction and verify provider confirmation, updated ledger balance, and `partially_refunded` status.
2. Issue the **remaining refund** so total status becomes `refunded`.
3. Confirm in the Flutterwave dashboard that the refund reference matches `providerRefundId`.
4. Confirm digital product delivery and subscription access linked to that order were automatically revoked on full refund.
5. Confirm attempting an additional refund on the fully refunded transaction is rejected (`400`).

---

## Phase 6 — Immediate Rollback Procedure
Execute immediately if any unexpected charge, currency mismatch, webhook failure, duplicate fulfilment, or unauthorized access occurs:
1. Switch Super Admin Launch Control to `admin_only` (or pause affected checkout via Command Centre Emergency Controls).
2. Disable Flutterwave via Super Admin → Payments.
3. Set `PAYMENT_MODE="test"` in the backend secret manager and remove/rotate live keys if compromise is suspected.
4. Inspect SHA-256 governance audit logs and payment audit logs to document affected `txRef` / `orderRef` values.
5. Refund any unintended customer charges via the Flutterwave dashboard / Super Admin refund console.
6. Re-verify in staging with `npx tsx scripts/qa-regression.ts` before requesting renewed owner authorization.
