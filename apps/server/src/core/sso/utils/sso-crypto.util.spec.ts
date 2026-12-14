import {
  decryptSecret,
  encryptSecret,
  isEncryptedSecret,
  signState,
  SsoStatePayload,
  verifyState,
} from './sso-crypto.util';

const APP_SECRET = 'a'.repeat(32) + '-test-secret';
const OTHER_SECRET = 'b'.repeat(32) + '-other-secret';

function flipChar(value: string, index: number): string {
  const c = value[index];
  const replacement = c === 'A' ? 'B' : 'A';
  return value.slice(0, index) + replacement + value.slice(index + 1);
}

describe('client secret encryption', () => {
  it('round-trips and is versioned', () => {
    const stored = encryptSecret('s3cr3t-ä', APP_SECRET);
    expect(stored.startsWith('v1:')).toBe(true);
    expect(stored).not.toContain('s3cr3t');
    expect(isEncryptedSecret(stored)).toBe(true);
    expect(decryptSecret(stored, APP_SECRET)).toBe('s3cr3t-ä');
  });

  it('uses a fresh IV per encryption', () => {
    expect(encryptSecret('x', APP_SECRET)).not.toBe(
      encryptSecret('x', APP_SECRET),
    );
  });

  it('returns legacy plaintext values unchanged', () => {
    expect(isEncryptedSecret('plain-secret')).toBe(false);
    expect(isEncryptedSecret(null)).toBe(false);
    expect(decryptSecret('plain-secret', APP_SECRET)).toBe('plain-secret');
  });

  it('detects a tampered ciphertext', () => {
    const stored = encryptSecret('secret-value', APP_SECRET);
    const [prefix, iv, tag, data] = stored.split(':');
    const tampered = [prefix, iv, tag, flipChar(data, 0)].join(':');
    expect(() => decryptSecret(tampered, APP_SECRET)).toThrow();
  });

  it('detects a tampered tag', () => {
    const stored = encryptSecret('secret-value', APP_SECRET);
    const [prefix, iv, tag, data] = stored.split(':');
    expect(() =>
      decryptSecret([prefix, iv, flipChar(tag, 1), data].join(':'), APP_SECRET),
    ).toThrow();
  });

  it('fails with another APP_SECRET', () => {
    const stored = encryptSecret('secret-value', APP_SECRET);
    expect(() => decryptSecret(stored, OTHER_SECRET)).toThrow();
  });

  it.each([
    'v1:only-two:parts',
    'v1:a:b:c:d',
    `v1:${Buffer.alloc(5).toString('base64url')}:${Buffer.alloc(16).toString('base64url')}:AAAA`,
    `v1:${Buffer.alloc(12).toString('base64url')}:${Buffer.alloc(3).toString('base64url')}:AAAA`,
  ])('rejects malformed value %p', (value) => {
    expect(() => decryptSecret(value, APP_SECRET)).toThrow('Malformed');
  });

  it('refuses a missing or short APP_SECRET', () => {
    expect(() => encryptSecret('x', '')).toThrow('APP_SECRET');
    expect(() => encryptSecret('x', 'short')).toThrow('APP_SECRET');
  });
});

describe('state cookie', () => {
  const now = Date.UTC(2026, 11, 14, 12, 0, 0);
  const payload: SsoStatePayload = {
    state: 'st',
    nonce: 'no',
    codeVerifier: 'cv',
    providerId: 'p-1',
    workspaceId: 'w-1',
    redirect: '/home',
    exp: Math.floor(now / 1000) + 600,
  };

  it('round-trips', () => {
    const cookie = signState(payload, APP_SECRET);
    expect(verifyState(cookie, APP_SECRET, now)).toEqual(payload);
  });

  it('rejects an expired cookie', () => {
    const cookie = signState(payload, APP_SECRET);
    expect(verifyState(cookie, APP_SECRET, now + 600_000)).toBeNull();
    expect(verifyState(cookie, APP_SECRET, now + 601_000)).toBeNull();
    expect(verifyState(cookie, APP_SECRET, now + 599_000)).not.toBeNull();
  });

  it('uses the current time by default', () => {
    const fresh = signState(
      { ...payload, exp: Math.floor(Date.now() / 1000) + 60 },
      APP_SECRET,
    );
    expect(verifyState(fresh, APP_SECRET)).not.toBeNull();
  });

  it('rejects a tampered payload', () => {
    const cookie = signState(payload, APP_SECRET);
    const [, signature] = cookie.split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...payload, redirect: '//evil.com' }),
    ).toString('base64url');
    expect(verifyState(`${forged}.${signature}`, APP_SECRET, now)).toBeNull();
  });

  it('rejects a tampered signature', () => {
    const cookie = signState(payload, APP_SECRET);
    const [encoded, signature] = cookie.split('.');
    expect(
      verifyState(`${encoded}.${flipChar(signature, 2)}`, APP_SECRET, now),
    ).toBeNull();
    expect(verifyState(`${encoded}.`, APP_SECRET, now)).toBeNull();
  });

  it('rejects a cookie signed with another secret', () => {
    const cookie = signState(payload, OTHER_SECRET);
    expect(verifyState(cookie, APP_SECRET, now)).toBeNull();
  });

  it.each([undefined, null, '', 'no-dot', 'a.b.c', 'x'.repeat(5000)])(
    'rejects malformed cookie %p',
    (value) => {
      expect(verifyState(value as any, APP_SECRET, now)).toBeNull();
    },
  );

  it.each([
    ['missing field', { ...payload, nonce: undefined }],
    ['wrong type', { ...payload, providerId: 42 }],
    ['missing exp', { ...payload, exp: undefined }],
    ['string exp', { ...payload, exp: '9999999999' }],
  ])('rejects a signed payload with %s', (_label, bad) => {
    const cookie = signState(bad as any, APP_SECRET);
    expect(verifyState(cookie, APP_SECRET, now)).toBeNull();
  });

  it.each(['null', '"text"', '{broken'])(
    'rejects a signed non-object payload %p',
    (json) => {
      // craft a validly signed cookie around arbitrary JSON text
      const crypto = jest.requireActual('node:crypto');
      const key = Buffer.from(
        crypto.hkdfSync(
          'sha256',
          APP_SECRET,
          'docmost-sso',
          'docmost-sso:state-cookie:v1',
          32,
        ),
      );
      const encoded = Buffer.from(json).toString('base64url');
      const sig = crypto
        .createHmac('sha256', key)
        .update(encoded)
        .digest('base64url');
      expect(verifyState(`${encoded}.${sig}`, APP_SECRET, now)).toBeNull();
    },
  );
});
