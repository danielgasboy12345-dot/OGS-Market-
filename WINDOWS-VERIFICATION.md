# OGS Market — Windows PowerShell Verification Guide (Phase 1I)

> **STOP — SAFETY FIRST**
> Every command in this guide is **local, read-only, or synthetic/emulator-only**.
> Do **NOT** run production Firebase backups, migrations, restores, `firebase deploy`, `vercel --prod`, live Flutterwave payments, or external cron activations without explicit owner approval.
> Never paste real API keys, service-account JSON, or passwords into chat or commit `.env*` files.

---

## 1. Open PowerShell & Go to the Project Folder

```powershell
Set-Location "C:\Users\DELL\Documents\OGS-Market-"
Get-Location
```

You should see `C:\Users\DELL\Documents\OGS-Market-`.

---

## 2. Check Node.js, npm.cmd, and Installed Packages

On Windows PowerShell, prefer **`npm.cmd`** and **`npx.cmd`** so script execution policies never block `npm.ps1`.

```powershell
node -v
npm.cmd -v
npm.cmd ci
```

If `package-lock.json` is not present (for example when using `bun.lock`), run:

```powershell
npm.cmd install
```

Expected: Node.js **v20+** (v22 recommended) and zero install errors.

---

## 3. Run Build, Clean & TypeScript Verification

```powershell
npm.cmd run clean
npm.cmd run lint
npm.cmd run build
npx.cmd eslint firestore.rules
```

- `clean` uses cross-platform Node `fs.rmSync` (safe on Windows PowerShell/CMD).
- `lint` runs `tsc --noEmit` (must finish with zero errors).
- `build` builds both the Vite frontend (`dist/`) and the Express serverless bundle (`api/_express.mjs`).
- `eslint firestore.rules` checks rule syntax and security lint rules locally (does **not** deploy).

---

## 4. Run Safe Local Regression Tests (Phases 1A–1I)

These scripts use synthetic data and an in-memory OCC Firestore simulator. They make **no** live Firebase writes and charge **no** real money.

```powershell
npx.cmd tsx scripts/test-phase1a-cost-privacy.ts
npx.cmd tsx scripts/test-phase1b-verification.ts
npx.cmd tsx scripts/test-phase1c-verification.ts
npx.cmd tsx scripts/test-hardened-backup-security.ts
npx.cmd tsx scripts/test-admin-security.ts
npx.cmd tsx scripts/test-verify-prod-env.ts
npx.cmd tsx scripts/test-phase1g-architecture.ts
npx.cmd tsx scripts/test-phase1h-persistence.ts
```

> **Note:** Phases 1B and 1C spawn `server.ts` directly via `process.execPath` and `node_modules/tsx/dist/cli.mjs` so they work natively on Windows without relying on POSIX `npx` shell wrappers.
> **Important:** `test-phase1g-architecture.ts` and `test-phase1h-persistence.ts` use an **in-memory transactional OCC simulator**, NOT the real JVM Firestore Emulator.

---

## 5. Run the Read-Only Environment Validator

Use this to check configuration safely without printing any secret value.

```powershell
# Check your current local shell environment (read-only)
npx.cmd tsx scripts/verify-prod-env.ts --target=local

# Check a pulled Preview env file stored under gitignored .tmp\
npx.cmd tsx scripts/verify-prod-env.ts --target=preview --env-file=.tmp\.env.preview.check

# Check a pulled Production env file stored under gitignored .tmp\
npx.cmd tsx scripts/verify-prod-env.ts --target=production --env-file=.tmp\.env.prod.check
```

Make sure `.tmp\` is never committed (it is already ignored in `.gitignore`). Delete temporary pulled `.env.*` files immediately after checking:

```powershell
Remove-Item ".tmp\.env.preview.check" -ErrorAction SilentlyContinue
Remove-Item ".tmp\.env.prod.check" -ErrorAction SilentlyContinue
```

---

## 6. Firebase Emulator Suite Prerequisites (Java Required)

The real JVM Firestore Emulator requires **Java (JDK 17+)**. The Linux AI Studio container does **not** have Java installed, so real emulator tests must be run on your Windows machine.

Check Java and Firebase CLI first:

```powershell
java -version
firebase.cmd --version
```

If `java -version` fails, install **Eclipse Temurin JDK 17 or 21** (or another JDK 17+), reopen PowerShell, and re-check `java -version`.

Then run the local emulator-only test suites (**zero production access**):

```powershell
firebase.cmd emulators:exec --only firestore "npx.cmd tsx scripts/test-firestore-emulator.ts"
firebase.cmd emulators:exec --only firestore "npx.cmd tsx scripts/test-backup-restore-emulator.ts"
firebase.cmd emulators:exec --only firestore "npx.cmd tsx scripts/test-migration-rehearsal-emulator.ts"
```

> **Windows NTFS note:** Linux `chmod 0700` is ignored by NTFS. Before creating any real local backup folder on Windows, restrict its permissions using `icacls`:
> ```powershell
> New-Item -ItemType Directory -Force -Path ".\backups" | Out-Null
> icacls ".\backups" /inheritance:r /grant:r "$($env:USERNAME):(OI)(CI)F"
> ```

---

## 7. Safe Backup Script Credential Verification (Read-Only)

This validates the `.env` / service-account JSON format and confirms `project_id` is **`ogs-market---live`** (three hyphens) **without** reading Firestore, writing backups, or printing secrets:

```powershell
npx.cmd tsx scripts/backup-firestore-encrypted.ts --verify-credentials-only --env-file=".tmp\.env.backup.check"
```

**Do NOT run** `--apply`, backup export, restore, or `migrate-private-costs.ts --apply` until the owner explicitly approves a maintenance window.

---

## 8. Flutterwave Test Mode Verification Checklist (Local / Test Only)

`PAYMENT_MODE` is currently **locked to `"test"`** in `server/payments.ts`. Use **Flutterwave Test Mode keys only** (`FLWPUBK_TEST-...` / `FLWSECK_TEST-...`) or synthetic payloads.

1. **Initialization**: Run `POST /api/payments/initialize` with a test item and confirm the response uses test mode and server-calculated totals (never trusts client total).
2. **Currency validation**: Confirm only `NGN`, `USD`, and `GBP` are accepted; unsupported currency codes return `400`.
3. **Webhook signature validation**:
   - Missing or wrong `verif-hash` / `flutterwave-signature` header must be rejected (`401`/`403`).
   - Exact match against `FLW_SECRET_HASH` must be accepted (note: backend reads **`FLW_SECRET_HASH`**, not `FLW_WEBHOOK_SECRET_HASH`).
4. **Duplicate webhook handling**: Re-send the exact same signed webhook event ID/txRef twice; confirm the second call is idempotently ignored with zero duplicate orders or entitlements.
5. **Payment settlement**: Verify `POST /api/payments/verify` confirms amount, currency, and `txRef` strictly server-side before marking paid.
6. **Failed payment recovery**: Simulate a failed payment webhook/status; verify stock reservation is released atomically once and the customer can retry cleanly.
7. **Refund authorization**:
   - Customer `POST /api/refunds` on another user's order must return `403`.
   - Amount above order total must return `400`.
   - Duplicate concurrent refund requests must allow strictly one (`409`).
   - Admin `POST /api/admin/refunds/:refundRef/transition` must reject unauthenticated/non-step-up requests and invalid state jumps (`409`).

---

## 9. How to Read Output Statuses

| Status | Meaning | Action |
|---|---|---|
| `PASS` | Check succeeded in this environment | No action needed |
| `FAIL` | Broken config, missing required var, wrong project ID, secret reuse, or failed test | Fix before moving forward |
| `WARN` | Safe for local/dev, but should be cleaned up or set before production | Review and resolve before go-live |
| `NOT VERIFIED` | Could not be checked here (e.g., live Firestore reachability, Java emulator, external cron) | Verify in the target environment after approval |
| `OPTIONAL_UNSET` | Feature-gated optional integration not configured | Leave empty unless you enable that feature |

---

## 10. Explicit Production Stop Conditions

**STOP immediately and get owner approval** before running any of the following:
- `firebase.cmd deploy --only firestore:rules` or `--only firestore:indexes`
- `vercel --prod`
- `backup-firestore-encrypted.ts` (without `--verify-credentials-only`) or `restore-firestore-backup.ts`
- `scripts/migrate-private-costs.ts --apply`
- Changing `PAYMENT_MODE` from `"test"` to `"live"` or adding live Flutterwave keys
- Enabling an external scheduler against `/api/cron/run`
- Upgrading Firebase Spark or Vercel plans
