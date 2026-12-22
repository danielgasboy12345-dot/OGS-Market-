import React, { useState } from 'react';

export type ReadinessStatusLabelView = 'READY' | 'BLOCKED' | 'PENDING' | 'NOT TESTED';

export interface CredentialConfigCheckView {
  envName: string;
  requiredForLive: boolean;
  configured: boolean;
  formatValid: boolean;
  status: ReadinessStatusLabelView;
  detail: string;
}

export interface MerchantVerificationChecklistItemView {
  id: string;
  label: string;
  status: ReadinessStatusLabelView;
  evidence: string;
  actionRequired: string;
}

export interface FirebaseDeploymentReadinessView {
  projectId: string;
  databaseId: string;
  status: ReadinessStatusLabelView;
  firestoreRulesOrderCreateLocked: boolean;
  firestoreRulesClientPaymentSyncOpen: boolean;
  storageRulesDefaultDeny: boolean;
  durableLedgerConfigured: boolean;
  durableLedgerLabel?: 'Durable ledger: READY' | 'Durable ledger: BLOCKED';
  storageReady?: boolean;
  autoDeployEnabled: boolean;
  pendingBlockers: string[];
  approvalCommands: string[];
}

export interface CurrencyEligibilityDetailView {
  currency: string;
  country: string;
  codeSupported: boolean;
  gatewayGenerallySupported: boolean;
  testEnabled: boolean;
  merchantAccountEnabled: boolean;
  liveVerified: boolean;
  settlementVerified: boolean;
  status: 'live_verified' | 'test_enabled_unverified' | 'blocked_unverified' | 'blocked_disabled' | 'not_applicable';
  note: string;
}

export interface GatewayMerchantReadinessView {
  id: 'flutterwave';
  name: string;
  role: string;
  eligibleCountries: string[];
  mode: string;
  readinessStatus: 'blocked_for_live' | 'ready_for_live';
  statusLabel?: ReadinessStatusLabelView;
  testAdapterEnabled: boolean;
  credentialState: string;
  credentialChecks?: CredentialConfigCheckView[];
  lastSuccessfulTestAt?: string | null;
  lastTestOutcome?: string | null;
  lastSandboxApiTestAt?: string | null;
  gates: {
    codeImplemented: boolean;
    credentialsConfigured: boolean;
    sandboxTested: boolean;
    harnessOnlyTested: boolean;
    merchantAccountVerified: boolean;
    currencyEnabled: boolean;
    livePaymentTested: boolean;
    settlementVerified: boolean;
  };
  merchantChecklist?: MerchantVerificationChecklistItemView[];
  currencies: CurrencyEligibilityDetailView[];
  webhookStatus: {
    header: string;
    endpointPath?: string;
    endpointUrl?: string | null;
    httpsConfigured?: boolean;
    statusLabel?: ReadinessStatusLabelView;
    secretConfigured: boolean;
    validProcessedCount: number;
    invalidRejectedCount: number;
    duplicateIgnoredCount: number;
    lastEventAt: string | null;
  };
  refundSupport: {
    supported: boolean;
    requiresProviderKey: boolean;
    liveVerified: boolean;
  };
  missingConfigNames: string[];
  outstandingVerificationRequirements: string[];
  settlementNotes: string;
}

export interface PaymentMerchantReadinessReportView {
  checkedAt: string;
  paymentMode: string;
  configuredPaymentModeEnv?: string;
  overallStatus: 'blocked_for_live' | 'ready_for_live';
  overallStatusLabel?: ReadinessStatusLabelView;
  livePaymentsAllowed: boolean;
  betaGateNote: string;
  liveBlockedReasons: string[];
  liveModeApproval?: {
    activeMode: string;
    canActivateLiveNow: boolean;
    requiresStepUpSuperAdmin: boolean;
    hardLockedInServer: boolean;
    lastBlockedAttemptAt: string | null;
    lastBlockedAttemptBy: string | null;
  };
  firebaseDeployment?: FirebaseDeploymentReadinessView;
  retiredGatewaysNote?: string;
  gateways: {
    flutterwave: GatewayMerchantReadinessView;
  };
}

function statusBadge(label: ReadinessStatusLabelView) {
  const classes =
    label === 'READY'
      ? 'bg-success-container text-on-success-container'
      : label === 'PENDING'
        ? 'bg-warning-container text-on-warning-container'
        : label === 'NOT TESTED'
          ? 'bg-light-surface-container-high text-light-on-surface-variant'
          : 'bg-light-error-container text-light-on-error-container';
  return (
    <span className={`px-2 py-0.5 rounded font-label text-label-sm whitespace-nowrap ${classes}`}>
      {label}
    </span>
  );
}

function credentialStateLabel(state: string): string {
  switch (state) {
    case 'test_key_configured':
      return 'Sandbox Key Format Present (Value Hidden)';
    case 'live_key_configured_blocked_in_test':
      return 'Live Key Format Detected (Blocked in Test Mode)';
    case 'placeholder':
      return 'Placeholder Value Only';
    case 'configured_unrecognized_prefix':
      return 'Configured (Unrecognized Key Prefix)';
    default:
      return 'Not Configured';
  }
}

function currencyStatusLabel(status: CurrencyEligibilityDetailView['status']): ReadinessStatusLabelView {
  if (status === 'live_verified') return 'READY';
  if (status === 'test_enabled_unverified') return 'PENDING';
  return 'BLOCKED';
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return 'Never recorded';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export const AdminPaymentReadinessPanel: React.FC<{
  readiness: PaymentMerchantReadinessReportView | null | undefined;
  adminFetch?: (url: string, init?: RequestInit) => Promise<Response>;
}> = ({ readiness, adminFetch }) => {
  const [ownerConfirmed, setOwnerConfirmed] = useState(false);
  const [checkingLiveGate, setCheckingLiveGate] = useState(false);
  const [liveGateFeedback, setLiveGateFeedback] = useState<{
    ok: boolean;
    message: string;
    blockers?: string[];
  } | null>(null);
  const [showTestPlan, setShowTestPlan] = useState(false);

  if (!readiness) return null;

  const gatewayList: GatewayMerchantReadinessView[] = [
    readiness.gateways.flutterwave,
  ];

  const overallLabel: ReadinessStatusLabelView =
    readiness.overallStatusLabel ||
    (readiness.overallStatus === 'ready_for_live' ? 'READY' : 'BLOCKED');

  const handleRequestLiveGateCheck = async () => {
    if (!adminFetch) return;
    setCheckingLiveGate(true);
    setLiveGateFeedback(null);
    try {
      const res = await adminFetch('/api/admin/payments/live-mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'live',
          ownerConfirmed,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        message?: string;
        error?: string;
        blockedReasons?: string[];
      };
      setLiveGateFeedback({
        ok: Boolean(res.ok && data.ok),
        message: data.message || data.error || `Server responded HTTP ${res.status}.`,
        blockers: Array.isArray(data.blockedReasons) ? data.blockedReasons : undefined,
      });
    } catch {
      setLiveGateFeedback({
        ok: false,
        message: 'Could not reach server live-mode gate endpoint. Test mode remains locked.',
      });
    } finally {
      setCheckingLiveGate(false);
    }
  };

  return (
    <section className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-headline text-title-lg text-light-on-surface">
            Payment Go-Live Readiness Centre
          </h3>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Super Admin-only readiness audit for Flutterwave (sole active payment gateway for Nigeria and international checkout). API secrets are never displayed or sent to the browser.{' '}
            {readiness.retiredGatewaysNote ||
              'Paystack, Stripe, PayPal, and DPO Pay / Network International remain permanently disabled for new charges (historical records read-only).'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="px-2.5 py-1 rounded border border-light-outline-variant font-mono text-mono-sm text-light-on-surface">
            ACTIVE: {readiness.paymentMode.toUpperCase()} MODE
          </span>
          {statusBadge(overallLabel)}
        </div>
      </div>

      {/* Mode & Server-Enforced Activation Safeguard */}
      <div className="p-3 rounded-md border border-warning bg-warning-container/40 font-body text-body-sm text-on-warning-container space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p>
            <strong>Live Payment Lock:</strong> {readiness.betaGateNote} Server env{' '}
            <span className="font-mono">PAYMENT_MODE</span>:{' '}
            <span className="font-mono font-semibold">
              {readiness.configuredPaymentModeEnv || 'unset (defaults to test)'}
            </span>
          </p>
          <span className="font-label text-label-sm">
            Last checked: {formatDate(readiness.checkedAt)}
          </span>
        </div>

        {readiness.liveBlockedReasons.length > 0 && (
          <ul className="list-disc pl-5 space-y-0.5">
            {readiness.liveBlockedReasons.map((reason, idx) => (
              <li key={idx}>{reason}</li>
            ))}
          </ul>
        )}

        {adminFetch && (
          <div className="pt-2 border-t border-warning/40 flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={ownerConfirmed}
                onChange={(e) => setOwnerConfirmed(e.target.checked)}
                className="rounded border-light-outline-variant"
              />
              <span>
                I understand live mode requires fresh Super Admin step-up verification and zero server-side blockers.
              </span>
            </label>
            <button
              type="button"
              disabled={!ownerConfirmed || checkingLiveGate}
              onClick={handleRequestLiveGateCheck}
              className="px-3 py-1.5 rounded border border-light-outline-variant bg-light-surface text-light-on-surface hover:border-light-primary font-label text-label-sm cursor-pointer disabled:opacity-50"
            >
              {checkingLiveGate ? 'Verifying Server Gates...' : 'Verify Live-Mode Activation Gate'}
            </button>
          </div>
        )}

        {liveGateFeedback && (
          <div
            className={`p-2 rounded border ${
              liveGateFeedback.ok
                ? 'border-success bg-success-container/60 text-on-success-container'
                : 'border-light-error bg-light-error-container/70 text-light-on-error-container'
            }`}
          >
            <p className="font-semibold">{liveGateFeedback.message}</p>
            {readiness.liveModeApproval?.lastBlockedAttemptAt && (
              <p className="text-label-sm opacity-90 mt-0.5">
                Last blocked attempt: {formatDate(readiness.liveModeApproval.lastBlockedAttemptAt)}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Per-Gateway Readiness Card (Flutterwave Only) */}
      <div className="grid grid-cols-1 gap-gutter-md">
        {gatewayList.map((gw) => (
          <article
            key={gw.id}
            className="rounded-md border border-light-outline-variant bg-light-surface-container-low p-gutter-md space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-light-outline-variant pb-2">
              <div>
                <h4 className="font-title text-title-md text-light-on-surface">{gw.name}</h4>
                <p className="font-body text-body-sm text-light-on-surface-variant">{gw.role}</p>
              </div>
              {statusBadge(gw.statusLabel || (gw.readinessStatus === 'ready_for_live' ? 'READY' : 'BLOCKED'))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-body text-body-sm">
              <div>
                <span className="text-light-on-surface-variant block">Eligible Countries</span>
                <span className="font-label text-light-on-surface">{gw.eligibleCountries.join(', ')}</span>
              </div>
              <div>
                <span className="text-light-on-surface-variant block">Secret Key State</span>
                <span className="font-label text-light-on-surface">{credentialStateLabel(gw.credentialState)}</span>
              </div>
              <div>
                <span className="text-light-on-surface-variant block">Last Successful Test Date</span>
                <span className="font-label text-light-on-surface">
                  {formatDate(gw.lastSuccessfulTestAt)}
                  {gw.lastTestOutcome ? ` (${gw.lastTestOutcome})` : ''}
                </span>
              </div>
              <div>
                <span className="text-light-on-surface-variant block">Last Live Sandbox API Test</span>
                <span className="font-label text-light-on-surface">
                  {gw.lastSandboxApiTestAt ? formatDate(gw.lastSandboxApiTestAt) : 'Not tested against provider API'}
                </span>
              </div>
            </div>

            {/* Credential Configuration Status (Never shows secret values) */}
            {gw.credentialChecks && gw.credentialChecks.length > 0 && (
              <div className="space-y-1.5 border-t border-light-outline-variant pt-2 font-body text-body-sm">
                <p className="font-label text-label-sm text-light-on-surface">
                  Server Credential Configuration (No Values Exposed)
                </p>
                <div className="space-y-1">
                  {gw.credentialChecks.map((check) => (
                    <div
                      key={check.envName}
                      className="flex flex-wrap items-start justify-between gap-2 py-1 border-b border-light-outline-variant/40 last:border-b-0"
                    >
                      <div className="min-w-0 flex-1">
                        <span className="font-mono text-mono-sm text-light-on-surface block">
                          {check.envName}
                        </span>
                        <span className="text-light-on-surface-variant text-label-sm block">
                          {check.detail}
                        </span>
                      </div>
                      {statusBadge(check.status)}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Dedicated Merchant Verification Checklist */}
            {gw.merchantChecklist && gw.merchantChecklist.length > 0 && (
              <div className="space-y-1.5 border-t border-light-outline-variant pt-2 font-body text-body-sm">
                <p className="font-label text-label-sm text-light-on-surface">
                  {gw.name} Merchant Verification Checklist
                </p>
                <div className="space-y-1.5">
                  {gw.merchantChecklist.map((item) => (
                    <div
                      key={item.id}
                      className="rounded border border-light-outline-variant/60 bg-light-surface p-2 space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-label text-light-on-surface">{item.label}</span>
                        {statusBadge(item.status)}
                      </div>
                      <p className="text-light-on-surface-variant text-label-sm">{item.evidence}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Webhook Configuration Status */}
            <div className="border-t border-light-outline-variant pt-2 space-y-1 font-body text-body-sm">
              <div className="flex items-center justify-between gap-2">
                <p className="font-label text-label-sm text-light-on-surface">Webhook Configuration Status</p>
                {statusBadge(
                  gw.webhookStatus.statusLabel || (gw.webhookStatus.secretConfigured ? 'PENDING' : 'BLOCKED'),
                )}
              </div>
              <p className="font-mono text-mono-sm text-light-primary">{gw.webhookStatus.header}</p>
              <p className="font-mono text-mono-sm text-light-on-surface">
                {gw.webhookStatus.endpointUrl || `HTTPS domain pending → ${gw.webhookStatus.endpointPath || `/api/payments/webhook/${gw.id}`}`}
              </p>
              <p className="text-light-on-surface-variant">
                Valid: {gw.webhookStatus.validProcessedCount} • Rejected Invalid: {gw.webhookStatus.invalidRejectedCount} • Duplicate Ignored: {gw.webhookStatus.duplicateIgnoredCount}
              </p>
            </div>

            {/* Outstanding Requirements */}
            <div className="border-t border-light-outline-variant pt-2 space-y-1 font-body text-body-sm">
              <p className="font-label text-label-sm text-light-on-surface">Outstanding Requirements</p>
              {gw.outstandingVerificationRequirements.length === 0 ? (
                <p className="text-success">All listed verification requirements are complete.</p>
              ) : (
                <ul className="list-disc pl-5 text-light-on-surface-variant space-y-0.5">
                  {gw.outstandingVerificationRequirements.map((req, idx) => (
                    <li key={idx}>{req}</li>
                  ))}
                </ul>
              )}
            </div>
          </article>
        ))}
      </div>

      {/* Currency Eligibility Matrix */}
      <div className="border-t border-light-outline-variant pt-gutter-md space-y-2">
        <h4 className="font-headline text-title-md text-light-on-surface">
          Approved Currency Eligibility Matrix
        </h4>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse font-body text-body-sm">
            <thead>
              <tr className="border-b border-light-outline-variant text-light-on-surface-variant font-label text-label-sm">
                <th className="py-2 pr-3">Gateway</th>
                <th className="py-2 pr-3">Currency / Country</th>
                <th className="py-2 pr-3">Test Mode</th>
                <th className="py-2 pr-3">Merchant Approved</th>
                <th className="py-2 pr-3">Settlement</th>
                <th className="py-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {gatewayList.flatMap((gw) =>
                gw.currencies.map((row) => (
                  <tr
                    key={`${gw.id}-${row.currency}`}
                    className="border-b border-light-outline-variant/60 align-top"
                  >
                    <td className="py-2 pr-3 font-label text-light-on-surface">{gw.name}</td>
                    <td className="py-2 pr-3">
                      <span className="font-mono font-semibold text-light-on-surface">{row.currency}</span>{' '}
                      <span className="text-light-on-surface-variant">({row.country})</span>
                    </td>
                    <td className="py-2 pr-3">{row.testEnabled ? 'Enabled' : 'Disabled'}</td>
                    <td className="py-2 pr-3">{row.merchantAccountEnabled ? 'Verified' : 'Unverified'}</td>
                    <td className="py-2 pr-3">{row.settlementVerified ? 'Verified' : 'Unverified'}</td>
                    <td className="py-2">{statusBadge(currencyStatusLabel(row.status))}</td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Firebase & Deployment Readiness */}
      {readiness.firebaseDeployment && (
        <div className="border-t border-light-outline-variant pt-gutter-md space-y-2 font-body text-body-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-headline text-title-md text-light-on-surface">
              Firebase &amp; Deployment Readiness (No Auto-Deploy)
            </h4>
            {statusBadge(readiness.firebaseDeployment.status)}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <div className="rounded border border-light-outline-variant bg-light-surface-container-low p-2.5">
              <span className="text-light-on-surface-variant block">Project / Database</span>
              <span className="font-mono text-mono-sm text-light-on-surface block break-all">
                {readiness.firebaseDeployment.projectId}
              </span>
              <span className="font-mono text-label-sm text-light-on-surface-variant block break-all">
                {readiness.firebaseDeployment.databaseId}
              </span>
            </div>
            <div className="rounded border border-light-outline-variant bg-light-surface-container-low p-2.5 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span>Order Create Locked (Flutterwave Only)</span>
                {statusBadge(readiness.firebaseDeployment.firestoreRulesOrderCreateLocked ? 'READY' : 'BLOCKED')}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span>Storage Default-Deny Rules</span>
                {statusBadge(readiness.firebaseDeployment.storageRulesDefaultDeny ? 'READY' : 'BLOCKED')}
              </div>
            </div>
            <div className="rounded border border-light-outline-variant bg-light-surface-container-low p-2.5 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span>Client Order Sync Locked</span>
                {statusBadge(readiness.firebaseDeployment.firestoreRulesClientPaymentSyncOpen ? 'BLOCKED' : 'READY')}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span
                  className={
                    readiness.firebaseDeployment.durableLedgerConfigured
                      ? 'font-semibold text-status-success'
                      : 'font-semibold text-status-error'
                  }
                >
                  {readiness.firebaseDeployment.durableLedgerLabel ||
                    (readiness.firebaseDeployment.durableLedgerConfigured
                      ? 'Durable ledger: READY'
                      : 'Durable ledger: BLOCKED')}
                </span>
                {statusBadge(readiness.firebaseDeployment.durableLedgerConfigured ? 'READY' : 'BLOCKED')}
              </div>
            </div>
          </div>
          <ul className="list-disc pl-5 text-light-on-surface-variant space-y-0.5">
            {readiness.firebaseDeployment.pendingBlockers.map((b, idx) => (
              <li key={idx}>{b}</li>
            ))}
          </ul>
          <div className="rounded border border-light-outline-variant bg-light-surface-container-low p-2.5 space-y-1">
            <p className="font-label text-label-sm text-light-on-surface">
              Owner-Approval Deployment Commands (Not Executed Automatically)
            </p>
            <pre className="font-mono text-mono-sm text-light-primary overflow-x-auto whitespace-pre-wrap">
              {readiness.firebaseDeployment.approvalCommands.join('\n')}
            </pre>
          </div>
        </div>
      )}

      {/* Controlled Go-Live Test Plan Quick Reference */}
      <div className="border-t border-light-outline-variant pt-gutter-md space-y-2 font-body text-body-sm">
        <button
          type="button"
          onClick={() => setShowTestPlan((prev) => !prev)}
          className="font-label text-label-sm text-light-primary hover:underline cursor-pointer"
        >
          {showTestPlan ? 'Hide Controlled Go-Live Test Plan' : 'View Controlled Go-Live Test Plan (No Real Charges Run)'}
        </button>
        {showTestPlan && (
          <ol className="list-decimal pl-5 space-y-1 text-light-on-surface-variant rounded-md border border-light-outline-variant bg-light-surface-container-low p-3">
            <li>
              <strong>Complete Pre-Conditions:</strong> Merchant KYC verified, fresh Flutterwave credentials configured in backend host only (<span className="font-mono">FLW_PUBLIC_KEY</span>, <span className="font-mono">FLW_SECRET_KEY</span>, <span className="font-mono">FLW_SECRET_HASH</span>, optional <span className="font-mono">FLW_ENCRYPTION_KEY</span>), HTTPS webhook URL registered, durable payment ledger migrated, and hardened <span className="font-mono">firestore.rules</span> deployed with owner approval.
            </li>
            <li>
              <strong>Sandbox API Verification First:</strong> Run live Flutterwave sandbox (<span className="font-mono">FLWPUBK_TEST</span> / <span className="font-mono">FLWSECK_TEST</span>) connection test, checkout initialization, <span className="font-mono">verif-hash</span> webhook delivery, Verify API confirmation, and refund checks in staging.
            </li>
            <li>
              <strong>Low-Value Live Test (Authorized Only):</strong> With beta gate still active and owner approval recorded, execute one low-value order per approved currency in <span className="font-mono">FLW_VERIFIED_LIVE_CURRENCIES</span> (subset of <span className="font-mono">NGN</span>, <span className="font-mono">USD</span>, <span className="font-mono">GBP</span>) via Flutterwave.
            </li>
            <li>
              <strong>Independent Verification &amp; Webhook Check:</strong> Confirm payment status in both the Flutterwave dashboard and server Verify API logs, verify valid signature &amp; duplicate webhook suppression, and confirm fulfilment unlocked exactly once.
            </li>
            <li>
              <strong>Settlement &amp; Refund Validation:</strong> Confirm payout arrives in the verified settlement bank account (NGN / domiciliary), then test an authorized refund and verify digital/subscription access revokes automatically on full refund.
            </li>
            <li>
              <strong>Immediate Rollback Procedure:</strong> On any mismatch, webhook error, or unexpected charge, pause checkout via Super Admin Launch Control (<span className="font-mono">admin_only</span>), disable Flutterwave, and revert <span className="font-mono">PAYMENT_MODE=test</span>.
            </li>
          </ol>
        )}
      </div>
    </section>
  );
};
