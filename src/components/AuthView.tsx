import { useEffect, useMemo, useState } from 'react';
import {
  CURRENCIES,
  PHONE_COUNTRIES,
  normalizeAndValidateInternationalPhone,
} from '../data/catalog';
import { useStore } from '../context/StoreContext';
import type { CustomerGenderOption, CustomerReferralOption } from '../context/StoreContext';
import { MarketplaceHeader } from './MarketplaceHeader';

type AuthMode = 'signin' | 'signup';
type SignUpStep = 'details' | 'review';

function passwordScore(pw: string): number {
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (/[A-Z]/.test(pw)) score += 1;
  if (/[a-z]/.test(pw)) score += 1;
  if (/\d/.test(pw)) score += 1;
  if (/[^A-Za-z0-9]/.test(pw)) score += 1;
  return score;
}

export function AuthView() {
  const {
    navigate,
    user,
    currency,
    profilePhone,
    profileCountry,
    profileStateRegion,
    customerSecurity,
    customerFetch,
    refreshCustomerSecurity,
    registerCustomerSession,
    pendingGoogleLinkEmail,
    clearPendingGoogleLink,
    signedOutNotice,
    signInWithGoogle,
    registerWithEmail,
    signInWithEmail,
    sendPasswordReset,
    resendVerificationEmail,
    refreshAuthSession,
    signOutUser,
  } = useStore();

  const [mode, setMode] = useState<AuthMode>('signin');
  const [signUpStep, setSignUpStep] = useState<SignUpStep>('details');
  const [showSignedOutCard, setShowSignedOutCard] = useState(
    () => Boolean(signedOutNotice && !user),
  );

  // Sign-In state
  const [signInEmail, setSignInEmail] = useState('');
  const [signInPassword, setSignInPassword] = useState('');
  const [showSignInPass, setShowSignInPass] = useState(false);

  // Forgot Password state
  const [resetOpen, setResetOpen] = useState(false);
  const [resetEmail, setResetEmail] = useState('');
  const [resetSending, setResetSending] = useState(false);
  const [resetFeedback, setResetFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  // Lost Phone / Account Recovery modal
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [recoveryType, setRecoveryType] = useState<'lost_phone' | 'device_replacement' | 'compromise'>('lost_phone');
  const [recoveryNote, setRecoveryNote] = useState('');
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [recoveryFeedback, setRecoveryFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // Active-session Customer 4-Digit PIN unlock gate
  const [pinUnlockInput, setPinUnlockInput] = useState('');
  const [pinUnlockBusy, setPinUnlockBusy] = useState(false);
  const [pinUnlockError, setPinUnlockError] = useState<string | null>(null);

  // Second-Device replacement confirmation
  const [replaceBusy, setReplaceBusy] = useState(false);

  // Sign-Up state (Phase 10 full profile)
  const initialCountry =
    PHONE_COUNTRIES.find((c) => c.currencyCode === currency) || PHONE_COUNTRIES[0];
  const [fullName, setFullName] = useState('');
  const [signUpEmail, setSignUpEmail] = useState('');
  const [signUpPassword, setSignUpPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showSignUpPass, setShowSignUpPass] = useState(false);
  const [countryId, setCountryId] = useState<string>(initialCountry.id);
  const [countryOfResidence, setCountryOfResidence] = useState<string>(initialCountry.country);
  const [stateRegion, setStateRegion] = useState('');
  const [dialCode, setDialCode] = useState<string>(initialCountry.dialCode);
  const [phoneLocal, setPhoneLocal] = useState('');
  const [gender, setGender] = useState<CustomerGenderOption>('');
  const [referralSource, setReferralSource] = useState<CustomerReferralOption>('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);

  // General submission & verification state
  const [submitting, setSubmitting] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSuccess, setAuthSuccess] = useState<string | null>(null);
  const [verifBusy, setVerifBusy] = useState(false);

  useEffect(() => {
    if (signedOutNotice && !user) {
      setShowSignedOutCard(true);
    } else if (user) {
      setShowSignedOutCard(false);
    }
  }, [signedOutNotice, user]);

  useEffect(() => {
    if (pendingGoogleLinkEmail && !signInEmail) {
      setSignInEmail(pendingGoogleLinkEmail);
      setMode('signin');
    }
  }, [pendingGoogleLinkEmail, signInEmail]);

  const selectedCountryMeta = useMemo(
    () => PHONE_COUNTRIES.find((c) => c.id === countryId) || null,
    [countryId],
  );

  const livePhoneCheck = useMemo(() => {
    if (!phoneLocal.trim()) return null;
    return normalizeAndValidateInternationalPhone(
      dialCode,
      phoneLocal,
      countryId === 'CUSTOM' ? undefined : countryId,
    );
  }, [dialCode, phoneLocal, countryId]);

  const pwScore = passwordScore(signUpPassword);
  const pwStrengthLabel =
    signUpPassword.length === 0
      ? ''
      : pwScore <= 2
        ? 'Weak'
        : pwScore === 3
          ? 'Fair'
          : pwScore === 4
            ? 'Strong'
            : 'Very Strong';

  function handleCountrySelect(nextId: string) {
    setCountryId(nextId);
    const matched = PHONE_COUNTRIES.find((c) => c.id === nextId);
    if (matched) {
      setDialCode(matched.dialCode);
      setCountryOfResidence(matched.country);
    }
  }

  function handleDialCodeChange(value: string) {
    const cleaned = value.replace(/[^\d+]/g, '');
    const withPlus = cleaned.startsWith('+')
      ? `+${cleaned.slice(1).replace(/\+/g, '')}`
      : cleaned
        ? `+${cleaned.replace(/\+/g, '')}`
        : '+';
    setDialCode(withPlus.slice(0, 5));
    const matched = PHONE_COUNTRIES.find((c) => c.dialCode === withPlus);
    if (matched && (!selectedCountryMeta || selectedCountryMeta.dialCode !== withPlus)) {
      setCountryId(matched.id);
    } else if (!matched && withPlus.length > 1) {
      setCountryId('CUSTOM');
    }
  }

  async function handleGoogleAuth() {
    setAuthError(null);
    setAuthSuccess(null);
    setGoogleBusy(true);
    const res = await signInWithGoogle(true);
    setGoogleBusy(false);
    if (!res.ok) {
      if (res.error) setAuthError(res.error);
      return;
    }
    navigate('account');
  }

  async function handleEmailSignIn(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setAuthSuccess(null);

    if (!signInEmail.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(signInEmail.trim())) {
      setAuthError('Please enter a valid email address.');
      return;
    }
    if (!signInPassword) {
      setAuthError('Please enter your password.');
      return;
    }

    setSubmitting(true);
    const res = await signInWithEmail(signInEmail, signInPassword);
    setSubmitting(false);

    if (!res.ok) {
      setAuthError(res.error || 'Unable to sign in.');
      return;
    }
    navigate('account');
  }

  async function handlePasswordResetSubmit(e: React.FormEvent) {
    e.preventDefault();
    setResetFeedback(null);
    const targetEmail = (resetEmail || signInEmail).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
      setResetFeedback({ ok: false, text: 'Enter a valid email address to receive a reset link.' });
      return;
    }
    setResetSending(true);
    const res = await sendPasswordReset(targetEmail);
    setResetSending(false);
    if (res.ok) {
      setResetFeedback({
        ok: true,
        text:
          res.message ||
          'If an account exists for that email address, a password reset link has been sent. Check your inbox and spam folder.',
      });
    } else {
      setResetFeedback({
        ok: false,
        text: res.error || 'Unable to send password reset email.',
      });
    }
  }

  async function handleRecoverySubmit(e: React.FormEvent) {
    e.preventDefault();
    setRecoveryFeedback(null);
    setRecoveryBusy(true);
    try {
      const res = await fetch('/api/customer/auth/recovery-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OGSMarket' },
        body: JSON.stringify({
          type: recoveryType,
          email: (recoveryEmail || signInEmail).trim(),
          note: recoveryNote.trim(),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        referenceId?: string;
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        setRecoveryFeedback({ ok: false, text: body.error || 'Could not submit recovery request.' });
      } else {
        setRecoveryNote('');
        setRecoveryFeedback({
          ok: true,
          text: `${body.message || 'Recovery request logged.'} Reference: ${body.referenceId || 'Logged'}`,
        });
      }
    } catch {
      setRecoveryFeedback({ ok: false, text: 'Network error submitting recovery request.' });
    } finally {
      setRecoveryBusy(false);
    }
  }

  function handleValidateAndReview(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setAuthSuccess(null);

    const cleanName = fullName.trim();
    if (cleanName.length < 2) {
      setAuthError('Please enter your full name.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(signUpEmail.trim())) {
      setAuthError('Please enter a valid email address.');
      return;
    }
    if (signUpPassword.length < 8) {
      setAuthError('Password must be at least 8 characters long.');
      return;
    }
    if (pwScore < 3) {
      setAuthError('Use a stronger password combining uppercase letters, lowercase letters, and numbers.');
      return;
    }
    if (signUpPassword !== confirmPassword) {
      setAuthError('Passwords do not match. Please confirm your password.');
      return;
    }
    if (!countryOfResidence.trim()) {
      setAuthError('Please enter or select your country of residence.');
      return;
    }
    const phoneResult = normalizeAndValidateInternationalPhone(
      dialCode,
      phoneLocal,
      countryId === 'CUSTOM' ? undefined : countryId,
    );
    if (!phoneResult.valid) {
      setAuthError(phoneResult.error || 'Please enter a valid international phone number.');
      return;
    }
    if (!acceptedTerms) {
      setAuthError('Please accept the Terms of Service and Privacy Policy to continue.');
      return;
    }
    setSignUpStep('review');
  }

  async function handleConfirmRegistration() {
    setAuthError(null);
    setAuthSuccess(null);
    const phoneResult = normalizeAndValidateInternationalPhone(
      dialCode,
      phoneLocal,
      countryId === 'CUSTOM' ? undefined : countryId,
    );
    if (!phoneResult.valid) {
      setSignUpStep('details');
      setAuthError(phoneResult.error || 'Please enter a valid phone number.');
      return;
    }

    setSubmitting(true);
    const res = await registerWithEmail({
      fullName: fullName.trim(),
      email: signUpEmail,
      password: signUpPassword,
      countryCurrency: selectedCountryMeta?.currencyCode || currency,
      countryOfResidence: countryOfResidence.trim(),
      stateRegion: stateRegion.trim(),
      phoneE164: phoneResult.e164,
      gender,
      referralSource,
    });
    setSubmitting(false);

    if (!res.ok) {
      setAuthError(res.error || 'Unable to create your account.');
      return;
    }

    if (res.needsEmailVerification) {
      setAuthSuccess(
        'Your account was created and a verification email has been sent. Please verify your email address to sync your profile across devices. Your phone number remains unverified until SMS verification is enabled and completed.',
      );
    } else {
      navigate('account');
    }
  }

  async function handleReplaceDeviceConfirm() {
    setReplaceBusy(true);
    setAuthError(null);
    const res = await registerCustomerSession({ confirmReplaceDevice: true });
    setReplaceBusy(false);
    if (!res.ok) {
      setAuthError(res.error || 'Could not replace the previous device session.');
      return;
    }
    navigate('account');
  }

  async function handleCustomerPinUnlock(e: React.FormEvent) {
    e.preventDefault();
    setPinUnlockError(null);
    setPinUnlockBusy(true);
    try {
      const res = await customerFetch('/api/customer/auth/pin/verify', {
        method: 'POST',
        body: JSON.stringify({ pin: pinUnlockInput }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setPinUnlockError(body.error || 'Incorrect 4-digit PIN.');
        await refreshCustomerSecurity();
        return;
      }
      setPinUnlockInput('');
      await refreshCustomerSecurity();
      navigate('account');
    } finally {
      setPinUnlockBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col justify-between bg-light-surface-container-low">
      <MarketplaceHeader showSearch={false} />

      <main className="flex-1 flex items-center justify-center px-gutter-md py-gutter-xl">
        <div className="w-full max-w-lg rounded-xl border border-light-outline-variant bg-light-surface shadow-sm p-gutter-lg sm:p-gutter-xl">
          {/* Session Expired Notice */}
          {customerSecurity.sessionExpired && !user && (
            <div
              role="alert"
              className="mb-gutter-md rounded-lg border border-amber-400 bg-amber-50 text-amber-950 p-3 font-body text-body-sm"
            >
              Your previous session expired or was revoked for security reasons. Please sign in again to continue.
            </div>
          )}

          {/* Active Signed-In User View */}
          {user ? (
            <section className="space-y-gutter-md">
              <div className="text-center">
                <h1 className="font-headline text-headline-md text-light-on-surface">
                  Active OGS Market Session
                </h1>
                <p className="font-body text-body-md text-light-on-surface-variant mt-1">
                  Manage your orders, digital downloads, saved addresses, and active subscriptions.
                </p>
              </div>

              {customerSecurity.singleAccountWarning && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 text-amber-950 p-3 font-body text-body-sm">
                  {customerSecurity.singleAccountWarning}
                </div>
              )}

              {/* Second-Device Replacement Confirmation Gate */}
              {customerSecurity.otherDeviceConflict && (
                <div className="rounded-lg border border-light-primary bg-light-primary-container/30 p-gutter-md space-y-3">
                  <div className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-title-lg text-light-primary" aria-hidden="true">
                      devices
                    </span>
                    <div>
                      <p className="font-label text-label-md text-light-on-surface">
                        Active Session on Another Device
                      </p>
                      <p className="font-body text-body-sm text-light-on-surface-variant mt-0.5">
                        Your account is currently active on{' '}
                        <strong>{customerSecurity.otherDeviceConflict.label}</strong> (
                        {customerSecurity.otherDeviceConflict.userAgentSummary}, IP{' '}
                        {customerSecurity.otherDeviceConflict.ipMasked}). Confirm to sign out the previous device and continue on this device.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={replaceBusy}
                      onClick={handleReplaceDeviceConfirm}
                      className="px-4 py-2 rounded-md bg-light-primary text-light-on-primary font-label text-label-sm disabled:opacity-50"
                    >
                      {replaceBusy ? 'Switching Device...' : 'Use This Device & Sign Out Previous'}
                    </button>
                    <button
                      type="button"
                      onClick={() => signOutUser()}
                      className="px-4 py-2 rounded-md border border-light-outline-variant bg-light-surface text-light-on-surface font-label text-label-sm"
                    >
                      Cancel &amp; Sign Out
                    </button>
                  </div>
                </div>
              )}

              {/* Customer 4-Digit Security PIN Gate (when configured & not yet unlocked this session) */}
              {customerSecurity.sessionActive &&
                customerSecurity.pinConfigured &&
                !customerSecurity.pinVerified && (
                  <form
                    onSubmit={handleCustomerPinUnlock}
                    className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-md space-y-3"
                  >
                    <p className="font-label text-label-md text-light-on-surface">
                      Enter Your 4-Digit Customer Security PIN
                    </p>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      Unlock this session with your secondary PIN.
                    </p>
                    {pinUnlockError && (
                      <p className="font-body text-body-sm text-light-error">{pinUnlockError}</p>
                    )}
                    <div className="flex items-center gap-2">
                      <input
                        type="password"
                        inputMode="numeric"
                        maxLength={4}
                        required
                        value={pinUnlockInput}
                        onChange={(e) => setPinUnlockInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                        placeholder="••••"
                        className="w-28 rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 text-center tracking-[0.4em] font-label text-title-md"
                      />
                      <button
                        type="submit"
                        disabled={pinUnlockBusy}
                        className="px-4 py-2 rounded-md bg-light-primary text-light-on-primary font-label text-label-sm disabled:opacity-50"
                      >
                        {pinUnlockBusy ? 'Checking...' : 'Unlock'}
                      </button>
                    </div>
                  </form>
                )}

              <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant p-gutter-md space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-title text-title-md text-light-on-surface">
                    {user.displayName || 'OGS Customer'}
                  </span>
                  <span
                    className={`px-2.5 py-0.5 rounded-full font-label text-label-sm ${
                      user.emailVerified
                        ? 'bg-success-container text-on-success-container'
                        : 'bg-warning-container text-on-warning-container'
                    }`}
                  >
                    {user.emailVerified ? 'Email Verified' : 'Email Unverified'}
                  </span>
                </div>
                <p className="font-body text-body-sm text-light-on-surface-variant">{user.email}</p>
                {profilePhone && (
                  <p className="font-mono text-mono-sm text-light-on-surface-variant">
                    Phone: {profilePhone}{' '}
                    <span className="font-label text-label-sm">
                      ({customerSecurity.phoneVerified ? 'SMS Verified' : 'Unverified'})
                    </span>
                  </p>
                )}
                {(profileCountry || profileStateRegion) && (
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Location: {[profileStateRegion, profileCountry].filter(Boolean).join(', ')}
                  </p>
                )}
              </div>

              {!user.emailVerified && (
                <div className="rounded-lg border border-warning/40 bg-warning-container/40 p-gutter-md space-y-2">
                  <p className="font-body text-body-sm text-light-on-surface">
                    Please click the verification link sent to <strong>{user.email}</strong> to enable cross-device account sync.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={verifBusy}
                      onClick={async () => {
                        setVerifBusy(true);
                        await resendVerificationEmail();
                        setVerifBusy(false);
                      }}
                      className="px-3 py-1.5 rounded border border-light-primary bg-light-surface text-light-primary font-label text-label-sm hover:bg-light-surface-container cursor-pointer disabled:opacity-50"
                    >
                      Resend Verification Email
                    </button>
                    <button
                      type="button"
                      disabled={verifBusy}
                      onClick={async () => {
                        setVerifBusy(true);
                        await refreshAuthSession();
                        setVerifBusy(false);
                      }}
                      className="px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-light-primary-container cursor-pointer disabled:opacity-50"
                    >
                      I Verified My Email
                    </button>
                  </div>
                </div>
              )}

              {authSuccess && (
                <div className="rounded-lg border border-success/40 bg-success-container/40 p-3 font-body text-body-sm text-on-success-container">
                  {authSuccess}
                </div>
              )}

              {authError && (
                <div
                  role="alert"
                  className="rounded-lg border border-light-error bg-light-error-container text-light-on-error-container p-3 font-body text-body-sm"
                >
                  {authError}
                </div>
              )}

              <div className="flex flex-col gap-gutter-sm">
                <button
                  type="button"
                  onClick={() => navigate('account')}
                  className="w-full py-2.5 px-gutter-lg rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container transition-colors cursor-pointer"
                >
                  Open Customer Dashboard
                </button>
                <button
                  type="button"
                  onClick={() => navigate('home')}
                  className="w-full py-2.5 px-gutter-lg rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-label text-label-lg hover:bg-light-surface-container-low transition-colors cursor-pointer"
                >
                  Continue Shopping
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await signOutUser();
                    setShowSignedOutCard(true);
                  }}
                  className="w-full py-2.5 px-gutter-lg rounded border border-light-outline-variant bg-light-surface text-light-error font-label text-label-lg hover:bg-light-error-container/30 transition-colors cursor-pointer"
                >
                  Sign Out
                </button>
              </div>
            </section>
          ) : showSignedOutCard ? (
            /* Signed-Out Confirmation State */
            <section className="space-y-gutter-md text-center">
              <div className="w-14 h-14 mx-auto rounded-full bg-light-surface-container text-light-primary flex items-center justify-center">
                <span className="material-symbols-outlined text-headline-md" aria-hidden="true">
                  logout
                </span>
              </div>

              <div>
                <h1 className="font-headline text-headline-md text-light-on-surface">
                  You are signed out
                </h1>
                <p className="font-body text-body-md text-light-on-surface-variant mt-1 text-balance">
                  Your OGS Market session has ended safely. Saved orders and digital downloads remain protected in your account.
                </p>
              </div>

              <div className="rounded-md bg-light-surface-container-low border border-light-outline-variant p-gutter-md text-left space-y-1.5 font-body text-body-sm">
                <div className="flex justify-between">
                  <span className="text-light-on-surface-variant">Active Region</span>
                  <span className="font-semibold text-light-on-surface">
                    {CURRENCIES[currency].selectLabel}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-light-on-surface-variant">Session Status</span>
                  <span className="font-label text-label-sm text-success">Cleared</span>
                </div>
              </div>

              <div className="flex flex-col gap-gutter-sm pt-gutter-xs">
                <button
                  type="button"
                  onClick={() => {
                    setShowSignedOutCard(false);
                    setMode('signin');
                  }}
                  className="w-full py-2.5 px-gutter-lg rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container transition-colors cursor-pointer"
                >
                  Sign In Again
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowSignedOutCard(false);
                    setMode('signup');
                    setSignUpStep('details');
                  }}
                  className="w-full py-2.5 px-gutter-lg rounded border border-light-primary bg-light-surface text-light-primary font-label text-label-lg hover:bg-light-surface-container transition-colors cursor-pointer"
                >
                  Create a New Account
                </button>
                <button
                  type="button"
                  onClick={() => navigate('home')}
                  className="w-full py-2.5 px-gutter-lg rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-label text-label-lg hover:bg-light-surface-container-low transition-colors cursor-pointer"
                >
                  Browse OGS Market as Guest
                </button>
              </div>
            </section>
          ) : (
            /* Sign-In & Sign-Up Flow */
            <div className="space-y-gutter-md">
              {/* Two-Tab Mode Switcher */}
              <div
                role="tablist"
                aria-label="Customer authentication mode"
                className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-light-surface-container-low border border-light-outline-variant"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'signin'}
                  onClick={() => {
                    setMode('signin');
                    setAuthError(null);
                    setAuthSuccess(null);
                  }}
                  className={`py-2 px-3 rounded-md font-label text-label-md transition-colors cursor-pointer ${
                    mode === 'signin'
                      ? 'bg-light-surface text-light-primary shadow-sm'
                      : 'text-light-on-surface-variant hover:text-light-on-surface'
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'signup'}
                  onClick={() => {
                    setMode('signup');
                    setSignUpStep('details');
                    setAuthError(null);
                    setAuthSuccess(null);
                  }}
                  className={`py-2 px-3 rounded-md font-label text-label-md transition-colors cursor-pointer ${
                    mode === 'signup'
                      ? 'bg-light-surface text-light-primary shadow-sm'
                      : 'text-light-on-surface-variant hover:text-light-on-surface'
                  }`}
                >
                  Create Account
                </button>
              </div>

              {pendingGoogleLinkEmail && (
                <div className="rounded-lg border border-light-primary bg-light-primary-container/30 p-3 font-body text-body-sm flex items-start justify-between gap-2">
                  <span>
                    An account already exists for <strong>{pendingGoogleLinkEmail}</strong>. Sign in with your password below to safely link your Google account without creating a duplicate.
                  </span>
                  <button
                    type="button"
                    onClick={clearPendingGoogleLink}
                    className="font-label text-label-sm text-light-primary shrink-0"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {authError && (
                <div
                  role="alert"
                  className="rounded-lg border border-light-error bg-light-error-container text-light-on-error-container p-3 font-body text-body-sm"
                >
                  {authError}
                </div>
              )}

              {authSuccess && (
                <div className="rounded-lg border border-success/40 bg-success-container text-on-success-container p-3 font-body text-body-sm">
                  {authSuccess}
                </div>
              )}

              {mode === 'signin' ? (
                <section className="space-y-gutter-md">
                  <div className="text-center">
                    <h1 className="font-headline text-headline-md text-light-on-surface">
                      Sign in to OGS Market
                    </h1>
                    <p className="font-body text-body-sm text-light-on-surface-variant mt-1">
                      Track orders, download digital products, and manage active subscriptions.
                    </p>
                  </div>

                  <form onSubmit={handleEmailSignIn} className="space-y-3" noValidate>
                    <div>
                      <label
                        htmlFor="signin-email"
                        className="block font-label text-label-md text-light-on-surface mb-1"
                      >
                        Email Address
                      </label>
                      <input
                        id="signin-email"
                        type="email"
                        required
                        autoComplete="email"
                        value={signInEmail}
                        onChange={(e) => setSignInEmail(e.target.value)}
                        placeholder="you@domain.com"
                        className="w-full rounded-md border border-light-outline-variant bg-light-surface px-3 py-2.5 font-body text-body-md text-light-on-surface focus:border-light-primary focus:outline-none"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label
                          htmlFor="signin-password"
                          className="font-label text-label-md text-light-on-surface"
                        >
                          Password
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setResetEmail(signInEmail);
                            setResetFeedback(null);
                            setResetOpen((prev) => !prev);
                          }}
                          className="font-label text-label-sm text-light-primary hover:underline cursor-pointer"
                        >
                          {resetOpen ? 'Hide Password Reset' : 'Forgot password?'}
                        </button>
                      </div>
                      <div className="relative">
                        <input
                          id="signin-password"
                          type={showSignInPass ? 'text' : 'password'}
                          required
                          autoComplete="current-password"
                          value={signInPassword}
                          onChange={(e) => setSignInPassword(e.target.value)}
                          placeholder="Enter your password"
                          className="w-full rounded-md border border-light-outline-variant bg-light-surface pl-3 pr-10 py-2.5 font-body text-body-md text-light-on-surface focus:border-light-primary focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowSignInPass((v) => !v)}
                          aria-label={showSignInPass ? 'Hide password' : 'Show password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-light-on-surface-variant hover:text-light-primary cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                            {showSignInPass ? 'visibility_off' : 'visibility'}
                          </span>
                        </button>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={submitting || googleBusy}
                      className="w-full py-2.5 px-gutter-lg rounded-md bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {submitting ? 'Signing In...' : 'Sign In'}
                    </button>
                  </form>

                  {/* Non-Enumerating Password Recovery Panel */}
                  {resetOpen && (
                    <form
                      onSubmit={handlePasswordResetSubmit}
                      className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-3.5 space-y-2.5"
                    >
                      <p className="font-title text-title-sm text-light-on-surface">
                        Reset your password
                      </p>
                      <p className="font-body text-body-sm text-light-on-surface-variant">
                        Enter your email address. If an account is registered, we will send a password reset link. Check both your inbox and spam folder.
                      </p>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="email"
                          required
                          value={resetEmail}
                          onChange={(e) => setResetEmail(e.target.value)}
                          aria-label="Password reset email address"
                          placeholder="you@domain.com"
                          className="flex-1 rounded border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-sm focus:border-light-primary focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={resetSending}
                          className="px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          {resetSending ? 'Sending...' : 'Send Reset Link'}
                        </button>
                      </div>
                      {resetFeedback && (
                        <p
                          className={`font-body text-body-sm ${
                            resetFeedback.ok ? 'text-success' : 'text-light-error'
                          }`}
                        >
                          {resetFeedback.text}
                        </p>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setRecoveryEmail(resetEmail || signInEmail);
                          setRecoveryFeedback(null);
                          setRecoveryOpen(true);
                        }}
                        className="font-label text-label-sm text-light-primary hover:underline cursor-pointer"
                      >
                        Lost your phone or cannot access your email? Start Account Recovery
                      </button>
                    </form>
                  )}

                  <div className="relative flex items-center py-1">
                    <div className="flex-grow border-t border-light-outline-variant" />
                    <span className="mx-3 font-label text-label-sm text-light-on-surface-variant uppercase">
                      or continue with
                    </span>
                    <div className="flex-grow border-t border-light-outline-variant" />
                  </div>

                  <div className="space-y-2">
                    <button
                      type="button"
                      disabled={googleBusy || submitting}
                      onClick={handleGoogleAuth}
                      className="w-full inline-flex items-center justify-center gap-2 px-gutter-lg py-2.5 rounded-md border border-light-primary bg-light-surface text-light-primary hover:bg-light-surface-container transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                        login
                      </span>
                      <span className="font-label text-label-lg">
                        {googleBusy ? 'Connecting Google Account...' : 'Sign In with Google'}
                      </span>
                    </button>
                    <p className="font-body text-label-sm text-light-on-surface-variant text-center">
                      Google always asks which account to use. It shows Google accounts signed into this browser — select &ldquo;Use another account&rdquo; in Google&apos;s window to sign in with a different one.
                    </p>
                  </div>

                  <div className="pt-2 border-t border-light-outline-variant flex flex-wrap items-center justify-between gap-2 font-body text-body-sm text-light-on-surface-variant">
                    <button
                      type="button"
                      onClick={() => navigate('checkout')}
                      className="font-label text-label-md text-light-primary hover:underline cursor-pointer"
                    >
                      Guest Checkout
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMode('signup');
                        setSignUpStep('details');
                        setAuthError(null);
                      }}
                      className="font-label text-label-md text-light-primary hover:underline cursor-pointer"
                    >
                      New customer? Create Account
                    </button>
                  </div>
                </section>
              ) : signUpStep === 'review' ? (
                /* Step 2: Review & Edit Registration Information */
                <section className="space-y-gutter-md">
                  <div className="text-center">
                    <p className="font-label text-label-sm uppercase tracking-wider text-light-primary">
                      Step 2 of 2
                    </p>
                    <h1 className="font-headline text-headline-md text-light-on-surface">
                      Review Your Account Details
                    </h1>
                    <p className="font-body text-body-sm text-light-on-surface-variant mt-1">
                      Confirm everything looks right before creating your account.
                    </p>
                  </div>

                  <div className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-md space-y-2 text-body-sm font-body">
                    <div className="flex justify-between gap-3">
                      <span className="text-light-on-surface-variant">Full Name</span>
                      <span className="font-label text-light-on-surface text-right">{fullName.trim()}</span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-light-on-surface-variant">Email</span>
                      <span className="font-label text-light-on-surface text-right break-all">
                        {signUpEmail.trim().toLowerCase()}
                      </span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-light-on-surface-variant">Phone (SMS Pending)</span>
                      <span className="font-mono text-mono-sm text-light-on-surface text-right">
                        {livePhoneCheck?.valid ? livePhoneCheck.e164 : `${dialCode} ${phoneLocal}`}
                      </span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-light-on-surface-variant">Country</span>
                      <span className="font-label text-light-on-surface text-right">{countryOfResidence}</span>
                    </div>
                    {stateRegion.trim() && (
                      <div className="flex justify-between gap-3">
                        <span className="text-light-on-surface-variant">State / Province / Region</span>
                        <span className="font-label text-light-on-surface text-right">{stateRegion.trim()}</span>
                      </div>
                    )}
                    {gender && (
                      <div className="flex justify-between gap-3">
                        <span className="text-light-on-surface-variant">Gender (Optional)</span>
                        <span className="font-label text-light-on-surface text-right">{gender}</span>
                      </div>
                    )}
                    {referralSource && (
                      <div className="flex justify-between gap-3">
                        <span className="text-light-on-surface-variant">Heard About Us (Optional)</span>
                        <span className="font-label text-light-on-surface text-right">{referralSource}</span>
                      </div>
                    )}
                  </div>

                  <p className="font-body text-label-sm text-light-on-surface-variant">
                    After registration, we will send an email verification link. Your phone number is saved as unverified until SMS verification is configured and completed.
                  </p>

                  <div className="flex flex-col sm:flex-row gap-2">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setSignUpStep('details')}
                      className="flex-1 py-2.5 px-gutter-md rounded-md border border-light-outline-variant bg-light-surface text-light-on-surface font-label text-label-lg cursor-pointer"
                    >
                      Edit Details
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={handleConfirmRegistration}
                      className="flex-1 py-2.5 px-gutter-md rounded-md bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {submitting ? 'Creating Account...' : 'Confirm & Create Account'}
                    </button>
                  </div>
                </section>
              ) : (
                /* Step 1: Create Account Form */
                <section className="space-y-gutter-md">
                  <div className="text-center">
                    <p className="font-label text-label-sm uppercase tracking-wider text-light-primary">
                      Step 1 of 2
                    </p>
                    <h1 className="font-headline text-headline-md text-light-on-surface">
                      Create your OGS Market Account
                    </h1>
                    <p className="font-body text-body-sm text-light-on-surface-variant mt-1">
                      Shop worldwide with synced orders, saved addresses, and instant digital library access.
                    </p>
                  </div>

                  <form onSubmit={handleValidateAndReview} className="space-y-3" noValidate>
                    <div>
                      <label
                        htmlFor="signup-name"
                        className="block font-label text-label-md text-light-on-surface mb-1"
                      >
                        Full Name
                      </label>
                      <input
                        id="signup-name"
                        type="text"
                        required
                        autoComplete="name"
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="e.g. Chinedu Okafor"
                        className="w-full rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md text-light-on-surface focus:border-light-primary focus:outline-none"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="signup-email"
                        className="block font-label text-label-md text-light-on-surface mb-1"
                      >
                        Email Address
                      </label>
                      <input
                        id="signup-email"
                        type="email"
                        required
                        autoComplete="email"
                        value={signUpEmail}
                        onChange={(e) => setSignUpEmail(e.target.value)}
                        placeholder="you@domain.com"
                        className="w-full rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md text-light-on-surface focus:border-light-primary focus:outline-none"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="signup-password"
                          className="block font-label text-label-md text-light-on-surface mb-1"
                        >
                          Password
                        </label>
                        <div className="relative">
                          <input
                            id="signup-password"
                            type={showSignUpPass ? 'text' : 'password'}
                            required
                            minLength={8}
                            autoComplete="new-password"
                            value={signUpPassword}
                            onChange={(e) => setSignUpPassword(e.target.value)}
                            placeholder="At least 8 characters"
                            className="w-full rounded-md border border-light-outline-variant bg-light-surface pl-3 pr-9 py-2 font-body text-body-md text-light-on-surface focus:border-light-primary focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowSignUpPass((v) => !v)}
                            aria-label={showSignUpPass ? 'Hide password' : 'Show password'}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-light-on-surface-variant hover:text-light-primary cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                              {showSignUpPass ? 'visibility_off' : 'visibility'}
                            </span>
                          </button>
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor="signup-confirm"
                          className="block font-label text-label-md text-light-on-surface mb-1"
                        >
                          Confirm Password
                        </label>
                        <input
                          id="signup-confirm"
                          type={showSignUpPass ? 'text' : 'password'}
                          required
                          minLength={8}
                          autoComplete="new-password"
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          placeholder="Re-enter password"
                          className="w-full rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md text-light-on-surface focus:border-light-primary focus:outline-none"
                        />
                      </div>
                    </div>

                    {pwStrengthLabel && (
                      <div className="space-y-1">
                        <div className="h-1.5 w-full rounded-full bg-light-surface-container-high overflow-hidden">
                          <div
                            className={`h-full transition-all ${
                              pwScore <= 2
                                ? 'bg-red-500 w-1/3'
                                : pwScore === 3
                                  ? 'bg-amber-500 w-2/3'
                                  : 'bg-light-primary w-full'
                            }`}
                          />
                        </div>
                        <p className="font-label text-label-sm text-light-on-surface-variant">
                          Password strength: {pwStrengthLabel} (use uppercase, lowercase, and numbers)
                        </p>
                      </div>
                    )}

                    {/* Country of Residence + State/Province/Region */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="signup-country"
                          className="block font-label text-label-md text-light-on-surface mb-1"
                        >
                          Country of Residence
                        </label>
                        <select
                          id="signup-country"
                          value={countryId}
                          onChange={(e) => handleCountrySelect(e.target.value)}
                          className="w-full rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md text-light-on-surface focus:border-light-primary focus:outline-none cursor-pointer"
                        >
                          {PHONE_COUNTRIES.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.country} ({c.dialCode})
                            </option>
                          ))}
                          <option value="CUSTOM">Other Country</option>
                        </select>
                      </div>
                      <div>
                        <label
                          htmlFor="signup-region"
                          className="block font-label text-label-md text-light-on-surface mb-1"
                        >
                          State / Province / Region
                        </label>
                        <input
                          id="signup-region"
                          type="text"
                          value={stateRegion}
                          onChange={(e) => setStateRegion(e.target.value)}
                          placeholder="Where applicable (e.g. Lagos)"
                          className="w-full rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md text-light-on-surface focus:border-light-primary focus:outline-none"
                        />
                      </div>
                    </div>

                    {countryId === 'CUSTOM' && (
                      <div>
                        <label
                          htmlFor="signup-custom-country"
                          className="block font-label text-label-md text-light-on-surface mb-1"
                        >
                          Enter Your Country Name
                        </label>
                        <input
                          id="signup-custom-country"
                          type="text"
                          required
                          value={countryOfResidence}
                          onChange={(e) => setCountryOfResidence(e.target.value)}
                          placeholder="Country of residence"
                          className="w-full rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md text-light-on-surface focus:border-light-primary focus:outline-none"
                        />
                      </div>
                    )}

                    {/* Editable International Dialling Code + Phone Number */}
                    <div>
                      <label
                        htmlFor="signup-phone"
                        className="block font-label text-label-md text-light-on-surface mb-1"
                      >
                        Phone Number
                      </label>
                      <div className="flex gap-2">
                        <div className="w-24 shrink-0">
                          <label htmlFor="signup-dial-code" className="sr-only">
                            International dialling code
                          </label>
                          <input
                            id="signup-dial-code"
                            type="text"
                            inputMode="tel"
                            value={dialCode}
                            onChange={(e) => handleDialCodeChange(e.target.value)}
                            aria-label="International telephone dialling code"
                            placeholder="+234"
                            className="w-full rounded-md border border-light-outline-variant bg-light-surface-container-low px-2.5 py-2 font-mono text-mono-sm text-light-on-surface text-center focus:border-light-primary focus:outline-none"
                          />
                        </div>
                        <input
                          id="signup-phone"
                          type="tel"
                          required
                          autoComplete="tel-national"
                          value={phoneLocal}
                          onChange={(e) => setPhoneLocal(e.target.value)}
                          placeholder={
                            selectedCountryMeta
                              ? `e.g. ${selectedCountryMeta.exampleLocal}`
                              : 'Enter phone number'
                          }
                          className="flex-1 rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md text-light-on-surface focus:border-light-primary focus:outline-none"
                        />
                      </div>
                      {livePhoneCheck ? (
                        <p
                          className={`mt-1 font-body text-body-sm ${
                            livePhoneCheck.valid ? 'text-success' : 'text-light-error'
                          }`}
                        >
                          {livePhoneCheck.valid
                            ? `Formatted E.164: ${livePhoneCheck.e164} (SMS verification required before treating as verified)`
                            : livePhoneCheck.error}
                        </p>
                      ) : (
                        <p className="mt-1 font-body text-label-sm text-light-on-surface-variant">
                          Phone ownership is only marked verified once SMS verification is enabled and completed.
                        </p>
                      )}
                    </div>

                    {/* Optional Survey Fields (Clearly Labelled Optional) */}
                    <div className="pt-2 border-t border-light-outline-variant/60 grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="signup-gender"
                          className="block font-label text-label-md text-light-on-surface mb-1"
                        >
                          Gender <span className="text-light-on-surface-variant font-normal">(Optional)</span>
                        </label>
                        <select
                          id="signup-gender"
                          value={gender}
                          onChange={(e) => setGender(e.target.value as CustomerGenderOption)}
                          className="w-full rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md text-light-on-surface focus:border-light-primary focus:outline-none cursor-pointer"
                        >
                          <option value="">Select (optional)</option>
                          <option value="Male">Male</option>
                          <option value="Female">Female</option>
                          <option value="Prefer not to say">Prefer not to say</option>
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor="signup-referral"
                          className="block font-label text-label-md text-light-on-surface mb-1"
                        >
                          Where did you hear about us?{' '}
                          <span className="text-light-on-surface-variant font-normal">(Optional)</span>
                        </label>
                        <select
                          id="signup-referral"
                          value={referralSource}
                          onChange={(e) => setReferralSource(e.target.value as CustomerReferralOption)}
                          className="w-full rounded-md border border-light-outline-variant bg-light-surface px-3 py-2 font-body text-body-md text-light-on-surface focus:border-light-primary focus:outline-none cursor-pointer"
                        >
                          <option value="">Select (optional)</option>
                          <option value="Social media">Social media</option>
                          <option value="Friend or family">Friend or family</option>
                          <option value="Search engine">Search engine</option>
                          <option value="Advertisement">Advertisement</option>
                          <option value="Other">Other</option>
                        </select>
                      </div>
                    </div>

                    {/* Terms & Privacy Acceptance */}
                    <label className="flex items-start gap-2.5 pt-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={acceptedTerms}
                        onChange={(e) => setAcceptedTerms(e.target.checked)}
                        className="mt-1 rounded border-light-outline text-light-primary focus:ring-light-primary"
                      />
                      <span className="font-body text-body-sm text-light-on-surface-variant">
                        I agree to the{' '}
                        <button
                          type="button"
                          onClick={() => navigate('support')}
                          className="text-light-primary hover:underline font-medium cursor-pointer"
                        >
                          Terms of Service
                        </button>{' '}
                        and{' '}
                        <button
                          type="button"
                          onClick={() => navigate('support')}
                          className="text-light-primary hover:underline font-medium cursor-pointer"
                        >
                          Privacy Policy
                        </button>
                        .
                      </span>
                    </label>

                    <button
                      type="submit"
                      disabled={submitting || googleBusy}
                      className="w-full py-2.5 px-gutter-lg rounded-md bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container transition-colors cursor-pointer disabled:opacity-50"
                    >
                      Review Account Details
                    </button>
                  </form>

                  <div className="relative flex items-center py-1">
                    <div className="flex-grow border-t border-light-outline-variant" />
                    <span className="mx-3 font-label text-label-sm text-light-on-surface-variant uppercase">
                      or sign up with
                    </span>
                    <div className="flex-grow border-t border-light-outline-variant" />
                  </div>

                  <button
                    type="button"
                    disabled={googleBusy || submitting}
                    onClick={handleGoogleAuth}
                    className="w-full inline-flex items-center justify-center gap-2 px-gutter-lg py-2.5 rounded-md border border-light-primary bg-light-surface text-light-primary hover:bg-light-surface-container transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                      login
                    </span>
                    <span className="font-label text-label-lg">
                      {googleBusy ? 'Connecting Google Account...' : 'Continue with Google'}
                    </span>
                  </button>
                </section>
              )}
            </div>
          )}
        </div>
      </main>

      {/* Lost Phone / Account Recovery Modal */}
      {recoveryOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-gutter-md"
          onClick={() => setRecoveryOpen(false)}
        >
          <form
            onSubmit={handleRecoverySubmit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg space-y-gutter-md"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-headline text-headline-sm text-light-on-surface">
                Account Recovery
              </h2>
              <button
                type="button"
                onClick={() => setRecoveryOpen(false)}
                className="text-light-on-surface-variant hover:text-light-on-surface"
                aria-label="Close recovery dialog"
              >
                <span className="material-symbols-outlined" aria-hidden="true">close</span>
              </button>
            </div>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Tell us how you lost access. Never share your password or 4-digit PIN in this form.
            </p>
            <div className="space-y-3">
              <div>
                <label className="block font-label text-label-sm mb-1">Registered Email</label>
                <input
                  type="email"
                  required
                  value={recoveryEmail}
                  onChange={(e) => setRecoveryEmail(e.target.value)}
                  placeholder="you@domain.com"
                  className="w-full rounded border border-light-outline-variant px-3 py-2 text-body-sm"
                />
              </div>
              <div>
                <label className="block font-label text-label-sm mb-1">Issue Type</label>
                <select
                  value={recoveryType}
                  onChange={(e) =>
                    setRecoveryType(e.target.value as 'lost_phone' | 'device_replacement' | 'compromise')
                  }
                  className="w-full rounded border border-light-outline-variant px-3 py-2 text-body-sm"
                >
                  <option value="lost_phone">Lost or stolen phone number</option>
                  <option value="device_replacement">Cannot access previous trusted device</option>
                  <option value="compromise">Suspected unauthorised access</option>
                </select>
              </div>
              <div>
                <label className="block font-label text-label-sm mb-1">Details</label>
                <textarea
                  required
                  minLength={10}
                  rows={3}
                  value={recoveryNote}
                  onChange={(e) => setRecoveryNote(e.target.value)}
                  placeholder="Describe your recovery situation briefly..."
                  className="w-full rounded border border-light-outline-variant px-3 py-2 text-body-sm"
                />
              </div>
            </div>
            {recoveryFeedback && (
              <p
                className={`font-body text-body-sm ${
                  recoveryFeedback.ok ? 'text-success' : 'text-light-error'
                }`}
              >
                {recoveryFeedback.text}
              </p>
            )}
            <button
              type="submit"
              disabled={recoveryBusy}
              className="w-full py-2.5 rounded-md bg-light-primary text-light-on-primary font-label text-label-md disabled:opacity-50"
            >
              {recoveryBusy ? 'Submitting...' : 'Submit Recovery Request'}
            </button>
          </form>
        </div>
      )}

      {/* Clean Auth Footer */}
      <footer className="w-full max-w-[1360px] mx-auto px-gutter-md lg:px-gutter-xl py-gutter-md flex flex-wrap items-center justify-between gap-gutter-sm font-body text-body-sm text-light-on-surface-variant">
        <span>© 2026 OGS Market. Protected by encrypted Firebase sessions.</span>
        <div className="flex items-center gap-gutter-md">
          <button
            type="button"
            onClick={() => navigate('home')}
            className="hover:text-light-primary cursor-pointer"
          >
            Marketplace
          </button>
          <button
            type="button"
            onClick={() => navigate('support')}
            className="hover:text-light-primary cursor-pointer"
          >
            Customer Support
          </button>
          <button
            type="button"
            onClick={() => navigate('admin-login')}
            className="hover:text-light-primary cursor-pointer"
          >
            Admin Sign In
          </button>
        </div>
      </footer>
    </div>
  );
}
