# OGS Market — Phase 1E Encrypted Backup & Security Tools (Windows Guide)

This package contains the 8 Phase 1E TypeScript backup/security scripts, the updated root `.gitignore`, and this README.

- **Production Firebase project ID:** `ogs-market---live` (three hyphens, database `(default)`)
- **Billing plan:** Spark (free tier — 50,000 reads/day)
- **Windows execution status:** Code audited for Windows compatibility, but native Windows PowerShell execution is **NOT VERIFIED** until you run these checkpoints on your Windows machine.

## Included Files

1. `scripts/backup-crypto.ts` — Lossless Firestore typed codec + AES-256-GCM / scrypt (`N=32768`, `r=8`, `p=1`) encryption & hidden TTY passphrase prompts (min 16 chars, 24+ recommended).
2. `scripts/service-account-loader.ts` — Official `dotenv.parse()`-backed loader with structural fallback for multiline/escaped JSON and direct `--sa-file` support. Never logs credentials.
3. `scripts/backup-firestore-encrypted.ts` — Strictly **read-only** targeted backup for `/products` and `/subscriptionProducts`. Supports `--verify-credentials-only`, `--estimate-reads`, `--confirm-project=ogs-market---live`, and `--confirm-create-backup`.
4. `scripts/verify-firestore-backup.ts` — Offline integrity verifier (sidecar hash, AAD header, decryption, doc counts, duplicate ID check, SHA-256, typed decode).
5. `scripts/restore-firestore-backup.ts` — Dry-run by default; **hard-blocks** `ogs-market---live`. CLI allows isolated `demo-*` Firestore emulator restores only.
6. `scripts/encrypt-rollback-manifest.ts` — AES-256-GCM / scrypt encryption and verification for migration rollback manifests, with optional `--remove-plaintext-after-verify`.
7. `scripts/test-backup-restore-emulator.ts` — Local Firestore emulator round-trip test suite (`demo-ogs-market-backup-src` → `demo-ogs-market-restore-dst`).
8. `scripts/test-hardened-backup-security.ts` — Offline synthetic credential parsing, manifest encryption, and fail-closed CLI security test suite.
9. `.gitignore` — Adds 7 security exclusions (`backups/`, `*.ogsbackup.enc`, `*.ogsbackup.meta.json`, `*.backup.enc`, `*.manifest.enc`, `*service-account*.json`, `firebase-adminsdk-*.json`).

## Prerequisites (Windows)

Already listed in `package.json` on GitHub (`7b7ad67`):
- `dotenv`, `firebase-admin`, `tsx`, `typescript`

Run each checkpoint separately in PowerShell from `C:\Users\DELL\Documents\OGS-Market-`.

## Checkpoint 1: Verify Files & Local Offline Security Tests

No Firebase credentials or network access required.

```powershell
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

Set-Location "C:\Users\DELL\Documents\OGS-Market-"
npm run lint
if ($LASTEXITCODE -ne 0) { throw "TypeScript lint failed ($LASTEXITCODE)" }

npx.cmd tsx scripts/test-hardened-backup-security.ts
if ($LASTEXITCODE -ne 0) { throw "Hardened security tests failed ($LASTEXITCODE)" }
```

Expected: `ALL 8/8 HARDENED BACKUP SECURITY TESTS PASSED.`

## Checkpoint 2: Verify `.gitignore` Protects Sensitive Files

```powershell
git check-ignore -v ".tmp/backups/test.ogsbackup.enc" ".tmp/backups/test.ogsbackup.meta.json" "firebase-adminsdk-test.json" "my-service-account.json"
```

All four paths must print matching `.gitignore` rules.

## Checkpoint 3: Create & Lock Down Restricted Local Backup Directory (Before Any Credentials or Backup)

Replace `$BackupDir` only if you want a different local path. Use SID syntax (locale-independent on Windows).

```powershell
$BackupDir = "C:\Users\DELL\Documents\OGS-Market-\.tmp\backups"
New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null

$UserSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
# Disable inheritance and remove inherited ACEs, then grant Full Control only to Current User, SYSTEM, and Administrators
icacls.exe $BackupDir /inheritance:r
if ($LASTEXITCODE -ne 0) { throw "Failed to disable inheritance" }

icacls.exe $BackupDir /grant:r "*${UserSid}:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F"
if ($LASTEXITCODE -ne 0) { throw "Failed to apply restricted NTFS ACLs" }

# Inspect resulting ACLs manually — confirm NO Users, Authenticated Users, or Everyone entries remain
icacls.exe $BackupDir
```

## Checkpoint 4: Dry-Run Credential Validation (Zero Firestore Reads)

Place your downloaded service-account JSON or pulled `.env` file **inside** a restricted, gitignored folder (never in Git). Pass **either** `--sa-file=...` **or** `--env-file=...` (not both).

```powershell
npx.cmd tsx scripts/backup-firestore-encrypted.ts `
  --confirm-project=ogs-market---live `
  --sa-file="C:\path\to\restricted\service-account.json" `
  --out-dir=".tmp/backups" `
  --verify-credentials-only
if ($LASTEXITCODE -ne 0) { throw "Credential check failed ($LASTEXITCODE)" }
```

Expected: JSON output with `"mode": "verify_credentials"`, `"projectId": "ogs-market---live"`, `"estimatedDocumentReads": 0`.

## Checkpoint 5: Read-Only Read Count Estimate (~1 read per 1,000 docs)

```powershell
npx.cmd tsx scripts/backup-firestore-encrypted.ts `
  --confirm-project=ogs-market---live `
  --sa-file="C:\path\to\restricted\service-account.json" `
  --estimate-reads
if ($LASTEXITCODE -ne 0) { throw "Read estimate failed ($LASTEXITCODE)" }
```

Confirm `estimatedDocumentReads` fits comfortably inside your Spark daily quota (50,000 reads/day).

## Checkpoint 6: Run Read-Only Encrypted Backup (Only When You Explicitly Approve)

The script prompts you to type `CREATE BACKUP` and then asks for a hidden backup passphrase twice (minimum **16 characters**, **24+ strongly recommended**).

```powershell
npx.cmd tsx scripts/backup-firestore-encrypted.ts `
  --confirm-project=ogs-market---live `
  --sa-file="C:\path\to\restricted\service-account.json" `
  --out-dir=".tmp/backups"
if ($LASTEXITCODE -ne 0) { throw "Backup failed ($LASTEXITCODE)" }
```

## Checkpoint 7: Verify Backup Integrity Offline (Zero Network / Zero Writes)

```powershell
npx.cmd tsx scripts/verify-firestore-backup.ts `
  --file=".tmp/backups/<YOUR_BACKUP_FILE>.ogsbackup.enc" `
  --expect-project=ogs-market---live
if ($LASTEXITCODE -ne 0) { throw "Backup verification failed ($LASTEXITCODE)" }
```

## Optional: Encrypt Plaintext Rollback Manifests

```powershell
npx.cmd tsx scripts/encrypt-rollback-manifest.ts `
  --in=".tmp/<YOUR_MANIFEST>.json" `
  --remove-plaintext-after-verify
```

> **SSD / NTFS Note:** Overwriting a file on SSD/NTFS cannot guarantee physical flash erasure due to wear-leveling. Store sensitive backup folders on a BitLocker-encrypted drive.

## Disaster Recovery Scope (Separate Systems)

These encrypted backup files cover **Firestore document data only** for `/products` and `/subscriptionProducts`. The following require separate backups/source control:
- **Firebase Authentication users:** export separately via `firebase auth:export`.
- **Firestore Security Rules & Indexes:** keep `firestore.rules` and `firestore.indexes.json` versioned in Git.
- **Firebase Storage files:** back up separately if used.
- **Other Firestore collections:** not included unless explicitly targeted.
