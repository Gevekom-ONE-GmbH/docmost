import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

const HKDF_SALT = 'docmost-sso';
const SECRET_PREFIX = 'v1:';
const SECRET_KEY_CONTEXT = 'docmost-sso:oidc-client-secret:v1';
const STATE_KEY_CONTEXT = 'docmost-sso:state-cookie:v1';
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;

function deriveKey(appSecret: string, context: string): Buffer {
  if (!appSecret || appSecret.length < 32) {
    throw new Error('APP_SECRET must be set (min. 32 characters) for SSO');
  }
  return Buffer.from(hkdfSync('sha256', appSecret, HKDF_SALT, context, 32));
}

// ---------------------------------------------------------------------------
// Client secret at rest: AES-256-GCM, "v1:<iv>:<tag>:<ciphertext>" (base64url)
// ---------------------------------------------------------------------------

export function isEncryptedSecret(stored: string | null | undefined): boolean {
  return typeof stored === 'string' && stored.startsWith(SECRET_PREFIX);
}

export function encryptSecret(plain: string, appSecret: string): string {
  const key = deriveKey(appSecret, SECRET_KEY_CONTEXT);
  const iv = randomBytes(GCM_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plain, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${SECRET_PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

/**
 * Decrypts a stored secret. Values without the version prefix are legacy
 * plaintext and returned as-is (callers log a warning for those).
 * Throws when an encrypted value was tampered with or APP_SECRET changed.
 */
export function decryptSecret(stored: string, appSecret: string): string {
  if (!isEncryptedSecret(stored)) return stored;

  const parts = stored.slice(SECRET_PREFIX.length).split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted secret');
  }
  const [ivPart, tagPart, dataPart] = parts;
  const iv = Buffer.from(ivPart, 'base64url');
  const tag = Buffer.from(tagPart, 'base64url');
  const data = Buffer.from(dataPart, 'base64url');
  if (iv.length !== GCM_IV_BYTES || tag.length !== GCM_TAG_BYTES) {
    throw new Error('Malformed encrypted secret');
  }

  const key = deriveKey(appSecret, SECRET_KEY_CONTEXT);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString(
    'utf8',
  );
}

// ---------------------------------------------------------------------------
// Signed state cookie: base64url(JSON payload) + "." + base64url(HMAC-SHA256)
// ---------------------------------------------------------------------------

export type SsoStatePayload = {
  state: string;
  nonce: string;
  codeVerifier: string;
  providerId: string;
  workspaceId: string;
  redirect: string;
  /** Expiry, seconds since epoch. */
  exp: number;
};

function stateSignature(encodedPayload: string, appSecret: string): Buffer {
  return createHmac('sha256', deriveKey(appSecret, STATE_KEY_CONTEXT))
    .update(encodedPayload)
    .digest();
}

export function signState(payload: SsoStatePayload, appSecret: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url',
  );
  return `${encoded}.${stateSignature(encoded, appSecret).toString('base64url')}`;
}

const STATE_STRING_FIELDS = [
  'state',
  'nonce',
  'codeVerifier',
  'providerId',
  'workspaceId',
  'redirect',
] as const;

/** Returns the payload, or null when missing, tampered with or expired. */
export function verifyState(
  cookieValue: string | null | undefined,
  appSecret: string,
  nowMs: number = Date.now(),
): SsoStatePayload | null {
  if (typeof cookieValue !== 'string' || cookieValue.length > 4096) {
    return null;
  }
  const parts = cookieValue.split('.');
  if (parts.length !== 2) return null;
  const [encoded, signaturePart] = parts;

  const expected = stateSignature(encoded, appSecret);
  const actual = Buffer.from(signaturePart, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }

  let payload: SsoStatePayload;
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object') return null;
  if (STATE_STRING_FIELDS.some((f) => typeof payload[f] !== 'string')) {
    return null;
  }
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= nowMs) {
    return null;
  }
  return payload;
}
