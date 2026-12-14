export const OIDC_PROVIDER_TYPE = 'oidc';

/** Short-lived cookie that carries state, nonce and PKCE verifier. */
export const SSO_STATE_COOKIE = 'docmost_sso_state';
export const SSO_COOKIE_PATH = '/api/sso';
export const SSO_STATE_TTL_SECONDS = 10 * 60;

/** How long a discovered OIDC configuration is reused per provider. */
export const SSO_DISCOVERY_TTL_MS = 5 * 60 * 1000;
export const SSO_HTTP_TIMEOUT_SECONDS = 10;

export const SSO_DEFAULT_REDIRECT = '/home';
export const SSO_ERROR_PATH = '/sso/error';
export const OIDC_SCOPES = 'openid email profile';
/** Requested in addition when the provider syncs space access (claim docmost_spaces, Teil C3). */
export const OIDC_SPACES_SCOPE = 'docmost_spaces';

export const SsoErrorCode = {
  SESSION_EXPIRED: 'session_expired',
  PROVIDER_DISABLED: 'provider_disabled',
  SIGNUP_DISABLED: 'signup_disabled',
  EMAIL_DOMAIN_NOT_ALLOWED: 'email_domain_not_allowed',
  ACCOUNT_DEACTIVATED: 'account_deactivated',
  IDENTITY_MISMATCH: 'identity_mismatch',
  EMAIL_MISSING: 'email_missing',
  IDP_ERROR: 'idp_error',
  /** Teil C3: group sync on, but no Docmost space in the claim (no signup). */
  NO_SPACE_ACCESS: 'no_space_access',
} as const;

export type SsoErrorCodeType = (typeof SsoErrorCode)[keyof typeof SsoErrorCode];

/**
 * A login failure that ends in a redirect to /sso/error?code=<code>.
 * The message is only logged, never sent to the browser.
 */
export class SsoLoginError extends Error {
  constructor(
    readonly code: SsoErrorCodeType,
    message?: string,
    readonly userId?: string,
  ) {
    super(message ?? code);
    this.name = 'SsoLoginError';
  }
}

export function ssoErrorLocation(code: SsoErrorCodeType): string {
  return `${SSO_ERROR_PATH}?code=${encodeURIComponent(code)}`;
}
