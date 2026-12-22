// Browser WebAuthn Passkey helper utilities (handles base64url & iframe restrictions cleanly)

function b64UrlToUint8(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const binary = atob(b64 + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bufferToB64Url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function isWebAuthnSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.PublicKeyCredential !== 'undefined' && Boolean(navigator.credentials);
}

export interface PasskeyCreatePayload {
  credentialId: string;
  clientDataJSON: string;
  spkiPublicKeyBase64Url: string;
  algorithm: number;
  transports?: string[];
}

export async function createBrowserPasskey(serverOptions: {
  challenge: string;
  rp: { name: string; id: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: { type: 'public-key'; alg: number }[];
  timeout?: number;
  authenticatorSelection?: AuthenticatorSelectionCriteria;
  excludeCredentials?: { type: 'public-key'; id: string }[];
}): Promise<PasskeyCreatePayload> {
  if (!isWebAuthnSupported()) {
    throw new Error('Passkeys are not supported in this browser or context.');
  }

  const publicKey: PublicKeyCredentialCreationOptions = {
    challenge: b64UrlToUint8(serverOptions.challenge) as BufferSource,
    rp: serverOptions.rp,
    user: {
      id: b64UrlToUint8(serverOptions.user.id) as BufferSource,
      name: serverOptions.user.name,
      displayName: serverOptions.user.displayName,
    },
    pubKeyCredParams: serverOptions.pubKeyCredParams,
    timeout: serverOptions.timeout || 60000,
    authenticatorSelection: serverOptions.authenticatorSelection,
    excludeCredentials: (serverOptions.excludeCredentials || []).map((c) => ({
      type: 'public-key',
      id: b64UrlToUint8(c.id) as BufferSource,
    })),
  };

  let cred: Credential | null;
  try {
    cred = await navigator.credentials.create({ publicKey });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Passkey creation cancelled.';
    if (/feature is not enabled|not allowed|iframe|permissions/i.test(msg)) {
      throw new Error('Browser blocked Passkey creation inside this preview iframe. Use Authenticator App (TOTP) here, or open the app in a top-level browser tab to register a Passkey.');
    }
    throw new Error(msg);
  }

  if (!cred || cred.type !== 'public-key') {
    throw new Error('No passkey credential returned.');
  }

  const pkCred = cred as PublicKeyCredential;
  const att = pkCred.response as AuthenticatorAttestationResponse;
  if (typeof att.getPublicKey !== 'function') {
    throw new Error('This browser cannot export the public key format required for passkey verification. Please use Authenticator App (TOTP) instead.');
  }
  const spki = att.getPublicKey();
  if (!spki) {
    throw new Error('Passkey public key could not be read.');
  }

  return {
    credentialId: bufferToB64Url(pkCred.rawId),
    clientDataJSON: bufferToB64Url(att.clientDataJSON),
    spkiPublicKeyBase64Url: bufferToB64Url(spki),
    algorithm: typeof att.getPublicKeyAlgorithm === 'function' ? att.getPublicKeyAlgorithm() : -7,
    transports: typeof att.getTransports === 'function' ? att.getTransports() : undefined,
  };
}

export interface PasskeyAssertionPayload {
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

export async function getBrowserPasskeyAssertion(serverOptions: {
  challenge: string;
  rpId: string;
  timeout?: number;
  userVerification?: UserVerificationRequirement;
  allowCredentials?: { type: 'public-key'; id: string; transports?: AuthenticatorTransport[] }[];
}): Promise<PasskeyAssertionPayload> {
  if (!isWebAuthnSupported()) {
    throw new Error('Passkeys are not supported in this browser or context.');
  }

  const publicKey: PublicKeyCredentialRequestOptions = {
    challenge: b64UrlToUint8(serverOptions.challenge) as BufferSource,
    rpId: serverOptions.rpId,
    timeout: serverOptions.timeout || 60000,
    userVerification: serverOptions.userVerification || 'preferred',
    allowCredentials: (serverOptions.allowCredentials || []).map((c) => ({
      type: 'public-key',
      id: b64UrlToUint8(c.id) as BufferSource,
      transports: c.transports,
    })),
  };

  let cred: Credential | null;
  try {
    cred = await navigator.credentials.get({ publicKey });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Passkey verification cancelled.';
    if (/feature is not enabled|not allowed|iframe|permissions/i.test(msg)) {
      throw new Error('Browser blocked Passkey prompt inside this preview iframe. Use your Authenticator App code or recovery code instead.');
    }
    throw new Error(msg);
  }

  if (!cred || cred.type !== 'public-key') {
    throw new Error('No passkey assertion returned.');
  }

  const pkCred = cred as PublicKeyCredential;
  const assertion = pkCred.response as AuthenticatorAssertionResponse;

  return {
    credentialId: bufferToB64Url(pkCred.rawId),
    clientDataJSON: bufferToB64Url(assertion.clientDataJSON),
    authenticatorData: bufferToB64Url(assertion.authenticatorData),
    signature: bufferToB64Url(assertion.signature),
  };
}
